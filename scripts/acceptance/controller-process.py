#!/usr/bin/env python3
"""Start/stop only the disposable WSL acceptance controller; never persist its key."""
import argparse
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
import urllib.request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['start', 'stop'])
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    state = root / '.local'
    pid_file = state / 'wsl-acceptance-controller.json'
    if os.getuid() == 0:
        raise RuntimeError('The acceptance controller must run as the regular WSL user.')
    if args.command == 'stop':
        if not pid_file.exists():
            print(json.dumps({'stopped': True, 'controllerWasStarted': False}))
            return
        record = json.loads(pid_file.read_text())
        pid = record['pid']
        command_file = Path('/proc') / str(pid) / 'cmdline'

        def current_command():
            try:
                return command_file.read_bytes()
            except FileNotFoundError:
                return b''

        command = current_command()
        if command:
            if str(root / 'server.mjs').encode() not in command.split(b'\0'):
                raise RuntimeError('The recorded PID is not the acceptance server; refusing to signal it.')
            try:
                if command_file.stat().st_uid != os.getuid():
                    raise RuntimeError('The acceptance server has a different owner.')
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            except FileNotFoundError:
                pass
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                if not current_command():
                    break
                time.sleep(0.1)
            else:
                raise RuntimeError('The acceptance server did not exit after its stop request.')
        pid_file.unlink()
        print(json.dumps({'stopped': True, 'pid': pid, 'exitVerified': True}))
        return
    if pid_file.exists():
        raise RuntimeError('A controller record already exists; stop that test instance first.')
    key = sys.stdin.read(8193).strip()
    if not key or len(key) > 8192 or any(ord(character) < 33 for character in key):
        raise RuntimeError('Supply the provider key privately through standard input.')
    state.mkdir(mode=0o700, exist_ok=True)
    environment = {name: value for name, value in os.environ.items()
                   if not any(marker in name.upper() for marker in ('API_KEY', 'AUTH_TOKEN', 'SECRET_ACCESS', 'SESSION_TOKEN'))}
    environment['AGENTAUS_API_KEY'] = key
    descriptor = os.open(state / 'wsl-acceptance-controller.log', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, 'wb') as output:
        child = subprocess.Popen([sys.executable, str(root / 'scripts/start.py')], cwd=root, env=environment,
                                 stdin=subprocess.DEVNULL, stdout=output, stderr=output, start_new_session=True)
    fd = os.open(pid_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as output:
        json.dump({'pid': child.pid}, output)
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        if child.poll() is not None:
            raise RuntimeError('The acceptance controller exited; inspect its private startup log.')
        try:
            with urllib.request.urlopen('http://127.0.0.1:18820/healthz', timeout=2) as response:
                health = json.load(response)
            if health.get('ok') is True and health.get('pid') == child.pid:
                startup = Path('/proc') / str(child.pid)
                if key.encode() in (startup / 'cmdline').read_bytes() or key.encode() in (startup / 'environ').read_bytes():
                    raise RuntimeError('The provider key remained in the controller startup metadata.')
                print(json.dumps({'started': True, 'health': health, 'startupKeyExcluded': True}))
                return
        except (OSError, ValueError):
            pass
        time.sleep(0.25)
    raise RuntimeError('The acceptance controller did not become ready within 180 seconds.')


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Print operator-defined errors only; never echo a payload or process environment.
        print(str(error) if isinstance(error, RuntimeError) else type(error).__name__, file=sys.stderr)
        raise SystemExit(1)
