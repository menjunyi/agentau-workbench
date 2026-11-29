import { BROWSER_WIDTHS, createBrowserObservationLease, validateBrowserContext } from './browser-observation-contract.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function createBrowserController({ project, attach, launch, analyse, ownerPending = () => false, now = () => performance.now() }) {
  const origin = new URL(project.preview.url).origin;
  let owned = null, busy = false, fault = null, closing = null, operationCount = 0;
  function enabled(session, signal) {
    signal?.throwIfAborted();
    if (!session?.browserEnabled || typeof session.id !== 'string') throw Error('Isolated preview browser is off for this session');
  }
  const revoke = () => { owned?.lease.invalidate(); owned?.handle.revokeControls?.(); if (owned) owned.observationKind = null; };
  const reconcileClosed = () => {
    if (owned?.handle.lifecycleState?.().closed === true) { revoke(); owned = null; fault = null; operationCount = 0; }
  };
  async function operation(session, signal, fn) {
    enabled(session, signal);
    reconcileClosed();
    if (busy || closing) throw Error('An isolated browser operation is still pending');
    if (fault) throw Error('Isolated browser outcome is unknown; owner inspection is required');
    if (!owned && ownerPending()) throw Error('An earlier browser owner is unresolved; do not launch another browser');
    if (++operationCount > 1000) throw Error('Isolated browser operation limit reached; close the owned browser');
    if (owned && owned.sessionID !== session.id) { revoke(); throw Error('The isolated browser belongs to another session; close it first'); }
    busy = true;
    try { return await fn(); } finally { busy = false; }
  }
  async function checked(signal) {
    signal?.throwIfAborted();
    reconcileClosed();
    if (!owned) throw Error('Open the selected owned preview first');
    const attachment = await attach(owned.jobID, { signal });
    if (!same(attachment, owned.attachment)) { revoke(); throw Error('Owned preview job or tunnel changed'); }
    const context = validateBrowserContext(await owned.handle.context(), origin, owned.width);
    signal?.throwIfAborted(); return context;
  }
  function requestClose() {
    reconcileClosed();
    revoke();
    if (closing) return closing;
    if (!owned) {
      if (fault || ownerPending()) return Promise.reject(Error('Browser launch/close ownership is unresolved'));
      operationCount = 0; return Promise.resolve({ closed: true, alreadyClosed: true });
    }
    const closingOwner = owned;
    closing = (async () => {
      try {
        const result = await closingOwner.handle.close();
        if (result?.closed !== true) throw Error('Browser close not confirmed');
        if (owned === closingOwner) owned = null;
        fault = null; operationCount = 0; return result;
      } catch { fault = 'close_unknown'; throw Error('Owned browser close is unconfirmed; do not launch another browser'); }
      finally { closing = null; }
    })();
    return closing;
  }
  return {
    state() { reconcileClosed(); const lifecycle = owned?.handle.lifecycleState?.(); return { open: Boolean(owned), busy, closing: Boolean(closing || lifecycle?.closing), fault: fault || (lifecycle?.disconnected ? 'browser_disconnected_unconfirmed' : null),
      sessionID: owned?.sessionID ?? null, jobID: owned?.jobID ?? null,
      width: owned?.width ?? null, height: owned ? 900 : null, origin,
      recording: owned?.handle.recordingState() ?? { status: 'off' }, unresolvedPriorOwner: !owned && ownerPending(),
      networkBoundary: 'Selected-origin request filter; not a complete network firewall' }; },
    maintenanceReady() { reconcileClosed(); return !owned && !busy && !closing && !fault && !ownerPending(); },
    revoke(sessionID) { if (owned?.sessionID === sessionID) revoke(); },
    invalidate(sessionID) {
      if (owned?.sessionID === sessionID) { revoke(); void requestClose().catch(() => {}); }
    },
    close(sessionID) {
      if (owned && owned.sessionID !== sessionID) throw Error('The selected session does not own this browser');
      return requestClose();
    },
    open(session, args, { signal } = {}) {
      return operation(session, signal, async () => {
        if (owned) throw Error('Close the existing isolated browser before opening another');
        if (!args || Object.keys(args).sort().join(',') !== 'jobID,width' || !/^[a-f0-9-]{36}$/i.test(args.jobID) || !BROWSER_WIDTHS.includes(args.width)) throw Error('Invalid selected browser preview or viewport');
        const attachment = await attach(args.jobID, { signal });
        signal?.throwIfAborted();
        let handle;
        try { handle = await launch({ width: args.width, origin, signal }); }
        catch (error) { if (error?.outcomeUnknown) fault = 'launch_unknown'; throw error; }
        owned = { handle, sessionID: session.id, jobID: args.jobID, width: args.width, attachment,
          lease: createBrowserObservationLease({ sessionID: session.id, now }) };
        try {
          await checked(signal);
          return { opened: true, origin, width: args.width, height: 900,
            profileFresh: true, physicalDesktopUsed: false, nativePermissionsUsed: false,
            networkBoundary: 'Same-origin request filter, not a browser network firewall' };
        } catch (error) { await requestClose(); throw error; }
      });
    },
    observe(session, { signal, trackUsage } = {}) {
      return operation(session, signal, async () => {
        try {
          revoke();
          const before = await checked(signal), bytes = await owned.handle.capture();
          const after = await checked(signal);
          if (!same(before, after)) throw Error('Browser changed during capture');
          const { request } = owned.lease.prepare(bytes, after);
          const response = await analyse(request, { signal }); trackUsage?.(response);
          const final = await checked(signal);
          if (!same(after, final)) throw Error('Browser changed during AgentAU image analysis');
          const result = owned.lease.accept(response); owned.lease.invalidate();
          return { ...result, analysis: { ...result.analysis, targets: result.analysis.targets.map(({ targetID, ...estimate }) => estimate) },
            actionableTargetCount: 0, inputAuthority: false, visualEstimatesInformationalOnly: true,
            next: 'Use browser_controls for fresh owned-page input targets' };
        } catch (error) { revoke(); throw error; }
      });
    },
    controls(session, args, { signal } = {}) {
      return operation(session, signal, async () => {
        revoke();
        if (!args || typeof args !== 'object' || Array.isArray(args) || Object.getPrototypeOf(args) !== Object.prototype || Object.keys(args).length) throw Error('browser_controls accepts no arguments');
        try {
          const before = await checked(signal);
          const result = await owned.handle.controls({ sessionID: session.id, signal });
          const after = await checked(signal);
          if (!same(before, after)) throw Error('Browser changed during control observation');
          owned.observationKind = 'controls'; return result;
        } catch (error) { revoke(); throw error; }
      });
    },
    act(session, args, { signal } = {}) {
      return operation(session, signal, async () => {
        await checked(signal);
        if (owned.observationKind !== 'controls') { revoke(); throw Error('Image analysis is informational; a fresh browser_controls observation is required for input'); }
        owned.observationKind = null; owned.lease.invalidate();
        let dispatched = false;
        try {
          const result = await owned.handle.controlAction(args, { sessionID: session.id, signal }); dispatched = result?.dispatched === true;
          signal?.throwIfAborted();
          return { ...result, inputSubmitted: true, resultingUIUnverified: true, reobserveRequired: true };
        } catch (error) {
          revoke();
          if (!owned && signal?.aborted) throw signal.reason;
          if (dispatched || error?.outcomeUnknown === true) {
            fault = 'input_unknown'; throw Error('Browser input outcome is unknown; do not repeat it. Close the owned browser before another launch.');
          }
          throw error;
        }
      });
    },
    record(session, args, { signal } = {}) {
      return operation(session, signal, async () => {
        await checked(signal);
        if (!args || Object.keys(args).join(',') !== 'action' || !['start', 'stop'].includes(args.action)) throw Error('Invalid browser recording command');
        return args.action === 'start' ? owned.handle.startRecording() : owned.handle.stopRecording();
      });
    },
  };
}
