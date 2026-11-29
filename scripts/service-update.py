#!/usr/bin/env python3
"""Inspect or explicitly update one installed profile; never update native identity."""
import argparse
import ctypes
from decimal import Decimal, InvalidOperation
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import plistlib
import re
import stat
import subprocess
import sys
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('selected_service_installer', ROOT / 'scripts/service-install.py')
service = importlib.util.module_from_spec(spec)
spec.loader.exec_module(service)
HEX = re.compile(r'[a-f0-9]{64}')
STATE_PATHS = ('sessions', 'processes', 'gateway-token', 'project-binding.json', 'vm-tunnel.json', 'legacy-job-authorities.json', 'legacy-project-bindings.json')
PROTECTED = {'bootstrap.py', 'package.json', 'computer.swift', 'CaptureSupport.swift', 'AXSupport.swift', 'NativeInputSupport.swift', 'NativeAuthorizationSupport.swift', 'core-installation.mjs', 'project-profile.mjs', 'project-binding.mjs', 'project-startup.mjs', 'project-legacy.mjs', 'project-provision.mjs', 'driver-attestation.mjs', 'job-protocol.mjs', 'lima-runner.mjs'}
UPDATE_SCRIPTS = {'scripts/service-stage.py', 'scripts/service-install.py', 'scripts/service-update.py'}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encoded(value):
    return (json.dumps(value, sort_keys=True, indent=2) + '\n').encode()


def read(file, private=False):
    return service.bounded_read(file, private=private)


def inventory(root, relative=Path('.'), chain=()):
    """Hash only; symlinks are recorded as links and never followed."""
    root = Path(root); directory = root / relative
    before = directory.lstat()
    if not stat.S_ISDIR(before.st_mode): raise RuntimeError('Expected an inventory directory')
    original = (*chain, (directory, before.st_dev, before.st_ino))
    def check():
        for path, device, inode in original:
            info = path.lstat()
            if not stat.S_ISDIR(info.st_mode) or (info.st_dev, info.st_ino) != (device, inode):
                raise RuntimeError('An inventory ancestor changed')
    check(); rows = {}
    for item in sorted(directory.iterdir()):
        check(); key = str(item.relative_to(root)); info = item.lstat()
        if stat.S_ISDIR(info.st_mode):
            rows[key + '/'] = {'mode': stat.S_IMODE(info.st_mode)}
            rows.update(inventory(root, item.relative_to(root), original))
        elif stat.S_ISREG(info.st_mode):
            check(); data = read(item); check()
            rows[key] = {'sha256': digest(data), 'bytes': len(data), 'mode': stat.S_IMODE(info.st_mode)}
        elif stat.S_ISLNK(info.st_mode):
            rows[key] = {'link': os.readlink(item)}
        else:
            raise RuntimeError('A preservation path contains a special file')
        if len(rows) > 20000: raise RuntimeError('Preservation inventory exceeded its file bound')
    check(); return rows


def preservation(workspace):
    state = {}
    for name in STATE_PATHS:
        file = service.STATE / name
        if file.exists() or file.is_symlink():
            state[name] = inventory(file) if file.is_dir() and not file.is_symlink() else {'sha256': digest(read(file)), 'mode': stat.S_IMODE(file.lstat().st_mode)}
    return {'state': state, 'workspace': inventory(Path(workspace))}


def physical_executable(pid):
    lib = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
    function = lib.proc_pidpath
    function.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]; function.restype = ctypes.c_int
    buffer = ctypes.create_string_buffer(4096)
    if function(pid, buffer, len(buffer)) <= 0: raise RuntimeError('The process executable is unavailable')
    return buffer.value.decode('utf-8', errors='strict')


def process_identity(pid, root):
    executable = physical_executable(pid)
    run = service.run
    process = {'pid': pid, 'uid': int(run(['/bin/ps', '-p', str(pid), '-o', 'uid='])), 'command': run(['/bin/ps', '-p', str(pid), '-o', 'command=']), 'started': run(['/bin/ps', '-p', str(pid), '-o', 'lstart='])}
    directories = [line[1:] for line in run(['/usr/sbin/lsof', '-a', '-p', str(pid), '-d', 'cwd', '-Fn']).splitlines() if line.startswith('n')]
    if len(directories) != 1: raise RuntimeError('The selected process cwd is ambiguous')
    process.update(cwd=directories[0], executable=executable)
    if physical_executable(pid) != executable or process['uid'] != os.getuid() or process['cwd'] != str(service.SERVICE_ROOT) or not process['command'].endswith(str(root / 'server.mjs')):
        raise RuntimeError('The process is not the selected owned release')
    return process


def observe(root, release, expected=None, gate=None):
    state = service.check_idle()
    if gate is not None and state.get('maintenance') is not gate: raise RuntimeError('The selected maintenance gate differs')
    pid = service.listener(service.UI_PORT)
    if service.listener(service.GATEWAY_PORT) != pid or service.launchd_epoch() != {'loaded': True, 'pid': pid}:
        raise RuntimeError('The selected label and two listeners do not share one process')
    process = process_identity(pid, root)
    if process['executable'] != CONTEXT['executable']:
        raise RuntimeError('The physical Node executable differs from the unchanged dependency pin')
    if expected is not None and process != expected: raise RuntimeError('The selected process epoch changed')
    for port in (service.UI_PORT, service.GATEWAY_PORT):
        health = service.read_json(f'http://127.0.0.1:{port}/healthz')
        if not health.get('ok') or health.get('pid') != pid or health.get('release') != release:
            raise RuntimeError('Selected release health differs')
    selected = state.get('profile', {})
    if selected.get('configurationSHA256') != CONTEXT['profileSHA256']:
        raise RuntimeError('The running full profile differs')
    if process_identity(pid, root) != process: raise RuntimeError('The process changed while inspecting health')
    return process


def maintenance_for(root, release, process, enabled, before=None):
    # This endpoint is not epoch-conditional. Check immediately on both sides
    # and refuse an uncertain outcome without repeating the mutation.
    observe(root, release, process, before)
    service.maintenance(enabled)
    observe(root, release, process, enabled)


def normalized_dependencies(value):
    copy = json.loads(json.dumps(value))
    copy.get('deployedBootstrap', {}).pop('canonicalSource', None)
    copy.get('coreInstallation', {}).pop('locatorPath', None)
    return copy


def verify_sources(root, manifest):
    files = manifest['files']
    if not isinstance(files, dict) or not files: raise RuntimeError('An empty source manifest is not authority')
    for name, expected in files.items():
        relative = Path(name)
        if relative.is_absolute() or '..' in relative.parts or not HEX.fullmatch(expected) or digest(read(root / relative)) != expected:
            raise RuntimeError('A release source differs from its pinned manifest')


def source_root(value):
    if not isinstance(value, (str, Path)):
        raise RuntimeError('Source-only policy requires explicit old and new source roots')
    root = Path(value)
    try:
        info = root.lstat()
        if not root.is_absolute() or '..' in root.parts or root.resolve(strict=True) != root or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
            raise RuntimeError('Source-only policy requires canonical owner source directories')
    except OSError:
        raise RuntimeError('Source-only policy requires available source roots') from None
    return root


def packaging_body(root, manifest, name):
    expected = manifest['files'].get(name)
    if not isinstance(expected, str) or not HEX.fullmatch(expected):
        raise RuntimeError('A packaging input must be present and pinned in its source manifest')
    try:
        body = read(root / name)
    except OSError:
        raise RuntimeError('A pinned packaging input is unavailable') from None
    if digest(body) != expected:
        raise RuntimeError('A packaging input differs from its source manifest')
    return body


def unique_package_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise RuntimeError('Duplicate package keys are not permitted')
        result[key] = value
    return result


def package_number(value, constructor):
    number = constructor(value)
    try:
        finite = math.isfinite(float(number))
    except OverflowError:
        finite = False
    if not finite:
        raise RuntimeError('Nonfinite package numbers are not permitted')
    return number


def package_object(body):
    if len(body) > 65536:
        raise RuntimeError('A package policy input exceeds 64 KiB')
    def reject_constant(value):
        raise RuntimeError('Non-JSON package constants are not permitted')
    try:
        value = json.loads(body.decode('utf-8'), object_pairs_hook=unique_package_object, parse_int=lambda value: package_number(value, int), parse_float=lambda value: package_number(value, Decimal), parse_constant=reject_constant)
    except (ValueError, InvalidOperation):
        raise RuntimeError('A package policy input must be valid UTF-8 JSON') from None
    if type(value) is not dict or type(value.get('scripts')) is not dict or type(value['scripts'].get('test')) is not str:
        raise RuntimeError('A package policy input requires an object with a test script')
    return value


def same_package_value(left, right):
    if type(left) is not type(right):
        return False
    if type(left) is dict:
        return left.keys() == right.keys() and all(same_package_value(left[key], right[key]) for key in left)
    if type(left) is list:
        return len(left) == len(right) and all(same_package_value(a, b) for a, b in zip(left, right))
    return left == right


def verify_test_packaging(old, new, old_root, new_root):
    before = package_object(packaging_body(old_root, old, 'package.json'))
    after = package_object(packaging_body(new_root, new, 'package.json'))
    if after['scripts']['test'] != 'node scripts/test.mjs':
        raise RuntimeError('Only the literal offline test runner command is permitted')
    before = {**before, 'scripts': {key: value for key, value in before['scripts'].items() if key != 'test'}}
    after = {**after, 'scripts': {key: value for key, value in after['scripts'].items() if key != 'test'}}
    if not same_package_value(before, after):
        raise RuntimeError('Test packaging cannot change other package fields, scripts, hooks or dependencies')
    packaging_body(new_root, new, 'scripts/test.mjs')
    if 'scripts/test.mjs' in old['files']:
        packaging_body(old_root, old, 'scripts/test.mjs')


def verify_source_only(old, new, old_root, new_root):
    if normalized_dependencies(old['dependencies']) != normalized_dependencies(new['dependencies']):
        raise RuntimeError('Source-only update cannot change dependencies, native identity or credentials')
    old_root = source_root(old_root); new_root = source_root(new_root)
    names = set(old['files']) | set(new['files'])
    changed = {name for name in names if old['files'].get(name) != new['files'].get(name)}
    test_packaging = {'package.json', 'scripts/test.mjs'}
    if changed & test_packaging:
        verify_test_packaging(old, new, old_root, new_root)
    for name in changed:
        if name in test_packaging:
            continue
        allowed = name.startswith(('public/', 'skills/')) or name.endswith('.mjs') and '/' not in name or name in UPDATE_SCRIPTS
        if name in PROTECTED or not allowed:
            raise RuntimeError('Source-only update cannot change the driver, bootstrap, native or project contract: ' + name)


def configure(profile, stage, expectation, recovery_directory=None):
    global CONTEXT
    stage = Path(stage)
    plan_bytes = read(stage / 'plan.json', private=True)
    service.configure_project(profile, stage_directory=stage)
    if service.LABEL == 'com.junyi.agentau-workbench': raise RuntimeError('Legacy controllers are outside the source-only updater')
    expected = json.loads(read(Path(expectation), private=True))
    wanted = {'version', 'label', 'profileID', 'profileSHA256', 'bindingSHA256', 'locatorSHA256', 'profileFileSHA256', 'oldRoot', 'oldStage', 'oldRelease', 'oldPlanSHA256', 'oldManifestSHA256', 'process', 'installedPlistSHA256', 'sourceBefore'}
    if set(expected) != wanted or expected['version'] != 1: raise RuntimeError('Unexpected owner expectation shape')
    journal = None
    snapshots = None
    if recovery_directory is not None:
        if recovery_directory.parent != service.STATE / 'service-updates' or not re.fullmatch(r'[a-f0-9]{24}', recovery_directory.name):
            raise RuntimeError('Select an exact private update backup')
        journal = json.loads(read(recovery_directory / 'cutover.json', private=True))
        if journal.get('expected') != expected or journal.get('stage') != str(stage) or journal.get('label') != service.LABEL:
            raise RuntimeError('The recovery owner record differs')
        snapshots = {}
        for name, before in expected['sourceBefore'].items():
            info = journal['targets'].get(name, {})
            if info.get('beforeSHA256') != before or not re.fullmatch(r'before-[0-9]+', info.get('backup', '')):
                raise RuntimeError('The registry recovery authority differs')
            data = read(recovery_directory / info['backup'], private=True)
            if digest(data) != before: raise RuntimeError('A frozen registry before snapshot differs')
            snapshots[name] = data
    plan = json.loads(plan_bytes)
    old_stage = Path(expected['oldStage']); old_root = Path(expected['oldRoot'])
    if old_stage != service.STATE / 'service-stage' and (old_stage.parent != service.STATE / 'service-update-stages' or not re.fullmatch(r'[a-f0-9]{24}', old_stage.name)):
        raise RuntimeError('The old stage is outside this selected profile')
    for key, value in [('label', service.LABEL), ('profileID', service.PROJECT_ID), ('profileSHA256', plan['profileSHA256']), ('bindingSHA256', service.BINDING_SHA256), ('locatorSHA256', service.CORE_INSTALLATION['locatorSHA256'])]:
        if expected[key] != value: raise RuntimeError('The update changes a pinned profile or installation identity')
    if digest(read(Path(profile), private=True)) != expected['profileFileSHA256'] or expected['sourceBefore'] != plan['sourceBefore']:
        raise RuntimeError('Owner profile or directory registry pins differ')
    if digest(read(old_stage / 'plan.json', private=True)) != expected['oldPlanSHA256'] or digest(read(old_stage / 'runtime-manifest.json', private=True)) != expected['oldManifestSHA256']:
        raise RuntimeError('The prior stage changed')
    old_plan = json.loads(read(old_stage / 'plan.json', private=True))
    old_manifest = json.loads(read(old_stage / 'runtime-manifest.json', private=True))
    manifest_bytes = read(stage / 'runtime-manifest.json', private=True)
    new_manifest = json.loads(manifest_bytes)
    if old_plan['release'] != expected['oldRelease'] or old_plan['registryPatch']['upsertService']['source_path'] != str(old_root) or old_plan['label'] != service.LABEL:
        raise RuntimeError('The prior stage is not the recorded selected release')
    if old_manifest.get('release') != expected['oldRelease'] or new_manifest.get('release') != plan['release'] or plan['release'] == expected['oldRelease']:
        raise RuntimeError('The exact manifests must identify distinct old and new releases')
    for key in ('profileID', 'profileSHA256', 'bindingSHA256', 'coreInstallationSHA256', 'activationFile'):
        if old_plan[key] != plan[key]: raise RuntimeError('The selected profile contract changed')
    verify_sources(old_root, old_manifest); verify_sources(ROOT, new_manifest)
    verify_source_only(old_manifest, new_manifest, old_root, ROOT)
    if new_manifest['dependencies'].get('coreInstallation') != service.CORE_INSTALLATION or expected['process']['executable'] != old_manifest['dependencies']['node']['executable']:
        raise RuntimeError('The unchanged dependency vector differs from its installed authority')
    installed = Path(plan['installedPlist'])
    if installed != Path.home() / 'Library/LaunchAgents' / (service.LABEL + '.plist') or Path(plan['candidatePlist']) != stage / (service.LABEL + '.plist'):
        raise RuntimeError('The selected plist paths differ from this profile')
    plist_bytes = read(installed, private=True)
    if journal is not None:
        info = journal['targets'].get(str(installed), {})
        if info.get('beforeSHA256') != expected['installedPlistSHA256'] or not re.fullmatch(r'before-[0-9]+', info.get('backup', '')):
            raise RuntimeError('The plist recovery authority differs')
        plist_bytes = read(recovery_directory / info['backup'], private=True)
    if digest(plist_bytes) != expected['installedPlistSHA256']:
        raise RuntimeError('The old installed plist differs')
    if digest(read(old_stage / (service.LABEL + '.plist'), private=True)) != expected['installedPlistSHA256']:
        raise RuntimeError('The old stage does not contain the installed selected plist')
    old_configuration = plistlib.loads(plist_bytes)
    if old_configuration['Label'] != service.LABEL or old_configuration['EnvironmentVariables'].get('AGENTAU_SOURCE_ROOT') != str(old_root) or old_configuration['EnvironmentVariables'].get('AGENTAU_RELEASE') != expected['oldRelease']:
        raise RuntimeError('The old plist selects a different release')
    old_environment = old_configuration['EnvironmentVariables']
    arguments = old_configuration['ProgramArguments']
    new_arguments = plistlib.loads(read(Path(plan['candidatePlist']), private=True))['ProgramArguments']
    if len(arguments) != 2 or arguments != new_arguments or str(Path(arguments[0]).resolve()) != old_manifest['dependencies']['python']['executable'] or arguments[1] != str(service.SERVICE_ROOT / 'bootstrap.py') or old_environment.get('AGENTAU_PROFILE') != str(profile) or old_environment.get('AGENTAU_EXPECTED_BINDING_SHA256') != service.BINDING_SHA256 or old_environment.get('AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256') != service.CORE_INSTALLATION['locatorSHA256']:
        raise RuntimeError('The installed launcher changed its selected profile or dependency pins')
    # Bootstrap and reference are never rewritten by this source-only action.
    deployments = plan['deployFiles']
    if len(deployments) != 2 or {Path(item['target']).name for item in deployments} != {'bootstrap.py', 'credential-reference.json'}:
        raise RuntimeError('Expected only the unchanged private bootstrap and reference')
    deployed = old_manifest['dependencies']['deployedBootstrap']
    expected_deployments = {'bootstrap.py': deployed['deployedSHA256'], 'credential-reference.json': deployed['credentialReferenceSHA256']}
    for item in deployments:
        target = Path(item['target']); source = Path(item['source'])
        if target.parent != service.SERVICE_ROOT or source != stage / target.name or item['mode'] != 0o600 or item['sha256'] != expected_deployments[target.name] or digest(read(source, private=True)) != item['sha256'] or digest(read(target, private=True)) != item['sha256']:
            raise RuntimeError('An installed private dependency differs')
    # Only the already-approved unchanged dependency vector may reach version
    # inspection. The inspector validates the same bounded bytes again before
    # running that vector; a changed file cannot become an executable fallback.
    inspected, edits = service.inspect_stage(directory_snapshots=snapshots, expected_stage_hashes={'plan.json': digest(plan_bytes), 'runtime-manifest.json': digest(manifest_bytes)})
    if inspected != plan: raise RuntimeError('The selected plan changed during inspection')
    if journal is None:
        for name, expected_hash in plan['sourceBefore'].items():
            if digest(read(Path(name))) != expected_hash: raise RuntimeError('A directory registry changed')
    CONTEXT = {'profileSHA256': plan['profileSHA256'], 'executable': new_manifest['dependencies']['node']['executable']}
    context = {'expected': expected, 'plan': plan, 'edits': edits, 'oldRoot': old_root, 'newRoot': ROOT, 'oldManifest': old_manifest, 'newManifest': new_manifest, 'stage': stage, 'profile': Path(profile), 'installed': installed, 'workspace': json.loads(read(Path(profile), private=True))['paths']['workspace'], 'stageHashes': {name: digest(read(stage / name, private=True)) for name in ('plan.json', 'runtime-manifest.json', service.LABEL + '.plist', 'bootstrap.py', 'credential-reference.json')}}
    if journal is not None and journal.get('stageHashes') != context['stageHashes']:
        raise RuntimeError('The staged update inputs changed')
    assert_files(context, journal)
    return context


CONTEXT = {}


def assert_files(context, journal=None):
    verify_sources(context['oldRoot'], context['oldManifest']); verify_sources(context['newRoot'], context['newManifest'])
    if digest(read(context['profile'], private=True)) != context['expected']['profileFileSHA256']:
        raise RuntimeError('The selected profile changed')
    for name, expected in context['stageHashes'].items():
        if digest(read(context['stage'] / name, private=True)) != expected:
            raise RuntimeError('An exact staged update input changed')
    if journal is None:
        for name, value in context['expected']['sourceBefore'].items():
            if digest(read(Path(name))) != value: raise RuntimeError('A registry changed before update')
        if digest(read(context['installed'], private=True)) != context['expected']['installedPlistSHA256']:
            raise RuntimeError('The installed plist changed before update')
    else:
        assert_journal(context, journal)
        for name, info in journal['targets'].items():
            if digest(read(Path(name))) not in {info['beforeSHA256'], info['afterSHA256']} or stat.S_IMODE(Path(name).lstat().st_mode) != info['mode']:
                raise RuntimeError('A selected update target changed outside this update')
    for item in context['plan']['deployFiles']:
        if digest(read(Path(item['target']), private=True)) != item['sha256']:
            raise RuntimeError('A private dependency changed')


def assert_journal(context, journal):
    targets = {str(context['installed']): read(Path(context['plan']['candidatePlist']), private=True), **{str(file): value for file, value in context['edits'].items()}}
    expected = context['expected']
    if journal.get('version') != 1 or journal.get('label') != service.LABEL or journal.get('profileID') != service.PROJECT_ID or journal.get('bindingSHA256') != service.BINDING_SHA256 or journal.get('expected') != expected or journal.get('stage') != str(context['stage']) or journal.get('stageHashes') != context['stageHashes'] or journal.get('newRelease') != context['plan']['release'] or set(journal.get('targets', {})) != set(targets):
        raise RuntimeError('The update journal differs from its exact selected authority')
    for index, (name, after) in enumerate(targets.items()):
        info = journal['targets'][name]
        before = expected['installedPlistSHA256'] if name == str(context['installed']) else expected['sourceBefore'][name]
        if set(info) != {'backup', 'beforeSHA256', 'afterSHA256', 'mode'} or info['backup'] != 'before-' + str(index) or info['beforeSHA256'] != before or info['afterSHA256'] != digest(after) or info['mode'] not in {0o600, 0o644} or name == str(context['installed']) and info['mode'] != 0o600:
            raise RuntimeError('A journal target differs from the reviewed before/after render')


def save(directory, journal, phase):
    service.write_journal(directory, journal, phase)


def listeners_absent():
    for port in (service.UI_PORT, service.GATEWAY_PORT):
        try:
            service.listener(port)
        except subprocess.CalledProcessError as error:
            if error.returncode == 1 and not error.output and not error.stderr: continue
            raise RuntimeError('Selected listener absence is unknown') from error
        raise RuntimeError('A selected port still has a listener; do not start or adopt it')


def stop_known(process, root, release, gate=True):
    observe(root, release, process, gate)
    subprocess.run(['/bin/launchctl', 'bootout', service.DOMAIN + '/' + service.LABEL], check=True, capture_output=True, timeout=20)
    # No second stop, force-kill or retry on an unknown outcome.
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        try:
            os.kill(process['pid'], 0)
        except ProcessLookupError:
            if service.launchd_epoch() == {'loaded': False, 'pid': None}:
                listeners_absent(); return
        time.sleep(.25)
    raise RuntimeError('The exact owned stop outcome is unconfirmed; inspect this journal before recovery')


def start_once(context, directory, journal, which):
    if service.launchd_epoch() != {'loaded': False, 'pid': None}:
        raise RuntimeError('A loaded label cannot be adopted or started again')
    listeners_absent()
    journal['pendingStart'] = which; save(directory, journal, which + '_start_intent')
    subprocess.run(['/bin/launchctl', 'bootstrap', service.DOMAIN, str(context['installed'])], check=True, capture_output=True, timeout=20)
    deadline = time.monotonic() + 55
    while time.monotonic() < deadline:
        job = service.launchd_epoch()
        if job['loaded'] and job['pid']:
            root = context['newRoot'] if which == 'new' else context['oldRoot']
            try:
                process = process_identity(job['pid'], root)
            except RuntimeError:
                # The approved bootstrap execs Node after its private key load.
                # Do not start another process while that exact job is pending.
                time.sleep(.5); continue
            journal['newProcess' if which == 'new' else 'recoveredProcess'] = process; journal['pendingStart'] = None
            save(directory, journal, which + '_process_recorded')
            release = context['plan']['release'] if which == 'new' else context['expected']['oldRelease']
            while time.monotonic() < deadline:
                try:
                    observe(root, release, process); return process
                except (RuntimeError, OSError, subprocess.SubprocessError):
                    if process_identity(job['pid'], root) != process: raise RuntimeError('The recorded startup epoch changed')
                    time.sleep(.5)
            break
        time.sleep(.5)
    raise RuntimeError('Startup health is unknown; no automatic second start or rollback was attempted')


def new_backup_directory():
    # STATE is an explicitly activated owner root, never a project directory.
    # Keep directory creation relative to checked no-follow descriptors.
    read(service.STATE / 'project-binding.json', private=True)
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
    descriptors = []
    def same(before, current):
        return (before.st_dev, before.st_ino, before.st_uid, before.st_mode) == (current.st_dev, current.st_ino, current.st_uid, current.st_mode)
    try:
        before = service.STATE.lstat()
        if not stat.S_ISDIR(before.st_mode) or before.st_uid != os.getuid() or stat.S_IMODE(before.st_mode) != 0o700:
            raise RuntimeError('The activated STATE is not an owner-private real directory')
        state_fd = os.open(service.STATE, flags); descriptors.append(state_fd)
        if not same(before, os.fstat(state_fd)): raise RuntimeError('STATE changed before backup creation')
        try: container = os.stat('service-updates', dir_fd=state_fd, follow_symlinks=False)
        except FileNotFoundError:
            if not same(before, service.STATE.lstat()): raise RuntimeError('STATE changed before backup creation')
            os.mkdir('service-updates', 0o700, dir_fd=state_fd)
            container = os.stat('service-updates', dir_fd=state_fd, follow_symlinks=False)
        if not stat.S_ISDIR(container.st_mode) or container.st_uid != os.getuid() or stat.S_IMODE(container.st_mode) != 0o700:
            raise RuntimeError('The update backup container is not an owner-private real directory')
        container_fd = os.open('service-updates', flags, dir_fd=state_fd); descriptors.append(container_fd)
        if not same(container, os.fstat(container_fd)) or not same(before, service.STATE.lstat()):
            raise RuntimeError('An update backup ancestor changed')
        nonce = os.urandom(12).hex()
        os.mkdir(nonce, 0o700, dir_fd=container_fd)
        directory = service.STATE / 'service-updates' / nonce
        if not same(before, service.STATE.lstat()) or not same(container, directory.parent.lstat()) or not stat.S_ISDIR(directory.lstat().st_mode):
            raise RuntimeError('The new backup pathname is no longer bound to its original ancestor')
        return directory
    finally:
        for descriptor in reversed(descriptors): os.close(descriptor)


def update(context):
    expected = context['expected']; plan = context['plan']
    old = observe(context['oldRoot'], expected['oldRelease'], expected['process'], False)
    assert_files(context)
    directory = new_backup_directory()
    targets = {context['installed']: read(Path(plan['candidatePlist']), private=True), **context['edits']}
    journal = {'version': 1, 'label': service.LABEL, 'profileID': service.PROJECT_ID, 'bindingSHA256': service.BINDING_SHA256, 'stage': str(context['stage']), 'stageHashes': context['stageHashes'], 'expected': expected, 'oldProcess': old, 'newRelease': plan['release'], 'targets': {}, 'preservation': preservation(context['workspace']), 'pendingStart': None}
    for index, (file, after) in enumerate(targets.items()):
        before = read(file); backup = 'before-' + str(index)
        service.atomic(directory / backup, before, 0o600)
        journal['targets'][str(file)] = {'backup': backup, 'beforeSHA256': digest(before), 'afterSHA256': digest(after), 'mode': stat.S_IMODE(file.lstat().st_mode)}
    save(directory, journal, 'prepared')
    maintenance_for(context['oldRoot'], expected['oldRelease'], old, True, False)
    save(directory, journal, 'maintenance_locked')
    observe(context['oldRoot'], expected['oldRelease'], old, True); assert_files(context)
    if preservation(context['workspace']) != journal['preservation']: raise RuntimeError('Raw state or workspace changed after locking')
    stop_known(old, context['oldRoot'], expected['oldRelease'])
    save(directory, journal, 'old_stopped')
    assert_files(context, journal)
    service.atomic(context['installed'], targets[context['installed']], 0o600)
    save(directory, journal, 'new_plist_written')
    new = start_once(context, directory, journal, 'new')
    maintenance_for(context['newRoot'], plan['release'], new, True)
    observe(context['newRoot'], plan['release'], new, True)
    assert_files(context, journal)
    if preservation(context['workspace']) != journal['preservation']: raise RuntimeError('Raw state or workspace differs; no data restoration is allowed')
    for file, after in context['edits'].items():
        info = journal['targets'][str(file)]
        if digest(read(file)) != info['beforeSHA256']: raise RuntimeError('Registry drift before publication')
        service.atomic(file, after, info['mode'])
    finalize(context, directory, journal)
    observe(context['newRoot'], plan['release'], new, False)
    return {'updated': True, 'backup': str(directory), 'pid': new['pid'], 'release': plan['release'], 'maintenance': False, 'guestBackgroundLifecycleAcceptance': 'pending actual owner trial'}


def finalize(context, directory, journal):
    if journal.get('pendingStart') or 'newProcess' not in journal: raise RuntimeError('No confirmed new process can be finalized')
    assert_files(context, journal)
    observe(context['newRoot'], context['plan']['release'], journal['newProcess'])
    gate = service.check_idle().get('maintenance')
    if gate is not True and not (gate is False and journal['phase'] in {'verified', 'updated'}):
        raise RuntimeError('The new service is not the recorded locked or verified epoch')
    for name, info in journal['targets'].items():
        if digest(read(Path(name))) != info['afterSHA256']: raise RuntimeError('Finalization requires every exact after target')
    current = preservation(context['workspace'])
    if current != journal['preservation']: raise RuntimeError('Complete selected raw state/workspace preservation failed')
    service.atomic(directory / 'after-proof.json', encoded(current), 0o600)
    save(directory, journal, 'verified')
    if gate is True:
        maintenance_for(context['newRoot'], context['plan']['release'], journal['newProcess'], False, True)
    else:
        observe(context['newRoot'], context['plan']['release'], journal['newProcess'], False)
    save(directory, journal, 'updated')
    observe(context['newRoot'], context['plan']['release'], journal['newProcess'], False)


def recover(context, directory, journal):
    if journal['label'] != service.LABEL or journal['profileID'] != service.PROJECT_ID or journal['bindingSHA256'] != service.BINDING_SHA256 or journal['stage'] != str(context['stage']):
        raise RuntimeError('Recovery belongs to a different selected update')
    assert_files(context, journal)
    for name, info in journal['targets'].items():
        if digest(read(directory / info['backup'], private=True)) != info['beforeSHA256']:
            raise RuntimeError('An update recovery snapshot changed')
    if preservation(context['workspace']) != journal['preservation']: raise RuntimeError('Recovery will not rewrite changed raw state or workspace')
    job = service.launchd_epoch()
    if job['loaded']:
        if journal.get('pendingStart'): raise RuntimeError('Startup outcome has no recorded authority; do not stop an unknown process')
        known = [(journal[key], root, release) for key, root, release in [('oldProcess', context['oldRoot'], context['expected']['oldRelease']), ('newProcess', context['newRoot'], context['plan']['release']), ('recoveredProcess', context['oldRoot'], context['expected']['oldRelease'])] if key in journal]
        match = next((item for item in known if item[0]['pid'] == job['pid']), None)
        if match is None: raise RuntimeError('Loaded recovery process is not a recorded epoch')
        process, root, release = match
        observe(root, release, process)
        maintenance_for(root, release, process, True)
        observe(root, release, process, True); assert_files(context, journal)
        # A pre-stop failure can unlock the unchanged original without cycling it.
        if root == context['oldRoot'] and all(digest(read(Path(name))) == info['beforeSHA256'] for name, info in journal['targets'].items()):
            maintenance_for(root, release, process, False, True)
            save(directory, journal, 'aborted_before_change')
            observe(root, release, process, False)
            return {'recovered': True, 'restarted': False}
        stop_known(process, root, release)
        save(directory, journal, 'recovery_stopped')
    else:
        if job != {'loaded': False, 'pid': None} or journal.get('pendingStart'):
            raise RuntimeError('Stopped recovery ownership is unknown')
        for key in ('oldProcess', 'newProcess', 'recoveredProcess'):
            if key in journal:
                try: os.kill(journal[key]['pid'], 0)
                except ProcessLookupError: continue
                raise RuntimeError('A recorded process still exists without its selected job')
        listeners_absent()
    assert_files(context, journal)
    # Each file is independently before/after-bound. A recovery interruption
    # can resume without moving or overwriting unknown bytes.
    for name, info in journal['targets'].items():
        file = Path(name); current = digest(read(file))
        if current == info['beforeSHA256']: continue
        if current != info['afterSHA256']: raise RuntimeError('A recovery target changed immediately before restore')
        service.atomic(file, read(directory / info['backup'], private=True), info['mode'])
        save(directory, journal, 'recovery_files_restoring')
    process = start_once(context, directory, journal, 'old')
    journal['recoveredProcess'] = process
    maintenance_for(context['oldRoot'], context['expected']['oldRelease'], process, True)
    observe(context['oldRoot'], context['expected']['oldRelease'], process, True)
    if preservation(context['workspace']) != journal['preservation']: raise RuntimeError('Recovered raw state/workspace differs')
    maintenance_for(context['oldRoot'], context['expected']['oldRelease'], process, False, True)
    save(directory, journal, 'rolled_back')
    observe(context['oldRoot'], context['expected']['oldRelease'], process, False)
    return {'recovered': True, 'pid': process['pid'], 'maintenance': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile', required=True)
    parser.add_argument('--stage', type=Path, required=True)
    parser.add_argument('--expect', type=Path, required=True, help='Owner-private independently reviewed old epoch and pin record')
    action = parser.add_mutually_exclusive_group()
    action.add_argument('--update', action='store_true')
    action.add_argument('--recover', type=Path)
    action.add_argument('--finalize', type=Path)
    args = parser.parse_args()
    context = configure(args.profile, args.stage, args.expect, args.recover or args.finalize)
    if args.recover or args.finalize:
        directory = args.recover or args.finalize
        if directory.parent != service.STATE / 'service-updates' or not re.fullmatch(r'[a-f0-9]{24}', directory.name):
            raise RuntimeError('Select an exact private update backup')
        journal = json.loads(read(directory / 'cutover.json', private=True))
        if journal['expected'] != context['expected']: raise RuntimeError('The recovery owner expectation differs')
        if args.recover: result = recover(context, directory, journal)
        else: finalize(context, directory, journal); result = {'finalized': True, 'maintenance': False}
    else:
        observe(context['oldRoot'], context['expected']['oldRelease'], context['expected']['process'], False)
        result = update(context) if args.update else {'checkOnly': True, 'release': context['plan']['release'], 'label': service.LABEL, 'sourceOnly': True, 'mutation': False}
    print(json.dumps(result, indent=2))


if __name__ == '__main__': main()
