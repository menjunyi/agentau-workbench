#!/usr/bin/env python3
"""Load an existing credential privately, then replace this process with Node."""
import json,os,sys,shutil,subprocess,getpass
from pathlib import Path
import select
import signal
root=Path(__file__).resolve().parent
source=Path(os.environ.get('AGENTAU_SOURCE_ROOT',str(root)))
def reap_paused_controller(node, source, selected):
    """Release a suspended interactive controller with the same verified identity."""
    if not (sys.platform.startswith('linux') and hasattr(os, 'pidfd_open')
            and hasattr(signal, 'pidfd_send_signal')):
        return
    command = [os.fsencode(node), os.fsencode(source / 'server.mjs')]
    identity = {
        os.fsencode('AGENTAU_PROFILE=' + selected['activationFile']),
        os.fsencode('AGENTAU_EXPECTED_BINDING_SHA256=' + selected['bindingSHA256']),
        os.fsencode('AGENTAU_EXPECTED_PROFILE_SHA256=' + selected['profileSHA256']),
        b'AGENTAU_AUTOSTART_VM=1',
    }
    for entry in Path('/proc').iterdir():
        if not entry.name.isdecimal():
            continue
        try:
            if entry.stat().st_uid != os.getuid():
                continue
            if (entry / 'cmdline').read_bytes().rstrip(b'\0').split(b'\0') != command:
                continue
            handle = os.pidfd_open(int(entry.name))
            try:
                if (entry / 'cmdline').read_bytes().rstrip(b'\0').split(b'\0') != command:
                    continue
                metadata = set((entry / 'environ').read_bytes().split(b'\0'))
                if not identity.issubset(metadata):
                    continue
                status = (entry / 'status').read_text().splitlines()
                if not any(line.split()[:2] == ['State:', 'T'] for line in status):
                    continue
                for action in (signal.SIGTERM, signal.SIGCONT):
                    signal.pidfd_send_signal(handle, action)
                poller = select.poll()
                poller.register(handle, select.POLLIN)
                if not poller.poll(5000):
                    raise RuntimeError('The paused AgentAU controller did not exit in time.')
                print('Released paused AgentAU controller ' + entry.name + '.', file=sys.stderr)
            finally:
                os.close(handle)
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue

try:
    node=shutil.which('node')
    if not node: raise RuntimeError('Node.js is unavailable.')
    profile=os.environ.get('AGENTAU_PROFILE')
    if not profile: raise RuntimeError('An owner-selected project profile is required.')
    profile_env={'HOME':str(Path.home()),'PATH':'/usr/bin:/bin:/usr/sbin:/sbin','LANG':'en_US.UTF-8'}
    expected_core=os.environ.get('AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256')
    if expected_core is not None: profile_env['AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256']=expected_core
    selected=json.loads(subprocess.check_output([node,str(source/'scripts/project-contract.mjs'),profile],env=profile_env,text=True,timeout=15))
    expected_binding=os.environ.get('AGENTAU_EXPECTED_BINDING_SHA256')
    if expected_binding is not None and expected_binding!=selected['bindingSHA256']:
        raise RuntimeError('The staged project binding changed; explicit migration is required.')
    core_hash=selected['coreInstallation']['locatorSHA256']
    if not isinstance(core_hash,str) or len(core_hash)!=64 or any(c not in '0123456789abcdef' for c in core_hash) or selected['coreInstallation'].get('verified') is not True:
        raise RuntimeError('The shared core installation was not verified.')
    if expected_core is not None and expected_core!=core_hash:
        raise RuntimeError('The staged core installation locator changed.')
    selected_instance=selected['project']['driver']['instance']
    reserved=json.loads(subprocess.check_output([node,str(source/'scripts/project-reservation.mjs'),selected['activationFile'],selected['profileSHA256'],selected['bindingSHA256']],env=profile_env,text=True,timeout=15))
    if reserved.get('reservationVerified') is not True or reserved.get('alreadyActivated') is not True or reserved.get('globalConflictsChecked') is not True or reserved.get('driverVerified') is not False or reserved.get('profileSHA256')!=selected['profileSHA256'] or reserved.get('bindingSHA256')!=selected['bindingSHA256'] or reserved.get('activationFile')!=selected['activationFile'] or reserved.get('instance')!=selected_instance:
        raise RuntimeError('The selected project has no verified existing host reservation.')
    if os.environ.get('AGENTAU_AUTOSTART_VM')=='1':
        lima=os.environ.get('AGENTAU_LIMACTL') or shutil.which('limactl') or str(Path.home()/'.local/opt/lima-2.2.1/bin/limactl')
        process_env={'HOME':str(Path.home()),'PATH':'/usr/bin:/bin:/usr/sbin:/sbin','LANG':'en_US.UTF-8'}
        result=subprocess.run([lima,'list','--json'],env=process_env,capture_output=True,text=True,check=True,timeout=30)
        instance=next((json.loads(line) for line in result.stdout.splitlines() if json.loads(line).get('name')==selected_instance),None)
        if not instance: raise RuntimeError('The configured AgentAU VM does not exist; it was not created automatically.')
        if instance.get('status')=='Stopped':
            started=subprocess.run([lima,'start','--tty=false',selected_instance],env=process_env,capture_output=True,text=True,timeout=240)
            if started.returncode: raise RuntimeError('The AgentAU VM could not start.')
        elif instance.get('status')!='Running': raise RuntimeError('The AgentAU VM is not in a startable state.')
    activation_args=[node,str(source/'scripts/project-activate.mjs'),selected['activationFile'],selected['profileSHA256']]
    if os.environ.get('AGENTAU_LEGACY_ADOPTION'): activation_args.append(os.environ['AGENTAU_LEGACY_ADOPTION'])
    activation_env={**profile_env,'AGENTAU_EXPECTED_BINDING_SHA256':selected['bindingSHA256'],'AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256':core_hash}
    activated=json.loads(subprocess.check_output(activation_args,env=activation_env,text=True,timeout=30))
    if activated.get('bindingVerified') is not True or activated.get('driverVerified') is not True or activated.get('profileSHA256')!=selected['profileSHA256'] or activated.get('bindingSHA256')!=selected['bindingSHA256'] or activated.get('coreInstallationSHA256')!=core_hash:
        raise RuntimeError('The selected project did not pass trusted startup binding verification.')
    key=os.environ.get('AGENTAUS_API_KEY','').strip()
    if not key and os.environ.get('AGENTAU_CREDENTIAL_REFERENCE'):
        import boto3
        reference=json.loads(Path(os.environ.get('AGENTAU_CREDENTIAL_REFERENCE',str(root.parent/'.local/credential-reference.json'))).read_text())
        s=boto3.Session(profile_name=reference['aws_profile'],region_name=reference['aws_region'])
        if s.client('sts').get_caller_identity()['Account']!=reference['aws_account']:
            raise RuntimeError('The credential account does not match.')
        record=json.loads(s.client('ssm').get_parameter(Name=reference['ssm_parameter'],WithDecryption=True)['Parameter']['Value'])
        key=record.get('api_key','').strip()
    if not key and sys.stdin.isatty():
        key=getpass.getpass('Agentaus API key (input hidden): ').strip()
    if not key: raise RuntimeError('Provide your own Agentaus API key at the prompt or through AGENTAUS_API_KEY.')
    if os.environ.get('AGENTAU_REAP_PAUSED_CONTROLLER') == '1':
        reap_paused_controller(node, source, selected)
    env={k:v for k,v in os.environ.items() if not any(x in k.upper() for x in ('API_KEY','AUTH_TOKEN','SECRET_ACCESS','SESSION_TOKEN'))}
    read_fd,write_fd=os.pipe()
    os.set_inheritable(read_fd,True)
    os.write(write_fd,key.encode())
    os.close(write_fd)
    env['AGENTAUS_KEY_FD']=str(read_fd)
    env['AGENTAU_PROFILE']=selected['activationFile']
    env['AGENTAU_EXPECTED_BINDING_SHA256']=selected['bindingSHA256']
    env['AGENTAU_EXPECTED_PROFILE_SHA256']=selected['profileSHA256']
    env['AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256']=core_hash
    env.pop('AGENTAU_LEGACY_ADOPTION',None)
    env.pop('AGENTAU_REAP_PAUSED_CONTROLLER',None)
    os.execve(node,[node,str(source/'server.mjs')],env)
except Exception as e:
    print('AgentAU could not start: '+type(e).__name__,file=sys.stderr)
    raise SystemExit(1)
