import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { profileFixture } from './fixtures/profile-fixture.mjs';
import { createHash } from 'node:crypto';

const base=fileURLToPath(new URL('../',import.meta.url));

const fixture=await profileFixture({prefix:'title-'});
console.log(JSON.stringify({syntheticFixtureRoot:fixture.root}));
const composedInputs = {"runtime.mjs":{"sha256":"71897c8abc6a54c42027b37845bc8e5ac0b8eab7ca3eed73dfa8a0afea30ccab","bytes":31306},"model.mjs":{"sha256":"3878b7d6689fc3ec29c84bcfd157213c8121d3ba09efd053dc3645e59c4c77c9","bytes":10310},"model-diagnostics.mjs":{"sha256":"4518eda46e98fc554e56b6b47fe05692ab91557a334e7105d1289f840396d219","bytes":12660},"completion-stream.mjs":{"sha256":"55405d075703078415e9e83670f32f134ee5ad0a6c9b214f05c8956e683787fb","bytes":16627},"public/app.js":{"sha256":"02c9e28c5a233cb482f51133867b0bd3c68aadc23cbb0e55026fe1cfae9f12c8","bytes":55112},"server.mjs":{"sha256":"2f8cddad91c4bab5c280b393274cda660ac4248cd3a51a0179728278260f9d90","bytes":17311},"tests/fixtures/profile-fixture.mjs":{"sha256":"c60fe78ab70d022ea57bebf64e52c28a2766b1be22400a78b96b5ba5f73d70bf","bytes":6462},"project-notes.mjs":{"sha256":"342062da5ff4f70681dd5411ff8ab6514b376ee2b7c4c6dd18ad53cea96051c6","bytes":2097},"shell-capability.mjs":{"sha256":"fcb4e9510f0a50ddf09105ed490ef53dabf601e1776f79a336b406049dbdcb5f","bytes":1572}};
for (const [name, expected] of Object.entries(composedInputs)) {
 const bytes = fs.readFileSync(path.join(base,name));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),expected.sha256,'composed input pin '+name);
 if (name==='runtime.mjs') assert.deepEqual(fs.readFileSync(path.join(fixture.engine,name)),bytes,'the fixture must retain the composed runtime without predecessor overlay replacement');
}
delete process.env.AGENTAUS_KEY_FD;
process.env.AGENTAUS_API_KEY='SYNTHETIC_TITLE_FIXTURE_KEY';
const originals={fetch:globalThis.fetch,execFile:childProcess.execFile,execFileSync:childProcess.execFileSync,spawn:childProcess.spawn};
for(const name of ['execFile','execFileSync','spawn'])childProcess[name]=()=>{throw Error('No process/VM/helper allowed in title fixture');};
syncBuiltinESMExports();
let replies=[],fakeRequests=0;
let serial=0;
const finish=()=>({role:'assistant',content:null,tool_calls:[{id:'title-finish-'+(++serial),type:'function',function:{name:'finish_turn',arguments:JSON.stringify({status:'completed_increment',summary:'Synthetic fixture finished',checks:[],artifacts:[],remaining:[]})}}]});
globalThis.fetch=async(url,options)=>{
 assert.equal(url,'https://agentaus.com.au/api/v1/chat/completions');const next=replies.shift();assert(next,'Unexpected unmocked provider call');fakeRequests++;
 if(typeof next==='function')return next(options);
 assert.equal(JSON.parse(options.body).stream,true);assert.equal(options.headers.Accept,'*/*');
 const delta={...next,tool_calls:next.tool_calls.map((call,index)=>({index,...call}))};
 const chunk={id:'title-fixture',model:'agentaus',usage:{input_tokens:1,output_tokens:1},choices:[{index:0,finish_reason:'tool_calls',delta}]};
 return new Response('data: '+JSON.stringify(chunk)+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
};
const history={id:'existing-title-fixture',title:'New project session',createdAt:'2026-11-28T00:00:00Z',updatedAt:'2026-11-28T00:00:00Z',status:'idle',messages:[],events:[{id:1,time:'2026-11-28T00:00:00Z',type:'user',detail:{content:'Historical accepted task'}}],loadedSkills:[],executed:{},journal:{},usage:{input:0,output:0,requests:0},settings:{maxTokens:16384,effort:'none',maxSteps:1},computerEnabled:false};
fs.mkdirSync(path.join(fixture.state,'sessions'),{recursive:true,mode:0o700});
const historicalFile=path.join(fixture.state,'sessions',history.id+'.json');fs.writeFileSync(historicalFile,JSON.stringify(history),{mode:0o600});const historicalBytes=fs.readFileSync(historicalFile);
const runtime=await fixture.import('runtime.mjs');const config=await fixture.import('config.mjs');const tools=await fixture.import('tools.mjs');const projectNotes=await fixture.import('project-notes.mjs');const shellCapability=await fixture.import('shell-capability.mjs');
const originalServer=fs.readFileSync(path.join(base,'server.mjs'),'utf8');
const handlerBody=originalServer.slice(originalServer.indexOf('let permissionRequest ='),originalServer.indexOf('const server = http.createServer(handler);'));
const args={...config,...runtime,...tools,...projectNotes,...shellCapability,fs,path,VM_PREVIEW_PORT:fixture.raw.ports.previewHost,VM_DATA:fixture.project.driver.runtimeData,permissionWindowState:()=>({open:false}),sessionSummaries:()=>[],eventPage:()=>({}),TRANSCRIPTION_PATH:'/api/gateway/audio/transcriptions',relayTranscription:()=>{throw Error('No audio in title fixture');}};
const handler=new Function(...Object.keys(args),handlerBody+';return handler;')(...Object.values(args));
async function settings(s,skill){
 const req=Readable.from([Buffer.from(JSON.stringify({sessionId:s.id,skill}))]);Object.assign(req,{method:'POST',url:'/api/settings',socket:{localPort:config.PORT},headers:{host:'127.0.0.1:'+config.PORT}});
 const res=new EventEmitter();res.writeHead=(status)=>{res.status=status;};res.end=text=>{res.body=JSON.parse(text);};await handler(req,res);assert.equal(res.status,200);return res;
}
async function settle(){for(let n=0;n<300;n++){if(runtime.activeSessionCount()===0)return;await new Promise(r=>setTimeout(r,5));}throw Error('Fixture did not settle');}
async function accepted(s,prompt){replies=[finish()];runtime.start(s,prompt);await settle();assert.equal(s.status,'idle');assert.equal(replies.length,0);}
const saved=s=>JSON.parse(fs.readFileSync(path.join(fixture.state,'sessions',s.id+'.json'),'utf8'));

try {
 await test('actual settings skill selections are distinct from the first accepted task and title persists',async()=>{
  const directory=path.join(fixture.workspace,'.agents/skills/title-project');fs.mkdirSync(directory,{recursive:true});fs.writeFileSync(path.join(directory,'SKILL.md'),'# Title fixture\nUse only this synthetic fixture.\n');
  const s=runtime.createSession();await settings(s,'build-project');await settings(s,'project/title-project');
  assert.equal(s.messages.length,2);assert(s.messages.every(m=>m.role==='user'));assert.equal(s.events.filter(e=>e.type==='skill').length,2);assert.equal(s.events.filter(e=>e.type==='user').length,0);assert.equal(s.title,'New project session');
  const prompt='  Verify owner-bound callbacks in a disposable fixture before any implementation.  ';await accepted(s,prompt);
  assert.equal(s.title,prompt.trim().slice(0,50));assert.equal(saved(s).title,s.title);assert.equal(s.events.filter(e=>e.type==='user').length,1);assert.deepEqual(s.loadedSkills,['build-project','project/title-project']);
 });
 await test('a task without prior skills uses the same trimmed50-unit title rule',async()=>{
  const s=runtime.createSession(),prompt='  A fresh task with enough English detail to exceed the existing fifty-unit display limit.  ';await accepted(s,prompt);assert.equal(s.title,prompt.trim().slice(0,50));assert.equal(s.title.length,50);assert.equal(saved(s).title,s.title);
 });
 await test('custom title is preserved for the first and subsequent task with an initially empty message list',async()=>{
  const s=runtime.createSession();s.title='Owner review notebook';runtime.save(s);await accepted(s,'First accepted task must keep the custom title');await accepted(s,'Another task must also keep it');assert.equal(s.title,'Owner review notebook');assert.equal(saved(s).title,'Owner review notebook');
 });
 await test('later tasks and actual deterministic compaction retain the title and durable human provenance',async()=>{
  const s=runtime.createSession();await accepted(s,'First actual named task');const original=s.title,requests=fakeRequests;await runtime.startCompact(s);assert.equal(fakeRequests,requests);assert(s.events.some(e=>e.type==='compaction'));assert(s.events.some(e=>e.type==='user'));assert.equal(s.title,original);await accepted(s,'A later differently worded task');assert.equal(s.title,original);assert.equal(saved(s).title,original);
 });
 await test('existing default title with a durable task event is not backfilled at startup or on a later task',async()=>{
  assert.deepEqual(fs.readFileSync(historicalFile),historicalBytes);const s=runtime.sessions.get(history.id);assert.equal(s.title,'New project session');assert.equal(s.messages.length,0);await accepted(s,'A current task after retained historical human evidence');assert.equal(s.title,'New project session');assert.equal(saved(s).title,'New project session');
 });
 await test('blank, nonstring, oversized and rule-load rejections cannot name or append a task',async()=>{
  const s=runtime.createSession(),before=fs.readFileSync(path.join(fixture.state,'sessions',s.id+'.json'));const requests=fakeRequests;
  for(const prompt of ['', '   ',null,'x'.repeat(120001)])assert.throws(()=>runtime.start(s,prompt));
  assert.equal(s.title,'New project session');assert.equal(s.events.length,0);assert.deepEqual(fs.readFileSync(path.join(fixture.state,'sessions',s.id+'.json')),before);
  const rules=path.join(fixture.workspace,'AGENTS.md');fs.writeFileSync(rules,'x'.repeat(40001));try{assert.throws(()=>runtime.start(s,'Must fail before accepted task naming'),/Project rule file is too large/);}finally{fs.unlinkSync(rules);}
  assert.equal(s.title,'New project session');assert.equal(s.events.length,0);assert.deepEqual(fs.readFileSync(path.join(fixture.state,'sessions',s.id+'.json')),before);assert.equal(fakeRequests,requests);
 });
 await test('concurrent rejected task cannot overwrite the active task title or create another human event',async()=>{
  const s=runtime.createSession();let called=false;replies=[options=>new Promise((_resolve,reject)=>{called=true;options.signal.addEventListener('abort',()=>reject(new DOMException('Synthetic cancellation','AbortError')),{once:true});})];runtime.start(s,'Active first task title');for(let n=0;n<100&&!called;n++)await new Promise(r=>setTimeout(r,5));assert(called);const events=s.events.filter(e=>e.type==='user').length;assert.throws(()=>runtime.start(s,'Rejected competing title'),/already running/);assert.equal(s.title,'Active first task title');assert.equal(s.events.filter(e=>e.type==='user').length,events);runtime.stop(s);await settle();assert.equal(s.title,'Active first task title');
 });
} finally {
 await settle();globalThis.fetch=originals.fetch;for(const key of ['execFile','execFileSync','spawn'])childProcess[key]=originals[key];syncBuiltinESMExports();fixture.close();
}
