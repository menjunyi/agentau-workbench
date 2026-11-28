#!/usr/bin/env python3
"""Explicit X11 smoke test against a temporary neutral GTK window only."""
import argparse
import hashlib
import json
import pathlib
import subprocess
import sys
import time
import uuid


def widget(title):
    import gi
    gi.require_version('Gtk', '3.0')
    from gi.repository import Gtk
    window = Gtk.Window(title=title)
    window.set_default_size(640, 320)
    window.move(100, 100)
    window.connect('destroy', Gtk.main_quit)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=20)
    box.set_border_width(30)
    status = Gtk.Label(label='ready')
    button = Gtk.Button(label='Click check')
    button.connect('clicked', lambda *_: status.set_text('clicked'))
    entry = Gtk.Entry()
    entry.get_accessible().set_name('Typing check')
    box.pack_start(button, False, False, 0)
    box.pack_start(entry, False, False, 0)
    box.pack_start(status, False, False, 0)
    window.add(box)
    window.show_all()
    window.present()
    Gtk.main()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', action='store_true', help='Create a neutral X11 widget and submit mouse/key input to it.')
    parser.add_argument('--widget')
    parser.add_argument('--evidence', type=pathlib.Path)
    args = parser.parse_args()
    if args.widget:
        return widget(args.widget)
    if not args.run:
        parser.error('Pass --run explicitly; this smoke test submits input to its own neutral window.')
    from linux_x11 import LinuxBackend
    from portable_desktop import revalidate
    title = 'AgentAU desktop smoke ' + uuid.uuid4().hex[:12]
    child = subprocess.Popen([sys.executable, __file__, '--widget', title], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        backend = LinuxBackend()
        deadline = time.monotonic() + 20
        snapshot = None
        while time.monotonic() < deadline:
            if child.poll() is not None:
                raise RuntimeError('Neutral GTK widget exited before it was ready: ' + child.stderr.read(2000).decode(errors='replace'))
            try:
                windows = subprocess.check_output(['/usr/bin/xdotool', 'search', '--name', title], text=True, stderr=subprocess.DEVNULL, timeout=2).splitlines()
                if len(windows) == 1:
                    subprocess.run(['/usr/bin/xdotool', 'windowactivate', '--sync', windows[0]], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3, check=True)
                    capability = LinuxBackend.doctor()
                    if not capability['available']:
                        raise RuntimeError(capability['reason'])
                    snapshot = backend.snapshot()
                    if snapshot['frontmost'] and snapshot['frontmost']['window']['label'] == title and any(target['label'] == 'Click check' for target in snapshot['targets']):
                        break
            except (subprocess.SubprocessError, RuntimeError):
                pass
            time.sleep(.1)
        else:
            raise RuntimeError('The neutral GTK window did not become accessible through AT-SPI.')
        png, width, height = backend.png()
        if not png.startswith(b'\x89PNG\r\n\x1a\n'):
            raise RuntimeError('Native screenshot was not a PNG')
        if args.evidence:
            args.evidence.mkdir(parents=True, exist_ok=True)
            (args.evidence / 'linux-x11-smoke.png').write_bytes(png)
            (args.evidence / 'initial-targets.json').write_text(json.dumps(snapshot, indent=2) + '\n')

        def perform(action, target, **kwargs):
            current = backend.snapshot()
            if not current['frontmost'] or current['frontmost']['window']['label'] != title or current['frontmost']['pid'] != child.pid:
                raise RuntimeError('The smoke test no longer owns the focused window; no input submitted')
            proof = {'version': 1, 'observationID': str(uuid.uuid4()), 'capturedAtUptimeMs': time.monotonic() * 1000,
                     'display': current['display'], 'frontmost': current['frontmost'], 'targets': [target], 'focusedTargetID': target['id'] if action in ('type', 'key') else None}
            body = {'action': action, 'targetID': target['id'], 'requiredCurrentMetadata': proof}
            return backend.perform(action, target, check=lambda: revalidate(backend, body), **kwargs)

        button = next(target for target in snapshot['targets'] if target['role'] == 'AXButton' and target['label'] == 'Click check')
        clicked = perform('click', button)
        time.sleep(.2)
        if not clicked['submitted'] or clicked.get('interrupted'):
            raise RuntimeError('Neutral button click was not submitted completely')
        current = backend.snapshot()
        if args.evidence:
            (args.evidence / 'after-click-targets.json').write_text(json.dumps(current, indent=2) + '\n')
        if not any(target['label'] == 'clicked' for target in current['targets']):
            raise RuntimeError('Neutral button click did not update its visible label')
        entry = next((target for target in current['targets'] if target['role'] in ('AXTextField', 'AXTextArea') and target['label'] == 'Typing check'), None)
        if entry is None:
            raise RuntimeError('Neutral text target is missing: ' + json.dumps([(target['role'], target['label']) for target in current['targets']]))
        perform('click', entry)
        current = backend.snapshot()
        focused = next(target for target in current['targets'] if target['id'] == entry['id'] and target['focused'])
        typed = perform('type', focused, text='AgentAU desktop smoke')
        if not typed['submitted'] or typed.get('interrupted'):
            raise RuntimeError('Neutral text input was not submitted completely')
        time.sleep(.2)
        import pyatspi
        applications = [item for item in pyatspi.Registry.getDesktop(0) if item.get_process_id() == child.pid]
        queue = list(applications)
        observed = None
        while queue:
            element = queue.pop(0)
            if element.name == 'Typing check':
                observed = element.queryText().getText(0, -1)
                break
            queue.extend(list(element)[:16])
        if observed != 'AgentAU desktop smoke':
            raise RuntimeError('Visible text readback did not match the submitted input')
        final = backend.snapshot()
        if not final['frontmost'] or final['frontmost']['pid'] != child.pid or final['frontmost']['window']['label'] != title:
            raise RuntimeError('The fixture lost foreground ownership before final capture')
        final_png, final_width, final_height = backend.png()
        result = {'ok': True, 'platform': 'linux-x11', 'fixture': 'temporary GTK window', 'screenshot': {'pixelWidth': width, 'pixelHeight': height, 'sha256': hashlib.sha256(png).hexdigest()},
                  'finalScreenshot': {'pixelWidth': final_width, 'pixelHeight': final_height, 'sha256': hashlib.sha256(final_png).hexdigest()},
                  'checks': ['AT-SPI foreground identity', 'primary screenshot PNG', 'observed-target mouse click', 'visible button result', 'focused text input', 'native text readback'],
                  'providerCalls': 0, 'externalAppsOperated': False}
        if args.evidence:
            (args.evidence / 'linux-x11-result.png').write_bytes(final_png)
            (args.evidence / 'linux-x11-smoke.json').write_text(json.dumps(result, indent=2) + '\n')
        print(json.dumps(result))
    finally:
        child.terminate()
        try:
            child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=5)


if __name__ == '__main__':
    main()
