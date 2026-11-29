import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { profileFixture } from './fixtures/profile-fixture.mjs';

const base = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hash = value => createHash('sha256').update(value).digest('hex');
const expectedRuntime = '71897c8abc6a54c42027b37845bc8e5ac0b8eab7ca3eed73dfa8a0afea30ccab';
assert.equal(hash(fs.readFileSync(path.join(base, 'runtime.mjs'))), expectedRuntime);
const originals = { fetch: globalThis.fetch, execFile: childProcess.execFile, execFileSync: childProcess.execFileSync, spawn: childProcess.spawn };
for (const key of ['execFile', 'execFileSync', 'spawn']) childProcess[key] = () => { throw Error('No VM, helper or arbitrary subprocess in this fixture'); };
syncBuiltinESMExports();
const fixture = await profileFixture({ prefix: 'required-primary-' });
assert.equal(hash(fs.readFileSync(path.join(fixture.engine, 'runtime.mjs'))), expectedRuntime, 'the actual candidate runtime reaches the controller unchanged');
const priorKey = process.env.AGENTAUS_API_KEY;
process.env.AGENTAUS_API_KEY = 'SYNTHETIC_REQUIRED_PRIMARY_KEY';
let queue = [], calls = [], serial = 0;
globalThis.fetch = async (url, options) => {
  assert.equal(url, 'https://agentaus.com.au/api/v1/chat/completions');
  const next = queue.shift(); assert.ok(next, 'No unmocked provider call or automatic repeat');
  calls.push({ url, options, payload: JSON.parse(options.body) });
  return typeof next === 'function' ? next(options) : next;
};
const runtime = await fixture.import('runtime.mjs');
const model = await fixture.import('model.mjs');
const tools = await fixture.import('tools.mjs');
const originalSchemas = [...tools.schemas];
const metadata = await fixture.import('model-diagnostics.mjs');
const frame = (delta, finish = null) => ({ id: 'synthetic-required-response', model: 'agentaus', choices: [{ index: 0, delta, finish_reason: finish }] });
const tool = (name, args, id = 'synthetic-call-' + (++serial)) => frame({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls');
const finish = () => tool('finish_turn', { status: 'completed_increment', summary: 'Synthetic required-primary fixture completed', checks: [], artifacts: [], remaining: [] });
function sse(events, { hold = false } = {}) {
  return new Response(new ReadableStream({ start(controller) {
    for (const event of events) controller.enqueue(Buffer.from('data: ' + (typeof event === 'string' ? event : JSON.stringify(event)) + '\n\n'));
    if (!hold) controller.close();
  } }), { headers: { 'content-type': 'text/event-stream' } });
}
async function settled() {
  for (let i = 0; i < 500; i++) {
    if (runtime.activeSessionCount() === 0) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw Error('Synthetic controller did not settle');
}
function freshSession() {
  const s = runtime.createSession(); s.settings = { maxTokens: 512, effort: 'none', maxSteps: 1 }; return s;
}
async function accepted(s, response = sse([finish(), '[DONE]'])) {
  queue = [response]; const count = calls.length;
  runtime.start(s, 'Complete one synthetic bounded controller step.'); await settled();
  assert.equal(calls.length, count + 1); assert.equal(queue.length, 0); return calls.at(-1);
}
function restoreSchemas() { tools.schemas.splice(0, tools.schemas.length, ...originalSchemas); }
try {
  await test('tool-capable primary sends required with finish_turn available and preserves explicit completion', async () => {
    const s = freshSession(), call = await accepted(s);
    assert.equal(call.payload.tool_choice, 'required');
    assert.ok(call.payload.tools.some(t => t.type === 'function' && t.function.name === 'finish_turn'));
    assert.equal(call.payload.parallel_tool_calls, false); assert.equal(call.payload.stream, true);
    assert.equal(call.payload.max_completion_tokens, 512); assert.equal(call.payload.reasoning_effort, 'none');
    assert.equal(call.options.headers.Accept, '*/*'); assert.equal(call.options.redirect, 'error');
    assert.equal(s.status, 'idle'); assert.equal(s.events.filter(e => e.type === 'completion').length, 1);
    assert.equal(s.events.filter(e => e.type === 'tool_start').at(-1).detail.name, 'finish_turn');
    const receipt = metadata.requestReceipt(call.payload, { wireBody: call.options.body });
    assert.equal(receipt.settings.tool_choice, 'required'); assert.equal(receipt.requestBodySHA256, hash(call.options.body));
  });
  await test('actual compaction preview and source budget agree with the required wire and source attestation', async () => {
    const s = freshSession(); s.lastPromptTokens = 70001;
    const call = await accepted(s);
    assert.equal(s.status, 'idle');
    const compaction = s.events.find(e => e.type === 'compaction'); assert.ok(compaction);
    assert.equal(compaction.detail.summaryModelRequestDispatched, false);
    const budget = compaction.detail.fullPrimaryRequestBudget;
    assert.equal(budget.utf8Bytes, Buffer.byteLength(call.options.body)); assert.equal(budget.utf16Units, call.options.body.length);
    assert.equal(budget.requestMessagesSHA256, hash(JSON.stringify(call.payload.messages)));
    const waiting = s.events.find(e => e.type === 'status' && e.detail.modelRequestMessagesSHA256);
    assert.equal(waiting.detail.modelRequestMessagesSHA256, hash(JSON.stringify(call.payload.messages)));
    const expectedOverhead = Buffer.byteLength(JSON.stringify({ model: 'agentaus.v1', tools: call.payload.tools, tool_choice: 'required', parallel_tool_calls: false, max_completion_tokens: 512, reasoning_effort: 'none', stream: true, system_prompt_overwrite: true })) + 256;
    assert.equal(waiting.detail.sourceContext.budget.requestOverheadBytes, expectedOverhead);
    assert.ok(budget.utf8Bytes <= budget.maxUTF8Bytes);
  });
  await test('no-tool primary retains none and no parallel flag without dispatching a local tool', async () => {
    tools.schemas.splice(0);
    try {
      const s = freshSession(), call = await accepted(s, sse([frame({ role: 'assistant', content: 'Synthetic no-tool response' }, 'stop'), '[DONE]']));
      assert.equal(call.payload.tool_choice, 'none'); assert.deepEqual(call.payload.tools, []);
      assert.equal(call.payload.parallel_tool_calls, undefined); assert.equal(s.status, 'incomplete');
      assert.equal(s.events.filter(e => e.type === 'tool_start').length, 0); assert.equal(Object.keys(s.journal).length, 0);
    } finally { restoreSchemas(); }
  });
  await test('nonprimary wrapper defaults remain auto with tools and none without tools', async () => {
    for (const catalog of [[originalSchemas.find(s => s.function.name === 'finish_turn')], []]) {
      queue = [new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Synthetic nonprimary content' } }] }), { headers: { 'content-type': 'application/json' } })];
      const result = await model.completion([], { tools: catalog, maxTokens: 128 });
      assert.equal(result.choices[0].message.content, 'Synthetic nonprimary content');
      const call = calls.at(-1); assert.equal(call.payload.tool_choice, catalog.length ? 'auto' : 'none');
      assert.equal(call.payload.stream, false); assert.equal(call.payload.parallel_tool_calls, catalog.length ? false : undefined);
    }
  });
  await test('a tool-capable primary catalog missing finish_turn refuses before a provider request', async () => {
    tools.schemas.splice(0, tools.schemas.length, ...originalSchemas.filter(s => s.function.name !== 'finish_turn'));
    try {
      const before = calls.length, s = freshSession(); queue = [];
      runtime.start(s, 'Synthetic invalid primary catalog.'); await settled();
      assert.equal(calls.length, before); assert.equal(s.status, 'error'); assert.match(s.error, /catalog must include finish_turn/);
      assert.equal(s.events.filter(e => e.type === 'tool_start').length, 0); assert.equal(s.usage.requests, 0);
    } finally { restoreSchemas(); }
  });
  await test('a provisional complete-looking required tool without DONE releases no local action', async () => {
    const s = freshSession(), before = calls.length; queue = [sse([tool('write_file', { path: 'must-not-exist.txt', content: 'Synthetic rejected write' })])];
    runtime.start(s, 'Do not dispatch incomplete provider output.'); await settled();
    assert.equal(calls.length, before + 1); assert.equal(s.status, 'error'); assert.equal(s.usage.failedStreamResponses, 1);
    assert.equal(s.events.filter(e => e.type === 'tool_start').length, 0); assert.equal(Object.keys(s.journal).length, 0);
    assert.equal(fs.existsSync(path.join(fixture.workspace, 'must-not-exist.txt')), false);
  });
  await test('HTTP and provider errors keep one request per turn and no fallback or tool release', async () => {
    for (const response of [new Response('Synthetic HTTP failure', { status: 503 }), sse([{ error: { message: 'Synthetic provider failure' } }, '[DONE]'])]) {
      const s = freshSession(), before = calls.length; queue = [response];
      runtime.start(s, 'Preserve the failed request outcome.'); await settled();
      assert.equal(calls.length, before + 1); assert.equal(s.status, 'error'); assert.equal(queue.length, 0);
      assert.equal(s.events.filter(e => e.type === 'tool_start').length, 0); assert.equal(Object.keys(s.journal).length, 0);
    }
  });
  await test('Stop before terminal required output still prevents tool execution', async () => {
    let seen; const ready = new Promise(resolve => { seen = resolve; });
    const s = freshSession(), before = calls.length;
    queue = [() => { seen(); return sse([tool('write_file', { path: 'must-not-exist.txt', content: 'Synthetic stopped write' })], { hold: true }); }];
    runtime.start(s, 'Stop before any terminal stream.'); await ready; runtime.stop(s); await settled();
    assert.equal(calls.length, before + 1); assert.equal(s.status, 'stopped'); assert.equal(Object.keys(s.journal).length, 0);
    assert.equal(fs.existsSync(path.join(fixture.workspace, 'must-not-exist.txt')), false);
  });
} finally {
  await settled(); restoreSchemas(); globalThis.fetch = originals.fetch;
  for (const key of ['execFile', 'execFileSync', 'spawn']) childProcess[key] = originals[key]; syncBuiltinESMExports();
  if (priorKey === undefined) delete process.env.AGENTAUS_API_KEY; else process.env.AGENTAUS_API_KEY = priorKey;
  fixture.close();
}
