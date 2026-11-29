import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import net from 'node:net';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const deny = () => { throw Error('No real network, VM, browser, provider or subprocess is allowed'); };
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) child[name] = deny;
net.createConnection = deny; net.connect = deny; net.Socket.prototype.connect = deny; net.Server.prototype.listen = deny;
globalThis.fetch = deny; syncBuiltinESMExports();
const { createBrowserPreviewDiscovery } = await import('../browser-previews.mjs');
const { createBrowserController } = await import('../browser-controller.mjs');
const tools = fs.readFileSync(new URL('../tools.mjs', import.meta.url), 'utf8');
const hash = value => createHash('sha256').update(value).digest('hex');
const job = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const clock = 2000000000000;
const project = () => ({ preview: { url: 'http://127.0.0.1:4527' }, bindingSHA256: 'b'.repeat(64), profileSHA256: 'c'.repeat(64), driver: { instance: 'synthetic-project', contractSHA256: 'd'.repeat(64) } });
const session = () => ({ id: 'new-foreground-session', browserEnabled: true, computerEnabled: false });
const record = (overrides = {}) => ({ id: job, runner: 'lima', background: true, status: 'running', instance: 'synthetic-project',
  bindingSHA256: 'b'.repeat(64), profileSHA256: 'c'.repeat(64), driverContractSHA256: 'd'.repeat(64),
  guestPid: 101, guestSupervisorPid: 100, creatorSessionID: 'older-foreground-session', ...overrides });
const proof = (id = job, overrides = {}) => ({ jobID: id, previewURL: 'http://127.0.0.1:4527', bindingSHA256: 'b'.repeat(64), driverContractSHA256: 'd'.repeat(64),
  ownedListener: true, ownershipCheckedBeforeAndAfter: true, hostForwardOwnershipCheckedBeforeAndAfter: true,
  hostForwardIdentitySHA256: 'e'.repeat(64), previewIdentitySHA256: 'f'.repeat(64), observedAt: new Date(clock).toISOString(),
  pages: [{ path: '/health', status: 200, bytesRead: 10, bodySHA256: '1'.repeat(64), truncated: false },
    { path: '/', status: 200, bytesRead: 20, bodySHA256: '2'.repeat(64), truncated: false }], ...overrides });
function fixture(records = [record()], verifier) {
  const cache = new Map(records.map(rec => [rec.id, rec])), calls = [];
  let getters = 0, current = clock;
  const discover = createBrowserPreviewDiscovery({ project: project(), records: () => { getters++; return cache; }, now: () => current,
    verify: async (rec, options) => { calls.push({ rec, options }); return verifier ? verifier(rec, options) : proof(rec.id); } });
  return { cache, calls, discover, get getters() { return getters; }, setNow: value => { current = value; } };
}

test('closed no-argument and trusted browser opt-in gates run before cache or verifier access', async () => {
  const f = fixture();
  for (const args of [undefined, null, [], { id: job }, { url: 'http://foreign/' }]) await assert.rejects(f.discover(args, { session: session() }), /accepts no arguments/);
  for (const value of [undefined, { id: 'off', browserEnabled: false }, { id: 'off', browserEnabled: 1 }, { browserEnabled: true }])
    await assert.rejects(f.discover({}, { session: value }), /off for this session/);
  assert.equal(f.getters, 0); assert.equal(f.calls.length, 0);
});

test('every foreign or malformed structured record is filtered before any verifier', async () => {
  const variants = [{ id: '../bad' }, { id: 'x'.repeat(36) }, { runner: 'host' }, { background: false }, { background: 1 },
    { status: 'starting' }, { status: 'exited' }, { instance: 'another-project' }, { bindingSHA256: '0'.repeat(64) },
    { profileSHA256: '0'.repeat(64) }, { profileSHA256: undefined, profileID: 'synthetic-project' },
    { driverContractSHA256: '0'.repeat(64) }, { guestPid: undefined, pid: 101 }, { guestSupervisorPid: 0 }];
  for (const changes of variants) {
    const f = fixture([record(changes)]); const value = await f.discover({}, { session: session() });
    assert.equal(value.previews.length, 0); assert.equal(f.calls.length, 0);
  }
  const f = fixture(); const rec = f.cache.get(job); f.cache.delete(job); f.cache.set(second, rec);
  assert.equal((await f.discover({}, { session: session() })).previews.length, 0); assert.equal(f.calls.length, 0);
});

test('same-project jobs from another foreground session return only the closed verified projection', async () => {
  const rec = record({ command: 'SYNTHETIC_SECRET_COMMAND', output: 'SYNTHETIC_SECRET_OUTPUT', logFile: '/synthetic/private/log', previewURL: 'http://foreign/' });
  const f = fixture([rec], value => proof(value.id, { output: 'SYNTHETIC_SECRET_OUTPUT', location: 'http://secret/' }));
  const value = await f.discover({}, { session: session() });
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].rec, rec); assert.equal(f.calls[0].options.signal.aborted, false);
  assert.deepEqual(value, { previews: [{ jobID: job, origin: 'http://127.0.0.1:4527', observedAt: new Date(clock).toISOString(),
    pages: [{ path: '/health', status: 200, redirectRejected: false }, { path: '/', status: 200, redirectRejected: false }] }],
    complete: true, unverified: 0, advisory: true, atomic: false });
  assert.doesNotMatch(JSON.stringify(value), /SECRET|command|output|logFile|creatorSession|bodySHA|location|foreign/);
});

test('proof must retain every existing attach ownership bracket, matching ID and fingerprint', async () => {
  for (const changes of [{ jobID: second }, { bindingSHA256: '0'.repeat(64) }, { driverContractSHA256: '0'.repeat(64) },
    { ownedListener: false }, { ownershipCheckedBeforeAndAfter: false }, { hostForwardOwnershipCheckedBeforeAndAfter: false },
    { hostForwardIdentitySHA256: 'bad' }, { previewIdentitySHA256: undefined }, { hostForwardIdentitySHA256: 0 },
    { previewURL: 'http://127.0.0.1:9999' }, { observedAt: 'bad' }, { pages: [] },
    { pages: [{ path: '/', status: 200 }, { path: '/', status: 200 }] }, { pages: [{ path: '/health', status: 200 }, { path: '/', status: 999 }] }]) {
    const f = fixture([record()], () => proof(job, changes)); const value = await f.discover({}, { session: session() });
    assert.deepEqual(value, { previews: [], complete: false, unverified: 1, advisory: true, atomic: false });
  }
});

test('owned redirect and error statuses stay visible without body or Location leakage', async () => {
  const f = fixture([record()], () => proof(job, { pages: [{ path: '/health', status: 503, body: 'SYNTHETIC_SECRET' },
    { path: '/', status: 302, redirectRejected: true, location: 'http://secret/' }] }));
  const value = await f.discover({}, { session: session() });
  assert.equal(value.previews.length, 1); assert.equal(value.complete, true);
  assert.deepEqual(value.previews[0].pages, [{ path: '/health', status: 503, redirectRejected: false }, { path: '/', status: 302, redirectRejected: true }]);
  assert.doesNotMatch(JSON.stringify(value), /SECRET|location|secret/);
  const invalid = fixture([record()], () => proof(job, { pages: [{ path: '/health', status: 200 }, { path: '/', status: 302 }] }));
  assert.equal((await invalid.discover({}, { session: session() })).previews.length, 0);
});

test('stale, future and noncanonical dates do not yield verified results', async () => {
  for (const observedAt of [new Date(clock - 5001).toISOString(), new Date(clock + 1).toISOString(), '2026-02-31T00:00:00.000Z']) {
    const f = fixture([record()], () => proof(job, { observedAt }));
    assert.equal((await f.discover({}, { session: session() })).previews.length, 0);
  }
});

test('cache and candidate bounds refuse before verification rather than silently choosing a job', async () => {
  const f = fixture(); for (let i = 0; i < 256; i++) f.cache.set('foreign-' + i, record({ status: 'exited' }));
  await assert.rejects(f.discover({}, { session: session() }), /cache bound exceeded/); assert.equal(f.calls.length, 0);
  const many = fixture([]);
  for (let i = 1; i <= 5; i++) { const id = String(i).repeat(8) + '-1111-4111-8111-111111111111'; many.cache.set(id, record({ id })); }
  await assert.rejects(many.discover({}, { session: session() }), /candidate bound exceeded/); assert.equal(many.calls.length, 0);
});

test('replaced, exited or re-bound cached records cannot survive verification', async () => {
  for (const change of ['replace', 'exit', 'binding']) {
    let f; f = fixture([record()], rec => { if (change === 'replace') f.cache.set(job, { ...rec }); else if (change === 'exit') rec.status = 'exited'; else rec.bindingSHA256 = '0'.repeat(64); return proof(); });
    const value = await f.discover({}, { session: session() }); assert.equal(value.previews.length, 0); assert.equal(value.complete, false);
  }
});

test('pre-cancel and in-flight cancel stop enumeration with no returned authority or second verification', async () => {
  const controller = new AbortController(); controller.abort(); const f = fixture();
  await assert.rejects(f.discover({}, { session: session(), signal: controller.signal }), error => error.name === 'AbortError');
  assert.equal(f.calls.length, 0); assert.equal(f.getters, 0);
  const active = new AbortController(); const g = fixture([record(), record({ id: second })], (_rec, { signal }) => { assert.equal(signal.aborted, false); active.abort(); return proof(); });
  await assert.rejects(g.discover({}, { session: session(), signal: active.signal }), error => error.name === 'AbortError');
  assert.equal(g.calls.length, 1);
});

test('deadline and opt-out during verification fail closed before the next candidate', async () => {
  let f; f = fixture([record(), record({ id: second })], () => { f.setNow(clock + 30001); return proof(); });
  await assert.rejects(f.discover({}, { session: session() }), /deadline/); assert.equal(f.calls.length, 1);
  const s = session(); const g = fixture([record(), record({ id: second })], () => { s.browserEnabled = false; return proof(); });
  await assert.rejects(g.discover({}, { session: s }), /off for this session/); assert.equal(g.calls.length, 1);
});

test('verifier failures and partial results expose only bounded incomplete metadata', async () => {
  const f = fixture([record(), record({ id: second })], rec => { if (rec.id === job) throw Error('SYNTHETIC_SECRET_FAILURE http://private/'); return proof(second); });
  const value = await f.discover({}, { session: session() });
  assert.equal(value.previews.length, 1); assert.equal(value.previews[0].jobID, second);
  assert.equal(value.complete, false); assert.equal(value.unverified, 1); assert.doesNotMatch(JSON.stringify(value), /SECRET|private|failure/);
});

test('actual tools schema is closed and its execute route enforces the real discovery gate', async () => {
  const spec = tools.slice(tools.indexOf('const spec = '), tools.indexOf('const str = '));
  const call = tools.match(/^  spec\("browser_previews",[^\n]+/m)[0].trim().replace(/,$/, '');
  const schema = vm.runInNewContext(spec + '\n' + call);
  assert.equal(schema.function.name, 'browser_previews'); assert.equal(schema.function.parameters.type, 'object');
  assert.equal(schema.function.parameters.additionalProperties, false);
  assert.equal(Object.keys(schema.function.parameters.properties).length, 0); assert.equal(schema.function.parameters.required.length, 0);
  const start = tools.indexOf('export async function execute('), end = tools.indexOf('const browserPreviews = ', start);
  const code = tools.slice(start, end).replace('export async function execute', 'async function execute');
  const f = fixture(); const routes = vm.runInNewContext(code + '\n({execute})', { browserPreviews: f.discover, withWorkspaceMutation: deny });
  await assert.rejects(routes.execute('browser_previews', {}, { session: { id: 'off', browserEnabled: false } }), /off for this session/);
  assert.equal(f.calls.length, 0); assert.equal(f.getters, 0);
  assert.equal((await routes.execute('browser_previews', {}, { session: session() })).previews[0].jobID, job);
  assert.equal(f.calls.length, 1);
});

test('unchanged actual attach reattests the selected ID after discovery before browser_open', async () => {
  const start = tools.indexOf('  attach: async (id, options) => {'), end = tools.indexOf('  launch:', start), segment = tools.slice(start, end);
  assert.equal(hash(segment), '644bf1482ca38643d5b4f3dd9be898b3e34d4e4c9ed762ae9ac23c5a3bb88705');
  const source = segment.trim().replace(/^attach:\s*/, '').replace(/,$/, '');
  const cache = new Map([[job, record()]]); let verifies = 0, launches = 0, wrongID = false;
  const verify = async rec => { verifies++; assert.equal(rec.id, job); return proof(wrongID ? second : job); };
  const discovery = createBrowserPreviewDiscovery({ project: project(), records: () => cache, verify, now: () => clock });
  assert.equal((await discovery({}, { session: session() })).previews[0].jobID, job); assert.equal(verifies, 1); assert.equal(launches, 0);
  const attach = vm.runInNewContext('(' + source + ')', { processes: cache, PROJECT: project(), vmPreviewStatus: verify });
  const controller = createBrowserController({ project: project(), attach, analyse: deny, launch: async ({ width }) => {
    launches++; return { context: async () => ({ browserEpoch: 'a'.repeat(32), pageID: 'synthetic-page', generation: 0, url: project().preview.url + '/', width, height: 900, deviceScaleFactor: 1 }), recordingState: () => ({ status: 'off' }), close: async () => ({ closed: true }) };
  } });
  wrongID = true;
  await assert.rejects(controller.open(session(), { jobID: job, width: 1280 }), /attachment is unavailable/);
  assert.equal(verifies, 2); assert.equal(launches, 0);
  wrongID = false;
  assert.equal((await controller.open(session(), { jobID: job, width: 1280 })).opened, true);
  assert.equal(verifies, 4); assert.equal(launches, 1);
  await controller.close(session().id);
});
