import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const subprocesses = {};
for (const key of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
  subprocesses[key] = childProcess[key]; childProcess[key] = () => { throw Error('No real browser, encoder, VM or subprocess is allowed'); };
}
syncBuiltinESMExports();
globalThis.fetch = () => { throw Error('No real network or AgentAU call is allowed'); };
const { createBrowserController } = await import('../browser-controller.mjs');
const { createBrowserObservationLease, validBrowserURL } = await import('../browser-observation-contract.mjs');
const { launchIsolatedBrowser, readBrowserInstallation, browserOwnerPending } = await import('../browser-transport.mjs');
const { createBrowserRecorder } = await import('../browser-recording.mjs');
const { readOwnedPreview } = await import('../preview-status.mjs');
const { profileFixture } = await import('./fixtures/profile-fixture.mjs');
const hash = value => createHash('sha256').update(value).digest('hex');
const origin = 'http://127.0.0.1:4527', jobID = '11111111-1111-4111-8111-111111111111';
const session = () => ({ id: 'test-session', browserEnabled: true, computerEnabled: false });
const context = (width = 1280) => ({ browserEpoch: 'a'.repeat(32), pageID: 'frame-1', generation: 0, url: origin + '/', width, height: 900, deviceScaleFactor: 1 });
function png(width = 1280) {
  const bytes = Buffer.alloc(33); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes); bytes.writeUInt32BE(13, 8); bytes.write('IHDR', 12); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(900, 20); return bytes;
}
function response(request, overrides = {}) {
  const capture = JSON.parse(request.messages[1].content);
  return { id: 'synthetic-image-response', usage: { input_tokens: 5, output_tokens: 3 }, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ version: 1, observationID: capture.observationID, imageSHA256: capture.imageSHA256, summary: 'Synthetic preview', targets: [{ description: 'Synthetic input', x: 50, y: 70 }], ...overrides }) } }] };
}
function fixture(options = {}) {
  const facts = { launches: 0, inputs: [], imageCalls: 0, closed: 0, attachCalls: 0, usageCalls: 0 };
  let current = context(), attachment = { jobID, binding: 'owned', tunnel: 'owned' };
  const handle = { context: async () => ({ ...current }), capture: async () => png(current.width), action: async plan => { facts.inputs.push(plan); return { dispatched: true }; },
    recordingState: () => ({ status: 'off' }), startRecording: async () => ({ status: 'recording' }), stopRecording: async () => ({ status: 'completed' }), close: async () => { facts.closed++; return { closed: true }; }, ...options.handle };
  const controller = createBrowserController({ project: { preview: { url: origin } },
    attach: async () => { facts.attachCalls++; return attachment; },
    launch: async ({ width }) => { facts.launches++; current.width = width; return handle; },
    analyse: async request => { facts.imageCalls++; return response(request); }, ...options });
  return { controller, facts, handle, mutate: value => Object.assign(current, value), attachment: value => { attachment = value; } };
}
const open = f => f.controller.open(session(), { jobID, width: 1280 });
const observe = f => f.controller.observe(session(), { trackUsage: () => { f.facts.usageCalls++; } });
function click(result, more = {}) { return { action: 'click', observationID: result.capture.observationID, targetID: result.analysis.targets[0].targetID, ...more }; }

try {
  await test('browser opt-in is independent of native permission and disabled sessions never launch', async () => {
    const f = fixture(); await assert.rejects(f.controller.open({ ...session(), browserEnabled: false, computerEnabled: true }, { jobID, width: 1280 }), /off/); assert.equal(f.facts.launches, 0);
    await open(f); assert.equal(f.facts.launches, 1); assert.equal(f.controller.maintenanceReady(), false); await f.controller.close(session().id); assert.equal(f.controller.maintenanceReady(), true);
  });
  await test('all three exact viewports require one real production analysis boundary and usage callback', async () => {
    for (const width of [390, 768, 1280]) {
      const f = fixture(); await f.controller.open(session(), { jobID, width }); const r = await observe(f);
      assert.equal(r.capture.width, width); assert.equal(r.capture.height, 900); assert.equal(r.capture.deviceScaleFactor, 1);
      assert.equal(r.capture.imageSHA256, hash(png(width))); assert.equal(r.actionableTargetCount, 0); assert.equal(r.inputAuthority, false); assert.equal('targetID' in r.analysis.targets[0], false); assert.equal(f.facts.imageCalls, 1); assert.equal(f.facts.usageCalls, 1);
      assert.equal(r.analysis.targets[0].provenance, 'AgentAU_visual_coordinate_not_OS_or_DOM'); assert.equal('frontmost' in r.capture, false); await f.controller.close(session().id);
    }
  });
  await test('production image wire uses AgentAU builtin only and does not grant DOM or AX authority', () => {
    const lease = createBrowserObservationLease({ sessionID: session().id }); const { request, capture } = lease.prepare(png(), context());
    assert.equal(request.tool_choice, 'required'); assert.equal(request.max_completion_tokens, 3000); assert.equal(request.reasoning_effort, 'none');
    assert.equal(request.tools.length, 1); assert.equal(request.tools[0].type, 'agentaus_image_analyse');
    assert.equal(request.tools[0].images[0].image_url, 'data:image/png;base64,' + png().toString('base64'));
    assert.equal(JSON.parse(request.messages[1].content).imageSHA256, capture.imageSHA256);
  });
  await test('image estimates are informational and never permit virtual input', async () => {
    const f = fixture(); await open(f); const r = await observe(f);
    assert.equal(r.inputAuthority, false); assert.equal(r.actionableTargetCount, 0);
    await assert.rejects(f.controller.act(session(), click(r)), /informational/); assert.equal(f.facts.inputs.length, 0);
    await assert.rejects(f.controller.act(session(), click(r)), /fresh/); assert.equal(f.facts.inputs.length, 0); await f.controller.close(session().id);
  });
  await test('stale, cross-session, resize, navigation and tunnel changes refuse input', async () => {
    for (const mutation of [f => f.mutate({ generation: 1 }), f => f.mutate({ width: 768 }), f => f.mutate({ url: 'http://127.0.0.1:9999/' }), f => f.attachment({ jobID, binding: 'changed' })]) {
      const f = fixture(); await open(f); const r = await observe(f); mutation(f); await assert.rejects(f.controller.act(session(), click(r))); assert.equal(f.facts.inputs.length, 0); await f.controller.close(session().id);
    }
    const f = fixture(); await open(f); const r = await observe(f); await assert.rejects(f.controller.act({ ...session(), id: 'other' }, click(r)), /another session/);
    await assert.rejects(f.controller.act(session(), click(r)), /fresh/); assert.equal(f.facts.inputs.length, 0); await f.controller.close(session().id);
    let clock = 0; const lease = createBrowserObservationLease({ sessionID: 'expiry', now: () => clock }); const request = lease.prepare(png(), context()); lease.accept(response(request.request)); clock = 60000;
    assert.throws(() => lease.consume({ action: 'reload', observationID: request.capture.observationID }, context()), /fresh/);
  });
  await test('malformed, missing, truncated, wrong-image, duplicate-key and out-of-bounds analysis yields no action', () => {
    for (const make of [() => ({}), req => ({ ...response(req), choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '{}' } }] }), req => response(req, { imageSHA256: 'f'.repeat(64) }), req => response(req, { targets: [{ description: 'outside', x: 1280, y: 1 }] }), req => { const r = response(req); r.choices[0].message.content = r.choices[0].message.content.replace('"version":1', '"version":1,"version":1'); return r; }]) {
      const lease = createBrowserObservationLease({ sessionID: 'invalid' }); const { request } = lease.prepare(png(), context()); assert.throws(() => lease.accept(make(request)));
    }
  });
  await test('capture geometry and extra action fields cannot authorize direct DOM or API input', () => {
    const lease = createBrowserObservationLease({ sessionID: 'closed' }); assert.throws(() => lease.prepare(png(390), context()), /PNG/);
    for (const extra of [{ selector: '#save' }, { url: origin + '/api/save' }, { expression: 'document.body' }]) {
      const { capture, request } = lease.prepare(png(), context()); lease.accept(response(request));
      assert.throws(() => lease.consume({ action: 'click', observationID: capture.observationID, targetID: 'browser-0', ...extra }, context()), /fields/);
    }
  });
  await test('bounded typing and keys, reload and wheel use the same one-use lease', () => {
    for (const action of [{ action: 'type', text: 'Synthetic café 🚀' }, { action: 'key', key: 'Tab' }, { action: 'scroll', deltaY: 100 }, { action: 'reload' }]) {
      const lease = createBrowserObservationLease({ sessionID: 'input' }); const { capture, request } = lease.prepare(png(), context()); lease.accept(response(request));
      const plan = lease.consume({ ...action, observationID: capture.observationID, ...(action.action === 'reload' ? {} : { targetID: 'browser-0' }) }, context()); assert.equal(plan.action, action.action);
    }
    for (const action of [{ action: 'key', key: 'Meta+V' }, { action: 'type', text: 'a'.repeat(4097) }, { action: 'scroll', deltaY: 1001 }]) {
      const lease = createBrowserObservationLease({ sessionID: 'bad-input' }); const { capture, request } = lease.prepare(png(), context()); lease.accept(response(request));
      assert.throws(() => lease.consume({ ...action, observationID: capture.observationID, targetID: 'browser-0' }, context()));
    }
  });
  await test('AgentAU failure and cancellation before interpretation create no input lease', async () => {
    const f = fixture({ analyse: async () => { throw Error('Synthetic provider failure'); } }); await open(f); await assert.rejects(observe(f), /provider failure/); assert.equal(f.facts.inputs.length, 0); await f.controller.close(session().id);
    const aborted = new AbortController(); aborted.abort(); const g = fixture(); await assert.rejects(g.controller.open(session(), { jobID, width: 1280 }, { signal: aborted.signal })); assert.equal(g.facts.launches, 0);
  });
  await test('Stop during image analysis closes only the owned browser and cannot release a late analysis', async () => {
    let release; const f = fixture({ analyse: request => new Promise(resolve => { release = () => resolve(response(request)); }) }); await open(f);
    const pending = observe(f); while (!release) await new Promise(resolve => setImmediate(resolve)); f.controller.invalidate(session().id); release();
    await assert.rejects(pending); await new Promise(resolve => setImmediate(resolve)); assert.equal(f.facts.closed, 1); assert.equal(f.facts.inputs.length, 0); assert.equal(f.controller.maintenanceReady(), true);
  });
  await test('unknown input is not replayed and requires owned close before any new launch', async () => {
    const f = fixture({ handle: { controls: async () => ({ observationID: 'synthetic-controls' }), revokeControls() {}, controlAction: async () => { const error = Error('Synthetic lost response'); error.outcomeUnknown = true; throw error; } } }); await open(f);
    await f.controller.controls(session(), {}); const r = { capture: { observationID: 'synthetic-controls' }, analysis: { targets: [{ targetID: 'synthetic-control' }] } }; await assert.rejects(f.controller.act(session(), click(r)), /unknown/);
    await assert.rejects(f.controller.act(session(), click(r)), /unknown/); await assert.rejects(open(f), /unknown/); assert.equal(f.facts.launches, 1);
    await f.controller.close(session().id); assert.equal(f.controller.maintenanceReady(), true);
  });
  await test('a transport-confirmed idle close clears stale open state without another close dispatch', async () => {
    let closed = false;
    const f = fixture({ handle: { lifecycleState: () => ({ closed }) } }); await open(f); await observe(f);
    closed = true; assert.equal(f.controller.state().open, false); assert.equal(f.controller.maintenanceReady(), true);
    assert.equal((await f.controller.close(session().id)).alreadyClosed, true); assert.equal(f.facts.closed, 0);
  });
  await test('an unresolved previous controller or unknown launch blocks launch and maintenance without adoption', async () => {
    const f = fixture({ ownerPending: () => true }); assert.equal(f.controller.maintenanceReady(), false); await assert.rejects(open(f), /earlier browser owner/); assert.equal(f.facts.launches, 0);
    await assert.rejects(f.controller.close(session().id), /unresolved/);
    const g = fixture({ launch: async () => { const e = Error('Synthetic launch unknown'); e.outcomeUnknown = true; throw e; } }); await assert.rejects(open(g)); assert.equal(g.controller.maintenanceReady(), false); await assert.rejects(open(g), /unknown/);
  });
  await test('same-origin URL policy rejects alternate ports, credentials, external and API document routes', () => {
    assert.equal(validBrowserURL(origin + '/projects?a=1', origin, true), true);
    for (const url of ['https://example.com/', 'http://127.0.0.1:9999/', 'file:///private/tmp/a', origin + '/api/private', origin.replace('http://', 'http://name:secret@') + '/']) assert.equal(validBrowserURL(url, origin, true), false);
    assert.equal(validBrowserURL(origin + '/api/tasks', origin, false), true, 'normal app requests remain possible after a UI action');
  });
  await test('recording commands remain owned, exclusive and block maintenance until confirmed close', async () => {
    const f = fixture(); await open(f); assert.equal((await f.controller.record(session(), { action: 'start' })).status, 'recording');
    await assert.rejects(f.controller.record(session(), { action: 'start', url: 'https://example.com' }), /Invalid/);
    assert.equal((await f.controller.record(session(), { action: 'stop' })).status, 'completed'); assert.equal(f.controller.maintenanceReady(), false); await f.controller.close(session().id);
  });
  await test('existing owned-preview verification exposes the exact protected guest and host fingerprints', async () => {
    const f = await profileFixture({ prefix: 'browser-preview-proof-' }), calls = [];
    try {
      const project = f.project;
      const lease = { id: jobID, status: 'running', verifiedIdentity: true, bindingSHA256: project.bindingSHA256, driverContractSHA256: project.driver.contractSHA256,
        previewLease: { owned: true, port: project.preview.guestListenerPort, identitySHA256: '1'.repeat(64) } };
      const transport = { version: 1, owned: true, bindingSHA256: project.bindingSHA256, driverContractSHA256: project.driver.contractSHA256,
        hostPort: project.tunnel.previewForward.hostPort, identitySHA256: '2'.repeat(64) };
      const result = await readOwnedPreview(lease, { project, confirmLease: async () => lease, confirmTransport: async () => transport,
        fetchImpl: async (url, args) => { calls.push({ url, args }); return new Response('Synthetic bounded preview', { status: 200 }); } });
      assert.equal(result.previewIdentitySHA256, lease.previewLease.identitySHA256); assert.equal(result.hostForwardIdentitySHA256, transport.identitySHA256);
      assert.deepEqual(calls.map(call => call.url), [project.preview.url + '/health', project.preview.url + '/']);
      assert.ok(calls.every(call => call.args.method === 'GET' && call.args.redirect === 'manual' && call.args.credentials === 'omit'));
    } finally { f.close(); }
  });
  function installedFixture() {
    const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'browser-provider-'));
    fs.chmodSync(root, 0o700);
    for (const dir of ['release/harness/.local', 'workspace', 'state', 'deps']) fs.mkdirSync(path.join(root, dir), { recursive: true, mode: 0o700 });
    const sourceRoot = path.join(root, 'release/harness'), workspace = path.join(root, 'workspace'), state = path.join(root, 'state');
    const pins = { version: 1 };
    for (const [name, content] of [['puppeteer', 'export default globalThis.__browserProviderFake;\n'], ['chrome', 'SYNTHETIC NONEXECUTED CHROME'], ['ffmpeg', 'SYNTHETIC NONEXECUTED FFMPEG']]) {
      const file = path.join(root, 'deps', name === 'puppeteer' ? name + '.mjs' : name); fs.writeFileSync(file, content, { mode: 0o700 }); pins[name] = { path: file, sha256: hash(content) };
    }
    const metadata = path.join(root, 'release/harness/.local/browser-installation.json'); fs.writeFileSync(metadata, JSON.stringify(pins), { mode: 0o600 });
    return { root, sourceRoot, workspace, state, pins, metadata, close: () => fs.rmSync(root, { recursive: true, force: true }) };
  }
  function fakeBrowser() {
    const facts = { launches: [], actions: [], close: 0, requests: [], captures: 0 }, browser = new EventEmitter(), page = new EventEmitter(), cdp = new EventEmitter();
    let url = 'about:blank';
    Object.assign(page, { url: () => url, mainFrame: () => page, setDefaultTimeout() {}, setDefaultNavigationTimeout() {}, createCDPSession: async () => cdp,
      setBypassServiceWorker: async value => { facts.bypass = value; }, setRequestInterception: async value => { facts.interception = value; },
      goto: async value => { url = value; page.emit('framenavigated', page); }, reload: async () => { page.emit('framenavigated', page); }, screenshot: async () => { facts.captures++; return png(); },
      mouse: { click: async (...a) => facts.actions.push(['click', ...a]), move: async (...a) => facts.actions.push(['move', ...a]), wheel: async (...a) => facts.actions.push(['wheel', ...a]) },
      keyboard: { type: async text => facts.actions.push(['type', text]), down: async key => facts.actions.push(['down', key]), press: async key => facts.actions.push(['press', key]), up: async key => facts.actions.push(['up', key]) } });
    cdp.send = async (method, data) => {
      facts.requests.push([method, data]);
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'synthetic-frame', url } } };
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 1280, clientHeight: 900, scale: 1 } };
      return {};
    };
    Object.assign(browser, { connected: true, pages: async () => [page], process: () => ({ pid: 12345 }), target: () => ({ createCDPSession: async () => ({ send: cdp.send, detach: async () => {} }) }), defaultBrowserContext: () => ({ overridePermissions: async (...args) => { facts.permissions = args; } }),
      close: async () => { facts.close++; browser.connected = false; browser.emit('disconnected'); } });
    return { browser, page, cdp, facts, module: { launch: async options => { facts.launches.push(options); return browser; } } };
  }
  await test('actual transport validates owner pins, launches only a fake pipe browser and keeps fresh private evidence', async () => {
    const f = installedFixture(), b = fakeBrowser(); globalThis.__browserProviderFake = b.module;
    try {
      assert.equal(readBrowserInstallation(f.sourceRoot, f.workspace, f.state).installationSHA256, hash(fs.readFileSync(f.metadata)));
      const handle = await launchIsolatedBrowser({ ...f, width: 1280, origin });
      assert.equal(browserOwnerPending(f.state), true); assert.equal(b.facts.launches.length, 1);
      const args = b.facts.launches[0]; assert.equal(args.headless, true); assert.equal(args.pipe, true); assert.equal('devtools' in args, false);
      assert.deepEqual(Object.keys(args.env).sort(), ['HOME', 'LANG', 'PATH', 'TMPDIR']); assert.equal(fs.statSync(args.userDataDir).mode & 0o777, 0o700);
      assert.equal(args.args.some(value => value.includes('no-sandbox') || value.includes('remote-debugging-port')), false);
      assert.equal(b.facts.bypass, true); assert.deepEqual(b.facts.permissions, [origin, []]);
      assert.equal((await handle.context()).url, origin + '/'); assert.equal(hash(await handle.capture()), hash(png()));
      await handle.action({ action: 'type', text: 'Synthetic text', x: 1, y: 2, observationID: 'synthetic' });
      assert.deepEqual(b.facts.actions, [['type', 'Synthetic text']]);
      const run = path.dirname(args.userDataDir), evidence = fs.readdirSync(path.join(run, 'evidence'));
      assert.equal(evidence.filter(name => name.endsWith('.png')).length, 1); assert.equal(fs.readFileSync(path.join(run, 'actions.jsonl'), 'utf8').includes('Synthetic text'), false);
      await handle.close(); assert.equal(b.facts.close, 1); assert.equal(browserOwnerPending(f.state), false); assert.equal(fs.existsSync(args.userDataDir), true);
    } finally { delete globalThis.__browserProviderFake; f.close(); }
  });
  await test('actual transport blocks foreign requests and refuses unknown prior owner without a second launch', async () => {
    const f = installedFixture(), b = fakeBrowser(); globalThis.__browserProviderFake = b.module;
    try {
      const handle = await launchIsolatedBrowser({ ...f, width: 1280, origin });
      let continued = 0, denied = 0;
      b.page.emit('request', { url: () => 'https://example.com/', isNavigationRequest: () => true, isInterceptResolutionHandled: () => false, continue: async () => { continued++; }, abort: async () => { denied++; } });
      await new Promise(resolve => setImmediate(resolve)); assert.equal(continued, 0); assert.equal(denied, 1);
      const owner = fs.readFileSync(path.join(f.state, 'browser-runs/current.json'));
      await assert.rejects(launchIsolatedBrowser({ ...f, width: 1280, origin }), /EEXIST/); assert.equal(b.facts.launches.length, 1);
      assert.deepEqual(fs.readFileSync(path.join(f.state, 'browser-runs/current.json')), owner);
      await handle.close();
      fs.writeFileSync(path.join(f.state, 'browser-runs/current.json'), owner, { mode: 0o600 });
      await assert.rejects(launchIsolatedBrowser({ ...f, width: 1280, origin }), /EEXIST/); assert.equal(b.facts.launches.length, 1);
    } finally { delete globalThis.__browserProviderFake; f.close(); }
  });
  await test('dedicated page workers revoke context, capture and virtual input before another operation', async () => {
    const f = installedFixture(), b = fakeBrowser(); globalThis.__browserProviderFake = b.module;
    try {
      const handle = await launchIsolatedBrowser({ ...f, width: 1280, origin });
      await handle.context(); await handle.capture(); const captures = b.facts.captures;
      b.page.emit('workercreated', new EventEmitter());
      await assert.rejects(handle.context(), /unavailable/);
      await assert.rejects(handle.capture(), /unavailable/);
      await assert.rejects(handle.action({ action: 'click', x: 1, y: 1, observationID: 'old' }), /unavailable/);
      assert.throws(() => handle.startRecording(), /unavailable/);
      assert.equal(b.facts.captures, captures); assert.equal(b.facts.actions.length, 0);
      await handle.close(); await handle.close(); assert.equal(b.facts.close, 1);
    } finally { delete globalThis.__browserProviderFake; f.close(); }
  });
  await test('relative and noncanonical dependency pins refuse before any dependency body, import or launch', async () => {
    for (const role of ['chrome', 'puppeteer']) for (const variant of ['relative', 'dot-segment']) {
      const f = installedFixture(), b = fakeBrowser(); globalThis.__browserProviderFake = b.module;
      const dependencyInodes = new Set(['puppeteer', 'chrome', 'ffmpeg'].map(name => fs.statSync(f.pins[name].path).ino));
      const originalRead = fs.readSync; let dependencyReads = 0;
      try {
        const physical = f.pins[role].path;
        f.pins[role].path = variant === 'relative' ? path.relative(process.cwd(), physical) : path.dirname(physical) + '/../deps/' + path.basename(physical);
        fs.writeFileSync(f.metadata, JSON.stringify(f.pins));
        fs.readSync = (fd, ...args) => { if (dependencyInodes.has(fs.fstatSync(fd).ino)) dependencyReads++; return originalRead(fd, ...args); };
        await assert.rejects(launchIsolatedBrowser({ ...f, width: 1280, origin }), /absolute and canonical/);
        assert.equal(dependencyReads, 0); assert.equal(b.facts.launches.length, 0); assert.equal(browserOwnerPending(f.state), false);
      } finally { fs.readSync = originalRead; delete globalThis.__browserProviderFake; f.close(); }
    }
  });
  await test('owner metadata symlink, dependency mismatch and project-writable dependency refuse before fake launch', async () => {
    for (const variant of ['symlink', 'mismatch', 'workspace']) {
      const f = installedFixture();
      try {
        if (variant === 'symlink') { fs.renameSync(f.metadata, f.metadata + '.original'); fs.symlinkSync(f.metadata + '.original', f.metadata); }
        if (variant === 'mismatch') fs.appendFileSync(f.pins.chrome.path, 'changed');
        if (variant === 'workspace') { const target = path.join(f.workspace, 'fake.mjs'); fs.writeFileSync(target, 'synthetic', { mode: 0o600 }); f.pins.puppeteer = { path: target, sha256: hash('synthetic') }; fs.writeFileSync(f.metadata, JSON.stringify(f.pins)); }
        await assert.rejects(launchIsolatedBrowser({ ...f, width: 1280, origin })); assert.equal(browserOwnerPending(f.state), false);
      } finally { f.close(); }
    }
  });
  await test('a changed owned browser record is preserved and close is never dispatched twice', async () => {
    const f = installedFixture(), b = fakeBrowser(); globalThis.__browserProviderFake = b.module;
    try {
      const handle = await launchIsolatedBrowser({ ...f, width: 1280, origin });
      const marker = path.join(f.state, 'browser-runs/current.json'), changed = 'SYNTHETIC UNRELATED CHANGED RECORD';
      fs.writeFileSync(marker, changed);
      await assert.rejects(handle.close(), /bytes changed/);
      await assert.rejects(handle.close(), /bytes changed/);
      assert.equal(b.facts.close, 1); assert.equal(fs.readFileSync(marker, 'utf8'), changed); assert.equal(browserOwnerPending(f.state), true);
    } finally { delete globalThis.__browserProviderFake; f.close(); }
  });
  function fakeEncoder() {
    const encoder = new EventEmitter(); encoder.stdin = new PassThrough(); encoder.stdout = new PassThrough(); encoder.stderr = new PassThrough(); encoder.kills = [];
    let closed = false;
    const close = code => { if (closed) return; closed = true; encoder.stdout.end(); setImmediate(() => encoder.emit('close', code)); };
    encoder.kill = signal => { encoder.kills.push(signal); close(-1); };
    encoder.stdin.on('finish', () => { if (!closed) encoder.stdout.write(Buffer.from('SYNTHETIC_WEBM_NOT_A_PLAYBACK_TEST')); close(0); });
    encoder.stdin.resume(); return encoder;
  }
  await test('production recorder uses page frames and an injected async encoder with bounded private output', async () => {
    const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'browser-record-')); fs.chmodSync(directory, 0o700);
    const cdp = new EventEmitter(), calls = []; cdp.send = async (method, args) => { calls.push([method, args]); };
    const receipts = [], encoder = fakeEncoder(), recorder = createBrowserRecorder({ cdp, directory, spawnEncoder: () => encoder, record: async entry => { receipts.push(entry); } });
    try {
      assert.equal((await recorder.start()).durationLimitMs, 120000);
      cdp.emit('Page.screencastFrame', { data: png().toString('base64'), sessionId: 1 });
      await new Promise(resolve => setTimeout(resolve, 130)); const result = await recorder.stop();
      assert.equal(result.status, 'completed'); assert.ok(result.frames >= 1); assert.equal(result.sourceFrames, 1); assert.equal(result.playbackAcceptance, 'pending');
      assert.equal(fs.statSync(path.join(directory, result.file)).mode & 0o777, 0o600); assert.equal(hash(fs.readFileSync(path.join(directory, result.file))), result.sha256);
      assert.ok(calls.some(([method]) => method === 'Page.startScreencast')); assert.ok(calls.some(([method]) => method === 'Page.stopScreencast'));
      assert.equal(encoder.kills.length, 0);
      assert.deepEqual(receipts.map(entry => entry.operation), ['recording_start', 'recording_stop']);
      assert.equal(receipts[1].encoderExit, 0);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });
  await test('recording with no frames is failed and byte overflow stops its own encoder', async () => {
    for (const limit of [64 * 1024 * 1024, 3]) {
      const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'browser-record-')); const cdp = new EventEmitter(); cdp.send = async () => ({});
      const encoder = fakeEncoder(), recorder = createBrowserRecorder({ cdp, directory, spawnEncoder: () => encoder, maxBytes: limit });
      try {
        await recorder.start();
        if (limit === 3) encoder.stdout.write(Buffer.from('overflow'));
        const result = await recorder.stop(); assert.equal(result.status, 'failed'); assert.equal(result.frames, 0);
        if (limit === 3) { assert.equal(result.bytes, 0); assert.equal(result.failureCode, 'recording_byte_limit'); assert.deepEqual(encoder.kills, ['SIGTERM']); }
      } finally { fs.rmSync(directory, { recursive: true, force: true }); }
    }
  });
  await test('recording command and encoder deadlines remain bounded without replaying an unknown stop', async () => {
    for (const variant of ['capture-stop', 'encoder-exit']) {
      const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'browser-record-timeout-'));
      const cdp = new EventEmitter();
      cdp.send = async method => method === 'Page.stopScreencast' && variant === 'capture-stop' ? new Promise(() => {}) : {};
      const encoder = fakeEncoder();
      if (variant === 'encoder-exit') encoder.stdin.end = () => {};
      const recorder = createBrowserRecorder({ cdp, directory, spawnEncoder: () => encoder, commandTimeoutMs: 20, exitTimeoutMs: 20 });
      try {
        await recorder.start();
        if (variant === 'capture-stop') {
          const result = await recorder.stop(); assert.equal(result.status, 'failed'); assert.equal(result.failureCode, 'capture_stop_failed');
        } else {
          await assert.rejects(recorder.stop(), /exit is unknown/);
          await assert.rejects(recorder.start(), /already active/);
          assert.equal(encoder.kills.length, 0, 'an unknown exit never triggers a broad or repeated cleanup action');
          encoder.emit('close', -1); await new Promise(resolve => setImmediate(resolve));
        }
      } finally { fs.rmSync(directory, { recursive: true, force: true }); }
    }
  });
} finally {
  for (const [key, value] of Object.entries(subprocesses)) childProcess[key] = value; syncBuiltinESMExports();
}
