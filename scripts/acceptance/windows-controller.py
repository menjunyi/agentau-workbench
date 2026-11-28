#!/usr/bin/env python3
"""Convey the test key through stdin to the regular WSL user, never command arguments."""
import argparse
import os
import shlex
import subprocess
import sys

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('command', choices=['start', 'stop'])
parser.add_argument('--distribution', default='Ubuntu-24.04')
parser.add_argument('--linux-user', default='tester')
args = parser.parse_args()
key = os.environ.get('AGENTAUS_API_KEY', '') if args.command == 'start' else ''
if args.command == 'start' and not key:
    raise SystemExit('The private acceptance provider key is unavailable.')
home = '/home/' + args.linux_user
script = 'source ' + shlex.quote(home + '/code/agentau-wsl2.env') + '; exec /usr/bin/python3 ' + shlex.quote(home + '/code/agentau-workbench/scripts/acceptance/controller-process.py') + ' ' + args.command
result = subprocess.run(['wsl', '--distribution', args.distribution, '--user', args.linux_user,
                         '--exec', '/bin/bash', '-lc', script], input=key, text=True,
                        capture_output=True, timeout=210)
for stream, output in [(sys.stdout, result.stdout), (sys.stderr, result.stderr)]:
    if key:
        output = output.replace(key, '[redacted]')
    print(output.replace('\x00', ''), end='', file=stream)
raise SystemExit(result.returncode)
