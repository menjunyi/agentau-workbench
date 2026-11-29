import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { profileFixture } from './fixtures/profile-fixture.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const originalChildren = Object.fromEntries(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork'].map(name => [name, childProcess[name]]));
let childCalls = 0;
for (const name of Object.keys(originalChildren)) childProcess[name] = () => { childCalls++; throw Error('No subprocess, VM or helper is permitted in this fixture'); };
syncBuiltinESMExports();
const fixture = await profileFixture({ prefix: 'saved-edit-' });
const oldKey = process.env.AGENTAUS_API_KEY;
process.env.AGENTAUS_API_KEY = 'SYNTHETIC_SAVED_EDIT_KEY';
const { execute } = await fixture.import('tools.mjs');
const { withWorkspaceMutation } = await fixture.import('workspace-mutations.mjs');
const context = { session: { loadedSkills: [] } };
const file = name => path.join(fixture.workspace, name);
const put = (name, content, mode = 0o640) => { fs.writeFileSync(file(name), content); fs.chmodSync(file(name), mode); return file(name); };
const current = name => { const bytes = fs.readFileSync(file(name)), st = fs.statSync(file(name), { bigint: true }); return { sha256: hash(bytes), bytes: bytes.length, inode: st.ino, mode: st.mode, mtime: st.mtimeNs, ctime: st.ctimeNs }; };
const edit = (name, old_string, new_string, extra = {}) => execute('edit_file', { path: name, old_string, new_string }, { ...context, ...extra });
const replace = (name, expected_sha256, replacement_lines) => execute('replace_lines', { path: name, expected_sha256, start_line: 2, end_line: 2, replacement_lines }, context);

try {
  await test('edit_file returns actual saved multibyte bytes and SHA with safe metadata only', async () => {
    put('unicode.txt', 'Start\ncafé old\nEnd\n'); const before = current('unicode.txt');
    const result = await edit('unicode.txt', 'café old', 'café rocket 🚀');
    const actual = fs.readFileSync(file('unicode.txt')), after = current('unicode.txt');
    assert.deepEqual(result, { path: file('unicode.txt'), saved: true, sha256: hash(actual), bytes: actual.length });
    assert.equal(actual.toString(), 'Start\ncafé rocket 🚀\nEnd\n');
    assert.notEqual(result.bytes, actual.toString().length);
    assert.equal(after.inode, before.inode); assert.equal(after.mode, before.mode);
    assert.equal(JSON.stringify(result).includes('café'), false);
  });
  await test('edit_file no-op keeps the exact prior receipt and does not claim new saved metadata', async () => {
    put('noop.txt', 'Unchanged 🚀'); const before = current('noop.txt');
    const result = await edit('noop.txt', 'Unchanged', 'Unchanged');
    assert.deepEqual(result, { path: file('noop.txt'), saved: false, no_change: true, message: 'old_string and new_string are identical; no file was changed' });
    assert.equal(Object.hasOwn(result, 'sha256'), false); assert.equal(Object.hasOwn(result, 'bytes'), false);
    assert.deepEqual(current('noop.txt'), before);
  });
  await test('edit_file stale exact-match refusal preserves the file and has no success result', async () => {
    put('stale.txt', 'A newer version'); const before = current('stale.txt'); let returned;
    await assert.rejects(async () => { returned = await edit('stale.txt', 'Missing old version', 'Replacement'); }, /Expected one exact match, found 0/);
    assert.equal(returned, undefined); assert.deepEqual(current('stale.txt'), before);
  });
  await test('edit_file read-only and symlink refusals preserve existing permission and scope semantics', async () => {
    put('readonly.txt', 'Owner protected', 0o400); const before = current('readonly.txt');
    await assert.rejects(() => edit('readonly.txt', 'protected', 'changed'), /EACCES|EPERM|permission/i);
    assert.deepEqual(current('readonly.txt'), before);
    const outside = path.join(fixture.root, 'outside.txt'); fs.writeFileSync(outside, 'Outside sentinel');
    fs.symlinkSync(outside, file('linked.txt'));
    await assert.rejects(() => edit('linked.txt', 'sentinel', 'changed'), /outside|symlink|link/i);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'Outside sentinel');
  });
  await test('edit_file verifies the actual file and refuses a post-write mismatch without rollback or success hash', async () => {
    put('changed-after-write.txt', 'Before value'); const originalWrite = fs.writeFileSync; let intercepted = 0, returned;
    fs.writeFileSync = function (target, ...args) {
      const result = originalWrite.call(this, target, ...args);
      if (target === file('changed-after-write.txt')) { intercepted++; originalWrite.call(this, target, 'Independent writer value'); }
      return result;
    };
    try {
      await assert.rejects(async () => { returned = await edit('changed-after-write.txt', 'Before', 'Intended'); }, /write completed but saved-file bytes could not be confirmed.*do not automatically replay/);
      assert.equal(intercepted, 1); assert.equal(returned, undefined);
      assert.equal(fs.readFileSync(file('changed-after-write.txt'), 'utf8'), 'Independent writer value');
    } finally { fs.writeFileSync = originalWrite; }
  });
  await test('edit_file metadata preserves an existing larger-output edit instead of adding a 2 MiB output limit', async () => {
    put('larger-output.txt', 'Replace me');
    const replacement = 'a'.repeat(2 * 1024 * 1024 + 31) + '🚀';
    const result = await edit('larger-output.txt', 'Replace me', replacement);
    const actual = fs.readFileSync(file('larger-output.txt'));
    assert.equal(result.saved, true); assert.equal(result.bytes, actual.length); assert.equal(result.sha256, hash(actual));
    assert.equal(actual.toString(), replacement);
  });
  await test('replace_lines already reports verified committed multibyte bytes while preserving BOM, CRLF and mode', async () => {
    put('lines.txt', '\uFEFFHeader\r\nOld café\r\nTail\r\n'); const before = current('lines.txt');
    const result = await replace('lines.txt', before.sha256, ['New café 🚀']);
    const actual = fs.readFileSync(file('lines.txt')), after = current('lines.txt');
    assert.equal(result.saved, true); assert.equal(result.bytes, actual.length); assert.equal(result.sha256, hash(actual));
    assert.equal(result.previousSHA256, before.sha256); assert.equal(actual.toString(), '\uFEFFHeader\r\nNew café 🚀\r\nTail\r\n');
    assert.equal(result.verification, 'replacement_bytes_read_back_before_atomic_rename');
    assert.equal(after.mode, before.mode); assert.notEqual(after.inode, before.inode);
  });
  await test('replace_lines stale guard returns no misleading success hash and preserves the current file', async () => {
    put('stale-lines.txt', 'Head\nCurrent\nTail\n'); const before = current('stale-lines.txt'); let returned;
    await assert.rejects(async () => { returned = await replace('stale-lines.txt', hash('Older bytes'), ['Replacement']); }, error => error.code === 'STALE_SOURCE');
    assert.equal(returned, undefined); assert.deepEqual(current('stale-lines.txt'), before);
  });
  await test('replace_lines no-op keeps its existing snapshot hash and does not claim a new save', async () => {
    put('noop-lines.txt', 'Head\nSame café\nTail\n'); const before = current('noop-lines.txt');
    const result = await replace('noop-lines.txt', before.sha256, ['Same café']);
    assert.equal(result.saved, false); assert.equal(result.no_change, true); assert.equal(result.sha256, before.sha256);
    assert.equal(Object.hasOwn(result, 'bytes'), false); assert.deepEqual(current('noop-lines.txt'), before);
  });
  await test('replace_lines rejects corrupted private-FD bytes before atomic commit rather than attesting intended bytes', async () => {
    put('readback-lines.txt', 'Head\nOld\nTail\n'); const before = current('readback-lines.txt');
    const originalWrite = fs.writeSync; let writes = 0, returned;
    fs.writeSync = function (fd, buffer, ...args) { const changed = Buffer.from(buffer); changed[0] ^= 1; writes++; return originalWrite.call(this, fd, changed, ...args); };
    try {
      await assert.rejects(async () => { returned = await replace('readback-lines.txt', before.sha256, ['Replacement']); }, error => error.code === 'EDIT_WRITE_FAILED');
      assert.ok(writes > 0); assert.equal(returned, undefined); assert.deepEqual(current('readback-lines.txt'), before);
      assert.equal(fs.readdirSync(fixture.workspace).some(name => name.startsWith('.agentau-edit-')), false);
    } finally { fs.writeSync = originalWrite; }
  });
  await test('edit_file still waits for the actual shared workspace queue before writing or verifying', async () => {
    put('queued.txt', 'Pending original'); let release, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const blocker = withWorkspaceMutation(() => { entered(); return new Promise(resolve => { release = resolve; }); });
    await ready; const pending = edit('queued.txt', 'original', 'verified');
    await new Promise(resolve => setImmediate(resolve)); assert.equal(fs.readFileSync(file('queued.txt'), 'utf8'), 'Pending original');
    release(); await blocker; const result = await pending;
    assert.equal(result.sha256, current('queued.txt').sha256); assert.equal(result.saved, true);
  });
  await test('Stop while queued rejects without a write or saved metadata', async () => {
    put('stopped.txt', 'Stop unchanged'); const before = current('stopped.txt'); let release, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const blocker = withWorkspaceMutation(() => { entered(); return new Promise(resolve => { release = resolve; }); });
    await ready; const controller = new AbortController();
    const pending = edit('stopped.txt', 'unchanged', 'changed', { signal: controller.signal });
    controller.abort(); await assert.rejects(pending, error => error.name === 'AbortError');
    release(); await blocker; assert.deepEqual(current('stopped.txt'), before);
  });
  assert.equal(childCalls, 0);
} finally {
  if (oldKey === undefined) delete process.env.AGENTAUS_API_KEY; else process.env.AGENTAUS_API_KEY = oldKey;
  fixture.close();
  for (const [name, value] of Object.entries(originalChildren)) childProcess[name] = value;
  syncBuiltinESMExports();
}
