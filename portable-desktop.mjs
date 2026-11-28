import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const helper = path.join(root, 'desktop/portable_desktop.py');
const maximumOutput = 14_000_000;
const sha = value => createHash('sha256').update(value).digest('hex');
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
export const portableRequestJSON = value => JSON.stringify(value).replace(/[\u007f-\uffff]/g, character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));

export function portableDesktopPlatform({ platform = process.platform, environment = process.env, read = fs.readFileSync } = {}) {
  if (platform === 'win32') return 'windows';
  if (platform !== 'linux') return null;
  let release = '';
  try { release = read('/proc/sys/kernel/osrelease', 'utf8'); } catch {}
  return /microsoft|wsl/i.test(release) || environment.WSL_DISTRO_NAME ? 'windows' : 'linux-x11';
}

export function helperInvocation({ platform = process.platform, environment = process.env, execute = execFileSync } = {}) {
  const selected = portableDesktopPlatform({ platform, environment });
  if (!selected) throw Error('Portable desktop control supports Windows and Linux X11. macOS uses the signed native helper.');
  if (selected === 'windows' && platform === 'linux') {
    const powershell = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
    if (!fs.existsSync(powershell)) throw Error('Windows PowerShell is unavailable to this WSL session. Enable Windows interoperability.');
    const windowsHelper = execute('/usr/bin/wslpath', ['-w', helper], { encoding: 'utf8', timeout: 3000 }).trim();
    if (!windowsHelper || /[\r\n\0]/.test(windowsHelper)) throw Error('The Windows helper path could not be resolved.');
    const quoted = "'" + windowsHelper.replaceAll("'", "''") + "'";
    const script = `$ErrorActionPreference='Stop'; $inputJSON=[Console]::In.ReadToEnd(); $inputJSON | & py -3 ${quoted}; exit $LASTEXITCODE`;
    return { platform: selected, executable: powershell, args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')] };
  }
  const linuxPython = path.join(root, 'desktop/.venv/bin/python3');
  return { platform: selected, executable: selected === 'windows' ? 'py' : fs.existsSync(linuxPython) ? linuxPython : '/usr/bin/python3', args: [...(selected === 'windows' ? ['-3'] : []), helper] };
}

export function inspectPortableDesktopCapability(options = {}) {
  try {
    const invocation = helperInvocation(options);
    const execute = options.execute ?? execFileSync;
    const text = execute(invocation.executable, invocation.args, { input: JSON.stringify({ command: 'doctor' }), encoding: 'utf8', timeout: 10000, maxBuffer: 32768, windowsHide: true });
    const report = JSON.parse(text);
    if (!closed(report, ['available', 'platform', 'reason', 'dependencies', 'checksOnly']) || report.platform !== invocation.platform || report.checksOnly !== true || typeof report.available !== 'boolean') throw Error('Desktop doctor returned an invalid report.');
    return report;
  } catch (error) { return { available: false, platform: portableDesktopPlatform(options), reason: String(error.message || 'Desktop dependencies are unavailable.').slice(0, 1000), dependencies: {}, checksOnly: true }; }
}

function receiptFor(request, state) {
  if (!closed(request, ['version', 'bodyJSON', 'authorizationFile', 'nonce', 'controlSocket', 'epoch', 'ownerPID']) || request.version !== 1 || typeof request.bodyJSON !== 'string' || Buffer.byteLength(request.bodyJSON) > 32768 || !/^[a-f0-9]{64}$/.test(request.nonce) || !/^[a-f0-9]{16}$/.test(request.epoch) || request.ownerPID !== process.pid) throw Error('A live controller-issued desktop permit is required.');
  const expectedDirectory = path.join(state, 'native-actions', request.epoch);
  if (request.authorizationFile !== path.join(expectedDirectory, request.nonce + '.json') || request.controlSocket !== path.join(expectedDirectory, 's')) throw Error('Desktop permit is outside its owner state.');
  let current = path.parse(expectedDirectory).root;
  for (const part of expectedDirectory.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part); const info = fs.lstatSync(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw Error('Desktop permit ancestry is unsafe.');
  }
  const parent = fs.lstatSync(expectedDirectory);
  if (parent.uid !== process.getuid() || parent.mode & 0o077) throw Error('Desktop permit directory is not owner-private.');
  const fd = fs.openSync(request.authorizationFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid() || info.mode & 0o077 || info.nlink !== 1 || info.size > 1024) throw Error('Desktop permit file is unsafe.');
    const receipt = JSON.parse(fs.readFileSync(fd, 'utf8'));
    if (!closed(receipt, ['version', 'nonce', 'bodySHA256', 'controlSocket', 'epoch', 'ownerPID']) || receipt.version !== 1 || receipt.nonce !== request.nonce || receipt.bodySHA256 !== sha(request.bodyJSON) || receipt.controlSocket !== request.controlSocket || receipt.epoch !== request.epoch || receipt.ownerPID !== process.pid) throw Error('Desktop permit identity changed.');
    return receipt;
  } finally { fs.closeSync(fd); }
}

export async function createPortablePermitBridge(request, state, { signal } = {}) {
  signal?.throwIfAborted();
  const receipt = receiptFor(request, state), token = randomBytes(32).toString('hex');
  const claim = net.createConnection(request.controlSocket);
  let live = false, closedBridge = false, client = null;
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
    let buffered = '', authorized = false;
    socket.setTimeout(2000, () => socket.destroy());
    socket.on('data', data => {
      buffered += data.toString('utf8');
      if (Buffer.byteLength(buffered) > 2048) return socket.destroy();
      while (buffered.includes('\n')) {
        const end = buffered.indexOf('\n'), line = buffered.slice(0, end); buffered = buffered.slice(end + 1);
        let value; try { value = JSON.parse(line); } catch { socket.destroy(); return; }
        if (!authorized) {
          if (!closed(value, ['token', 'bodySHA256']) || value.token !== token || value.bodySHA256 !== receipt.bodySHA256 || client || !live || closedBridge) { socket.end('{"granted":false}\n'); return; }
          authorized = true; client = socket; socket.setTimeout(0);
        } else if (!closed(value, ['check']) || value.check !== true) { socket.destroy(); return; }
        const permitted = live && !closedBridge && !signal?.aborted;
        try { if (permitted) receiptFor(request, state); } catch { live = false; }
        socket.write(JSON.stringify({ granted: permitted && live, bodySHA256: receipt.bodySHA256 }) + '\n');
      }
    });
  });
  const revoke = () => { live = false; for (const socket of sockets) socket.destroy(); };
  claim.on('close', revoke); claim.on('error', revoke);
  signal?.addEventListener('abort', revoke, { once: true });
  const close = async () => {
    if (closedBridge) return; closedBridge = true; revoke(); claim.destroy(); signal?.removeEventListener('abort', revoke);
    if (server.listening) await new Promise(resolve => server.close(resolve));
  };
  try {
    await new Promise((resolve, reject) => {
      let received = ''; const timer = setTimeout(() => reject(Error('Desktop controller claim timed out.')), 1000);
      const fail = () => { clearTimeout(timer); reject(Error('Desktop controller permit is unavailable.')); };
      claim.once('error', fail); claim.once('close', fail);
      claim.once('connect', () => claim.write(JSON.stringify({ nonce: receipt.nonce, bodySHA256: receipt.bodySHA256, epoch: receipt.epoch, ownerPID: receipt.ownerPID }) + '\n'));
      claim.on('data', data => {
        received += data.toString('utf8'); if (received.length > 1024) return fail();
        if (!received.endsWith('\n')) return;
        try {
          const result = JSON.parse(received);
          if (!closed(result, ['granted', 'nonce', 'epoch', 'bodySHA256']) || result.granted !== true || result.nonce !== receipt.nonce || result.epoch !== receipt.epoch || result.bodySHA256 !== receipt.bodySHA256) throw Error();
          clearTimeout(timer); live = true; resolve();
        } catch { fail(); }
      });
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    signal?.throwIfAborted();
    return { bridge: { host: '127.0.0.1', port: server.address().port, token, bodySHA256: receipt.bodySHA256 }, close };
  } catch (error) { await close(); throw error; }
}

export async function runPortableDesktop(command, args = {}, { state, signal, ...options } = {}) {
  if (!['doctor', 'permissions', 'observe', 'action'].includes(command)) throw Error('Unsupported portable desktop command.');
  const invocation = helperInvocation(options);
  let permit;
  try {
    if (command === 'action') {
      if (!state || !path.isAbsolute(state)) throw Error('A controller state directory is required for native input.');
      permit = await createPortablePermitBridge(args, state, { signal });
    }
    signal?.throwIfAborted();
    const payload = command === 'action' ? { command, bodyJSON: args.bodyJSON, bridge: permit.bridge } : { command };
    return await new Promise((resolve, reject) => {
      const child = spawn(invocation.executable, invocation.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      let output = '', failure = '', bytes = 0, stopping = false, terminateTimer, forceTimer;
      const stop = () => {
        if (stopping) return; stopping = true;
        if (command !== 'action') { child.kill(); return; }
        // Revoke first so a held press can finish its release before termination.
        void permit?.close();
        terminateTimer = setTimeout(() => child.kill(), 1500);
        forceTimer = setTimeout(() => child.kill('SIGKILL'), 5500);
      };
      signal?.addEventListener('abort', stop, { once: true });
      const timer = setTimeout(stop, command === 'action' ? 30000 : 20000);
      child.stdout.on('data', data => { bytes += data.length; if (bytes > maximumOutput) child.kill(); else output += data.toString('utf8'); });
      child.stderr.on('data', data => { if (failure.length < 2048) failure += data.toString('utf8').slice(0, 2048-failure.length); });
      child.on('error', reject);
      child.on('close', code => {
        clearTimeout(timer); clearTimeout(terminateTimer); clearTimeout(forceTimer); signal?.removeEventListener('abort', stop);
        if (signal?.aborted) return reject(signal.reason || new Error('Desktop operation cancelled.'));
        if (bytes > maximumOutput) return reject(Error('Portable desktop response exceeded its bound.'));
        try {
          const result = JSON.parse(output);
          if (!result || typeof result !== 'object' || Array.isArray(result)) throw Error();
          if (code !== 0 && !result.error && result.available !== false) throw Error();
          resolve(result);
        } catch { reject(Error('Portable desktop helper failed or returned invalid JSON. '+failure.slice(0, 500))); }
      });
      child.stdin.on('error', () => {}); child.stdin.end(portableRequestJSON(payload));
    });
  } finally { await permit?.close(); }
}
