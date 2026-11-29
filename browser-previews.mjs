const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SHA = /^[a-f0-9]{64}$/;
const hex = value => typeof value === 'string' && SHA.test(value);
const MAX_RECORDS = 256, MAX_CHECKS = 4, MAX_AGE_MS = 5000, DEADLINE_MS = 30000;
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const pid = value => Number.isSafeInteger(value) && value > 0;

export function createBrowserPreviewDiscovery({ project, records, verify, now = Date.now }) {
  const url = new URL(project.preview.url), origin = url.origin;
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      !hex(project.bindingSHA256) || !hex(project.profileSHA256) ||
      !hex(project.driver.contractSHA256) || typeof project.driver.instance !== 'string' ||
      typeof records !== 'function' || typeof verify !== 'function') throw Error('Selected preview discovery configuration is unavailable');
  function eligible(rec, key) {
    return plain(rec) && typeof rec.id === 'string' && UUID.test(rec.id) && rec.id === key &&
      rec.runner === 'lima' && rec.background === true && rec.status === 'running' &&
      rec.instance === project.driver.instance && rec.bindingSHA256 === project.bindingSHA256 &&
      rec.profileSHA256 === project.profileSHA256 && rec.driverContractSHA256 === project.driver.contractSHA256 &&
      pid(rec.guestPid) && pid(rec.guestSupervisorPid);
  }
  const identity = rec => [rec.id, rec.runner, rec.background, rec.status, rec.instance,
    rec.bindingSHA256, rec.profileSHA256, rec.driverContractSHA256, rec.guestPid, rec.guestSupervisorPid];
  function gate(session, sessionID, signal, started) {
    if (signal?.aborted) throw new DOMException('Preview discovery cancelled', 'AbortError');
    if (!session || session.browserEnabled !== true || typeof session.id !== 'string' || !session.id ||
        session.id.length > 128 || sessionID !== undefined && session.id !== sessionID) throw Error('Isolated preview browser is off for this session');
    if (started !== undefined && now() - started > DEADLINE_MS) throw Error('Preview discovery deadline reached');
  }
  function projectProof(proof, id) {
    if (!plain(proof) || proof.jobID !== id || proof.bindingSHA256 !== project.bindingSHA256 ||
        proof.driverContractSHA256 !== project.driver.contractSHA256 || proof.previewURL !== project.preview.url ||
        proof.ownedListener !== true || proof.ownershipCheckedBeforeAndAfter !== true ||
        proof.hostForwardOwnershipCheckedBeforeAndAfter !== true || !hex(proof.hostForwardIdentitySHA256) ||
        !hex(proof.previewIdentitySHA256) || typeof proof.observedAt !== 'string' ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(proof.observedAt)) return null;
    const observed = Date.parse(proof.observedAt), age = now() - observed;
    if (!Number.isFinite(observed) || new Date(observed).toISOString() !== proof.observedAt ||
        age < 0 || age > MAX_AGE_MS || !Array.isArray(proof.pages) || proof.pages.length !== 2) return null;
    const pages = [];
    for (const path of ['/health', '/']) {
      const found = proof.pages.filter(page => plain(page) && page.path === path);
      if (found.length !== 1 || !Number.isInteger(found[0].status) || found[0].status < 100 || found[0].status > 599 ||
          found[0].status >= 300 && found[0].status < 400 && found[0].redirectRejected !== true) return null;
      pages.push({ path, status: found[0].status, redirectRejected: found[0].redirectRejected === true });
    }
    return { jobID: id, origin, observedAt: proof.observedAt, pages };
  }
  return async (args, { session, signal } = {}) => {
    if (!plain(args) || Object.keys(args).length !== 0) throw Error('browser_previews accepts no arguments');
    gate(session, undefined, signal);
    const started = now(), sessionID = session.id, cache = records();
    if (!(cache instanceof Map) || cache.size > MAX_RECORDS) throw Error('Preview discovery cache bound exceeded');
    const candidates = [];
    for (const [key, rec] of cache) {
      if (eligible(rec, key)) candidates.push({ rec, key, identity: identity(rec) });
      if (candidates.length > MAX_CHECKS) throw Error('Preview discovery candidate bound exceeded');
    }
    const deadline = AbortSignal.timeout(DEADLINE_MS);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const current = item => records() === cache && cache.size <= MAX_RECORDS && cache.get(item.key) === item.rec &&
      eligible(item.rec, item.key) && identity(item.rec).every((value, index) => value === item.identity[index]);
    const verified = [];
    for (const item of candidates) {
      gate(session, sessionID, combined, started);
      if (!current(item)) continue;
      let proof;
      try { proof = await verify(item.rec, { signal: combined }); }
      catch { gate(session, sessionID, combined, started); continue; }
      gate(session, sessionID, combined, started);
      if (!current(item)) continue;
      if (projectProof(proof, item.key)) verified.push({ item, proof });
    }
    gate(session, sessionID, combined, started);
    const previews = verified.flatMap(({ item, proof }) => {
      const result = current(item) && projectProof(proof, item.key);
      return result ? [result] : [];
    });
    return { previews, complete: previews.length === candidates.length,
      unverified: candidates.length - previews.length, advisory: true, atomic: false };
  };
}
