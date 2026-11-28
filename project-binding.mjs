import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fingerprint, loadProjectProfile, readOwnerJSON, validateProjectProfile, validateInstanceRecord, verifyHostRoots, planProjectBinding, assertAlreadyActivatedReservation } from './project-profile.mjs';

const fail = code => { const e = new Error(code); e.code = code; throw e; };
const sameFile = (a, b) => ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every(key => a[key] === b[key]);
export const defaultBindingRoot = home => path.join(home, '.local/share/agentau-workbench/project-bindings');

function privateDirectory(directory, uid, io) {
  const parsed = path.parse(directory);
  if (!parsed.root || path.normalize(directory) !== directory) fail('INVALID_BINDING_DIRECTORY');
  let current = parsed.root;
  for (const part of ['', ...directory.slice(current.length).split(path.sep).filter(Boolean)]) {
    if (part) current = path.join(current, part);
    const st = io.lstatSync(current, { bigint: true });
    if (!st.isDirectory() || st.isSymbolicLink() || ((st.mode & 0o022n) !== 0n && !((st.mode & 0o1000n) !== 0n && st.uid === 0n))) fail('UNSAFE_BINDING_DIRECTORY');
    if (current === directory && (st.uid !== BigInt(uid) || (st.mode & 0o077n) !== 0n)) fail('BINDING_DIRECTORY_NOT_PRIVATE');
  }
}

// Hash-only evidence, used only for an explicitly requested unbound-state adoption.
// The tests use synthetic state. No installed state is inspected by this candidate.
function snapshotState(root, io) {
  const rows = [];
  function directoryChain(directory) {
    const result = []; let current = path.parse(directory).root;
    for (const part of ['', ...directory.slice(current.length).split(path.sep).filter(Boolean)]) {
      if (part) current = path.join(current, part);
      const st = io.lstatSync(current, { bigint: true });
      if (!st.isDirectory() || st.isSymbolicLink()) fail('UNSAFE_LEGACY_STATE_SNAPSHOT');
      result.push({ path: current, dev: st.dev, ino: st.ino, uid: st.uid, mode: st.mode });
    }
    return result;
  }
  function recheck(directories) {
    for (const expected of directories) {
      const actual = io.lstatSync(expected.path, { bigint: true });
      if (!actual.isDirectory() || actual.isSymbolicLink() || ['dev', 'ino', 'uid', 'mode'].some(key => actual[key] !== expected[key])) fail('LEGACY_STATE_DIRECTORY_CHANGED');
    }
  }
  function walk(directory, ancestors) {
    recheck(ancestors);
    const names = io.readdirSync(directory).sort();
    recheck(ancestors);
    for (const name of names) {
      if (directory === root && name === 'project-binding.json') continue;
      recheck(ancestors);
      const file = path.join(directory, name), leaf = io.lstatSync(file, { bigint: true });
      recheck(ancestors);
      if (leaf.isSymbolicLink()) fail('UNSAFE_LEGACY_STATE_SNAPSHOT');
      if (leaf.isDirectory()) { walk(file, [...ancestors, { path: file, dev: leaf.dev, ino: leaf.ino, uid: leaf.uid, mode: leaf.mode }]); continue; }
      if (!leaf.isFile() || leaf.nlink !== 1n || leaf.size > 1073741824n || rows.length >= 50000) fail('UNSAFE_LEGACY_STATE_SNAPSHOT');
      let fd;
      try {
        recheck(ancestors);
        fd = io.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        const before = io.fstatSync(fd, { bigint: true });
        if (!before.isFile() || before.nlink !== 1n || !sameFile(leaf, before)) fail('LEGACY_STATE_CHANGED');
        recheck(ancestors);
        const hash = createHash('sha256'), buffer = Buffer.alloc(65536); let offset = 0;
        while (offset < Number(before.size)) { const n = io.readSync(fd, buffer, 0, Math.min(buffer.length, Number(before.size) - offset), offset); if (!n) fail('LEGACY_STATE_CHANGED'); hash.update(buffer.subarray(0, n)); offset += n; }
        if (!sameFile(before, io.fstatSync(fd, { bigint: true })) || !sameFile(before, io.lstatSync(file, { bigint: true }))) fail('LEGACY_STATE_CHANGED');
        recheck(ancestors);
        rows.push({ path: path.relative(root, file), size: Number(before.size), mode: Number(before.mode & 0o777n), sha256: hash.digest('hex') });
      } finally { if (fd !== undefined) io.closeSync(fd); }
    }
    recheck(ancestors);
    if (JSON.stringify(io.readdirSync(directory).sort()) !== JSON.stringify(names)) fail('LEGACY_STATE_ENTRY_SET_CHANGED');
    recheck(ancestors);
  }
  walk(root, directoryChain(root));
  return { fileCount: rows.length, sha256: fingerprint(rows) };
}

export function createProjectBinder({ bindingRoot, uid = process.getuid(), io = fs, protectedRoots = [] }) {
  // This root is an engine installation option, not a project-profile field.
  privateDirectory(bindingRoot, uid, io);
  const instances = path.join(bindingRoot, 'instances');
  privateDirectory(instances, uid, io);
  const lock = path.join(bindingRoot, '.binding-lock');

  function inspect(raw, driver) {
    const profile = validateProjectProfile(raw);
    verifyHostRoots(profile, { io, protectedRoots, bindingRoot });
    privateDirectory(profile.paths.stateRoot, uid, io);
    const stateFile = path.join(profile.paths.stateRoot, 'project-binding.json');
    let stateBinding = null;
    try { io.lstatSync(stateFile); stateBinding = readOwnerJSON(stateFile, { uid, io }).value; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const otherBindings = io.readdirSync(instances).sort().map(name => {
      if (!/^[a-z][a-z0-9-]{0,47}\.json$/.test(name)) fail('INVALID_INSTANCE_REGISTRY_ENTRY');
      const record = validateInstanceRecord(readOwnerJSON(path.join(instances, name), { uid, io }).value);
      if (name !== record.instance + '.json') fail('INSTANCE_REGISTRY_NAME_MISMATCH');
      return record;
    });
    const vmBinding = otherBindings.find(record => record.instance === profile.runner.instance) || null;
    const stateEntries = io.readdirSync(profile.paths.stateRoot).filter(name => name !== 'project-binding.json');
    const snapshot = stateBinding ? null : snapshotState(profile.paths.stateRoot, io);
    return { profile, stateFile, vmFile: path.join(instances, profile.runner.instance + '.json'),
      evidence: { state: { kind: stateEntries.length ? 'populated' : 'empty', binding: stateBinding, snapshotSHA256: snapshot?.sha256 ?? null },
        vm: { kind: driver?.existing === true ? 'existing' : 'new', binding: vmBinding, evidenceSHA256: driver?.evidenceSHA256 ?? null }, driver, otherBindings }, snapshot };
  }

  function verifyAlreadyActivated(raw, { activationFile } = {}) {
    const profile = validateProjectProfile(raw);
    verifyHostRoots(profile, { io, protectedRoots, bindingRoot });
    privateDirectory(profile.paths.stateRoot, uid, io);
    const stateFile = path.join(profile.paths.stateRoot, 'project-binding.json');
    const state = readOwnerJSON(stateFile, { uid, io });
    const directory = io.lstatSync(instances, { bigint: true });
    const names = io.readdirSync(instances).sort();
    if (names.length > 1024) fail('INSTANCE_REGISTRY_TOO_LARGE');
    function checkRegistry() {
      const current = io.lstatSync(instances, { bigint: true });
      if (!current.isDirectory() || current.isSymbolicLink() || !sameFile(directory, current)
        || JSON.stringify(names) !== JSON.stringify(io.readdirSync(instances).sort())) fail('INSTANCE_REGISTRY_CHANGED');
    }
    const registryIO = { ...io,
      openSync(...args) { checkRegistry(); return io.openSync(...args); },
      readSync(...args) { checkRegistry(); return io.readSync(...args); },
    };
    const readRegistryJSON = file => { checkRegistry(); return readOwnerJSON(file, { uid, io: registryIO }); };
    const recordedFiles = [];
    const records = names.map(name => {
      if (!/^[a-z][a-z0-9-]{0,47}\.json$/.test(name)) fail('INVALID_INSTANCE_REGISTRY_ENTRY');
      const file = path.join(instances, name), loaded = readRegistryJSON(file);
      const record = validateInstanceRecord(loaded.value);
      if (name !== record.instance + '.json') fail('INSTANCE_REGISTRY_NAME_MISMATCH');
      recordedFiles.push({ file, sha256: loaded.fileSHA256 });
      return record;
    });
    const result = assertAlreadyActivatedReservation(profile, {
      stateBinding: state.value, vmBinding: records.find(record => record.instance === profile.runner.instance) || null,
      otherBindings: records,
    }, { activationFile });
    checkRegistry();
    for (const recorded of recordedFiles) if (readRegistryJSON(recorded.file).fileSHA256 !== recorded.sha256) fail('INSTANCE_RESERVATION_CHANGED');
    if (readOwnerJSON(stateFile, { uid, io }).fileSHA256 !== state.fileSHA256) fail('STATE_RESERVATION_CHANGED');
    privateDirectory(bindingRoot, uid, io); privateDirectory(instances, uid, io);
    // No state enumeration, session reads, lock creation, binding writes or
    // live driver claim occurs in this host-only verification path.
    return result;
  }

  function exclusiveJSON(file, record) {
    let fd, identity;
    try {
      fd = io.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      identity = io.fstatSync(fd, { bigint: true });
      io.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n'); io.fsyncSync(fd);
    } catch (error) {
      if (identity) {
        try { const current = io.lstatSync(file, { bigint: true }); if (current.dev === identity.dev && current.ino === identity.ino) io.unlinkSync(file); } catch {}
      }
      throw error;
    } finally { if (fd !== undefined) io.closeSync(fd); }
  }

  function bind(raw, { driver, legacyAdoption = null, activationFile = null } = {}) {
    const first = inspect(raw, driver);
    // Refuse invalid or conflicting inputs before creating even the lock.
    planProjectBinding(first.profile, first.evidence, { legacyAdoption, activationFile });
    io.mkdirSync(lock, { mode: 0o700 });
    const lockIdentity = io.lstatSync(lock, { bigint: true });
    try {
      const current = inspect(raw, driver);
      const plan = planProjectBinding(current.profile, current.evidence, { legacyAdoption, activationFile });
      // Reserve the instance first. If the next write fails, retain this exact
      // reservation and fail startup. Never free it for another project.
      for (const action of [...plan.actions].sort((a, b) => a.target === 'engine-global-instance-registry' ? -1 : b.target === 'engine-global-instance-registry' ? 1 : 0)) {
        exclusiveJSON(action.target === 'state-metadata' ? current.stateFile : current.vmFile, action.record);
      }
      const after = inspect(raw, driver);
      const verified = planProjectBinding(after.profile, after.evidence, { activationFile });
      if (verified.actions.length) fail('BINDING_READBACK_FAILED');
      return { profileID: plan.profileID, profileSHA256: plan.profileSHA256, bindingSHA256: plan.bindingSHA256, changed: plan.actions.length > 0,
        stateBinding: after.evidence.state.binding, vmBinding: after.evidence.vm.binding,
        rawSessionWrites: false, tokenReplacement: false, source: 'owner_controlled_metadata_binding' };
    } finally {
      const current = io.lstatSync(lock, { bigint: true });
      if (current.dev !== lockIdentity.dev || current.ino !== lockIdentity.ino || !current.isDirectory() || current.isSymbolicLink()) fail('BINDING_LOCK_CHANGED');
      io.rmdirSync(lock);
    }
  }

  function loadAndBind(file, options = {}) {
    const loaded = loadProjectProfile(file, { uid, io, protectedRoots, bindingRoot });
    return { ...loaded, binding: bind(loaded.profile, { ...options, activationFile: loaded.file }) };
  }
  return Object.freeze({ inspect, bind, loadAndBind, verifyAlreadyActivated });
}
