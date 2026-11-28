import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const PROFILE_VERSION = 1;
export const DRIVER_VERSION = 'lima-landlock-single-project-v1';
export const NATIVE_SOCKET_PATH_MAX_UTF8_BYTES = 100;
// Match the frozen authorizer's STATE/native-actions/<16 hex>/s layout.
// This plans pathname length only; it neither creates nor authorizes a socket.
export function nativeSocketPathCompatibility(stateRoot) {
  const plannedPathUTF8Bytes = Buffer.byteLength(path.join(stateRoot, 'native-actions', '0'.repeat(16), 's'), 'utf8');
  return Object.freeze({ maximumPathUTF8Bytes: NATIVE_SOCKET_PATH_MAX_UTF8_BYTES,
    plannedPathUTF8Bytes, withinPathLimit: plannedPathUTF8Bytes <= NATIVE_SOCKET_PATH_MAX_UTF8_BYTES,
    runtimePermissionsChecked: false });
}
const MAX_PROFILE_BYTES = 65536;
const ID = /^[a-z][a-z0-9-]{0,47}$/;
const HASH = /^[a-f0-9]{64}$/;
const APP_ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const RESERVED_ENV = new Set(['PATH', 'HOME', 'TMPDIR', 'LANG', 'ENV', 'BASH_ENV', 'NODE_OPTIONS', 'PYTHONPATH', 'PYTHONHOME', 'PYTHONUSERBASE', 'LD_PRELOAD', 'LD_LIBRARY_PATH']);
const RESERVED_ENV_PREFIXES = ['AGENTAU_', 'AGENTAUS_', 'AWS_', 'DYLD_', 'BASH_FUNC_'];
const SYNC_EXCLUDES = ['.git/', '.agentau/', 'node_modules/', '.npm-cache/', '.env', '.env.*'];
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const clone = value => JSON.parse(JSON.stringify(value));
const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
export const fingerprint = value => createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
export function bindingFingerprint(raw) {
  const profile = validateProjectProfile(raw);
  return fingerprint({ schemaVersion: profile.schemaVersion, driverVersion: DRIVER_VERSION,
    projectID: profile.project.id, paths: profile.paths, references: profile.references,
    runner: profile.runner, ports: profile.ports, applicationEnvironment: profile.applicationEnvironment, projectSyncExcludes: profile.projectSyncExcludes, discoveryOmitDirectoryNames: profile.discoveryOmitDirectoryNames || [] });
}
const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function fields(value, keys, required = keys) {
  if (!object(value) || Object.keys(value).some(key => !keys.includes(key)) || required.some(key => !Object.hasOwn(value, key))) fail('INVALID_PROFILE_FIELDS');
}
function string(value, max = 256, newlines = false) {
  if (typeof value !== 'string' || !value.length || Buffer.byteLength(value) > max || (newlines ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/ : /[\x00-\x1f\x7f]/).test(value)) fail('INVALID_PROFILE_STRING');
  return value;
}
function absolute(value) {
  string(value, 4096);
  if (!path.posix.isAbsolute(value) || path.posix.normalize(value) !== value || value === '/' || value.includes('\\') || value.includes('$') || value.includes('~')) fail('INVALID_PROFILE_PATH');
  return value;
}
function identifier(value) { if (typeof value !== 'string' || !ID.test(value)) fail('INVALID_PROFILE_ID'); return value; }
function port(value) { if (!Number.isSafeInteger(value) || value < 1024 || value > 65535) fail('INVALID_PROFILE_PORT'); return value; }
export function contains(root, candidate) { return candidate === root || candidate.startsWith(root + '/'); }
function disjoint(a, b) { if (contains(a, b) || contains(b, a)) fail('OVERLAPPING_PROFILE_ROOTS'); }
function dataEnv(value) {
  if (!object(value)) fail('INVALID_APPLICATION_ENVIRONMENT');
  fields(value, Object.keys(value));
  if (!Object.keys(value).length || Object.keys(value).length > 8) fail('INVALID_APPLICATION_ENVIRONMENT');
  for (const [name, source] of Object.entries(value)) {
    if (!APP_ENV_NAME.test(name) || RESERVED_ENV.has(name) || RESERVED_ENV_PREFIXES.some(prefix => name.startsWith(prefix)) || !['runtimeData', 'previewGuestPort'].includes(source)) fail('INVALID_APPLICATION_ENVIRONMENT');
  }
  if (!Object.values(value).includes('runtimeData')) fail('MISSING_DATA_ENVIRONMENT_MAPPING');
}

// This validates configuration only. It does not authorize a VM or launch work.
export function validateProjectProfile(raw) {
  fields(raw, ['schemaVersion', 'project', 'paths', 'references', 'runner', 'ports', 'applicationEnvironment', 'projectSyncExcludes', 'discoveryOmitDirectoryNames', 'instructions'], ['schemaVersion', 'project', 'paths', 'references', 'runner', 'ports', 'applicationEnvironment', 'projectSyncExcludes', 'instructions']);
  if (raw.schemaVersion !== PROFILE_VERSION) fail('UNSUPPORTED_PROFILE_VERSION');
  fields(raw.project, ['id', 'label']);
  identifier(raw.project.id); string(raw.project.label, 120);
  fields(raw.paths, ['workspace', 'stateRoot']);
  absolute(raw.paths.workspace); absolute(raw.paths.stateRoot); disjoint(raw.paths.workspace, raw.paths.stateRoot);
  if (!nativeSocketPathCompatibility(raw.paths.stateRoot).withinPathLimit) fail('NATIVE_AUTHORIZATION_SOCKET_PATH_TOO_LONG');
  if (raw.references !== null) {
    fields(raw.references, ['root', 'index']);
    absolute(raw.references.root); absolute(raw.references.index);
    if (raw.references.index === raw.references.root || !contains(raw.references.root, raw.references.index)) fail('REFERENCE_INDEX_OUTSIDE_SCOPE');
    disjoint(raw.paths.workspace, raw.references.root); disjoint(raw.paths.stateRoot, raw.references.root);
  }
  fields(raw.runner, ['driver', 'instance', 'guestWorkspace', 'runtimeData', 'controlRoot']);
  if (raw.runner.driver !== 'lima') fail('UNSUPPORTED_PROFILE_DRIVER');
  identifier(raw.runner.instance);
  for (const key of ['guestWorkspace', 'runtimeData', 'controlRoot']) absolute(raw.runner[key]);
  if (raw.runner.guestWorkspace !== raw.paths.workspace) fail('DRIVER_REQUIRES_SAME_WORKSPACE_PATH');
  if (!raw.runner.runtimeData.startsWith('/home/agentau/.local/share/') || !raw.runner.controlRoot.startsWith('/home/agentau/.agentau-harness-control/')) fail('DRIVER_ROOT_OUTSIDE_FIXED_HOME');
  disjoint(raw.runner.guestWorkspace, raw.runner.runtimeData); disjoint(raw.runner.guestWorkspace, raw.runner.controlRoot); disjoint(raw.runner.runtimeData, raw.runner.controlRoot);
  fields(raw.ports, ['uiHost', 'gatewayHost', 'gatewayGuest', 'previewHost', 'previewGuest']);
  Object.values(raw.ports).forEach(port);
  if (new Set([raw.ports.uiHost, raw.ports.gatewayHost, raw.ports.previewHost]).size !== 3 || raw.ports.gatewayGuest === raw.ports.previewGuest) fail('COLLIDING_PROFILE_PORTS');
  dataEnv(raw.applicationEnvironment);
  if (!Array.isArray(raw.projectSyncExcludes) || raw.projectSyncExcludes.length > 16 || new Set(raw.projectSyncExcludes).size !== raw.projectSyncExcludes.length) fail('INVALID_SYNC_EXCLUSIONS');
  for (const item of raw.projectSyncExcludes) {
    if (typeof item !== 'string' || item.length > 128 || !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\/?$/.test(item) || item.split('/').some(part => part === '.' || part === '..')) fail('INVALID_SYNC_EXCLUSIONS');
  }
  const omissions = raw.discoveryOmitDirectoryNames === undefined ? [] : raw.discoveryOmitDirectoryNames;
  if (!Array.isArray(omissions) || omissions.length > 16 || new Set(omissions).size !== omissions.length || omissions.some(name => typeof name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(name) || ['.', '..'].includes(name))) fail('INVALID_DISCOVERY_OMISSIONS');
  if (!Array.isArray(raw.instructions) || raw.instructions.length > 12) fail('INVALID_PROJECT_INSTRUCTIONS');
  raw.instructions.forEach(value => string(value, 24000, true));
  if (Buffer.byteLength(JSON.stringify(raw)) > MAX_PROFILE_BYTES) fail('PROFILE_TOO_LARGE');
  return freeze(clone(raw));
}

function chain(directory, io) {
  const result = [];
  let current = path.parse(directory).root;
  for (const part of ['', ...directory.slice(current.length).split(path.sep).filter(Boolean)]) {
    if (part) current = path.join(current, part);
    const stat = io.lstatSync(current, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isDirectory()) fail('UNSAFE_PROFILE_ANCESTOR');
    if ((stat.mode & 0o022n) !== 0n && !((stat.mode & 0o1000n) !== 0n && stat.uid === 0n)) fail('WRITABLE_PROFILE_ANCESTOR');
    result.push({ path: current, stat });
  }
  return result;
}
const sameFile = (a, b) => ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every(key => a[key] === b[key]);
function checkChain(previous, io) {
  for (const item of previous) {
    const stat = io.lstatSync(item.path, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isDirectory() || stat.dev !== item.stat.dev || stat.ino !== item.stat.ino || stat.uid !== item.stat.uid || stat.mode !== item.stat.mode) fail('PROFILE_ANCESTOR_CHANGED');
  }
}

function uniqueJSON(text) {
  const parsed = JSON.parse(text);
  let i = 0;
  const space = () => { while (/\s/.test(text[i] || '') && i < text.length) i += 1; };
  const token = () => { const start = i++; while (i < text.length) { if (text[i] === '\\') { i += 2; continue; } if (text[i++] === '"') return JSON.parse(text.slice(start, i)); } fail('INVALID_PROFILE_JSON'); };
  function value(depth) {
    if (depth > 32) fail('PROFILE_JSON_TOO_DEEP');
    space();
    if (text[i] === '{') {
      i += 1; space(); const names = new Set();
      while (text[i] !== '}') {
        const key = token(); if (names.has(key)) fail('DUPLICATE_PROFILE_FIELD'); names.add(key);
        space(); i += 1; value(depth + 1); space();
        if (text[i] !== ',') break; i += 1; space();
      }
      i += 1;
    } else if (text[i] === '[') {
      i += 1; space(); while (text[i] !== ']') { value(depth + 1); space(); if (text[i] !== ',') break; i += 1; } i += 1;
    } else if (text[i] === '"') token();
    else { while (i < text.length && !/[\s,\]}]/.test(text[i])) i += 1; }
  }
  value(0); return parsed;
}

export function verifyHostRoots(raw, { io = fs, protectedRoots = [], bindingRoot = null } = {}) {
  const profile = validateProjectProfile(raw);
  function existingChain(directory, required) {
    let ancestor = directory;
    while (true) {
      try { io.lstatSync(ancestor); break; }
      catch (error) { if (error.code !== 'ENOENT') throw error; if (required) fail('CONFIGURED_HOST_ROOT_MISSING'); ancestor = path.dirname(ancestor); }
    }
    const result = chain(ancestor, io);
    if (io.realpathSync(ancestor) !== ancestor) fail('NONCANONICAL_HOST_ROOT');
    return result;
  }
  existingChain(profile.paths.workspace, true); existingChain(profile.paths.stateRoot, false);
  if (profile.references) {
    existingChain(profile.references.root, true);
    const indexChain = existingChain(path.dirname(profile.references.index), true);
    const index = io.lstatSync(profile.references.index, { bigint: true });
    if (!index.isFile() || index.isSymbolicLink() || index.nlink !== 1n) fail('UNSAFE_REFERENCE_INDEX');
    checkChain(indexChain, io);
  }
  for (const root of protectedRoots) { absolute(root); disjoint(profile.paths.workspace, root); }
  if (bindingRoot !== null) { absolute(bindingRoot); disjoint(profile.paths.workspace, bindingRoot); disjoint(profile.paths.stateRoot, bindingRoot); }
  return true;
}

export function readOwnerJSON(file, { uid = process.getuid(), io = fs } = {}) {
  absolute(file);
  let fd;
  try {
    const ancestors = chain(path.dirname(file), io);
    const parent = ancestors.at(-1).stat;
    if (parent.uid !== BigInt(uid) || (parent.mode & 0o077n) !== 0n) fail('PROFILE_DIRECTORY_NOT_PRIVATE');
    const leaf = io.lstatSync(file, { bigint: true });
    if (leaf.isSymbolicLink()) fail('PROFILE_SYMLINK_DENIED');
    checkChain(ancestors, io);
    fd = io.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const before = io.fstatSync(fd, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.uid !== BigInt(uid) || ![0o400n, 0o600n].includes(before.mode & 0o777n) || before.size < 2n || before.size > BigInt(MAX_PROFILE_BYTES) || !sameFile(leaf, before)) fail('UNSAFE_PROFILE_FILE');
    checkChain(ancestors, io);
    const buffer = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < buffer.length) { const n = io.readSync(fd, buffer, offset, buffer.length - offset, offset); if (!n) fail('PROFILE_CHANGED_DURING_READ'); offset += n; }
    if (!sameFile(before, io.fstatSync(fd, { bigint: true }))) fail('PROFILE_CHANGED_DURING_READ');
    checkChain(ancestors, io);
    const after = io.lstatSync(file, { bigint: true });
    if (after.isSymbolicLink() || !sameFile(before, after)) fail('PROFILE_CHANGED_DURING_READ');
    let raw;
    try { raw = uniqueJSON(new TextDecoder('utf-8', { fatal: true }).decode(buffer)); } catch (error) { if (error.code) throw error; fail('INVALID_PROFILE_JSON'); }
    return freeze({ value: raw, file, fileSHA256: createHash('sha256').update(buffer).digest('hex') });
  } catch (error) {
    if (error?.code?.startsWith?.('E')) fail('PROFILE_FILE_UNAVAILABLE');
    throw error;
  } finally { if (fd !== undefined) io.closeSync(fd); }
}

export function loadProjectProfile(file, options = {}) {
  const loaded = readOwnerJSON(file, options);
  const profile = validateProjectProfile(loaded.value);
  if (contains(profile.paths.workspace, file)) fail('PROFILE_INSIDE_MODEL_WORKSPACE');
  verifyHostRoots(profile, options);
  return freeze({ profile, profileSHA256: fingerprint(profile), bindingSHA256: bindingFingerprint(profile), file, fileSHA256: loaded.fileSHA256 });
}

export function renderProjectProfile(raw, { coreNativeHelper = null } = {}) {
  const profile = validateProjectProfile(raw);
  const p = profile.ports, r = profile.runner;
  const applicationEnvironment = Object.fromEntries(Object.entries(profile.applicationEnvironment).map(([key, source]) => [key, source === 'runtimeData' ? r.runtimeData : String(p.previewGuest)]));
  const enforcement = { driver: DRIVER_VERSION, guestUID: 501, guestHome: '/home/agentau', workspace: r.guestWorkspace, runtimeData: r.runtimeData, controlRoot: r.controlRoot,
    foreground: { tcpConnectPorts: [p.gatewayGuest], tcpBindPorts: [], runtimeDataWrite: false }, background: { tcpConnectPorts: [p.gatewayGuest], tcpBindPorts: [p.previewGuest], runtimeDataWrite: true },
    nftLoopbackTCPPorts: [...new Set([p.gatewayGuest, p.previewGuest])], signalScope: true, abstractUnixScope: true, hostMounts: false, sudo: false, hostFallback: false };
  const result = {
    schemaVersion: PROFILE_VERSION, profileID: profile.project.id, profileSHA256: fingerprint(profile), bindingSHA256: bindingFingerprint(profile),
    controller: { workspace: profile.paths.workspace, stateRoot: profile.paths.stateRoot, uiPort: p.uiHost, gatewayPort: p.gatewayHost,
      referenceRoot: profile.references?.root ?? null, referenceIndex: profile.references?.index ?? null, gatewayTokenPath: path.join(profile.paths.stateRoot, 'gateway-token') },
    driver: { instance: r.instance, sshAlias: 'lima-' + r.instance, guestUID: 501, guestHome: '/home/agentau', guestWorkspace: r.guestWorkspace, runtimeData: r.runtimeData, controlRoot: r.controlRoot, enforcement,
      codeSync: { hostRoot: profile.paths.workspace, guestRoot: r.guestWorkspace, excludes: [...new Set([...SYNC_EXCLUDES, ...profile.projectSyncExcludes])], followsEscapingLinks: false, runtimeDataSynchronized: false } },
    tunnel: { instance: r.instance, gatewayReverse: { guestHost: '127.0.0.1', guestPort: p.gatewayGuest, hostHost: '127.0.0.1', hostPort: p.gatewayHost },
      previewForward: { hostHost: '127.0.0.1', hostPort: p.previewHost, guestHost: '127.0.0.1', guestPort: p.previewGuest } },
    preview: { url: `http://127.0.0.1:${p.previewHost}`, guestListenerPort: p.previewGuest, paths: ['/health', '/'], method: 'GET', redirects: false, cookies: false, maximumBodyBytes: 65536 },
    guestEnvironmentWithoutToken: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/home/agentau', TMPDIR: '/tmp', LANG: 'C.UTF-8', AGENTAUS_BASE_URL: `http://127.0.0.1:${p.gatewayGuest}/api/gateway`, AGENTAUS_MODEL: 'agentaus.v1', ...applicationEnvironment, npm_config_cache: '/tmp/agentau-npm-cache' },
    projectInstructions: profile.instructions,
    discovery: { omitDirectoryNames: [...new Set(['.git', '.agentau', '.npm-cache', 'node_modules', ...(profile.discoveryOmitDirectoryNames || [])])], authorizationChanged: false },
    native: { coreApplication: coreNativeHelper === null ? null : absolute(coreNativeHelper), receiptRoot: profile.paths.stateRoot, executableFromProfile: false, sessionOptInRequired: true,
      authorizationSocketCompatibility: nativeSocketPathCompatibility(profile.paths.stateRoot) },
    guidance: { projectLabel: profile.project.label, referenceIndex: profile.references?.index ?? null, applicationDataVariables: Object.keys(profile.applicationEnvironment).filter(key => profile.applicationEnvironment[key] === 'runtimeData') },
  };
  result.driver.contractSHA256 = fingerprint(enforcement);
  return freeze(result);
}

function binding(profile, kind, snapshot = null, activationFile = undefined) {
  return { version: 1, kind, profileID: profile.project.id, bindingSHA256: bindingFingerprint(profile), configurationSHA256AtBinding: fingerprint(profile), driverVersion: DRIVER_VERSION,
    instance: profile.runner.instance, stateRoot: profile.paths.stateRoot, workspace: profile.paths.workspace,
    referenceRoot: profile.references?.root ?? null,
    hostPorts: [profile.ports.uiHost, profile.ports.gatewayHost, profile.ports.previewHost],
    ...(activationFile === undefined ? {} : { activationFile }),
    ...(snapshot ? { legacySnapshotSHA256: snapshot } : {}) };
}
function checkBinding(profile, record, kind, activationFile = undefined) {
  const wanted = binding(profile, kind, null, activationFile);
  delete wanted.configurationSHA256AtBinding;
  if (!object(record) || Object.entries(wanted).some(([key, value]) => JSON.stringify(record[key]) !== JSON.stringify(value))) fail(kind === 'state' ? 'STATE_PROFILE_MISMATCH' : 'VM_PROFILE_MISMATCH');
}
function validateReservationRecord(record, kind) {
  fields(record, ['version', 'kind', 'profileID', 'bindingSHA256', 'configurationSHA256AtBinding', 'driverVersion', 'instance', 'stateRoot', 'workspace', 'referenceRoot', 'hostPorts', 'activationFile', 'legacySnapshotSHA256'], ['version', 'kind', 'profileID', 'bindingSHA256', 'configurationSHA256AtBinding', 'driverVersion', 'instance', 'stateRoot', 'workspace', 'referenceRoot', 'hostPorts', 'activationFile']);
  if (record.version !== 1 || record.kind !== kind || record.driverVersion !== DRIVER_VERSION || !HASH.test(record.bindingSHA256) || !HASH.test(record.configurationSHA256AtBinding)) fail('INVALID_INSTANCE_BINDING');
  identifier(record.profileID); identifier(record.instance); absolute(record.stateRoot); absolute(record.workspace);
  if (record.referenceRoot !== null) absolute(record.referenceRoot);
  if (record.activationFile !== null) absolute(record.activationFile);
  if (!Array.isArray(record.hostPorts) || record.hostPorts.length !== 3 || new Set(record.hostPorts).size !== 3) fail('INVALID_INSTANCE_BINDING');
  record.hostPorts.forEach(port);
  if (record.legacySnapshotSHA256 !== undefined && !HASH.test(record.legacySnapshotSHA256)) fail('INVALID_INSTANCE_BINDING');
  return record;
}
export function validateInstanceRecord(record) { return validateReservationRecord(record, 'vm'); }

function verifyDriver(profile, evidence) {
  const rendered = renderProjectProfile(profile);
  if (!object(evidence) || typeof evidence.existing !== 'boolean' || !HASH.test(evidence.evidenceSHA256) || evidence.ownerAttested !== true || evidence.dedicated !== true || evidence.instance !== profile.runner.instance || evidence.bindingSHA256 !== rendered.bindingSHA256 || evidence.contractSHA256 !== rendered.driver.contractSHA256 || evidence.guestUID !== 501 || evidence.guestHome !== '/home/agentau') fail('VM_PROFILE_NOT_ATTESTED');
}

function checkGlobalReservationConflicts(profile, otherBindings, activationFile) {
  const rendered = renderProjectProfile(profile);
  for (const other of otherBindings) {
    validateInstanceRecord(other);
    if (other.bindingSHA256 === rendered.bindingSHA256) { checkBinding(profile, other, 'vm', activationFile); continue; }
    if (other.profileID === profile.project.id) fail('PROFILE_ID_ALREADY_BOUND_TO_ANOTHER_BINDING');
    if (activationFile !== null && other.activationFile !== null && other.activationFile === activationFile) fail('ACTIVATION_FILE_ALREADY_BOUND_TO_ANOTHER_BINDING');
    if (activationFile !== null && [other.workspace, other.stateRoot].some(root => contains(root, activationFile))) fail('ACTIVATION_PROFILE_INSIDE_ANOTHER_PROJECT');
    if (other.activationFile !== null && [profile.paths.workspace, profile.paths.stateRoot].some(root => contains(root, other.activationFile))) fail('ROOT_CONTAINS_ANOTHER_ACTIVATION_PROFILE');
    if (other.instance === profile.runner.instance) fail('VM_ALREADY_BOUND_TO_ANOTHER_PROFILE');
    for (const proposed of [profile.paths.workspace, profile.paths.stateRoot]) {
      for (const existing of [other.workspace, other.stateRoot, other.referenceRoot].filter(Boolean)) {
        if (contains(existing, proposed) || contains(proposed, existing)) fail('ROOT_ALREADY_BOUND_TO_ANOTHER_PROFILE');
      }
    }
    if (profile.references) {
      for (const existing of [other.workspace, other.stateRoot]) {
        if (contains(existing, profile.references.root) || contains(profile.references.root, existing)) fail('REFERENCE_OVERLAPS_ANOTHER_PROJECT');
      }
    }
    if (Array.isArray(other.hostPorts) && other.hostPorts.some(value => [profile.ports.uiHost, profile.ports.gatewayHost, profile.ports.previewHost].includes(value))) fail('HOST_PORT_ALREADY_BOUND_TO_ANOTHER_PROFILE');
  }
}

// A stopped VM cannot supply live driver evidence. Startup may only inspect
// reservations already created by explicit activation; it cannot create/adopt.
export function assertAlreadyActivatedReservation(raw, evidence, { activationFile } = {}) {
  const profile = validateProjectProfile(raw);
  fields(evidence, ['stateBinding', 'vmBinding', 'otherBindings']);
  absolute(activationFile);
  if ([profile.paths.workspace, profile.paths.stateRoot].some(root => contains(root, activationFile))) fail('ACTIVATION_PROFILE_INSIDE_PROJECT_ROOT');
  if (evidence.stateBinding === null) fail('ACTIVATED_STATE_RESERVATION_REQUIRED');
  if (evidence.vmBinding === null) fail('ACTIVATED_VM_RESERVATION_REQUIRED');
  validateReservationRecord(evidence.stateBinding, 'state');
  validateInstanceRecord(evidence.vmBinding);
  checkBinding(profile, evidence.stateBinding, 'state', activationFile);
  checkBinding(profile, evidence.vmBinding, 'vm', activationFile);
  if (!Array.isArray(evidence.otherBindings) || evidence.otherBindings.length > 1024) fail('INVALID_INSTANCE_REGISTRY');
  const names = new Set();
  for (const other of evidence.otherBindings) {
    validateInstanceRecord(other);
    if (names.has(other.instance)) fail('DUPLICATE_INSTANCE_RESERVATION');
    names.add(other.instance);
  }
  const selected = evidence.otherBindings.find(other => other.instance === profile.runner.instance);
  if (!selected || fingerprint(selected) !== fingerprint(evidence.vmBinding)) fail('VM_RESERVATION_NOT_IN_GLOBAL_REGISTRY');
  checkGlobalReservationConflicts(profile, evidence.otherBindings, activationFile);
  return freeze({ version: 1, profileID: profile.project.id, profileSHA256: fingerprint(profile),
    bindingSHA256: bindingFingerprint(profile), activationFile, stateRoot: profile.paths.stateRoot,
    instance: profile.runner.instance, alreadyActivated: true, reservationVerified: true,
    globalConflictsChecked: true, driverVerified: false, mutationAllowed: false });
}

// The caller obtains evidence through trusted adapters. No filesystem mutation,
// process, network, provisioning, or permission operation exists in this module.
export function planProjectBinding(raw, evidence, { legacyAdoption = null, activationFile = null } = {}) {
  const profile = validateProjectProfile(raw);
  fields(evidence, ['state', 'vm', 'driver', 'otherBindings']);
  fields(evidence.state, ['kind', 'binding', 'snapshotSHA256']);
  fields(evidence.vm, ['kind', 'binding', 'evidenceSHA256']);
  if (!['empty', 'populated'].includes(evidence.state.kind) || !['new', 'existing'].includes(evidence.vm.kind) || !Array.isArray(evidence.otherBindings)) fail('INVALID_BINDING_EVIDENCE');
  verifyDriver(profile, evidence.driver);
  if (evidence.vm.kind !== (evidence.driver.existing ? 'existing' : 'new') || evidence.vm.evidenceSHA256 !== evidence.driver.evidenceSHA256) fail('INVALID_BINDING_EVIDENCE');
  if (activationFile !== null) { absolute(activationFile); if ([profile.paths.workspace, profile.paths.stateRoot].some(root => contains(root, activationFile))) fail('ACTIVATION_PROFILE_INSIDE_PROJECT_ROOT'); }
  if (evidence.state.binding !== null) checkBinding(profile, evidence.state.binding, 'state', activationFile);
  if (evidence.vm.binding !== null) checkBinding(profile, evidence.vm.binding, 'vm', activationFile);
  const rendered = renderProjectProfile(profile);
  checkGlobalReservationConflicts(profile, evidence.otherBindings, activationFile);
  const legacyState = evidence.state.kind === 'populated' && evidence.state.binding === null;
  const legacyVM = evidence.vm.kind === 'existing' && evidence.vm.binding === null;
  if (legacyState || legacyVM) {
    if (!legacyAdoption) fail('EXPLICIT_LEGACY_ADOPTION_REQUIRED');
    fields(legacyAdoption, ['version', 'action', 'profileSHA256', 'bindingSHA256', 'stateRoot', 'instance', 'stateSnapshotSHA256', 'vmEvidenceSHA256', 'observedContractSHA256', 'sessionMutation']);
    if (legacyAdoption.version !== 1 || legacyAdoption.action !== 'bind-existing-state-and-vm' || legacyAdoption.profileSHA256 !== rendered.profileSHA256 || legacyAdoption.bindingSHA256 !== rendered.bindingSHA256 || legacyAdoption.stateRoot !== profile.paths.stateRoot || legacyAdoption.instance !== profile.runner.instance || legacyAdoption.sessionMutation !== 'forbidden' || !HASH.test(legacyAdoption.stateSnapshotSHA256) || !HASH.test(legacyAdoption.vmEvidenceSHA256) || legacyAdoption.stateSnapshotSHA256 !== evidence.state.snapshotSHA256 || legacyAdoption.vmEvidenceSHA256 !== evidence.vm.evidenceSHA256 || legacyAdoption.observedContractSHA256 !== rendered.driver.contractSHA256) fail('LEGACY_ADOPTION_EVIDENCE_MISMATCH');
  } else if (legacyAdoption !== null) fail('UNNECESSARY_LEGACY_ADOPTION');
  const actions = [];
  if (evidence.state.binding === null) actions.push({ operation: 'create-binding-exclusive', target: 'state-metadata', expectedAbsent: true, record: binding(profile, 'state', legacyState ? evidence.state.snapshotSHA256 : null, activationFile) });
  if (evidence.vm.binding === null) actions.push({ operation: 'create-binding-exclusive', target: 'engine-global-instance-registry', expectedAbsent: true, record: binding(profile, 'vm', legacyVM ? evidence.vm.evidenceSHA256 : null, activationFile) });
  return freeze({ profileID: profile.project.id, profileSHA256: rendered.profileSHA256, bindingSHA256: rendered.bindingSHA256, actions,
    mutationScope: 'binding_metadata_only', rawSessionWrites: false, tokenReads: false, tokenReplacement: false,
    executable: false, requiresTrustedAtomicAdapter: true, requiresOwnerControlledEvidence: true });
}

export function assertResourceBindings(raw, resources) {
  const profile = validateProjectProfile(raw), rendered = renderProjectProfile(profile);
  fields(resources, ['stateBinding', 'vmBinding', 'driver', 'tunnel', 'jobAuthority']);
  checkBinding(profile, resources.stateBinding, 'state'); checkBinding(profile, resources.vmBinding, 'vm'); verifyDriver(profile, resources.driver);
  if (resources.tunnel !== null) {
    const tunnel = resources.tunnel;
    if (!object(tunnel) || tunnel.bindingSHA256 !== rendered.bindingSHA256 || tunnel.instance !== profile.runner.instance || fingerprint(tunnel.routes) !== fingerprint(rendered.tunnel)) fail('TUNNEL_PROFILE_MISMATCH');
  }
  if (resources.jobAuthority !== null && (!object(resources.jobAuthority) || resources.jobAuthority.bindingSHA256 !== rendered.bindingSHA256 || resources.jobAuthority.driverContractSHA256 !== rendered.driver.contractSHA256)) fail('JOB_PROFILE_MISMATCH');
  return true;
}

export function renderGenericInstructions(raw) {
  const r = renderProjectProfile(raw);
  return [
    'You are AgentAU, an autonomous coding and computer agent powered exclusively by Agentaus.',
    `Your configured project is ${r.controller.workspace}.`,
    r.controller.referenceIndex ? `The read-only reference index is ${r.controller.referenceIndex}.` : 'This project has no configured reference package. Do not invent an input index.',
    `Shell uses the dedicated ${r.driver.instance} Linux VM, UID501 and /home/agentau, without host mounts, sudo or host fallback.`,
    `Authoritative data is ${r.driver.runtimeData}; code synchronization never replaces it.`,
    `Foreground jobs may connect only to the AgentAU gateway on guest TCP${r.tunnel.gatewayReverse.guestPort}; they cannot bind TCP or write authoritative data.`,
    `Explicit background jobs may additionally bind guest TCP${r.preview.guestListenerPort} and write authoritative data; neither job mode may connect to the live preview.`,
    `Use isolated pathname Unix sockets for HTTP tests and the exact owned job ID for preview_status at ${r.preview.url}.`,
    'Provider credentials remain outside the project. All AI interfaces use only the local AgentAU gateway. Do not use another AI provider.',
    ...r.projectInstructions,
  ].join('\n');
}
