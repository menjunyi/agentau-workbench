import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { inspectCoreBundle, loadCoreInstallation } from '../core-installation.mjs';

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fixture() {
  const temporaryRoot = fs.realpathSync(process.platform === 'darwin' ? '/private/tmp' : os.tmpdir());
  const root = fs.mkdtempSync(path.join(temporaryRoot, 'au-desktop-'));
  fs.chmodSync(root, 0o700);
  const engine = path.join(root, 'e'), workspace = path.join(root, 'w'), state = path.join(root, 's'), home = path.join(root, 'h');
  for (const name of ['e', 'w', 's', 'h', 'c']) fs.mkdirSync(path.join(root, name), { mode: 0o700 });
  for (const entry of fs.readdirSync(sourceRoot, { withFileTypes: true })) {
    if (entry.isFile() && /\.(?:mjs|json)$/.test(entry.name)) fs.copyFileSync(path.join(sourceRoot, entry.name), path.join(engine, entry.name));
    if (entry.isDirectory() && ['scripts', 'skills', 'public', 'desktop'].includes(entry.name)) fs.cpSync(path.join(sourceRoot, entry.name), path.join(engine, entry.name), { recursive: true });
  }
  const profile = {
    schemaVersion: 1, project: { id: 'coding-fixture', label: 'Coding fixture' },
    paths: { workspace, stateRoot: state }, references: null,
    runner: { driver: 'lima', instance: 'coding-fixture-vm', guestWorkspace: workspace,
      runtimeData: '/home/agentau/.local/share/coding-fixture/data', controlRoot: '/home/agentau/.agentau-harness-control/coding-fixture' },
    ports: { uiHost: 19020, gatewayHost: 19021, gatewayGuest: 19121, previewHost: 19027, previewGuest: 19127 },
    applicationEnvironment: { APP_DATA_DIR: 'runtimeData', PORT: 'previewGuestPort' },
    projectSyncExcludes: [], instructions: ['Use only this synthetic coding fixture.'],
  };
  const profileFile = path.join(root, 'c/profile.json');
  fs.writeFileSync(profileFile, JSON.stringify(profile), { mode: 0o600 });
  fs.mkdirSync(path.join(engine, '.local'), { mode: 0o700 });
  const locatorFile = path.join(engine, '.local/core-installation.json');
  const writeLocator = value => fs.writeFileSync(locatorFile, JSON.stringify(value), { mode: 0o600 });
  writeLocator({ version: 1, mode: 'coding-only' });
  fs.renameSync(path.join(engine, 'project-startup.mjs'), path.join(engine, 'fixture-real-startup.mjs'));
  fs.writeFileSync(path.join(engine, 'project-startup.mjs'), `import { resolveStartupProject as actual } from './fixture-real-startup.mjs';
export function resolveStartupProject(options = {}) { return actual({ ...options,
  environment: { AGENTAU_PROFILE: ${JSON.stringify(profileFile)} }, home: ${JSON.stringify(home)}, sourceRoot: ${JSON.stringify(engine)},
  attest: () => ({ fixtureOnly: true }), binderFactory: () => ({ bind: () => ({ verified: true, fixtureOnly: true }) }) }); }
`);
  return { root, engine, workspace, state, profile, locatorFile, writeLocator,
    import: name => import(pathToFileURL(path.join(engine, name))),
    close: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('coding-only locator verifies identity without a native application or signature inspection', () => {
  const f = fixture();
  try {
    const loaded = loadCoreInstallation({ sourceRoot: f.engine, profile: f.profile,
      inspectSignature: () => { throw Error('Native verifier must not run in coding-only mode'); } });
    assert.equal(loaded.verified, true);
    assert.equal(loaded.mode, 'coding-only');
    assert.equal(loaded.applicationPath, null);
    assert.equal(loaded.signatureVerified, false);
    assert.equal(loaded.desktopAvailable, false);
    assert.equal(loaded.tccAuthorizationChecked, false);
    assert.match(loaded.locatorSHA256, /^[a-f0-9]{64}$/);
    assert.throws(() => loadCoreInstallation({ sourceRoot: f.engine, profile: f.profile, expectedLocatorSHA256: 'a'.repeat(64) }), /CORE_LOCATOR_PIN_MISMATCH/);
  } finally { f.close(); }
});

test('coding-only mode rejects mixed native fields, unknown modes and missing explicit selection', () => {
  const f = fixture();
  try {
    for (const value of [
      { version: 1, mode: 'coding-only', applicationPath: '/Applications/Unverified.app' },
      { version: 1, mode: 'coding-only', signatureVerified: true },
      { version: 1, mode: 'coding-only', signature: {} },
      { version: 1, mode: 'portable-desktop', applicationPath: '/Applications/Unverified.app' },
      { version: 1, mode: 'portable-desktop', signatureVerified: true },
      { version: 2, mode: 'coding-only' },
      { version: 1, mode: 'anything' },
    ]) {
      f.writeLocator(value);
      assert.throws(() => loadCoreInstallation({ sourceRoot: f.engine, profile: f.profile }), /INVALID_CORE_LOCATOR/);
    }
    fs.unlinkSync(f.locatorFile);
    assert.throws(() => loadCoreInstallation({ sourceRoot: f.engine, profile: f.profile }));
  } finally { f.close(); }
});

test('portable desktop is an explicit owner choice and never reports a macOS signature', () => {
  const f = fixture();
  try {
    f.writeLocator({ version: 1, mode: 'portable-desktop' });
    const loaded = loadCoreInstallation({ sourceRoot: f.engine, profile: f.profile,
      inspectSignature: () => { throw Error('Portable mode cannot request the macOS signature verifier'); } });
    assert.equal(loaded.mode, 'portable-desktop');
    assert.equal(loaded.applicationPath, null);
    assert.equal(loaded.verified, true);
    assert.equal(loaded.signatureVerified, false);
    assert.equal(loaded.desktopRequested, true);
    assert.equal(loaded.tccAuthorizationChecked, false);
  } finally { f.close(); }
});

test('portable mode exposes only the dependency doctor capability and cannot bypass the macOS helper', async () => {
  const f = fixture();
  try {
    f.writeLocator({ version: 1, mode: 'portable-desktop' });
    const config = await f.import('config.mjs');
    assert.equal(config.DESKTOP_MODE, 'portable-desktop');
    assert.equal(config.DESKTOP_CAPABILITY.mode, 'portable-desktop');
    assert.equal(config.DESKTOP_CAPABILITY.checksOnly, true);
    assert.equal(config.DESKTOP_CAPABILITY.signatureVerified, false);
    assert.equal(config.CORE_NATIVE_APP, null);
    assert.equal(typeof config.DESKTOP_AVAILABLE, 'boolean');
    const tools = await f.import('tools.mjs');
    assert.equal(tools.schemas.some(schema => schema.function.name === 'computer_observe'), config.DESKTOP_AVAILABLE);
    if (process.platform === 'darwin') {
      assert.equal(config.DESKTOP_AVAILABLE, false);
      await assert.rejects(tools.requestComputerPermissions('synthetic'), /macOS.*signed native helper/i);
    }
  } finally { f.close(); }
});

test('native mode still requires the exact signed bundle identity', () => {
  const f = fixture();
  try {
    const app = path.join(f.root, 'Synthetic.app'), executable = path.join(app, 'Contents/MacOS/agentau-computer'), plist = path.join(app, 'Contents/Info.plist');
    fs.mkdirSync(path.dirname(executable), { recursive: true, mode: 0o700 });
    fs.writeFileSync(executable, 'Nonexecuted synthetic helper.\n', { mode: 0o600 });
    fs.writeFileSync(plist, 'Synthetic metadata.\n', { mode: 0o600 });
    const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const signature = { Identifier: 'com.junyi.agentau-computer', CDHash: 'a'.repeat(40), Signature: 'adhoc', TeamIdentifier: 'not set' };
    const locator = { version: 1, applicationPath: app, executableSHA256: digest(executable), infoPlistSHA256: digest(plist), bundleInventorySHA256: inspectCoreBundle(app).sha256, signature };
    f.writeLocator(locator);
    let inspections = 0;
    const inspectSignature = () => { inspections++; return signature; };
    const loaded = loadCoreInstallation({ sourceRoot: f.engine, profile: f.profile, inspectSignature });
    assert.equal(inspections, 1);
    assert.equal(loaded.mode, 'macos-native');
    assert.equal(loaded.signatureVerified, true);
    assert.equal(loaded.applicationPath, app);
    f.writeLocator({ ...locator, executableSHA256: 'b'.repeat(64) });
    assert.throws(() => loadCoreInstallation({ sourceRoot: f.engine, profile: f.profile, inspectSignature }), /CORE_BUNDLE_IDENTITY_MISMATCH/);
    f.writeLocator(locator);
    assert.throws(() => loadCoreInstallation({ sourceRoot: f.engine, profile: f.profile, inspectSignature: () => ({ ...signature, CDHash: 'c'.repeat(40) }) }), /CORE_SIGNATURE_IDENTITY_MISMATCH/);
  } finally { f.close(); }
});

test('coding-only source loads, edits its project, and refuses computer tools and permission API calls', async () => {
  const f = fixture();
  try {
    const config = await f.import('config.mjs');
    assert.equal(config.CORE_NATIVE_APP, null);
    assert.equal(config.DESKTOP_AVAILABLE, false);
    const tools = await f.import('tools.mjs');
    const permissions = await f.import('permissions.mjs');
    assert.equal(tools.schemas.some(schema => schema.function.name.startsWith('computer_')), false);
    assert.equal(permissions.permissionWindowState().available, false);
    assert.equal(permissions.permissionWindowState().open, false);
    await assert.rejects(tools.execute('computer_observe', {}, { session: { id: 'synthetic', computerEnabled: true } }), /unavailable/);
    await assert.rejects(tools.execute('computer_action', {}, { session: { id: 'synthetic', computerEnabled: true } }), /unavailable/);
    await assert.rejects(tools.requestComputerPermissions('synthetic'), /unavailable/);
    await tools.execute('write_file', { path: 'fixture.txt', content: 'Coding tools remain available.\n' });
    assert.equal(fs.readFileSync(path.join(f.workspace, 'fixture.txt'), 'utf8'), 'Coding tools remain available.\n');
    await assert.rejects(tools.execute('write_file', { path: f.locatorFile, content: '{"version":1,"mode":"portable-desktop"}' }), /outside|isolated/i);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.locatorFile, 'utf8')), { version: 1, mode: 'coding-only' });
    let handler;
    const createServer = http.createServer;
    try {
      http.createServer = callback => { handler ||= callback; return { listen() {} }; };
      await f.import('server.mjs');
    } finally { http.createServer = createServer; }
    const request = async (url, method = 'GET', data = undefined) => {
      const req = Readable.from(data === undefined ? [] : [Buffer.from(JSON.stringify(data))]);
      Object.assign(req, { url, method, headers: { host: '127.0.0.1:19020' }, socket: { localPort: 19020 } });
      let status, body;
      await handler(req, { writeHead(code) { status = code; }, end(bytes) { body = JSON.parse(bytes); } });
      return { status, body };
    };
    const state = await request('/api/state?events=paged');
    assert.equal(state.status, 200);
    assert.equal(state.body.capabilities.desktop.available, false);
    assert.equal(state.body.nativeVision.integrated, false);
    const sessionID = state.body.sessions[0].id;
    assert.equal((await request('/api/settings', 'POST', { sessionId: sessionID, computerEnabled: true })).status, 409);
    assert.equal((await request('/api/computer/permissions', 'POST', { sessionId: sessionID })).status, 409);
    assert.equal((await request('/api/settings', 'POST', { sessionId: sessionID, computerEnabled: false })).status, 200);
  } finally { f.close(); }
});
