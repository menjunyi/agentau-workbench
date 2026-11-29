import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { profileFixture } from './fixtures/profile-fixture.mjs';

const source = await profileFixture(), originalFetch = globalThis.fetch;
const key = '__emptyCompletionDesktopFixture';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=', 'base64');
const sha = value => createHash('sha256').update(value).digest('hex');
const literal = 'Harness 测试成功';
const instruction = 'Type "' + literal + '" into the neutral fixture, then observe the result.';
let inputs = 0, captures = 0, analyses = 0, currentCapture, queue = [], requests = [], semanticRequests = 0;
const toolCall = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const tools = (...calls) => ({ role: 'assistant', content: null, tool_calls: calls });
const finish = { status: 'completed_increment', summary: 'Synthetic increment verified', artifacts: [], checks: [], remaining: [] };
const envelope = (message, finishReason = message.tool_calls?.length ? 'tool_calls' : 'stop', usage = { input_tokens: 11, output_tokens: 3 }) => ({
  id: randomUUID(), choices: [{ finish_reason: finishReason, message }], usage,
});
const empty = () => envelope({ role: 'assistant', content: '', tool_calls: [] }, 'stop', { input_tokens: 17, output_tokens: 0 });
const response = (value, request) => {
  if (!request?.stream) return new Response(JSON.stringify(value), { status: 200 });
  const frame = { id: value.id, usage: value.usage, choices: value.choices.map((choice, index) => ({ index, finish_reason: choice.finish_reason,
    delta: { ...choice.message, ...(Array.isArray(choice.message.tool_calls) ? { tool_calls: choice.message.tool_calls.length ? choice.message.tool_calls.map((call, i) => ({ index: i, ...call })) : undefined } : {}) } })) };
  return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};
const config = path.join(source.engine, 'config.mjs');
fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace('export const DESKTOP_AVAILABLE = DESKTOP_CAPABILITY.available === true;', 'export const DESKTOP_AVAILABLE = true;'));
const controller = path.join(source.engine, 'desktop-controller.mjs');
fs.renameSync(controller, path.join(source.engine, 'fixture-real-desktop-controller.mjs'));
fs.writeFileSync(controller, `import {createDesktopController as actual} from './fixture-real-desktop-controller.mjs';
export function createDesktopController(options){const f=globalThis[${JSON.stringify(key)}];return actual({...options,capture:f.capture,analyse:f.analyse,action:f.action,authorize:f.authorize});}`);
globalThis[key] = {
  capture: async () => {
    captures++;
    currentCapture = { version: 1, captureID: randomUUID(), capturedAtUptimeMs: captures,
      image: { mimeType: 'image/png', sha256: sha(png), byteLength: png.length, pixelWidth: 1, pixelHeight: 1 },
      display: { id: 'primary', primary: true, bounds: { x: 0, y: 0, width: 100, height: 100 } },
      frontmost: { pid: 42, startedAtMs: 1, bundleID: null, window: { index: 0, role: 'AXWindow', label: 'Neutral', frame: { x: 0, y: 0, width: 100, height: 100 } } },
      targets: [{ id: 'ax-input', role: 'AXTextField', subrole: null, label: '', frame: { x: 10, y: 10, width: 50, height: 20 },
        path: { kind: 'focused', indices: [] }, enabled: true, protected: false, focused: true }] };
    return { imageBase64: png.toString('base64'), capture: structuredClone(currentCapture) };
  },
  analyse: async () => {
    analyses++;
    return envelope({ role: 'assistant', content: JSON.stringify({ version: 1, captureID: currentCapture.captureID,
      imageSHA256: currentCapture.image.sha256, displayID: 'primary', summary: 'Neutral fixture',
      targets: [{ targetID: 'ax-input', meaning: 'input' }], visionCandidates: [] }) }, 'stop', { input_tokens: 2, output_tokens: 1 });
  },
  authorize: async ({ plan }) => ({ request: plan, revoke() {} }),
  action: async request => { inputs++; assert.equal(request.text, literal); return { inputSubmitted: true }; },
};
globalThis.fetch = async (url, options) => {
  assert.equal(url, 'https://agentaus.com.au/api/v1/chat/completions');
  const request = JSON.parse(options.body);
  if (request.tools?.length === 1 && request.tools[0].function?.name === 'record_desktop_text_scope') {
    semanticRequests++;
    return response(envelope(tools(toolCall('literal-review', 'record_desktop_text_scope', { mode: 'direct_literal',
      spans: [{ sourceEventId: 1, startUTF16: instruction.indexOf(literal), endUTF16: instruction.indexOf(literal) + literal.length }] }))));
  }
  requests.push(request);
  const next = queue.shift(); assert.ok(next, 'unexpected extra primary call; real network is never used');
  const value = typeof next === 'function' ? await next(request, options) : next;
  return value instanceof Response ? value : response(value, request);
};
process.env.AGENTAUS_API_KEY = 'SYNTHETIC_NO_NETWORK';
const runtime = await source.import('runtime.mjs');
const model = await source.import('model.mjs');
async function settled(session) {
  for (let i = 0; i < 500; i++) {
    if (runtime.activeSessionCount() === 0) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('Fixture runtime did not settle: ' + session.status);
}
function start(responses, { maxSteps = 8, computer = false, message = 'Synthetic code task' } = {}) {
  requests = []; queue = [...responses];
  const session = runtime.createSession(); session.settings.maxSteps = maxSteps; session.computerEnabled = computer;
  runtime.start(session, message); return session;
}
const retries = session => session.events.filter(event => event.type === 'status' && event.detail.reason === 'empty_completion');

try {
  await test('typed empty-stop recovery preserves the real source-ref input and requests a real verification before completion', async () => {
    inputs = 0; captures = 0; analyses = 0; semanticRequests = 0;
    let session, actionJournalBeforeRetry;
    session = start([
      envelope(tools(toolCall('initial-observe', 'computer_observe', {}))),
      () => {
        const observed = session.journal['initial-observe'].result;
        return envelope(tools(toolCall('literal-input', 'computer_action', { action: 'type', observationID: observed.observationID,
          targetID: 'ax-input', text_ref: observed.textInputReview.literalTextRefs[0].id })));
      },
      () => { actionJournalBeforeRetry = structuredClone(session.journal['literal-input']); return empty(); },
      envelope(tools(toolCall('verify-observe', 'computer_observe', {}))),
      envelope(tools(toolCall('finish', 'finish_turn', finish))),
    ], { maxSteps: 5, computer: true, message: instruction });
    await settled(session);
    assert.equal(session.status, 'idle'); assert.equal(requests.length, 5); assert.equal(queue.length, 0);
    assert.equal(inputs, 1); assert.equal(captures, 2); assert.equal(analyses, 2); assert.equal(semanticRequests, 1);
    assert.equal(retries(session).length, 1); assert.equal(retries(session)[0].detail.nextStep, 4);
    assert.deepEqual(session.journal['literal-input'], actionJournalBeforeRetry);
    assert.equal(session.messages.filter(message => message.tool_call_id === 'literal-input').length, 1);
    assert.deepEqual(requests[2].messages.slice(1), requests[3].messages.slice(1), 'empty result does not replace or append executable context');
    assert.equal(session.desktopVerification.pending, false);
    assert.equal(session.usage.requests, 8, 'five primary + one semantic review + two image responses, including the empty primary');
    const emptyUsage = session.events.find(event => event.type === 'usage' && event.detail.usage.input_tokens === 17);
    assert.ok(emptyUsage); assert.equal(Object.hasOwn(emptyUsage.detail, 'sourceContext'), false);
    const diagnostics = fs.readdirSync(path.join(source.state, 'model-failures')).map(name => JSON.parse(fs.readFileSync(path.join(source.state, 'model-failures', name))));
    assert.ok(diagnostics.some(record => record.category === 'empty_completion'));
  });

  await test('two empty stops exhaust the one retry and maxSteps=1 never dispatches another round', async () => {
    let session = start([empty(), empty()], { maxSteps: 6 }); await settled(session);
    assert.equal(session.status, 'error'); assert.equal(requests.length, 2); assert.equal(retries(session).length, 1);
    assert.equal(session.usage.requests, 2); assert.equal(session.messages.filter(message => message.role === 'assistant').length, 0);
    session = start([empty()], { maxSteps: 1 }); await settled(session);
    assert.equal(session.status, 'error'); assert.equal(requests.length, 1); assert.equal(retries(session).length, 0);
  });

  await test('the retry is per run, including when another valid tool round separates empty responses', async () => {
    const session = start([empty(), envelope(tools(toolCall('write-once', 'write_file', { path: 'one.txt', content: 'saved once' }))), empty()], { maxSteps: 6 });
    await settled(session);
    assert.equal(session.status, 'error'); assert.equal(requests.length, 3); assert.equal(retries(session).length, 1);
    assert.equal(session.messages.filter(message => message.tool_call_id === 'write-once').length, 1);
    assert.equal(fs.readFileSync(path.join(source.workspace, 'one.txt'), 'utf8'), 'saved once');
  });

  await test('HTTP, filtered, length, unsupported content, explicit refusals and ambiguous empty envelopes are not retried', async () => {
    const failures = [
      () => new Response('{"error":"synthetic"}', { status: 503 }),
      () => envelope({ role: 'assistant', content: '' }, 'content_filter'),
      () => envelope({ role: 'assistant', content: '' }, 'length'),
      () => envelope({ role: 'assistant', content: { invalid: true } }),
      () => envelope({ role: 'assistant', content: '', refusal: 'Declined' }),
      () => envelope({ role: 'assistant', content: '', function_call: { name: 'legacy', arguments: '{}' } }),
      () => envelope({ role: 'tool', content: '' }),
      () => ({ choices: [empty().choices[0], empty().choices[0]], usage: {} }),
      () => ({ choices: [], usage: {} }),
      () => envelope({ role: 'assistant', content: '', tool_calls: {} }),
    ];
    for (const make of failures) {
      const session = start([make()], { maxSteps: 4 }); await settled(session);
      assert.equal(session.status, 'error'); assert.equal(requests.length, 1); assert.equal(retries(session).length, 0);
    }
  });

  await test('Stop after the visible retry status prevents the additional primary dispatch', async () => {
    let session;
    session = start([() => { setImmediate(() => runtime.stop(session)); return empty(); }], { maxSteps: 4 });
    await settled(session);
    assert.equal(session.status, 'stopped'); assert.equal(requests.length, 1); assert.equal(retries(session).length, 1);
    assert.equal(session.usage.requests, 1); assert.equal(session.messages.filter(message => message.role === 'tool').length, 0);
  });

  await test('an empty response cannot confirm source delivery; the valid next primary response can', async () => {
    fs.writeFileSync(path.join(source.workspace, 'source.txt'), 'Synthetic source evidence.\n');
    let session;
    session = start([
      envelope(tools(toolCall('read-source', 'read_file', { path: 'source.txt' }))),
      empty(),
      () => {
        assert.ok(session.readLedger.entries.length > 0);
        assert.ok(session.readLedger.entries.every(entry => !entry.everDelivered));
        return envelope(tools(toolCall('source-finish', 'finish_turn', finish)));
      },
    ], { maxSteps: 3 });
    await settled(session);
    assert.equal(session.status, 'idle'); assert.equal(requests.length, 3);
    assert.ok(session.readLedger.entries.some(entry => entry.everDelivered));
  });

  await test('model failures retain fixed typed categories rather than relying on message text', () => {
    assert.throws(() => model.validateMessage(empty()), error => error instanceof model.ModelResponseError && error.modelFailureCategory === 'empty_completion');
    assert.throws(() => model.validateMessage(envelope({ role: 'assistant', content: false })), error => error.modelFailureCategory === 'unsupported_content_type');
    assert.equal(new model.ModelResponseError('empty_completion arbitrary text', 'unknown').modelFailureCategory, 'invalid_completion');
  });
} finally {
  globalThis.fetch = originalFetch; delete globalThis[key]; source.close();
}
