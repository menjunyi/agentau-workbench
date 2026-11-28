import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function requireSupportedHost(platform = process.platform) {
  if (!['darwin', 'linux'].includes(platform)) {
    throw Error('AgentAU coding requires macOS or Linux. On Windows, run it inside Ubuntu WSL2.');
  }
  return platform;
}

export function inspectLinuxKvm({ io = fs } = {}) {
  try {
    io.statSync('/dev/kvm');
  } catch (error) {
    if (error.code === 'ENOENT') return Object.freeze({ accelerator: 'tcg', kvmPresent: false,
      kvmAccessible: false, warning: 'KVM is unavailable. QEMU will use slower software virtualization.' });
    throw Error('Cannot inspect /dev/kvm. Check the device and your user access, then rerun npm run doctor.');
  }
  try {
    io.accessSync('/dev/kvm', fs.constants.R_OK | fs.constants.W_OK);
  } catch {
    throw Error('KVM exists but your user cannot read and write /dev/kvm. Install QEMU, then run: sudo usermod -aG kvm "$USER". Sign out and back in to start a new login session, confirm id lists kvm, and rerun npm run doctor. Do not run setup as root.');
  }
  return Object.freeze({ accelerator: 'kvm', kvmPresent: true, kvmAccessible: true });
}

function executable(file, io) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || /[\x00-\x1f\x7f]/.test(file)) return null;
  try {
    io.accessSync(file, fs.constants.X_OK);
    if (!io.statSync(file).isFile()) return null;
    const resolved = io.realpathSync(file);
    return path.isAbsolute(resolved) && !/[\x00-\x1f\x7f]/.test(resolved) ? resolved : null;
  } catch { return null; }
}

export function resolveLima({ environment = process.env, home = os.homedir(), io = fs, required = true, platform = process.platform } = {}) {
  requireSupportedHost(platform);
  if (environment.AGENTAU_LIMACTL !== undefined) {
    const selected = executable(environment.AGENTAU_LIMACTL, io);
    if (!selected) throw Error('AGENTAU_LIMACTL must identify an existing absolute limactl executable.');
    return selected;
  }
  for (const directory of (environment.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(directory)) continue;
    const selected = executable(path.join(directory, 'limactl'), io);
    if (selected) return selected;
  }
  const legacy = path.join(home, '.local/opt/lima-2.2.1/bin/limactl');
  const selected = executable(legacy, io);
  if (selected) return selected;
  if (!required) return null;
  throw Error('Lima is unavailable. Install limactl and add it to PATH or set AGENTAU_LIMACTL.');
}

export function resolveLsof({ platform = process.platform, io = fs } = {}) {
  requireSupportedHost(platform);
  const candidates = platform === 'darwin'
    ? ['/usr/sbin/lsof', '/usr/bin/lsof', '/sbin/lsof']
    : ['/usr/bin/lsof', '/usr/sbin/lsof', '/sbin/lsof'];
  for (const file of candidates) {
    const selected = executable(file, io);
    if (selected) return selected;
  }
  throw Error('lsof is required to verify the configured preview listener.');
}

export function hostExecutableProbe(platform = process.platform) {
  requireSupportedHost(platform);
  const begin = 'import json,sys\npid=int(sys.argv[1])\n';
  if (platform === 'linux') {
    return begin + "import os\nexecutable=os.readlink('/proc/'+str(pid)+'/exe')\nprint(json.dumps({'pid':pid,'executable':executable}))";
  }
  return begin + "import ctypes\nlib=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True)\nfn=lib.proc_pidpath\nfn.argtypes=[ctypes.c_int,ctypes.c_void_p,ctypes.c_uint32]\nfn.restype=ctypes.c_int\nb=ctypes.create_string_buffer(4096)\nif fn(pid,b,len(b))<=0:raise SystemExit(77)\nprint(json.dumps({'pid':pid,'executable':b.value.decode('utf-8')}))";
}

export function observeHostExecutable(pid, { platform = process.platform, execute = execFileSync, environment } = {}) {
  if (!Number.isSafeInteger(pid) || pid < 2 || pid > 2147483647) throw Error('Invalid selected host process PID.');
  const script = hostExecutableProbe(platform);
  let result;
  try {
    const text = execute('/usr/bin/python3', ['-I', '-S', '-c', script, String(pid)], {
      encoding: 'utf8', env: environment || { PATH: '/usr/bin:/bin', LANG: 'C' }, timeout: 3000, maxBuffer: 16384,
    });
    if (typeof text !== 'string' || Buffer.byteLength(text) > 16384 || text.includes('\0')) throw Error();
    result = JSON.parse(text);
  } catch { throw Error('The selected host executable could not be verified.'); }
  if (!result || result.pid !== pid || typeof result.executable !== 'string' || !path.isAbsolute(result.executable)
      || result.executable.length > 4096 || /[\x00-\x1f\x7f]/.test(result.executable)) {
    throw Error('Invalid selected host executable observation.');
  }
  return result.executable;
}
