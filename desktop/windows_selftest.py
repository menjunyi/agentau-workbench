#!/usr/bin/env python3
"""Exercise only a newly created owned Win32 fixture window; no provider calls."""
import json
import os
import pathlib
import platform
import subprocess
import sys
import time
import uuid


def fixture_window(nonce):
    import ctypes
    from ctypes import wintypes
    user, kernel = ctypes.WinDLL('user32', use_last_error=True), ctypes.WinDLL('kernel32', use_last_error=True)
    procedure_type = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)
    user.DefWindowProcW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user.DefWindowProcW.restype = ctypes.c_ssize_t
    user.SetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPCWSTR]
    user.CreateWindowExW.argtypes = [wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
                                  ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                  wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, ctypes.c_void_p]
    user.CreateWindowExW.restype = wintypes.HWND
    user.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user.UpdateWindow.argtypes = [wintypes.HWND]
    user.SetForegroundWindow.argtypes = [wintypes.HWND]
    user.SetFocus.argtypes = [wintypes.HWND]
    user.SetFocus.restype = wintypes.HWND
    kernel.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
    kernel.GetModuleHandleW.restype = wintypes.HMODULE

    @procedure_type
    def procedure(hwnd, message, wparam, lparam):
        if message == 0x0111 and wparam & 0xFFFF == 101 and wparam >> 16 == 0:
            user.SetWindowTextW(hwnd, 'AgentAU fixture clicked ' + nonce)
            return 0
        if message == 0x0002:
            user.PostQuitMessage(0)
            return 0
        return user.DefWindowProcW(hwnd, message, wparam, lparam)

    class WindowClass(ctypes.Structure):
        _fields_ = [('style', wintypes.UINT), ('lpfnWndProc', procedure_type), ('cbClsExtra', ctypes.c_int), ('cbWndExtra', ctypes.c_int),
                    ('hInstance', wintypes.HINSTANCE), ('hIcon', wintypes.HANDLE), ('hCursor', wintypes.HANDLE),
                    ('hbrBackground', wintypes.HBRUSH), ('lpszMenuName', wintypes.LPCWSTR), ('lpszClassName', wintypes.LPCWSTR)]

    class_name = 'AgentAUFixture' + nonce
    instance = kernel.GetModuleHandleW(None)
    window_class = WindowClass(lpfnWndProc=procedure, hInstance=instance, hbrBackground=6, lpszClassName=class_name)
    user.RegisterClassW.argtypes = [ctypes.POINTER(WindowClass)]
    if not user.RegisterClassW(ctypes.byref(window_class)):
        raise RuntimeError('Could not create the owned test window class')
    hwnd = user.CreateWindowExW(0, class_name, 'AgentAU desktop fixture ' + nonce, 0x00CF0000,
                               40, 40, 600, 240, None, None, instance, None)
    edit = user.CreateWindowExW(0x00000200, 'EDIT', '', 0x50010080, 24, 28, 520, 28, hwnd, 100, instance, None)
    button = user.CreateWindowExW(0, 'BUTTON', 'Apply fixture', 0x50010000, 24, 80, 140, 34, hwnd, 101, instance, None)
    if not hwnd or not edit or not button:
        raise RuntimeError('Could not create owned fixture controls')
    user.ShowWindow(hwnd, 5); user.UpdateWindow(hwnd); user.SetForegroundWindow(hwnd); user.SetFocus(edit)
    print(json.dumps({'hwnd': int(hwnd), 'edit': int(edit), 'pid': os.getpid()}), flush=True)
    message = wintypes.MSG()
    while user.GetMessageW(ctypes.byref(message), None, 0, 0) > 0:
        user.TranslateMessage(ctypes.byref(message)); user.DispatchMessageW(ctypes.byref(message))


def main():
    if platform.system() != 'Windows':
        return {'status': 'unsupported', 'desktopInputSubmitted': False, 'reason': 'This live fixture requires Windows'}
    if len(sys.argv) == 3 and sys.argv[1] == '--fixture-window':
        fixture_window(sys.argv[2]); return None
    from windows_backend import WindowsBackend, DesktopObservationError, _inside
    report = WindowsBackend.doctor()
    if not report['available']:
        return {'status': 'unsupported', 'desktopInputSubmitted': False, 'reason': report['reason']}
    import ctypes
    from ctypes import wintypes
    nonce = uuid.uuid4().hex[:12]
    child = subprocess.Popen([sys.executable, str(pathlib.Path(__file__).resolve()), '--fixture-window', nonce],
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    hwnd, submitted = None, False
    user = ctypes.WinDLL('user32', use_last_error=True)
    user.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user.SendMessageTimeoutW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM,
                                       wintypes.UINT, wintypes.UINT, ctypes.POINTER(ctypes.c_size_t)]
    user.SendMessageTimeoutW.restype = wintypes.LPARAM
    user.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user.IsZoomed.argtypes = [wintypes.HWND]
    user.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    user.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT]
    try:
        import threading
        ready, failure = [], []

        def read_ready():
            try:
                ready.append(json.loads(child.stdout.readline(1025)))
            except Exception as error:
                failure.append(type(error).__name__)

        thread = threading.Thread(target=read_ready, daemon=True); thread.start(); thread.join(10)
        if thread.is_alive() or failure or not ready:
            raise RuntimeError('The owned fixture window did not start')
        info = ready[0]; hwnd = info['hwnd']; backend = WindowsBackend()
        before = backend.snapshot()
        if before['frontmost']['pid'] != child.pid:
            return {'status': 'unsupported', 'desktopInputSubmitted': False, 'reason': 'Windows did not foreground the owned fixture; focus was not forced'}
        edit = next((item for item in before['targets'] if item['role'] == 'AXTextField' and item['focused']), None)
        if edit is None:
            raise RuntimeError('UI Automation did not expose the focused owned EDIT control')

        def unchanged(expected):
            current = backend.snapshot()
            if current['frontmost'] != before['frontmost'] or next((item for item in current['targets'] if item['id'] == expected['id']), None) != expected:
                raise RuntimeError('Owned test target changed before input')

        result = backend.perform('type', edit, text='AgentAU fixture', check=lambda: unchanged(edit)); submitted |= result['submitted']
        if result['interrupted']:
            raise RuntimeError('Typing into the owned EDIT control was interrupted')
        buffer, received = ctypes.create_unicode_buffer(100), ctypes.c_size_t()
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            user.SendMessageTimeoutW(info['edit'], 0x000D, len(buffer), ctypes.cast(buffer, ctypes.c_void_p).value, 2, 500, ctypes.byref(received))
            if buffer.value == 'AgentAU fixture':
                break
            time.sleep(0.05)
        if buffer.value != 'AgentAU fixture':
            raise RuntimeError('The owned EDIT control did not receive the submitted text')
        png, width, height = backend.png()
        if not png.startswith(b'\x89PNG\r\n\x1a\n') or min(width, height) <= 0:
            raise RuntimeError('The real primary-display PNG was unavailable')
        before = backend.snapshot()
        button = next((item for item in before['targets'] if item['role'] == 'AXButton' and item['label'] == 'Apply fixture'), None)
        if button is None:
            raise RuntimeError('UI Automation did not expose the owned BUTTON control')
        result = backend.perform('click', button, check=lambda: unchanged(button)); submitted |= result['submitted']
        title = ctypes.create_unicode_buffer(256); deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            user.GetWindowTextW(hwnd, title, len(title))
            if title.value == 'AgentAU fixture clicked ' + nonce:
                break
            time.sleep(0.05)
        if title.value != 'AgentAU fixture clicked ' + nonce:
            raise RuntimeError('The owned BUTTON click did not reach its event handler')

        def owned_fixture():
            owner = wintypes.DWORD()
            user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
            if owner.value != child.pid or int(backend.user.GetForegroundWindow() or 0) != hwnd:
                raise RuntimeError('The owned foreground fixture changed before its geometry check')

        owned_fixture()
        user.ShowWindow(hwnd, 3)
        deadline = time.monotonic() + 3
        while not user.IsZoomed(hwnd) and time.monotonic() < deadline:
            time.sleep(0.05)
        if not user.IsZoomed(hwnd):
            raise RuntimeError('The owned window did not maximize')
        time.sleep(0.2)
        owned_fixture()
        raw_uia = backend._frame(backend.automation.ElementFromHandle(hwnd))
        rectangle = wintypes.RECT()
        if not user.GetWindowRect(hwnd, ctypes.byref(rectangle)):
            raise RuntimeError('The maximized Win32 fixture rectangle was unavailable')
        raw_win32 = {'x': rectangle.left, 'y': rectangle.top,
                     'width': rectangle.right - rectangle.left, 'height': rectangle.bottom - rectangle.top}
        maximized = backend.snapshot()
        visible = maximized['frontmost']['window']['frame']
        primary = maximized['display']['bounds']
        if maximized['frontmost']['pid'] != child.pid or not _inside(visible, primary) or not maximized['targets']:
            raise RuntimeError('The maximized owned window did not provide bounded visible targets')
        if any(not _inside(target['frame'], visible) or not _inside(target['frame'], primary) for target in maximized['targets']):
            raise RuntimeError('A maximized target escaped the visible primary window')
        geometry = {'rawUIAFrame': raw_uia, 'rawWin32Frame': raw_win32, 'visibleDWMFrame': visible,
                    'primaryBounds': primary, 'previousUIAContainmentWouldReject': not _inside(raw_uia, primary),
                    'maximizedObservationAccepted': True}

        owned_fixture()
        user.ShowWindow(hwnd, 9)
        if not user.SetWindowPos(hwnd, None, -100, 40, 600, 240, 0x0014):
            raise RuntimeError('The owned off-primary negative fixture could not be positioned')
        time.sleep(0.2)
        owned_fixture()
        try:
            backend.snapshot()
        except DesktopObservationError as error:
            if error.code != 'foreground_window_outside_primary':
                raise
            geometry['offPrimaryObservationRejected'] = True
        else:
            raise RuntimeError('A genuinely off-primary window was accepted')
        return {'status': 'passed', 'desktopInputSubmitted': submitted, 'fixturePID': child.pid,
                'checks': ['owned-foreground-process', 'focused-uia-edit', 'sendinput-text-readback', 'primary-png',
                           'uia-button-click-readback', 'maximized-visible-dwm-bounds', 'off-primary-window-rejected'],
                'geometry': geometry}
    finally:
        if hwnd:
            owner = wintypes.DWORD()
            user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
            if owner.value == child.pid:
                user.PostMessageW(hwnd, 0x0010, 0, 0)
        try:
            child.wait(timeout=3)
        except subprocess.TimeoutExpired:
            child.terminate(); child.wait(timeout=3)


if __name__ == '__main__':
    try:
        result = main()
        if result is not None:
            print(json.dumps(result))
    except Exception as error:
        print(json.dumps({'status': 'failed', 'reason': str(error)[:1000], 'verifiedOutcome': False}))
        raise SystemExit(1)
