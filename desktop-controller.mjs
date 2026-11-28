import {
  MAX_IMAGE_BYTES, validateNativeCapture, buildImageAnalysisRequest,
  validateImageAnalysis, imageAnalysisRejectionCode, createObservationLease,
} from './observation-contract.mjs';
import { createDesktopVerification } from './desktop-verification.mjs';

const captureFailures = {
  foreground_window_outside_primary: {
    errorMessage: 'The foreground window extends beyond the primary display.',
    recoveryHint: 'Restore or move the window fully onto the primary display, then observe again.',
  },
  foreground_window_changed: {
    errorMessage: 'The foreground window changed during capture.',
    recoveryHint: 'Keep the target window in front until observation finishes, then observe again.',
  },
  foreground_window_unavailable: {
    errorMessage: 'There is no foreground window to observe.',
    recoveryHint: 'Bring the target window to the front, then observe again.',
  },
  foreground_geometry_unavailable: {
    errorMessage: 'The foreground window’s visible bounds could not be verified.',
    recoveryHint: 'Restore the target window and keep it on the primary display, then observe again.',
  },
  desktop_locked: {
    errorMessage: 'The interactive desktop is locked or unavailable.',
    recoveryHint: 'Unlock the desktop and bring the target window to the front, then observe again.',
  },
};
const legacyCaptureFailures = new Map([
  ['The foreground window must be fully on the primary display', 'foreground_window_outside_primary'],
  ['The foreground window changed during observation', 'foreground_window_changed'],
  ['There is no foreground window', 'foreground_window_unavailable'],
  ['The interactive input desktop is unavailable or locked', 'desktop_locked'],
]);
function knownCaptureFailure(source) {
  const code = Object.hasOwn(captureFailures, source?.errorCode) ? source.errorCode
    : legacyCaptureFailures.get(source?.error ?? source?.message);
  return code ? { errorStage: code, ...captureFailures[code] } : null;
}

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
export function createDesktopController({ capture, action, analyse, authorize, now, maxAgeMs = 120000,
  verification = createDesktopVerification() }) {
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
        const verificationTicket = verification.beginObservation(session, { signal });
        const ticket = lease.begin();
        let stage = 'native_transport_unavailable';
        try {
          const result = await capture({ signal });
          check(session, signal);
          if (result?.error) {
            lease.invalidate('native_failure');
            const failure = knownCaptureFailure(result);
            const known = ['capture_spawn_failed', 'capture_timed_out', 'capture_exit_failed', 'capture_file_unavailable',
              'capture_file_read_failed', 'image_decode_failed', 'pixel_decode_failed'];
            return { error: failure?.errorMessage ?? 'Native screen capture did not produce an available image.',
              errorStage: known.includes(result.errorStage) ? result.errorStage : 'native_capture_failed', inputSubmitted: false,
              ...(failure ?? {}),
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
          stage = 'observation_acceptance_invalid';
          const accepted = lease.accept(ticket, nativeCapture, analysis);
          stage = 'desktop_verification_record_unavailable';
          verification.acceptObservation(session, verificationTicket, { signal });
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
          const failure = stage === 'native_transport_unavailable' ? knownCaptureFailure(error) : null;
          const diagnostic = / Diagnostic ([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}) saved privately\.$/i.exec(error?.message || '');
          return { error: failure?.errorMessage ?? 'Desktop observation did not produce validated AgentAU image analysis. No action authority was created.',
            errorStage: stage, ...(stage === 'image_analysis_invalid' ? { analysisRejectionCode: imageAnalysisRejectionCode(error) } : {}),
            ...(failure ?? {}), ...(diagnostic ? { diagnosticID: diagnostic[1] } : {}), inputSubmitted: false };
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
          verification.beforeInput(session, { signal });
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
