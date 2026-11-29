import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const updater = fileURLToPath(new URL('../scripts/service-update.py', import.meta.url));
const runner = fileURLToPath(new URL('../scripts/test.mjs', import.meta.url));
const driver = String.raw`
import copy,hashlib,importlib.util,json,os,pathlib,stat,subprocess,sys,tempfile
from unittest.mock import patch
sys.dont_write_bytecode=True
request=json.load(sys.stdin);scenario=request['scenario']
def forbidden(*args,**kwargs):raise AssertionError('No service, subprocess, signal or network operation is permitted')
for name in ('run','Popen','check_call','check_output','call'):setattr(subprocess,name,forbidden)
os.kill=forbidden
spec=importlib.util.spec_from_file_location('actual_test_packaging_guard',request['updater'])
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
digest=lambda body:hashlib.sha256(body).hexdigest()
encode=lambda value:(json.dumps(value,sort_keys=True)+'\n').encode()
runner_body=pathlib.Path(request['runner']).read_bytes()
package={'name':'synthetic-workbench','version':'0.1.0','private':True,'type':'module','scripts':{'start':'node server.mjs','test':'node --test tests/*review.test.mjs','build:computer':'node scripts/build-computer.mjs'},'engines':{'node':'>=22'}}
dependencies={'node':{'executable':'/synthetic/node','sha256':'a'*64},'python':{'executable':'/synthetic/python','sha256':'b'*64},'coreInstallation':{'locatorSHA256':'c'*64},'deployedBootstrap':{'deployedSHA256':'d'*64,'credentialReferenceSHA256':'e'*64}}
counter=0;checks=0
with tempfile.TemporaryDirectory(prefix='test-packaging-') as temporary:
 root=pathlib.Path(temporary).resolve();root.chmod(0o700)
 def write(path,body):
  path.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
  if path.exists():
   prior=path.lstat();assert stat.S_ISREG(prior.st_mode) and prior.st_uid==os.getuid() and prior.st_nlink==1
   path.chmod(0o600)
  path.write_bytes(body);path.chmod(0o400)
 def pair():
  global counter
  counter+=1;old=root/('old'+str(counter));new=root/('new'+str(counter));old.mkdir(mode=0o700);new.mkdir(mode=0o700)
  before=copy.deepcopy(package);after=copy.deepcopy(package);after['scripts']['test']='node scripts/test.mjs'
  for directory,value in ((old,before),(new,after)):
   write(directory/'package.json',encode(value));write(directory/'server.mjs',b'// Synthetic unchanged module.\n')
   for name in ('bootstrap.py','lima-runner.mjs','NativeInputSupport.swift','project-profile.mjs'):write(directory/name,b'// Synthetic protected source.\n')
  write(new/'scripts/test.mjs',runner_body)
  def manifest(directory):return {'files':{str(p.relative_to(directory)):digest(p.read_bytes()) for p in directory.rglob('*') if p.is_file()},'dependencies':copy.deepcopy(dependencies)}
  return old,new,manifest(old),manifest(new),before,after
 def repin(manifest,directory,name):manifest['files'][name]=digest((directory/name).read_bytes())
 def replace_package(directory,manifest,value):
  write(directory/'package.json',encode(value));repin(manifest,directory,'package.json')
 def snapshot(directory):
  result={}
  for p in directory.rglob('*'):
   info=p.lstat();kind=stat.S_IFMT(info.st_mode)
   body=digest(p.read_bytes()) if stat.S_ISREG(info.st_mode) else os.readlink(p) if stat.S_ISLNK(info.st_mode) else None
   result[str(p.relative_to(directory))]=(kind,info.st_dev,info.st_ino,info.st_uid,info.st_gid,info.st_mode,info.st_nlink,info.st_size,info.st_mtime_ns,info.st_ctime_ns,body)
  return result
 def check(data,allowed=False,roots=None):
  global checks
  old,new,a,b,_,_=data;before=(snapshot(old),snapshot(new));roots=(old,new) if roots is None else roots
  if allowed:m.verify_source_only(a,b,*roots)
  else:
   try:m.verify_source_only(a,b,*roots)
   except (RuntimeError,TypeError):pass
   else:raise AssertionError('Unsafe packaging change was accepted')
  assert (snapshot(old),snapshot(new))==before,'The policy check must not mutate any source'
  checks+=1
 if scenario=='intended-pair':
  check(pair(),True)
 elif scenario=='runner-only':
  data=pair();old,new,a,b,before,after=data;replace_package(old,a,after);write(old/'scripts/test.mjs',b'// Prior approved runner.\n');repin(a,old,'scripts/test.mjs');check(data,True)
 elif scenario=='unchanged-packaging':
  data=pair();old,new,a,b,before,after=data;replace_package(new,b,before);(new/'scripts/test.mjs').unlink();b['files'].pop('scripts/test.mjs');write(new/'server.mjs',b'// Permitted new module.\n');repin(b,new,'server.mjs');check(data,True)
 elif scenario=='package-dependencies':
  for key in ('dependencies','devDependencies','optionalDependencies','overrides'):
   data=pair();old,new,a,b,before,after=data;after[key]={'unapproved':'1.0.0'};replace_package(new,b,after);check(data)
 elif scenario=='engines-type':
  for key,value in (('engines',{'node':'>=24'}),('type','commonjs')):
   data=pair();old,new,a,b,before,after=data;after[key]=value;replace_package(new,b,after);check(data)
 elif scenario=='other-package-identity':
  for key,value in (('name','different'),('version','9.9.9'),('private',False)):
   data=pair();old,new,a,b,before,after=data;after[key]=value;replace_package(new,b,after);check(data)
 elif scenario=='start-build-scripts':
  for key,value in (('start','node replacement.mjs'),('build:computer','node unapproved.mjs')):
   data=pair();old,new,a,b,before,after=data;after['scripts'][key]=value;replace_package(new,b,after);check(data)
 elif scenario=='lifecycle-hooks':
  for key in ('pretest','posttest','prepare','postinstall'):
   data=pair();old,new,a,b,before,after=data;after['scripts'][key]='node unapproved-hook.mjs';replace_package(new,b,after);check(data)
 elif scenario=='other-fields-types':
  for left,right in (({'keep':[1,'same']},{'keep':[1,'changed']}),({'value':True},{'value':1}),({'value':1},{'value':1.0})):
   data=pair();old,new,a,b,before,after=data;before['extension']=left;after['extension']=right;replace_package(old,a,before);replace_package(new,b,after);check(data)
 elif scenario=='wrong-test-command':
  for command in ('node ./scripts/test.mjs','node --test tests/*review.test.mjs','npm test','node scripts/test.mjs && echo done'):
   data=pair();old,new,a,b,before,after=data;after['scripts']['test']=command;replace_package(new,b,after);check(data)
 elif scenario=='missing-runner':
  for mode in ('manifest','file'):
   data=pair();old,new,a,b,_,_=data
   if mode=='manifest':b['files'].pop('scripts/test.mjs')
   else:(new/'scripts/test.mjs').unlink()
   check(data)
 elif scenario=='runner-deletion':
  data=pair();old,new,a,b,before,after=data;replace_package(old,a,after);write(old/'scripts/test.mjs',runner_body);repin(a,old,'scripts/test.mjs');(new/'scripts/test.mjs').unlink();b['files'].pop('scripts/test.mjs');check(data)
 elif scenario=='nonliteral-script':
  data=pair();old,new,a,b,before,after=data;replace_package(new,b,before);(new/'scripts/test.mjs').unlink();b['files'].pop('scripts/test.mjs');write(new/'scripts/another-test.mjs',runner_body);repin(b,new,'scripts/another-test.mjs');check(data)
 elif scenario=='malformed-and-nonobject':
  for raw in (b'{',b'[]',b'null',b'{"scripts":[]}',b'{"scripts":{"test":null}}',b'{"scripts":{"test":"node scripts/test.mjs"},"x":NaN}',b'{"scripts":{"test":"node scripts/test.mjs"},"deep":[Infinity]}',b'{"scripts":{"test":"node scripts/test.mjs"},"x":1e9999}',b'{"scripts":{"test":"node scripts/test.mjs"},"x":'+b'9'*400+b'}',b'\xff'):
   data=pair();old,new,a,b,_,_=data;write(new/'package.json',raw);repin(b,new,'package.json');check(data)
 elif scenario=='duplicate-keys':
  for raw in (b'{"scripts":{"test":"node scripts/test.mjs"},"scripts":{"test":"node scripts/test.mjs"}}',b'{"scripts":{"test":"wrong","test":"node scripts/test.mjs"}}',b'{"scripts":{"test":"node scripts/test.mjs"},"extension":{"x":1,"x":2}}'):
   data=pair();old,new,a,b,_,_=data;write(new/'package.json',raw);repin(b,new,'package.json');check(data)
 elif scenario=='oversize-package':
  data=pair();old,new,a,b,before,after=data;after['padding']='a'*65536;replace_package(new,b,after);check(data)
 elif scenario=='package-hash-drift':
  for side in ('old','new'):
   data=pair();old,new,a,b,_,_=data;m.verify_sources(old,a);m.verify_sources(new,b)
   write((old if side=='old' else new)/'package.json',b'{"scripts":{"test":"node scripts/test.mjs"}}\n');check(data)
 elif scenario=='runner-hash-drift':
  for side in ('old','new'):
   data=pair();old,new,a,b,_,_=data
   if side=='old':write(old/'scripts/test.mjs',runner_body);repin(a,old,'scripts/test.mjs')
   m.verify_sources(old,a);m.verify_sources(new,b);write((old if side=='old' else new)/'scripts/test.mjs',b'// Unpinned changed runner.\n');check(data)
 elif scenario=='unsafe-package':
  for kind in ('symlink','fifo'):
   data=pair();old,new,a,b,_,_=data;target=new/'package.json';target.unlink();foreign=root/('foreign-'+str(counter));foreign.write_bytes(b'Unrelated synthetic file')
   if kind=='symlink':target.symlink_to(foreign)
   else:os.mkfifo(target,0o600)
   foreign_identity=(foreign.stat().st_dev,foreign.stat().st_ino);original_read=os.read
   def observed(fd,count):
    st=os.fstat(fd);assert (st.st_dev,st.st_ino)!=foreign_identity and not stat.S_ISFIFO(st.st_mode),'No foreign or FIFO body may be read'
    return original_read(fd,count)
   with patch.object(os,'read',side_effect=observed):check(data)
 elif scenario=='explicit-roots':
  data=pair();old,new,a,b,_,_=data;m.ROOT=new
  for roots in ((),(None,new),(old,None),(pathlib.Path('relative'),new),(root/'missing',new)):
   check(data,roots=roots)
  alias=root/'old-alias';alias.symlink_to(old,target_is_directory=True);check(data,roots=(alias,new))
 elif scenario=='protected-files':
  for name in ('NativeInputSupport.swift','lima-runner.mjs','bootstrap.py','project-profile.mjs'):
   data=pair();old,new,a,b,before,after=data;replace_package(new,b,before);(new/'scripts/test.mjs').unlink();b['files'].pop('scripts/test.mjs');write(new/name,b'// Unapproved protected bytes.\n');repin(b,new,name);check(data)
 elif scenario=='manifest-dependencies':
  for key in ('node','python','coreInstallation','deployedBootstrap'):
   data=pair();old,new,a,b,_,_=data;b['dependencies'][key]['unapproved']='change';check(data)
 elif scenario=='unchanged-script-authority':
  assert 'package.json' in m.PROTECTED
  assert m.UPDATE_SCRIPTS=={'scripts/service-stage.py','scripts/service-install.py','scripts/service-update.py'}
  for name in sorted(m.UPDATE_SCRIPTS):
   data=pair();old,new,a,b,before,after=data;replace_package(new,b,before);(new/'scripts/test.mjs').unlink();b['files'].pop('scripts/test.mjs');write(new/name,b'# Approved source-only installer update.\n');repin(b,new,name);check(data,True)
 else:raise AssertionError('Unknown fixture scenario')
print(json.dumps({'scenario':scenario,'actualGuardCalls':checks,'readOnly':True,'passed':True}))
`;

const scenarios = [
  'intended-pair', 'runner-only', 'unchanged-packaging', 'package-dependencies',
  'engines-type', 'other-package-identity', 'start-build-scripts', 'lifecycle-hooks',
  'other-fields-types', 'wrong-test-command', 'missing-runner', 'nonliteral-script',
  'malformed-and-nonobject', 'duplicate-keys', 'oversize-package', 'package-hash-drift',
  'runner-hash-drift', 'runner-deletion', 'unsafe-package', 'explicit-roots', 'protected-files',
  'manifest-dependencies', 'unchanged-script-authority',
];
for (const scenario of scenarios) {
  await test('actual source-only test-packaging guard: ' + scenario, () => {
    const result = spawnSync('/usr/bin/python3', ['-I', '-S', '-c', driver], {
      input: JSON.stringify({ scenario, updater, runner }), encoding: 'utf8', timeout: 10000,
      env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', PYTHONDONTWRITEBYTECODE: '1' },
      maxBuffer: 65536,
    });
    assert.equal(result.status, 0, result.stderr);
    const receipt = JSON.parse(result.stdout);
    assert.equal(receipt.scenario, scenario); assert.equal(receipt.passed, true);
    assert.ok(receipt.actualGuardCalls > 0); assert.equal(receipt.readOnly, true);
  });
}
