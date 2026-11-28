import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { renderProjectProfile, fingerprint, DRIVER_VERSION } from './project-profile.mjs';

const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
export const VM_MARKER = '/etc/agentau-project-binding.json';
export function markerProbe(profile) {
  const project = renderProjectProfile(profile);
  const expected = { version: 1, driverVersion: DRIVER_VERSION, bindingSHA256: project.bindingSHA256,
    driverContractSHA256: project.driver.contractSHA256, instance: project.driver.instance,
    workspace: project.driver.guestWorkspace, guestUID: 501, guestHome: '/home/agentau' };
  return { expected, program: `import os,sys,json,stat,hashlib\np=${JSON.stringify(VM_MARKER)}\ne=json.loads(sys.argv[1])\ns=os.lstat(p)\nassert stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_uid==0 and not s.st_mode&0o022 and 2<=s.st_size<=16384\nf=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)\ntry:\n a=os.fstat(f);assert(a.st_dev,a.st_ino,a.st_size)==(s.st_dev,s.st_ino,s.st_size)\n b=os.read(f,16385);z=os.fstat(f);assert(a.st_dev,a.st_ino,a.st_size,a.st_mtime_ns,a.st_ctime_ns)==(z.st_dev,z.st_ino,z.st_size,z.st_mtime_ns,z.st_ctime_ns)\nfinally:os.close(f)\nm=json.loads(b);assert set(m)==set(e)|{'origin'} and all(m[k]==v for k,v in e.items()) and m['origin'] in ('new_profile','legacy_adoption')\nassert os.getuid()==501 and os.path.realpath(e['workspace'])==e['workspace'] and os.path.isdir(e['workspace'])\nprint(json.dumps({'marker':m,'evidenceSHA256':hashlib.sha256(b).hexdigest()},separators=(',',':')))` };
}

export function getDriverAttestation(profile, { home = os.homedir(), run = execFileSync } = {}) {
  const project = renderProjectProfile(profile), probe = markerProbe(profile);
  const sshConfig = path.join(home, '.lima', project.driver.instance, 'ssh.config');
  try {
    const st = fs.lstatSync(sshConfig);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.uid !== process.getuid() || (st.mode & 0o022)) throw Error('unsafe');
    const command = ['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', 'HOME=/home/agentau', '/usr/bin/python3', '-I', '-S', '-c', probe.program, JSON.stringify(probe.expected)].map(quote).join(' ');
    const text = run('/usr/bin/ssh', ['-F', sshConfig, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', 'lima-' + project.driver.instance, command],
      { env: { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' }, encoding: 'utf8', timeout: 10000, maxBuffer: 20000 });
    const result = JSON.parse(text), marker = result.marker;
    if (!marker || Object.keys(marker).length !== Object.keys(probe.expected).length + 1 || Object.entries(probe.expected).some(([k, v]) => marker[k] !== v) || !['new_profile', 'legacy_adoption'].includes(marker.origin) || !/^[a-f0-9]{64}$/.test(result.evidenceSHA256)) throw Error('mismatch');
    return { ownerAttested: true, dedicated: true, bindingSHA256: project.bindingSHA256,
      contractSHA256: project.driver.contractSHA256, instance: project.driver.instance, guestUID: 501,
      guestHome: '/home/agentau', existing: marker.origin === 'legacy_adoption', evidenceSHA256: result.evidenceSHA256 };
  } catch { const error = new Error('The selected VM has no verified project binding. Complete controlled provisioning or explicit legacy attachment.'); error.code = 'VM_BOUND_ATTESTATION_UNAVAILABLE'; throw error; }
}
