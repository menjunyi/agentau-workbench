import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readCompletionStream,StreamCompletionError,safeStreamReceipt,COMPLETION_STREAM_LIMITS} from '../completion-stream.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
const metadata={id:'chatcmpl-fixture',model:'agentaus',created:123};
const choice=(delta={},finish_reason=null)=>({...metadata,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]});
const event=(value,nl='\n')=>Buffer.from('data: '+(typeof value==='string'?value:JSON.stringify(value))+nl+nl);
const wire=(...frames)=>Buffer.concat(frames);
const done=event('[DONE]');
function source(chunks,{eof=true,contentType='text/event-stream',status=200,cancelStalls=false}={}){
 let index=0;const stats={reads:0,cancels:0,acquires:0};
 const reader={async read(){stats.reads++;if(index<chunks.length)return{value:chunks[index++],done:false};if(eof)return{done:true};return new Promise(()=>{});},cancel(){stats.cancels++;return cancelStalls?new Promise(()=>{}):Promise.resolve();}};
 return{response:{status,headers:new Headers({'content-type':contentType}),body:{getReader:()=>{stats.acquires++;return reader;},cancel(){stats.cancels++;return cancelStalls?new Promise(()=>{}):Promise.resolve();}}},stats};
}
async function rejected(bytes,code,options={}){
 const s=source([bytes]);let error;try{await readCompletionStream(s.response,options);}catch(e){error=e;}
 assert(error instanceof StreamCompletionError);assert.equal(error.code,code);assert.equal(error.receipt.failureCode,code);assert.equal(error.receipt.complete,false);assert.equal(s.stats.cancels,1);return error;
}
const completeCall=(overrides={})=>({index:0,id:'call-fixture',type:'function',function:{name:'read_file',arguments:'{"path":"notes.txt","offset_utf16":0}'},...overrides});
await test('UTF8 text and CRLF framing survive one-byte delivery, comments and BOM without manufactured usage',async()=>{
 const bytes=wire(Buffer.from('\uFEFF: first comment\r\n\r\n'),event(choice({role:'assistant',content:'Hello café 🚀'},null),'\r\n'),event(choice({},'stop'),'\r\n'),event('[DONE]','\r\n'));
 const s=source(Array.from(bytes,b=>Uint8Array.of(b)));const result=await readCompletionStream(s.response);
 assert.equal(result.choices[0].message.content,'Hello café 🚀');assert.equal(result.choices[0].finish_reason,'stop');assert.equal(Object.hasOwn(result,'usage'),false);assert.equal(result.id,metadata.id);assert.equal(result.model,metadata.model);
 assert.equal(result.streamReceipt.format,'sse');assert.equal(result.streamReceipt.providerIdSHA256,hash(metadata.id));assert.equal(result.streamReceipt.doneSeen,true);assert.equal(result.streamReceipt.finishSeen,true);assert.equal(result.streamReceipt.bodyReadToEOF,false);assert.equal(result.streamReceipt.complete,true);assert.equal(result.streamReceipt.contentUnits,'Hello café 🚀'.length);assert.equal(s.stats.cancels,1);
});
await test('bareCR incremental framing and multiline data records parse with normalized complete content',async()=>{
 const lines=['data: {','data: "id":"chatcmpl-fixture", "model":"agentaus",','data: "choices":[{"index":0,"delta":{"content":"One"},"finish_reason":null}]}','',''];
 const bytes=wire(Buffer.from(lines.join('\r')),event(choice({content:' two'},null),'\r'),event(choice({},'stop'),'\r'),event('[DONE]','\r'));
 const s=source(Array.from(bytes,b=>Uint8Array.of(b)));const r=await readCompletionStream(s.response);assert.equal(r.choices[0].message.content,'One two');assert.equal(r.streamReceipt.complete,true);
});
await test('DONE is a terminal boundary without waiting for physical EOF or a hanging cancel',async()=>{
 const bytes=wire(event(choice({content:'Completed'})),event(choice({},'stop')),done,Buffer.from(': buffered trailing comment\n\n'));
 const s=source([bytes],{eof:false,cancelStalls:true});const r=await readCompletionStream(s.response);assert.equal(s.stats.reads,1);assert.equal(s.stats.cancels,1);assert.equal(r.streamReceipt.receivedBytes,bytes.length);assert.equal(r.streamReceipt.hashedBytes,bytes.length);assert.equal(r.streamReceipt.prefixSHA256,hash(bytes));assert.equal(r.streamReceipt.terminalBoundary,'done');assert.equal(r.streamReceipt.bodyReadToEOF,false);
});
await test('only a single complete catalogued tool call with complete object arguments can leave the decoder',async()=>{
 const call=completeCall();const bytes=wire(event(choice({tool_calls:[call]},'tool_calls')),done);const r=await readCompletionStream(source([bytes]).response,{toolNames:['read_file']});
 assert.deepEqual(r.choices[0].message,{role:'assistant',content:null,tool_calls:[{id:call.id,type:'function',function:call.function}]});assert.equal(r.streamReceipt.toolCallCount,1);assert.equal(r.choices[0].finish_reason,'tool_calls');assert.equal(Object.hasOwn(r,'usage'),false);
});
await test('provisional, fragmented, duplicate, unknown and multiple calls are refused before any output',async()=>{
 const cases=[
  [choice({tool_calls:[completeCall()]},null),'stream_tool_fragment'],
  [choice({tool_calls:[completeCall({function:{name:'read_file',arguments:'{"path":'}})]},'tool_calls'),'stream_tool_fragment'],
  [choice({tool_calls:[completeCall({function:{name:'other',arguments:'{}'}})]},'tool_calls'),'stream_tool_unknown'],
  [choice({tool_calls:[completeCall(),completeCall({id:'second',index:1})]},'tool_calls'),'stream_tool_invalid'],
  [choice({tool_calls:[completeCall({id:''})]},'tool_calls'),'stream_tool_invalid'],
  [choice({tool_calls:[completeCall({index:1})]},'tool_calls'),'stream_tool_invalid'],
  [choice({tool_calls:[completeCall({type:'other'})]},'tool_calls'),'stream_tool_invalid'],
  [choice({tool_calls:[completeCall({function:{name:'read_file',arguments:'[]'}})]},'tool_calls'),'stream_tool_invalid'],
  [choice({tool_calls:[completeCall({function:{name:'read_file',arguments:'null'}})]},'tool_calls'),'stream_tool_invalid'],
  [choice({},'tool_calls'),'stream_tool_finish'],
 ];
 for(const [frame,code]of cases)await rejected(wire(event(frame),done),code,{toolNames:['read_file']});
 await rejected(wire(event(choice({tool_calls:[completeCall()]},'tool_calls')),event(choice({tool_calls:[completeCall()]},'tool_calls')),done),'stream_after_finish',{toolNames:['read_file']});
});
await test('known usage/detail counters remain actual numbers, zero survives, unknown fields do not cross normalization',async()=>{
 const usage={input_tokens:0,output_tokens:3,prompt_tokens:0,completion_tokens:3,total_tokens:3,prompt_tokens_details:{cached_tokens:0,unknown:'private'},completion_tokens_details:{reasoning_tokens:2},unknown:'private'};
 const bytes=wire(event(choice({content:'Text'})),event(choice({},'stop')),event({...metadata,choices:[],usage}),done);const r=await readCompletionStream(source([bytes]).response);
 assert.deepEqual(r.usage,{input_tokens:0,output_tokens:3,prompt_tokens:0,completion_tokens:3,total_tokens:3,prompt_tokens_details:{cached_tokens:0},completion_tokens_details:{reasoning_tokens:2}});assert.equal(r.streamReceipt.usageSeen,true);assert(!JSON.stringify(r.usage).includes('private'));
});
await test('usage absence and null stay absent; invalid or conflicting supplied counters are refused',async()=>{
 const absent=await readCompletionStream(source([wire(event({...choice({content:'x'}),usage:null}),event(choice({},'stop')),done)]).response);assert.equal(Object.hasOwn(absent,'usage'),false);
 for(const usage of [{input_tokens:'1'},{output_tokens:-1},{total_tokens:Infinity},{prompt_tokens_details:{cached_tokens:-1}},[]])await rejected(wire(event({...choice({},'stop'),usage}),done),'stream_usage_invalid');
 const error=await rejected(wire(event(choice({},'stop')),event({choices:[],usage:{total_tokens:3}}),event({choices:[],usage:{total_tokens:4}}),done),'stream_usage_conflict');assert.deepEqual(error.reportedUsage,{total_tokens:3});
});
await test('reported usage and bounded metadata survive a later opaque provider error without raw error retention',async()=>{
 const secret='PRIVATE_PROVIDER_ERROR_TEXT';const bytes=wire(event(choice({content:'Partial content'})),event(choice({},'stop')),event({...metadata,choices:[],usage:{input_tokens:8,output_tokens:2,total_tokens:10}}),event({error:{message:secret,code:secret}}),done);
 const e=await rejected(bytes,'stream_provider_error');assert.deepEqual(e.reportedUsage,{input_tokens:8,output_tokens:2,total_tokens:10});assert.deepEqual(e.responseMetadata,metadata);assert.equal(e.receipt.finishSeen,true);assert.equal(e.receipt.doneSeen,false);assert(!JSON.stringify(e).includes(secret));assert(!e.message.includes(secret));assert(!JSON.stringify(e.receipt).includes('Partial content'));
});
await test('EOF without DONE, missing finish and unterminated DONE never release an envelope',async()=>{
 const noDone=await rejected(wire(event(choice({content:'partial'})),event(choice({},'stop'))),'stream_done_missing');assert.equal(noDone.category,'truncated_completion');assert.equal(noDone.receipt.bodyReadToEOF,true);assert.equal(noDone.receipt.terminalBoundary,'eof');
 await rejected(wire(event(choice({content:'partial'})),done),'stream_finish_missing');
 await rejected(wire(event(choice({},'stop')),Buffer.from('data: [DONE]')),'stream_done_missing');
});
await test('length, filtering, unknown finish and extra choices are closed failures',async()=>{
 for(const [reason,code,category] of [['length','stream_length','truncated_completion'],['content_filter','stream_filtered','filtered_completion'],['unknown','stream_finish_unsupported','invalid_completion']]){const e=await rejected(wire(event(choice({content:'partial'},reason)),done),code);assert.equal(e.category,category);}
 await rejected(event({...metadata,choices:[{index:0,delta:{}},{index:1,delta:{}}]}),'stream_choice_invalid');
 await rejected(event({...metadata,choices:[{index:1,delta:{}}]}),'stream_choice_invalid');
 await rejected(event(choice({reasoning_content:'not documented'})),'stream_delta_invalid');
});
await test('malformedJSON, invalid UTF8 and unsupported frame/role structures never leak provider text',async()=>{
 await rejected(Buffer.from('data: {"private":"unclosed\n\n'),'stream_json_invalid');
 await rejected(Buffer.from([100,97,116,97,58,32,255,10,10]),'stream_utf8_invalid');
 await rejected(event([]),'stream_envelope_invalid');await rejected(event(choice({role:'user'})),'stream_delta_invalid');await rejected(event(choice({content:[]})),'stream_delta_invalid');
 await rejected(Buffer.from('event: error\ndata: {"private":"body"}\n\n'),'stream_provider_error');
});
await test('id/model metadata stay consistent and all metadata use bounded primitive values',async()=>{
 for(const change of [{id:'changed'},{model:'changed'}])await rejected(wire(event(choice({content:'a'})),event({...choice({},'stop'),...change}),done),'stream_metadata_conflict');
 for(const change of [{id:'x'.repeat(201)},{model:{secret:'x'}},{created:-1}])await rejected(wire(event({...choice({},'stop'),...change}),done),'stream_metadata_invalid');
});
await test('documented changing created timestamps are valid and normalization retains the first reported value',async()=>{
 const bytes=wire(event({...choice({content:'Hello'}),created:1757930000}),event({...choice({},'stop'),created:1757930001}),event({...metadata,created:1757930005,choices:[],usage:{input_tokens:4,output_tokens:1,total_tokens:5}}),done);
 const r=await readCompletionStream(source([bytes]).response);assert.equal(r.created,1757930000);assert.equal(r.choices[0].message.content,'Hello');assert.equal(r.streamReceipt.format,'sse');assert.equal(r.streamReceipt.complete,true);
});
await test('already buffered data after DONE is rejected, while whitespace/comments are allowed',async()=>{
 const prefix=wire(event(choice({content:'ready'})),event(choice({},'stop')),done);
 for(const tail of [event(choice({content:'extra'})),done,Buffer.from('data'),Buffer.from('unexpected'),Buffer.from([255])])await rejected(wire(prefix,tail),tail[0]===255?'stream_utf8_invalid':'stream_trailing_data');
 const r=await readCompletionStream(source([wire(prefix,Buffer.from(' \t\n: allowed comment'))]).response);assert.equal(r.streamReceipt.complete,true);
});
await test('4MiB body,256KiB event and8192-record bounds fail without retaining raw frames',async()=>{
 const total=await rejected(Buffer.alloc(COMPLETION_STREAM_LIMITS.totalBytes+1,65),'stream_total_limit');assert.equal(total.receipt.receivedBytes,COMPLETION_STREAM_LIMITS.totalBytes+1);assert.equal(total.receipt.hashedBytes,COMPLETION_STREAM_LIMITS.totalBytes);assert.equal(total.receipt.prefixSHA256,hash(Buffer.alloc(COMPLETION_STREAM_LIMITS.totalBytes,65)));
 await rejected(Buffer.alloc(COMPLETION_STREAM_LIMITS.eventBytes+1,65),'stream_event_limit');
 const frames=await rejected(Buffer.from('\n'.repeat(COMPLETION_STREAM_LIMITS.frames+1)),'stream_frame_limit');assert.equal(frames.receipt.frameCount,8193);
});
await test('abort before pulling reads nothing; abort of a stuck source cancels once without awaiting its cancel',async()=>{
 const pre=new AbortController();pre.abort('PRIVATE_ABORT_REASON');const initial=source([],{eof:false,cancelStalls:true});let e;try{await readCompletionStream(initial.response,{signal:pre.signal});}catch(error){e=error;}assert.equal(e.code,'stream_aborted');assert.equal(initial.stats.reads,0);assert.equal(initial.stats.acquires,0);assert.equal(initial.stats.cancels,1);assert.equal(e.receipt.receivedBytes,0);assert(!e.message.includes('PRIVATE_ABORT_REASON'));
 const ctl=new AbortController();const stalled=source([],{eof:false,cancelStalls:true});const pending=readCompletionStream(stalled.response,{signal:ctl.signal});await new Promise(r=>setImmediate(r));ctl.abort(Error('PRIVATE_STALLED_ABORT'));await assert.rejects(pending,error=>error instanceof StreamCompletionError&&error.code==='stream_aborted'&&error.receipt.terminalBoundary==='aborted');assert.equal(stalled.stats.reads,1);assert.equal(stalled.stats.cancels,1);
});
await test('reader failures and wrong content types/chunks are sanitized and do not retry',async()=>{
 const broken={status:200,headers:new Headers({'content-type':'text/event-stream'}),body:{getReader:()=>({read:()=>Promise.reject(Error('PRIVATE_READ_ERROR')),cancel:()=>Promise.resolve()})}};await assert.rejects(readCompletionStream(broken),e=>e.code==='stream_read_failed'&&!e.message.includes('PRIVATE_READ_ERROR'));
 for(const value of ['wrong',new Uint8Array(0)]){const s=source([value]);await assert.rejects(readCompletionStream(s.response),e=>e.code==='stream_body_chunk');assert.equal(s.stats.reads,1);assert.equal(s.stats.cancels,1);}
 for(const [contentType,format] of [['application/json','json'],['application/problem+json','json'],['text/plain','unknown']]){const s=source([],{contentType,cancelStalls:true});await assert.rejects(readCompletionStream(s.response),e=>e.category==='unsupported_content_type'&&e.receipt.format===format&&e.receipt.receivedBytes===0&&e.receipt.complete===false);assert.equal(s.stats.reads,0);assert.equal(s.stats.acquires,0);assert.equal(s.stats.cancels,1);}
 const status=source([],{status:503,cancelStalls:true});await assert.rejects(readCompletionStream(status.response),e=>e.code==='stream_http_status');assert.equal(status.stats.reads,0);assert.equal(status.stats.acquires,0);assert.equal(status.stats.cancels,1);
});
await test('safe receipt projection never copies arbitrary keys, strings, nesting or getters',()=>{
 let getters=0;const hostile={receivedBytes:12,hashedBytes:8,frameCount:2,doneSeen:true,finishSeen:false,bodyReadToEOF:false,complete:false,dispatchAttempted:false,prefixSHA256:'a'.repeat(64),finishReason:'stop',terminalBoundary:'done',format:'sse',failureCode:'PRIVATE_CODE',content:'PRIVATE',id:'PRIVATE',error:{message:'PRIVATE'},toolCallCount:'PRIVATE',extra:'PRIVATE'};Object.defineProperty(hostile,'contentUnits',{get(){getters++;throw Error('PRIVATE_GETTER');}});
 const safe=safeStreamReceipt(hostile);assert.equal(getters,0);assert.equal(safe.format,'sse');assert.equal(safe.dispatchAttempted,false);assert.equal(safe.receivedBytes,12);assert.equal(safe.prefixSHA256,'a'.repeat(64));assert(!JSON.stringify(safe).includes('PRIVATE'));assert.equal(Object.hasOwn(safe,'contentUnits'),false);assert.equal(Object.hasOwn(safe,'id'),false);assert.equal(Object.hasOwn(safe,'failureCode'),false);assert.equal(safeStreamReceipt({...hostile,failureCode:'stream_aborted'}).failureCode,'stream_aborted');
 const unknown=new StreamCompletionError('PRIVATE_CODE',hostile,undefined,{id:'known',created:1,content:'PRIVATE'});assert.equal(unknown.code,'stream_invalid_completion');assert(!unknown.message.includes('PRIVATE'));assert.deepEqual(unknown.responseMetadata,{id:'known',created:1});
});
