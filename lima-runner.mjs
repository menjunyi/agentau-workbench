import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn, execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveLima, resolveLsof, observeHostExecutable } from "./host-platform.mjs";
const execFileAsync = promisify(execFile);
import {
  ROOT,
  STATE,
  PROJECT,
  GATEWAY_TOKEN,
  redact,
  atomic,
  within,
} from "./config.mjs";
export const INSTANCE = PROJECT.driver.instance;
const WORKSPACE = PROJECT.controller.workspace;
export const LIMA = resolveLima({ required: false });
export const SSH_CONFIG = path.join(
  os.homedir(),
  ".lima",
  INSTANCE,
  "ssh.config",
);
export const VM_DATA = PROJECT.driver.runtimeData;
export const VM_PREVIEW_PORT = PROJECT.tunnel.previewForward.hostPort;
import { assertProjectContract, jobPolicy, jobCommand, parseReady, controllerRequest, tunnelMatches, markerProbeSource } from "./job-protocol.mjs";
import { getLegacyProjectBinding } from "./project-legacy.mjs";
assertProjectContract(PROJECT);
if (STATE !== PROJECT.controller.stateRoot) throw Error("Driver state does not match the trusted project binding");
import { readOwnedPreview } from "./preview-status.mjs";
const alias = "lima-" + INSTANCE;
const shellQuote = (s) => "'" + String(s).replaceAll("'", "'\\''") + "'";
const hostEnv = {
  PATH: `${LIMA ? path.dirname(LIMA) + ":" : ""}/usr/bin:/bin:/usr/sbin:/sbin`,
  HOME: os.homedir(),
  LANG: "en_US.UTF-8",
};
const excludes = PROJECT.driver.codeSync.excludes;
let tunnel;
let tunnelCreation;
const SSH_EXECUTABLE = "/usr/bin/ssh";
function sshArgs() {
  return [
    "-F",
    SSH_CONFIG,
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=10",
    alias,
  ];
}
function sshRun(command, { timeout = 30000 } = {}) {
  return execFileSync("/usr/bin/ssh", [...sshArgs(), command], {
    env: hostEnv,
    encoding: "utf8",
    timeout,
    maxBuffer: 2e6,
  });
}
export function vmReady() {
  if (!fs.existsSync(SSH_CONFIG)) return false;
  try {
    return (
      sshRun(["/usr/bin/python3", "-I", "-S", "-c", markerProbeSource(PROJECT) + "\nverify_marker()\nprint(\"ready\")"].map(shellQuote).join(" "), {
        timeout: 3000,
      }).trim() === "ready"
    );
  } catch {
    return false;
  }
}
export async function syncCode(direction, { signal } = {}) {
  within(WORKSPACE);
  const { stdout: r } = await execFileAsync(
    "/usr/bin/ssh",
    [
      ...sshArgs(),
      `test "$(realpath -- ${shellQuote(WORKSPACE)})" = ${shellQuote(WORKSPACE)} && test -d ${shellQuote(WORKSPACE)} && printf safe`,
    ],
    { env: hostEnv, encoding: "utf8", timeout: 30000, maxBuffer: 2e6, signal },
  );
  if (r.trim() !== "safe")
    throw Error("VM project directory is not a real isolated directory");
  const source =
    direction === "to" ? WORKSPACE + "/" : alias + ":" + WORKSPACE + "/";
  const dest =
    direction === "to" ? alias + ":" + WORKSPACE + "/" : WORKSPACE + "/";
  await execFileAsync(
    "/usr/bin/rsync",
    [
      "-az",
      "--safe-links",
      "--no-specials",
      "--no-devices",
      "--delete",
      ...excludes.map((x) => "--exclude=" + x),
      "-e",
      "/usr/bin/ssh -F " + shellQuote(SSH_CONFIG) + " -o BatchMode=yes",
      source,
      dest,
    ],
    { env: hostEnv, timeout: 120000, maxBuffer: 2e6, signal },
  );
}
function gatewayEnv() {
  return { ...PROJECT.guestEnvironmentWithoutToken, AGENTAUS_API_KEY: GATEWAY_TOKEN };
}
export function tunnelArgv() {
  return ["-F", SSH_CONFIG, "-N", "-o", "ControlMaster=no", "-o", "ControlPath=none",
    "-o", "ControlPersist=no", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes",
    "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-R",
    `127.0.0.1:${PROJECT.tunnel.gatewayReverse.guestPort}:127.0.0.1:${PROJECT.tunnel.gatewayReverse.hostPort}`,
    "-L", `127.0.0.1:${VM_PREVIEW_PORT}:127.0.0.1:${PROJECT.tunnel.previewForward.guestPort}`, alias];
}
const argvSHA256 = argv => crypto.createHash("sha256").update(JSON.stringify(argv)).digest("hex");
const bounded = (value, maximum = 16384) => {
  if (typeof value !== "string" || Buffer.byteLength(value) > maximum || value.includes("\0")) throw Error("Tunnel metadata exceeded its observation boundary");
  return value;
};
function metadataCommand(file, args, execute = execFileSync) {
  try { return bounded(execute(file, args, { encoding: "utf8", env: hostEnv, timeout: 3000, maxBuffer: 16384 })); }
  catch { throw Error("Selected tunnel process metadata could not be verified"); }
}
export function previewListeners({ execute = execFileSync, platform = process.platform, io = fs } = {}) {
  let text;
  try {
    text = bounded(execute(resolveLsof({ platform, io }), ["-nP", "-iTCP:" + VM_PREVIEW_PORT, "-sTCP:LISTEN", "-Fpn"],
      { encoding: "utf8", env: hostEnv, timeout: 3000, maxBuffer: 16384 }));
  } catch (error) {
    if (error.status === 1 && !String(error.stdout || "").trim() && !String(error.stderr || "").trim()) return [];
    throw Error("Configured preview-listener ownership is unknown");
  }
  const entries = []; let pid;
  for (const line of text.split("\n").filter(Boolean)) {
    if (/^p[0-9]+$/.test(line)) { pid = Number(line.slice(1)); if (!Number.isSafeInteger(pid) || pid < 2) throw Error("Invalid preview-listener identity"); }
    else if (line.startsWith("n") && pid) entries.push({ pid, address: line.slice(1) });
    else if (!/^f[0-9]+[a-z]*$/.test(line)) throw Error("Unexpected preview-listener metadata");
  }
  return entries;
}
// Read only the executable path through the host's process API. The command
// observation remains explicitly flattened; controller launch argv is separate.
export function observeTunnel(pid, { execute = execFileSync, platform = process.platform, io = fs } = {}) {
  if (!Number.isSafeInteger(pid) || pid < 2 || pid > 2147483647) throw Error("Invalid selected tunnel PID");
  const readStart = () => metadataCommand("/bin/ps", ["-p", String(pid), "-o", "lstart="], execute).trim();
  const readUID = () => {
    const text = metadataCommand("/bin/ps", ["-p", String(pid), "-o", "uid="], execute).trim();
    if (!/^[0-9]+$/.test(text)) throw Error("Unknown tunnel process owner");
    return Number(text);
  };
  const readExecutable = () => {
    return observeHostExecutable(pid, { platform, execute, environment: hostEnv });
  };
  const osStart = readStart(), uid = readUID(), executable = readExecutable();
  const flattenedCommand = metadataCommand("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="], execute).trim();
  const listeners = previewListeners({ execute, platform, io });
  if (!osStart || osStart.includes("\n") || readStart() !== osStart || readUID() !== uid || readExecutable() !== executable)
    throw Error("The selected tunnel identity changed during observation");
  return { pid, osStart, uid, executable, flattenedCommand, listeners,
    commandObservation: "flattened_ps_command", kernelArgvObserved: false };
}
export function launchProvenance(pid, osStart, source = "controller_spawn") {
  const argv = tunnelArgv();
  return { version: 1, source, pid, osStart, uid: process.getuid(), executable: SSH_EXECUTABLE,
    argv, argvSHA256: argvSHA256(argv), kernelArgvObserved: false };
}
export function validateTunnelProvenance(saved, legacyBinding = null) {
  if (!tunnelMatches(saved, PROJECT, legacyBinding) || !Number.isSafeInteger(saved.pid) || saved.pid < 2 || typeof saved.osStart !== "string" || !saved.osStart)
    throw Error("The saved tunnel has no matching project binding or identity");
  const stamped = saved.bindingSHA256 !== undefined || saved.driverContractSHA256 !== undefined;
  const proof = stamped ? saved.launchProvenance : legacyBinding?.launchProvenance;
  const expectedSource = stamped ? "controller_spawn" : "owner_attested_legacy_launch";
  const argv = tunnelArgv();
  if (!proof || proof.version !== 1 || proof.source !== expectedSource || proof.pid !== saved.pid || proof.osStart !== saved.osStart || proof.uid !== process.getuid() || proof.executable !== SSH_EXECUTABLE || JSON.stringify(proof.argv) !== JSON.stringify(argv) || proof.argvSHA256 !== argvSHA256(argv) || proof.kernelArgvObserved !== false)
    throw Error("Tunnel attachment lacks exact trusted launch-vector provenance");
  return { proof, expectedSource, argv };
}
export function verifyTunnelAttachment(saved, { legacyBinding = null, observe = observeTunnel } = {}) {
  const { proof, expectedSource, argv } = validateTunnelProvenance(saved, legacyBinding);
  const current = observe(saved.pid);
  if (current.pid !== saved.pid || current.osStart !== saved.osStart || current.uid !== proof.uid || current.executable !== SSH_EXECUTABLE || current.flattenedCommand !== [SSH_EXECUTABLE, ...argv].join(" ") || current.commandObservation !== "flattened_ps_command" || current.kernelArgvObserved !== false)
    throw Error("The observed tunnel process differs from its controller launch identity");
  if (!Array.isArray(current.listeners) || !current.listeners.length || current.listeners.some(entry => entry.pid !== saved.pid || entry.address !== "127.0.0.1:" + VM_PREVIEW_PORT))
    throw Error("The configured preview listener is not owned exclusively by this tunnel");
  return { ...current, launchVectorSource: expectedSource, argvSHA256: proof.argvSHA256,
    argvEvidence: "trusted_launch_vector_with_flattened_live_corroboration", kernelArgvObserved: false };
}
export function previewTransportLease() {
  // Preview inspection never creates or repairs a tunnel. The persisted record
  // is checked afresh so an in-memory cached identity cannot authorize a GET.
  const saved = readTunnelRecord(path.join(STATE, "vm-tunnel.json"));
  const current = verifyTunnelAttachment(saved, { legacyBinding: legacyTunnelBinding(saved) });
  const identity = { pid: current.pid, osStart: current.osStart, uid: current.uid,
    executable: current.executable, argvSHA256: current.argvSHA256, listeners: current.listeners,
    bindingSHA256: PROJECT.bindingSHA256, driverContractSHA256: PROJECT.driver.contractSHA256 };
  return { version: 1, owned: true, bindingSHA256: PROJECT.bindingSHA256,
    driverContractSHA256: PROJECT.driver.contractSHA256, hostPort: VM_PREVIEW_PORT,
    identitySHA256: crypto.createHash("sha256").update(JSON.stringify(identity)).digest("hex") };
}
function readTunnelRecord(file) {
  let fd;
  try {
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.getuid() || before.size > 32768 || (before.mode & 0o022)) throw Error();
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const opened = fs.fstatSync(fd);
    const same = value => ["dev", "ino", "size", "mtimeMs", "ctimeMs"].every(key => value[key] === before[key]);
    if (!opened.isFile() || opened.nlink !== 1 || !same(opened)) throw Error();
    const bytes = Buffer.alloc(before.size); let offset = 0;
    while (offset < bytes.length) { const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset); if (!count) throw Error(); offset += count; }
    if (!same(fs.fstatSync(fd)) || !same(fs.lstatSync(file))) throw Error();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch { throw Error("The saved tunnel record is invalid; no automatic replacement was attempted"); }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function legacyTunnelBinding(saved) {
  return saved.bindingSHA256 === undefined && saved.driverContractSHA256 === undefined
    ? getLegacyProjectBinding(saved, { project: PROJECT, stateRoot: STATE, kind: "tunnel" }) : null;
}
function reusableTunnel(saved) {
  const legacyBinding = legacyTunnelBinding(saved);
  validateTunnelProvenance(saved, legacyBinding);
  try { process.kill(saved.pid, 0); }
  catch (error) {
    if (error.code !== "ESRCH") throw Error("The selected tunnel liveness is unknown");
    if (previewListeners().length) throw Error("A foreign preview listener prevents tunnel recreation");
    return false;
  }
  verifyTunnelAttachment(saved, { legacyBinding });
  return true;
}
async function ensureTunnelOwned() {
  if (tunnel?.record) {
    if (reusableTunnel(tunnel.record)) return;
    tunnel = null;
  }
  if (tunnel) throw Error("A newly launched tunnel is still unconfirmed; no replacement was attempted");
  const file = path.join(STATE, "vm-tunnel.json");
  if (fs.existsSync(file)) {
    const saved = readTunnelRecord(file);
    if (reusableTunnel(saved)) { tunnel = { record: saved }; return; }
  }
  if (previewListeners().length) throw Error("An existing preview listener prevents a new tunnel launch");
  const log = fs.openSync(path.join(STATE, "vm-tunnel.log"), "a", 0o600);
  let cp;
  try { cp = spawn(SSH_EXECUTABLE, tunnelArgv(), { env: hostEnv, stdio: ["ignore", log, log], detached: true }); }
  finally { fs.closeSync(log); }
  tunnel = { process: cp };
  let exited = false;
  cp.on("exit", () => { exited = true; if (tunnel?.process === cp) tunnel = null; });
  cp.on("error", () => { exited = true; if (tunnel?.process === cp) tunnel = null; });
  await new Promise(resolve => setTimeout(resolve, 400));
  if (exited || cp.exitCode !== null || !Number.isSafeInteger(cp.pid)) throw Error("The VM tunnel could not start; inspect private vm-tunnel.log");
  const osStart = metadataCommand("/bin/ps", ["-p", String(cp.pid), "-o", "lstart="]).trim();
  const saved = { pid: cp.pid, osStart, previewPort: VM_PREVIEW_PORT, gatewayPort: PROJECT.tunnel.gatewayReverse.hostPort,
    instance: INSTANCE, bindingSHA256: PROJECT.bindingSHA256, driverContractSHA256: PROJECT.driver.contractSHA256,
    profileSHA256: PROJECT.profileSHA256, routes: PROJECT.tunnel,
    launchProvenance: launchProvenance(cp.pid, osStart) };
  tunnel = { process: cp, record: saved };
  verifyTunnelAttachment(saved);
  atomic(file, saved);
}
export async function ensureTunnel() {
  if (tunnelCreation) return tunnelCreation;
  const pending = ensureTunnelOwned();
  tunnelCreation = pending;
  try { return await pending; }
  finally { if (tunnelCreation === pending) tunnelCreation = null; }
}
function validateID(id) {
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id))
    throw Error("Invalid process ID");
}
function authorityFor(rec) {
  if (rec.jobAuthority) return rec.jobAuthority;
  const file = path.join(STATE, "legacy-job-authorities.json");
  if (!fs.existsSync(file)) return null;
  const entries = JSON.parse(fs.readFileSync(file, "utf8"));
  return entries[rec.id] || null;
}
function controlJob(rec, action) {
  const authority = authorityFor(rec);
  const candidate = { ...rec, jobAuthority: authority };
  const legacy = authority && authority.bindingSHA256 === undefined && authority.driverContractSHA256 === undefined
    ? getLegacyProjectBinding(candidate, { project: PROJECT, stateRoot: STATE, kind: "job" }) : null;
  const request = controllerRequest(candidate, action, { project: PROJECT, legacyBinding: legacy });
  const source = fs.readFileSync(path.join(ROOT, "scripts/job-control.py"), "utf8");
  const command = ["/usr/bin/env", "-i", "PATH=/usr/bin:/bin", "HOME=" + PROJECT.driver.guestHome, "LANG=C.UTF-8",
    "/usr/bin/python3", "-I", "-S", "-c", source, JSON.stringify(request)].map(shellQuote).join(" ");
  let result;
  try { result = JSON.parse(sshRun(command, { timeout: 12000 })); }
  catch { throw Error("The exact job controller could not confirm its result; no unverified fallback is attempted"); }
  if (result.bindingSHA256 !== PROJECT.bindingSHA256 || result.driverContractSHA256 !== PROJECT.driver.contractSHA256 || result.id !== rec.id || !["running", "exited", "stopped", "identity_mismatch", "stop_unconfirmed"].includes(result.status))
    throw Error("The trusted job controller could not verify its response");
  return result;
}
export function vmProcessStatus(rec) {
  validateID(rec.id);
  try {
    const result = controlJob(rec, "status");
    return { ...rec, runner: "lima", status: result.status,
      identityVerified: result.verifiedIdentity === true,
      lastObservedAt: new Date(result.observedAtUnixMs).toISOString(),
      observationSource: "host_attested_identity_readback",
      output: redact(result.output ?? rec.output ?? ""),
      outputSource: result.output === undefined ? "cached_legacy" : "protected_controller_log",
      completion: result.completion, logFile: undefined };
  } catch {
    return { ...rec, status: "unknown", identityVerified: false,
      lastObservedAt: new Date().toISOString(),
      error: "No current host-attested job identity could be verified; cached metadata is not proof of liveness" };
  }
}
export function stopVMProcess(rec) {
  validateID(rec.id);
  const result = controlJob(rec, "stop");
  return { id: rec.id, status: result.status,
    stopped: result.status === "stopped" || result.status === "exited",
    alreadyExited: result.status === "exited", identityVerified: result.verifiedIdentity === true,
    lastObservedAt: new Date(result.observedAtUnixMs).toISOString() };
}
export async function vmPreviewStatus(rec, { signal } = {}) {
  signal?.throwIfAborted();
  validateID(rec.id);
  const lease = controlJob(rec, "preview_lease");
  return readOwnedPreview(lease, { project: PROJECT, signal,
    confirmLease: () => controlJob(rec, "preview_lease"), confirmTransport: previewTransportLease });
}
export async function runLima(args, { signal, onRecord } = {}) {
  if (!vmReady()) throw Error("The dedicated AgentAU VM is not ready. Shell execution is paused; no host-shell fallback is used.");
  if (signal?.aborted) throw new DOMException("VM job cancelled before launch", "AbortError");
  await ensureTunnel();
  await syncCode("to", { signal });
  if (signal?.aborted) throw new DOMException("VM job cancelled before launch", "AbortError");
  const id = crypto.randomUUID();
  const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/job-startup-baseline.json"), "utf8")).entries;
  const policy = jobPolicy({ project: PROJECT, id,
    background: args.background, timeout: args.timeout, startupBaseline: baseline });
  const guardSource = fs.readFileSync(path.join(ROOT, "scripts/job-guard.py"), "utf8");
  const supervisorSource = fs.readFileSync(path.join(ROOT, "scripts/job-supervisor.py"), "utf8");
  const remote = jobCommand({ project: PROJECT, policy, command: args.command, guardSource, supervisorSource, environment: gatewayEnv() });
  const rec = { id, runner: "lima", instance: INSTANCE, bindingSHA256: PROJECT.bindingSHA256, driverContractSHA256: PROJECT.driver.contractSHA256, profileSHA256: PROJECT.profileSHA256, command: args.command,
    status: "starting", background: args.background === true,
    startedAt: new Date().toISOString(), previewURL: `http://127.0.0.1:${VM_PREVIEW_PORT}`,
    executionPolicy: { phase: "configured", enforcedBeforeReady: false, configuredSignalScope: true, foregroundRuntimeDataWrite: false,
      tcpConnectPorts: PROJECT.driver.enforcement.foreground.tcpConnectPorts, tcpBindPorts: args.background === true ? PROJECT.driver.enforcement.background.tcpBindPorts : [],
      unixSocketCaveat: "Pathname Unix IPC proxies are not fully isolated by ABI8" } };
  const cp = spawn("/usr/bin/ssh", [...sshArgs(), remote], {
    env: hostEnv, detached: true, stdio: ["ignore", "pipe", "pipe"],
  });
  rec.pid = cp.pid;
  onRecord?.(rec);
  let output = "", firstLine = "", ready = false, stopped = false, stopFailure = null;
  const abort = () => {
    stopped = true;
    if (rec.jobAuthority) {
      try {
        const result = stopVMProcess(rec);
        if (!result.stopped) stopFailure = "Exact process stop was not confirmed";
      } catch { stopFailure = "Exact process stop could not verify its host identity"; }
    }
  };
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const addOutput = (text) => { output = (output + redact(text)).slice(-100000); };
  let protocolFailure = null;
  cp.stdout.setEncoding("utf8"); cp.stderr.setEncoding("utf8");
  cp.stdout.on("data", (part) => {
    if (ready) return addOutput(part);
    firstLine += part;
    const index = firstLine.indexOf("\n");
    if (index < 0) {
      if (firstLine.length > 32768) protocolFailure = "Trusted VM job readiness exceeded its limit";
      return;
    }
    try {
      rec.jobAuthority = parseReady(firstLine.slice(0, index), { policy, guardSource });
      rec.guestPid = rec.jobAuthority.payload.pid;
      rec.guestSupervisorPid = rec.jobAuthority.supervisor.pid;
      rec.status = "running"; ready = true;
      rec.executionPolicy.phase = "enforced"; rec.executionPolicy.enforcedBeforeReady = true;
      onRecord?.(rec);
      addOutput(firstLine.slice(index + 1)); firstLine = "";
      if (stopped) abort();
    } catch { protocolFailure = "Trusted VM job readiness was invalid; no success is inferred"; }
  });
  cp.stderr.on("data", addOutput);
  return await new Promise((resolve) => {
    let settled = false;
    const finish = async (code, error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      clearTimeout(timer);
      error = error || protocolFailure || stopFailure || (!ready ? "No trusted job identity was received" : null);
      try {
        // Stop saves completed filesystem changes; an already-aborted model signal must not cancel this copy.
        await syncCode("from");
      } catch { error = error || "Code sync failed; saved guest changes were not confirmed on the host"; }
      if (args.background && !error && !stopped) {
        const current = vmProcessStatus(rec);
        Object.assign(rec, current); onRecord?.(rec);
        resolve({ ...current, output: current.output || output });
      } else {
        Object.assign(rec, { status: stopped ? (error ? "unknown" : "stopped") : error ? "failed" : "exited",
          exitCode: code, finishedAt: new Date().toISOString() });
        onRecord?.(rec);
        resolve({ id, runner: "lima", exitCode: code, error, output, stopped, executionPolicy: rec.executionPolicy });
      }
    };
    cp.on("error", () => finish(null, "The trusted VM SSH job could not launch"));
    cp.on("exit", (code) => finish(code, code === 255 ? "VM SSH connection failed" : null));
    const timer = setTimeout(() => { abort(); finish(null, "Command timed out; exact owned-process stop was requested"); }, (policy.timeout + 10) * 1000);
  });
}
