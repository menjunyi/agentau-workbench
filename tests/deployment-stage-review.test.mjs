import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { profileFixture } from "./fixtures/profile-fixture.mjs";
const fixture = await profileFixture();
const stageFile = fileURLToPath(new URL("../scripts/service-stage.py", import.meta.url));
const installFile = fileURLToPath(new URL("../scripts/service-install.py", import.meta.url));
const bootstrap = fs.readFileSync(new URL("../bootstrap.py", import.meta.url), "utf8");
const driver = String.raw`
import contextlib,hashlib,importlib.util,io,json,os,pathlib,plistlib,subprocess,sys,tempfile
from unittest.mock import patch
request=json.load(sys.stdin)
def load(name,filename):
    spec=importlib.util.spec_from_file_location(name,filename);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
stage=load('deployment_stage_fixture',request['stageFile'])
install=load('deployment_install_fixture',request['installFile'])
with tempfile.TemporaryDirectory(prefix='agentau-deployment-review-') as temporary:
    top=pathlib.Path(temporary).resolve();home=top/'home';root=top/'repo/harness'
    root.mkdir(parents=True);home.mkdir()
    (root/'bootstrap.py').write_text(request['bootstrap'])
    (root/'server.mjs').write_text('// fixture server; never execute\n')
    for name in ['public','skills','scripts']:(root/name).mkdir()
    (root/'public/mark.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg"/>')
    reference={'aws_profile':'fixture-profile','aws_region':'fixture-region','aws_account':'fixture-account','ssm_parameter':'fixture-record','api_key':'AUDIT_EXTRA_SECRET_MUST_NOT_DEPLOY','otherPrivate':'AUDIT_OTHER_PRIVATE_FIELD'}
    (root.parent/'.local').mkdir();(root.parent/'.local/credential-reference.json').write_text(json.dumps(reference))
    state=home/'project-state';state.mkdir(mode=0o700);helper=root/'.runtime/AgentAU Computer.app/Contents';(helper/'MacOS').mkdir(parents=True)
    (helper/'MacOS/agentau-computer').write_bytes(b'fixture binary; never execute')
    (helper/'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier':'com.junyi.agentau-computer'}))
    active=home/'.local/share/agentau-workbench/instances/standard-fixture';active.mkdir(parents=True,mode=0o700)
    for name in ['bootstrap.py','credential-reference.json']:(active/name).write_bytes(b'ACTIVE_DEPLOYMENT_MUST_REMAIN_UNCHANGED');(active/name).chmod(0o600)
    for base in [home/'.local/share/mac-mini-services',home/'Documents/GitHub/mac-mini-services']:
        base.mkdir(parents=True)
        (base/'services.json').write_text(json.dumps({'services':[],'ignored_ports':[]}))
        (base/'app.js').write_text('const appLogos={};\n')
    stage.ROOT=root;install.ROOT=root;install.STATE=state;install.STAGE=state/'service-stage'
    code=home/'code';code.mkdir(mode=0o700)
    profile=home/'owner/profile.json';profile.parent.mkdir(mode=0o700)
    raw=request['raw'];raw['paths']={'workspace':str(code),'stateRoot':str(state)};raw['runner']['guestWorkspace']=str(code)
    profile.write_text(json.dumps(raw));profile.chmod(0o600)
    signature={'Identifier':'com.junyi.agentau-computer','CDHash':'a'*40,'Signature':'adhoc','TeamIdentifier':'not set'}
    rows=[]
    def inventory(directory):
        rows.append({'path':'.' if directory==helper.parent else directory.relative_to(helper.parent).as_posix(),'kind':'directory','mode':directory.stat().st_mode&0o777})
        for file in sorted(directory.iterdir()):
            if file.is_dir():inventory(file)
            else:rows.append({'path':file.relative_to(helper.parent).as_posix(),'kind':'file','mode':file.stat().st_mode&0o777,'bytes':file.stat().st_size,'sha256':hashlib.sha256(file.read_bytes()).hexdigest()})
    inventory(helper.parent)
    locator={'version':1,'applicationPath':str(helper.parent),'executableSHA256':hashlib.sha256((helper/'MacOS/agentau-computer').read_bytes()).hexdigest(),'infoPlistSHA256':hashlib.sha256((helper/'Info.plist').read_bytes()).hexdigest(),'bundleInventorySHA256':hashlib.sha256(json.dumps(rows,sort_keys=True).encode()).hexdigest(),'signature':signature}
    (root/'.local').mkdir(mode=0o700);locator_file=root/'.local/core-installation.json';locator_file.write_text(json.dumps(locator));locator_file.chmod(0o600)
    installation={**locator,'locatorPath':str(locator_file),'locatorSHA256':hashlib.sha256(locator_file.read_bytes()).hexdigest(),'verified':True,'signatureVerified':True,'tccAuthorizationChecked':False}
    selected={'coreInstallation':installation,'project':{'profileID':'standard-fixture','controller':{'stateRoot':str(state),'uiPort':15020,'gatewayPort':15021},'native':{'coreApplication':str(helper.parent)},'guidance':{'projectLabel':'Standard fixture'},'driver':{'instance':'standard-fixture-vm'}},'activationFile':str(profile),'bindingSHA256':'b'*64,'profileSHA256':'a'*64}
    def version(args,**options):
        if len(args)>1 and args[1].endswith('/project-contract.mjs'):
            assert args[2]==str(profile) and set(options['env'])=={'HOME','PATH','LANG'}
            return json.dumps(selected)
        return 'v24.0.0\n' if '--version' in args else '3.14.0\n'
    def codesign(args,**options):
        assert args[0]=='/usr/bin/codesign',args
        return subprocess.CompletedProcess(args,0,stdout='',stderr='Identifier=com.junyi.agentau-computer\nCDHash=fixture-signature\nSignature=adhoc\nTeamIdentifier=not set\n')
    with patch('pathlib.Path.home',return_value=home),patch('shutil.which',return_value='/fixture/node'),patch('subprocess.check_output',side_effect=version),patch('subprocess.run',side_effect=codesign),patch.object(sys,'argv',['service-stage.py','--stage','--profile',str(profile)]),contextlib.redirect_stdout(io.StringIO()):stage.main()
    output=state/'service-stage';plan=json.loads((output/'plan.json').read_text());manifest=json.loads((output/'runtime-manifest.json').read_text())
    def read_version(args,**options):return version(args,**options).strip()
    with patch('pathlib.Path.home',return_value=home),patch.object(install,'run',side_effect=read_version),patch('subprocess.check_output',side_effect=version),patch('subprocess.run',side_effect=codesign):
        install.configure_project(str(profile))
        positive,_=install.inspect_stage()
        assert positive['release']==plan['release'],'unchanged stage must be accepted before the negative drift control'
    scenario=request['scenario']
    if scenario=='staging':
        assert set(json.loads((output/'credential-reference.json').read_text()))=={'aws_profile','aws_region','aws_account','ssm_parameter'}
        assert (output/'bootstrap.py').read_bytes()==(root/'bootstrap.py').read_bytes()
        assert output.stat().st_mode&0o777==0o700
        assert all(file.stat().st_mode&0o777==0o600 for file in output.iterdir())
        assert all(file.read_bytes()==b'ACTIVE_DEPLOYMENT_MUST_REMAIN_UNCHANGED' for file in active.iterdir())
        assert all('AUDIT_EXTRA_SECRET_MUST_NOT_DEPLOY' not in file.read_text(errors='replace') and 'AUDIT_OTHER_PRIVATE_FIELD' not in file.read_text(errors='replace') for file in output.iterdir())
        configuration=plistlib.loads((output/(plan['label']+'.plist')).read_bytes())
        assert configuration['ProgramArguments'][1]==str(active/'bootstrap.py')
        assert configuration['WorkingDirectory']==str(active)
        assert configuration['EnvironmentVariables']['AGENTAU_SOURCE_ROOT']==str(root)
        assert configuration['EnvironmentVariables']['AGENTAU_CREDENTIAL_REFERENCE']==str(active/'credential-reference.json')
        assert plan['temporaryProgramArguments'][1]==str(root/'bootstrap.py')
        assert plan['coreInstallationSHA256']==installation['locatorSHA256']
        assert manifest['dependencies']['coreInstallation']==installation
        assert configuration['EnvironmentVariables']['AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256']==installation['locatorSHA256']
        deps=manifest['dependencies']['deployedBootstrap']
        assert deps['canonicalSHA256']==deps['deployedSHA256']==hashlib.sha256((root/'bootstrap.py').read_bytes()).hexdigest()
    else:
        if scenario=='canonical-drift':(root/'bootstrap.py').write_text('# changed canonical source\n')
        elif scenario=='candidate-drift':(output/'bootstrap.py').write_text('# changed staged deployment\n')
        elif scenario=='reference-drift':(output/'credential-reference.json').write_text('{"api_key":"AUDIT_EXTRA_SECRET_MUST_NOT_DEPLOY"}')
        with patch('pathlib.Path.home',return_value=home),patch.object(install,'run',side_effect=read_version),patch('subprocess.check_output',side_effect=version),patch('subprocess.run',side_effect=codesign):
            try:install.inspect_stage()
            except RuntimeError:pass
            else:raise AssertionError('deployment drift must block installation: '+scenario)
    assert hashlib.sha256(locator_file.read_bytes()).hexdigest()==installation['locatorSHA256']
    print(json.dumps({'fixtureOnly':True,'scenario':scenario,'passed':True,'coreLocatorBeforeSHA256':installation['locatorSHA256'],'coreLocatorAfterSHA256':hashlib.sha256(locator_file.read_bytes()).hexdigest()}))
`;

for (const scenario of ["staging", "canonical-drift", "candidate-drift", "reference-drift"]) {
  await test("deployment preparation fixture: " + scenario, () => {
    const result = spawnSync("python3", ["-c", driver], {
      input: JSON.stringify({ stageFile, installFile, bootstrap, scenario, raw:fixture.raw }), encoding: "utf8", timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).passed, true);
  });
}

fixture.close();
