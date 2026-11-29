import { Worker } from 'node:worker_threads';
const messages = { timeout: 'Filesystem discovery timed out; a fresh discovery worker will be tried shortly', busy: 'Filesystem discovery is busy; no extra work was queued', closed: 'Filesystem discovery is unavailable', missing: 'The selected discovery item is unavailable', outside_scope: 'Discovery path is outside the selected scope', invalid_request: 'Invalid discovery request', unavailable: 'Filesystem discovery is unavailable', bound: 'Filesystem discovery exceeded its bound' };
const error = code => Object.assign(Error(messages[code] || messages.unavailable), { code: 'DISCOVERY_' + code.toUpperCase(), discovery: { status: 'unavailable', reason: code } });
// A timeout, worker error or unexpected worker exit is a recoverable fault: the worker is terminated and, once it has
// actually exited and a backoff has elapsed, the next request starts one fresh worker. A worker that never exits (for
// example one held in an uninterruptible directory wait) keeps discovery unavailable, so live workers never exceed one.
// Only close() and a failed worker construction disable discovery permanently.
export function createDiscoveryCoordinator(config, { workerFactory = (url, options) => new Worker(url, options), timeoutMs = 2000, cacheMs = 5000, retryMs = 1000, maxRetryMs = 30000, now = Date.now, log = text => console.error(text) } = {}) {
  let worker = null, pending = null, disabled = null, counter = 0, callers = 0, terminateRequested = false, workerExited = false, workersCreated = 0;
  let faultCode = null, failures = 0, retryAt = 0;
  const cache = new Map(), retiring = new Set(), exited = new WeakSet();
  function put(key, value) { cache.delete(key); cache.set(key, value); while (cache.size > 32 || [...cache.values()].reduce((n, x) => n + x.bytes, 0) > 4194304) cache.delete(cache.keys().next().value); }
  function retire(w) {
    if (!w) return;
    if (w === worker) worker = null;
    if (exited.has(w)) return;
    retiring.add(w); terminateRequested = true; void w.terminate().catch(() => {});
  }
  function blocked() { return disabled || (faultCode && (retiring.size || now() < retryAt) ? faultCode : null); }
  function rejectPending(code) { if (!pending) return; const item = pending; pending = null; clearTimeout(item.timer); item.reject(error(code)); }
  function fault(code) {
    if (disabled) return;
    failures++; faultCode = code; retryAt = now() + Math.min(maxRetryMs, retryMs * 2 ** (failures - 1));
    if (pending) log('AgentAU discovery ' + code + ': kind=' + pending.kind + ' elapsedMs=' + (now() - pending.startedAt) + ' consecutiveFailures=' + failures + ' retryInMs=' + (retryAt - now()));
    rejectPending(code); retire(worker);
  }
  function stop(code) { if (disabled) return; disabled = code; rejectPending(code); retire(worker); }
  function ensure() {
    const code = blocked(); if (code) throw error(code);
    if (worker) return;
    let w;
    try { w = workerFactory(new URL('./discovery-worker.mjs', import.meta.url), { workerData: config, env: { LANG: 'C' }, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8, stackSizeMb: 4 } }); } catch { stop('unavailable'); throw error('unavailable'); }
    worker = w; workersCreated++; workerExited = false;
    w.on('message', value => {
      if (w !== worker || !pending || value?.id !== pending.id) return;
      const item = pending; pending = null; clearTimeout(item.timer); failures = 0; faultCode = null;
      let serialized; try { serialized = JSON.stringify(value.result); } catch {}
      if (value.ok !== true || typeof serialized !== 'string' || Buffer.byteLength(serialized) > 4194304) { const e = error(Object.hasOwn(messages, value.code) ? value.code : 'unavailable'); const previous = cache.get(item.key); put(item.key, { failed: e, value: previous?.value, valueAt: previous?.valueAt ?? null, at: now(), bytes: previous?.bytes || 0 }); item.reject(e); return; }
      put(item.key, { value: value.result, valueAt: now(), at: now(), bytes: Buffer.byteLength(JSON.stringify(value.result)) }); item.resolve(value.result);
    });
    w.on('error', () => { if (w === worker) fault('unavailable'); });
    w.on('exit', () => { exited.add(w); retiring.delete(w); workerExited = true; if (w === worker) { worker = null; fault('closed'); } });
    w.unref();
  }
  function begin(job, force) {
    if (!job || typeof job !== 'object' || Buffer.byteLength(JSON.stringify(job)) > 32768) throw error('invalid_request');
    const key = JSON.stringify(job), saved = cache.get(key);
    if (!force && saved && now() - saved.at < cacheMs) { if (saved.failed) throw saved.failed; return Promise.resolve(saved.value); }
    const code = blocked(); if (code) throw error(code);
    if (pending) { if (pending.key === key) return pending.promise; throw error('busy'); }
    ensure();
    const id = ++counter; let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    // The deadline defers by one setImmediate so a reply already delivered to this thread is processed first. After a
    // main-thread or whole-process stall, Node runs expired timers before it polls worker messages.
    const item = { id, key, kind: job.kind, startedAt: now(), promise, resolve, reject, timer: setTimeout(() => setImmediate(() => { if (pending === item) fault('timeout'); }), timeoutMs) }; pending = item;
    try { worker.postMessage({ id, job }); } catch { fault('unavailable'); }
    return promise;
  }
  return {
    request(job, { signal, force = true } = {}) {
      if (signal?.aborted) return Promise.reject(error('closed'));
      if (callers >= 8) return Promise.reject(error('busy'));
      callers++; let cancel;
      const done = Promise.resolve().then(() => begin(job, force)).finally(() => { callers--; });
      const aborted = signal ? new Promise((_, reject) => { cancel = () => reject(error('closed')); signal.addEventListener('abort', cancel, { once: true }); }) : null;
      return (aborted ? Promise.race([done, aborted]) : done).finally(() => { if (cancel) signal.removeEventListener('abort', cancel); });
    },
    skillsSnapshot() {
      const key = JSON.stringify({ kind: 'skills' }), saved = cache.get(key);
      if (!blocked() && (!saved || now() - saved.at >= cacheMs) && !pending) { try { void begin({ kind: 'skills' }, false).catch(() => {}); } catch {} }
      const active = pending?.key === key, reason = blocked();
      return { items: saved?.value?.items || [], status: reason || saved?.failed ? saved?.value ? 'stale' : 'unavailable' : active ? saved?.value ? 'stale' : 'pending' : saved ? 'ready' : 'pending', reason: reason || saved?.failed?.discovery.reason || null, cached: Boolean(saved?.value), capturedAt: saved?.value ? saved.valueAt : null, cacheAgeMs: saved?.value ? Math.max(0, now() - saved.valueAt) : null, pending: Boolean(active) };
    },
    state() { return { disabled, fault: blocked(), consecutiveFailures: failures, retryAt: faultCode ? retryAt : null, inFlight: Boolean(pending), callers, workersCreated, liveWorkers: (worker ? 1 : 0) + retiring.size, workerExited, terminateRequested, cacheEntries: cache.size, queued: 0 }; },
    close() { stop('closed'); },
  };
}
