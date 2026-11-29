import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { profileFixture } from './fixtures/profile-fixture.mjs';
import { shellState, shellSchemas, shellSetting, shellGuidance } from '../shell-capability.mjs';
import { projectNotesSetting, projectNotesState } from '../project-notes.mjs';
import { sessionSummary } from '../event-pages.mjs';
const originals = Object.fromEntries(['spawn','spawnSync','execFile','execFileSync','exec','execSync','fork'].map(k=>[k,child[k]]));
for (const key of Object.keys(originals)) child[key]=()=>{throw Error('No actual VM, provider, browser or subprocess');};
syncBuiltinESMExports();
const fixture=await profileFixture({prefix:'shell-capability-'});
const oldFetch=globalThis.fetch,oldKey=process.env.AGENTAUS_API_KEY;
process.env.AGENTAUS_API_KEY='SYNTHETIC_SHELL_CAPABILITY_KEY';
await fixture.import('config.mjs');
const driver=path.join(fixture.engine,'lima-runner.mjs');
fs.renameSync(driver,path.join(fixture.engine,'fixture-real-lima-runner.mjs'));
fs.writeFileSync(driver,"export * from './fixture-real-lima-runner.mjs';\nexport function runLima(a,c){return globalThis.__shellFixtureRun(a,c)}\n");
let runs=[];
globalThis.__shellFixtureRun=async(a)=>{runs.push(a);return {exitCode:7,output:'Synthetic runner result'};};
const history=[undefined,null,'',0,'true'];const bytes=new Map();
for(const [i,value] of history.entries()){
 const s={id:'shell-history-'+i,title:'Retained',status:'idle',messages:[],events:[],journal:{},loadedSkills:[],settings:{effort:'none',maxTokens:512,maxSteps:1},usage:{}};
 if(i)s.shellEnabled=value;
 const text=JSON.stringify(s);bytes.set(s.id,text);fs.writeFileSync(path.join(fixture.state,'sessions',s.id+'.json'),text);
}
const runtime=await fixture.import('runtime.mjs'),tools=await fixture.import('tools.mjs');
const {withWorkspaceMutation}=await fixture.import('workspace-mutations.mjs');
let responses=[],wire=[],serial=0;
const hash=x=>createHash('sha256').update(x).digest('hex');
const finish={status:'completed_increment',summary:'Synthetic completed step',checks:[],artifacts:[],remaining:[]};
function response(name='finish_turn',args=finish){
 const frame={id:'synthetic-shell',choices:[{index:0,finish_reason:'tool_calls',delta:{role:'assistant',tool_calls:[{index:0,id:'shell-call-'+(++serial),type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]};
 return new Response('data: '+JSON.stringify(frame)+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
}
globalThis.fetch=async(url,options)=>{
 assert.equal(url,'https://agentaus.com.au/api/v1/chat/completions');const next=responses.shift();assert.ok(next,'No unmocked request or retry');wire.push(JSON.parse(options.body));return typeof next==='function'?next():next;
};
const fresh=()=>{const s=runtime.createSession();s.settings={effort:'none',maxTokens:512,maxSteps:2};return s;};
async function run(s,queue){responses=queue;const n=wire.length;runtime.start(s,'Complete this synthetic assigned step.');for(let i=0;runtime.activeSessionCount()&&i<600;i++)await new Promise(r=>setTimeout(r,5));assert.equal(runtime.activeSessionCount(),0);assert.equal(responses.length,0);return wire.slice(n);}
try{
 await test('missing historical shell availability stays on, unsupported explicit values stay off, and raw files are unchanged',()=>{
  for(const [id,text]of bytes){const s=runtime.sessions.get(id),raw=JSON.parse(text),own=Object.hasOwn(raw,'shellEnabled');assert.deepEqual(shellState(s),{state:own?'unsupported':'unset',enabled:!own});assert.equal(Object.hasOwn(s,'shellEnabled'),own);assert.deepEqual(s.shellEnabled,raw.shellEnabled);assert.equal(fs.readFileSync(path.join(fixture.state,'sessions',id+'.json'),'utf8'),text);assert.deepEqual(runtime.view(s).shell,shellState(s));assert.deepEqual(sessionSummary(s).shell,shellState(s));}
  assert.equal(fresh().shellEnabled,true);assert.deepEqual(shellState({shellEnabled:false}),{state:'off',enabled:false});
  assert.deepEqual(shellState(Object.create({shellEnabled:false})),{state:'unset',enabled:true});
 });
 await test('projection removes exactly shell while run_program, file tools, finish and notes projection remain independent',()=>{
  const expected=tools.schemas.filter(s=>s.function.name!=='shell');assert.deepEqual(shellSchemas({shellEnabled:false},tools.schemas),expected);
  for(const n of ['run_program','read_file','write_file','finish_turn'])assert.ok(expected.some(s=>s.function.name===n));
  assert.equal(shellSchemas({shellEnabled:true},tools.schemas),tools.schemas);assert.equal(shellSchemas({},tools.schemas),tools.schemas);
  assert.match(shellGuidance({shellEnabled:false}),/not a general executable or filesystem policy/);
 });
 await test('actual settings handler validates shell before mutation, omits unrelated saves, and preserves notes raw history',async()=>{
  const server=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8'),start=server.indexOf('      const b = await body(req),',server.indexOf('url.pathname === "/api/settings"')),end=server.indexOf('\n    }\n    if (req.method',start);assert.ok(start>0&&end>start);
  const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
  const handler=new AsyncFunction('req','res','body','session','projectNotesSetting','projectNotesState','shellSetting','shellState','save','event','json','view','listSkills','invalidateComputerSession','closeIsolatedBrowser','fs',server.slice(start,end));
  const s=fresh();s.shellEnabled='old';s.projectNotesEnabled='retained';let saves=0;const original=JSON.stringify(s);
  const invoke=b=>handler({},{},async()=>b,()=>s,projectNotesSetting,projectNotesState,shellSetting,shellState,()=>saves++,()=>{},(_r,_c,v)=>v,runtime.view,()=>[],()=>{throw Error('No native')},()=>{throw Error('No browser')},fs);
  for(const v of [null,'',0,'true',{},[]]){await assert.rejects(()=>invoke({shellEnabled:v,maxTokens:2048}),e=>e.code==='SHELL_SETTING_INVALID');assert.equal(JSON.stringify(s),original);assert.equal(saves,0);}
  await invoke({maxTokens:1024});assert.equal(s.shellEnabled,'old');assert.equal(s.projectNotesEnabled,'retained');
  await invoke({shellEnabled:false});assert.equal(s.shellEnabled,false);await invoke({shellEnabled:true});assert.equal(s.shellEnabled,true);
  s.status='running';await assert.rejects(()=>invoke({shellEnabled:false}),/Stop the session/);assert.equal(s.shellEnabled,true);
 });
 await test('disabled direct shell and exported runShell refuse before dispatch but ordinary assigned file writes remain usable',async()=>{
  const start=runs.length;for(const s of [{shellEnabled:false},{shellEnabled:'true'},{shellEnabled:null}]){
   await assert.rejects(()=>tools.execute('shell',{command:'echo not dispatched'},{session:s}),e=>e.code==='SHELL_DISABLED');
   assert.throws(()=>tools.runShell({command:'echo not dispatched'},{session:s}),e=>e.code==='SHELL_DISABLED');
  }
  assert.equal(runs.length,start);const saved=await tools.execute('write_file',{path:'assigned.txt',content:'Allowed exact file'},{session:{shellEnabled:false}});assert.equal(saved.sha256,hash('Allowed exact file'));
  const enabled=await tools.execute('shell',{command:'synthetic',timeout:1},{session:{shellEnabled:true}});assert.equal(enabled.exitCode,7);assert.equal(runs.length,start+1);
 });
 await test('real workspace queue rechecks trusted revocation before the single runner invocation',async()=>{
  let entered,release;const ready=new Promise(r=>{entered=r});const blocker=withWorkspaceMutation(()=>{entered();return new Promise(r=>{release=r})});await ready;
  const s={shellEnabled:true},before=runs.length,pending=tools.runShell({command:'synthetic queued'},{session:s});s.shellEnabled=false;release();await blocker;
  await assert.rejects(pending,e=>e.code==='SHELL_DISABLED');assert.equal(runs.length,before);
 });
 await test('actual primary request and deterministic compaction use the same disabled catalog and required finish',async()=>{
  const s=fresh();s.shellEnabled=false;s.lastPromptTokens=70001;const [call]=await run(s,[response()]);const names=call.tools.map(x=>x.function.name);assert.equal(names.includes('shell'),false);assert.ok(names.includes('run_program'));assert.equal(names.includes('record_progress'),false);assert.equal(call.tool_choice,'required');assert.equal(s.status,'idle');assert.match(call.messages[0].content,/shell tool is disabled/);assert.ok(s.events.some(e=>e.type==='compaction'));
 });
 await test('in-flight revocation denies shell execution and next request recomputes the matching catalog and source overhead',async()=>{
  const s=fresh(),before=runs.length;const calls=await run(s,[()=>{s.shellEnabled=false;return response('shell',{command:'not dispatched'});},response()]);assert.equal(runs.length,before);assert.equal(calls.length,2);assert.ok(calls[0].tools.some(x=>x.function.name==='shell'));assert.equal(calls[1].tools.some(x=>x.function.name==='shell'),false);assert.equal(s.status,'idle');
  const result=s.events.find(e=>e.type==='tool_result'&&e.detail.name==='shell');assert.match(result.detail.result.error,/shell tool is disabled/);
  const requests=s.events.filter(e=>e.type==='status'&&e.detail?.modelRequestMessagesSHA256&&e.detail?.sourceContext?.budget);assert.equal(requests.length,2);
  for(const [i,call]of calls.entries()){const overhead=Buffer.byteLength(JSON.stringify({model:'agentaus.v1',tools:call.tools,tool_choice:'required',parallel_tool_calls:false,max_completion_tokens:512,reasoning_effort:'none',stream:true,system_prompt_overwrite:true}))+256;assert.equal(requests[i].detail.sourceContext.budget.requestOverheadBytes,overhead);assert.equal(requests[i].detail.modelRequestMessagesSHA256,hash(JSON.stringify(call.messages)));}
  assert.match(calls[1].messages[0].content,/shell tool is disabled/);
 });
}finally{globalThis.fetch=oldFetch;if(oldKey===undefined)delete process.env.AGENTAUS_API_KEY;else process.env.AGENTAUS_API_KEY=oldKey;delete globalThis.__shellFixtureRun;fixture.close();for(const[k,v]of Object.entries(originals))child[k]=v;syncBuiltinESMExports();}
