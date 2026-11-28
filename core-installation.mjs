import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readOwnerJSON, validateProjectProfile, contains } from './project-profile.mjs';

export const CORE_LOCATOR_RELATIVE = '.local/core-installation.json';
const fail = code => { throw Object.assign(new Error(code), { code }); };
const hash = value => createHash('sha256').update(value).digest('hex');
const hex = (value, length = 64) => typeof value === 'string' && new RegExp('^[a-f0-9]{' + length + '}$').test(value);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, names) => { if (!plain(value) || Object.keys(value).length !== names.length || names.some(name => !Object.hasOwn(value, name))) fail('INVALID_CORE_LOCATOR_SCHEMA'); };
const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
const identity = stat => [stat.dev, stat.ino, stat.uid, stat.mode, stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs];
const same = (a, b) => identity(a).every((value, i) => value === identity(b)[i]);
function canonicalPath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || path.normalize(value) !== value || value === '/' || Buffer.byteLength(value) > 4096 || /[\x00-\x1f\x7f\\$~]/.test(value)) fail('INVALID_CORE_INSTALLATION_PATH');
  return value;
}
function noOverlap(first, second) { if (contains(first, second) || contains(second, first)) fail('CORE_INSTALLATION_OVERLAPS_PROJECT_WRITES'); }
function chain(directory, io) {
  const entries = []; let current = path.parse(directory).root;
  for (const part of ['', ...directory.slice(current.length).split(path.sep).filter(Boolean)]) {
    if (part) current = path.join(current, part);
    const stat = io.lstatSync(current, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || ((stat.mode & 0o022n) !== 0n && !((stat.mode & 0o1000n) !== 0n && stat.uid === 0n))) fail('UNSAFE_CORE_INSTALLATION_ANCESTOR');
    entries.push({ path: current, stat });
  }
  return entries;
}
function recheck(entries, io) {
  for (const entry of entries) {
    const stat = io.lstatSync(entry.path, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || ['dev','ino','uid','mode'].some(key => stat[key] !== entry.stat[key])) fail('CORE_INSTALLATION_ANCESTOR_CHANGED');
  }
}
function codePointOrder(a, b) {
  const left = Array.from(a, value => value.codePointAt(0)), right = Array.from(b, value => value.codePointAt(0));
  for (let i = 0; i < Math.min(left.length, right.length); i++) if (left[i] !== right[i]) return left[i] - right[i];
  return left.length - right.length;
}
// Match json.dumps(rows, sort_keys=True) used by the frozen bundle inventory:
// ASCII escaping, sorted object keys and Python's default separator spaces.
export function bundleInventorySerialization(value) {
  if (typeof value === 'string') return JSON.stringify(value).replace(/[\u007f-\uffff]/g, character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
  if (Array.isArray(value)) return '[' + value.map(bundleInventorySerialization).join(', ') + ']';
  if (plain(value)) return '{' + Object.keys(value).sort(codePointOrder).map(key => bundleInventorySerialization(key) + ': ' + bundleInventorySerialization(value[key])).join(', ') + '}';
  if (Number.isSafeInteger(value) || value === null || typeof value === 'boolean') return JSON.stringify(value);
  fail('INVALID_CORE_INVENTORY_VALUE');
}

export function inspectCoreBundle(applicationPath, { io = fs, uid = process.getuid(), originalChain = null } = {}) {
  canonicalPath(applicationPath);
  const inherited = originalChain || chain(applicationPath, io);
  if (inherited.at(-1)?.path !== applicationPath) fail('INVALID_CORE_APPLICATION_ANCHOR');
  recheck(inherited, io);
  if (io.realpathSync(applicationPath) !== applicationPath) fail('NONCANONICAL_CORE_APPLICATION');
  const rows = []; let total = 0;
  const add = row => { if (rows.length >= 1024) fail('CORE_BUNDLE_ENTRY_LIMIT'); rows.push(row); };
  function walk(directory, ancestors) {
    recheck(ancestors, io);
    const directoryStat = io.lstatSync(directory, { bigint: true });
    if (directoryStat.uid !== BigInt(uid) || directoryStat.mode & 0o022n) fail('UNSAFE_CORE_BUNDLE_DIRECTORY');
    add({ path: directory === applicationPath ? '.' : path.relative(applicationPath, directory), kind: 'directory', mode: Number(directoryStat.mode & 0o777n) });
    const names = io.readdirSync(directory).sort(codePointOrder); recheck(ancestors, io);
    for (const name of names) {
      recheck(ancestors, io);
      const file = path.join(directory, name), leaf = io.lstatSync(file, { bigint: true });
      recheck(ancestors, io);
      if (leaf.isSymbolicLink()) fail('CORE_BUNDLE_SYMLINK_DENIED');
      if (leaf.isDirectory()) { walk(file, [...ancestors, { path: file, stat: leaf }]); continue; }
      if (!leaf.isFile() || leaf.nlink !== 1n || leaf.uid !== BigInt(uid) || (leaf.mode & 0o022n) !== 0n || leaf.size > 16777216n || total + Number(leaf.size) > 134217728) fail('UNSAFE_CORE_BUNDLE_FILE');
      let descriptor;
      try {
        recheck(ancestors, io);
        descriptor = io.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        const opened = io.fstatSync(descriptor, { bigint: true });
        if (!opened.isFile() || !same(leaf, opened)) fail('CORE_BUNDLE_FILE_CHANGED_BEFORE_READ');
        recheck(ancestors, io);
        const digest = createHash('sha256'), buffer = Buffer.alloc(65536); let offset = 0;
        while (offset < Number(opened.size)) {
          recheck(ancestors, io);
          const count = io.readSync(descriptor, buffer, 0, Math.min(buffer.length, Number(opened.size) - offset), offset);
          if (!count) fail('CORE_BUNDLE_FILE_CHANGED_DURING_READ'); digest.update(buffer.subarray(0, count)); offset += count;
        }
        recheck(ancestors, io);
        if (!same(opened, io.fstatSync(descriptor, { bigint: true })) || !same(opened, io.lstatSync(file, { bigint: true }))) fail('CORE_BUNDLE_FILE_CHANGED_DURING_READ');
        total += offset;
        add({ path: path.relative(applicationPath, file), kind: 'file', mode: Number(leaf.mode & 0o777n), bytes: offset, sha256: digest.digest('hex') });
      } finally { if (descriptor !== undefined) io.closeSync(descriptor); }
    }
    recheck(ancestors, io);
    if (JSON.stringify(names) !== JSON.stringify(io.readdirSync(directory).sort(codePointOrder))) fail('CORE_BUNDLE_ENTRY_SET_CHANGED');
    recheck(ancestors, io);
  }
  walk(applicationPath, inherited);
  if (!rows.some(row => row.path === 'Contents/MacOS/agentau-computer' && row.kind === 'file') || !rows.some(row => row.path === 'Contents/Info.plist' && row.kind === 'file')) fail('CORE_BUNDLE_REQUIRED_FILE_MISSING');
  return freeze({ files: rows, sha256: hash(bundleInventorySerialization(rows)) });
}

export function verifyCoreSignature(applicationPath, { recheckApplication = () => {} } = {}) {
  const options = { encoding: 'utf8', timeout: 10000, maxBuffer: 65536, env: { PATH: '/usr/bin:/bin', LANG: 'C' } };
  recheckApplication();
  const verified = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', applicationPath], options);
  recheckApplication();
  if (verified.error || verified.signal || verified.status !== 0) fail('CORE_SIGNATURE_VERIFICATION_FAILED');
  const described = spawnSync('/usr/bin/codesign', ['-d', '--verbose=4', applicationPath], options);
  recheckApplication();
  if (described.error || described.signal || described.status !== 0 || typeof described.stderr !== 'string') fail('CORE_SIGNATURE_INSPECTION_FAILED');
  const signature = {}, names = ['Identifier','CDHash','Signature','TeamIdentifier'];
  for (const line of described.stderr.split(/\r?\n/)) {
    const at = line.indexOf('='), key = at < 0 ? '' : line.slice(0, at);
    if (!names.includes(key)) continue;
    if (Object.hasOwn(signature, key)) fail('DUPLICATE_CORE_SIGNATURE_FIELD');
    signature[key] = line.slice(at + 1);
  }
  return signature;
}

export function loadCoreInstallation({ sourceRoot, profile, uid = process.getuid(), io = fs, inspectSignature = verifyCoreSignature, expectedLocatorSHA256 } = {}) {
  if (expectedLocatorSHA256 !== undefined && !hex(expectedLocatorSHA256)) fail('INVALID_CORE_LOCATOR_PIN');
  canonicalPath(sourceRoot); const selected = validateProjectProfile(profile);
  const parent = path.join(sourceRoot, '.local'), locatorPath = path.join(parent, 'core-installation.json');
  for (const root of [selected.paths.workspace, selected.paths.stateRoot]) noOverlap(parent, root);
  const locatorChain = chain(parent, io);
  const locatorIO = { ...io, openSync(...args) { recheck(locatorChain, io); return io.openSync(...args); }, readSync(...args) { recheck(locatorChain, io); return io.readSync(...args); } };
  const readLocator = () => { recheck(locatorChain, io); return readOwnerJSON(locatorPath, { uid, io: locatorIO }); };
  const loaded = readLocator();
  if (expectedLocatorSHA256 !== undefined && expectedLocatorSHA256 !== loaded.fileSHA256) fail('CORE_LOCATOR_PIN_MISMATCH');
  const locator = loaded.value;
  if (locator.mode === 'coding-only' || locator.mode === 'portable-desktop') {
    exact(locator, ['version', 'mode']);
    if (locator.version !== 1) fail('INVALID_CORE_LOCATOR_IDENTITY');
    if (loaded.fileSHA256 !== readLocator().fileSHA256) fail('CORE_INSTALLATION_CHANGED_DURING_VERIFICATION');
    return freeze({ version: 1, mode: locator.mode, locatorPath, locatorSHA256: loaded.fileSHA256,
      applicationPath: null, verified: true, signatureVerified: false,
      ...(locator.mode === 'coding-only' ? { desktopAvailable: false } : { desktopRequested: true }),
      tccAuthorizationChecked: false });
  }
  exact(locator, ['version','applicationPath','executableSHA256','infoPlistSHA256','bundleInventorySHA256','signature']);
  if (locator.version !== 1 || ![locator.executableSHA256,locator.infoPlistSHA256,locator.bundleInventorySHA256].every(value => hex(value))) fail('INVALID_CORE_LOCATOR_IDENTITY');
  canonicalPath(locator.applicationPath);
  for (const root of [selected.paths.workspace, selected.paths.stateRoot]) noOverlap(locator.applicationPath, root);
  exact(locator.signature, ['Identifier','CDHash','Signature','TeamIdentifier']);
  if (locator.signature.Identifier !== 'com.junyi.agentau-computer' || !hex(locator.signature.CDHash, 40) || [locator.signature.Signature, locator.signature.TeamIdentifier].some(value => typeof value !== 'string' || !value.length || value.length > 128 || /[^\x20-\x7e]/.test(value))) fail('INVALID_CORE_LOCATOR_SIGNATURE');
  const originalChain = chain(locator.applicationPath, io);
  const first = inspectCoreBundle(locator.applicationPath, { io, uid, originalChain });
  const executable = first.files.find(row => row.path === 'Contents/MacOS/agentau-computer'), plist = first.files.find(row => row.path === 'Contents/Info.plist');
  if (first.sha256 !== locator.bundleInventorySHA256 || executable.sha256 !== locator.executableSHA256 || plist.sha256 !== locator.infoPlistSHA256) fail('CORE_BUNDLE_IDENTITY_MISMATCH');
  recheck(originalChain, io);
  const signature = inspectSignature(locator.applicationPath, { recheckApplication: () => recheck(originalChain, io) });
  recheck(originalChain, io);
  exact(signature, ['Identifier','CDHash','Signature','TeamIdentifier']);
  if (Object.keys(locator.signature).some(key => signature[key] !== locator.signature[key])) fail('CORE_SIGNATURE_IDENTITY_MISMATCH');
  const final = inspectCoreBundle(locator.applicationPath, { io, uid, originalChain });
  if (final.sha256 !== first.sha256 || loaded.fileSHA256 !== readLocator().fileSHA256) fail('CORE_INSTALLATION_CHANGED_DURING_VERIFICATION');
  return freeze({ version: 1, mode: 'macos-native', locatorPath, locatorSHA256: loaded.fileSHA256, applicationPath: locator.applicationPath,
    executableSHA256: executable.sha256, infoPlistSHA256: plist.sha256, bundleInventorySHA256: final.sha256,
    signature: { ...signature }, verified: true, signatureVerified: true, desktopAvailable: true, tccAuthorizationChecked: false });
}
