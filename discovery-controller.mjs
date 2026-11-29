import { Worker } from 'node:worker_threads';
const messages = { timeout: 'Filesystem discovery timed out and is unavailable until controller restart', busy: 'Filesystem discovery is busy; no extra work was queued', closed: 'Filesystem discovery is unavailable', missing: 'The selected discovery item is unavailable', outside_scope: 'Discovery path is outside the selected scope', invalid_request: 'Invalid discovery request', unavailable: 'Filesystem discovery is unavailable', bound: 'Filesystem discovery exceeded its bound' };
const error = code => Object.assign(Error(messages[code] || messages.unavailable), { code: 'DISCOVERY_' + code.toUpperCase(), discovery: { status: 'unavailable', reason: code } });
export function createDiscoveryCoordinator(config, { workerFactory = (url, options) => new Worker(url, options), timeoutMs = 2000, cacheMs = 5000, now = Date.now } = {}) {
  let worker = null, pending = null, disabled = null, counter = 0, callers = 0, terminateRequested = false, workerExited = false;
  const cache = new Map();
  function put(key, value) { cache.delete(key); cache.set(key, value); while (cache.size > 32 || [...cache.values()].reduce((n, x) => n + x.bytes, 0) > 4194304) cache.delete(cache.keys().next().value); }
  function stop(code) {
    if (disabled) return;
    disabled = code;
    if (pending) { clearTimeout(pending.timer); pending.reject(error(code)); pending = null; }
    if (worker && !terminateRequested) { terminateRequested = true; void worker.terminate().catch(() => {}); }
  }
  function ensure() {
    if (disabled) throw error(disabled);
    if (worker) return;
    try { worker = workerFactory(new URL('./discovery-worker.mjs', import.meta.url), { workerData: config, env: { LANG: 'C' }, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8, stackSizeMb: 4 } }); } catch { stop('unavailable'); throw error('unavailable'); }
    worker.on('message', value => {
      if (!pending || value?.id !== pending.id) return;
      const item = pending; pending = null; clearTimeout(item.timer);
      let serialized; try { serialized = JSON.stringify(value.result); } catch {}
      if (value.ok !== true || typeof serialized !== 'string' || Buffer.byteLength(serialized) > 4194304) { const e = error(Object.hasOwn(messages, value.code) ? value.code : 'unavailable'); const previous = cache.get(item.key); put(item.key, { failed: e, value: previous?.value, valueAt: previous?.valueAt ?? null, at: now(), bytes: previous?.bytes || 0 }); item.reject(e); return; }
      put(item.key, { value: value.result, valueAt: now(), at: now(), bytes: Buffer.byteLength(JSON.stringify(value.result)) }); item.resolve(value.result);
    });
    worker.on('error', () => stop('unavailable'));
    worker.on('exit', () => { workerExited = true; if (!disabled) stop('closed'); });
    worker.unref();
  }
  function begin(job, force) {
    if (!job || typeof job !== 'object' || Buffer.byteLength(JSON.stringify(job)) > 32768) throw error('invalid_request');
    const key = JSON.stringify(job), saved = cache.get(key);
    if (!force && saved && now() - saved.at < cacheMs) { if (saved.failed) throw saved.failed; return Promise.resolve(saved.value); }
    if (disabled) throw error(disabled);
    if (pending) { if (pending.key === key) return pending.promise; throw error('busy'); }
    ensure();
    const id = ++counter; let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    const item = { id, key, promise, resolve, reject, timer: setTimeout(() => stop('timeout'), timeoutMs) }; pending = item;
    try { worker.postMessage({ id, job }); } catch { stop('unavailable'); }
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
      if (!disabled && (!saved || now() - saved.at >= cacheMs) && !pending) { try { void begin({ kind: 'skills' }, false).catch(() => {}); } catch {} }
      const active = pending?.key === key;
      return { items: saved?.value?.items || [], status: disabled || saved?.failed ? saved?.value ? 'stale' : 'unavailable' : active ? saved?.value ? 'stale' : 'pending' : saved ? 'ready' : 'pending', reason: disabled || saved?.failed?.discovery.reason || null, cached: Boolean(saved?.value), capturedAt: saved?.value ? saved.valueAt : null, cacheAgeMs: saved?.value ? Math.max(0, now() - saved.valueAt) : null, pending: Boolean(active) };
    },
    state() { return { disabled, inFlight: Boolean(pending), callers, workersCreated: worker ? 1 : 0, workerExited, terminateRequested, cacheEntries: cache.size, queued: 0 }; },
    close() { stop('closed'); },
  };
}
