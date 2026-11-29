import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { profileFixture } from './fixtures/profile-fixture.mjs';

const originals={};for(const key of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']){originals[key]=childProcess[key];childProcess[key]=()=>{throw Error('No browser/VM/helper/subprocess in typed-error fixtures');};}syncBuiltinESMExports();
const originalFetch=globalThis.fetch,oldKey=process.env.AGENTAUS_API_KEY;
const marker='OPAQUE_SYNTHETIC_BODY_NOT_FOR_TASK_LOG';
const catalog=[{type:'function',function:{name:'finish_turn',parameters:{type:'object',properties:{},additionalProperties:false}}}];
const content=(reason='length')=>({id:'synthetic-limit',choices:[{index:0,delta:{role:'assistant',content:marker.repeat(100)},finish_reason:reason}]});
const functionLength=()=>({id:'synthetic-limit',choices:[{index:0,delta:{role:'assistant',tool_calls:[{index:0,id:'never-dispatched',type:'function',function:{name:'finish_turn',arguments:JSON.stringify({status:'completed_increment',summary:'Must not execute',checks:[],artifacts:[],remaining:[]})}}]},finish_reason:'length'}]});
const response=(frames,done=true)=>new Response(frames.map(f=>'data: '+JSON.stringify(f)+'\n\n').join('')+(done?'data: [DONE]\n\n':''),{headers:{'content-type':'text/event-stream'}});
async function fixture(fn){const f=await profileFixture({prefix:'typed-length-'});process.env.AGENTAUS_API_KEY='SYNTHETIC_TYPED_ERROR_KEY';let calls=0;try{const model=await f.import('model.mjs');await fn({f,model,fetch(handler){globalThis.fetch=async(url,options)=>{assert.equal(url,'https://agentaus.com.au/api/v1/chat/completions');calls++;assert.equal(calls,1,'No automatic retry or extra request');return handler(url,options);};},calls:()=>calls});}finally{f.close();globalThis.fetch=originalFetch;if(oldKey===undefined)delete process.env.AGENTAUS_API_KEY;else process.env.AGENTAUS_API_KEY=oldKey;}}
function diagnostic(f){const directory=path.join(f.state,'model-failures');const files=fs.readdirSync(directory);assert.equal(files.length,1);return JSON.parse(fs.readFileSync(path.join(directory,files[0]),'utf8'));}
async function rejected(p){try{await p;assert.fail('Expected a completion rejection');}catch(error){assert.ok(error instanceof Error);return error;}}
const complete=model=>model.completion([{role:'user',content:'Synthetic typed error check'}],{stream:true,tools:catalog,toolChoice:'required',maxTokens:512,effort:'none'});
await test('actual typed stream_length displays output-limit guidance while closed diagnostics retain the exact code and no body',async()=>fixture(async({f,model,fetch,calls})=>{
 fetch(()=>response([content()]));const error=await rejected(complete(model));assert.match(error.message,/response output limit reached/);assert.match(error.message,/Split the requested output or increase the response token limit/);assert.match(error.message,/did not dispatch a new local tool action/);assert.match(error.message,/Earlier saved tool results are retained/);assert.equal(error.message.includes(marker),false);assert.equal(error.streamReceipt.failureCode,'stream_length');assert.equal(error.streamReceipt.complete,false);assert.equal(calls(),1);const saved=diagnostic(f);assert.equal(saved.category,'truncated_completion');assert.equal(saved.transport.failureCode,'stream_length');assert.equal(saved.rawResponseText,null);assert.equal(JSON.stringify(saved).includes(marker),false);
}));
await test('another typed truncated-stream code keeps the existing generic wording rather than implying an output limit',async()=>fixture(async({f,model,fetch})=>{
 fetch(()=>response([content('stop')],false));const error=await rejected(complete(model));assert.equal(error.streamReceipt.failureCode,'stream_done_missing');assert.match(error.message,/stream did not return a complete validated response/);assert.equal(error.message.includes('output limit reached'),false);assert.equal(diagnostic(f).transport.failureCode,'stream_done_missing');
}));
await test('untyped stream_length text cannot select the typed limit message',async()=>fixture(async({model,fetch})=>{
 fetch(()=>{throw Error('stream_length response output limit reached');});const error=await rejected(complete(model));assert.match(error.message,/stream did not return a complete validated response/);assert.equal(error.message.includes('response output limit reached'),false);
}));
await test('HTTP failures retain truthful status wording without body exposure or output-limit inference',async()=>fixture(async({f,model,fetch,calls})=>{
 fetch(()=>new Response(marker,{status:524}));const error=await rejected(complete(model));assert.match(error.message,/Agentaus HTTP 524 after/);assert.equal(error.message.includes(marker),false);assert.equal(error.message.includes('output limit reached'),false);assert.equal(diagnostic(f).category,'http_error');assert.equal(calls(),1);
}));
async function settled(runtime){for(let i=0;i<1000&&runtime.activeSessionCount();i++)await new Promise(r=>setTimeout(r,5));assert.equal(runtime.activeSessionCount(),0);}
await test('actual runtime releases no tool for valid-looking length output and preserves earlier saved records in the task error/view',async()=>fixture(async({f,fetch,calls})=>{
 fetch(()=>response([functionLength()]));const runtime=await f.import('runtime.mjs');const s=runtime.createSession();s.settings={effort:'none',maxTokens:512,maxSteps:1};s.journal.old={name:'read_file',status:'completed',result:{retained:'Opaque prior fixture result'}};const before=JSON.stringify(s.journal);runtime.start(s,'Synthetic truncated action must not dispatch.');await settled(runtime);assert.equal(s.status,'error');assert.match(s.error,/response output limit reached/);assert.equal(runtime.view(s).error,s.error);assert.equal(s.events.filter(e=>e.type==='tool_start').length,0);assert.equal(JSON.stringify(s.journal),before);assert.equal(calls(),1);assert.equal(s.events.find(e=>e.type==='error').detail.message,s.error);assert.equal(diagnostic(f).transport.failureCode,'stream_length');
}));
await test('actual Stop abort remains stopped with no output-limit error, tool release or retry',async()=>fixture(async({f,fetch,calls})=>{
 let observed;const dispatched=new Promise(resolve=>{observed=resolve;});fetch((_url,options)=>{observed();return new Promise((_,reject)=>{if(options.signal.aborted)reject(options.signal.reason);else options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true});});});const runtime=await f.import('runtime.mjs');const s=runtime.createSession();s.settings={effort:'none',maxTokens:512,maxSteps:1};runtime.start(s,'Synthetic Stop during request.');await dispatched;runtime.stop(s);await settled(runtime);assert.equal(s.status,'stopped');assert.equal(s.error,null);assert.equal(s.events.filter(e=>e.type==='tool_start').length,0);assert.equal(s.events.filter(e=>e.type==='error').length,0);assert.equal(calls(),1);
}));
for(const[key,value]of Object.entries(originals))childProcess[key]=value;syncBuiltinESMExports();
