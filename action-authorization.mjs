import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createHash, randomBytes } from 'node:crypto';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw new Error(message); };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function closed(value, fields) { if (!plain(value) || Object.keys(value).length !== fields.length || fields.some(key => !Object.hasOwn(value, key))) fail('Unexpected action authorization fields'); }
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const ownPrivate = st => st.uid === process.getuid() && !(st.mode & 0o077);
function ancestry(directory) {
  if (!path.isAbsolute(directory) || path.normalize(directory) !== directory || fs.realpathSync(directory) !== directory) fail('Action state must be a canonical directory');
  return [directory, ...function* () { let p = directory; while (path.dirname(p) !== p) { p = path.dirname(p); yield p; } }()].reverse().map(name => {
    const st = fs.lstatSync(name); if (!st.isDirectory() || st.isSymbolicLink()) fail('Action paths cannot use linked ancestors'); return { name, st };
  });
}
function recheck(chain) { for (const { name, st } of chain) { const current = fs.lstatSync(name); if (!current.isDirectory() || current.isSymbolicLink() || !same(st, current)) fail('Action authorization directory identity changed'); } }
function ownerDirectory(directory) { const st = fs.lstatSync(directory); if (!st.isDirectory() || st.isSymbolicLink() || !ownPrivate(st)) fail('Action directories must be owner-only'); return st; }
function token(value, expression) { if (typeof value !== 'string' || !expression.test(value)) fail('Invalid action authorization identifier'); }
function boundedText(value, max) { if (typeof value !== 'string' || value.length > max || value.includes('\0')) fail('Invalid bounded action text'); }
function rect(value) { closed(value, ['x', 'y', 'width', 'height']); if (Object.values(value).some(v => typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 1_000_000) || value.width <= 0 || value.height <= 0) fail('Invalid native action rectangle'); }
function metadata(value, observationID) {
  closed(value, ['version', 'observationID', 'capturedAtUptimeMs', 'display', 'frontmost', 'targets', 'focusedTargetID']);
  if (value.version !== 1 || value.observationID !== observationID || !Number.isFinite(value.capturedAtUptimeMs) || value.capturedAtUptimeMs < 0) fail('Invalid native action provenance');
  closed(value.display, ['id', 'primary', 'bounds']); boundedText(value.display.id, 128); rect(value.display.bounds); if (value.display.primary !== true) fail('Native action requires the primary display');
  closed(value.frontmost, ['pid', 'startedAtMs', 'bundleID', 'window']);
  if (!Number.isSafeInteger(value.frontmost.pid) || value.frontmost.pid < 2 || !Number.isFinite(value.frontmost.startedAtMs) || value.frontmost.startedAtMs <= 0) fail('Invalid frontmost process provenance');
  if (value.frontmost.bundleID !== null) boundedText(value.frontmost.bundleID, 255);
  closed(value.frontmost.window, ['index', 'role', 'label', 'frame']); boundedText(value.frontmost.window.label, 512); rect(value.frontmost.window.frame);
  if (!Number.isSafeInteger(value.frontmost.window.index) || value.frontmost.window.index < 0 || value.frontmost.window.role !== 'AXWindow') fail('Invalid frontmost window provenance');
  if (!Array.isArray(value.targets) || value.targets.length < 1 || value.targets.length > 2) fail('Invalid native action target count');
  const ids = new Set();
  for (const target of value.targets) {
    closed(target, ['id', 'role', 'subrole', 'label', 'frame', 'path', 'enabled', 'protected', 'focused']);
    token(target.id, /^ax-[A-Za-z0-9_-]{1,64}$/); boundedText(target.role, 64); if (target.subrole !== null) boundedText(target.subrole, 64); boundedText(target.label, 256); rect(target.frame);
    if (ids.has(target.id) || target.enabled !== true || target.protected !== false || typeof target.focused !== 'boolean' || target.role === 'AXSecureTextField' || target.subrole === 'AXSecureTextField') fail('A protected or duplicate target cannot be authorized'); ids.add(target.id);
    closed(target.path, ['kind', 'indices']); if (!['focused', 'window_children'].includes(target.path.kind) || !Array.isArray(target.path.indices) || target.path.indices.length > 16 || target.path.indices.some(i => !Number.isSafeInteger(i) || i < 0 || i > 4095) || target.path.kind === 'focused' && target.path.indices.length) fail('Invalid native action locator');
  }
  if (value.focusedTargetID !== null) token(value.focusedTargetID, /^ax-[A-Za-z0-9_-]{1,64}$/);
}
function actionBody(plan) {
  const extras = { click: [], double_click: [], move: [], drag: ['endTargetID'], type: ['text'], key: ['key'], scroll: ['amount'] };
  if (!plain(plan) || !Object.hasOwn(extras, plan.action)) fail('Unsupported authorized action');
  const derived = ['x', 'y', ...(plan.action === 'drag' ? ['end_x', 'end_y'] : [])];
  closed(plan, ['action', 'observationID', 'targetID', ...extras[plan.action], ...derived, 'nativeRevalidationRequired', 'requiredCurrentMetadata']);
  if (plan.nativeRevalidationRequired !== true || derived.some(key => typeof plan[key] !== 'number' || !Number.isFinite(plan[key]))) fail('Native action revalidation is required');
  token(plan.observationID, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i); token(plan.targetID, /^ax-[A-Za-z0-9_-]{1,64}$/);
  metadata(plan.requiredCurrentMetadata, plan.observationID);
  if (!plan.requiredCurrentMetadata.targets.some(target => target.id === plan.targetID)) fail('Action target does not match native provenance');
  if (plan.action === 'drag' && !plan.requiredCurrentMetadata.targets.some(target => target.id === plan.endTargetID)) fail('Drag target does not match native provenance');
  if (plan.action === 'type') boundedText(plan.text, 4096);
  if (plan.action === 'key') boundedText(plan.key, 64);
  if (plan.action === 'scroll' && (!Number.isSafeInteger(plan.amount) || Math.abs(plan.amount) > 1000 || !plan.amount)) fail('Invalid scroll amount');
  const body = { action: plan.action, observationID: plan.observationID, targetID: plan.targetID };
  for (const key of extras[plan.action]) body[key] = plan[key];
  body.requiredCurrentMetadata = structuredClone(plan.requiredCurrentMetadata);
  const serialized = JSON.stringify(body); if (Buffer.byteLength(serialized) > 32768) fail('Authorized body exceeds its bound');
  return serialized;
}

export function createActionAuthorizer(stateDirectory) {
  const epoch = randomBytes(8).toString('hex'), ownerPID = process.pid;
  const entries = new Map(), clients = new Set();
  let server, controlSocket, epochDirectory, chain, socketIdentity, epochIdentity, initialization, closePromise, closedAuthorizer = false, privateDirectories = [];
  function checkDirectories() { recheck(chain); for (const item of privateDirectories) if (!same(ownerDirectory(item.name), item.st)) fail('Action private directory changed'); }
  function permitUnchanged(entry) {
    checkDirectories(); const before = fs.lstatSync(entry.file);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || !ownPrivate(before) || (before.mode & 0o777) !== 0o600 || !same(before, entry.identity) || before.size !== entry.bytes.length) return false;
    const fd = fs.openSync(entry.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const opened = fs.fstatSync(fd); if (!same(before, opened) || opened.size !== before.size) return false;
      const body = Buffer.alloc(entry.bytes.length); let offset = 0;
      while (offset < body.length) { checkDirectories(); const count = fs.readSync(fd, body, offset, body.length - offset, offset); if (!count) return false; offset += count; }
      const after = fs.fstatSync(fd), leaf = fs.lstatSync(entry.file); checkDirectories();
      return body.equals(entry.bytes) && after.size === body.length && same(opened, after) && after.nlink === 1 && ownPrivate(after) && (after.mode & 0o777) === 0o600 && opened.mtimeMs === after.mtimeMs && opened.ctimeMs === after.ctimeMs && same(leaf, after) && leaf.ctimeMs === after.ctimeMs;
    } finally { fs.closeSync(fd); }
  }
  function revoke(entry) {
    entries.delete(entry.nonce); entry.revoked = true; entry.claim?.destroy();
    let removed = false;
    try { if (permitUnchanged(entry)) { fs.unlinkSync(entry.file); removed = true; } } catch {}
    return { revoked: true, permitRemoved: removed, foreignPermitPreserved: !removed && fs.existsSync(entry.file) };
  }
  function receive(socket) {
    if (closedAuthorizer || clients.size >= 64) { socket.destroy(); return; }
    clients.add(socket); socket.on('error', () => {}); socket.on('close', () => clients.delete(socket));
    let chunks = [], total = 0, handled = false;
    const refuse = () => { handled = true; socket.end('{"granted":false}\n'); socket.setTimeout(20, () => socket.destroy()); };
    socket.setTimeout(500, () => socket.destroy());
    socket.on('data', part => {
      if (handled) { socket.destroy(); return; }
      total += part.length; if (total > 1024) { socket.destroy(); return; }
      chunks.push(part); const buffer = Buffer.concat(chunks); const end = buffer.indexOf(10); if (end < 0) return;
      handled = true;
      try {
        if (buffer.subarray(end + 1).toString('utf8').trim()) fail('Multiple claim frames are not allowed');
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, end));
        const claim = JSON.parse(raw); closed(claim, ['nonce', 'bodySHA256', 'epoch', 'ownerPID']);
        const keys = [...raw.matchAll(/"(?:\\.|[^"\\])*"\s*:/g)].map(item => JSON.parse(item[0].slice(0, item[0].lastIndexOf(':')).trim()));
        if (keys.length !== 4 || new Set(keys).size !== 4) fail('Duplicate claim fields');
        token(claim.nonce, /^[a-f0-9]{64}$/); token(claim.bodySHA256, /^[a-f0-9]{64}$/);
        const entry = entries.get(claim.nonce);
        if (closedAuthorizer || !entry || entry.revoked || entry.claim || claim.epoch !== epoch || claim.ownerPID !== ownerPID || claim.bodySHA256 !== entry.bodySHA256 || !permitUnchanged(entry)) fail('Unknown or stale action claim');
        entry.claim = socket; socket.setTimeout(0);
        socket.write(JSON.stringify({ granted: true, nonce: claim.nonce, epoch, bodySHA256: entry.bodySHA256 }) + '\n');
      } catch { refuse(); }
    });
  }
  async function initialize() {
    if (closedAuthorizer) fail('Action authorizer is closed');
    const stateChain = ancestry(stateDirectory); ownerDirectory(stateDirectory); recheck(stateChain);
    const actions = path.join(stateDirectory, 'native-actions');
    try { fs.mkdirSync(actions, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    ownerDirectory(actions); recheck(stateChain);
    epochDirectory = path.join(actions, epoch); controlSocket = path.join(epochDirectory, 's');
    if (Buffer.byteLength(controlSocket) > 100) fail('Private native action socket path exceeds 100 bytes');
    fs.mkdirSync(epochDirectory, { mode: 0o700 }); epochIdentity = ownerDirectory(epochDirectory);
    chain = ancestry(epochDirectory); privateDirectories = [stateDirectory, actions, epochDirectory].map(name => ({ name, st: ownerDirectory(name) }));
    server = net.createServer(receive); server.on('error', () => { for (const entry of entries.values()) revoke(entry); });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(controlSocket, () => { server.removeListener('error', reject); resolve(); }); });
    fs.chmodSync(controlSocket, 0o600); socketIdentity = fs.lstatSync(controlSocket); checkDirectories(); server.unref();
  }
  return {
    async authorize({ sessionID, plan }) {
      token(sessionID, /^[A-Za-z0-9_.:-]{1,128}$/); const bodyJSON = actionBody(plan);
      if (closedAuthorizer) fail('Action authorizer is closed');
      if (!initialization) initialization = initialize(); await initialization;
      if (closedAuthorizer || entries.size >= 64) fail('Action authorization is closed or full');
      checkDirectories(); const nonce = randomBytes(32).toString('hex'), bodySHA256 = digest(bodyJSON), file = path.join(epochDirectory, nonce + '.json');
      const bytes = Buffer.from(JSON.stringify({ version: 1, nonce, bodySHA256, controlSocket, epoch, ownerPID }));
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      let identity;
      try { fs.writeFileSync(fd, bytes); identity = fs.fstatSync(fd); if (!identity.isFile() || identity.nlink !== 1 || !ownPrivate(identity)) fail('Invalid private native permit'); } finally { fs.closeSync(fd); }
      checkDirectories(); const entry = { sessionID, nonce, bodySHA256, file, bytes, identity, claim: null, revoked: false }; entries.set(nonce, entry);
      const request = Object.freeze({ version: 1, bodyJSON, authorizationFile: file, nonce, controlSocket, epoch, ownerPID });
      return { request, revoke: () => revoke(entry) };
    },
    close() {
      if (closePromise) return closePromise;
      closedAuthorizer = true;
      closePromise = (async () => {
      if (initialization) try { await initialization; } catch {}
      const permits = [...entries.values()].map(revoke); for (const socket of clients) socket.destroy();
      if (!server) return { closed: true, permits };
      try { checkDirectories(); const current = fs.lstatSync(controlSocket); if (!current.isSocket() || !same(current, socketIdentity)) throw Error('changed'); }
      catch {
        server.unref();
        // libuv may unlink its original path during later process cleanup.
        // This branch makes no unknown-path deletion now and cannot promise CAS
        // against another host process running under the same user identity.
        return { closed: false, permits, socketIdentityChanged: true, preservedPath: controlSocket, unreferencedListenerUntilExit: true, nodeExitMayUnlinkChangedSocket: true };
      }
      await new Promise(resolve => server.close(resolve));
      let removedDirectory = false;
      try { recheck(chain.slice(0, -1)); if (same(fs.lstatSync(epochDirectory), epochIdentity)) { fs.rmdirSync(epochDirectory); removedDirectory = true; } } catch {}
      return { closed: true, permits, removedDirectory };
      })();
      return closePromise;
    },
  };
}
