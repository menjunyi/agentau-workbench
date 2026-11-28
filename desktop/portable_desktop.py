#!/usr/bin/env python3
"""Bounded native desktop transport. No model inference, shell, or coordinate API."""
import base64
import copy
import hashlib
import json
import math
import os
import platform
import re
import signal
import socket
import sys
import time
import uuid

MAX_INPUT = 131072
MAX_IMAGE = 10000000
ACTIONS = {'click': (), 'double_click': (), 'move': (), 'drag': ('endTargetID',),
           'type': ('text',), 'key': ('key',), 'scroll': ('amount',)}


def unique_object(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError('Duplicate JSON field')
        value[key] = item
    return value


def parse_json(text):
    return json.loads(text, object_pairs_hook=unique_object)


def exact(value, fields):
    if not isinstance(value, dict) or set(value) != set(fields):
        raise ValueError('Unexpected native request fields')


def bounded_text(value, maximum, nonempty=False):
    if not isinstance(value, str) or len(value) > maximum or '\0' in value or (nonempty and not value):
        raise ValueError('Invalid bounded native text')
    return value


def rectangle(value):
    exact(value, ('x', 'y', 'width', 'height'))
    if any(type(number) not in (int, float) or not math.isfinite(number) or abs(number) > 1000000 for number in value.values()):
        raise ValueError('Invalid native rectangle')
    if value['width'] <= 0 or value['height'] <= 0:
        raise ValueError('Empty native rectangle')


def inside(child, parent):
    return child['x'] >= parent['x'] and child['y'] >= parent['y'] and child['x'] + child['width'] <= parent['x'] + parent['width'] and child['y'] + child['height'] <= parent['y'] + parent['height']


def identifier(value, expression):
    if not isinstance(value, str) or not re.fullmatch(expression, value):
        raise ValueError('Invalid native identifier')


def validate_target(target):
    exact(target, ('id', 'role', 'subrole', 'label', 'frame', 'path', 'enabled', 'protected', 'focused'))
    identifier(target['id'], r'ax-[A-Za-z0-9_-]{1,64}')
    identifier(target['role'], r'AX[A-Za-z0-9]{1,62}')
    if target['subrole'] is not None:
        identifier(target['subrole'], r'AX[A-Za-z0-9]{1,62}')
    bounded_text(target['label'], 256)
    rectangle(target['frame'])
    exact(target['path'], ('kind', 'indices'))
    if target['path']['kind'] not in ('focused', 'window_children') or not isinstance(target['path']['indices'], list) or len(target['path']['indices']) > 16 or any(type(index) is not int or not 0 <= index <= 4095 for index in target['path']['indices']):
        raise ValueError('Invalid native target path')
    if target['path']['kind'] == 'focused' and target['path']['indices']:
        raise ValueError('Focused target cannot supply a tree path')
    if any(type(target[key]) is not bool for key in ('enabled', 'protected', 'focused')):
        raise ValueError('Invalid target flags')
    if target['path']['kind'] == 'focused' and not target['focused']:
        raise ValueError('Focused locator must identify the observed focus')
    if target['protected'] and target['label']:
        raise ValueError('Protected target must omit text')


def validate_body(body):
    action = body.get('action') if isinstance(body, dict) else None
    if action not in ACTIONS:
        raise ValueError('Unsupported desktop action')
    exact(body, ('action', 'observationID', 'targetID', 'requiredCurrentMetadata') + ACTIONS[action])
    identifier(body['observationID'], r'[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}')
    identifier(body['targetID'], r'ax-[A-Za-z0-9_-]{1,64}')
    proof = body['requiredCurrentMetadata']
    exact(proof, ('version', 'observationID', 'capturedAtUptimeMs', 'display', 'frontmost', 'targets', 'focusedTargetID'))
    if type(proof['version']) is not int or proof['version'] != 1 or proof['observationID'] != body['observationID']:
        raise ValueError('Native observation identity mismatch')
    if type(proof['capturedAtUptimeMs']) not in (int, float) or not math.isfinite(proof['capturedAtUptimeMs']) or proof['capturedAtUptimeMs'] < 0:
        raise ValueError('Invalid native capture clock')
    exact(proof['display'], ('id', 'primary', 'bounds'))
    if proof['display']['primary'] is not True:
        raise ValueError('Only the primary display is supported')
    bounded_text(proof['display']['id'], 128, True)
    rectangle(proof['display']['bounds'])
    front = proof['frontmost']
    exact(front, ('pid', 'startedAtMs', 'bundleID', 'window'))
    if type(front['pid']) is not int or not 1 < front['pid'] <= 2147483647 or type(front['startedAtMs']) not in (int, float) or not math.isfinite(front['startedAtMs']) or front['startedAtMs'] <= 0:
        raise ValueError('Invalid foreground process identity')
    if front['bundleID'] is not None:
        bounded_text(front['bundleID'], 255, True)
    exact(front['window'], ('index', 'role', 'label', 'frame'))
    if type(front['window']['index']) is not int or not 0 <= front['window']['index'] <= 255 or front['window']['role'] != 'AXWindow':
        raise ValueError('Invalid foreground window')
    bounded_text(front['window']['label'], 512)
    rectangle(front['window']['frame'])
    if not inside(front['window']['frame'], proof['display']['bounds']):
        raise ValueError('Foreground window leaves primary display')
    targets = proof['targets']
    if not isinstance(targets, list) or not 1 <= len(targets) <= 2:
        raise ValueError('Invalid action target count')
    ids = set()
    for target in targets:
        validate_target(target)
        if target['id'] in ids or not target['enabled'] or target['protected'] or target['role'] == 'AXSecureTextField' or target['subrole'] == 'AXSecureTextField':
            raise ValueError('Protected, disabled or duplicated action target')
        ids.add(target['id'])
        if not inside(target['frame'], front['window']['frame']) or not inside(target['frame'], proof['display']['bounds']):
            raise ValueError('Target leaves foreground window')
    if sum(target['focused'] for target in targets) > 1:
        raise ValueError('Ambiguous focused target')
    if proof['focusedTargetID'] is not None:
        identifier(proof['focusedTargetID'], r'ax-[A-Za-z0-9_-]{1,64}')
    if body['targetID'] not in ids or action == 'drag' and body['endTargetID'] not in ids:
        raise ValueError('Action target was not supplied by the observation')
    target = next(target for target in targets if target['id'] == body['targetID'])
    if action in ('type', 'key') and (proof['focusedTargetID'] != body['targetID'] or not target['focused']):
        raise ValueError('Keyboard input requires the observed focused control')
    if action == 'type':
        bounded_text(body['text'], 4096, True)
    elif action == 'key':
        bounded_text(body['key'], 64, True)
        if '\n' in body['key'] or '\r' in body['key']:
            raise ValueError('Invalid key chord')
    elif action == 'scroll' and (type(body['amount']) is not int or not 0 < abs(body['amount']) <= 1000):
        raise ValueError('Invalid scroll amount')
    return body


class Permit:
    def __init__(self, bridge, body_json):
        exact(bridge, ('host', 'port', 'token', 'bodySHA256'))
        if bridge['host'] != '127.0.0.1' or type(bridge['port']) is not int or not 1024 <= bridge['port'] <= 65535:
            raise ValueError('Authorization must use the controller loopback bridge')
        identifier(bridge['token'], r'[a-f0-9]{64}')
        identifier(bridge['bodySHA256'], r'[a-f0-9]{64}')
        self.digest = hashlib.sha256(body_json.encode('utf-8')).hexdigest()
        if bridge['bodySHA256'] != self.digest:
            raise ValueError('Native action body does not match its permit')
        self.socket = socket.create_connection((bridge['host'], bridge['port']), timeout=1)
        self.reader = self.socket.makefile('rb')
        self.socket.sendall((json.dumps({'token': bridge['token'], 'bodySHA256': self.digest}) + '\n').encode())
        self.response()

    def response(self):
        line = self.reader.readline(1025)
        if len(line) > 1024 or not line.endswith(b'\n'):
            raise ValueError('Authorization bridge did not return a bounded receipt')
        result = parse_json(line.decode())
        exact(result, ('granted', 'bodySHA256'))
        if result['granted'] is not True or result['bodySHA256'] != self.digest:
            raise ValueError('Desktop authorization was revoked')

    def check(self):
        self.socket.sendall(b'{"check":true}\n')
        self.response()

    def close(self):
        self.reader.close()
        self.socket.close()


def native_platform():
    if platform.system() == 'Windows':
        return 'windows'
    if platform.system() == 'Linux':
        return 'linux-x11'
    return None


def backend_type():
    if native_platform() == 'windows':
        from windows_backend import WindowsBackend
        return WindowsBackend
    if native_platform() == 'linux-x11':
        from linux_x11 import LinuxBackend
        return LinuxBackend
    raise RuntimeError('Portable desktop supports Windows and Linux X11 only; macOS uses its native helper.')


def doctor():
    selected = native_platform()
    try:
        report = backend_type().doctor()
        return {'available': bool(report['available']), 'platform': selected, 'reason': report.get('reason', ''), 'dependencies': report.get('dependencies', {}), 'checksOnly': True}
    except Exception as error:
        return {'available': False, 'platform': selected, 'reason': str(error)[:1000], 'dependencies': {}, 'checksOnly': True}


def observe(backend):
    before = backend.snapshot()
    png, width, height = backend.png()
    after = backend.snapshot()
    if before['display'] != after['display'] or before['frontmost'] != after['frontmost']:
        raise ValueError('Foreground window changed during screen capture; observe again')
    if not 33 <= len(png) <= MAX_IMAGE or not 0 < width <= 20000 or not 0 < height <= 20000 or width * height > 100000000:
        raise ValueError('Screen capture exceeds supported image limits')
    capture = {'version': 1, 'captureID': str(uuid.uuid4()), 'capturedAtUptimeMs': time.monotonic() * 1000,
               'image': {'mimeType': 'image/png', 'sha256': hashlib.sha256(png).hexdigest(), 'byteLength': len(png), 'pixelWidth': width, 'pixelHeight': height},
               'display': after['display'], 'frontmost': after['frontmost'], 'targets': after['targets']}
    return {'capture': capture, 'imageBase64': base64.b64encode(png).decode('ascii'), 'diagnostics': {'capabilities': {'checksOnly': True}}}


def revalidate(backend, body):
    proof = body['requiredCurrentMetadata']
    age = time.monotonic() * 1000 - proof['capturedAtUptimeMs']
    if not 0 <= age <= 120000:
        raise ValueError('Desktop observation expired')
    current = backend.snapshot()
    if current['display'] != proof['display'] or current['frontmost'] != proof['frontmost']:
        raise ValueError('Foreground process, window or display changed; no input submitted')
    for target in proof['targets']:
        actual = next((item for item in current['targets'] if item['id'] == target['id']), None)
        # A mouse press can focus the same control. Keyboard input still binds focus.
        fields = tuple(target) if body['action'] in ('type', 'key') else tuple(key for key in target if key != 'focused')
        if actual is None or any(actual.get(key) != target[key] for key in fields):
            raise ValueError('Native target, frame, label or focus changed; no input submitted')
    if body['action'] in ('type', 'key'):
        focused = [item['id'] for item in current['targets'] if item['focused']]
        if focused != [proof['focusedTargetID']]:
            raise ValueError('Keyboard focus changed; no input submitted')
    return current


def action(backend, request):
    exact(request, ('command', 'bodyJSON', 'bridge'))
    bounded_text(request['bodyJSON'], 32768, True)
    body = validate_body(parse_json(request['bodyJSON']))
    permit = Permit(request['bridge'], request['bodyJSON'])
    try:
        def check():
            permit.check()
            revalidate(backend, body)
            permit.check()
        check()
        target = next(item for item in body['requiredCurrentMetadata']['targets'] if item['id'] == body['targetID'])
        end = next((item for item in body['requiredCurrentMetadata']['targets'] if item['id'] == body.get('endTargetID')), None)
        result = backend.perform(body['action'], target, end_target=end, text=body.get('text'), key=body.get('key'), amount=body.get('amount'), check=check)
        return {'submitted': result['submitted'], 'interrupted': result.get('interrupted', False), 'action': body['action'], 'observationInvalidated': True, 'verifiedOutcome': False,
                'note': 'Observe again to verify the visible result. Event submission is not proof of a UI change.'}
    finally:
        permit.close()


def selftest():
    checks = []
    try:
        parse_json('{"x":1,"x":2}')
        raise AssertionError('Duplicate field accepted')
    except ValueError:
        pass
    checks.append('duplicate-json-rejected')
    for value in ({'action': 'shell'}, {'action': 'click', 'x': 1, 'y': 2}):
        try:
            validate_body(value)
            raise AssertionError('Unbound action accepted')
        except ValueError:
            pass
    checks += ['arbitrary-action-rejected', 'raw-coordinate-action-rejected']
    with open(os.path.join(os.path.dirname(__file__), 'fixtures', 'focused-observation.json'), encoding='utf-8') as source:
        proof = parse_json(source.read())
    proof['capturedAtUptimeMs'] = time.monotonic() * 1000
    body = {'action': 'type', 'observationID': proof['observationID'], 'targetID': proof['focusedTargetID'], 'requiredCurrentMetadata': proof, 'text': 'Neutral fixture text'}
    validate_body(body)
    current = {key: copy.deepcopy(proof[key]) for key in ('display', 'frontmost', 'targets')}
    class Fixture:
        def snapshot(self):
            return current
    revalidate(Fixture(), body)
    checks.append('fresh-native-proof-accepted')
    mutations = [
        ('foreground-process-change-rejected', lambda item: item['frontmost'].__setitem__('pid', 43)),
        ('process-restart-rejected', lambda item: item['frontmost'].__setitem__('startedAtMs', 1700000000001)),
        ('window-movement-rejected', lambda item: item['frontmost']['window']['frame'].__setitem__('x', 101)),
        ('target-label-change-rejected', lambda item: item['targets'][0].__setitem__('label', 'Different control')),
        ('target-movement-rejected', lambda item: item['targets'][0]['frame'].__setitem__('x', 121)),
        ('target-focus-change-rejected', lambda item: item['targets'][0].__setitem__('focused', False)),
        ('target-protection-change-rejected', lambda item: item['targets'][0].__setitem__('protected', True)),
        ('display-change-rejected', lambda item: item['display'].__setitem__('id', 'different-display'))
    ]
    for name, mutate in mutations:
        current = {key: copy.deepcopy(proof[key]) for key in ('display', 'frontmost', 'targets')}
        mutate(current)
        try:
            revalidate(Fixture(), body)
            raise AssertionError(name)
        except ValueError:
            checks.append(name)
    current = {key: copy.deepcopy(proof[key]) for key in ('display', 'frontmost', 'targets')}
    current['targets'][0]['focused'] = False
    mouse_body = {**body, 'action': 'click'}
    revalidate(Fixture(), mouse_body)
    checks.append('same-mouse-target-focus-transition-accepted')
    current = {key: copy.deepcopy(proof[key]) for key in ('display', 'frontmost', 'targets')}
    body['requiredCurrentMetadata']['capturedAtUptimeMs'] = time.monotonic() * 1000 - 120001
    try:
        revalidate(Fixture(), body)
        raise AssertionError('Expired observation accepted')
    except ValueError:
        checks.append('expired-observation-rejected')
    import linux_x11
    original_run = linux_x11.run
    try:
        for operation in ('click', 'drag'):
            events = []
            def interrupted_event(arguments):
                events.append(arguments)
                if arguments[0] == 'mousedown':
                    raise InterruptedError('Synthetic interruption after mouse down')
                return ''
            linux_x11.run = interrupted_event
            target = proof['targets'][0]
            result = linux_x11.LinuxBackend.__new__(linux_x11.LinuxBackend).perform(operation, target, end_target=target)
            if not result['interrupted'] or not any(event[0] == 'mouseup' for event in events):
                raise AssertionError('Interrupted native press did not attempt release')
            checks.append('interrupted-' + operation + '-attempts-release')
        for operation, arguments in (('key', {'key': 'ctrl+a'}), ('type', {'text': 'fixture'})):
            events = []
            def interrupted_keyboard(arguments):
                events.append(arguments)
                if arguments[0] in ('keydown', 'type'):
                    raise InterruptedError('Synthetic interruption during keyboard input')
                return ''
            linux_x11.run = interrupted_keyboard
            try:
                linux_x11.LinuxBackend.__new__(linux_x11.LinuxBackend).perform(operation, proof['targets'][0], **arguments)
            except InterruptedError:
                pass
            if not any(event[0] == 'keyup' for event in events):
                raise AssertionError('Interrupted native keyboard input did not attempt release')
            checks.append('interrupted-' + operation + '-attempts-release')
    finally:
        linux_x11.run = original_run
    return {'ok': True, 'desktopInputSubmitted': False, 'checks': checks}


def main():
    if len(sys.argv) == 2 and sys.argv[1] in ('doctor', 'selftest'):
        request = {'command': sys.argv[1]}
    else:
        raw = sys.stdin.buffer.read(MAX_INPUT + 1)
        if len(raw) > MAX_INPUT:
            raise ValueError('Native request exceeds its bound')
        request = parse_json(raw.decode('utf-8'))
    command = request.get('command') if isinstance(request, dict) else None
    if command == 'selftest':
        exact(request, ('command',))
        return selftest()
    if command in ('doctor', 'permissions'):
        exact(request, ('command',))
        report = doctor()
        if command == 'doctor':
            return report
        return {'available': report['available'], 'platform': report['platform'], 'reason': report['reason'], 'screenRecording': report['available'], 'accessibility': report['available'],
                'checksOnly': True, 'requestedScreen': False, 'requestedAccessibility': False, 'note': 'This checks the current desktop session. It does not grant OS permissions or enable this session automatically.'}
    if command not in ('observe', 'action'):
        raise ValueError('Unsupported native command')
    report = doctor()
    if not report['available']:
        raise RuntimeError(report['reason'])
    backend = backend_type()()
    if command == 'observe':
        exact(request, ('command',))
        return observe(backend)
    return action(backend, request)


if __name__ == '__main__':
    def interrupted(_number, _frame):
        raise InterruptedError('Desktop operation interrupted')
    signal.signal(signal.SIGTERM, interrupted)
    try:
        result = main()
        print(json.dumps(result, ensure_ascii=True, separators=(',', ':')))
    except Exception as error:
        code = getattr(error, 'code', None)
        known = {'foreground_window_outside_primary', 'foreground_window_changed', 'foreground_window_unavailable',
                 'foreground_geometry_unavailable', 'desktop_locked'}
        print(json.dumps({'error': str(error)[:1000], **({'errorCode': code} if code in known else {}),
                          'submitted': False, 'verifiedOutcome': False, 'inputOutcomeUncertainOnTransportFailure': True}, separators=(',', ':')))
        sys.exit(1)
