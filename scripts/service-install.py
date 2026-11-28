#!/usr/bin/env python3
"""Inspect the staged local-service cutover; change it only with --apply."""
import argparse
import hashlib
import json
import os
import plistlib
import re
import shutil
import signal
import stat
import subprocess
import tarfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / '.runtime'
STAGE = STATE / 'service-stage'
LABEL = 'com.junyi.agentau-workbench'
DOMAIN = 'gui/' + str(os.getuid())
BUSY = {'running', 'waiting', 'tool', 'compacting'}
UI_PORT = 8820
GATEWAY_PORT = 8821
REGISTRY_ID = 'agentau-workbench'
SERVICE_ROOT = Path.home() / '.local/share/agentau-workbench'
CORE_NATIVE_APP = None
CORE_INSTALLATION = None
ACTIVATION_FILE = None
BINDING_SHA256 = None
PROJECT_ID = None


def configure_project(file, stage_directory=None):
    global STATE, STAGE, LABEL, UI_PORT, GATEWAY_PORT, REGISTRY_ID, SERVICE_ROOT, CORE_NATIVE_APP, ACTIVATION_FILE, BINDING_SHA256, PROJECT_ID, CORE_INSTALLATION
    if not file: raise RuntimeError('Select an owner-only project profile before service inspection')
    node = shutil.which('node')
    if not node: raise RuntimeError('Node.js is unavailable')
    selection = json.loads(subprocess.check_output([node, str(ROOT / 'scripts/project-contract.mjs'), str(file)], env={'HOME': str(Path.home()), 'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'LANG': 'en_US.UTF-8'}, text=True, timeout=15))
    project = selection['project']
    installation = selection['coreInstallation']
    if installation.get('verified') is not True or installation.get('signatureVerified') is not True or installation['applicationPath'] != project['native']['coreApplication']:
        raise RuntimeError('The shared core installation was not verified')
    STATE = Path(project['controller']['stateRoot']); STAGE = Path(stage_directory) if stage_directory is not None else STATE / 'service-stage'
    if stage_directory is not None and (STAGE.parent != STATE / 'service-update-stages' or not re.fullmatch(r'[a-f0-9]{24}', STAGE.name)):
        raise RuntimeError('An update must select its private nonce stage')
    plan = json.loads(bounded_read(STAGE / 'plan.json'))
    if plan.get('profileID') != project['profileID'] or plan.get('bindingSHA256') != selection['bindingSHA256'] or plan.get('profileSHA256') != selection['profileSHA256'] or plan.get('activationFile') != selection['activationFile']:
        raise RuntimeError('The selected profile does not match the staged service')
    if plan.get('coreInstallationSHA256') != installation['locatorSHA256']:
        raise RuntimeError('The selected core installation does not match the staged service')
    allowed_labels = {'com.junyi.agentau-workbench', 'com.junyi.agentau-workbench.' + project['profileID']}
    if plan.get('label') not in allowed_labels: raise RuntimeError('Unexpected staged service label')
    LABEL = plan['label']; UI_PORT = project['controller']['uiPort']; GATEWAY_PORT = project['controller']['gatewayPort']
    legacy = LABEL == 'com.junyi.agentau-workbench'
    SERVICE_ROOT = Path.home() / '.local/share/agentau-workbench' if legacy else Path.home() / '.local/share/agentau-workbench/instances' / project['profileID']
    REGISTRY_ID = 'agentau-workbench' if legacy else 'agentau-workbench-' + project['profileID']
    if plan['registryPatch']['upsertService']['id'] != REGISTRY_ID or plan['registryPatch']['addIgnoredPort'] != GATEWAY_PORT or plan['dashboardIcon']['id'] != REGISTRY_ID:
        raise RuntimeError('The staged registry identity does not match this controller')
    CORE_INSTALLATION = installation
    CORE_NATIVE_APP = Path(project['native']['coreApplication']); ACTIVATION_FILE = selection['activationFile']; BINDING_SHA256 = selection['bindingSHA256']; PROJECT_ID = project['profileID']



def run(args, **kwargs):
    return subprocess.check_output(args, text=True, timeout=20, **kwargs).strip()


def sha(file):
    return hashlib.sha256(bounded_read(file)).hexdigest()



def bounded_read(file, private=False):
    """Bounded no-follow read, retaining the original complete ancestor chain."""
    file = Path(file)
    if not file.is_absolute() or '..' in file.parts:
        raise RuntimeError('Expected a canonical absolute file path')
    descriptors = []; chain = []
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
    def check():
        for path, fd, before in chain:
            identity = lambda info: (info.st_dev, info.st_ino, info.st_uid, info.st_mode)
            if identity(path.lstat()) != identity(before) or identity(os.fstat(fd)) != identity(before):
                raise RuntimeError('An original file ancestor changed')
    try:
        parent = os.open('/', flags); descriptors.append(parent)
        chain.append((Path('/'), parent, os.fstat(parent)))
        current = Path('/')
        for name in file.parts[1:-1]:
            check(); current /= name
            before = os.stat(name, dir_fd=parent, follow_symlinks=False)
            if not stat.S_ISDIR(before.st_mode) or before.st_uid not in {0, os.getuid()} or before.st_mode & 0o022 and not (before.st_uid == 0 and before.st_mode & stat.S_ISVTX):
                raise RuntimeError('A file ancestor is not a trusted real directory')
            child = os.open(name, flags, dir_fd=parent); descriptors.append(child)
            after = os.fstat(child)
            if (before.st_dev, before.st_ino) != (after.st_dev, after.st_ino):
                raise RuntimeError('A file ancestor changed while opening')
            chain.append((current, child, before)); parent = child
        check()
        before = os.stat(file.name, dir_fd=parent, follow_symlinks=False)
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_uid != os.getuid() or before.st_size > 32 * 1024 * 1024 or private and stat.S_IMODE(before.st_mode) != 0o600:
            raise RuntimeError('Expected a bounded owner file with the required mode')
        fd = os.open(file.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent); descriptors.append(fd)
        signature = lambda x: (x.st_dev, x.st_ino, x.st_size, x.st_mtime_ns, x.st_ctime_ns)
        if signature(before) != signature(os.fstat(fd)):
            raise RuntimeError('A file changed before reading')
        result = bytearray()
        while len(result) < before.st_size:
            check()
            block = os.read(fd, min(65536, before.st_size - len(result)))
            if not block: raise RuntimeError('A file shortened during reading')
            result.extend(block)
        check()
        if signature(before) != signature(os.fstat(fd)) or signature(before) != signature(os.stat(file.name, dir_fd=parent, follow_symlinks=False)):
            raise RuntimeError('A file changed during reading')
        return bytes(result)
    finally:
        for fd in reversed(descriptors): os.close(fd)


def events_sha(events):
    return hashlib.sha256(json.dumps(events, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def session_record(state):
    return [{'id': s['id'], 'status': s['status'], 'events': len(s['events']), 'eventSHA256': events_sha(s['events'])} for s in state['sessions']]


def verify_sessions(expected, state):
    current = {s['id']: s for s in state['sessions']}
    if set(current) != {s['id'] for s in expected}:
        raise RuntimeError('Session identities changed during service recovery')
    for item in expected:
        events = current[item['id']]['events']
        if len(events) < item['events'] or events_sha(events[:item['events']]) != item['eventSHA256']:
            raise RuntimeError('Saved session events changed during service recovery')


def read_json(url):
    with urllib.request.urlopen(url, timeout=5) as response:
        return json.load(response)


def maintenance(enabled):
    request = urllib.request.Request(f'http://127.0.0.1:{UI_PORT}/api/maintenance', data=json.dumps({'enabled': enabled}).encode(), headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=5) as response:
        if json.load(response).get('maintenance') is not enabled:
            raise RuntimeError('The maintenance gate did not match the request')


def listener(port):
    ids = run(['/usr/sbin/lsof', '-nP', '-t', '-iTCP:' + str(port), '-sTCP:LISTEN']).splitlines()
    if len(set(ids)) != 1:
        raise RuntimeError('Expected one owned listener on port ' + str(port))
    return int(ids[0])


def identity(pid):
    uid = int(run(['/bin/ps', '-p', str(pid), '-o', 'uid=']))
    command = run(['/bin/ps', '-p', str(pid), '-o', 'command='])
    started = run(['/bin/ps', '-p', str(pid), '-o', 'lstart='])
    cwd = next((line[1:] for line in run(['/usr/sbin/lsof', '-a', '-p', str(pid), '-d', 'cwd', '-Fn']).splitlines() if line.startswith('n')), '')
    expected = str(ROOT / 'server.mjs')
    allowed_cwd = {str(ROOT), str(ROOT.parent), str(SERVICE_ROOT)}
    if uid != os.getuid() or not command.endswith(expected) or cwd not in allowed_cwd:
        raise RuntimeError('The listener does not match this workbench process')
    return {'pid': pid, 'uid': uid, 'command': command, 'started': started, 'cwd': cwd}


def check_idle():
    state = read_json(f'http://127.0.0.1:{UI_PORT}/api/state')
    selected = state.get('profile', {})
    if PROJECT_ID is None or BINDING_SHA256 is None or selected.get('id') != PROJECT_ID or selected.get('bindingSHA256') != BINDING_SHA256:
        raise RuntimeError('The responding workbench belongs to a different or unverified project binding')
    if any(s['status'] in BUSY for s in state['sessions']):
        raise RuntimeError('A model task is active; leave it running')
    if state.get('activeSessions') != 0:
        raise RuntimeError('A session is still completing work or cancellation')
    if state.get('gatewayRequests') != 0:
        raise RuntimeError('Gateway is busy or this development server lacks the safe-cutover counter')
    if state.get('permissionWindow', {}).get('open') is not False:
        raise RuntimeError('The permission-window state is not confirmed closed')
    return state


def prepare_launcher_directory():
    home = Path.home()
    common = home / '.local/share/agentau-workbench'
    wanted = common if LABEL == 'com.junyi.agentau-workbench' else common / 'instances' / PROJECT_ID
    if SERVICE_ROOT != wanted or str(home) != str(home.absolute()) or '..' in home.parts:
        raise RuntimeError('Unexpected derived private launcher directory')
    private = {common, common / 'instances', wanted}
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
    opened = []
    chain = []

    def recheck():
        for file, before, descriptor in chain:
            after = file.lstat()
            current = os.fstat(descriptor)
            if not stat.S_ISDIR(after.st_mode) or (after.st_dev, after.st_ino, after.st_uid, after.st_mode) != (before.st_dev, before.st_ino, before.st_uid, before.st_mode) or (current.st_dev, current.st_ino) != (before.st_dev, before.st_ino):
                raise RuntimeError('A launcher ancestor changed; preserve the unknown path')

    try:
        parent = os.open('/', flags); opened.append(parent)
        current = Path('/')
        chain.append((current, os.fstat(parent), parent))
        for part in wanted.parts[1:]:
            current = current / part
            recheck()
            try:
                before = os.stat(part, dir_fd=parent, follow_symlinks=False)
            except FileNotFoundError:
                if current == home or home not in current.parents:
                    raise RuntimeError('The owner home and system ancestors must already exist')
                recheck()
                os.mkdir(part, 0o700, dir_fd=parent)
                before = os.stat(part, dir_fd=parent, follow_symlinks=False)
            if not stat.S_ISDIR(before.st_mode) or before.st_uid not in {0, os.getuid()} or before.st_mode & 0o022 and not (before.st_uid == 0 and before.st_mode & stat.S_ISVTX):
                raise RuntimeError('A launcher ancestor is not a trusted real directory')
            if current == home or home in current.parents:
                if before.st_uid != os.getuid() or current in private and stat.S_IMODE(before.st_mode) != 0o700:
                    raise RuntimeError('A private launcher directory has unsafe ownership or mode')
            descriptor = os.open(part, flags, dir_fd=parent); opened.append(descriptor)
            after = os.fstat(descriptor)
            if (after.st_dev, after.st_ino, after.st_uid, after.st_mode) != (before.st_dev, before.st_ino, before.st_uid, before.st_mode):
                raise RuntimeError('A launcher ancestor changed while opening')
            chain.append((current, before, descriptor)); parent = descriptor
        recheck()
    finally:
        for descriptor in reversed(opened):
            os.close(descriptor)


def launchd_epoch():
    result = subprocess.run(['/bin/launchctl', 'print', DOMAIN + '/' + LABEL], capture_output=True, text=True, timeout=20)
    if result.returncode == 113 and not result.stdout:
        return {'loaded': False, 'pid': None}
    if result.returncode != 0:
        raise RuntimeError('The selected LaunchAgent state is unknown')
    pids = re.findall(r'^\s*pid = ([0-9]+)\s*$', result.stdout, re.M)
    if len(pids) > 1 or pids and int(pids[0]) < 2:
        raise RuntimeError('The selected LaunchAgent PID is ambiguous')
    return {'loaded': True, 'pid': int(pids[0]) if pids else None}


def process_absent(pid):
    if not isinstance(pid, int) or isinstance(pid, bool) or pid < 2:
        raise RuntimeError('A recorded process PID is invalid')
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    except OSError as error:
        raise RuntimeError('The recorded process state is unknown') from error
    return False


def no_listeners():
    for port in [UI_PORT, GATEWAY_PORT]:
        try:
            listener(port)
        except subprocess.CalledProcessError as error:
            if error.returncode == 1 and not error.output and not error.stderr:
                continue
            raise RuntimeError('Listener absence is not established') from error
        raise RuntimeError('A listener still owns a selected project port')


def known_epochs(journal):
    epochs = [journal.get(key) for key in ['beforeProcess', 'newProcess', 'recoveryProcess'] if journal.get(key) is not None]
    if not epochs or any(not isinstance(item, dict) or set(item) != {'pid', 'uid', 'command', 'started', 'cwd'} or not isinstance(item['pid'], int) or isinstance(item['pid'], bool) or item['pid'] < 2 or item['uid'] != os.getuid() or any(not isinstance(item[key], str) or not item[key] or '\0' in item[key] for key in ['command', 'started', 'cwd']) for item in epochs):
        raise RuntimeError('Recovery has no complete recorded process authority')
    return epochs


def recovery_epoch(journal, require_gate=False):
    known = known_epochs(journal)
    job = launchd_epoch()
    try:
        health = [read_json(f'http://127.0.0.1:{port}/healthz') for port in [UI_PORT, GATEWAY_PORT]]
    except OSError:
        no_listeners()
        if job['loaded']:
            raise RuntimeError('A loaded job without verified healthy process authority must not be stopped automatically')
        for item in known:
            if not process_absent(item['pid']):
                raise RuntimeError('A recorded process is alive without confirmed idle health')
        for pid in journal.get('unconfirmedLaunchPIDs', []):
            if not process_absent(pid):
                raise RuntimeError('An unconfirmed startup process is still alive')
        if launchd_epoch() != job:
            raise RuntimeError('The LaunchAgent changed during stopped-state verification')
        no_listeners()
        return {'kind': 'stopped', 'job': job}
    pid = listener(UI_PORT)
    if listener(GATEWAY_PORT) != pid or any(not h.get('ok') or h.get('pid') != pid for h in health):
        raise RuntimeError('The selected health and listeners do not identify one process')
    process = identity(pid)
    if process not in known or job['loaded'] and job['pid'] != pid:
        raise RuntimeError('The healthy process is not an exact recorded recovery epoch')
    if any(not isinstance(h.get('release'), str) or not h['release'] or h.get('release') != health[0].get('release') or h.get('release') not in {journal.get('beforeRelease'), journal.get('newRelease')} for h in health):
        raise RuntimeError('The recovery release is not recorded')
    for other in {item['pid'] for item in known} | set(journal.get('unconfirmedLaunchPIDs', [])):
        if other != pid and not process_absent(other):
            raise RuntimeError('Another recorded startup is still alive')
    state = check_idle()
    if require_gate and state.get('maintenance') is not True:
        raise RuntimeError('The maintenance lock is not confirmed')
    if identity(pid) != process or listener(UI_PORT) != pid or listener(GATEWAY_PORT) != pid or launchd_epoch() != job:
        raise RuntimeError('The selected recovery epoch changed during verification')
    return {'kind': 'healthy', 'process': process, 'job': job, 'release': health[0].get('release')}


def record_launch(directory, journal, key):
    if journal.get('launchConfirmed') is not True or regular_sha(Path(journal['installedPlist'])) != journal['candidateSHA256']:
        raise RuntimeError('No confirmed controller-owned LaunchAgent startup is recorded')
    job = launchd_epoch()
    if not job['loaded']:
        raise RuntimeError('The new LaunchAgent is not loaded')
    if job['pid'] is not None:
        journal.setdefault('unconfirmedLaunchPIDs', [])
        if job['pid'] not in journal['unconfirmedLaunchPIDs']:
            journal['unconfirmedLaunchPIDs'].append(job['pid'])
        try:
            observed = identity(job['pid'])
            if launchd_epoch() == job:
                journal[key] = observed
        except (RuntimeError, subprocess.CalledProcessError):
            pass
    write_journal(directory, journal, 'launchagent_bootstrapped')


def registry_patch(data, entry):
    data = json.loads(json.dumps(data))
    existing = data['services']
    matches = [i for i, item in enumerate(existing) if item.get('id') == entry['id']]
    if len(matches) > 1:
        raise RuntimeError('Duplicate workbench registry entries')
    if matches:
        existing[matches[0]] = {**existing[matches[0]], **entry}
    else:
        existing.append(entry)
    if GATEWAY_PORT not in data.setdefault('ignored_ports', []):
        data['ignored_ports'].append(GATEWAY_PORT)
    return data


def icon_patch(source, data_uri):
    matches = list(re.finditer(r'^const appLogos=(\{[^\n]*\});$', source, re.M))
    if len(matches) != 1:
        raise RuntimeError('Dashboard icon map shape changed; review it before cutover')
    match = matches[0]
    icons = json.loads(match.group(1))
    icons[REGISTRY_ID] = data_uri
    replacement = 'const appLogos=' + json.dumps(icons, ensure_ascii=False) + ';'
    return source[:match.start()] + replacement + source[match.end():]


def atomic(file, content, mode=None):
    file.parent.mkdir(parents=True, exist_ok=True)
    mode = mode if mode is not None else file.stat().st_mode & 0o777
    temp = file.with_name(file.name + '.agentau-' + os.urandom(12).hex())
    owned = None
    descriptor = None
    try:
        descriptor = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
        owned = os.fstat(descriptor)
        with os.fdopen(descriptor, 'wb') as stream:
            descriptor = None
            os.fchmod(stream.fileno(), mode)
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, file)
    finally:
        if descriptor is not None:
            os.close(descriptor)
        if owned is not None:
            try:
                current = temp.lstat()
                if (current.st_dev, current.st_ino) == (owned.st_dev, owned.st_ino):
                    temp.unlink()
            except FileNotFoundError:
                pass


def inspect_stage(directory_snapshots=None, expected_stage_hashes=None):
    stage_bytes = {name: bounded_read(STAGE / name) for name in ('plan.json', 'runtime-manifest.json')}
    if expected_stage_hashes is not None and ({name: hashlib.sha256(data).hexdigest() for name, data in stage_bytes.items()} != expected_stage_hashes):
        raise RuntimeError('The approved stage inputs changed before inspection')
    plan = json.loads(stage_bytes['plan.json'])
    manifest = json.loads(stage_bytes['runtime-manifest.json'])
    for name, expected in manifest['files'].items():
        relative = Path(name)
        if relative.is_absolute() or '..' in relative.parts or sha(ROOT / relative) != expected:
            raise RuntimeError('Runtime changed after stage: ' + name)
    for name, expected in plan['sourceBefore'].items():
        actual = sha(Path(name)) if directory_snapshots is None else hashlib.sha256(directory_snapshots[name]).hexdigest()
        if actual != expected:
            raise RuntimeError('Service directory changed after stage: ' + name)
    if CORE_INSTALLATION is None or ACTIVATION_FILE is None:
        raise RuntimeError('Select a verified core installation before stage inspection')
    node = shutil.which('node')
    if not node: raise RuntimeError('Node.js is unavailable')
    current_selection = json.loads(subprocess.check_output([node, str(ROOT / 'scripts/project-contract.mjs'), ACTIVATION_FILE], env={'HOME': str(Path.home()), 'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'LANG': 'en_US.UTF-8'}, text=True, timeout=15))
    if current_selection.get('coreInstallation') != CORE_INSTALLATION or manifest['dependencies'].get('coreInstallation') != CORE_INSTALLATION:
        raise RuntimeError('The shared core installation changed after staging')
    expected_helper = {'binarySHA256':CORE_INSTALLATION['executableSHA256'],'infoPlistSHA256':CORE_INSTALLATION['infoPlistSHA256'],'signature':CORE_INSTALLATION['signature'],'bundleInventorySHA256':CORE_INSTALLATION['bundleInventorySHA256']}
    if manifest['dependencies'].get('computerHelper') != expected_helper:
        raise RuntimeError('The native dependency does not match the verified locator')
    dependencies = manifest['dependencies']
    if run([dependencies['node']['executable'], '--version']) != dependencies['node']['version']:
        raise RuntimeError('Node changed after stage')
    if run([dependencies['python']['executable'], '-c', 'import platform;print(platform.python_version())']) != dependencies['python']['version']:
        raise RuntimeError('Python changed after stage')
    plist = Path(plan['candidatePlist'])
    if plist != STAGE / (LABEL + '.plist'):
        raise RuntimeError('Unexpected staged plist path')
    configuration = plistlib.loads(bounded_read(plist))
    if configuration['Label'] != LABEL or configuration['EnvironmentVariables']['AGENTAU_RELEASE'] != plan['release']:
        raise RuntimeError('Unexpected staged LaunchAgent')
    service_root = SERVICE_ROOT
    if configuration['ProgramArguments'][1] != str(service_root / 'bootstrap.py') or configuration['EnvironmentVariables'].get('AGENTAU_SOURCE_ROOT') != str(ROOT):
        raise RuntimeError('The service must use the staged launcher and canonical Node source')
    if configuration['EnvironmentVariables'].get('AGENTAU_PROFILE') != ACTIVATION_FILE:
        raise RuntimeError('The staged service selected a different project profile')
    if configuration['EnvironmentVariables'].get('AGENTAU_EXPECTED_BINDING_SHA256') != BINDING_SHA256:
        raise RuntimeError('The staged service is missing its selected stable project binding pin')
    if configuration['EnvironmentVariables'].get('AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256') != CORE_INSTALLATION['locatorSHA256'] or plan.get('coreInstallationSHA256') != CORE_INSTALLATION['locatorSHA256']:
        raise RuntimeError('The staged service is missing its shared core installation pin')
    if configuration['EnvironmentVariables'].get('AGENTAU_CREDENTIAL_REFERENCE') != str(service_root / 'credential-reference.json'):
        raise RuntimeError('Unexpected private credential-reference deployment path')
    deployments = plan.get('deployFiles', [])
    if len(deployments) != 2 or {Path(item['target']).name for item in deployments} != {'bootstrap.py', 'credential-reference.json'}:
        raise RuntimeError('Expected exactly the private bootstrap and nonsecret credential reference')
    for item in deployments:
        candidate = Path(item['source'])
        if candidate.parent != STAGE or Path(item['target']).parent != service_root or sha(candidate) != item['sha256'] or item['mode'] != 0o600:
            raise RuntimeError('Invalid or changed private deployment candidate')
        if candidate.name == 'bootstrap.py' and sha(candidate) != sha(ROOT / 'bootstrap.py'):
            raise RuntimeError('Canonical and deployed bootstrap versions differ')
        if candidate.name == 'credential-reference.json' and set(json.loads(bounded_read(candidate))) != {'aws_profile', 'aws_region', 'aws_account', 'ssm_parameter'}:
            raise RuntimeError('The deployment reference must contain only nonsecret lookup fields')
    edits = {}
    for name in plan['sourceBefore']:
        file = Path(name)
        original = bounded_read(file) if directory_snapshots is None else directory_snapshots[name]
        if file.name == 'services.json':
            data = registry_patch(json.loads(original), plan['registryPatch']['upsertService'])
            edits[file] = (json.dumps(data, ensure_ascii=False, indent=2) + '\n').encode()
        elif file.name == 'app.js':
            edits[file] = icon_patch(original.decode(), plan['dashboardIcon']['dataURI']).encode()
    if len(edits) != 4:
        raise RuntimeError('Expected exactly two registries and two dashboard files')
    return plan, edits


def snapshot(directory, state, process, edits):
    directory.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    directory.mkdir(mode=0o700)
    for file in [STAGE / 'plan.json', STAGE / 'runtime-manifest.json', STAGE / (LABEL + '.plist')]:
        shutil.copy2(file, directory / file.name)
    (directory / 'before.json').write_text(json.dumps({'process': process, 'sessions': session_record(state)}, indent=2))
    with tarfile.open(directory / 'private-runtime.tar.gz', 'w:gz', dereference=False) as archive:
        for file in STATE.iterdir():
            if file.name not in {'service-backups', 'service-stage'}:
                archive.add(file, arcname=file.name, recursive=True)
    for index, file in enumerate(edits):
        shutil.copy2(file, directory / ('directory-' + str(index) + '-' + file.name))
    for file in directory.iterdir():
        file.chmod(0o600)


def write_journal(directory, journal, phase):
    journal['phase'] = phase
    atomic(directory / 'cutover.json', (json.dumps(journal, indent=2) + '\n').encode(), 0o600)


def regular_sha(file):
    before = file.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_uid != os.getuid():
        raise RuntimeError('A recovery file is not an owned single-link regular file')
    descriptor = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    same = lambda a, b: (a.st_dev, a.st_ino, a.st_size, a.st_mtime_ns, a.st_ctime_ns) == (b.st_dev, b.st_ino, b.st_size, b.st_mtime_ns, b.st_ctime_ns)
    try:
        if not same(before, os.fstat(descriptor)):
            raise RuntimeError('A recovery file changed while opening')
        digest = hashlib.sha256(); remaining = before.st_size
        while remaining:
            data = os.read(descriptor, min(65536, remaining))
            if not data:
                raise RuntimeError('A recovery file changed while reading')
            digest.update(data); remaining -= len(data)
        if not same(before, os.fstat(descriptor)) or not same(before, file.lstat()):
            raise RuntimeError('A recovery file changed while reading')
        return digest.hexdigest()
    finally:
        os.close(descriptor)


def preflight_recovery(directory, journal):
    manifest = json.loads((directory / 'runtime-manifest.json').read_text())
    for name, expected in manifest['files'].items():
        relative = Path(name)
        if relative.is_absolute() or '..' in relative.parts or regular_sha(ROOT / relative) != expected:
            raise RuntimeError('Canonical source changed outside this service installation')
    plan = json.loads((directory / 'plan.json').read_text())
    if plan.get('bindingSHA256') != BINDING_SHA256 or plan.get('profileID') != PROJECT_ID:
        raise RuntimeError('The recovery snapshot belongs to a different selected project')
    installed = Path(journal['installedPlist'])
    candidate = directory / (LABEL + '.plist')
    if regular_sha(candidate) != journal['candidateSHA256']:
        raise RuntimeError('The staged LaunchAgent snapshot changed')
    if installed.exists() or installed.is_symlink():
        if regular_sha(installed) != journal['candidateSHA256']:
            raise RuntimeError('Installed LaunchAgent changed; preserve it for review')
    if set(journal['directoryFiles']) != set(plan['sourceBefore']):
        raise RuntimeError('The recovery directory targets differ from the original stage')
    if set(journal.get('deployedFiles', {})) != {item['target'] for item in plan['deployFiles']}:
        raise RuntimeError('The recovery launcher targets differ from the original stage')
    for file_name, info in {**journal['directoryFiles'], **journal.get('deployedFiles', {})}.items():
        file = Path(file_name)
        if file_name in journal.get('deployedFiles', {}) and (file.parent != SERVICE_ROOT or file.name not in {'bootstrap.py', 'credential-reference.json'}):
            raise RuntimeError('Unexpected private launcher recovery path')
        if info.get('backup'):
            original = directory / info['backup']
            if original.parent != directory or regular_sha(original) != info['beforeSHA256']:
                raise RuntimeError('A recovery snapshot is damaged')
        if file.exists() or file.is_symlink():
            current = regular_sha(file)
            if current not in {info.get('beforeSHA256'), info['afterSHA256']}:
                raise RuntimeError('A recovery target changed outside this installation')
            if file_name in journal.get('deployedFiles', {}) and (current, stat.S_IMODE(file.lstat().st_mode)) not in {(info.get('beforeSHA256'), info.get('beforeMode')), (info['afterSHA256'], 0o600)}:
                raise RuntimeError('A private launcher mode changed outside this installation')
        elif info.get('beforeSHA256') is not None:
            raise RuntimeError('An original recovery target disappeared')
    if journal.get('temporaryProgramArguments') != plan['temporaryProgramArguments'] or len(plan['temporaryProgramArguments']) != 2 or plan['temporaryProgramArguments'][1] != str(ROOT / 'bootstrap.py'):
        raise RuntimeError('The temporary recovery launcher differs from the approved stage')
    return installed


def recover(directory):
    directory = directory.resolve()
    if directory.parent != (STATE / 'service-backups').resolve():
        raise RuntimeError('Recovery must use this workbench private backup directory')
    journal = json.loads((directory / 'cutover.json').read_text())
    if journal.get('profileID') != PROJECT_ID or journal.get('profileBindingSHA256') != BINDING_SHA256:
        raise RuntimeError('Recovery belongs to another project binding')
    if journal['label'] != LABEL:
        raise RuntimeError('Unexpected recovery service label')
    installed = Path(journal['installedPlist'])
    if installed != Path.home() / 'Library/LaunchAgents' / (LABEL + '.plist'):
        raise RuntimeError('Unexpected installed plist path')
    expected_sessions = json.loads((directory / 'before.json').read_text())['sessions']
    preflight_recovery(directory, journal)
    epoch = recovery_epoch(journal)
    if epoch['kind'] == 'healthy' and not epoch['job']['loaded'] and epoch['release'] != journal['beforeRelease']:
        raise RuntimeError('A manual replacement is not the recorded original release')
    if epoch['kind'] == 'healthy':
        verify_sessions(expected_sessions, check_idle())
        maintenance(True)
        locked = recovery_epoch(journal, require_gate=True)
        if locked != epoch:
            raise RuntimeError('The recovery process changed while acquiring maintenance')
    preflight_recovery(directory, journal)
    if recovery_epoch(journal, require_gate=epoch['kind'] == 'healthy') != epoch:
        raise RuntimeError('Recovery ownership changed immediately before mutation')
    if epoch['job']['loaded']:
        subprocess.run(['/bin/launchctl', 'bootout', DOMAIN + '/' + LABEL], capture_output=True, check=True, timeout=20)
        for attempt in range(40):
            try:
                if recovery_epoch(journal)['kind'] == 'stopped':
                    break
            except RuntimeError:
                pass
            time.sleep(.25)
        else:
            raise RuntimeError('The exact owned replacement has not stopped; recovery files remain untouched')
        write_journal(directory, journal, 'replacement_stopped')
    if installed.exists():
        if regular_sha(installed) != journal['candidateSHA256']:
            raise RuntimeError('The installed plist changed before removal')
        installed.unlink()
    for file_name, info in journal['directoryFiles'].items():
        file = Path(file_name)
        current = regular_sha(file)
        if current == info['beforeSHA256']:
            continue
        if current != info['afterSHA256']:
            raise RuntimeError('Directory file changed outside this cutover: ' + file_name)
        atomic(file, (directory / info['backup']).read_bytes())
    for file_name, info in journal.get('deployedFiles', {}).items():
        file = Path(file_name)
        if file.parent != SERVICE_ROOT:
            raise RuntimeError('Unexpected launcher recovery path')
        if not file.exists():
            if info.get('backup'):
                raise RuntimeError('A previously deployed launcher disappeared outside this cutover')
            continue
        current = regular_sha(file)
        if (current, stat.S_IMODE(file.lstat().st_mode)) == (info.get('beforeSHA256'), info.get('beforeMode')):
            continue
        if current != info['afterSHA256']:
            raise RuntimeError('A deployed launcher changed outside this cutover')
        if info.get('backup'):
            original = directory / info['backup']
            if sha(original) != info['beforeSHA256']:
                raise RuntimeError('Launcher recovery snapshot is damaged')
            atomic(file, original.read_bytes(), info['beforeMode'])
        else:
            file.unlink()
    preserve_manual = epoch['kind'] == 'healthy' and not epoch['job']['loaded']
    if not preserve_manual:
        if recovery_epoch(journal)['kind'] != 'stopped':
            raise RuntimeError('No duplicate recovery startup is allowed')
        configuration = plistlib.loads((directory / (LABEL + '.plist')).read_bytes())
        environment = {'HOME': str(Path.home()), **configuration['EnvironmentVariables']}
        environment.pop('AGENTAU_AUTOSTART_VM', None)
        environment['AGENTAU_RELEASE'] = journal['beforeRelease']
        environment.pop('AGENTAU_SOURCE_ROOT', None)
        environment.pop('AGENTAU_CREDENTIAL_REFERENCE', None)
        with (STATE / 'rollback.stdout.log').open('ab') as out, (STATE / 'rollback.stderr.log').open('ab') as err:
            child = subprocess.Popen(journal.get('temporaryProgramArguments', configuration['ProgramArguments']), cwd=ROOT, env=environment, stdin=subprocess.DEVNULL, stdout=out, stderr=err, start_new_session=True)
        journal.setdefault('unconfirmedLaunchPIDs', []).append(child.pid)
        try:
            journal['recoveryProcess'] = identity(child.pid)
        except (RuntimeError, subprocess.CalledProcessError):
            pass
        write_journal(directory, journal, 'rollback_bootstrap_started')
    deadline = time.monotonic() + 55
    while time.monotonic() < deadline:
        try:
            healthy = [read_json('http://127.0.0.1:' + str(port) + '/healthz') for port in [UI_PORT, GATEWAY_PORT]]
            pid = listener(UI_PORT)
            if all(h.get('ok') and h.get('pid') == pid for h in healthy) and listener(GATEWAY_PORT) == pid:
                process = identity(pid)
                if preserve_manual:
                    if process != epoch['process']:
                        raise RuntimeError('The preserved manual process changed')
                elif pid != child.pid:
                    raise RuntimeError('The recovery listener is not the controller-launched child')
                if any(h.get('release') != journal['beforeRelease'] for h in healthy):
                    raise RuntimeError('The original recovery release did not return')
                verify_sessions(expected_sessions, check_idle())
                journal['recoveryProcess'] = process
                write_journal(directory, journal, 'recovery_healthy')
                break
        except Exception:
            pass
        time.sleep(.5)
    else:
        raise RuntimeError('Temporary startup has not recovered its health and saved session history')
    if recovery_epoch(journal)['process'] != process:
        raise RuntimeError('The recovered process changed before release')
    maintenance(False)
    write_journal(directory, journal, 'rolled_back_to_temporary_startup')
    return {'recovered': True, 'backup': str(directory), 'vmDataChanged': False, 'modelResumed': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--recover', type=Path)
    parser.add_argument('--profile', default=os.environ.get('AGENTAU_PROFILE'))
    args = parser.parse_args()
    configure_project(args.profile)
    if args.recover:
        if args.apply:
            raise RuntimeError('Choose apply or recover')
        print(json.dumps(recover(args.recover), indent=2))
        return
    plan, edits = inspect_stage()
    report = {'release': plan['release'], 'apply': args.apply, 'files': [str(p) for p in edits], 'publicRoutesChanged': False}
    if not args.apply:
        print(json.dumps(report, indent=2))
        return
    state = check_idle()
    pid = listener(UI_PORT)
    if listener(GATEWAY_PORT) != pid:
        raise RuntimeError('Both workbench listeners must belong to the same process')
    process = identity(pid)
    health_before = [read_json(f'http://127.0.0.1:{port}/healthz') for port in [UI_PORT, GATEWAY_PORT]]
    if any(not item.get('ok') or item.get('pid') != pid or not isinstance(item.get('release'), str) or not item['release'] or item['release'] != health_before[0]['release'] for item in health_before):
        raise RuntimeError('Initial health does not identify the selected temporary process')
    installed = Path(plan['installedPlist'])
    if installed.exists() or installed.is_symlink() or launchd_epoch()['loaded']:
        raise RuntimeError('A workbench LaunchAgent already exists; use a reviewed update procedure')
    prepare_launcher_directory()
    backup = STATE / 'service-backups' / time.strftime('%Y%m%d-%H%M%S')
    snapshot(backup, state, process, edits)
    journal = {'profileID': PROJECT_ID, 'profileBindingSHA256': BINDING_SHA256, 'label': LABEL, 'installedPlist': str(installed), 'candidateSHA256': sha(Path(plan['candidatePlist'])), 'beforeProcess': process, 'beforeRelease': health_before[0]['release'], 'newRelease': plan['release'], 'directoryFiles': {str(file): {'backup': 'directory-' + str(index) + '-' + file.name, 'beforeSHA256': sha(file), 'afterSHA256': hashlib.sha256(content).hexdigest()} for index, (file, content) in enumerate(edits.items())}}
    journal['temporaryProgramArguments'] = plan['temporaryProgramArguments']
    journal['deployedFiles'] = {}
    service_root = SERVICE_ROOT
    for item in plan['deployFiles']:
        target = Path(item['target'])
        info = {'afterSHA256': item['sha256']}
        if target.exists() or target.is_symlink():
            info.update({'beforeSHA256': regular_sha(target), 'beforeMode': target.lstat().st_mode & 0o777, 'backup': 'launcher-' + target.name})
            atomic(backup / info['backup'], target.read_bytes(), 0o600)
        journal['deployedFiles'][str(target)] = info
    write_journal(backup, journal, 'snapshot_saved')
    # Recheck immediately before stopping the exact owned temporary process.
    check_idle()
    if identity(pid) != process or listener(UI_PORT) != pid or listener(GATEWAY_PORT) != pid:
        raise RuntimeError('Listener identity changed during preparation')
    inspect_stage()
    maintenance(True)
    write_journal(backup, journal, 'maintenance_locked')
    if check_idle().get('maintenance') is not True or identity(pid) != process or listener(UI_PORT) != pid or listener(GATEWAY_PORT) != pid:
        raise RuntimeError('The selected temporary epoch or maintenance gate changed')
    for item in plan['deployFiles']:
        target = Path(item['target']); before = journal['deployedFiles'][str(target)]
        if target.exists() or target.is_symlink():
            if regular_sha(target) != before.get('beforeSHA256') or stat.S_IMODE(target.lstat().st_mode) != before.get('beforeMode'):
                raise RuntimeError('A private launcher changed before deployment')
        elif before.get('beforeSHA256') is not None:
            raise RuntimeError('An original private launcher disappeared before deployment')
        atomic(target, Path(item['source']).read_bytes(), 0o600)
    if installed.exists() or installed.is_symlink():
        raise RuntimeError('An installed plist appeared outside this service installation')
    atomic(installed, Path(plan['candidatePlist']).read_bytes(), 0o600)
    write_journal(backup, journal, 'plist_installed')
    if check_idle().get('maintenance') is not True or identity(pid) != process or listener(UI_PORT) != pid or listener(GATEWAY_PORT) != pid:
        raise RuntimeError('The exact temporary process is no longer locked before stop')
    os.kill(pid, signal.SIGTERM)
    for _ in range(40):
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            break
        time.sleep(.25)
    else:
        raise RuntimeError('Owned temporary process did not stop; it was not force-killed')
    write_journal(backup, journal, 'temporary_listener_stopped')
    subprocess.run(['/bin/launchctl', 'bootstrap', DOMAIN, str(installed)], check=True, timeout=20)
    journal['launchConfirmed'] = True
    record_launch(backup, journal, 'newProcess')
    deadline = time.monotonic() + 55
    while time.monotonic() < deadline:
        try:
            health = [read_json('http://127.0.0.1:' + str(port) + '/healthz') for port in [UI_PORT, GATEWAY_PORT]]
            if all(h.get('ok') and h.get('release') == plan['release'] for h in health):
                break
        except Exception:
            pass
        time.sleep(.5)
    else:
        raise RuntimeError('LaunchAgent health did not return. Private snapshot is ' + str(backup))
    recovered = check_idle()
    new_pid = listener(UI_PORT)
    if listener(GATEWAY_PORT) != new_pid or any(h.get('pid') != new_pid for h in health):
        raise RuntimeError('The listeners and health results do not identify the same process')
    current_job = launchd_epoch()
    if current_job != {'loaded': True, 'pid': new_pid}:
        raise RuntimeError('LaunchAgent PID does not match the listeners')
    journal['newProcess'] = identity(new_pid)
    write_journal(backup, journal, 'new_service_healthy')
    maintenance(True)
    locked = recovery_epoch(journal, require_gate=True)
    if locked['kind'] != 'healthy' or locked['process'] != journal['newProcess']:
        raise RuntimeError('The new service is not the recorded locked process')
    verify_sessions(session_record(state), check_idle())
    for file, content in edits.items():
        if sha(file) != plan['sourceBefore'][str(file)]:
            raise RuntimeError('Directory changed during startup; review the preserved snapshot')
    for file, content in edits.items():
        atomic(file, content)
    if recovery_epoch(journal, require_gate=True) != locked:
        raise RuntimeError('The owned new service changed before releasing maintenance')
    maintenance(False)
    write_journal(backup, journal, 'registered')
    report.update({'installed': True, 'backup': str(backup), 'pid': health[0]['pid'], 'sessionCount': len(recovered['sessions']), 'normalUIAcceptance': 'pending'})
    atomic(backup / 'result.json', (json.dumps(report, indent=2) + '\n').encode(), 0o600)
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        candidates = sorted((STATE / 'service-backups').glob('*/cutover.json'))
        if candidates:
            latest = candidates[-1]
            journal = json.loads(latest.read_text())
            if journal.get('phase') in {'maintenance_locked', 'plist_installed', 'temporary_listener_stopped', 'launchagent_bootstrapped', 'rollback_bootstrap_started'}:
                print('Cutover did not complete. Recover with: python3 scripts/service-install.py --recover ' + str(latest.parent), file=__import__('sys').stderr)
        raise
