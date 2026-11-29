import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { prepareForegroundProgram, createForegroundProgram } from '../foreground-program.mjs';
import { jobPolicy, parseReady, sha256, READY_PREFIX } from '../job-protocol.mjs';
import { profileFixture } from './fixtures/profile-fixture.mjs';

const original = Object.fromEntries(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork'].map(name => [name, childProcess[name]]));
const previousFetch = globalThis.fetch, oldKey = process.env.AGENTAUS_API_KEY;
let controllerReply, controllerReads = 0, refusedChildCalls = 0, driverRun;
for (const name of Object.keys(original)) childProcess[name] = () => { refusedChildCalls++; throw Error('No real VM, browser, helper or subprocess boundary'); };
childProcess.execFileSync = (file, args, options) => {
  assert.equal(file, '/usr/bin/ssh');
  assert.equal(args[0], '-F'); assert.equal(args[2], '-o'); assert.equal(args[3], 'BatchMode=yes');
  assert.equal(args[6], 'lima-standard-fixture-vm'); assert.ok(args.at(-1).includes('Trusted job identity or controller readback failed'));
  assert.equal(options.timeout, 12000); controllerReads++;
  if (controllerReply instanceof Error) throw controllerReply;
  return JSON.stringify(controllerReply);
};
syncBuiltinESMExports();
const fixture = await profileFixture({ prefix: 'typed-program-' });
process.env.AGENTAUS_API_KEY = 'SYNTHETIC_TYPED_PROGRAM_KEY';
const driverFile = path.join(fixture.engine, 'lima-runner.mjs');
const driverBytes = fs.readFileSync(driverFile);
fs.renameSync(driverFile, path.join(fixture.engine, 'fixture-real-lima-runner.mjs'));
fs.writeFileSync(driverFile, `export * from './fixture-real-lima-runner.mjs';\nexport function runLima(args, context) { return globalThis.__typedProgramRun(args, context); }\n`);
globalThis.__typedProgramRun = (args, context) => driverRun(args, context);
const realDriver = await fixture.import('fixture-real-lima-runner.mjs');
const tools = await fixture.import('tools.mjs');
const runtime = await fixture.import('runtime.mjs');
const guard = fs.readFileSync(path.join(fixture.engine, 'scripts/job-guard.py'), 'utf8');
const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
function record(args = { timeout: 120 }) {
  const id = crypto.randomUUID(), project = fixture.project;
  const policy = jobPolicy({ project, id, background: false, timeout: args.timeout, startupBaseline: [{ path: '/synthetic/no-execution' }] });
  const identity = pid => ({ pid, pgid: pid, uid: 501, startTicks: '12345', bootID: '11111111-1111-1111-1111-111111111111', commandSHA256: 'a'.repeat(64), cwd: project.driver.guestWorkspace });
  const ready = { version: 1, id, mode: 'foreground', enforcedBeforeReady: true,
    bindingSHA256: project.bindingSHA256, profileSHA256: project.profileSHA256, driverContractSHA256: project.driver.contractSHA256,
    supervisor: identity(9001), payload: identity(9002), guardSHA256: sha256(guard), policySHA256: sha256(JSON.stringify(sorted(policy))) };
  return { id, runner: 'lima', instance: project.driver.instance, background: false, status: 'exited',
    bindingSHA256: project.bindingSHA256, profileSHA256: project.profileSHA256, driverContractSHA256: project.driver.contractSHA256,
    jobAuthority: parseReady(READY_PREFIX + JSON.stringify(ready), { policy, guardSource: guard }) };
}
function reply(rec, code = 0, changes = {}) {
  return { id: rec.id, bindingSHA256: fixture.project.bindingSHA256, driverContractSHA256: fixture.project.driver.contractSHA256,
    status: 'exited', verifiedIdentity: false, observedAtUnixMs: 123456789,
    completion: { id: rec.id, bindingSHA256: fixture.project.bindingSHA256, driverContractSHA256: fixture.project.driver.contractSHA256,
      exitCode: code, reason: 'exited', remainingDescendants: 0, finishedAtUnixMs: 123456788 }, ...changes };
}
function boundary({ code = 0, transportExit = code < 0 ? 1 : code, stopped = false, error = null, mutateRecord, mutateReply, throwRun = false, throwStatus = false } = {}) {
  const facts = { runs: [], statuses: [], records: [] };
  const run = async (args, context) => {
    facts.runs.push(args); if (throwRun) throw Error('Synthetic unknown runner outcome');
    const rec = record(args); mutateRecord?.(rec); facts.records.push(rec); context.onRecord(rec);
    controllerReply = reply(rec, code); mutateReply?.(controllerReply);
    if (throwStatus) controllerReply = Error('Synthetic unavailable controller');
    return { id: rec.id, runner: 'lima', exitCode: transportExit, stopped, error, output: 'Synthetic bounded stdout' };
  };
  const status = rec => { facts.statuses.push(rec); return realDriver.vmProcessStatus(rec); };
  return { facts, run, status, execute: createForegroundProgram({ project: fixture.project, run, status }) };
}
const request = { executable: '/usr/bin/node', argv: ['--test', 'test/assigned.test.js'], timeout: 30 };
const context = { session: { id: 'synthetic-program-session', loadedSkills: [], projectNotesEnabled: false } };
try {
  await test('literal argv survives real host shell quoting without substitutions, pipelines or argument loss', () => {
    const sentinel = path.join(fixture.root, 'must-not-exist');
    const values = ['', 'two words', "one'quote", 'double"quote', 'line1\nline2', 'café 🚀', '; exit 0', '| cat', '$(touch ' + sentinel + ')', '`touch ' + sentinel + '`', '--flag=value'];
    const prepared = prepareForegroundProgram({ executable: process.execPath, argv: ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', ...values] });
    const result = original.spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', prepared.command], {
      encoding: 'utf8', timeout: 3000, maxBuffer: 65536, env: { HOME: fixture.home, PATH: path.dirname(process.execPath) + ':/usr/bin:/bin', LANG: 'en_US.UTF-8' } });
    assert.equal(result.status, 0); assert.equal(result.signal, null); assert.deepEqual(JSON.parse(result.stdout), values);
    assert.equal(fs.existsSync(sentinel), false); assert.equal(prepared.command.startsWith('exec -- '), true);
  });
  await test('the real host exec form preserves a nonzero program exit and termination signal rather than trailing shell success', () => {
    for (const [code, signal, script] of [[7, null, 'process.exit(7)'], [null, 'SIGTERM', 'process.kill(process.pid,"SIGTERM")']]) {
      const prepared = prepareForegroundProgram({ executable: process.execPath, argv: ['-e', script] });
      const result = original.spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', prepared.command], {
        timeout: 3000, maxBuffer: 65536, env: { HOME: fixture.home, PATH: '/usr/bin:/bin', LANG: 'C' } });
      assert.equal(result.status, code); assert.equal(result.signal, signal);
    }
  });
  await test('invalid argument shapes, paths, timeouts and encoded-size bounds refuse before runner or controller dispatch', async () => {
    const f = boundary();
    for (const bad of [null, [], {}, { ...request, command: 'unapproved' }, { ...request, cwd: '/tmp' }, { ...request, background: true },
      { ...request, executable: 'node' }, { ...request, executable: '/usr/../bin/node' }, { ...request, executable: '/' }, { ...request, executable: '/x\nnode' },
      { ...request, argv: 'text' }, { ...request, argv: [1] }, { ...request, argv: ['x\0y'] }, { ...request, argv: Array(129).fill('x') },
      { ...request, argv: ['x'.repeat(32769)] }, { ...request, argv: ["'".repeat(10000)] }, { ...request, timeout: 0 }, { ...request, timeout: 301 }, { ...request, timeout: '30' }, { ...request, timeout: null }])
      await assert.rejects(() => f.execute(bad));
    assert.equal(f.facts.runs.length, 0); assert.equal(f.facts.statuses.length, 0);
  });
  await test('actual selected-project controller readback supplies verified native zero and nonzero exits', async () => {
    for (const code of [0, 1, 78, 255]) {
      const f = boundary({ code }), result = await f.execute(request);
      assert.equal(f.facts.runs.length, 1); assert.equal(f.facts.statuses.length, 1);
      assert.deepEqual(f.facts.runs[0], { command: prepareForegroundProgram(request).command, timeout: 30, background: false });
      assert.equal(result.requested.cwd, fixture.project.driver.guestWorkspace); assert.deepEqual(result.requested.argv, request.argv);
      assert.equal(result.native.known, true); assert.equal(result.native.exitCode, code); assert.equal(result.exitCode, code);
      assert.equal(result.native.signal, null); assert.equal(result.native.source, 'protected_controller_completion');
      assert.equal(result.outcomeUnknown, false);
    }
  });
  await test('native signal stays distinct from SSH status and no output text is interpreted as test acceptance', async () => {
    const f = boundary({ code: -15, transportExit: 1 }), result = await f.execute(request);
    assert.equal(result.native.known, true); assert.equal(result.native.signal, 15); assert.equal(result.native.exitCode, null);
    assert.equal(result.signal, 15); assert.equal(Object.hasOwn(result, 'exitCode'), false); assert.equal(result.transport.exitCode, 1);
    assert.equal(result.nestedProgramExitNotInferred, true);
    const shell = boundary({ code: 0 });
    const nested = await shell.execute({ executable: '/bin/bash', argv: ['-c', 'false; echo arbitrary; exit 0'] });
    assert.equal(nested.requested.executable, '/bin/bash'); assert.equal(nested.native.exitCode, 0); assert.equal(nested.nestedProgramExitNotInferred, true);
  });
  await test('a known native completion can coexist with a failed SSH transport without erasing either fact', async () => {
    const f = boundary({ code: 7, transportExit: 255, error: 'VM SSH connection failed' }), result = await f.execute(request);
    assert.equal(result.native.exitCode, 7); assert.equal(result.transport.exitCode, 255);
    assert.equal(result.transport.error, 'VM SSH connection failed'); assert.match(result.error, /transport reported an error/);
    assert.equal(f.facts.runs.length, 1); assert.equal(f.facts.statuses.length, 1);
  });
  await test('missing, foreign and nonforeground READY authority never causes a controller read', async () => {
    for (const mutateRecord of [rec => { delete rec.jobAuthority; }, rec => { rec.background = true; }, rec => { rec.instance = 'other-vm'; },
      rec => { rec.bindingSHA256 = 'b'.repeat(64); }, rec => { rec.jobAuthority.profileSHA256 = 'b'.repeat(64); }, rec => { rec.jobAuthority.mode = 'background'; }]) {
      const f = boundary({ mutateRecord }), result = await f.execute(request);
      assert.equal(f.facts.runs.length, 1); assert.equal(f.facts.statuses.length, 0);
      assert.equal(result.native.known, false); assert.equal(result.native.exitCode, null); assert.equal(Object.hasOwn(result, 'exitCode'), false);
      assert.equal(result.doNotReplay, true);
    }
  });
  await test('missing, malformed, wrong-project, signaled-out-of-range or nonterminal completion records stay unknown without replay', async () => {
    const changes = [r => { delete r.completion; }, r => { r.completion.id = crypto.randomUUID(); }, r => { r.completion.bindingSHA256 = 'c'.repeat(64); },
      r => { r.completion.driverContractSHA256 = 'c'.repeat(64); }, r => { r.completion.exitCode = '0'; }, r => { r.completion.exitCode = -65; },
      r => { r.completion.remainingDescendants = 1; }, r => { r.completion.extra = true; }, r => { r.completion.reason = 'guessed'; }, r => { r.status = 'running'; },
      r => { r.id = crypto.randomUUID(); }, r => { r.bindingSHA256 = 'c'.repeat(64); }];
    for (const mutateReply of changes) {
      const f = boundary({ mutateReply }), result = await f.execute(request);
      assert.equal(result.native.known, false); assert.equal(result.native.exitCode, null); assert.equal(result.outcomeUnknown, true);
      assert.equal(f.facts.runs.length, 1); assert.equal(f.facts.statuses.length, 1); assert.equal(Object.hasOwn(result, 'exitCode'), false);
    }
  });
  await test('runner/controller failures preserve uncertainty and never invoke a fallback or repeat', async () => {
    for (const options of [{ throwRun: true }, { throwStatus: true }]) {
      const f = boundary(options), result = await f.execute(request);
      assert.equal(result.native.known, false); assert.equal(result.doNotReplay, true); assert.equal(result.outcomeUnknown, true);
      assert.equal(result.native.exitCode, null); assert.equal(f.facts.runs.length, 1); assert.ok(f.facts.statuses.length <= 1);
    }
  });
  await test('pre-dispatch cancellation starts no program, while stopped/timeout native facts retain their distinct reason', async () => {
    const f = boundary(), controller = new AbortController(); controller.abort();
    await assert.rejects(() => f.execute(request, { signal: controller.signal }), error => error.name === 'AbortError');
    assert.equal(f.facts.runs.length, 0);
    for (const reason of ['stopped', 'timeout']) {
      const g = boundary({ code: -15, stopped: true, mutateReply: r => { r.completion.reason = reason; } }), result = await g.execute(request);
      assert.equal(result.native.reason, reason); assert.equal(result.native.signal, 15); assert.equal(result.transport.stopped, true);
      assert.equal(g.facts.runs.length, 1);
    }
  });
  await test('actual tools schema and workspace queue invoke the typed foreground boundary once with no new permissions', async () => {
    const schema = tools.schemas.find(s => s.function.name === 'run_program'); assert.ok(schema);
    assert.deepEqual(schema.function.parameters.required, ['executable', 'argv']);
    assert.equal(schema.function.parameters.additionalProperties, false);
    assert.equal(Object.hasOwn(schema.function.parameters.properties, 'cwd'), false); assert.equal(Object.hasOwn(schema.function.parameters.properties, 'background'), false);
    const f = boundary(); driverRun = f.run;
    const { withWorkspaceMutation } = await fixture.import('workspace-mutations.mjs'); let release, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const blocker = withWorkspaceMutation(() => { entered(); return new Promise(resolve => { release = resolve; }); });
    await ready; const pending = tools.execute('run_program', request, context);
    await new Promise(resolve => setImmediate(resolve)); assert.equal(f.facts.runs.length, 0);
    release(); await blocker; const result = await pending;
    assert.equal(f.facts.runs.length, 1); assert.equal(result.native.exitCode, 0);
    assert.equal(fs.existsSync(path.join(fixture.state, 'processes', result.id + '.json')), true);
    assert.deepEqual(fs.readFileSync(path.join(fixture.engine, 'fixture-real-lima-runner.mjs')), driverBytes);
  });
  await test('actual primary runtime journal reuses a repeated call ID without redispatching an uncertain program', async () => {
    const f = boundary({ throwStatus: true }); driverRun = f.run; const s = runtime.createSession(); s.settings = { effort: 'none', maxTokens: 512, maxSteps: 3 };
    let requests = 0;
    globalThis.fetch = async () => {
      requests++; const name = requests <= 2 ? 'run_program' : 'finish_turn';
      const fn = { name, arguments: JSON.stringify(name === 'run_program' ? request : { status: 'blocked', summary: 'Native program outcome remains unknown; no replay', checks: [], artifacts: [], remaining: ['Owner inspection'] }) };
      const frame = { id: 'synthetic-typed-runtime', choices: [{ index: 0, finish_reason: 'tool_calls', delta: { role: 'assistant', tool_calls: [{ index: 0, id: requests <= 2 ? 'same-typed-call' : 'typed-finish', type: 'function', function: fn }] } }] };
      return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    };
    runtime.start(s, 'Run one synthetic direct program; do not replay its unknown outcome.');
    for (let i = 0; runtime.activeSessionCount() && i < 500; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(runtime.activeSessionCount(), 0); assert.equal(f.facts.runs.length, 1); assert.equal(requests, 3);
    assert.equal(s.journal['same-typed-call'].result.native.known, false); assert.equal(s.journal['same-typed-call'].result.doNotReplay, true);
    assert.equal(s.events.filter(e => e.type === 'tool_start' && e.detail.name === 'run_program').length, 2, 'recorded model tool starts include the saved-result reuse');
    assert.equal(s.events.filter(e => e.type === 'tool_result' && e.detail.name === 'run_program').length, 2);
    assert.ok(s.events.some(e => e.type === 'status' && e.detail.message === 'Reusing saved tool result; side effect was not repeated'));
    const results = s.messages.filter(m => m.role === 'tool' && m.tool_call_id === 'same-typed-call');
    assert.equal(results.length, 2); assert.equal(results[0].content, results[1].content);
    assert.equal(s.events.filter(e => e.type === 'completion').at(-1).detail.status, 'blocked');
  });
  await test('a stopped or timed-out job with native zero stays visibly interrupted rather than implying ordinary completion', async () => {
    for (const reason of ['stopped', 'timeout']) {
      const f = boundary({ code: 0, transportExit: 0, mutateReply: r => { r.completion.reason = reason; } });
      const result = await f.execute(request);
      assert.equal(result.native.known, true); assert.equal(result.native.exitCode, 0); assert.equal(result.exitCode, 0);
      assert.equal(result.native.reason, reason); assert.equal(result.executionStatus, 'interrupted');
      assert.match(result.error, /timed out or was stopped/); assert.equal(f.facts.runs.length, 1);
    }
    const signaled = await boundary({ code: -15 }).execute(request);
    assert.equal(signaled.executionStatus, 'signaled'); assert.equal(signaled.signal, 15); assert.match(signaled.error, /ended by signal/);
    const normal = await boundary({ code: 0 }).execute(request);
    assert.equal(normal.executionStatus, 'exited'); assert.equal(Object.hasOwn(normal, 'error'), false);
  });
  assert.ok(controllerReads > 0); assert.equal(refusedChildCalls, 0);
} finally {
  globalThis.fetch = previousFetch; delete globalThis.__typedProgramRun;
  if (oldKey === undefined) delete process.env.AGENTAUS_API_KEY; else process.env.AGENTAUS_API_KEY = oldKey;
  fixture.close(); for (const [name, value] of Object.entries(original)) childProcess[name] = value; syncBuiltinESMExports();
}
