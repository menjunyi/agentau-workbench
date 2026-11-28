"""Platform-independent checks; no DLL, capture, or desktop input is used."""
import importlib.util
import pathlib
import unittest
from unittest.mock import patch

source = pathlib.Path(__file__).resolve().parents[1] / 'desktop/windows_backend.py'
spec = importlib.util.spec_from_file_location('windows_backend_fixture', source)
backend_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backend_module)


class BackendTests(unittest.TestCase):
    def fake(self):
        backend = object.__new__(backend_module.WindowsBackend)
        backend.user = type('FakeMetrics', (), {'GetSystemMetrics': lambda _, index: [1000, 800][index]})()
        backend._keyboard = lambda code, flags=0, scan=0: ('keyboard', code, flags, scan)
        backend._mouse = lambda flags, data=0, x=0, y=0: ('mouse', flags, data, x, y)
        backend.events = []

        def send(events):
            backend.events.extend(events)
            backend.submitted = True

        backend._send = send
        return backend

    def test_import_and_unsupported_doctor_do_not_load_win_dlls(self):
        with patch.object(backend_module.platform, 'system', return_value='Darwin'):
            self.assertFalse(backend_module.WindowsBackend.doctor()['available'])
            with self.assertRaisesRegex(RuntimeError, 'Windows session'):
                backend_module.WindowsBackend()

    def test_key_chords_are_explicit_and_bounded(self):
        self.assertEqual(backend_module.key_sequence('ctrl+shift+a'), ([0x11, 0x10], ord('A')))
        self.assertEqual(backend_module.key_sequence('F12'), ([], 0x7B))
        for value in ('ctrl+control+a', 'alt+unknown', 'a+b', 'ctrl+shift+alt+win+super+a', 'shell:whoami', '', 'a\nb'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                backend_module.key_sequence(value)

    def test_revoked_before_input_submits_nothing(self):
        backend = self.fake()
        with self.assertRaisesRegex(ValueError, 'revoked'):
            backend.perform('type', {}, text='Fixture', check=lambda: (_ for _ in ()).throw(ValueError('revoked')))
        self.assertEqual(backend.events, [])

    def test_extended_keys_mark_down_and_release_without_changing_unicode_events(self):
        for code in (0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2E, 0x5B):
            self.assertEqual(backend_module.keyboard_flags(code), 1)
            self.assertEqual(backend_module.keyboard_flags(code, 2), 3)
        self.assertEqual(backend_module.keyboard_flags(ord('A')), 0)
        self.assertEqual(backend_module.keyboard_flags(0, 4), 4)
        self.assertEqual(backend_module.keyboard_flags(0, 6), 6)

    def test_revoked_key_chord_releases_already_pressed_modifier(self):
        backend = self.fake()
        checks = []

        def check():
            checks.append(True)
            if len(checks) == 3:
                raise ValueError('revoked')

        result = backend.perform('key', {}, key='ctrl+a', check=check)
        self.assertEqual(result, {'submitted': True, 'interrupted': True})
        self.assertEqual(backend.events, [('keyboard', 0x11, 0, 0), ('keyboard', 0x11, 2, 0)])

    def test_revoked_drag_releases_mouse_button(self):
        backend = self.fake()
        checks = []

        def check():
            checks.append(True)
            if len(checks) == 3:
                raise ValueError('revoked')

        target = {'frame': {'x': 10, 'y': 10, 'width': 50, 'height': 30}}
        result = backend.perform('drag', target, end_target=target, check=check)
        self.assertTrue(result['interrupted'])
        self.assertEqual([event[1] for event in backend.events], [0x8001, 2, 4])

    def test_unicode_uses_paired_normal_key_events_without_clipboard(self):
        backend = self.fake()
        result = backend.perform('type', {}, text='A中😀')
        self.assertEqual(result, {'submitted': True, 'interrupted': False})
        self.assertEqual(len(backend.events), 8)
        for down, up in zip(backend.events[::2], backend.events[1::2]):
            self.assertEqual((down[1], down[2], up[1], up[2]), (0, 4, 0, 6))
            self.assertEqual(down[3], up[3])


if __name__ == '__main__':
    unittest.main()
