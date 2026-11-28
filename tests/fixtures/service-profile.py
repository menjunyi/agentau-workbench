import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
SOURCE = Path(__file__).resolve().parents[2] / 'scripts/service-install.py'


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


class ServiceFixture(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location('private_profile_installer', SOURCE)
        self.m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.m)
        self.temporary = tempfile.TemporaryDirectory(prefix='profile-installer-')
        self.addCleanup(self.temporary.cleanup)
        self.home = Path(self.temporary.name).resolve()
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch('pathlib.Path.home', return_value=self.home))
        m = self.m
        m.REGISTRY_ID = 'agentau-workbench-synthetic'; m.UI_PORT = 10120; m.GATEWAY_PORT = 10121
        m.CORE_NATIVE_APP = self.home / 'synthetic-core.app'
        m.ACTIVATION_FILE = str(self.home / 'owner/profile.json')
        Path(m.ACTIVATION_FILE).parent.mkdir(mode=0o700)
        m.PROJECT_ID = 'synthetic'; m.BINDING_SHA256 = 'b' * 64
        m.LABEL = 'com.junyi.agentau-workbench.synthetic'
        m.ROOT = self.home / 'core'; m.ROOT.mkdir()
        (m.ROOT / 'server.mjs').write_text('// Synthetic source.\n')
        (m.ROOT / 'bootstrap.py').write_text('# Synthetic launcher.\n')
        m.STATE = self.home / 'state'; m.STATE.mkdir(mode=0o700)
        m.STAGE = m.STATE / 'service-stage'; m.STAGE.mkdir(mode=0o700)
        m.SERVICE_ROOT = self.home / '.local/share/agentau-workbench/instances/synthetic'
        m.SERVICE_ROOT.mkdir(parents=True, mode=0o700)
        (self.home / '.local/share/agentau-workbench').chmod(0o700)
        (self.home / '.local/share/agentau-workbench/instances').chmod(0o700)
        self.backup = m.STATE / 'service-backups/synthetic'
        self.backup.mkdir(parents=True, mode=0o700)
        self.installed = self.home / 'Library/LaunchAgents' / (m.LABEL + '.plist')
        self.installed.parent.mkdir(parents=True)
        self.configuration = {'Label': m.LABEL, 'ProgramArguments': ['/synthetic/python', str(m.SERVICE_ROOT / 'bootstrap.py')], 'EnvironmentVariables': {'AGENTAU_PROFILE': '/synthetic/private/profile.json'}}
        plist = plistlib.dumps(self.configuration)
        self.installed.write_bytes(plist)
        (self.backup / (m.LABEL + '.plist')).write_bytes(plist)
        self.registry = self.home / 'services.json'
        self.registry.write_bytes(b'{"state":"after"}\n')
        (self.backup / 'registry.before').write_bytes(b'{"state":"before"}\n')
        self.launcher = m.SERVICE_ROOT / 'bootstrap.py'
        self.launcher.write_bytes(b'# New private launcher.\n')
        self.launcher.chmod(0o600)
        (self.backup / 'launcher.before').write_bytes(b'# Original private launcher.\n')
        self.raw = m.STATE / 'synthetic-session.json'
        self.raw.write_bytes(b'{"messages":[],"journal":{},"settings":{},"usage":{}}\n')
        self.raw_before = self.raw.read_bytes()
        self.epochs = {pid: {'pid': pid, 'uid': os.getuid(), 'command': 'synthetic-node ' + str(m.ROOT / 'server.mjs'), 'started': 'synthetic-start-' + str(pid), 'cwd': str(m.ROOT)} for pid in [100, 200, 300, 777]}
        self.current = 200; self.alive = {200}; self.healthy = True
        self.release = 'new-release'; self.job = {'loaded': True, 'pid': 200}; self.gate = False
        self.profile = {'id': m.PROJECT_ID, 'bindingSHA256': m.BINDING_SHA256, 'configurationSHA256': 'c' * 64}
        self.effects = []; self.gates = []; self.starts = 0
        self.sessions = [{'id': 'fixture-session', 'status': 'idle', 'events': []}]
        self.plan = {'bindingSHA256': m.BINDING_SHA256, 'profileID': m.PROJECT_ID, 'sourceBefore': {str(self.registry): digest(self.backup / 'registry.before')}, 'deployFiles': [{'target': str(self.launcher)}], 'temporaryProgramArguments': ['/synthetic/python', str(m.ROOT / 'bootstrap.py')]}
        (self.backup / 'plan.json').write_text(json.dumps(self.plan))
        (self.backup / 'runtime-manifest.json').write_text(json.dumps({'files': {'server.mjs': digest(m.ROOT / 'server.mjs')}}))
        (self.backup / 'before.json').write_text(json.dumps({'sessions': m.session_record({'sessions': self.sessions})}))
        self.journal = {'profileID': m.PROJECT_ID, 'profileBindingSHA256': m.BINDING_SHA256, 'label': m.LABEL, 'installedPlist': str(self.installed), 'candidateSHA256': digest(self.installed), 'beforeProcess': self.epochs[100], 'newProcess': self.epochs[200], 'beforeRelease': 'old-release', 'newRelease': 'new-release', 'directoryFiles': {str(self.registry): {'backup': 'registry.before', 'beforeSHA256': digest(self.backup / 'registry.before'), 'afterSHA256': digest(self.registry)}}, 'deployedFiles': {str(self.launcher): {'backup': 'launcher.before', 'beforeSHA256': digest(self.backup / 'launcher.before'), 'afterSHA256': digest(self.launcher), 'beforeMode': 0o600}}, 'temporaryProgramArguments': self.plan['temporaryProgramArguments'], 'phase': 'launchagent_bootstrapped', 'unconfirmedLaunchPIDs': [200]}
        self.save_journal()
        self.stack.enter_context(patch.object(m, 'read_json', side_effect=self.read_json))
        self.stack.enter_context(patch.object(m, 'listener', side_effect=self.listener))
        self.real_identity = m.identity
        self.stack.enter_context(patch.object(m, 'identity', side_effect=lambda pid: dict(self.epochs[pid])))
        self.stack.enter_context(patch.object(m, 'maintenance', side_effect=self.maintenance))
        self.stack.enter_context(patch.object(m.subprocess, 'run', side_effect=self.process))
        self.stack.enter_context(patch.object(m.subprocess, 'Popen', side_effect=self.start))
        self.stack.enter_context(patch.object(m.os, 'kill', side_effect=self.signal))
        self.stack.enter_context(patch.object(m.time, 'sleep', return_value=None))
        original_atomic = m.atomic
        def atomic(file, content, mode=None):
            self.effects.append(('write', str(file)))
            return original_atomic(file, content, mode)
        self.stack.enter_context(patch.object(m, 'atomic', side_effect=atomic))
        self.stack.enter_context(patch.object(m, 'run', side_effect=AssertionError('Unmocked external metadata command')))

    def save_journal(self):
        (self.backup / 'cutover.json').write_text(json.dumps(self.journal))

    def read_json(self, url):
        if url.endswith('/healthz'):
            if not self.healthy:
                raise OSError('Synthetic unavailable health')
            return {'ok': True, 'pid': self.current, 'release': self.release}
        assert url.endswith('/api/state')
        return {'profile': dict(self.profile), 'sessions': json.loads(json.dumps(self.sessions)), 'activeSessions': 0, 'gatewayRequests': 0, 'permissionWindow': {'open': False}, 'maintenance': self.gate}

    def listener(self, port):
        if not self.healthy:
            raise subprocess.CalledProcessError(1, ['synthetic-listener'], output='', stderr='')
        return self.current

    def maintenance(self, enabled):
        self.gates.append(enabled); self.gate = enabled

    def signal(self, pid, number):
        assert number == 0, 'No actual signal may be submitted by these fixtures'
        if pid not in self.alive:
            raise ProcessLookupError()

    def process(self, args, **options):
        if args[1] == 'print':
            text = 'pid = ' + str(self.job['pid']) + '\n' if self.job['pid'] else 'state = synthetic-stopped\n'
            return subprocess.CompletedProcess(args, 0 if self.job['loaded'] else 113, text if self.job['loaded'] else '', '')
        self.effects.append((args[1], tuple(args)))
        if args[1] == 'bootout':
            self.alive.discard(self.current); self.healthy = False; self.job = {'loaded': False, 'pid': None}
            return subprocess.CompletedProcess(args, 0, '', '')
        raise AssertionError('Unexpected external action: ' + repr(args))

    def start(self, args, **options):
        assert args == self.plan['temporaryProgramArguments']
        assert options['env']['AGENTAU_RELEASE'] == 'old-release'
        self.effects.append(('Popen', tuple(args))); self.starts += 1
        self.current = 300; self.alive.add(300); self.healthy = True; self.release = 'old-release'
        return types.SimpleNamespace(pid=300)

    def refuse(self):
        before = {file: file.read_bytes() for file in [self.installed, self.registry, self.launcher, self.raw] if file.exists()}
        with self.assertRaises((RuntimeError, OSError)):
            self.m.recover(self.backup)
        self.assertEqual(self.effects, [])
        for file, data in before.items():
            self.assertEqual(file.read_bytes(), data)


    def select_profile(self):
        m = self.m
        code = self.home / 'code'; code.mkdir(mode=0o700, exist_ok=True)
        raw = {'schemaVersion':1,'project':{'id':'synthetic','label':'Synthetic service'},'paths':{'workspace':str(code),'stateRoot':str(m.STATE)},'references':None,'runner':{'driver':'lima','instance':'synthetic-vm','guestWorkspace':str(code),'runtimeData':'/home/agentau/.local/share/synthetic/data','controlRoot':'/home/agentau/.agentau-harness-control/synthetic'},'ports':{'uiHost':10120,'gatewayHost':10121,'gatewayGuest':10221,'previewHost':10127,'previewGuest':10227},'applicationEnvironment':{'APP_DATA_DIR':'runtimeData','PORT':'previewGuestPort'},'projectSyncExcludes':[],'discoveryOmitDirectoryNames':[],'instructions':[]}
        Path(m.ACTIVATION_FILE).write_text(json.dumps(raw)); Path(m.ACTIVATION_FILE).chmod(0o600)
        contents = m.CORE_NATIVE_APP / 'Contents'; (contents / 'MacOS').mkdir(parents=True, mode=0o700)
        (contents / 'Info.plist').write_bytes(b'Synthetic metadata only.'); (contents / 'MacOS/agentau-computer').write_bytes(b'Synthetic helper; never executed.')
        rows = []
        def inventory(directory):
            rows.append({'path':'.' if directory==m.CORE_NATIVE_APP else directory.relative_to(m.CORE_NATIVE_APP).as_posix(),'kind':'directory','mode':directory.stat().st_mode&0o777})
            for file in sorted(directory.iterdir()):
                if file.is_dir():inventory(file)
                else:rows.append({'path':file.relative_to(m.CORE_NATIVE_APP).as_posix(),'kind':'file','mode':file.stat().st_mode&0o777,'bytes':file.stat().st_size,'sha256':digest(file)})
        inventory(m.CORE_NATIVE_APP)
        locator = {'version':1,'applicationPath':str(m.CORE_NATIVE_APP),'executableSHA256':digest(contents/'MacOS/agentau-computer'),'infoPlistSHA256':digest(contents/'Info.plist'),'bundleInventorySHA256':hashlib.sha256(json.dumps(rows,sort_keys=True).encode()).hexdigest(),'signature':{'Identifier':'com.junyi.agentau-computer','CDHash':'a'*40,'Signature':'adhoc','TeamIdentifier':'not set'}}
        (m.ROOT / '.local').mkdir(mode=0o700); locator_file=m.ROOT/'.local/core-installation.json';locator_file.write_text(json.dumps(locator));locator_file.chmod(0o600)
        installation = {**locator,'locatorPath':str(locator_file),'locatorSHA256':digest(locator_file),'verified':True,'signatureVerified':True,'tccAuthorizationChecked':False}
        self.addCleanup(lambda: self.assertEqual(digest(locator_file), installation['locatorSHA256']))
        selected = {'coreInstallation':installation,'project':{'profileID':'synthetic','controller':{'stateRoot':str(m.STATE),'uiPort':10120,'gatewayPort':10121},'native':{'coreApplication':str(m.CORE_NATIVE_APP)}},'bindingSHA256':m.BINDING_SHA256,'profileSHA256':'a'*64,'activationFile':m.ACTIVATION_FILE}
        staged = {'coreInstallationSHA256':installation['locatorSHA256'],'profileID':'synthetic','bindingSHA256':m.BINDING_SHA256,'profileSHA256':'a'*64,'activationFile':m.ACTIVATION_FILE,'label':m.LABEL,'registryPatch':{'upsertService':{'id':m.REGISTRY_ID},'addIgnoredPort':10121},'dashboardIcon':{'id':m.REGISTRY_ID}}
        (m.STAGE / 'plan.json').write_text(json.dumps(staged))
        def contract(args,**options):
            assert args == ['/synthetic/node',str(m.ROOT/'scripts/project-contract.mjs'),m.ACTIVATION_FILE]
            assert set(options['env']) == {'HOME','PATH','LANG'}
            return json.dumps(selected)
        with patch.object(m.shutil,'which',return_value='/synthetic/node'),patch.object(m.subprocess,'check_output',side_effect=contract):m.configure_project(m.ACTIVATION_FILE)
        return selected
