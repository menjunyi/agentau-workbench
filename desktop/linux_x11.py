"""Linux X11 accessibility metadata, capture and bounded ordinary input events."""
import hashlib
import io
import os
import pathlib
import subprocess


def run(args):
    return subprocess.check_output(['/usr/bin/xdotool', *[str(item) for item in args]], text=True, timeout=4).strip()


def rect(value):
    return {'x': int(value.x), 'y': int(value.y), 'width': int(value.width), 'height': int(value.height)}


def inside(child, parent):
    return child['width'] > 0 and child['height'] > 0 and child['x'] >= parent['x'] and child['y'] >= parent['y'] and child['x'] + child['width'] <= parent['x'] + parent['width'] and child['y'] + child['height'] <= parent['y'] + parent['height']


class LinuxBackend:
    @staticmethod
    def doctor():
        dependencies = {'DISPLAY': bool(os.environ.get('DISPLAY')), 'xdotool': pathlib.Path('/usr/bin/xdotool').is_file()}
        if os.environ.get('XDG_SESSION_TYPE', '').lower() == 'wayland' or os.environ.get('WAYLAND_DISPLAY'):
            return {'available': False, 'reason': 'Linux desktop input requires an X11 session. Log in using an Xorg session; Wayland global input is not supported.', 'dependencies': dependencies}
        for name in ('pyatspi', 'mss', 'PIL'):
            try:
                __import__(name)
                dependencies[name] = True
            except ImportError:
                dependencies[name] = False
        if not all(dependencies.values()):
            return {'available': False, 'reason': 'Install python3-pyatspi xdotool and the desktop virtual environment dependencies from desktop/requirements.txt; run inside your logged-in X11 desktop session.', 'dependencies': dependencies}
        try:
            import pyatspi
            import mss
            desktop = pyatspi.Registry.getDesktop(0)
            if desktop is None:
                raise RuntimeError()
            # Read native identity only. No screenshot or input occurs in doctor.
            run(['getactivewindow'])
            with mss.mss() as screen:
                if len(screen.monitors[1:]) != 1:
                    return {'available': False, 'reason': 'Linux desktop currently requires one active monitor. Disable additional monitors before enabling control.', 'dependencies': dependencies}
        except Exception:
            return {'available': False, 'reason': 'The X11 window manager or AT-SPI accessibility bus is unavailable. Run from the logged-in desktop session with accessibility enabled.', 'dependencies': dependencies}
        return {'available': True, 'reason': '', 'dependencies': dependencies}

    def __init__(self):
        import pyatspi
        import mss
        self.atspi = pyatspi
        self.mss = mss

    def display(self):
        with self.mss.mss() as screen:
            monitors = screen.monitors[1:]
            if len(monitors) != 1:
                raise RuntimeError('Linux desktop currently requires one active monitor. Disable additional monitors before enabling control.')
            monitor = monitors[0]
            return {'id': 'x11-primary', 'primary': True, 'bounds': {'x': monitor['left'], 'y': monitor['top'], 'width': monitor['width'], 'height': monitor['height']}}

    def png(self):
        from PIL import Image
        display = self.display()['bounds']
        with self.mss.mss() as screen:
            image = screen.grab({'left': display['x'], 'top': display['y'], 'width': display['width'], 'height': display['height']})
            encoded = io.BytesIO()
            Image.frombytes('RGB', image.size, image.rgb).save(encoded, format='PNG')
            return encoded.getvalue(), image.width, image.height

    def start_time(self, pid):
        stat = pathlib.Path('/proc', str(pid), 'stat').read_text()
        ticks = int(stat[stat.rfind(')') + 2:].split()[19])
        boot = int(next(line.split()[1] for line in pathlib.Path('/proc/stat').read_text().splitlines() if line.startswith('btime ')))
        return (boot + ticks / os.sysconf('SC_CLK_TCK')) * 1000

    def snapshot(self):
        a = self.atspi
        display = self.display()
        window_id = run(['getactivewindow'])
        pid = int(run(['getwindowpid', window_id]))
        desktop = a.Registry.getDesktop(0)
        applications = [item for item in list(desktop)[:256] if item.get_process_id() == pid]
        if len(applications) != 1:
            return {'display': display, 'frontmost': None, 'targets': []}
        application = applications[0]
        windows = [(index, item) for index, item in enumerate(list(application)[:256]) if item.getState().contains(a.STATE_ACTIVE)]
        if len(windows) != 1:
            return {'display': display, 'frontmost': None, 'targets': []}
        window_index, window = windows[0]
        frame = rect(window.queryComponent().getExtents(a.DESKTOP_COORDS))
        if not inside(frame, display['bounds']):
            return {'display': display, 'frontmost': None, 'targets': []}
        started = self.start_time(pid)
        front = {'pid': pid, 'startedAtMs': started, 'bundleID': 'linux:' + str(application.name)[:248],
                 'window': {'index': window_index, 'role': 'AXWindow', 'label': str(window.name or '')[:512], 'frame': frame}}
        targets = []
        queue = [(window, [])]
        visited = 0
        roles = {a.ROLE_PUSH_BUTTON: 'AXButton', a.ROLE_ENTRY: 'AXTextField', a.ROLE_TEXT: 'AXTextArea', a.ROLE_PASSWORD_TEXT: 'AXSecureTextField', a.ROLE_CHECK_BOX: 'AXCheckBox', a.ROLE_RADIO_BUTTON: 'AXRadioButton', a.ROLE_COMBO_BOX: 'AXComboBox', a.ROLE_MENU_ITEM: 'AXMenuItem', a.ROLE_PAGE_TAB: 'AXTabGroup', a.ROLE_SCROLL_BAR: 'AXScrollBar', a.ROLE_FRAME: 'AXWindow', a.ROLE_WINDOW: 'AXWindow'}
        while queue and visited < 512 and len(targets) < 128:
            element, indices = queue.pop(0)
            visited += 1
            try:
                states = element.getState()
                protected = element.getRole() == a.ROLE_PASSWORD_TEXT
                focused = states.contains(a.STATE_FOCUSED)
                role = roles.get(element.getRole(), 'AXGroup')
                if element.getRole() == a.ROLE_TEXT and states.contains(a.STATE_SINGLE_LINE):
                    role = 'AXTextField'
                element_frame = rect(element.queryComponent().getExtents(a.DESKTOP_COORDS))
                if states.contains(a.STATE_SHOWING) and inside(element_frame, frame) and inside(element_frame, display['bounds']):
                    locator = {'kind': 'window_children', 'indices': indices}
                    identity = f'{pid}:{started}:{window_id}:{indices}'
                    targets.append({'id': 'ax-' + hashlib.sha256(identity.encode()).hexdigest()[:32], 'role': role, 'subrole': None, 'label': '' if protected else str(element.name or '')[:256], 'frame': element_frame,
                                    'path': locator, 'enabled': states.contains(a.STATE_ENABLED) and states.contains(a.STATE_SENSITIVE), 'protected': protected, 'focused': focused})
                if not protected and len(indices) < 8:
                    queue.extend((child, indices + [index]) for index, child in enumerate(list(element)[:16]))
            except Exception:
                continue
        if run(['getactivewindow']) != window_id or int(run(['getwindowpid', window_id])) != pid or self.start_time(pid) != started:
            return {'display': display, 'frontmost': None, 'targets': []}
        if sum(target['focused'] for target in targets) > 1:
            return {'display': display, 'frontmost': None, 'targets': []}
        return {'display': display, 'frontmost': front, 'targets': targets}

    def perform(self, action, target, end_target=None, text=None, key=None, amount=None, check=lambda: None):
        submitted = False
        interrupted = False
        point = lambda item: (round(item['frame']['x'] + item['frame']['width'] / 2), round(item['frame']['y'] + item['frame']['height'] / 2))
        def event(args):
            nonlocal submitted
            check()
            run(args)
            submitted = True
        try:
            if action in ('move', 'click', 'double_click', 'drag', 'scroll'):
                event(['mousemove', '--sync', *point(target)])
            if action in ('click', 'double_click'):
                for _ in range(2 if action == 'double_click' else 1):
                    pressed = False
                    try:
                        check()
                        pressed = True
                        run(['mousedown', 1])
                        submitted = True
                    finally:
                        # Complete an already submitted button press even after Stop.
                        if pressed:
                            run(['mouseup', 1])
            elif action == 'drag':
                if end_target is None:
                    raise ValueError('Drag requires an observed destination')
                pressed = False
                try:
                    check()
                    pressed = True
                    run(['mousedown', 1])
                    submitted = True
                    event(['mousemove', '--sync', *point(end_target)])
                finally:
                    if pressed:
                        run(['mouseup', 1])
            elif action == 'type':
                for offset in range(0, len(text), 32):
                    chunk = text[offset:offset + 32]
                    try:
                        event(['type', '--delay', 1, '--', chunk])
                    except Exception:
                        # Release only keys represented by this bounded text step.
                        keys = [{'\n': 'Return', '\r': 'Return', '\t': 'Tab', ' ': 'space'}.get(character, 'U' + format(ord(character), '04X')) for character in chunk]
                        try:
                            run(['keyup', *dict.fromkeys(keys)])
                        except Exception:
                            pass
                        raise
            elif action == 'key':
                parts = key.lower().split('+')
                modifiers = {'ctrl': 'ctrl', 'control': 'ctrl', 'alt': 'alt', 'option': 'alt', 'shift': 'shift', 'cmd': 'super', 'command': 'super', 'super': 'super'}
                keys = {'return': 'Return', 'enter': 'Return', 'tab': 'Tab', 'space': 'space', 'escape': 'Escape', 'backspace': 'BackSpace', 'delete': 'Delete', 'left': 'Left', 'right': 'Right', 'up': 'Up', 'down': 'Down', 'home': 'Home', 'end': 'End', 'pageup': 'Prior', 'pagedown': 'Next'}
                if len(parts) > 5 or any(part not in modifiers for part in parts[:-1]) or len(set(modifiers[part] for part in parts[:-1])) != len(parts) - 1:
                    raise ValueError('Unsupported key chord')
                last = parts[-1]
                if last not in keys and last not in ('f' + str(number) for number in range(1, 13)) and (len(last) != 1 or last not in 'abcdefghijklmnopqrstuvwxyz0123456789'):
                    raise ValueError('Unsupported key')
                sequence = [modifiers[part] for part in parts[:-1]] + [keys.get(last, last.upper() if last.startswith('f') and len(last) > 1 else last)]
                held = []
                try:
                    for name in sequence:
                        check()
                        held.append(name)
                        run(['keydown', name])
                        submitted = True
                finally:
                    for name in reversed(held):
                        try:
                            run(['keyup', name])
                        except Exception:
                            interrupted = True
            elif action == 'scroll':
                button = 4 if amount > 0 else 5
                for _ in range(min(20, max(1, abs(amount) // 50))):
                    event(['click', button])
        except Exception:
            if not submitted:
                raise
            interrupted = True
        return {'submitted': submitted, 'interrupted': interrupted}
