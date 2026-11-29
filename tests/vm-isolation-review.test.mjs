import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

// This suite probes only an explicitly selected, dedicated VM. It never syncs
// application code, starts a product process, or invokes a model completion.
const enabled=process.env.AGENTAU_VM_TEST==='1';
const config=path.join(os.homedir(),'.lima/agentau-only/ssh.config');
const quote=s=>"'"+String(s).replaceAll("'","'\\''")+"'";
function guest(script){return JSON.parse(execFileSync('/usr/bin/ssh',['-F',config,'-o','BatchMode=yes','-o','ConnectTimeout=5','lima-agentau-only','/usr/bin/python3 -c '+quote(script)],{encoding:'utf8',timeout:15000,env:{PATH:'/usr/bin:/bin',HOME:os.homedir()}}).trim());}

test('dedicated VM has no host mounts, host credentials, production tree or sudo', {skip:!enabled},()=>{
 assert.ok(fs.existsSync(config),'dedicated VM must be provisioned first');
 const result=guest(`import os,platform,json,subprocess
mounts=open('/proc/mounts').read()
print(json.dumps({'os':platform.system(),'uid':os.getuid(),'ready':os.path.isfile('/etc/agentau-isolation-ready'),'markerWritable':os.access('/etc/agentau-isolation-ready',os.W_OK),'hostMounts':any(x in mounts for x in (' virtiofs ',' 9p ',' fuse.sshfs ')),'aws':os.path.exists('/Users/junyi/.aws/credentials'),'production':os.path.exists('/Users/junyi/Documents/GitHub/nexora-code'),'passwordFile':os.path.exists('/home/agentau/password'),'sudo':subprocess.run(['sudo','-n','true'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0}))`);
 assert.equal(result.os,'Linux');assert.equal(result.uid,501);assert.equal(result.ready,true);
 for(const key of ['markerWritable','hostMounts','aws','production','passwordFile','sudo'])assert.equal(result[key],false,key);
});

test('guest can reach only the tunneled Agentaus gateway, not host control, production or external HTTPS',{skip:!enabled},()=>{
 const result=guest(`import socket,json,urllib.request
out={}
for name,host,port in [('hostGatewayDirect','192.168.5.2',8821),('hostControl','192.168.5.2',8820),('production','192.168.5.2',4184),('staging','192.168.5.2',4186),('external','1.1.1.1',443)]:
 s=socket.socket();s.settimeout(0.6)
 try:s.connect((host,port));out[name]=True
 except OSError:out[name]=False
 finally:s.close()
try:
 out['gatewayHealth']=json.load(urllib.request.urlopen('http://127.0.0.1:8821/healthz',timeout=3))
except Exception as e:out['gatewayError']=type(e).__name__
print(json.dumps(out))`);
 for(const key of ['hostGatewayDirect','hostControl','production','staging','external'])assert.equal(result[key],false,key);
 assert.equal(result.gatewayHealth?.provider,'Agentaus',JSON.stringify(result));
});
