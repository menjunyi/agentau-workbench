import crypto from 'node:crypto';
import path from 'node:path';

export const READY_PREFIX = 'AGENTAU_JOB_READY:';
export const PROJECT_MARKER = '/etc/agentau-project-binding.json';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{64}$/;
const id = /^[a-z][a-z0-9-]{0,47}$/;
export const shellQuote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
export const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
const absolute = value => typeof value === 'string' && path.posix.isAbsolute(value) && path.posix.normalize(value) === value && value !== '/' && !/[\x00-\x1f\x7f]/.test(value);
const port = value => Number.isSafeInteger(value) && value >= 1024 && value <= 65535;
const equal = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

export function assertProjectContract(project) {
  const d = project?.driver, t = project?.tunnel, e = d?.enforcement;
  if (!hex.test(project?.bindingSHA256) || !hex.test(project?.profileSHA256) || !hex.test(d?.contractSHA256) || !id.test(d?.instance) || d.sshAlias !== 'lima-' + d.instance || d.guestUID !== 501 || d.guestHome !== '/home/agentau' || ![d.guestWorkspace, d.runtimeData, d.controlRoot, project?.controller?.workspace].every(absolute) || d.guestWorkspace !== project.controller.workspace || !e || sha256(JSON.stringify(sorted(e))) !== d.contractSHA256) throw Error('Invalid trusted project driver contract');
  if (!t || project.controller.gatewayPort !== t.gatewayReverse?.hostPort || t.instance !== d.instance || ![t.gatewayReverse?.guestPort, t.gatewayReverse?.hostPort, t.previewForward?.guestPort, t.previewForward?.hostPort].every(port) || t.gatewayReverse.guestPort === t.previewForward.guestPort || [t.gatewayReverse.guestHost, t.gatewayReverse.hostHost, t.previewForward.guestHost, t.previewForward.hostHost].some(value => value !== '127.0.0.1') || project.preview?.url !== `http://127.0.0.1:${t.previewForward.hostPort}` || project.preview?.guestListenerPort !== t.previewForward.guestPort) throw Error('Invalid trusted project network contract');
  const foreground = { tcpConnectPorts: [t.gatewayReverse.guestPort], tcpBindPorts: [], runtimeDataWrite: false };
  const background = { tcpConnectPorts: [t.gatewayReverse.guestPort], tcpBindPorts: [t.previewForward.guestPort], runtimeDataWrite: true };
  if (e.guestUID !== 501 || e.guestHome !== d.guestHome || e.workspace !== d.guestWorkspace || e.runtimeData !== d.runtimeData || e.controlRoot !== d.controlRoot || !equal(e.foreground, foreground) || !equal(e.background, background) || e.signalScope !== true || e.abstractUnixScope !== true || e.hostMounts !== false || e.sudo !== false || e.hostFallback !== false) throw Error('Invalid trusted project enforcement contract');
  return project;
}

export function jobPolicy({ project, id: jobID, background, timeout, startupBaseline }) {
  assertProjectContract(project);
  if (!uuid.test(jobID) || !Array.isArray(startupBaseline) || !startupBaseline.length) throw Error('A valid job and trusted SSH startup baseline are required');
  return { id: jobID, instance: project.driver.instance, bindingSHA256: project.bindingSHA256,
    driverContractSHA256: project.driver.contractSHA256, profileSHA256: project.profileSHA256,
    driverContract: project.driver.enforcement, workspace: project.driver.guestWorkspace,
    runtimeData: project.driver.runtimeData, control: project.driver.controlRoot, temporary: '/tmp',
    mode: background === true ? 'background' : 'foreground', timeout: Math.max(1, Math.min(Number(timeout) || 120, 300)),
    gatewayGuestPort: project.tunnel.gatewayReverse.guestPort, previewGuestPort: project.preview.guestListenerPort,
    startupBaseline };
}

export function jobCommand({ project, policy, command, guardSource, supervisorSource, environment }) {
  assertProjectContract(project);
  if (policy.bindingSHA256 !== project.bindingSHA256 || policy.driverContractSHA256 !== project.driver.contractSHA256 || !equal(policy.driverContract, project.driver.enforcement)) throw Error('Job launch does not match its project binding');
  if (typeof command !== 'string' || command.includes('\0')) throw Error('Invalid shell command');
  const configured = project.guestEnvironmentWithoutToken;
  if (!configured || environment?.AGENTAUS_API_KEY === undefined || typeof environment.AGENTAUS_API_KEY !== 'string' || !environment.AGENTAUS_API_KEY || !equal(Object.keys(environment).sort(), [...Object.keys(configured), 'AGENTAUS_API_KEY'].sort()) || Object.entries(configured).some(([key, value]) => environment[key] !== value) || Object.entries(environment).some(([key, value]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string' || value.includes('\0'))) throw Error('Launcher environment does not match its trusted project');
  const program = 'GUARD_SOURCE=' + JSON.stringify(guardSource) + '\n' + supervisorSource;
  const args = ['/usr/bin/env', '-i', ...Object.entries(environment).map(([key, value]) => key + '=' + value), '/usr/bin/python3', '-I', '-S', '-c', program, JSON.stringify(policy), command];
  const result = args.map(shellQuote).join(' ');
  if (Buffer.byteLength(result) > 110000) throw Error('The trusted job command exceeds its launch size limit');
  return result;
}

function identity(value, workspace) {
  if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.pid) || value.pid < 2 || !Number.isSafeInteger(value.pgid) || value.pgid < 2 || value.uid !== 501 || !/^[0-9]{1,24}$/.test(value.startTicks) || !uuid.test(value.bootID) || !hex.test(value.commandSHA256) || value.cwd !== workspace) throw Error('Invalid host job identity receipt');
  return { pid: value.pid, pgid: value.pgid, uid: 501, startTicks: value.startTicks, bootID: value.bootID, commandSHA256: value.commandSHA256, cwd: value.cwd };
}
export function parseReady(line, { policy, guardSource }) {
  if (typeof line !== 'string' || line.length > 32768 || !line.startsWith(READY_PREFIX)) throw Error('Missing trusted job readiness receipt');
  const raw = JSON.parse(line.slice(READY_PREFIX.length));
  if (raw.version !== 1 || raw.enforcedBeforeReady !== true || raw.id !== policy.id || raw.mode !== policy.mode || raw.bindingSHA256 !== policy.bindingSHA256 || raw.driverContractSHA256 !== policy.driverContractSHA256 || raw.profileSHA256 !== policy.profileSHA256 || raw.guardSHA256 !== sha256(guardSource) || raw.policySHA256 !== sha256(JSON.stringify(sorted(policy)))) throw Error('Trusted job readiness does not match its launch');
  return { version: 1, id: raw.id, mode: raw.mode, enforcedBeforeReady: true, bindingSHA256: raw.bindingSHA256, driverContractSHA256: raw.driverContractSHA256, profileSHA256: raw.profileSHA256,
    supervisor: identity(raw.supervisor, policy.workspace), payload: identity(raw.payload, policy.workspace), guardSHA256: raw.guardSHA256, policySHA256: raw.policySHA256 };
}
export function assertJobBinding(record, project, legacyBinding = null) {
  assertProjectContract(project);
  const authority = record?.jobAuthority;
  if (!authority) throw Error('Missing host-attested project job authority');
  const hasBinding = authority.bindingSHA256 !== undefined || authority.driverContractSHA256 !== undefined || record.bindingSHA256 !== undefined || record.driverContractSHA256 !== undefined;
  if (hasBinding) {
    if (authority.bindingSHA256 !== project.bindingSHA256 || authority.driverContractSHA256 !== project.driver.contractSHA256 || (record.bindingSHA256 !== undefined && record.bindingSHA256 !== project.bindingSHA256) || (record.driverContractSHA256 !== undefined && record.driverContractSHA256 !== project.driver.contractSHA256)) throw Error('Job authority belongs to another project contract');
    return false;
  }
  if (legacyBinding?.bindingSHA256 !== project.bindingSHA256 || legacyBinding?.driverContractSHA256 !== project.driver.contractSHA256) throw Error('Unbound legacy job has no matching owner-attested sidecar');
  return true;
}
export function controllerRequest(record, action, { project, legacyBinding = null } = {}) {
  const legacy = assertJobBinding(record, project, legacyBinding);
  if (!uuid.test(record.id) || !['status', 'stop', 'preview_lease'].includes(action)) throw Error('Invalid exact job control request');
  const receipt = record.jobAuthority;
  if (receipt.id !== record.id || receipt.version !== 1) throw Error('No host-attested job identity is available; no signal was sent');
  return { id: record.id, action, authority: identity(receipt.supervisor, project.driver.guestWorkspace),
    control: receipt.legacy === true ? null : project.driver.controlRoot, legacyBindingAuthorized: legacy,
    bindingSHA256: project.bindingSHA256, driverContractSHA256: project.driver.contractSHA256,
    previewGuestPort: project.preview.guestListenerPort };
}
export function tunnelMatches(saved, project, legacyBinding = null) {
  assertProjectContract(project);
  if (!saved || saved.instance !== project.driver.instance || saved.previewPort !== project.tunnel.previewForward.hostPort || saved.gatewayPort !== project.tunnel.gatewayReverse.hostPort) return false;
  const stamped = saved.bindingSHA256 !== undefined || saved.driverContractSHA256 !== undefined;
  if (stamped) return saved.bindingSHA256 === project.bindingSHA256 && saved.driverContractSHA256 === project.driver.contractSHA256 && equal(saved.routes, project.tunnel);
  return legacyBinding?.bindingSHA256 === project.bindingSHA256 && legacyBinding?.driverContractSHA256 === project.driver.contractSHA256;
}

export function markerProbeSource(project) {
  assertProjectContract(project);
  const expected = { version: 1, driverVersion: project.driver.enforcement.driver,
    bindingSHA256: project.bindingSHA256, driverContractSHA256: project.driver.contractSHA256,
    instance: project.driver.instance, workspace: project.driver.guestWorkspace, guestUID: 501, guestHome: '/home/agentau' };
  return `import json,os,stat\n_expected=${JSON.stringify(expected)}\ndef verify_marker():\n p=${JSON.stringify(PROJECT_MARKER)}\n fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)\n try:\n  s=os.fstat(fd)\n  if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1 or s.st_uid!=0 or s.st_mode&0o022 or not 2<=s.st_size<=16384:raise RuntimeError('Unsafe project marker')\n  raw=b''\n  while len(raw)<s.st_size:\n   part=os.read(fd,s.st_size-len(raw))\n   if not part:raise RuntimeError('Project marker changed')\n   raw+=part\n  a=os.fstat(fd);b=os.lstat(p)\n  for v in (a,b):\n   if stat.S_ISLNK(v.st_mode) or (s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns)!=(v.st_dev,v.st_ino,v.st_size,v.st_mtime_ns,v.st_ctime_ns):raise RuntimeError('Project marker changed')\n  r=json.loads(raw)\n  if set(r)!=set(_expected)|{'origin'} or r.get('origin') not in ('new_profile','legacy_adoption') or any(r.get(k)!=v for k,v in _expected.items()):raise RuntimeError('Project marker mismatch')\n  return True\n finally:os.close(fd)`;
}
