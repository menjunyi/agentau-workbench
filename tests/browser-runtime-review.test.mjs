import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { profileFixture } from './fixtures/profile-fixture.mjs';

await test('actual primary runtime exposes explicit browser tools without native control or unowned input', async () => {
  const originals = {};
  for (const key of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    originals[key] = childProcess[key]; childProcess[key] = () => { throw Error('No browser, VM, helper or subprocess in runtime fixture'); };
  }
  syncBuiltinESMExports();
  const fixture = await profileFixture({ prefix: 'browser-runtime-' });
  const priorKey = process.env.AGENTAUS_API_KEY, priorFetch = globalThis.fetch;
  process.env.AGENTAUS_API_KEY = 'SYNTHETIC_BROWSER_RUNTIME_KEY';
  const wire = [];
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'https://agentaus.com.au/api/v1/chat/completions');
    const payload = JSON.parse(options.body); wire.push(payload); assert.ok(wire.length <= 2);
    const fn = wire.length === 1 ? { name: 'browser_observe', arguments: '{}' } : { name: 'finish_turn', arguments: JSON.stringify({ status: 'completed_increment', summary: 'Synthetic unavailable browser handled', checks: [], artifacts: [], remaining: [] }) };
    const frame = { id: 'synthetic-browser-runtime', choices: [{ index: 0, finish_reason: 'tool_calls', delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'synthetic-' + wire.length, type: 'function', function: fn }] } }] };
    return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const runtime = await fixture.import('runtime.mjs'), tools = await fixture.import('tools.mjs');
    const s = runtime.createSession(); assert.equal(s.browserEnabled, false); assert.equal(s.computerEnabled, false);
    s.browserEnabled = true; s.settings = { effort: 'none', maxTokens: 512, maxSteps: 2 };
    runtime.start(s, 'Use only the synthetic unavailable browser boundary.');
    for (let i = 0; runtime.activeSessionCount() && i < 500; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(runtime.activeSessionCount(), 0); assert.equal(s.status, 'idle'); assert.equal(s.computerEnabled, false); assert.equal(wire.length, 2);
    assert.equal(wire[0].tool_choice, 'required'); assert.equal(wire[0].parallel_tool_calls, false);
    assert.ok(wire[0].tools.some(tool => tool.function?.name === 'browser_open'));
    assert.ok(wire[0].tools.some(tool => tool.function?.name === 'browser_observe'));
    assert.ok(wire[0].messages[0].content.includes('Isolated preview browser enabled'));
    const result = s.events.find(event => event.type === 'tool_result' && event.detail.name === 'browser_observe');
    assert.match(result.detail.result.error, /Open the selected owned preview/);
    assert.equal(tools.isolatedBrowserState().open, false); assert.equal(tools.isolatedBrowserMaintenanceReady(), true);
    assert.equal(runtime.view(s).browserEnabled, true);
  } finally {
    globalThis.fetch = priorFetch;
    if (priorKey === undefined) delete process.env.AGENTAUS_API_KEY; else process.env.AGENTAUS_API_KEY = priorKey;
    fixture.close();
    for (const [key, value] of Object.entries(originals)) childProcess[key] = value; syncBuiltinESMExports();
  }
});
