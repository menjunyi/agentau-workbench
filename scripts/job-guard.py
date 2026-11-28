"""Trusted inline Linux child launcher. Invoke with absolute python3 -I -S.

The host supplies policy; the model supplies only the shell-command string.
This file is candidate code and is not installed in the active runner.
"""
import ctypes,errno,hashlib,json,os,pathlib,platform,re,stat,sys
PR_SET_NO_NEW_PRIVS=38
SIGNAL_SCOPE=1<<1
ABSTRACT_UNIX_SCOPE=1<<0
BIND_TCP=1<<0
CONNECT_TCP=1<<1
SYS_CREATE=444
SYS_ADD=445
SYS_RESTRICT=446
# ABI >= 6: handle filesystem content mutation and TCP bind/connect. Reads/execute remain unhandled; pathname Unix IPC and filesystem metadata changes have separate limitations.
WRITE_FILE=1<<1
REMOVE_DIR=1<<4
REMOVE_FILE=1<<5
MAKE_CHAR=1<<6
MAKE_DIR=1<<7
MAKE_REG=1<<8
MAKE_SOCK=1<<9
MAKE_FIFO=1<<10
MAKE_BLOCK=1<<11
MAKE_SYM=1<<12
REFER=1<<13
TRUNCATE=1<<14
WRITES=WRITE_FILE|REMOVE_DIR|REMOVE_FILE|MAKE_CHAR|MAKE_DIR|MAKE_REG|MAKE_SOCK|MAKE_FIFO|MAKE_BLOCK|MAKE_SYM|REFER|TRUNCATE
DIRECTORY_WRITES=WRITES&~(MAKE_CHAR|MAKE_BLOCK)
class Ruleset(ctypes.Structure):_fields_=[('fs',ctypes.c_uint64),('net',ctypes.c_uint64),('scoped',ctypes.c_uint64)]
class NetPort(ctypes.Structure):_fields_=[('access',ctypes.c_uint64),('port',ctypes.c_uint64)]
class Beneath(ctypes.Structure):
 _layout_='ms'
 _pack_=1
 _fields_=[('access',ctypes.c_uint64),('parent',ctypes.c_int32)]
def fail(message):raise RuntimeError(message)
def safe_absolute(value):
 if not isinstance(value,str) or not value.startswith('/') or os.path.normpath(value)!=value or '\0' in value:fail('Noncanonical configured path')
 return value
def single_regular(path,limit=262144):
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
 try:
  a=os.fstat(fd)
  if not stat.S_ISREG(a.st_mode) or a.st_nlink!=1 or a.st_size>limit:fail('Unsafe baseline file')
  data=b''
  while len(data)<a.st_size:
   chunk=os.read(fd,min(65536,a.st_size-len(data)))
   if not chunk:fail('Baseline changed while reading')
   data+=chunk
  b=os.fstat(fd)
  if (a.st_dev,a.st_ino,a.st_size,a.st_mtime_ns,a.st_ctime_ns)!=(b.st_dev,b.st_ino,b.st_size,b.st_mtime_ns,b.st_ctime_ns):fail('Baseline changed while reading')
  return data,a
 finally:os.close(fd)
def verify_baseline(entries):
 for entry in entries:
  path=safe_absolute(entry['path'])
  if entry.get('exists') is False:
   if os.path.lexists(path):fail('Unexpected startup hook exists')
  else:
   data,st=single_regular(path)
   if hashlib.sha256(data).hexdigest()!=entry.get('sha256') or st.st_uid!=entry.get('uid',501) or (st.st_mode&0o022):fail('Startup baseline changed')
def validate_policy(policy):
 if not isinstance(policy,dict) or policy.get('mode') not in ('foreground','background'):fail('Explicit trusted job mode is required')
 for key in ('bindingSHA256','driverContractSHA256'):
  if not isinstance(policy.get(key),str) or not re.fullmatch(r'[a-f0-9]{64}',policy[key]):fail('Missing project binding')
 e=policy.get('driverContract')
 if not isinstance(e,dict) or hashlib.sha256(json.dumps(e,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()!=policy['driverContractSHA256']:fail('Driver contract fingerprint mismatch')
 gateway=policy.get('gatewayGuestPort');preview=policy.get('previewGuestPort')
 if any(type(p) is not int or not 1024<=p<=65535 for p in (gateway,preview)) or gateway==preview:fail('Invalid trusted network ports')
 if e.get('driver')!='lima-landlock-single-project-v1' or e.get('guestUID')!=501 or e.get('guestHome')!='/home/agentau':fail('Unsupported trusted driver identity')
 for key in ('workspace','runtimeData'):
  if e.get(key)!=safe_absolute(policy[key]):fail('Driver roots do not match the project')
 if e.get('controlRoot')!=safe_absolute(policy['control']) or policy.get('temporary')!='/tmp':fail('Driver control roots do not match the project')
 if e.get('foreground')!={'tcpConnectPorts':[gateway],'tcpBindPorts':[],'runtimeDataWrite':False} or e.get('background')!={'tcpConnectPorts':[gateway],'tcpBindPorts':[preview],'runtimeDataWrite':True}:fail('Driver network rights do not match the project')
 if any(e.get(k) is not True for k in ('signalScope','abstractUnixScope')) or any(e.get(k) is not False for k in ('hostMounts','sudo','hostFallback')):fail('Unsupported driver rights')
 return e[policy['mode']]
def verify_project_marker(expected):
 marker='/etc/agentau-project-binding.json'
 data,st=single_regular(marker,16384)
 if st.st_uid!=0 or st.st_mode&0o022:fail('Unsafe project binding marker')
 leaf=os.lstat(marker)
 if stat.S_ISLNK(leaf.st_mode) or (leaf.st_dev,leaf.st_ino,leaf.st_size,leaf.st_mtime_ns,leaf.st_ctime_ns)!=(st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,st.st_ctime_ns):fail('Project marker changed')
 record=json.loads(data)
 keys={'version','driverVersion','bindingSHA256','driverContractSHA256','instance','workspace','guestUID','guestHome','origin'}
 if set(record)!=keys or record.get('version')!=1 or record.get('driverVersion')!='lima-landlock-single-project-v1' or record.get('origin') not in ('new_profile','legacy_adoption'):fail('Invalid project binding marker')
 wanted={'bindingSHA256':expected['bindingSHA256'],'driverContractSHA256':expected['driverContractSHA256'],'instance':expected['instance'],'workspace':expected['workspace'],'guestUID':501,'guestHome':'/home/agentau'}
 if any(record.get(k)!=v for k,v in wanted.items()):fail('VM is bound to another project contract')
 return record
def enforce(policy):
 capabilities=validate_policy(policy)
 verify_project_marker(policy)
 if platform.system()!='Linux' or platform.machine() not in ('aarch64','x86_64') or os.getuid()!=501:fail('Unsupported execution platform')
 if not sys.flags.isolated or not sys.flags.no_site:fail('Isolated Python startup is required')
 if any(key in os.environ for key in ['LD_PRELOAD','LD_LIBRARY_PATH','BASH_ENV','ENV','PYTHONPATH','PYTHONHOME','PYTHONUSERBASE']):fail('Unsafe launcher environment')
 if policy.get('mode') not in ('foreground','background'):fail('Explicit job mode is required')
 verify_baseline(policy.get('startupBaseline',[]))
 workspace=safe_absolute(policy['workspace']);temporary=safe_absolute(policy['temporary']);runtime=safe_absolute(policy['runtimeData'])
 paths=[workspace,temporary]+([runtime] if policy['mode']=='background' else [])
 if any(os.path.realpath(p)!=p or not os.path.isdir(p) for p in paths):fail('Write roots must be existing canonical directories')
 c=ctypes.CDLL(None,use_errno=True);c.syscall.restype=ctypes.c_long
 abi=c.syscall(ctypes.c_long(SYS_CREATE),ctypes.c_void_p(0),ctypes.c_size_t(0),ctypes.c_uint(1))
 if abi<6:fail('Landlock signal protection is unavailable; payload was not executed')
 attr=Ruleset(WRITES,BIND_TCP|CONNECT_TCP,SIGNAL_SCOPE|ABSTRACT_UNIX_SCOPE)
 fd=c.syscall(ctypes.c_long(SYS_CREATE),ctypes.byref(attr),ctypes.c_size_t(ctypes.sizeof(attr)),ctypes.c_uint(0))
 if fd<0:fail('Signal/write ruleset creation failed; payload was not executed')
 try:
  for target,rights in [(p,DIRECTORY_WRITES) for p in paths]+[('/dev/null',WRITE_FILE)]:
   parent=os.open(target,os.O_PATH|os.O_NOFOLLOW|os.O_CLOEXEC)
   try:
    rule=Beneath(rights,parent)
    if c.syscall(ctypes.c_long(SYS_ADD),ctypes.c_int(fd),ctypes.c_int(1),ctypes.byref(rule),ctypes.c_uint(0))!=0:fail('Write rule creation failed; payload was not executed')
   finally:os.close(parent)
  ports=[(p,CONNECT_TCP) for p in capabilities['tcpConnectPorts']]+[(p,BIND_TCP) for p in capabilities['tcpBindPorts']]
  for port,rights in ports:
   rule=NetPort(rights,port)
   if c.syscall(ctypes.c_long(SYS_ADD),ctypes.c_int(fd),ctypes.c_int(2),ctypes.byref(rule),ctypes.c_uint(0))!=0:fail('TCP rule creation failed; payload was not executed')
  if c.prctl(ctypes.c_int(PR_SET_NO_NEW_PRIVS),ctypes.c_ulong(1),ctypes.c_ulong(0),ctypes.c_ulong(0),ctypes.c_ulong(0))!=0:fail('No-new-privileges setup failed; payload was not executed')
  if c.syscall(ctypes.c_long(SYS_RESTRICT),ctypes.c_int(fd),ctypes.c_uint(0))!=0:fail('Scope enforcement failed; payload was not executed')
 finally:os.close(fd)
 return {'abi':abi,'signalScope':True,'writePolicy':policy['mode'],'writeRoots':paths,'noNewPrivs':True,'abstractUnixScope':True,'tcpConnectPorts':capabilities['tcpConnectPorts'],'tcpBindPorts':capabilities['tcpBindPorts'],'bindingSHA256':policy['bindingSHA256'],'driverContractSHA256':policy['driverContractSHA256']}
def main():
 try:
  if len(sys.argv)!=3:fail('Trusted policy and one payload string are required')
  policy=json.loads(sys.argv[1]);command=sys.argv[2]
  enforce(policy)
  # No authority-bearing descriptor may reach the model-controlled payload.
  for name in os.listdir('/proc/self/fd'):
   fd=int(name)
   if fd>2:
    try:os.close(fd)
    except OSError:pass
  os.execv('/bin/bash',['/bin/bash','--noprofile','--norc','-c',command])
 except BaseException:
  print('AgentAU signal/write protection unavailable or invalid; payload was not executed.',file=sys.stderr)
  return 78
if __name__=='__main__':sys.exit(main())
