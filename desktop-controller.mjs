import {
  MAX_IMAGE_BYTES, validateNativeCapture, buildImageAnalysisRequest,
  validateImageAnalysis, createObservationLease,
} from './observation-contract.mjs';

function nativeDiagnostics(source) {
  const project = (value, numbers, flags, strings) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const output = {};
    for (const key of numbers) if (Number.isFinite(value[key]) && value[key] >= 0) output[key] = value[key];
    for (const key of flags) if (typeof value[key] === 'boolean') output[key] = value[key];
    for (const key of strings) if (typeof value[key] === 'string' && value[key].length <= 4096) output[key] = value[key];
    return output;
  };
  return { version: 1,
    identity: project(source?.identity, ['pid', 'parentPID', 'realUID', 'effectiveUID', 'executableDevice', 'executableInode'],
      ['identityObservationOnly', 'signatureValidityChecked'], ['bundleIdentifier', 'bundlePath', 'executablePath', 'executableSHA256', 'codeSignatureCDHash', 'codeSignatureIdentifier']),
    capabilities: project(source?.capabilities, [], ['screenRecordingPreflight', 'accessibilityTrusted', 'postEventPreflight', 'checksOnly'], []),
    capture: project(source?.capture, ['childPID', 'spawnErrorCode', 'exitStatus', 'stderrBytes', 'stderrPrefixBytes', 'elapsedMs'],
      ['timedOut', 'childReaped', 'spawnAttempted', 'childStarted', 'stderrTruncated', 'stderrCountCapped'],
      ['captureExecutable', 'spawnErrorDomain', 'terminationReason', 'stderrPrefix']),
  };
}

// The production adapter supplies fixed native transport and AgentAU completion.
// Tests replace those boundaries without reading a screen or submitting input.
export function createDesktopController({ capture, action, analyse, authorize, now, maxAgeMs = 120000 }) {
  const leases = new Map();
  const permits = new Map();
  let owner = null;
  const leaseFor = sessionID => {
    if (!leases.has(sessionID)) leases.set(sessionID, createObservationLease({ sessionID, now, maxAgeMs }));
    return leases.get(sessionID);
  };
  const check = (session, signal) => {
    signal?.throwIfAborted();
    if (!session?.computerEnabled || typeof session.id !== 'string') throw Error('Computer control is off for this session.');
  };
  async function exclusive(session, signal, operation) {
    check(session, signal);
    if (owner) throw Error('Another desktop operation is still running. No input was submitted.');
    // A shared desktop has one current observation authority even when calls
    // are sequential. AX labels/frames do not reveal another session's typing.
    for (const [sessionID, other] of leases) if (sessionID !== session.id) {
      other.invalidate('stop');
      permits.get(sessionID)?.revoke();
    }
    owner = session.id;
    const lease = leaseFor(session.id);
    const cancel = () => lease.invalidate('stop');
    signal?.addEventListener('abort', cancel, { once: true });
    try { return await operation(lease); }
    finally { signal?.removeEventListener('abort', cancel); owner = null; }
  }
  return {
    invalidate(sessionID, reason = 'stop') { leases.get(sessionID)?.invalidate(reason); permits.get(sessionID)?.revoke(); },
    state(sessionID) { return leases.get(sessionID)?.state() ?? { sessionID, available: false, observationID: null, reason: 'none' }; },
    observe(session, { signal, trackUsage } = {}) {
      return exclusive(session, signal, async lease => {
        const ticket = lease.begin();
        let stage = 'native_transport_unavailable';
        try {
          const result = await capture({ signal });
          check(session, signal);
          if (result?.error) {
            lease.invalidate('native_failure');
            const known = ['capture_spawn_failed', 'capture_timed_out', 'capture_exit_failed', 'capture_file_unavailable',
              'capture_file_read_failed', 'image_decode_failed', 'pixel_decode_failed'];
            return { error: 'Native screen capture did not produce an available image.',
              errorStage: known.includes(result.errorStage) ? result.errorStage : 'native_capture_failed', inputSubmitted: false,
              diagnostics: nativeDiagnostics(result.diagnostics) };
          }
          stage = 'native_result_invalid';
          const encoded = result?.imageBase64;
          if (typeof encoded !== 'string' || encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4
            || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
            throw Error('The native helper returned invalid bounded image bytes.');
          const bytes = Buffer.from(encoded, 'base64');
          const nativeCapture = validateNativeCapture(result.capture, bytes);
          // PNG bytes are consumed exactly once and never enter a task event.
          delete result.imageBase64;
          const request = buildImageAnalysisRequest(nativeCapture, ticket);
          check(session, signal);
          stage = 'image_analysis_unavailable';
          const response = await analyse(request, { signal });
          trackUsage?.(response);
          check(session, signal);
          stage = 'image_analysis_invalid';
          const analysis = validateImageAnalysis(nativeCapture, response);
          const accepted = lease.accept(ticket, nativeCapture, analysis);
          return {
            observationID: accepted.observationID, capture: accepted.capture,
            analysis: accepted.analysis, actionableTargetCount: accepted.actionableTargetCount,
            observation: 'One AgentAU image-analysis response with raw OS geometry. No local OCR or inference was used.',
            inputSubmitted: false, reobserveAfterInput: true,
            diagnostics: nativeDiagnostics(result.diagnostics),
          };
        } catch (error) {
          lease.invalidate(signal?.aborted ? 'stop' : 'native_failure');
          if (signal?.aborted) throw error;
          const diagnostic = / Diagnostic ([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}) saved privately\.$/i.exec(error?.message || '');
          return { error: 'Desktop observation did not produce validated AgentAU image analysis. No action authority was created.',
            errorStage: stage, ...(diagnostic ? { diagnosticID: diagnostic[1] } : {}), inputSubmitted: false };
        }
      });
    },
    act(session, args, { signal } = {}) {
      return exclusive(session, signal, async lease => {
        const plan = lease.planAction(args);
        check(session, signal);
        const permit = await authorize({ sessionID: session.id, plan });
        permits.set(session.id, permit);
        const cancel = () => permit.revoke();
        signal?.addEventListener('abort', cancel, { once: true });
        try {
          check(session, signal);
          return await action(permit.request, { signal });
        } finally {
          signal?.removeEventListener('abort', cancel);
          permit.revoke();
          if (permits.get(session.id) === permit) permits.delete(session.id);
        }
      });
    },
  };
}
