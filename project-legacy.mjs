import fs from 'node:fs';
import path from 'node:path';
import { readOwnerJSON, fingerprint } from './project-profile.mjs';

// This sidecar is prepared by an explicit trusted migration. It is never
// synthesized from a prompt, a cached running flag or an unverified PID.
export function getLegacyProjectBinding(record, { project, stateRoot, kind }) {
  if (!['job', 'tunnel'].includes(kind)) throw Error('Invalid legacy resource kind');
  const file = path.join(stateRoot, 'legacy-project-bindings.json');
  try { fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const sidecar = readOwnerJSON(file).value;
  if (sidecar?.version !== 1 || sidecar.bindingSHA256 !== project.bindingSHA256 || sidecar.driverContractSHA256 !== project.driver.contractSHA256) throw Error('Legacy project sidecar does not match the selected binding');
  if (kind === 'job') {
    if (!/^[a-f0-9-]{36}$/.test(record?.id || '')) return null;
    const item = sidecar.jobs?.[record.id];
    if (!item) return null;
    if (!record.jobAuthority || item.authoritySHA256 !== fingerprint(record.jobAuthority)) throw Error('Legacy job authority changed; no resource was adopted');
  } else {
    if (!sidecar.tunnel) return null;
    if (sidecar.tunnel.recordSHA256 !== fingerprint(record)) throw Error('Legacy tunnel record changed; no resource was adopted');
    const proof = sidecar.tunnel.launchProvenance;
    const keys = ['version', 'source', 'pid', 'osStart', 'uid', 'executable', 'argv', 'argvSHA256', 'kernelArgvObserved'];
    if (!proof || typeof proof !== 'object' || Array.isArray(proof) || Object.keys(proof).length !== keys.length || keys.some(key => !Object.hasOwn(proof, key)) ||
      proof.version !== 1 || proof.source !== 'owner_attested_legacy_launch' || proof.pid !== record.pid || proof.osStart !== record.osStart || proof.uid !== process.getuid() || proof.executable !== '/usr/bin/ssh' || proof.kernelArgvObserved !== false ||
      !Array.isArray(proof.argv) || proof.argv.length > 64 || proof.argv.some(value => typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) || JSON.stringify(proof.argv).length > 16384 || proof.argvSHA256 !== fingerprint(proof.argv))
      throw Error('Legacy tunnel has no complete owner-attested launch provenance');
    return { bindingSHA256: project.bindingSHA256, driverContractSHA256: project.driver.contractSHA256, launchProvenance: structuredClone(proof) };
  }
  return { bindingSHA256: project.bindingSHA256, driverContractSHA256: project.driver.contractSHA256 };
}
