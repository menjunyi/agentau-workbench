const field = 'desktopVerification';
const refusal = () => ({
  error: 'Desktop input has not been verified by a later validated computer_observe. Call computer_observe before reporting this increment completed.',
  errorStage: 'desktop_verification_required',
  nextStep: 'computer_observe',
  inputSubmitted: false,
});

function state(session) {
  const value = session?.[field];
  if (value === undefined) {
    // Older controller journals cannot prove that an uncertain native action
    // was followed by a validated capture. One real observation repairs this.
    for (const entry of Object.values(session?.journal || {}))
      if (entry?.name === 'computer_action' && (entry.status !== 'completed' || entry.result?.inputSubmitted !== false))
        return { generation: 0, pending: true };
    return { generation: 0, pending: false };
  }
  if (value?.version !== 1 || value.sessionID !== session?.id || !Number.isSafeInteger(value.generation)
    || value.generation < 0 || value.generation >= Number.MAX_SAFE_INTEGER || typeof value.pending !== 'boolean')
    return { generation: 0, pending: true };
  return value;
}

export function checkDesktopCompletion(session, status, { signal } = {}) {
  signal?.throwIfAborted();
  return status === 'completed_increment' && state(session).pending ? refusal() : null;
}

export function createDesktopVerification({ persist = () => {} } = {}) {
  const observations = new WeakMap();
  function write(session, value) {
    const previous = session[field];
    session[field] = { version: 1, sessionID: session.id, ...value };
    try { persist(session); }
    catch (error) {
      if (previous === undefined) delete session[field];
      else session[field] = previous;
      throw error;
    }
  }
  return {
    beginObservation(session, { signal } = {}) {
      signal?.throwIfAborted();
      const ticket = {};
      observations.set(ticket, { session, sessionID: session.id, generation: state(session).generation });
      return ticket;
    },
    acceptObservation(session, ticket, { signal } = {}) {
      signal?.throwIfAborted();
      const observed = observations.get(ticket);
      observations.delete(ticket);
      const current = state(session);
      if (!observed || observed.session !== session || observed.sessionID !== session.id || observed.generation !== current.generation)
        throw Error('Desktop verification observation is no longer current. Observe again.');
      if (current.pending) write(session, { generation: current.generation, pending: false });
    },
    beforeInput(session, { signal } = {}) {
      signal?.throwIfAborted();
      write(session, { generation: state(session).generation + 1, pending: true });
      signal?.throwIfAborted();
    },
  };
}
