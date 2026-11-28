import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const fixtureFile = fileURLToPath(new URL('./fixtures/service-profile.py', import.meta.url));
const driver = String.raw`
import copy,hashlib,importlib.util,json,os,pathlib,subprocess,sys,tarfile
from unittest.mock import patch
request=json.load(sys.stdin);scenario=request['scenario']
spec=importlib.util.spec_from_file_location('service_fixture',request['fixtureFile']);fixtures=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixtures)
f=fixtures.ServiceFixture();f.setUp()
try:
    f.select_profile();m=f.m
    if scenario=='registry':
        data={'unrelatedRoot':{'keep':True},'ignored_ports':[5679],'services':[{'id':'other','port':1234,'custom':'keep'},{'id':m.REGISTRY_ID,'name':'old','customSchedule':{'retain':True}}]}
        original=copy.deepcopy(data);entry={'id':m.REGISTRY_ID,'name':'Synthetic service','port':m.UI_PORT}
        result=m.registry_patch(data,entry)
        assert result['services'][0]==original['services'][0]
        assert result['services'][1]=={**original['services'][1],**entry},'existing service extension fields were lost'
        assert result['unrelatedRoot']==original['unrelatedRoot']
        assert result['ignored_ports']==[5679,m.GATEWAY_PORT]
        assert data==original and m.registry_patch(result,entry)==result
    elif scenario=='icons':
        icons={'other':'data:image/svg+xml,old','with-quote':'a"b'}
        source='// fixture prefix\nconst appLogos='+json.dumps(icons)+';\n// fixture suffix\n'
        result=m.icon_patch(source,'data:image/svg+xml,new')
        assert json.loads(result.split('const appLogos=',1)[1].split(';\n',1)[0])=={**icons,m.REGISTRY_ID:'data:image/svg+xml,new'}
        assert result.startswith('// fixture prefix\n') and result.endswith('// fixture suffix\n')
        assert m.icon_patch(result,'data:image/svg+xml,new')==result
        try:m.icon_patch('const appLogos = {};\n','new')
        except RuntimeError:pass
        else:raise AssertionError('changed dashboard shape must fail for review')
    elif scenario in ('identity-cwd','identity-deployed-cwd'):
        def metadata(args,**unused):
            if args[-1]=='uid=':return str(os.getuid())
            if args[-1]=='command=':return '/synthetic/node '+str(m.ROOT/'server.mjs')
            if args[-1]=='lstart=':return 'Synthetic stable start'
            cwd=str(m.SERVICE_ROOT) if scenario=='identity-deployed-cwd' else str(m.ROOT)+'-different-project'
            return 'p4312\nfcwd\nn'+cwd+'\n'
        with patch.object(m,'run',side_effect=metadata),patch.object(m,'identity',side_effect=f.real_identity):
            if scenario=='identity-deployed-cwd':assert m.identity(4312)['cwd']==str(m.SERVICE_ROOT)
            else:
                try:m.identity(4312)
                except RuntimeError:pass
                else:raise AssertionError('a matching prefix is not the exact cwd')
    elif scenario=='snapshot':
        for name in ['plan.json','runtime-manifest.json',m.LABEL+'.plist']:(m.STAGE/name).write_text('fixture only')
        outside=f.home/'outside.txt';outside.write_text('AUDIT_OUTSIDE_SENTINEL')
        (m.STATE/'outside-link').symlink_to(outside);(m.STATE/'session.json').write_text('AUDIT_PRIVATE_FIXTURE')
        target=m.STATE/'service-backups/snapshot-check'
        m.snapshot(target,{'sessions':[{'id':'fixture','status':'idle','events':[]}]},{'pid':4312},{f.registry:b'{}'})
        assert target.stat().st_mode&0o777==0o700
        assert all(file.stat().st_mode&0o777==0o600 for file in target.iterdir())
        with tarfile.open(target/'private-runtime.tar.gz') as archive:
            assert archive.getmember('outside-link').issym()
            assert archive.extractfile('session.json').read()==b'AUDIT_PRIVATE_FIXTURE'
            assert all(not x.name.startswith(('service-stage/','service-backups/')) for x in archive.getmembers())
        assert outside.read_text()=='AUDIT_OUTSIDE_SENTINEL'
    elif scenario=='atomic':
        target=f.home/'candidate.plist';m.atomic(target,b'fixture',0o600)
        assert target.read_bytes()==b'fixture' and target.stat().st_mode&0o777==0o600
        assert not list(target.parent.glob('candidate.plist.agentau-*'))
    elif scenario.startswith('recover-'):
        if scenario in ('recover-deploy-removed','recover-deploy-restored'):
            f.journal['deployedFiles']={};f.plan['deployFiles']=[]
            for name in ('bootstrap.py','credential-reference.json'):
                file=m.SERVICE_ROOT/name;file.write_bytes(b'replacement deployment');file.chmod(0o600)
                info={'afterSHA256':fixtures.digest(file)}
                if scenario=='recover-deploy-restored':
                    original=f.backup/('launcher-'+name);original.write_bytes(b'original deployment')
                    info.update(beforeSHA256=fixtures.digest(original),beforeMode=0o600,backup=original.name)
                f.journal['deployedFiles'][str(file)]=info;f.plan['deployFiles'].append({'target':str(file)})
        (f.backup/'plan.json').write_text(json.dumps(f.plan));f.save_journal()
        if scenario=='recover-corrupt-backup':(f.backup/'registry.before').write_bytes(b'corrupted backup')
        bootout_attempts=[]
        def process(args,**options):
            if args[1]=='bootout':bootout_attempts.append(args)
            if args[1]=='bootout' and scenario=='recover-health-unknown':raise AssertionError('Unknown idle state must never stop a listener')
            if args[1]=='bootout' and scenario=='recover-bootout-failure':raise subprocess.CalledProcessError(1,args,stderr='Synthetic bootout failure')
            return f.process(args,**options)
        def start(args,**options):
            assert args==f.plan['temporaryProgramArguments'] and args[1]==str(m.ROOT/'bootstrap.py')
            assert 'AGENTAU_AUTOSTART_VM' not in options['env']
            if scenario in ('recover-deploy-removed','recover-deploy-restored'):
                assert 'AGENTAU_SOURCE_ROOT' not in options['env'] and 'AGENTAU_CREDENTIAL_REFERENCE' not in options['env']
                for name in ('bootstrap.py','credential-reference.json'):
                    file=m.SERVICE_ROOT/name
                    if scenario=='recover-deploy-removed':assert not file.exists()
                    else:assert file.read_bytes()==b'original deployment'
            return f.start(args,**options)
        if scenario=='recover-health-unknown':f.healthy=False
        with patch.object(m.subprocess,'run',side_effect=process),patch.object(m.subprocess,'Popen',side_effect=start),patch.object(m,'listener',side_effect=(lambda port:f.current) if scenario=='recover-health-unknown' else f.listener):
            if scenario in ('recover-repeat','recover-deploy-removed','recover-deploy-restored'):
                expected=json.loads((f.backup/'before.json').read_text())['sessions']
                assert len(expected)==1 and expected[0]['id']=='fixture-session' and expected[0]['events']==0
                assert expected[0]['eventSHA256']==hashlib.sha256(b'[]').hexdigest()
                real_verify=m.verify_sessions;readbacks=[]
                def verify_nonempty(wanted,state):
                    actual=m.session_record(state);readbacks.append((copy.deepcopy(wanted),actual))
                    assert len(wanted)==1 and len(actual)==1 and wanted[0]['id']==actual[0]['id']=='fixture-session'
                    return real_verify(wanted,state)
                with patch.object(m,'verify_sessions',side_effect=verify_nonempty):
                    m.recover(f.backup);m.recover(f.backup)
                assert f.starts==1,'repeated recovery launched duplicate bootstraps'
                assert readbacks,'nonempty session identity/hash readback was not exercised'
                for change in ['identity','empty-event-prefix-hash']:
                    bad=copy.deepcopy(expected)
                    if change=='identity':bad[0]['id']='missing-fixture-session'
                    else:bad[0]['eventSHA256']='0'*64
                    try:real_verify(bad,{'sessions':copy.deepcopy(f.sessions)})
                    except RuntimeError:pass
                    else:raise AssertionError('session readback accepted changed '+change)
            else:
                try:m.recover(f.backup)
                except (RuntimeError,subprocess.CalledProcessError):pass
                else:raise AssertionError('unsafe recovery must stop for review')
                if scenario in ('recover-bootout-failure','recover-health-unknown'):assert f.installed.exists() and f.starts==0
                else:assert f.registry.read_bytes()==b'{"state":"after"}\n'
                if scenario=='recover-bootout-failure':assert len(bootout_attempts)==1,'the owned bootout failure must actually be exercised'
                if scenario in ('recover-health-unknown','recover-corrupt-backup'):assert not bootout_attempts and f.effects==[] and f.gates==[]
        assert f.raw.read_bytes()==f.raw_before,'recovery changed saved raw history'
    else:raise AssertionError('Unknown fixture scenario')
finally:f.doCleanups()
print(json.dumps({'fixtureOnly':True,'scenario':scenario,'passed':True}))
`;

for (const scenario of ['registry','icons','identity-cwd','identity-deployed-cwd','snapshot','atomic','recover-repeat','recover-bootout-failure','recover-corrupt-backup','recover-health-unknown','recover-deploy-removed','recover-deploy-restored']) {
  await test('service cutover fixture: '+scenario, () => {
    const result = spawnSync('python3', ['-I','-S','-c',driver], { input:JSON.stringify({fixtureFile,scenario}),encoding:'utf8',timeout:10000 });
    assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).passed,true);
  });
}
