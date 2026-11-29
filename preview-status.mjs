import crypto from "node:crypto";
import { assertProjectContract } from "./job-protocol.mjs";

export async function readOwnedPreview(lease, { project, fetchImpl = fetch, confirmLease, confirmTransport, signal } = {}) {
  signal?.throwIfAborted();
  assertProjectContract(project);
  const valid = (value) => value?.id === lease?.id && value?.status === "running" && value.verifiedIdentity === true && value.previewLease?.owned === true && value.previewLease.port === project.preview.guestListenerPort && value.bindingSHA256 === project.bindingSHA256 && value.driverContractSHA256 === project.driver.contractSHA256 && /^[a-f0-9]{64}$/.test(value.previewLease.identitySHA256);
  if (!valid(lease)) throw Error("The fixed preview listener is not owned by this verified job");
  if (typeof confirmLease !== "function") throw Error("A trusted preview ownership recheck is required");
  if (typeof confirmTransport !== "function") throw Error("A trusted host preview transport check is required");
  const validTransport = value => value?.version === 1 && value.owned === true &&
    value.bindingSHA256 === project.bindingSHA256 && value.driverContractSHA256 === project.driver.contractSHA256 &&
    value.hostPort === project.tunnel.previewForward.hostPort && /^[a-f0-9]{64}$/.test(value.identitySHA256);
  const transport = await confirmTransport();
  if (!validTransport(transport)) throw Error("The host preview forward is not owned by the selected project");
  const transportFingerprint = transport.identitySHA256;
  const fingerprint = lease.previewLease.identitySHA256;
  const confirm = async () => {
    signal?.throwIfAborted();
    const currentTransport = await confirmTransport();
    if (!validTransport(currentTransport) || currentTransport.identitySHA256 !== transportFingerprint)
      throw Error("Host preview transport ownership changed; HTTP results are unconfirmed");
    const after = await confirmLease();
    if (!valid(after) || after.previewLease.identitySHA256 !== fingerprint) throw Error("Preview ownership changed; HTTP results are unconfirmed");
    signal?.throwIfAborted();
  };
  const pages = [];
  for (const route of ["/health", "/"]) {
    await confirm();
    const timeout = AbortSignal.timeout(3000);
    const response = await fetchImpl(project.preview.url + route, {
      method: "GET", redirect: "manual", credentials: "omit",
      headers: { Accept: "application/json,text/html" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      pages.push({ path: route, status: response.status, redirectRejected: true });
      await confirm();
      continue;
    }
    const reader = response.body?.getReader();
    const digest = crypto.createHash("sha256");
    let bytes = 0, truncated = false;
    if (reader) {
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          const room = 65536 - bytes;
          if (part.value.byteLength > room) {
            digest.update(part.value.subarray(0, room)); bytes += room;
            truncated = true; await reader.cancel(); break;
          }
          digest.update(part.value); bytes += part.value.byteLength;
        }
      } finally { reader.releaseLock(); }
    }
    pages.push({ path: route, status: response.status, bytesRead: bytes, truncated, bodySHA256: digest.digest("hex") });
    await confirm();
  }
  return { observedAt: new Date().toISOString(), previewURL: project.preview.url, bindingSHA256: project.bindingSHA256, driverContractSHA256: project.driver.contractSHA256, ownedListener: true,
    jobID: lease.id, ownershipCheckedBeforeAndAfter: true, hostForwardOwnershipCheckedBeforeAndAfter: true,
    hostForwardIdentitySHA256: transportFingerprint, previewIdentitySHA256: fingerprint, pages,
    capability: "Fixed unauthenticated GET only; host tunnel and guest listener checks bracket each request. Checks are not an atomic port reservation; no browser cookies, custom URLs, headers, redirects or response bodies are exposed" };
}
