"""Windows UI Automation metadata and bounded ordinary SendInput events."""
import hashlib
import importlib.util
import io
import platform
import time


class DesktopObservationError(RuntimeError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def key_sequence(chord):
    if not isinstance(chord, str) or not 0 < len(chord) <= 64:
        raise ValueError('Invalid bounded key chord')
    parts = chord.lower().split('+')
    modifiers = {'ctrl': 0x11, 'control': 0x11, 'alt': 0x12, 'option': 0x12,
                 'shift': 0x10, 'cmd': 0x5B, 'command': 0x5B, 'super': 0x5B, 'win': 0x5B}
    keys = {'enter': 0x0D, 'return': 0x0D, 'tab': 0x09, 'space': 0x20,
            'escape': 0x1B, 'backspace': 0x08, 'delete': 0x2E,
            'left': 0x25, 'up': 0x26, 'right': 0x27, 'down': 0x28,
            'home': 0x24, 'end': 0x23, 'pageup': 0x21, 'pagedown': 0x22}
    if len(parts) > 5 or any(part not in modifiers for part in parts[:-1]):
        raise ValueError('Unsupported key modifiers')
    prefix = [modifiers[part] for part in parts[:-1]]
    if len(prefix) != len(set(prefix)):
        raise ValueError('Duplicate key modifiers')
    last = parts[-1]
    if last in keys:
        code = keys[last]
    elif len(last) == 1 and last in 'abcdefghijklmnopqrstuvwxyz0123456789':
        code = ord(last.upper())
    elif last in ['f' + str(number) for number in range(1, 13)]:
        code = 0x70 + int(last[1:]) - 1
    else:
        raise ValueError('Unsupported key')
    return prefix, code


def _inside(child, parent):
    return (child['width'] > 0 and child['height'] > 0 and child['x'] >= parent['x']
            and child['y'] >= parent['y'] and child['x'] + child['width'] <= parent['x'] + parent['width']
            and child['y'] + child['height'] <= parent['y'] + parent['height'])


def keyboard_flags(code, flags=0):
    return flags | (0x0001 if code in (0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B, 0x5C) else 0)


class WindowsBackend:
    def __init__(self):
        if platform.system() != 'Windows':
            raise RuntimeError('Windows desktop control requires an interactive Windows session')
        import ctypes
        from ctypes import wintypes
        import comtypes.client
        self.ctypes, self.types = ctypes, wintypes
        self.user = ctypes.WinDLL('user32', use_last_error=True)
        self.kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        self.dwm = ctypes.WinDLL('dwmapi', use_last_error=True)
        self.dwm.DwmGetWindowAttribute.argtypes = [wintypes.HWND, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]
        self.dwm.DwmGetWindowAttribute.restype = ctypes.c_long
        self.user.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        self.user.SetProcessDpiAwarenessContext.restype = wintypes.BOOL
        self.user.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
        self.user.GetThreadDpiAwarenessContext.restype = ctypes.c_void_p
        self.user.GetAwarenessFromDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        if self.user.GetAwarenessFromDpiAwarenessContext(self.user.GetThreadDpiAwarenessContext()) != 2:
            raise RuntimeError('A fresh per-monitor DPI-aware Windows Python process is required')
        self.user.GetForegroundWindow.restype = wintypes.HWND
        self.user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        self.user.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        self.user.OpenInputDesktop.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        self.user.OpenInputDesktop.restype = wintypes.HANDLE
        self.user.CloseDesktop.argtypes = [wintypes.HANDLE]
        self.kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        self.kernel.OpenProcess.restype = wintypes.HANDLE
        self.kernel.GetProcessTimes.argtypes = [wintypes.HANDLE, *([ctypes.POINTER(wintypes.FILETIME)] * 4)]
        self.kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        desktop = self.user.OpenInputDesktop(0, False, 0x0001)
        if not desktop:
            raise DesktopObservationError('desktop_locked', 'The interactive input desktop is unavailable or locked')
        self.user.CloseDesktop(desktop)
        comtypes.client.GetModule('UIAutomationCore.dll')
        from comtypes.gen.UIAutomationClient import CUIAutomation, IUIAutomation
        self.automation = comtypes.client.CreateObject(CUIAutomation, interface=IUIAutomation)
        self.walker = self.automation.ControlViewWalker

        class Mouse(ctypes.Structure):
            _fields_ = [('dx', wintypes.LONG), ('dy', wintypes.LONG), ('mouseData', wintypes.DWORD),
                        ('dwFlags', wintypes.DWORD), ('time', wintypes.DWORD), ('dwExtraInfo', ctypes.c_size_t)]

        class Keyboard(ctypes.Structure):
            _fields_ = [('wVk', wintypes.WORD), ('wScan', wintypes.WORD), ('dwFlags', wintypes.DWORD),
                        ('time', wintypes.DWORD), ('dwExtraInfo', ctypes.c_size_t)]

        class Data(ctypes.Union):
            _fields_ = [('mi', Mouse), ('ki', Keyboard)]

        class Input(ctypes.Structure):
            _anonymous_ = ('data',)
            _fields_ = [('type', wintypes.DWORD), ('data', Data)]

        self.Mouse, self.Keyboard, self.Input = Mouse, Keyboard, Input
        self.user.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(Input), ctypes.c_int]
        self.user.SendInput.restype = wintypes.UINT
        self.submitted = False

    @staticmethod
    def doctor():
        dependencies = {name: importlib.util.find_spec(module) is not None
                        for name, module in [('comtypes', 'comtypes'), ('mss', 'mss'), ('Pillow', 'PIL')]}
        if platform.system() != 'Windows':
            return {'available': False, 'reason': 'Windows desktop control requires Windows Python', 'dependencies': dependencies}
        if not all(dependencies.values()):
            return {'available': False, 'reason': 'Install Windows Python packages comtypes, mss and Pillow', 'dependencies': dependencies}
        try:
            backend = WindowsBackend()
            if not backend.user.GetForegroundWindow() or backend.user.GetSystemMetrics(0) <= 0:
                raise RuntimeError('No interactive foreground Windows desktop is available')
            return {'available': True, 'reason': '', 'dependencies': dependencies}
        except Exception as error:
            return {'available': False, 'reason': str(error)[:1000], 'dependencies': dependencies}

    def _process_start(self, pid):
        handle = self.kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            raise RuntimeError('Foreground process identity could not be verified')
        values = [self.types.FILETIME() for _ in range(4)]
        try:
            if not self.kernel.GetProcessTimes(handle, *(self.ctypes.byref(value) for value in values)):
                raise RuntimeError('Foreground process creation time is unavailable')
            created = values[0].dwHighDateTime << 32 | values[0].dwLowDateTime
            return created / 10000 - 11644473600000
        finally:
            self.kernel.CloseHandle(handle)

    @staticmethod
    def _frame(element):
        rectangle = element.CurrentBoundingRectangle
        return {'x': int(rectangle.left), 'y': int(rectangle.top),
                'width': int(rectangle.right - rectangle.left), 'height': int(rectangle.bottom - rectangle.top)}

    @staticmethod
    def _runtime_id(element):
        return tuple(int(value) for value in element.GetRuntimeId())

    def _window_frame(self, hwnd):
        rectangle = self.types.RECT()
        # DWM reports visible physical pixels, excluding invisible resize borders.
        status = self.dwm.DwmGetWindowAttribute(hwnd, 9, self.ctypes.byref(rectangle), self.ctypes.sizeof(rectangle))
        if status != 0 or rectangle.right <= rectangle.left or rectangle.bottom <= rectangle.top:
            raise DesktopObservationError('foreground_geometry_unavailable', 'The foreground window visible bounds are unavailable')
        return {'x': int(rectangle.left), 'y': int(rectangle.top),
                'width': int(rectangle.right - rectangle.left), 'height': int(rectangle.bottom - rectangle.top)}

    def snapshot(self):
        hwnd = self.user.GetForegroundWindow()
        if not hwnd:
            raise DesktopObservationError('foreground_window_unavailable', 'There is no foreground window')
        pid = self.types.DWORD()
        self.user.GetWindowThreadProcessId(hwnd, self.ctypes.byref(pid))
        start = self._process_start(pid.value)
        bounds = {'x': 0, 'y': 0, 'width': self.user.GetSystemMetrics(0), 'height': self.user.GetSystemMetrics(1)}
        window = self.automation.ElementFromHandle(hwnd)
        window_frame = self._window_frame(hwnd)
        if not _inside(window_frame, bounds):
            raise DesktopObservationError('foreground_window_outside_primary', 'The foreground window must be fully on the primary display')
        title = self.ctypes.create_unicode_buffer(513)
        self.user.GetWindowTextW(hwnd, title, len(title))
        try:
            focused = self.automation.GetFocusedElement()
            focused_id = self._runtime_id(focused)
        except Exception:
            focused, focused_id = None, None
        window_id = self._runtime_id(window)
        current, descendant, secure_focus = focused, False, False
        for _ in range(32):
            if not current:
                break
            secure_focus = secure_focus or bool(current.CurrentIsPassword)
            if self._runtime_id(current) == window_id:
                descendant = True
                break
            current = self.walker.GetParentElement(current)
        if not descendant or secure_focus:
            focused, focused_id = None, None
        roles = {50000: 'AXButton', 50002: 'AXCheckBox', 50003: 'AXComboBox', 50004: 'AXTextField',
                 50005: 'AXLink', 50008: 'AXList', 50011: 'AXMenuItem', 50013: 'AXRadioButton',
                 50015: 'AXSlider', 50019: 'AXTab', 50020: 'AXStaticText', 50023: 'AXOutline',
                 50030: 'AXTextArea', 50032: 'AXWindow', 50033: 'AXGroup'}
        targets, seen = [], set()

        def add(element, indices, focus_path=False):
            runtime_id = self._runtime_id(element)
            if runtime_id in seen or element.CurrentProcessId != pid.value or element.CurrentIsOffscreen:
                return
            frame = window_frame if runtime_id == window_id else self._frame(element)
            if not _inside(frame, window_frame) or not _inside(frame, bounds):
                return
            protected = bool(element.CurrentIsPassword)
            identity = repr((pid.value, start, int(hwnd), runtime_id)).encode()
            targets.append({'id': 'ax-' + hashlib.sha256(identity).hexdigest()[:32],
                            'role': 'AXSecureTextField' if protected else roles.get(element.CurrentControlType, 'AXGroup'),
                            'subrole': None, 'label': '' if protected else str(element.CurrentName or '').replace('\0', '')[:256],
                            'frame': frame, 'path': {'kind': 'focused' if focus_path else 'window_children', 'indices': indices},
                            'enabled': bool(element.CurrentIsEnabled), 'protected': protected, 'focused': runtime_id == focused_id})
            seen.add(runtime_id)

        queue, visited, deadline = [(window, [])], 0, time.monotonic() + 3
        while queue and visited < 256 and len(targets) < 127 and time.monotonic() < deadline:
            element, indices = queue.pop(0)
            visited += 1
            try:
                add(element, indices)
                child = self.walker.GetFirstChildElement(element) if len(indices) < 8 and not element.CurrentIsPassword else None
                for number in range(16):
                    if not child:
                        break
                    queue.append((child, indices + [number]))
                    child = self.walker.GetNextSiblingElement(child)
            except Exception:
                continue
        if focused is not None:
            try:
                add(focused, [], True)
            except Exception:
                pass
        if hwnd != self.user.GetForegroundWindow():
            raise DesktopObservationError('foreground_window_changed', 'The foreground window changed during observation')
        return {'display': {'id': 'windows-primary', 'primary': True, 'bounds': bounds},
                'frontmost': {'pid': pid.value, 'startedAtMs': start, 'bundleID': 'win32:' + str(int(hwnd)),
                              'window': {'index': 0, 'role': 'AXWindow', 'label': title.value.replace('\0', ''), 'frame': window_frame}},
                'targets': targets}

    def png(self):
        import mss
        from PIL import Image
        bounds = {'left': 0, 'top': 0, 'width': self.user.GetSystemMetrics(0), 'height': self.user.GetSystemMetrics(1)}
        with mss.mss() as screen:
            shot = screen.grab(bounds)
        output = io.BytesIO()
        Image.frombytes('RGB', shot.size, shot.rgb).save(output, format='PNG')
        return output.getvalue(), bounds['width'], bounds['height']

    def _send(self, events):
        values = (self.Input * len(events))(*events)
        sent = self.user.SendInput(len(events), values, self.ctypes.sizeof(self.Input))
        self.submitted = self.submitted or sent > 0
        if sent != len(events):
            raise RuntimeError('Windows refused input; privilege boundaries were not changed')

    def _mouse(self, flags, data=0, x=0, y=0):
        value = self.Input(type=0)
        value.mi = self.Mouse(x, y, data & 0xFFFFFFFF, flags, 0, 0)
        return value

    def _keyboard(self, code, flags=0, scan=0):
        value = self.Input(type=1)
        value.ki = self.Keyboard(code, scan, keyboard_flags(code, flags), 0, 0)
        return value

    def perform(self, action, target, end_target=None, text=None, key=None, amount=None, check=lambda: None):
        self.submitted = False
        interrupted, held_keys, mouse_down = False, [], False
        if action not in ('click', 'double_click', 'move', 'drag', 'type', 'key', 'scroll'):
            raise ValueError('Unsupported Windows desktop action')
        try:
            check()
            if action in ('click', 'double_click', 'move', 'drag', 'scroll'):
                frame = target['frame']
                x, y = round(frame['x'] + frame['width'] / 2), round(frame['y'] + frame['height'] / 2)
                width, height = self.user.GetSystemMetrics(0), self.user.GetSystemMetrics(1)
                self._send([self._mouse(0x8001, x=round(x * 65535 / max(1, width - 1)), y=round(y * 65535 / max(1, height - 1)))])
                if action in ('click', 'double_click', 'drag'):
                    for _ in range(2 if action == 'double_click' else 1):
                        check()
                        self._send([self._mouse(0x0002)]); mouse_down = True
                        try:
                            if action == 'drag':
                                end = end_target['frame']; check()
                                self._send([self._mouse(0x8001, x=round((end['x'] + end['width'] / 2) * 65535 / max(1, width - 1)), y=round((end['y'] + end['height'] / 2) * 65535 / max(1, height - 1)))])
                        finally:
                            self._send([self._mouse(0x0004)]); mouse_down = False
                elif action == 'scroll':
                    check(); self._send([self._mouse(0x0800, (1 if amount > 0 else -1) * min(20, max(1, abs(amount) // 50)) * 120)])
            elif action == 'type':
                for start in range(0, len(text), 16):
                    check(); encoded = text[start:start + 16].encode('utf-16-le'); events = []
                    for offset in range(0, len(encoded), 2):
                        scan = int.from_bytes(encoded[offset:offset + 2], 'little')
                        events.extend([self._keyboard(0, 0x0004, scan), self._keyboard(0, 0x0006, scan)])
                    try:
                        self._send(events)
                    except Exception:
                        for offset in range(0, len(encoded), 2):
                            try:
                                self._send([self._keyboard(0, 0x0006, int.from_bytes(encoded[offset:offset + 2], 'little'))])
                            except Exception:
                                pass
                        raise
            elif action == 'key':
                modifiers, code = key_sequence(key)
                for modifier in modifiers:
                    check(); self._send([self._keyboard(modifier)]); held_keys.append(modifier)
                check(); self._send([self._keyboard(code)]); held_keys.append(code)
        except Exception:
            if not self.submitted:
                raise
            interrupted = True
        finally:
            for code in reversed(held_keys):
                try:
                    self._send([self._keyboard(code, 0x0002)])
                except Exception:
                    interrupted = True
            if mouse_down:
                try:
                    self._send([self._mouse(0x0004)])
                except Exception:
                    interrupted = True
        return {'submitted': self.submitted, 'interrupted': interrupted}
