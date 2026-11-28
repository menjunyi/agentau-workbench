#!/usr/bin/env python3
"""Windows WSL2 acceptance through headful Edge's normal visible controls.

Run only on a disposable interactive Windows runner. Test-only dependencies:
selenium, Pillow, imageio-ffmpeg. The server and its private provider key must
already be started inside WSL2; this script never reads or transmits that key.
"""
import argparse
import ctypes
import hashlib
import json
import pathlib
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
import uuid


CODE_TASK = (
    'Windows WSL2 acceptance: update calculator.mjs so exported add(a,b) throws '
    'TypeError when either argument is not a number. Preserve all existing numeric '
    'addition behavior. Add meaningful rejection tests to calculator.test.mjs while '
    'preserving its existing positive, negative and zero cases. Run '
    'node --test calculator.test.mjs in the dedicated project VM, inspect the '
    'actual result, and finish with the changed files and actual checks. '
    'Use the normal repository tools; do not operate the desktop for this task.'
)


class Recording:
    def __init__(self, directory, ffmpeg=None):
        self.directory = directory
        self.directory.mkdir(parents=True, exist_ok=False)
        self.frames = directory / 'video-frames'
        self.frames.mkdir()
        self.stop_event = threading.Event()
        self.count, self.errors = 0, []
        self.ffmpeg = ffmpeg or shutil.which('ffmpeg')
        if not self.ffmpeg:
            import imageio_ffmpeg
            self.ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
        if not pathlib.Path(self.ffmpeg).is_file():
            raise RuntimeError('A real ffmpeg executable is required for acceptance video')
        self.thread = threading.Thread(target=self.capture, daemon=True)

    def capture(self):
        from PIL import ImageGrab
        while not self.stop_event.is_set():
            started = time.monotonic()
            try:
                image = ImageGrab.grab(all_screens=False).convert('RGB')
                image.save(self.frames / ('frame-%06d.jpg' % self.count), quality=80)
                self.count += 1
            except Exception as error:
                self.errors.append(type(error).__name__)
                return
            self.stop_event.wait(max(0, .5 - (time.monotonic() - started)))

    def start(self):
        self.thread.start()

    def screenshot(self, name):
        from PIL import ImageGrab
        destination = self.directory / (name + '.png')
        ImageGrab.grab(all_screens=False).save(destination)
        return destination.name

    def close(self):
        self.stop_event.set()
        self.thread.join(10)
        if self.thread.is_alive() or self.errors or self.count < 2:
            raise RuntimeError('Native desktop recording did not produce complete frames')
        destination = self.directory / 'windows-wsl2-operation.mp4'
        result = subprocess.run([
            self.ffmpeg, '-hide_banner', '-loglevel', 'error', '-y', '-framerate', '2',
            '-i', str(self.frames / 'frame-%06d.jpg'), '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '23', '-movflags', '+faststart', str(destination)
        ], capture_output=True, text=True, timeout=180)
        if result.returncode or not destination.is_file() or destination.stat().st_size < 1000:
            raise RuntimeError('Desktop video encoding failed: ' + result.stderr[-500:])
        decoded = subprocess.run([self.ffmpeg, '-hide_banner', '-loglevel', 'error', '-i', str(destination),
                                  '-f', 'null', '-'], capture_output=True, text=True, timeout=180)
        if decoded.returncode:
            raise RuntimeError('The recorded operation video did not decode completely')
        shutil.rmtree(self.frames)
        return {'file': destination.name, 'frames': self.count, 'fps': 2, 'decodedCompletely': True,
                'sha256': hashlib.sha256(destination.read_bytes()).hexdigest()}


class Fixture:
    def __init__(self, repo, nonce):
        from ctypes import wintypes
        self.types = wintypes
        self.user = ctypes.WinDLL('user32', use_last_error=True)
        self.user.GetForegroundWindow.restype = wintypes.HWND
        self.user.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        self.user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        self.user.SendMessageTimeoutW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM,
                                                wintypes.UINT, wintypes.UINT, ctypes.POINTER(ctypes.c_size_t)]
        self.user.SendMessageTimeoutW.restype = wintypes.LPARAM
        self.user.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        self.child = subprocess.Popen([sys.executable, str(repo / 'desktop/windows_selftest.py'), '--fixture-window', nonce],
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        ready, error = [], []
        def read_ready():
            try:
                ready.append(json.loads(self.child.stdout.readline(1025)))
            except Exception as failure:
                error.append(type(failure).__name__)
        thread = threading.Thread(target=read_ready, daemon=True)
        thread.start(); thread.join(15)
        self.info = ready[0] if ready else None
        if thread.is_alive() or error or not self.info or self.info.get('pid') != self.child.pid:
            self.close()
            raise RuntimeError('The child-owned Win32 fixture did not become ready')
        self.nonce = nonce
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if int(self.user.GetForegroundWindow() or 0) == self.info['hwnd']:
                break
            time.sleep(.05)
        else:
            self.close()
            raise RuntimeError('Windows did not foreground the newly created owned fixture')

    def readback(self):
        if self.child.poll() is not None or not self.info:
            raise RuntimeError('The owned desktop fixture closed before verification')
        owner = self.types.DWORD()
        self.user.GetWindowThreadProcessId(self.info['hwnd'], ctypes.byref(owner))
        if owner.value != self.child.pid:
            raise RuntimeError('The fixture window no longer belongs to its child process')
        buffer, received = ctypes.create_unicode_buffer(4097), ctypes.c_size_t()
        if not self.user.SendMessageTimeoutW(self.info['edit'], 0x000D, len(buffer), ctypes.cast(buffer, ctypes.c_void_p).value,
                                            2, 1000, ctypes.byref(received)):
            raise RuntimeError('The owned EDIT control did not return a text readback')
        title = ctypes.create_unicode_buffer(513)
        self.user.GetWindowTextW(self.info['hwnd'], title, len(title))
        return {'text': buffer.value, 'title': title.value}

    def close(self):
        if self.info:
            owner = self.types.DWORD()
            self.user.GetWindowThreadProcessId(self.info['hwnd'], ctypes.byref(owner))
            if owner.value == self.child.pid:
                self.user.PostMessageW(self.info['hwnd'], 0x0010, 0, 0)
        try:
            self.child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.child.terminate()
            self.child.wait(timeout=5)


class Browser:
    def __init__(self, url, recorder, timeout):
        from selenium import webdriver
        from selenium.webdriver.common.by import By
        from selenium.webdriver.common.keys import Keys
        from selenium.webdriver.support.ui import WebDriverWait, Select
        from selenium.webdriver.support import expected_conditions
        from selenium.webdriver.common.action_chains import ActionChains
        from selenium.webdriver.common.actions.wheel_input import ScrollOrigin
        self.By, self.Keys, self.Select, self.ActionChains = By, Keys, Select, ActionChains
        self.ScrollOrigin = ScrollOrigin
        self.conditions = expected_conditions
        options = webdriver.EdgeOptions()
        options.add_argument('--start-maximized')
        options.add_argument('--no-first-run')
        self.driver = webdriver.Edge(options=options)
        self.wait = WebDriverWait(self.driver, timeout, poll_frequency=.5)
        self.recorder, self.timeout = recorder, timeout
        try:
            self.driver.get(url)
            self.wait.until(lambda _: self.element('new').is_enabled() and self.element('status').text != 'Loading')
        except Exception:
            self.driver.quit()
            raise

    def element(self, identifier):
        return self.driver.find_element(self.By.ID, identifier)

    def screenshot(self, name):
        self.driver.save_screenshot(str(self.recorder.directory / (name + '-browser.png')))
        self.recorder.screenshot(name + '-desktop')

    def new_session(self):
        old = self.driver.current_url
        self.element('new').click()
        self.wait.until(lambda _: self.driver.current_url != old and self.element('prompt').is_enabled())
        self.wait.until(lambda _: self.element('status').text == 'Ready')

    def settings(self, desktop=False):
        def count():
            return len(self.driver.find_elements(self.By.CSS_SELECTOR, '#conversation article.settings'))
        for identifier, value in [('maxTokens', '4096'), ('maxSteps', '30')]:
            field = self.element(identifier)
            if field.get_attribute('value') == value:
                continue
            before = count()
            field.click(); field.send_keys(self.Keys.CONTROL, 'a'); field.send_keys(value); field.send_keys(self.Keys.TAB)
            self.wait.until(lambda _: count() > before)
        if self.Select(self.element('effort')).first_selected_option.text != 'low':
            before = count()
            self.Select(self.element('effort')).select_by_visible_text('low')
            self.wait.until(lambda _: count() > before)
        if desktop:
            self.wait.until(lambda _: self.element('computer').is_enabled())
            if not self.element('computer').is_selected():
                before = count()
                self.element('computer').click()
                self.wait.until(lambda _: count() > before)
        self.wait.until(lambda _: self.element('computer').is_selected() is desktop)
        self.driver.refresh()
        self.wait.until(lambda _: self.element('prompt').is_enabled() and self.element('maxTokens').get_attribute('value') == '4096'
                        and self.element('maxSteps').get_attribute('value') == '30'
                        and self.Select(self.element('effort')).first_selected_option.text == 'low'
                        and self.element('computer').is_selected() is desktop)

    def submit(self, task):
        self.element('prompt').click()
        self.element('prompt').send_keys(task)
        self.element('send').click()

    def delivered(self):
        def finished(_):
            status = self.element('status').text
            if status in ('Error', 'Blocked', 'Needs input', 'Continue needed', 'Stopped', 'Interrupted'):
                raise RuntimeError('The workbench did not deliver the task: ' + status + '. ' + self.element('error').text[:500])
            return status == 'Increment delivered' and self.element('send').is_enabled()
        self.wait.until(finished)
        if not self.driver.find_elements(self.By.CSS_SELECTOR, '#conversation article.completion'):
            raise RuntimeError('The normal UI did not show a saved completion receipt')

    def visible_results(self):
        results = []
        for element in self.driver.find_elements(self.By.CSS_SELECTOR, '#conversation article.tool_result'):
            header = element.find_element(self.By.CSS_SELECTOR, '.message-head span').text
            if header not in ('Tool result · shell', 'Tool result · computer_observe', 'Tool result · computer_action'):
                continue
            try:
                details = element.find_element(self.By.CSS_SELECTOR, 'details.tool-metadata')
                if details.get_attribute('open') is None:
                    summary = details.find_element(self.By.TAG_NAME, 'summary')
                    self.ActionChains(self.driver).scroll_to_element(summary).perform()
                    html = self.driver.find_element(self.By.TAG_NAME, 'html')
                    scroll_top = html.get_property('scrollTop')
                    header_rect = self.driver.find_element(self.By.TAG_NAME, 'header').rect
                    composer = self.element('composer').rect
                    safe_top = header_rect['y'] - scroll_top + header_rect['height'] + 8
                    safe_bottom = composer['y'] - scroll_top - 8
                    if safe_bottom <= safe_top:
                        raise RuntimeError('The sticky UI leaves no visible space for its result disclosure')
                    target = summary.rect
                    delta = round(target['y'] - scroll_top + target['height'] / 2 - (safe_top + safe_bottom) / 2)
                    # Wheel over the outer margin, outside the nested event scroller.
                    main_rect = self.driver.find_element(self.By.TAG_NAME, 'main').rect
                    margin_x = round(main_rect['x'] - html.get_property('scrollLeft') + 12)
                    self.ActionChains(self.driver).scroll_from_origin(self.ScrollOrigin.from_viewport(margin_x, 120), 0, delta).perform()
                    def exposed(_):
                        offset = html.get_property('scrollTop')
                        top = self.driver.find_element(self.By.TAG_NAME, 'header').rect
                        bottom = self.element('composer').rect
                        position = summary.rect
                        center = position['y'] - offset + position['height'] / 2
                        return top['y'] - offset + top['height'] + 8 < center < bottom['y'] - offset - 8
                    self.wait.until(exposed)
                    summary.click()
                result = json.loads(details.find_element(self.By.TAG_NAME, 'pre').text)['result']
            except (ValueError, TypeError):
                result = None
            results.append((header, result))
        return results

    def save_conversation(self, name):
        text = self.element('conversation').text
        (self.recorder.directory / (name + '-visible-conversation.txt')).write_text(text, encoding='utf-8')
        return text

    def reload_receipt(self):
        before = self.driver.current_url
        self.driver.refresh()
        self.delivered()
        if self.driver.current_url != before:
            raise RuntimeError('Reload did not preserve the selected saved session')

    def file(self, name):
        previous = self.wait.until(lambda _: self.driver.find_elements(self.By.CSS_SELECTOR, '#files button'))[0]
        self.element('refreshFiles').click()
        self.wait.until(self.conditions.staleness_of(previous))
        def target(_):
            return next((element for element in self.driver.find_elements(self.By.CSS_SELECTOR, '#files button') if element.text == name), None)
        self.wait.until(target).click()
        self.wait.until(lambda _: self.element('fileContent').is_displayed() and
                        self.element('fileContent').text.split('\n', 1)[0].rsplit('/', 1)[-1] == name)
        self.ActionChains(self.driver).scroll_to_element(self.element('fileContent')).perform()
        return self.element('fileContent').text

    def close(self):
        try:
            stop = self.element('stop')
            if stop.is_enabled():
                stop.click()
        except Exception:
            pass
        self.driver.quit()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', default='http://127.0.0.1:18820/')
    parser.add_argument('--evidence', type=pathlib.Path, required=True)
    parser.add_argument('--distribution', default='Ubuntu-24.04')
    parser.add_argument('--linux-user', default='tester')
    parser.add_argument('--checkout', default='/home/tester/code/agentau-workbench')
    parser.add_argument('--code-task-file', type=pathlib.Path)
    parser.add_argument('--code-file', default='calculator.mjs')
    parser.add_argument('--code-expect-text', default='TypeError')
    parser.add_argument('--timeout', type=int, default=900)
    parser.add_argument('--ffmpeg')
    args = parser.parse_args()
    address = urllib.parse.urlsplit(args.url)
    if address.scheme != 'http' or address.hostname not in ('127.0.0.1', 'localhost') or address.username or address.password or address.query or address.fragment:
        raise ValueError('Acceptance must start at the local workbench entry point without credentials or session parameters')
    if platform.system() != 'Windows':
        raise RuntimeError('This acceptance requires a real interactive Windows desktop and WSL2 server')
    if not 30 <= args.timeout <= 1800:
        raise ValueError('The per-task timeout must be between30 and1800 seconds')
    ctypes.WinDLL('user32').SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    recorder, browser, fixture = None, None, None
    result = {'status': 'failed', 'normalBrowserControls': True, 'providerKeyHandledByScript': False,
              'configuredWSL': {'distribution': args.distribution, 'user': args.linux_user, 'checkout': args.checkout}}
    phase = 'start'
    nonce = uuid.uuid4().hex[:12]
    desktop_text = 'Harness 测试成功 ' + nonce
    try:
        recorder = Recording(args.evidence.resolve(), args.ffmpeg)
        recorder.start()
        browser = Browser(args.url, recorder, args.timeout)
        phase = 'coding'
        browser.new_session(); browser.settings()
        browser.screenshot('01-coding-entry')
        task = args.code_task_file.read_text(encoding='utf-8') if args.code_task_file else CODE_TASK
        browser.submit(task)
        browser.delivered()
        checks = [value for header, value in browser.visible_results() if header == 'Tool result · shell'
                  and isinstance(value, dict) and value.get('runner') == 'lima' and value.get('exitCode') == 0
                  and re.search(r'(?m)^# tests (?:[4-9]|[1-9][0-9]+)\s*$', value.get('output', ''))
                  and re.search(r'(?m)^# fail 0\s*$', value.get('output', ''))]
        if not checks:
            raise RuntimeError('The visible UI did not show the real VM Node test run with at least4 passing cases')
        browser.save_conversation('coding')
        browser.screenshot('02-coding-delivered')
        source = browser.file(args.code_file)
        if args.code_expect_text not in source:
            raise RuntimeError('The code change was not visible in the normal project-file viewer')
        (recorder.directory / 'model-created-code-visible.txt').write_text(source, encoding='utf-8')
        browser.screenshot('03-code-file')
        browser.reload_receipt()
        if browser.file(args.code_file) != source:
            raise RuntimeError('The visible code did not persist after a normal browser reload')
        browser.screenshot('04-code-reloaded')
        result['coding'] = {'deliveredInUI': True, 'savedCodeReopened': True, 'reloadPreservedSession': True,
                            'vmNodeTestReceiptVisible': True,
                            'visibleFile': args.code_file, 'visibleFileSHA256': hashlib.sha256(source.encode()).hexdigest(),
                            'independentVMTest': 'Verified separately by the workflow; this script does not submit shell tasks through an API.'}
        phase = 'desktop'
        browser.new_session(); browser.settings(desktop=True)
        browser.screenshot('05-desktop-enabled')
        desktop_task = (
            'Windows WSL2 desktop acceptance. I will bring a neutral Win32 fixture window to the foreground '
            'immediately after sending this task. Use computer_observe with actual AgentAU image analysis '
            'to inspect that fixture. Type the exact text ' + json.dumps(desktop_text, ensure_ascii=False) +
            ' into its initially focused empty edit field. Observe again, use the fresh observed '
            'target to click the button labeled Apply fixture, and observe once more to verify '
            'the typed text and changed window title. Report what you actually observe, then finish '
            'this task. Use only computer_observe and computer_action for desktop work. Do not use '
            'shell commands, files, or another application to perform desktop actions. Do not close '
            'the fixture or operate the browser; the test will verify its text and button receipt.'
        )
        browser.submit(desktop_task)
        repo = pathlib.Path(__file__).resolve().parents[2]
        fixture = Fixture(repo, nonce)
        recorder.screenshot('06-owned-fixture-ready')
        browser.delivered()
        # Reading background-page DOM does not move desktop focus from the fixture.
        native = fixture.readback()
        if native != {'text': desktop_text, 'title': 'AgentAU fixture clicked ' + nonce}:
            raise RuntimeError('The actual Win32 text/button readback does not match the model task')
        recorder.screenshot('07-model-desktop-result')
        result['desktop'] = {'explicitSessionOptIn': True, 'actualText': native['text'],
                             'actualWindowTitle': native['title'], 'exactNativeReadbackVerified': True}
        observations, actions, text_reviews, receipt_sequence = [], [], [], []
        for header, value in browser.visible_results():
            if not isinstance(value, dict):
                continue
            if header == 'Tool result · computer_observe' and isinstance(value.get('analysis'), dict):
                observations.append({'imageSHA256': value.get('capture', {}).get('image', {}).get('sha256'),
                                     'summary': value['analysis'].get('summary'), 'actionableTargetCount': value.get('actionableTargetCount')})
                receipt_sequence.append('observe')
            if header == 'Tool result · computer_action' and value.get('submitted') is True:
                actions.append(value.get('action'))
                receipt_sequence.append(value.get('action'))
                if value.get('action') == 'type':
                    review = value.get('textInputReview', {})
                    if review.get('scope') != 'direct_literal' or review.get('checkedAction') != 'type':
                        raise RuntimeError('The submitted text did not pass the direct-literal admission check')
                    if not re.fullmatch('[a-f0-9]{64}', review.get('contextSHA256', '')):
                        raise RuntimeError('The literal admission receipt has no bound human-context hash')
                    text_reviews.append(review)
        result['desktop'].update(validatedImageAnalyses=observations, submittedActions=actions,
                                 receiptSequence=receipt_sequence, textInputReviews=text_reviews)
        if len(observations) < 3 or 'type' not in actions or 'click' not in actions:
            raise RuntimeError('The visible UI did not contain the required image-analysis/type/click/reobservation receipts')
        expected_sequence = iter(['observe', 'type', 'observe', 'click', 'observe'])
        required = next(expected_sequence)
        for receipt in receipt_sequence:
            if receipt == required:
                required = next(expected_sequence, None)
        if required is not None or receipt_sequence[-1] != 'observe':
            raise RuntimeError('Real accepted observation receipts must follow the type and click actions in order')
        browser.save_conversation('desktop')
        browser.screenshot('08-desktop-browser-receipt')
        browser.reload_receipt()
        if not browser.element('computer').is_selected():
            raise RuntimeError('The explicit desktop opt-in did not persist after reload')
        if fixture.readback() != native:
            raise RuntimeError('The independent desktop readback changed after browser reload')
        browser.screenshot('09-desktop-reloaded')
        result['desktop'].update({'explicitSessionOptIn': True, 'modelNativeType': True, 'modelNativeClick': True,
                             'actualText': native['text'], 'buttonEventVerified': True, 'reloadPreservedSession': True,
                             'validatedImageAnalyses': observations, 'submittedActions': actions,
                             'directLiteralReviewVerified': bool(text_reviews), 'textInputReviews': text_reviews,
                             'realPostInputObservationVerified': True})
        result['status'] = 'passed'
        phase = 'complete'
    except Exception as error:
        result['phase'] = phase
        result['reason'] = str(error)[:1000]
        if recorder:
            try:
                recorder.screenshot('failure')
            except Exception:
                pass
        if browser:
            try:
                browser.save_conversation('failure')
            except Exception:
                pass
    finally:
        if browser:
            try:
                browser.close()
            except Exception as error:
                result['cleanupError'] = type(error).__name__
                result['status'] = 'failed'
        if fixture:
            fixture.close()
        if recorder:
            try:
                result['video'] = recorder.close()
            except Exception as error:
                result['videoError'] = str(error)[:500]
                result['status'] = 'failed'
        args.evidence.mkdir(parents=True, exist_ok=True)
        (args.evidence / 'ui-result.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(result))
    return 0 if result['status'] == 'passed' else 1


if __name__ == '__main__':
    raise SystemExit(main())
