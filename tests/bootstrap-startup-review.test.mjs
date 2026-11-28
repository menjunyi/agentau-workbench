import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";

import { profileFixture } from "./fixtures/profile-fixture.mjs";
const fixture = await profileFixture();
const source = fs.readFileSync(new URL("../bootstrap.py", import.meta.url), "utf8");
const driver = String.raw`
import contextlib,io,json,os,pathlib,subprocess,sys,tempfile,types
from unittest.mock import patch
request=json.load(sys.stdin)
scenario=request['scenario']
key='AUDIT_BOOTSTRAP_FAKE_KEY'
calls=[]
selected=request['selected'];reservation_verified=False
def contract(args,**options):
    global reservation_verified
    assert key not in json.dumps(options['env'])
    if args[1].endswith('/project-contract.mjs'):
        assert args[2]==selected['activationFile']
        assert set(options['env'])=={'HOME','PATH','LANG','AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256'}
        assert options['env']['AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256']==selected['coreInstallation']['locatorSHA256']
        return json.dumps(selected)
    if args[1].endswith('/project-reservation.mjs'):
        assert args[2:]==[selected['activationFile'],selected['profileSHA256'],selected['bindingSHA256']]
        assert set(options['env'])=={'HOME','PATH','LANG','AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256'}
        assert options['env']['AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256']==selected['coreInstallation']['locatorSHA256']
        reservation_verified=True
        return json.dumps({'reservationVerified':True,'alreadyActivated':True,'globalConflictsChecked':True,'driverVerified':False,'profileSHA256':selected['profileSHA256'],'bindingSHA256':selected['bindingSHA256'],'activationFile':selected['activationFile'],'instance':selected['project']['driver']['instance']})
    assert args[1].endswith('/project-activate.mjs') and args[2:]==[selected['activationFile'],selected['profileSHA256']]
    assert options['env']['AGENTAU_EXPECTED_BINDING_SHA256']==selected['bindingSHA256']
    assert options['env']['AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256']==selected['coreInstallation']['locatorSHA256']
    return json.dumps({'bindingVerified':True,'driverVerified':True,'bindingSHA256':selected['bindingSHA256'],'profileSHA256':selected['profileSHA256'],'coreInstallationSHA256':selected['coreInstallation']['locatorSHA256']})
class ExecCaptured(BaseException): pass
def child(args,**options):
    assert reservation_verified,'Readonly host reservation must precede every VM command'
    calls.append(args)
    assert set(options['env'])=={'HOME','PATH','LANG'}
    assert key not in json.dumps(options['env'])
    if args[1:] == ['list','--json']:
        records=[{'name':'postiz','status':'Running'}]
        if scenario!='missing': records.append({'name':selected['project']['driver']['instance'],'status':'Stopped' if scenario in ('stopped','failed-start') else 'Starting' if scenario=='transient' else 'Running'})
        return subprocess.CompletedProcess(args,0,stdout='\n'.join(json.dumps(x) for x in records),stderr='')
    assert args[1:]==['start','--tty=false',selected['project']['driver']['instance']], args
    return subprocess.CompletedProcess(args,1 if scenario=='failed-start' else 0,stdout='',stderr='')
captured={}
def execve(executable,args,environment):
    captured.update(executable=executable,args=args)
    fd=int(environment['AGENTAUS_KEY_FD'])
    try: assert os.read(fd,1000).decode()==key
    finally: os.close(fd)
    assert environment['AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256']==selected['coreInstallation']['locatorSHA256']
    assert 'AGENTAUS_API_KEY' not in environment
    assert 'AWS_SECRET_ACCESS_KEY' not in environment
    assert key not in json.dumps(environment)
    assert key not in json.dumps(args)
    assert args[0]=='/fixture/node' and len(args)==2 and pathlib.Path(args[1]).resolve()==(root/'harness/server.mjs').resolve(),'bootstrap must exec the canonical server path'
    raise ExecCaptured()
with tempfile.TemporaryDirectory(prefix='agentau-bootstrap-review-') as temporary:
    root=pathlib.Path(temporary)
    (root/'harness').mkdir()
    (root/'.local').mkdir()
    (root/'.local/credential-reference.json').write_text(json.dumps({'aws_profile':'fixture-profile','aws_region':'fixture-region','aws_account':'fixture-account','ssm_parameter':'fixture-record'}))
    class Client:
        def __init__(self,name): self.name=name
        def get_caller_identity(self): return {'Account':'different-account' if scenario=='wrong-account' else 'fixture-account'}
        def get_parameter(self,**kwargs):
            assert kwargs=={'Name':'fixture-record','WithDecryption':True}
            return {'Parameter':{'Value':json.dumps({'api_key':key})}}
    class Session:
        def __init__(self,**kwargs): assert kwargs=={'profile_name':'fixture-profile','region_name':'fixture-region'}
        def client(self,name): assert name in ('sts','ssm'); return Client(name)
    fake=types.ModuleType('boto3');fake.Session=Session
    environment={'AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256':selected['coreInstallation']['locatorSHA256'],'AGENTAU_PROFILE':selected['activationFile'],'AGENTAU_EXPECTED_BINDING_SHA256':selected['bindingSHA256'],'HOME':temporary,'PATH':'/fixture/bin:/usr/bin:/bin','AGENTAU_AUTOSTART_VM':'1','AWS_SECRET_ACCESS_KEY':'AUDIT_AWS_FAKE_SECRET'}
    entry=root/'harness/bootstrap.py'
    if scenario=='deployed':
        deployed=root/'.local/share/agentau-workbench';deployed.mkdir(parents=True)
        reference=deployed/'credential-reference.json'
        reference.write_text((root/'.local/credential-reference.json').read_text())
        environment['AGENTAU_SOURCE_ROOT']=str(root/'harness')
        environment['AGENTAU_CREDENTIAL_REFERENCE']=str(reference)
        entry=deployed/'bootstrap.py'
    if scenario in ('ssm','wrong-account'): environment['AGENTAU_CREDENTIAL_REFERENCE']=str(root/'.local/credential-reference.json')
    if scenario not in ('ssm','deployed','wrong-account','no-key','prompt'): environment['AGENTAUS_API_KEY']=key
    (root/'harness/bootstrap.py').write_text(request['source'])
    entry.write_text(request['source'])
    stderr=io.StringIO()
    outcome='unknown'
    def prompt(*args):
        assert scenario=='prompt','Only an interactive key prompt may request input'
        return key
    with patch.dict(os.environ,environment,clear=True),patch.dict(sys.modules,{'boto3':fake}),patch('subprocess.run',side_effect=child),patch('subprocess.check_output',side_effect=contract),patch('shutil.which',return_value='/fixture/node'),patch('os.execve',side_effect=execve),patch('sys.stdin.isatty',return_value=scenario=='prompt'),patch('getpass.getpass',side_effect=prompt),contextlib.redirect_stderr(stderr):
        try:
            exec(compile(request['source'],str(entry),'exec'),{'__file__':str(entry),'__name__':'__main__'})
        except ExecCaptured: outcome='exec'
        except SystemExit as error: outcome='exit:'+str(error.code)
    assert key not in stderr.getvalue()
    assert not any('postiz' in command[1:] for command in calls)
    assert not any('create' in command for command in calls)
    print(json.dumps({'outcome':outcome,'starts':sum(command[1:]==['start','--tty=false',selected['project']['driver']['instance']] for command in calls),'executed':bool(captured),'error':stderr.getvalue().strip(),'capturedArgs':captured.get('args')}))
`;

for (const [scenario, outcome, starts] of [
  ["running", "exec", 0], ["stopped", "exec", 1], ["ssm", "exec", 0], ["deployed", "exec", 0], ["prompt", "exec", 0],
  ["no-key", "exit:1", 0], ["wrong-account", "exit:1", 0],
  ["missing", "exit:1", 0], ["transient", "exit:1", 0], ["failed-start", "exit:1", 1],
]) {
  await test("bootstrap fixture: " + scenario, () => {
    const result = spawnSync("python3", ["-c", driver], {
      input: JSON.stringify({ source, scenario, selected: {project:fixture.project,activationFile:fixture.profileFile,profileSHA256:fixture.project.profileSHA256,bindingSHA256:fixture.project.bindingSHA256,coreInstallation:fixture.coreInstallation} }), encoding: "utf8", timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr);
    const observed = JSON.parse(result.stdout);
    assert.equal(observed.outcome, outcome, JSON.stringify(observed));
    assert.equal(observed.starts, starts);
    assert.equal(observed.executed, outcome === "exec");
  });
}

fixture.close();
