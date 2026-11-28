#!/usr/bin/env python3
"""Select an existing owner profile and enter a key privately before launch."""
import argparse
import os
import pathlib
import shutil
import sys

root = pathlib.Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--profile', type=pathlib.Path)
args = parser.parse_args()
profile = args.profile
if profile is None:
    selected = root / '.local/selected-profile'
    if not selected.is_file():
        parser.error('Run npm run setup first, or pass --profile.')
    profile = pathlib.Path(selected.read_text().strip())
environment = dict(os.environ, AGENTAU_PROFILE=str(profile.resolve()), AGENTAU_AUTOSTART_VM='1', AGENTAU_REAP_PAUSED_CONTROLLER='1')
node = shutil.which('node')
if node is None:
    parser.error('Node.js 22 or later is required.')
lima = shutil.which('limactl')
if lima and 'AGENTAU_LIMACTL' not in environment:
    environment['AGENTAU_LIMACTL'] = lima
os.execve(sys.executable, [sys.executable, str(root / 'bootstrap.py')], environment)
