import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {profileFixture} from './fixtures/profile-fixture.mjs';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {createHash} from 'node:crypto';
const base=fileURLToPath(new URL('../',import.meta.url));
const fixture=await profileFixture({prefix:'stream-'});
const composedInputs = {"runtime.mjs":{"sha256":"71897c8abc6a54c42027b37845bc8e5ac0b8eab7ca3eed73dfa8a0afea30ccab","bytes":31306},"model.mjs":{"sha256":"3878b7d6689fc3ec29c84bcfd157213c8121d3ba09efd053dc3645e59c4c77c9","bytes":10310},"model-diagnostics.mjs":{"sha256":"4518eda46e98fc554e56b6b47fe05692ab91557a334e7105d1289f840396d219","bytes":12660},"completion-stream.mjs":{"sha256":"55405d075703078415e9e83670f32f134ee5ad0a6c9b214f05c8956e683787fb","bytes":16627},"public/app.js":{"sha256":"02c9e28c5a233cb482f51133867b0bd3c68aadc23cbb0e55026fe1cfae9f12c8","bytes":55112},"server.mjs":{"sha256":"2f8cddad91c4bab5c280b393274cda660ac4248cd3a51a0179728278260f9d90","bytes":17311},"tests/fixtures/profile-fixture.mjs":{"sha256":"c60fe78ab70d022ea57bebf64e52c28a2766b1be22400a78b96b5ba5f73d70bf","bytes":6462}};
for (const [name, expected] of Object.entries(composedInputs)) {
 const bytes = fs.readFileSync(path.join(base,name));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),expected.sha256,'composed input pin '+name);
 if (name==='runtime.mjs') assert.deepEqual(fs.readFileSync(path.join(fixture.engine,name)),bytes,'the fixture must retain the composed runtime without predecessor overlay replacement');
}
const originals={fetch:globalThis.fetch,execFile:childProcess.execFile,execFileSync:childProcess.execFileSync,spawn:childProcess.spawn};
for(const name of ['execFile','execFileSync','spawn'])childProcess[name]=()=>{throw Error('No processes, VM or helper in streaming fixture');};syncBuiltinESMExports();
delete process.env.AGENTAUS_KEY_FD;
process.env.AGENTAUS_API_KEY='SYNTHETIC_STREAMING_KEY';let queue=[],calls=[];
globalThis.fetch=async(url,options)=>{assert.equal(url,'https://agentaus.com.au/api/v1/chat/completions');const response=queue.shift();assert(response,'Unexpected fetch, no fallback or retry permitted');calls.push({url,options,payload:JSON.parse(options.body)});return typeof response==='function'?response(options):response;};
const model=await fixture.import('model.mjs');const runtime=await fixture.import('runtime.mjs');
const catalog=[{type:'function',function:{name:'write_file',parameters:{type:'object'}}}];
const frame=(delta={},finish_reason=null,extra={})=>({id:'stream-fixture-42',model:'agentaus',object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}],...extra});
const tool=(name='write_file',args={path:'forbidden.txt',content:'SYNTHETIC_FILE'},id='stream-tool-42')=>frame({role:'assistant',tool_calls:[{index:0,id,type:'function',function:{name,arguments:JSON.stringify(args)}}]},'tool_calls');
const usage={input_tokens:12,output_tokens:3,total_tokens:15};
const data=value=>'data: '+(typeof value==='string'?value:JSON.stringify(value))+'\r\n\r\n';
function sse(events,options={}){const bytes=Buffer.from(events.map(data).join(''));const chunks=options.bytewise?[...bytes].map(x=>Uint8Array.of(x)):[bytes];return new Response(new ReadableStream({start(c){for(const part of chunks)c.enqueue(part);if(!options.hold)c.close();},cancel(){options.onCancel?.();}}),{status:200,headers:{'content-type':'text/event-stream'}});}
let lastFailure;
const request=(response,extra={})=>{
 const directory=path.join(fixture.state,'model-failures');const before=new Set(fs.existsSync(directory)?fs.readdirSync(directory):[]);
 queue=[response];return model.completion([{role:'user',content:'Synthetic streaming request'}],{stream:true,tools:catalog,maxTokens:16384,effort:'none',...extra}).catch(error=>{
  const added=fs.readdirSync(directory).filter(name=>name.endsWith('.json')&&!before.has(name));assert.equal(added.length,1,'the exact failed call must create one diagnostic');lastFailure=JSON.parse(fs.readFileSync(path.join(directory,added[0]),'utf8'));throw error;
 });
};
function diagnostics(){const dir=path.join(fixture.state,'model-failures');return fs.existsSync(dir)?fs.readdirSync(dir).filter(n=>n.endsWith('.json')).map(n=>JSON.parse(fs.readFileSync(path.join(dir,n),'utf8'))):[];}
async function settled(){for(let n=0;n<500;n++){if(runtime.activeSessionCount()===0)return;await new Promise(r=>setTimeout(r,5));}throw Error('Streaming fixture did not settle');}
const finish=(id='finish-stream')=>tool('finish_turn',{status:'completed_increment',summary:'Synthetic streaming fixture finished',checks:[],artifacts:[],remaining:[]},id);
try {
 await test('actual completion wrapper assembles Unicode text and separate usage with unchanged request controls',async()=>{
  const before=calls.length;const r=await request(sse([frame({role:'assistant',content:'English café '}),frame({content:'🧪'}),frame({},'stop'),{id:'stream-fixture-42',choices:[],usage},'[DONE]'],{bytewise:true}));
  assert.equal(model.validateMessage(r).content,'English café 🧪');assert.equal(r.usage.input_tokens,12);assert.equal(r.streamReceipt.complete,true);assert.equal(r.streamReceipt.dispatchAttempted,true);assert.equal(calls.length,before+1);
  assert.deepEqual({...calls.at(-1).payload,stream:false},{model:'agentaus.v1',messages:[{role:'user',content:'Synthetic streaming request'}],stream:false,system_prompt_overwrite:true,max_completion_tokens:16384,reasoning_effort:'none',tools:catalog,tool_choice:'auto',parallel_tool_calls:false});assert.equal(calls.at(-1).options.redirect,'error');assert.equal(calls.at(-1).options.headers.Accept,'*/*');
 });
 await test('complete one-tool response without usage is valid only after DONE and never invents usage',async()=>{
  const r=await request(sse([tool(),'[DONE]']));assert.equal(r.usage,undefined);assert.equal(r.streamReceipt.usageSeen,false);assert.equal(model.validateMessage(r).tool_calls[0].function.arguments,JSON.stringify({path:'forbidden.txt',content:'SYNTHETIC_FILE'}));
 });
 await test('all incomplete/error/truncated responses release zero tools through actual wrapper validation',async()=>{
  const invalid=[sse([tool()]),sse([tool(),{error:{message:'SYNTHETIC_PRIVATE_ERROR'}},'[DONE]']),sse([frame({content:'prefix'},'length'),'[DONE]']),sse([frame({},'content_filter'),'[DONE]']),sse(['{not-json','[DONE]']),sse([frame({tool_calls:[{index:0,id:'fragment',type:'function',function:{name:'write_file',arguments:'{"path":'}}]},'tool_calls'),'[DONE]']),new Response(JSON.stringify({choices:[{message:{tool_calls:[{id:'not-sse'}]}}]}),{headers:{'content-type':'application/json'}})];
  let released=0;
  for(const response of invalid){const before=calls.length;await assert.rejects(async()=>{const r=await request(response);released+=model.validateMessage(r).tool_calls?.length||0;});assert.equal(calls.length,before+1);assert.equal(queue.length,0);}
  assert.equal(released,0);assert(diagnostics().some(d=>d.transport?.failureCode==='stream_provider_error'));assert(diagnostics().some(d=>d.transport?.failureCode==='stream_done_missing'));assert.equal(lastFailure.transport.format,'json');let wrongMimeReads=0,wrongMimeCancels=0;const wrongMimeBody=new ReadableStream({pull(){wrongMimeReads++;return new Promise(()=>{});},cancel(){wrongMimeCancels++;return new Promise(()=>{});}},{highWaterMark:0});await assert.rejects(request(new Response(wrongMimeBody,{headers:{'content-type':'application/json'}})));assert.equal(wrongMimeReads,0);assert.equal(wrongMimeCancels,1);assert.equal(lastFailure.transport.format,'json');assert.equal(lastFailure.transport.failureCode,'stream_content_type');assert.equal(lastFailure.transport.receivedBytes,0);const stored=JSON.stringify(diagnostics());assert(!stored.includes('SYNTHETIC_PRIVATE_ERROR'));assert(!stored.includes('SYNTHETIC_STREAMING_KEY'));assert(diagnostics().every(x=>x.rawResponseText===null));
 });
 await test('HTTP errors are bounded receipts with actual status and no fallback, including oversized body',async()=>{
  for(const status of [401,429,524]){const before=calls.length;await assert.rejects(request(new Response('Synthetic prestream error',{status,headers:{'content-type':'text/plain'}})),new RegExp('HTTP '+status));assert.equal(calls.length,before+1);assert.equal(lastFailure.status,status);}
  await assert.rejects(request(new Response('x'.repeat(70000),{status:503})),/HTTP 503/);const d=lastFailure;assert(d.transport.receivedBytes>=65536);assert(d.transport.hashedBytes<=65536);assert.equal(d.transport.bodyReadToEOF,false);assert.equal(d.observed.responseBytes,null);assert.equal(d.redactedFrameSHA256,null);assert.equal(d.capturedResponseText.scope,'bounded-http-error-prefix');assert.equal(d.capturedResponseText.decodedTextReencodedUTF8Bytes,65536);assert.equal(d.capturedResponseText.redactedTextSHA256.length,64);
  let reads=0,cancelled=0;const empty={ok:false,status:503,body:{getReader:()=>({read:async()=>{reads++;return{done:false,value:new Uint8Array(0)};},cancel:async()=>{cancelled++;}})}};await assert.rejects(request(empty),/HTTP 503/);assert.equal(reads,1);assert.equal(cancelled,1);assert.equal(lastFailure.transport.receivedBytes,0);assert.equal(lastFailure.observed.responseBytes,null);assert.equal(lastFailure.capturedResponseText,undefined);
  const large=new Uint8Array(1024*1024);let sliced=0,largeReads=0;large.subarray=(start,end)=>{assert.equal(start,0);assert.equal(end,65536);sliced++;return Uint8Array.prototype.subarray.call(large,start,end);};const largeResponse={ok:false,status:503,body:{getReader:()=>({read:async()=>{largeReads++;return{done:false,value:large};},cancel:async()=>{}})}};await assert.rejects(request(largeResponse),/HTTP 503/);assert.equal(sliced,1,'slice the input before copying the bounded prefix');assert.equal(largeReads,1);assert.equal(lastFailure.transport.receivedBytes,1024*1024);assert.equal(lastFailure.transport.hashedBytes,65536);
 });
 await test('caller abort and existing overall240s signal stop pending body before any release',async(t)=>{
  let cancelled=false;const c=new AbortController();let fetched;const started=new Promise(r=>fetched=r);const p=request(()=>{fetched();return sse([tool()],{hold:true,onCancel:()=>cancelled=true});},{signal:c.signal});await started;c.abort();await assert.rejects(p);assert(cancelled);assert.equal(lastFailure.transport.complete,false);
  const deadline=new AbortController();t.mock.method(AbortSignal,'timeout',ms=>{assert.equal(ms,240000);return deadline.signal;});let begun;const ready=new Promise(r=>begun=r);const p2=request(()=>{begun();return sse([tool()],{hold:true});});await ready;deadline.abort(new DOMException('Synthetic deadline','TimeoutError'));await assert.rejects(p2);t.mock.restoreAll();
  const already=new AbortController();already.abort();const count=calls.length;queue=[];await assert.rejects(model.completion([],{stream:true,signal:already.signal}));assert.equal(calls.length,count);
 });
 await test('nonprimary default remains nonstreaming JSON without adding undocumented request options',async()=>{
  queue=[new Response(JSON.stringify({id:'nonstream-fixture',choices:[{finish_reason:'stop',message:{role:'assistant',content:'Synthetic nonprimary reply'}}],usage,streamReceipt:{format:'sse',doneSeen:true,complete:true}}),{headers:{'content-type':'application/json'}})];const r=await model.completion([]);assert.equal(r.choices[0].message.content,'Synthetic nonprimary reply');assert.equal(r.streamReceipt,undefined,'provider JSON cannot forge controller stream evidence');assert.equal(calls.at(-1).payload.stream,false);assert.equal(calls.at(-1).options.headers.Accept,'*/*');assert.equal(calls.at(-1).options.redirect,undefined);assert.equal(calls.at(-1).payload.stream_options,undefined);
  const directory=path.join(fixture.state,'model-failures');const before=new Set(fs.readdirSync(directory));const body='Synthetic complete nonstream HTTP error';queue=[new Response(body,{status:401})];await assert.rejects(model.completion([]),/HTTP 401/);const added=fs.readdirSync(directory).filter(name=>!before.has(name));assert.equal(added.length,1);const d=JSON.parse(fs.readFileSync(path.join(directory,added[0]),'utf8'));assert.equal(d.observed.responseBytes,Buffer.byteLength(body));assert.equal(d.observed.responseBytesUnit,'decoded-text-reencoded-as-utf8-not-compressed-wire');assert.equal(d.redactedFrameSHA256.length,64);assert.equal(d.transport,undefined);assert.equal(d.capturedResponseText,undefined);
 });
 await test('actual runtime waits for terminal stream and reports missing token counts as unknown',async()=>{
  const s=runtime.createSession();s.settings.maxSteps=2;queue=[sse([tool('write_file',{path:'allowed-stream.txt',content:'Synthetic allowed result'},'write-valid'),'[DONE]']),sse([finish('finish-valid'),{choices:[],usage},'[DONE]'])];runtime.start(s,'Write a synthetic local result and finish');await settled();assert.equal(s.status,'idle');assert.equal(fs.readFileSync(path.join(fixture.workspace,'allowed-stream.txt'),'utf8'),'Synthetic allowed result');assert.equal(s.usage.requests,2);assert.equal(s.usage.input,12);assert.equal(s.usage.output,3);assert.equal(s.usage.unknownInputTokenResponses,1);assert.equal(s.usage.unknownOutputTokenResponses,1);assert(s.events.some(e=>e.type==='usage'&&e.detail.usage===null&&e.detail.usageAvailability==='unavailable'));const records=s.events.filter(e=>e.type==='usage');assert(records.every(e=>e.detail.streamReceipt.format==='sse'&&e.detail.streamReceipt.doneSeen===true&&e.detail.streamReceipt.complete===true));assert(records.every(e=>e.detail.streamReceipt.providerIdSHA256.length===64));assert(records.every(e=>e.detail.sourceContext?.budget?.totalConstructedRequestBytes>0));
 });
 await test('actual runtime dispatches no provisional tool on noDONE, midstream error or Stop',async()=>{
  for(const events of [[tool('write_file',{path:'must-not-exist.txt',content:'Synthetic rejected write'},'rejected-write')],[tool('write_file',{path:'must-not-exist.txt',content:'Synthetic rejected write'},'rejected-write'),{error:{message:'synthetic stream failure'}},'[DONE]']]){
   const s=runtime.createSession();queue=[sse(events)];runtime.start(s,'Do not release an incomplete response');await settled();assert.equal(s.status,'error');assert.equal(Object.keys(s.journal).length,0);assert.equal(s.events.filter(e=>e.type==='tool_start').length,0);assert(!fs.existsSync(path.join(fixture.workspace,'must-not-exist.txt')));assert.equal(s.usage.requests,1);assert.equal(s.usage.failedStreamResponses,1);assert.equal(s.usage.unknownInputTokenResponses,1);
  }
  let fetched;const seen=new Promise(r=>fetched=r);const s=runtime.createSession();queue=[()=>{fetched();return sse([tool('write_file',{path:'must-not-exist.txt',content:'Synthetic stopped write'},'stopped-write')],{hold:true});}];runtime.start(s,'Stop before terminal stream completion');await seen;runtime.stop(s);await settled();assert.equal(s.status,'stopped');assert.equal(Object.keys(s.journal).length,0);assert(!fs.existsSync(path.join(fixture.workspace,'must-not-exist.txt')));
 });
 await test('usage received before a later error is retained as reported without claiming response completion',async()=>{
  const s=runtime.createSession();queue=[sse([frame({content:'Partial text'}),{choices:[],usage},{error:{message:'Synthetic later error'}},'[DONE]'])];runtime.start(s,'Preserve reported counters only');await settled();assert.equal(s.status,'error');assert.equal(s.usage.input,12);assert.equal(s.usage.output,3);assert.equal(s.usage.failedStreamResponses,1);const u=s.events.find(e=>e.type==='usage');assert.equal(u.detail.responseComplete,false);assert.equal(u.detail.usageAvailability,'reported');assert.equal(s.events.filter(e=>e.type==='tool_start').length,0);
 });
 await test('usage UI preserves legacy totals and explicitly shows unknown missing counts',()=>{
  const app=fs.readFileSync(path.join(base,'public/app.js'),'utf8');const section=app.slice(app.indexOf('function tokenTotalText'),app.indexOf('function terminalCompletion'));const format=new Function(section+';return tokenTotalText;')();assert.equal(format(0,1),'unknown');assert.equal(format(12,2),'12 + unknown');assert.equal(format(0,0),'0');assert.equal(format(12,undefined),'12');
 });
} finally {await settled();globalThis.fetch=originals.fetch;for(const key of ['execFile','execFileSync','spawn'])childProcess[key]=originals[key];syncBuiltinESMExports();fixture.close();}
