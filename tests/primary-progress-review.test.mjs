import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { primaryProgressRecord, primaryProgressHint, PRIMARY_PROGRESS_PREFIX, PRIMARY_PROGRESS_MAX_BYTES } from '../primary-progress.mjs';
import { createReadLedger, observeReadCandidate, attestSourceRequest, confirmSourceResponse } from '../source-working-set.mjs';
import { serializeToolResult } from '../tool-result-delivery.mjs';
import { profileFixture } from './fixtures/profile-fixture.mjs';
const hash = x => createHash('sha256').update(x).digest('hex');
const human = (id=1) => ({id,type:'user',detail:{content:'Synthetic actual human task'}});
const start = (id,call,name,args='{}') => ({id,type:'tool_start',detail:{id:call,name,arguments:args}});
const result = (id,call,name,value={}) => ({id,type:'tool_result',detail:{id:call,name,result:value}});
const parse = s => JSON.parse(primaryProgressHint(s).slice(PRIMARY_PROGRESS_PREFIX.length));

await test('latest actual human event scopes all category attempts and typed skill/message selections cannot reset it',()=>{
 const s={events:[human(1),start(2,'old','write_file'),result(3,'old','write_file'),human(4),
  {id:5,type:'skill',detail:{name:'build-project'}},start(6,'r','read_file'),result(7,'r','read_file',{error:'Rejected read'}),
  start(8,'e','replace_lines'),result(9,'e','replace_lines',{error:null}),start(10,'s','shell'),result(11,'s','shell',{exitCode:1}),
  start(12,'o','record_progress'),result(13,'o','record_progress')],messages:[{role:'user',content:'Selected skill guidance'}]};
 const p=parse(s);assert.equal(p.humanEventId,4);assert.equal(p.throughToolEventId,13);
 assert.deepEqual(p.activity,{starts:4,results:4,pairedStarts:4,pendingStarts:0,unpairedResults:0,errorFieldResults:2,categories:{read:1,edit:1,shell:1,other:1}});
 assert.match(p.meaning,/no write\/test success/);assert.equal(p.sourceDelivery.available,false);
});
await test('duplicate recorded starts and unmatched/name-mismatched results preserve pending and unpaired counts',()=>{
 const p=primaryProgressRecord({events:[human(),start(2,'same','read_file'),start(3,'same','read_file'),result(4,'same','read_file'),result(5,'none','read_file'),start(6,'n','shell'),result(7,'n','other'),start(8,null,'read_lines')]});
 assert.equal(p.activity.starts,4);assert.equal(p.activity.results,3);assert.equal(p.activity.pairedStarts,1);assert.equal(p.activity.pendingStarts,3);assert.equal(p.activity.unpairedResults,2);
});
await test('tool categories use exact registered names only and never inspect shell strings or result meanings',()=>{
 const p=parse({events:[human(),start(2,'a','shell','write_file tests PASS'),result(3,'a','shell',{exitCode:0,stdout:'PASS writes done'}),start(4,'b','read_file-looking-name','shell'),result(5,'b','read_file-looking-name')]});
 assert.deepEqual(p.activity.categories,{read:0,edit:0,shell:1,other:1});assert.equal(p.activity.errorFieldResults,0);assert.equal(JSON.stringify(p).includes('PASS writes done'),false);
});
await test('missing/invalid human metadata stays unavailable rather than attributing historical tools to a task',()=>{
 const p=parse({events:[start(1,'orphan','read_file')]});assert.equal(p.humanEventId,null);assert.equal(p.scope,'no_human_boundary');assert.equal(p.activity.starts,0);
 const q=parse({events:[human(2),human(1)]});assert.equal(q.available,false);assert.equal(q.reason,'controller_record_metadata_unavailable');
});
function stage(ledger,id,body='Quoted synthetic source') {
 const source={path:'/synthetic/source.txt',sha256:hash(body),bytes:Buffer.byteLength(body),content:body,unit:'utf16-code-units',offset:0,endOffset:body.length,returnedLength:body.length,totalCharacters:body.length};
 const delivery=serializeToolResult(source,{redact:x=>x});const message={role:'tool',tool_call_id:id,content:delivery.content};
 assert.equal(observeReadCandidate(ledger,{toolName:'read_file',toolCallID:id,toolMessage:message,deliveryReceipt:delivery.receipt},{maxEntries:2,maxViews:2,maxRetainedBytes:10000}).staged,true);return message;
}
await test('real source ledger staging, response confirmation and eviction report only retained prior delivery',()=>{
 const ledger=createReadLedger(),one=stage(ledger,'one');const prepared=attestSourceRequest(ledger,[{role:'system',content:'Synthetic'},one]);confirmSourceResponse(ledger,prepared,{choices:[{}]});stage(ledger,'two');
 let p=parse({events:[human()],readLedger:ledger});assert.equal(p.sourceDelivery.responseConfirmedEntries,1);assert.equal(p.sourceDelivery.queuedEntries,1);assert.equal(p.sourceDelivery.evictedEntryCount,0);assert.match(p.sourceDelivery.scope,/not_current_inclusion/);
 stage(ledger,'three');p=parse({events:[human()],readLedger:ledger});assert.equal(p.sourceDelivery.responseConfirmedEntries,0);assert.equal(p.sourceDelivery.queuedEntries,2);assert.equal(p.sourceDelivery.evictedEntryCount,1);
});
await test('invalid or unhealthy optional ledger is unknown and no cache/session metadata is mutated',()=>{
 const ledger=createReadLedger();stage(ledger,'one');const s={events:[human()],readLedger:ledger,sourceCacheHealth:{available:false}};const before=JSON.stringify(s);let p=parse(s);assert.equal(p.sourceDelivery.available,false);assert.equal(p.sourceDelivery.queuedEntries,null);assert.equal(JSON.stringify(s),before);
 const bad=structuredClone(ledger);bad.entries[0].entryID='invalid';p=parse({events:[human()],readLedger:bad});assert.equal(p.sourceDelivery.available,false);assert.equal(p.sourceDelivery.responseConfirmedEntries,null);
});
await test('hint remains complete JSON within1024UTF8bytes without source/tool bodies or keyword instructions',()=>{
 const text='Synthetic sensitive-looking quoted data 🚀 '.repeat(10000);const s={events:[human(Number.MAX_SAFE_INTEGER-2),start(Number.MAX_SAFE_INTEGER-1,'call','unknown🚀'.repeat(1000),text),result(Number.MAX_SAFE_INTEGER,'call','unknown🚀'.repeat(1000),{content:text,error:'opaque'})]};
 const hint=primaryProgressHint(s);assert.ok(Buffer.byteLength(hint)<=PRIMARY_PROGRESS_MAX_BYTES);assert.equal(hint.includes(text),false);assert.equal(parse(s).activity.starts,1);assert.equal(parse(s).activity.errorFieldResults,1);
});
await test('message eviction/compaction status events do not change durable current-turn facts or source claims',()=>{
 const s={events:[human(),start(2,'r','read_lines'),result(3,'r','read_lines')],messages:[{role:'tool',content:'Old source body'}]};const before=primaryProgressHint(s);s.messages=[{role:'user',content:'Deterministic compact records'}];s.events.push({id:4,type:'status',detail:{message:'Compacting'}},{id:5,type:'compaction',detail:{summary:'opaque'}});assert.equal(primaryProgressHint(s),before);
});
const originals={};for(const key of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']){originals[key]=childProcess[key];childProcess[key]=()=>{throw Error('No subprocess/browser/VM/helper in progress tests');};}syncBuiltinESMExports();
const originalFetch=globalThis.fetch,priorKey=process.env.AGENTAUS_API_KEY;process.env.AGENTAUS_API_KEY='SYNTHETIC_PROGRESS_TEST_KEY';
const tool=(name,args,id)=>new Response('data: '+JSON.stringify({id:'synthetic-progress',choices:[{index:0,finish_reason:'tool_calls',delta:{role:'assistant',tool_calls:[{index:0,id,type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
const finish=()=>tool('finish_turn',{status:'completed_increment',summary:'Synthetic complete',checks:[],artifacts:[],remaining:[]},'finish');
async function settled(runtime){for(let i=0;i<1000&&runtime.activeSessionCount();i++)await new Promise(r=>setTimeout(r,5));assert.equal(runtime.activeSessionCount(),0);}
await test('actual runtime sends refreshed factual hints on both primary rounds and source request attestations include them',async()=>{
 const f=await profileFixture({prefix:'progress-runtime-'}),calls=[];let runtime;
 try{process.env.AGENTAUS_API_KEY='SYNTHETIC_PROGRESS_RUNTIME_KEY';fs.writeFileSync(path.join(f.workspace,'source.txt'),'Synthetic source for actual read.',{mode:0o600});globalThis.fetch=async(url,options)=>{assert.equal(url,'https://agentaus.com.au/api/v1/chat/completions');const payload=JSON.parse(options.body);calls.push(payload);assert.ok(calls.length<=2);return calls.length===1?tool('read_file',{path:'source.txt',offset_utf16:0,limit_utf16:100},'read'):finish();};runtime=await f.import('runtime.mjs');const s=runtime.createSession();s.settings={effort:'none',maxTokens:512,maxSteps:2};s.messages.push({role:'user',content:'Typed skill selection first'});s.loadedSkills=['build-project'];runtime.start(s,'Perform the synthetic read then finish.');await settled(runtime);assert.equal(calls.length,2);assert.equal(s.status,'idle');
 const hints=calls.map(c=>JSON.parse(c.messages[0].content.split(PRIMARY_PROGRESS_PREFIX)[1].split('\nLatest recorded human instruction')[0]));
 assert.equal(hints[0].activity.starts,0);assert.equal(hints[1].activity.starts,1);assert.equal(hints[1].activity.results,1);assert.equal(hints[1].activity.categories.read,1);assert.equal(hints[1].sourceDelivery.queuedEntries,1);assert.equal(hints[0].humanEventId,hints[1].humanEventId);
 for(const [i,c]of calls.entries()){assert.equal(c.tool_choice,'required');assert.equal(c.parallel_tool_calls,false);assert.equal(c.stream,true);assert.equal(c.reasoning_effort,'none');assert.match(c.messages[0].content,new RegExp('"remainingPrimaryRoundsIncludingThis":'+(2-i)));const status=s.events.filter(e=>e.type==='status'&&e.detail.modelRequestMessagesSHA256)[i];assert.equal(status.detail.modelRequestMessagesSHA256,hash(JSON.stringify(c.messages)));assert.ok(Buffer.byteLength(JSON.stringify(c))<=status.detail.sourceContext.budget.totalConstructedRequestBytes);}
 }finally{f.close();}
});
await test('actual deterministic compaction preview and outgoing wire include the identical bounded hint without an extra provider call',async()=>{
 const f=await profileFixture({prefix:'progress-compact-'}),calls=[];try{process.env.AGENTAUS_API_KEY='SYNTHETIC_PROGRESS_COMPACTION_KEY';globalThis.fetch=async(url,options)=>{calls.push(JSON.parse(options.body));assert.equal(calls.length,1);return finish();};const runtime=await f.import('runtime.mjs');const s=runtime.createSession();s.settings={effort:'none',maxTokens:512,maxSteps:1};s.events=[{id:1,type:'user',detail:{content:'Historical completed task'}},{id:2,type:'completion',detail:{status:'completed_increment'}}];s.messages=[{role:'user',content:'Historical completed task'},{role:'assistant',content:'x'.repeat(220000)}];s.lastPromptTokens=80000;runtime.start(s,'One new synthetic finish.');await settled(runtime);assert.equal(s.status,'idle',s.error);assert.equal(calls.length,1);const compact=s.events.find(e=>e.type==='compaction');assert.ok(compact);assert.equal(compact.detail.summaryModelRequestDispatched,false);assert.equal(compact.detail.fullPrimaryRequestBudget.requestMessagesSHA256,hash(JSON.stringify(calls[0].messages)));assert.ok(compact.detail.fullPrimaryRequestBudget.utf8Bytes<=230000);const p=JSON.parse(calls[0].messages[0].content.split(PRIMARY_PROGRESS_PREFIX)[1].split('\nLatest recorded human instruction')[0]);assert.equal(p.humanEventId,3);assert.equal(p.activity.starts,0);assert.ok(Buffer.byteLength(PRIMARY_PROGRESS_PREFIX+JSON.stringify(p))<=1024);
 }finally{f.close();globalThis.fetch=originalFetch;if(priorKey===undefined)delete process.env.AGENTAUS_API_KEY;else process.env.AGENTAUS_API_KEY=priorKey;for(const[key,value]of Object.entries(originals))childProcess[key]=value;syncBuiltinESMExports();}
});
