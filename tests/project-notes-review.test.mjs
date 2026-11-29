import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { profileFixture } from './fixtures/profile-fixture.mjs';
import { projectNotesState, projectNotesSchemas, projectNotesSetting, projectNotesGuidance } from '../project-notes.mjs';
import { sessionSummary } from '../event-pages.mjs';
import { shellSetting, shellState } from '../shell-capability.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const originals = Object.fromEntries(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork'].map(name => [name, childProcess[name]]));
let childCalls = 0;
for (const name of Object.keys(originals)) childProcess[name] = () => { childCalls++; throw Error('No subprocess, browser, VM or helper in this fixture'); };
syncBuiltinESMExports();
const fixture = await profileFixture({ prefix: 'project-notes-' });
const oldFetch = globalThis.fetch, oldKey = process.env.AGENTAUS_API_KEY;
process.env.AGENTAUS_API_KEY = 'SYNTHETIC_NOTES_KEY';
await fixture.import('config.mjs');
const historical = [undefined, null, '', 0, 'true'];
const historicalBytes = new Map();
for (const [i, value] of historical.entries()) {
  const s = { id: 'historical-' + i, title: 'Retained', status: 'idle', messages: [], events: [], journal: {}, loadedSkills: [], settings: { effort: 'none', maxTokens: 512, maxSteps: 1 }, usage: {} };
  if (i) s.projectNotesEnabled = value;
  const bytes = JSON.stringify(s); historicalBytes.set(s.id, bytes);
  fs.writeFileSync(path.join(fixture.state, 'sessions', s.id + '.json'), bytes);
}
const runtime = await fixture.import('runtime.mjs'), tools = await fixture.import('tools.mjs');
const { withWorkspaceMutation } = await fixture.import('workspace-mutations.mjs');
const note = path.join(fixture.workspace, '.agentau-progress.md');
const beforeNote = () => { const st = fs.statSync(note, { bigint: true }); return { bytes: fs.readFileSync(note), inode: st.ino, mtime: st.mtimeNs, ctime: st.ctimeNs }; };
let responses = [], wire = [];
globalThis.fetch = async (url, options) => {
  assert.equal(url, 'https://agentaus.com.au/api/v1/chat/completions');
  const next = responses.shift(); assert.ok(next, 'No unmocked request or automatic replay');
  wire.push({ payload: JSON.parse(options.body), body: options.body }); return typeof next === "function" ? next() : next;
};
let serial = 0;
function response(name = 'finish_turn', args = { status: 'completed_increment', summary: 'Synthetic bounded check', checks: [], artifacts: [], remaining: [] }) {
  const frame = { id: 'synthetic-notes', choices: [{ index: 0, finish_reason: 'tool_calls', delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'notes-call-' + (++serial), type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] };
  return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
}
async function run(s, queue) {
  responses = queue; const start = wire.length;
  runtime.start(s, 'A complete focused synthetic assignment.');
  for (let i = 0; runtime.activeSessionCount() && i < 1000; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(runtime.activeSessionCount(), 0); assert.equal(responses.length, 0);
  return wire.slice(start);
}
const fresh = () => { const s = runtime.createSession(); s.settings = { effort: 'none', maxTokens: 512, maxSteps: 2 }; return s; };
try {
  await test('Only an own explicit boolean true enables notes; raw missing and unsupported history remains intact', () => {
    const inherited = Object.create({ projectNotesEnabled: true });
    assert.deepEqual(projectNotesState(inherited), { state: 'unset', enabled: false });
    for (const [id, bytes] of historicalBytes) {
      const s = runtime.sessions.get(id), raw = JSON.parse(bytes);
      assert.equal(projectNotesState(s).enabled, false);
      assert.equal(projectNotesState(s).state, Object.hasOwn(raw, 'projectNotesEnabled') ? 'unsupported' : 'unset');
      assert.equal(fs.readFileSync(path.join(fixture.state, 'sessions', id + '.json'), 'utf8'), bytes);
      assert.equal(Object.hasOwn(s, 'projectNotesEnabled'), Object.hasOwn(raw, 'projectNotesEnabled'));
      assert.deepEqual(s.projectNotesEnabled, raw.projectNotesEnabled);
      assert.deepEqual(runtime.view(s).projectNotes, projectNotesState(s));
      assert.deepEqual(sessionSummary(s).projectNotes, projectNotesState(s));
    }
    assert.deepEqual(projectNotesState({ projectNotesEnabled: false }), { state: 'off', enabled: false });
    assert.deepEqual(projectNotesState({ projectNotesEnabled: true }), { state: 'on', enabled: true });
    assert.equal(fresh().projectNotesEnabled, false);
  });
  await test('The actual settings handler requires an explicit boolean and omission never rewrites history', async () => {
    const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
    const start = server.indexOf('      const b = await body(req),', server.indexOf('url.pathname === "/api/settings"'));
    const end = server.indexOf('\n    }\n    if (req.method', start);
    assert.ok(start > 0 && end > start);
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const handle = new AsyncFunction('req', 'res', 'body', 'session', 'projectNotesSetting', 'projectNotesState', 'shellSetting', 'shellState', 'save', 'event', 'json', 'view', 'listSkills', 'invalidateComputerSession', 'closeIsolatedBrowser', 'fs', server.slice(start, end));
    const s = fresh(); s.projectNotesEnabled = ''; const old = JSON.stringify(s); let saves = 0;
    const invoke = b => handle({}, {}, async () => b, () => s, projectNotesSetting, projectNotesState, shellSetting, shellState, () => saves++, () => {}, (_r, _status, value) => value, runtime.view, () => [], () => { throw Error('No native action'); }, () => { throw Error('No browser action'); }, fs);
    for (const value of [null, 0, '', 'true', {}, []]) {
      await assert.rejects(() => invoke({ projectNotesEnabled: value, maxTokens: 2048 }), error => error.code === 'PROJECT_NOTES_SETTING_INVALID');
      assert.equal(JSON.stringify(s), old); assert.equal(saves, 0);
    }
    await invoke({ maxTokens: 1024 }); assert.equal(s.projectNotesEnabled, '');
    await invoke({ projectNotesEnabled: true }); assert.equal(s.projectNotesEnabled, true);
    await invoke({ projectNotesEnabled: false }); assert.equal(s.projectNotesEnabled, false);
    s.status = 'running'; await assert.rejects(() => invoke({ projectNotesEnabled: true }), /Stop the session/); assert.equal(s.projectNotesEnabled, false);
  });
  await test('Direct named-tool execution and all three host note mutators refuse before any write while disabled', async () => {
    fs.writeFileSync(note, 'Original shared note\n'); const before = beforeNote();
    for (const s of [{}, { projectNotesEnabled: false }, { projectNotesEnabled: 'true' }]) {
      await assert.rejects(() => tools.execute('record_progress', { content: 'Denied' }, { session: s }), error => error.code === 'PROJECT_NOTES_DISABLED');
      for (const name of ['write_file', 'edit_file', 'replace_lines']) {
        for (const target of ['.agentau-progress.md', './.agentau-progress.md', 'sub/../.agentau-progress.md', note]) {
          await assert.rejects(() => tools.execute(name, { path: target, content: 'Denied', old_string: 'Original', new_string: 'Denied', start_line: 1, end_line: 1, replacement_lines: ['Denied'], expected_sha256: hash(before.bytes) }, { session: s }), error => error.code === 'PROJECT_NOTES_DISABLED');
          assert.deepEqual(beforeNote(), before);
        }
      }
    }
    const ordinary = await tools.execute('write_file', { path: 'assigned.txt', content: 'Still permitted' }, { session: {} });
    assert.equal(ordinary.sha256, hash('Still permitted'));
  });
  await test('Explicit opt-in permits the shared note; revocation is rechecked after the real workspace queue', async () => {
    const s = { projectNotesEnabled: true };
    const saved = await tools.execute('record_progress', { content: 'Explicitly permitted\n' }, { session: s });
    assert.equal(saved.sha256, hash(fs.readFileSync(note)));
    let release, entered; const ready = new Promise(resolve => { entered = resolve; });
    const blocker = withWorkspaceMutation(() => { entered(); return new Promise(resolve => { release = resolve; }); });
    await ready; const before = beforeNote();
    const pending = tools.execute('write_file', { path: '.agentau-progress.md', content: 'Revoked queued write' }, { session: s });
    s.projectNotesEnabled = false; release(); await blocker;
    await assert.rejects(pending, error => error.code === 'PROJECT_NOTES_DISABLED'); assert.deepEqual(beforeNote(), before);
  });
  await test('Actual default primary payload omits only record_progress and retains required finish, budgets and factual guidance', async () => {
    const s = fresh(); s.lastPromptTokens = 70001; const [call] = await run(s, [response()]);
    const names = call.payload.tools.map(schema => schema.function.name);
    assert.equal(names.includes('record_progress'), false); assert.ok(names.includes('finish_turn'));
    assert.deepEqual(names, tools.schemas.filter(schema => schema.function.name !== 'record_progress').map(schema => schema.function.name));
    assert.equal(call.payload.tool_choice, 'required'); assert.equal(call.payload.parallel_tool_calls, false);
    assert.match(call.payload.messages[0].content, /Shared project-note recording is disabled/);
    assert.match(call.payload.messages[0].content, /Do not work around this setting/);
    assert.doesNotMatch(call.payload.messages[0].content, /Reserve time within this limit to save progress/);
    const budget = s.events.find(e => e.type === 'compaction').detail.fullPrimaryRequestBudget;
    assert.equal(budget.utf8Bytes, Buffer.byteLength(call.body));
    const waiting = s.events.find(e => e.detail?.sourceContext?.budget);
    const overhead = Buffer.byteLength(JSON.stringify({ model: 'agentaus.v1', tools: call.payload.tools, tool_choice: 'required', parallel_tool_calls: false, max_completion_tokens: 512, reasoning_effort: 'none', stream: true, system_prompt_overwrite: true })) + 256;
    assert.equal(waiting.detail.sourceContext.budget.requestOverheadBytes, overhead);
    assert.equal(s.status, 'idle'); assert.deepEqual(projectNotesSchemas(s, tools.schemas), call.payload.tools);
  });
  await test('An unadvertised returned record_progress fails closed without local dispatch or note mutation', async () => {
    const s = fresh(), before = beforeNote();
    await run(s, [response('record_progress', { content: 'Not authorized' })]);
    assert.equal(s.status, 'error'); assert.equal(s.events.filter(e => e.type === 'tool_start').length, 0);
    assert.deepEqual(beforeNote(), before); assert.equal(s.projectNotesEnabled, false);
  });
  await test('Actual opted-in primary advertises and executes notes, then explicit finish without changing the flag', async () => {
    const s = fresh(); s.projectNotesEnabled = true;
    const calls = await run(s, [response('record_progress', { content: 'Authorized synthetic note' }), response()]);
    assert.equal(calls.length, 2); assert.ok(calls.every(call => call.payload.tools.some(schema => schema.function.name === 'record_progress')));
    assert.equal(fs.readFileSync(note, 'utf8'), 'Authorized synthetic note'); assert.equal(s.status, 'idle');
    assert.equal(s.projectNotesEnabled, true); assert.match(projectNotesGuidance(s), /only when the actual assignment permits/);
  });
  await test('Revocation during an in-flight response denies the action and the next round uses one matching disabled catalog', async () => {
    const s = fresh(); s.projectNotesEnabled = true; const before = beforeNote();
    const calls = await run(s, [() => { s.projectNotesEnabled = false; return response('record_progress', { content: 'Revoked before execution' }); }, response()]);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].payload.tools.some(schema => schema.function.name === 'record_progress'), true);
    assert.equal(calls[1].payload.tools.some(schema => schema.function.name === 'record_progress'), false);
    assert.equal(s.status, 'idle'); assert.deepEqual(beforeNote(), before);
    const denied = s.events.find(e => e.type === 'tool_result' && e.detail.name === 'record_progress');
    assert.match(denied.detail.result.error, /recording is disabled/);
    const waits = s.events.filter(e => e.type === 'status' && e.detail?.modelRequestMessagesSHA256 && e.detail?.sourceContext?.budget);
    assert.equal(waits.length, 2);
    for (const [i, call] of calls.entries()) {
      const overhead = Buffer.byteLength(JSON.stringify({ model: 'agentaus.v1', tools: call.payload.tools, tool_choice: 'required', parallel_tool_calls: false, max_completion_tokens: 512, reasoning_effort: 'none', stream: true, system_prompt_overwrite: true })) + 256;
      assert.equal(waits[i].detail.sourceContext.budget.requestOverheadBytes, overhead);
      assert.equal(waits[i].detail.modelRequestMessagesSHA256, hash(JSON.stringify(call.payload.messages)));
    }
    assert.match(calls[0].payload.messages[0].content, /recording is enabled/);
    assert.match(calls[1].payload.messages[0].content, /recording is disabled/);
  });
  assert.equal(childCalls, 0);
} finally {
  globalThis.fetch = oldFetch;
  if (oldKey === undefined) delete process.env.AGENTAUS_API_KEY; else process.env.AGENTAUS_API_KEY = oldKey;
  fixture.close();
  for (const [name, value] of Object.entries(originals)) childProcess[name] = value;
  syncBuiltinESMExports();
}
