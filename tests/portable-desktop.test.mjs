import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { portableDesktopPlatform, portableRequestJSON, inspectPortableDesktopCapability, createPortablePermitBridge, runPortableDesktop } from '../portable-desktop.mjs';
import { createActionAuthorizer } from '../action-authorization.mjs';

test('portable platform selection distinguishes native Linux and WSL Windows without input', () => {
  assert.equal(portableDesktopPlatform({platform:'linux',environment:{},read:()=> '6.15.0-generic'}),'linux-x11');
  assert.equal(portableDesktopPlatform({platform:'linux',environment:{},read:()=> '6.6.87-microsoft-standard-WSL2'}),'windows');
  assert.equal(portableDesktopPlatform({platform:'win32',environment:{}}),'windows');
  assert.equal(portableDesktopPlatform({platform:'darwin',environment:{}}),null);
});

test('unsupported mac portable mode is unavailable instead of bypassing the signed helper', () => {
  const result=inspectPortableDesktopCapability({platform:'darwin',environment:{}});
  assert.equal(result.available,false);
  assert.equal(result.checksOnly,true);
  assert.match(result.reason,/signed native helper/);
});

test('portable transport preserves exact Unicode action bodies through Windows console encodings', () => {
  const request = { command: 'action', bodyJSON: JSON.stringify({ text: '中文输入 🐱 café' }) };
  const transport = portableRequestJSON(request);
  assert.doesNotMatch(transport, /[^\x00-\x7f]/);
  assert.deepEqual(JSON.parse(transport), request);
});

test('native contract selftest rejects duplicate JSON, raw coordinates and arbitrary actions', () => {
  const python=process.platform==='win32'?'python':'/usr/bin/python3';
  const result=JSON.parse(execFileSync(python,[path.resolve('desktop/portable_desktop.py'),'selftest'],{encoding:'utf8'}));
  assert.equal(result.ok,true);
  assert.equal(result.desktopInputSubmitted,false);
  assert.ok(result.checks.includes('raw-coordinate-action-rejected'));
  assert.ok(result.checks.includes('target-focus-change-rejected'));
  assert.ok(result.checks.includes('process-restart-rejected'));
  assert.ok(result.checks.includes('expired-observation-rejected'));
});

const unix = process.platform !== 'win32';
function plan() {
  const target={id:'ax-fixture',role:'AXButton',subrole:null,label:'Fixture',frame:{x:10,y:10,width:20,height:20},path:{kind:'window_children',indices:[0]},enabled:true,protected:false,focused:false};
  const proof={version:1,observationID:'86da272d-7e2b-42b2-85fb-e9c0b4b7a5e5',capturedAtUptimeMs:1,display:{id:'fixture',primary:true,bounds:{x:0,y:0,width:100,height:100}},frontmost:{pid:42,startedAtMs:100,bundleID:null,window:{index:0,role:'AXWindow',label:'Fixture',frame:{x:0,y:0,width:100,height:100}}},targets:[target],focusedTargetID:null};
  return {action:'click',observationID:proof.observationID,targetID:target.id,x:20,y:20,nativeRevalidationRequired:true,requiredCurrentMetadata:proof};
}

test('portable action transport refuses a model-style raw-coordinate request before helper launch',{skip:!unix},async()=>{
  await assert.rejects(runPortableDesktop('action',{action:'click',x:1,y:1},{state:'/tmp',platform:'linux',environment:{}}),/controller-issued/);
});

test('portable loopback bridge requires the live one-shot controller permit and propagates revocation',{skip:!unix},async()=>{
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync('/tmp'),'pdesk-')));fs.chmodSync(directory,0o700);
  const authorizer=createActionAuthorizer(directory);
  let bridge,client;
  try {
    const permit=await authorizer.authorize({sessionID:'desktop-test',plan:plan()});
    bridge=await createPortablePermitBridge(permit.request,directory);
    const responses=[];
    client=net.createConnection({host:bridge.bridge.host,port:bridge.bridge.port});
    client.setEncoding('utf8');
    let pending='';
    client.on('data',text=>{pending+=text;while(pending.includes('\n')){const end=pending.indexOf('\n');responses.push(JSON.parse(pending.slice(0,end)));pending=pending.slice(end+1);}});
    await new Promise((resolve,reject)=>{client.once('connect',resolve);client.once('error',reject);});
    client.write(JSON.stringify({token:bridge.bridge.token,bodySHA256:bridge.bridge.bodySHA256})+'\n');
    await new Promise((resolve,reject)=>{const started=Date.now();const check=()=>responses.length?resolve():Date.now()-started>1500?reject(Error('No permit response')):setTimeout(check,5);check();});
    assert.equal(responses[0].granted,true);
    const closed=new Promise(resolve=>client.once('close',resolve));
    permit.revoke();
    await closed;
    assert.equal(client.destroyed,true);
    await assert.rejects(createPortablePermitBridge(permit.request,directory),/ENOENT|permit/);
  } finally {
    client?.destroy();await bridge?.close();await authorizer.close();fs.rmSync(directory,{recursive:true,force:true});
  }
});

test('portable bridge refuses mutated action text even when permit identifiers are copied',{skip:!unix},async()=>{
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync('/tmp'),'pdesk-')));fs.chmodSync(directory,0o700);
  const authorizer=createActionAuthorizer(directory);
  try {
    const permit=await authorizer.authorize({sessionID:'desktop-test',plan:plan()});
    await assert.rejects(createPortablePermitBridge({...permit.request,bodyJSON:permit.request.bodyJSON+' '},directory),/identity changed/);
    permit.revoke();
  } finally {await authorizer.close();fs.rmSync(directory,{recursive:true,force:true});}
});
