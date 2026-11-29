import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import http from 'node:http';
import { Worker } from 'node:worker_threads';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import { createDiscoveryCoordinator } from '../discovery-controller.mjs';
import { runDiscoveryJob } from '../discovery-files.mjs';
import { sessionSummaries, eventPage } from '../event-pages.mjs';
import { projectNotesState } from '../project-notes.mjs';
import { shellState } from '../shell-capability.mjs';
globalThis.fetch = async () => { throw Error('No provider or network calls'); };
const configSource = fs.readFileSync(new URL('../config.mjs', import.meta.url), 'utf8');
const source = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const runtime = fs.readFileSync(new URL('../runtime.mjs', import.meta.url), 'utf8');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(process.platform === 'darwin' ? '/private/tmp' : os.tmpdir()), 'discovery-stall-')); fs.chmodSync(root, 0o700);
  const workspace = path.join(root, 'workspace'), sourceRoot = path.join(root, 'source'), state = path.join(root, 'state');
  for (const name of [workspace, sourceRoot, state, path.join(state,'sessions'), path.join(sourceRoot,'skills'), path.join(sourceRoot,'skills','build-project'), path.join(sourceRoot,'public')]) fs.mkdirSync(name, { mode: 0o700 });
  fs.writeFileSync(path.join(sourceRoot,'skills/build-project/SKILL.md'), '---\ndescription: Synthetic built-in\n---\nBuild guidance', {mode:0o600});
  fs.writeFileSync(path.join(sourceRoot,'public/index.html'), '<!doctype html><title>Fixture</title>', {mode:0o600});
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  return {root,workspace,sourceRoot,state, config:{sourceRoot,workspace,referenceRoot:null,discovery:{}}};
}
function functionSource(name) { const start = runtime.indexOf('export function '+name+'('); assert.ok(start>=0); return runtime.slice(start,runtime.indexOf('\n}',start)+2).replace('export ',''); }
function actualHandler(f, coordinator) {
  const sessions=new Map();
  const at = configSource.indexOf('export function atomic('); const atomicBody = configSource.slice(at, configSource.indexOf('\n}', at)+2).replace('export ', '');
  const atomic = new Function('fs', atomicBody + '\nreturn atomic;')(fs);
  const create = new Function('crypto','path','STATE','atomic','sessions',functionSource('save')+'\n'+functionSource('createSession')+'\nreturn createSession;')(crypto,path,f.state,atomic,sessions);
  const view = new Function('projectNotesState','shellState',functionSource('view')+'\nreturn view;')(projectNotesState,shellState);
  create();
  const deps={http,fs,path,DESKTOP_AVAILABLE:false,DESKTOP_UNAVAILABLE_REASON:'Synthetic desktop unavailable.',DESKTOP_CAPABILITY:{mode:'synthetic'},ROOT:f.sourceRoot,PROJECT:{profileID:'synthetic',guidance:{projectLabel:'Synthetic'},bindingSHA256:'a'.repeat(64),profileSHA256:'b'.repeat(64),driver:{instance:'synthetic'},controller:{referenceIndex:null}},STATE:f.state,WORKSPACE:f.workspace,PORT:9999,GATEWAY_PORT:9998,API_KEY:'',ENDPOINT:'https://unused.invalid/',GATEWAY_TOKEN:'synthetic-token',within:()=>{throw Error('Main-thread path discovery forbidden');},redact:x=>x,atomic,sessions,createSession:create,start:()=>{throw Error('No model');},stop:()=>{},view,save:()=>{},event:()=>{},compact:()=>{},startCompact:()=>{},activeSessionCount:()=>0,INPUTS:null,skillDiscoverySnapshot:()=>coordinator.skillsSnapshot(),readSkillForSettings:name=>coordinator.request({kind:'skill',name}),readFileForUI:file=>coordinator.request({kind:'file',path:file}),processList:()=>[],invalidateComputerSession:()=>{},requestComputerPermissions:()=>{throw Error('No native helper');},isolatedBrowserState:()=>({open:false}),isolatedBrowserMaintenanceReady:()=>true,closeIsolatedBrowser:()=>{throw Error('No browser');},VM_PREVIEW_PORT:9997,VM_DATA:'synthetic-data',permissionWindowState:()=>({open:false}),sessionSummaries,eventPage,projectNotesSetting:()=>({}),projectNotesState,shellSetting:()=>({}),shellState,TRANSCRIPTION_PATH:'/api/gateway/audio/transcriptions',relayTranscription:()=>{throw Error('No provider');}};
  let body=source.replace(/^import[\s\S]*?from ["'][^"']+["'];\n/gm,''); body=body.slice(0,body.indexOf('const server = http.createServer(handler);'))+'\nreturn handler;';
  return {handler:new Function(...Object.keys(deps),body)(...Object.values(deps)),sessions};
}
function call(socketPath, method, url, value) { return new Promise((resolve,reject)=>{const req=http.request({socketPath,method,path:url,headers:{Host:'127.0.0.1'}},res=>{let body='';res.on('data',c=>body+=c);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(body)}));});req.on('error',reject);req.end(value === undefined ? undefined : JSON.stringify(value));}); }
async function closed(server) { await new Promise(resolve=>server.close(resolve)); }
async function until(predicate, maximum=1500) {const end=Date.now()+maximum;while(!predicate()){if(Date.now()>end)throw Error('Bounded fixture wait');await pause(5);}}

for (const kind of ['skills','file']) test('actual '+kind+' directory stall cannot block actual HTTP health or New and cannot accumulate workers', async t=>{
  const f=fixture(t);let workers=0,entered;const barrier=new Promise(resolve=>entered=resolve);
  const coordinator=createDiscoveryCoordinator(f.config,{timeoutMs:700,workerFactory:(url,options)=>{workers++;assert.deepEqual(options.env,{LANG:'C'});const w=new Worker(new URL('./fixtures/discovery-stall-worker.mjs',import.meta.url),options);w.on('message',value=>{if(value.fixtureStallEntered)entered();});return w;}});
  const app=actualHandler(f,coordinator),server=http.createServer(app.handler),socket=path.join(f.root,'http.sock');await new Promise(resolve=>server.listen(socket,resolve));
  t.after(async()=>{coordinator.close();await closed(server);});
  const pending=kind==='skills'?coordinator.request({kind:'skills'}):call(socket,'GET','/api/files?path=.');
  // Observe rejection immediately so the original failed request cannot become unhandled.
  const settled=Promise.resolve(pending).then(x=>({value:x}),e=>({error:e}));
  await Promise.race([barrier,pause(1500).then(()=>{throw Error('Worker did not reach actual readdir');})]);
  const original=fs.readdirSync;fs.readdirSync=()=>{throw Error('Main-thread directory scan attempted');};
  let health,newSession,state;const started=Date.now();
  try{[health,newSession,state]=await Promise.race([Promise.all([call(socket,'GET','/healthz'),call(socket,'POST','/api/session'),call(socket,'GET','/api/state?events=paged')]),pause(300).then(()=>{throw Error('Discovery blocked HTTP');})]);}
  finally{fs.readdirSync=original;}
  assert.ok(Date.now()-started<300);assert.equal(health.status,200);assert.equal(health.body.ok,true);assert.equal(newSession.status,200);assert.equal(typeof newSession.body.id,'string');assert.equal(state.status,200);assert.ok(['pending','unavailable'].includes(state.body.discovery.skills.status));assert.equal(Array.isArray(state.body.skills),true);
  const saved=JSON.parse(fs.readFileSync(path.join(f.state,'sessions',newSession.body.id+'.json')));assert.equal(saved.id,newSession.body.id);assert.equal(saved.settings.effort,'none');
  const result=await settled;if(kind==='skills')assert.equal(result.error.code,'DISCOVERY_TIMEOUT');else assert.equal(result.value.status,503);
  await until(()=>coordinator.state().workerExited);for(let n=0;n<100;n++)coordinator.skillsSnapshot();const polls=await Promise.allSettled(Array.from({length:30},()=>coordinator.request({kind:'file',path:'.'})));assert.ok(polls.every(x=>x.status==='rejected'));
  assert.equal(workers,1);assert.equal(coordinator.state().terminateRequested,true);assert.equal(coordinator.state().queued,0);assert.equal(coordinator.state().inFlight,false);assert.equal(coordinator.skillsSnapshot().status,'unavailable');
});

test('actual worker returns existing skill namespaces and fresh newly-created skill without main scans',async t=>{
  const f=fixture(t),c=createDiscoveryCoordinator(f.config);t.after(()=>c.close());const first=await c.request({kind:'skills'});assert.deepEqual(first.items.map(x=>x.name),['build-project']);
  const dir=path.join(f.workspace,'.agents/skills/new');fs.mkdirSync(dir,{recursive:true,mode:0o700});fs.writeFileSync(path.join(dir,'SKILL.md'),'---\ndescription: local\n---\nNEW_GUIDANCE',{mode:0o600});
  const next=await c.request({kind:'skills'});assert.ok(next.items.some(x=>x.name==='project/new'));assert.equal((await c.request({kind:'skill',name:'project/new'})).content.includes('NEW_GUIDANCE'),true);assert.equal(c.skillsSnapshot().status,'ready');assert.equal(c.state().workersCreated,1);
});
test('scope, symlink, regular-file and content bounds are enforced by actual worker functions', t=>{
  const f=fixture(t);fs.writeFileSync(path.join(f.root,'outside'),'OUTSIDE');fs.symlinkSync(path.join(f.root,'outside'),path.join(f.workspace,'escape'));
  assert.throws(()=>runDiscoveryJob(f.config,{kind:'file',path:'../outside'}));assert.throws(()=>runDiscoveryJob(f.config,{kind:'file',path:'escape'}));assert.throws(()=>runDiscoveryJob(f.config,{kind:'search_files',scope:'requirements',args:{}}));
  fs.writeFileSync(path.join(f.workspace,'file'),'A café 🚀',{mode:0o600});assert.equal(runDiscoveryJob(f.config,{kind:'file',path:'file'}).content,'A café 🚀');fs.linkSync(path.join(f.workspace,'file'),path.join(f.root,'link'));assert.throws(()=>runDiscoveryJob(f.config,{kind:'file',path:'file'}));
  const link=path.join(f.workspace,'.agents/skills');fs.mkdirSync(link,{recursive:true});fs.symlinkSync(path.join(f.root),path.join(link,'foreign'));assert.equal(runDiscoveryJob(f.config,{kind:'skills'}).items.some(x=>x.name.includes('foreign')),false);
});
test('bounded callers are retained until underlying work settles even after cancellation',async t=>{
  const f=fixture(t),c=createDiscoveryCoordinator(f.config,{timeoutMs:60,workerFactory:(url,options)=>new Worker(new URL('./fixtures/discovery-stall-worker.mjs',import.meta.url),options)});t.after(()=>c.close());
  const controllers=Array.from({length:8},()=>new AbortController()),jobs=controllers.map(x=>c.request({kind:'skills'},{signal:x.signal}).catch(e=>e));await pause(2);controllers.forEach(x=>x.abort());await Promise.all(jobs);assert.equal(c.state().callers,8);await assert.rejects(c.request({kind:'skills'}),/busy/);await until(()=>c.state().callers===0);assert.equal(c.state().workersCreated,1);assert.equal(c.state().queued,0);
});
test('cache records pending and stale provenance and never invents a complete empty catalogue',async t=>{
  const f=fixture(t),c=createDiscoveryCoordinator(f.config);t.after(()=>c.close());const first=c.skillsSnapshot();assert.equal(first.status,'pending');assert.equal(first.cached,false);await c.request({kind:'skills'});const ready=c.skillsSnapshot();assert.equal(ready.status,'ready');assert.equal(ready.cached,true);c.close();const stale=c.skillsSnapshot();assert.equal(stale.status,'stale');assert.equal(stale.cached,true);assert.equal(stale.reason,'closed');assert.equal(stale.items[0].name,'build-project');
});
test('production HTTP critical paths no longer call synchronous skill/file directory discovery',()=>{
  assert.doesNotMatch(source,/skills:\s*listSkills\(/);assert.doesNotMatch(source,/fs\.(?:statSync|readdirSync|readFileSync)\(/);
  assert.match(source,/skills: skillDiscovery.items/);assert.match(source,/await readFileForUI/);assert.match(source,/const selectedSkill = b.skill \? await readSkillForSettings/);assert.match(source,/while loading the skill; settings were not applied/);
  const tools=fs.readFileSync(new URL('../tools.mjs',import.meta.url),'utf8');assert.match(tools,/export function listSkills\(\) \{ return skillDiscoverySnapshot\(\).items; \}/);assert.match(tools,/case "list_skills": return \(await discovery.request/);
});


test('actual settings handler refuses stale session state after asynchronous skill lookup without applying settings', async t => {
  const f = fixture(t); let resolve, entered;
  const waiting = new Promise(yes => entered = yes), value = new Promise(yes => resolve = yes);
  const coordinator = {skillsSnapshot: () => ({items:[],status:'pending',cached:false,pending:true}), request: () => {entered(); return value;}};
  const app = actualHandler(f, coordinator), server = http.createServer(app.handler), socket = path.join(f.root,'settings.sock');
  await new Promise(yes => server.listen(socket, yes)); t.after(() => closed(server));
  const selected = app.sessions.values().next().value, original = structuredClone(selected);
  const pending = call(socket,'POST','/api/settings',{sessionId:selected.id,skill:'build-project',maxTokens:512});
  await waiting; selected.status = 'running'; resolve({skill:'build-project',content:'Synthetic fresh skill'});
  const result = await pending; assert.equal(result.status,400); assert.match(result.body.error,/settings were not applied/);
  assert.deepEqual(selected,{...original,status:'running'});
});

test('actual skill picker distinguishes pending, stale and unavailable from an authoritative empty catalogue', () => {
  const app = fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  const body = app.slice(app.indexOf('function renderSkillPicker('),app.indexOf('function render()'));
  function render(discovery, skills = []) {
    const picker = {children:[],setAttribute(){},replaceChildren(...items){this.children=items;},append(x){this.children.push(x);}};
    const node = (_tag,text) => ({textContent:text,children:[],dataset:{},setAttribute(){},append(...items){this.children.push(...items);}});
    new Function('$','node','state','skillLoadPending','loadSelectedSkill','let skillRenderKey;'+body+';renderSkillPicker({id:"synthetic",loadedSkills:[]},false);')(()=>picker,node,{skills,discovery:{skills:discovery}},false,()=>{throw Error('No skill dispatch');});
    return picker;
  }
  for (const status of ['pending','unavailable','stale']) {
    const picker=render({status,cached:status==='stale',pending:status==='pending'});
    assert.equal(picker.children.some(x=>x.textContent==='No skills available.'),false);
    assert.match(picker.children[0].textContent,/pending|unavailable/);
  }
  assert.equal(render({status:'ready',cached:true,pending:false}).children[0].textContent,'No skills available.');
  const stale=render({status:'stale',cached:true,pending:true},[{name:'project/synthetic',description:'Synthetic'}]);
  assert.equal(stale.children[0].disabled,true); assert.equal(stale.children[0].children[0].textContent,'project/synthetic');
});

test('actual runtime catalogue guidance reports discovery status and does not present a cold cache as no skills', () => {
  const body = runtime.slice(runtime.indexOf('function system(s) {'),runtime.indexOf('function modelMessages('));
  const execute = snapshot => new Function('projectTaskGuidance','projectNotesGuidance','shellGuidance','PROJECT','skillDiscoverySnapshot','s',body+';return system(s);')(()=>'',()=>'',()=>'',{},()=>snapshot,{loadedSkills:[],computerEnabled:false,browserEnabled:false});
  for (const status of ['pending','unavailable','stale']) {
    const text=execute({items:[],status,cached:false,pending:status==='pending'});
    assert.match(text,new RegExp('Skill discovery: '+status)); assert.match(text,/unavailable, not an empty catalogue/);
  }
  assert.match(execute({items:[],status:'ready',cached:true,pending:false}),/Available skills in this snapshot: none/);
});


test('constructor failure is unavailable and repeated polls cannot attempt replacement workers', () => {
  let attempts=0;
  const c=createDiscoveryCoordinator({},{workerFactory:()=>{attempts++;throw Error('Synthetic worker construction failure');}});
  for(let n=0;n<100;n++) assert.equal(c.skillsSnapshot().status,'unavailable');
  assert.equal(attempts,1);assert.equal(c.state().workersCreated,0);assert.equal(c.state().queued,0);
});

test('failed refresh preserves actual cached-body capture time separately from failure time', async () => {
  let clock=1000,failed=false;
  class WorkerFixture extends EventEmitter {
    unref(){} postMessage({id}){queueMicrotask(()=>this.emit('message',failed?{id,ok:false,code:'unavailable'}:{id,ok:true,result:{items:[{name:'synthetic',description:'Fixture',path:'/synthetic/SKILL.md'}]}}));}
    terminate(){queueMicrotask(()=>this.emit('exit',0));return Promise.resolve(0);}
  }
  const c=createDiscoveryCoordinator({},{now:()=>clock,workerFactory:()=>new WorkerFixture()});
  try {
    await c.request({kind:'skills'});assert.equal(c.skillsSnapshot().capturedAt,1000);
    clock=6000;failed=true;await assert.rejects(c.request({kind:'skills'}));
    const stale=c.skillsSnapshot();assert.equal(stale.status,'stale');assert.equal(stale.capturedAt,1000);assert.equal(stale.cacheAgeMs,5000);assert.equal(stale.items[0].name,'synthetic');assert.equal(stale.cached,true);
  } finally {c.close();}
});


test('actual worker is unreferenced after message listeners so completed discovery adds no referenced MessagePort', async t => {
  const f=fixture(t),ports=()=>process.getActiveResourcesInfo().filter(name=>name==='MessagePort').length;
  const before=ports();let listenersAtUnref;
  const c=createDiscoveryCoordinator(f.config,{workerFactory:(url,options)=>{
    const worker=new Worker(url,options),unref=worker.unref;
    worker.unref=function(){listenersAtUnref=this.listenerCount('message');return unref.call(this);};return worker;
  }});t.after(()=>c.close());
  await c.request({kind:'skills'});assert.equal(listenersAtUnref,1);assert.equal(ports(),before);
});


test('actual full app polling with only cache age changed preserves picker element, focus and render identity', async () => {
  let fixtureSource=fs.readFileSync(new URL('./ui-draft-review.test.mjs',import.meta.url),'utf8');
  fixtureSource=fixtureSource.slice(fixtureSource.indexOf('function session('),fixtureSource.indexOf('await test('));
  fixtureSource=fixtureSource.replaceAll('import.meta.url',JSON.stringify(new URL('./ui-draft-review.test.mjs',import.meta.url).href));
  fixtureSource=fixtureSource.replace('elements, storage, listeners, state, prompt, ...exposed,','elements, storage, listeners, state, prompt, focused:()=>context.document.activeElement, ...exposed,');
  const factory=new Function('fs','vm','webcrypto','eventPage','sessionSummaries','source',fixtureSource+';return fixture;')(fs,vm,crypto.webcrypto,eventPage,sessionSummaries,fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8'));
  const f=await factory();f.state.skills=[{name:'project/fixture',description:'Synthetic'}];
  f.state.discovery={skills:{status:'ready',reason:null,cached:true,pending:false,capturedAt:1000,cacheAgeMs:1}};
  await f.poll();const picker=f.elements.get('#skill-picker'),button=picker.children[0];button.focus();const before=f.mutations();
  f.state.discovery.skills.cacheAgeMs=6000;await f.poll();
  assert.equal(f.mutations(),before);assert.equal(picker.children[0],button);assert.equal(f.focused(),button);
});


test('main-thread stall after a fast worker reply is not reported as a discovery timeout', async t => {
  const f=fixture(t),c=createDiscoveryCoordinator(f.config,{timeoutMs:200,log:()=>{}});t.after(()=>c.close());
  await c.request({kind:'skills'});
  const job=c.request({kind:'skills'}).then(x=>x,e=>e);await new Promise(resolve=>setImmediate(resolve));
  await pause(20);const end=Date.now()+400;while(Date.now()<end){}
  const result=await job;assert.ok(Array.isArray(result.items),'expected a result, got '+result?.message);assert.equal(c.state().fault,null);assert.equal(c.state().workersCreated,1);
});

test('transient worker stall times out, then a later request recovers with one fresh worker and no controller restart', async t => {
  const f=fixture(t);fs.writeFileSync(path.join(f.workspace,'notes.md'),'Maximum group size is eight.',{mode:0o600});
  let created=0;const logs=[];
  const c=createDiscoveryCoordinator(f.config,{timeoutMs:150,retryMs:100,log:x=>logs.push(x),workerFactory:(url,options)=>new Worker(++created===1?new URL('./fixtures/discovery-stall-worker.mjs',import.meta.url):url,options)});t.after(()=>c.close());
  const search={kind:'search_text',scope:'workspace',args:{query:'group size'}};
  await assert.rejects(c.request(search),e=>e.code==='DISCOVERY_TIMEOUT'&&!/controller restart/.test(e.message));
  assert.equal(logs.length,1);assert.match(logs[0],/kind=search_text/);assert.doesNotMatch(logs[0],/group size/);
  await assert.rejects(c.request(search),/timed out/);assert.equal(created,1,'no replacement during backoff or before the stalled worker exits');
  await until(()=>c.state().liveWorkers===0&&c.state().fault===null);
  const recovered=await c.request(search);assert.equal(recovered.matches.length,1);assert.equal(created,2);assert.equal(c.state().consecutiveFailures,0);assert.equal(c.state().liveWorkers,1);
  assert.equal(c.skillsSnapshot().status==='unavailable',false);
});

test('a terminated worker that never exits keeps discovery unavailable and never starts a second worker', async () => {
  let created=0;
  class StuckWorker extends EventEmitter { unref(){} postMessage(){} terminate(){return new Promise(()=>{});} }
  const c=createDiscoveryCoordinator({},{timeoutMs:20,retryMs:1,log:()=>{},workerFactory:()=>{created++;return new StuckWorker();}});
  try {
    await assert.rejects(c.request({kind:'skills'}),/timed out/);await pause(30);
    for(let n=0;n<20;n++){c.skillsSnapshot();await assert.rejects(c.request({kind:'file',path:'.'}),/timed out/);}
    assert.equal(created,1);assert.equal(c.state().liveWorkers,1);assert.equal(c.skillsSnapshot().status,'unavailable');
  } finally {c.close();}
});
