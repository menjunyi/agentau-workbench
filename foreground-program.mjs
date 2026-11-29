import path from 'node:path';
import { assertProjectContract, shellQuote } from './job-protocol.mjs';

const plain = value => value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const completionKeys = ['bindingSHA256', 'driverContractSHA256', 'exitCode', 'finishedAtUnixMs', 'id', 'reason', 'remainingDescendants'];
const unknown = reason => ({ known: false, exitCode: null, signal: null, reason, source: 'protected_controller_completion' });

export function prepareForegroundProgram(args) {
  if (!plain(args) || Object.keys(args).some(key => !['executable', 'argv', 'timeout'].includes(key)))
    throw Error('Use only executable, argv and optional timeout for a foreground program');
  const { executable, argv, timeout = 120 } = args;
  if (typeof executable !== 'string' || !path.posix.isAbsolute(executable) || path.posix.normalize(executable) !== executable || executable === '/' || /[\x00-\x1f\x7f]/.test(executable) || Buffer.byteLength(executable) > 4096)
    throw Error('The executable must be one bounded canonical absolute guest path');
  if (!Array.isArray(argv) || argv.length > 128 || argv.some(arg => typeof arg !== 'string' || arg.includes('\0') || Buffer.byteLength(arg) > 32768))
    throw Error('argv must contain at most 128 bounded strings without NUL');
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300)
    throw Error('Foreground timeout must be an integer from 1 to 300 seconds');
  const command = 'exec -- ' + [executable, ...argv].map(shellQuote).join(' ');
  if (Buffer.byteLength(shellQuote(command)) > 32768)
    throw Error('The encoded foreground argument payload exceeds 32 KiB');
  return { executable, argv: [...argv], timeout, command };
}

function matchingAuthority(project, record, transport) {
  const authority = record?.jobAuthority;
  return Boolean(record && record.runner === 'lima' && record.background === false && record.instance === project.driver.instance && record.id === transport?.id &&
    record.bindingSHA256 === project.bindingSHA256 && record.profileSHA256 === project.profileSHA256 && record.driverContractSHA256 === project.driver.contractSHA256 &&
    authority?.id === record.id && authority.version === 1 && authority.mode === 'foreground' && authority.enforcedBeforeReady === true &&
    authority.bindingSHA256 === project.bindingSHA256 && authority.profileSHA256 === project.profileSHA256 && authority.driverContractSHA256 === project.driver.contractSHA256);
}

function nativeCompletion(project, record, transport, current) {
  if (!matchingAuthority(project, record, transport)) return unknown('matching_foreground_authority_unavailable');
  if (current?.id !== record.id || !['exited', 'stopped'].includes(current.status))
    return unknown('terminal_controller_result_unavailable');
  const value = current.completion;
  if (!plain(value) || Object.keys(value).sort().join() !== completionKeys.join() || value.id !== record.id ||
      value.bindingSHA256 !== project.bindingSHA256 || value.driverContractSHA256 !== project.driver.contractSHA256 ||
      !Number.isInteger(value.exitCode) || value.exitCode < -64 || value.exitCode > 255 ||
      !Number.isSafeInteger(value.finishedAtUnixMs) || value.finishedAtUnixMs < 1 || value.remainingDescendants !== 0 ||
      !['exited', 'timeout', 'stopped'].includes(value.reason))
    return unknown('matching_complete_record_unavailable');
  return { known: true, exitCode: value.exitCode < 0 ? null : value.exitCode, signal: value.exitCode < 0 ? -value.exitCode : null,
    reason: value.reason, finishedAtUnixMs: value.finishedAtUnixMs, remainingDescendants: 0, source: 'protected_controller_completion' };
}

export function createForegroundProgram({ project, run, status, onRecord = () => {} }) {
  assertProjectContract(project);
  if (typeof run !== 'function' || typeof status !== 'function' || typeof onRecord !== 'function') throw Error('Trusted foreground runner boundaries are required');
  return async function executeProgram(args, { signal } = {}) {
    const request = prepareForegroundProgram(args);
    signal?.throwIfAborted();
    let record;
    const requested = { executable: request.executable, argv: request.argv, cwd: project.driver.guestWorkspace, timeout: request.timeout, background: false };
    let transport;
    try {
      transport = await run({ command: request.command, timeout: request.timeout, background: false }, {
        signal, onRecord(value) { record = structuredClone(value); onRecord(value); },
      });
    } catch {
      return { id: record?.id ?? null, runner: 'lima', requested, native: unknown('runner_failed_or_unknown'),
        transport: { exitCode: null, outcome: 'failed_or_unknown' }, executionStatus: 'unknown', outcomeUnknown: true, doNotReplay: true,
        error: 'The foreground runner did not return a confirmed transport result. No retry or fallback was attempted.' };
    }
    let current;
    // A result without its own READY authority cannot authorize a controller read.
    if (matchingAuthority(project, record, transport)) {
      try { current = await status(record); } catch {}
    }
    const native = nativeCompletion(project, record, transport, current);
    const executionStatus = !native.known ? 'unknown' : native.reason !== 'exited' ? 'interrupted' : native.signal !== null ? 'signaled' : 'exited';
    const error = executionStatus === 'unknown' ? 'Native foreground outcome could not be verified. Do not replay the program.'
      : executionStatus === 'interrupted' ? 'The guarded foreground job timed out or was stopped; native exit is recorded separately.'
      : executionStatus === 'signaled' ? 'The requested program ended by signal; native signal is recorded separately.'
      : typeof transport?.error === 'string' && transport.error ? 'Foreground transport reported an error; native outcome is recorded separately.' : null;
    return { id: transport?.id ?? record?.id ?? null, runner: 'lima', requested, native,
      ...(native.known && native.exitCode !== null ? { exitCode: native.exitCode } : {}),
      ...(native.known && native.signal !== null ? { signal: native.signal } : {}),
      transport: { exitCode: Number.isInteger(transport?.exitCode) ? transport.exitCode : null,
        stopped: transport?.stopped === true, error: typeof transport?.error === 'string' ? transport.error : null },
      output: typeof transport?.output === 'string' ? transport.output : '', outputSource: 'runner_transport_bounded',
      executionStatus, ...(error ? { error } : {}),
      outcomeUnknown: !native.known, doNotReplay: !native.known,
      nestedProgramExitNotInferred: true };
  };
}
