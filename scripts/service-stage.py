#!/usr/bin/env python3
"""Prepare a user LaunchAgent and a narrowly scoped registry patch; never install them."""
import argparse,hashlib,json,os,plistlib,re,shutil,sys,subprocess
from pathlib import Path
from urllib.parse import quote
ROOT=Path(__file__).resolve().parents[1]
LABEL='com.junyi.agentau-workbench'

def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage',action='store_true',help='Write private candidate files without changing a service')
    parser.add_argument('--profile',default=os.environ.get('AGENTAU_PROFILE'),help='Owner-only selected project profile')
    parser.add_argument('--legacy-service-identity',action='store_true',help='Explicitly retain the original single Workbench label and bootstrap location')
    parser.add_argument('--update-stage',help='Prepare a new, never reused 24-hex nonce stage for explicit source-only update')
    args=parser.parse_args()
    home=Path.home()
    python=home/'.local/share/aws-1password-sync/runtime/venv/bin/python'
    if not python.is_file(): python=Path(sys.executable)
    node=shutil.which('node')
    if not node: raise RuntimeError('Node.js is unavailable')
    if not args.profile: raise RuntimeError('Select an owner-only project profile before staging a service')
    profile_env={'HOME':str(home),'PATH':'/usr/bin:/bin:/usr/sbin:/sbin','LANG':'en_US.UTF-8'}
    selection=json.loads(subprocess.check_output([node,str(ROOT/'scripts/project-contract.mjs'),args.profile],env=profile_env,text=True,timeout=15))
    project=selection['project']
    state=Path(project['controller']['stateRoot'])
    output=state/'service-stage'
    if args.update_stage is not None:
        if not re.fullmatch(r'[a-f0-9]{24}',args.update_stage) or args.legacy_service_identity:
            raise RuntimeError('Source updates require a selected nonlegacy profile and a 24-hex stage nonce')
        output=state/'service-update-stages'/args.update_stage
    label=LABEL if args.legacy_service_identity else LABEL+'.'+project['profileID']
    registry_id='agentau-workbench' if args.legacy_service_identity else 'agentau-workbench-'+project['profileID']
    service_root=home/'.local/share/agentau-workbench' if args.legacy_service_identity else home/'.local/share/agentau-workbench/instances'/project['profileID']
    ui_port=project['controller']['uiPort']; gateway_port=project['controller']['gatewayPort']
    reference_source=ROOT.parent/'.local/credential-reference.json'
    saved_reference=json.loads(reference_source.read_text())
    reference_bytes=(json.dumps({key:saved_reference[key] for key in ['aws_profile','aws_region','aws_account','ssm_parameter']},sort_keys=True,indent=2)+'\n').encode()
    deploy=[{'source':str(output/'bootstrap.py'),'target':str(service_root/'bootstrap.py'),'sha256':digest(ROOT/'bootstrap.py'),'mode':0o600,'kind':'canonical_bootstrap_copy'}, {'source':str(output/'credential-reference.json'),'target':str(service_root/'credential-reference.json'),'sha256':hashlib.sha256(reference_bytes).hexdigest(),'mode':0o600,'kind':'nonsecret_credential_reference'}]
    files={}
    for name in ['bootstrap.py','computer.swift','CaptureSupport.swift','AXSupport.swift','NativeInputSupport.swift','NativeAuthorizationSupport.swift','package.json']+[p.name for p in sorted(ROOT.glob('*.mjs'))]:
        p=ROOT/name
        if p.exists(): files[name]=digest(p)
    for folder in ['public','skills','scripts']:
        for p in sorted((ROOT/folder).rglob('*')):
            if p.is_file() and not p.is_symlink() and '__pycache__' not in p.parts: files[str(p.relative_to(ROOT))]=digest(p)
    installation=selection['coreInstallation']
    if installation.get('verified') is not True or installation.get('signatureVerified') is not True or installation['applicationPath']!=project['native']['coreApplication']:
        raise RuntimeError('The shared core installation contract was not verified.')
    dependencies={'node':{'executable':str(Path(node).resolve()),'version':subprocess.check_output([node,'--version'],text=True,timeout=10).strip()},'python':{'executable':str(python.resolve()),'version':subprocess.check_output([str(python),'-c','import platform;print(platform.python_version())'],text=True,timeout=10).strip()},'computerHelper':{'binarySHA256':installation['executableSHA256'],'infoPlistSHA256':installation['infoPlistSHA256'],'signature':installation['signature'],'bundleInventorySHA256':installation['bundleInventorySHA256']},'coreInstallation':installation}
    dependencies['deployedBootstrap']={'canonicalSource':str(ROOT/'bootstrap.py'),'canonicalSHA256':digest(ROOT/'bootstrap.py'),'deployedPath':str(service_root/'bootstrap.py'),'deployedSHA256':deploy[0]['sha256'],'credentialReferenceSHA256':deploy[1]['sha256']}
    manifest_hash=hashlib.sha256(json.dumps({'files':files,'dependencies':dependencies},sort_keys=True).encode()).hexdigest()
    release='0.1.0-'+manifest_hash[:12]
    plist={'Label':label,'ProgramArguments':[str(python),str(service_root/'bootstrap.py')],'WorkingDirectory':str(service_root),'RunAtLoad':True,'KeepAlive':True,'ThrottleInterval':10,'ProcessType':'Background','EnvironmentVariables':{'HOME':str(home),'PATH':str(Path(node).parent)+':/usr/bin:/bin:/usr/sbin:/sbin','AGENTAU_SOURCE_ROOT':str(ROOT),'AGENTAU_CREDENTIAL_REFERENCE':str(service_root/'credential-reference.json'),'AGENTAU_RELEASE':release,'AGENTAU_AUTOSTART_VM':'1','AGENTAU_PROFILE':selection['activationFile'],'AGENTAU_EXPECTED_BINDING_SHA256':selection['bindingSHA256'],'AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256':installation['locatorSHA256']},'StandardOutPath':str(state/'service.stdout.log'),'StandardErrorPath':str(state/'service.stderr.log')}
    registry_paths=[home/'.local/share/mac-mini-services/services.json',home/'Documents/GitHub/mac-mini-services/services.json']
    dashboard_paths=[home/'.local/share/mac-mini-services/app.js',home/'Documents/GitHub/mac-mini-services/app.js']
    before={str(p):digest(p) for p in registry_paths+dashboard_paths if p.exists()}
    entry={'id':registry_id,'name':'AgentAU Workbench','description':'Agentaus coding, skills and desktop workbench: '+project['guidance']['projectLabel'],'kind':'web','managed':True,'port':ui_port,'related_ports':[gateway_port],'path':'/','health':'/healthz','local_url':f'http://127.0.0.1:{ui_port}/','url':f'http://127.0.0.1:{ui_port}/','source_path':str(ROOT),'data_path':str(state),'process_owner':home.name,'launchd_label':label,'startup_scope':'user_login','remote_exposure':'none','release':release,'runtime_manifest':str(output/'runtime-manifest.json'),'provider':'Agentaus only','shell_boundary':'dedicated '+project['driver']['instance']+' VM; no host mounts or fallback'}
    plan={'staged':args.stage,'activeServiceChanged':False,'label':label,'profileID':project['profileID'],'profileSHA256':selection['profileSHA256'],'bindingSHA256':selection['bindingSHA256'],'coreInstallationSHA256':installation['locatorSHA256'],'activationFile':selection['activationFile'],'candidatePlist':str(output/(label+'.plist')),'installedPlist':str(home/'Library/LaunchAgents'/(label+'.plist')),'release':release,'runtimeSHA256':manifest_hash,'sourceBefore':before,'deployFiles':deploy,'temporaryProgramArguments':[str(python),str(ROOT/'bootstrap.py')],'registryPatch':{'upsertService':entry,'addIgnoredPort':gateway_port,'preserveOtherFields':True},'dashboardIcon':{'id':registry_id,'dataURI':'data:image/svg+xml,'+quote((ROOT/'public/mark.svg').read_text(),safe='')},'routesChanged':False,'startupMeaning':'Runs after this user logs in; no claim of pre-login service','cutoverGate':'All model turns idle, permission window closed, temporary listener ownership verified. Preserve VM application, data and tunnel. Recheck source hashes before install.'}
    if args.stage:
        if args.update_stage is not None:
            for parent in [*reversed(state.parents),state]:
                info=parent.lstat()
                if not parent.is_dir() or parent.is_symlink() or info.st_uid not in {0,os.getuid()} or info.st_mode & 0o022:
                    raise RuntimeError('An update stage ancestor is not an owned real directory')
            container=state/'service-update-stages'
            if not container.exists(): container.mkdir(mode=0o700)
            info=container.lstat()
            if container.is_symlink() or not container.is_dir() or info.st_uid!=os.getuid() or info.st_mode & 0o777!=0o700:
                raise RuntimeError('The update stage container is not owner-private')
            output.mkdir(mode=0o700)
        else:
            output.mkdir(parents=True,exist_ok=True,mode=0o700)
        for file,data in [(output/(label+'.plist'),plistlib.dumps(plist)),(output/'runtime-manifest.json',(json.dumps({'release':release,'files':files,'dependencies':dependencies},indent=2)+'\n').encode()),(output/'plan.json',(json.dumps(plan,ensure_ascii=False,indent=2)+'\n').encode()),(output/'bootstrap.py',(ROOT/'bootstrap.py').read_bytes()),(output/'credential-reference.json',reference_bytes)]:
            file.write_bytes(data);file.chmod(0o600)
    print(json.dumps({k:v for k,v in plan.items() if k not in ['sourceBefore','registryPatch','dashboardIcon']},ensure_ascii=False,indent=2))
if __name__=='__main__':main()
