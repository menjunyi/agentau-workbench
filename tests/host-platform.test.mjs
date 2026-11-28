import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveLima, resolveLsof, requireSupportedHost, hostExecutableProbe, observeHostExecutable } from '../host-platform.mjs';
import { profileFixture } from './fixtures/profile-fixture.mjs';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentau-host-'));
  const make = relative => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    return file;
  };
  return { root, make, close: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('Lima resolution honors explicit executable, PATH, and legacy fallback in that order', () => {
  const f = fixture();
  try {
    const explicit = f.make('explicit/limactl'), fromPath = f.make('path/limactl');
    const legacy = f.make('home/.local/opt/lima-2.2.1/bin/limactl');
    assert.equal(resolveLima({ environment: { AGENTAU_LIMACTL: explicit, PATH: path.dirname(fromPath) }, home: path.join(f.root, 'home') }), fs.realpathSync(explicit));
    assert.equal(resolveLima({ environment: { PATH: path.dirname(fromPath) }, home: path.join(f.root, 'home') }), fs.realpathSync(fromPath));
    assert.equal(resolveLima({ environment: { PATH: '' }, home: path.join(f.root, 'home') }), fs.realpathSync(legacy));
    const link = path.join(f.root, 'linked-limactl'); fs.symlinkSync(explicit, link);
    assert.equal(resolveLima({ environment: { AGENTAU_LIMACTL: link } }), fs.realpathSync(explicit));
  } finally { f.close(); }
});

test('invalid explicit Lima does not silently choose another executable', () => {
  const f = fixture();
  try {
    const available = f.make('path/limactl');
    for (const selected of ['limactl', '', path.join(f.root, 'missing'), f.root]) {
      assert.throws(() => resolveLima({ environment: { AGENTAU_LIMACTL: selected, PATH: path.dirname(available) } }), /AGENTAU_LIMACTL/);
    }
    const disabled = f.make('disabled'); fs.chmodSync(disabled, 0o600);
    assert.throws(() => resolveLima({ environment: { AGENTAU_LIMACTL: disabled } }), /AGENTAU_LIMACTL/);
    assert.throws(() => resolveLima({ environment: { PATH: '' }, home: f.root }), /Lima is unavailable/);
    assert.equal(resolveLima({ environment: { PATH: '' }, home: f.root, required: false }), null);
  } finally { f.close(); }
});

test('host gates accept POSIX macOS/Linux and direct Windows users to WSL2', () => {
  assert.equal(requireSupportedHost('darwin'), 'darwin');
  assert.equal(requireSupportedHost('linux'), 'linux');
  assert.throws(() => requireSupportedHost('win32'), /Ubuntu WSL2/);
  assert.throws(() => resolveLima({ platform: 'win32' }), /Ubuntu WSL2/);
  assert.throws(() => hostExecutableProbe('freebsd'), /macOS or Linux/);
});

test('lsof resolves its platform system location and fails closed when absent', () => {
  const ioFor = files => ({
    accessSync(file) { if (!files.includes(file)) throw Error('missing'); },
    statSync() { return { isFile: () => true }; }, realpathSync: file => file,
  });
  assert.equal(resolveLsof({ platform: 'darwin', io: ioFor(['/usr/sbin/lsof', '/usr/bin/lsof']) }), '/usr/sbin/lsof');
  assert.equal(resolveLsof({ platform: 'linux', io: ioFor(['/usr/sbin/lsof', '/usr/bin/lsof']) }), '/usr/bin/lsof');
  assert.equal(resolveLsof({ platform: 'linux', io: ioFor(['/usr/sbin/lsof']) }), '/usr/sbin/lsof');
  assert.throws(() => resolveLsof({ platform: 'linux', io: ioFor([]) }), /required to verify/);
});

test('each executable probe reads only its selected PID executable and keeps isolated Python flags', () => {
  for (const platform of ['darwin', 'linux']) {
    let observed;
    const executable = observeHostExecutable(4321, { platform, execute(file, args, options) {
      observed = { file, args, options };
      return JSON.stringify({ pid: 4321, executable: '/usr/bin/ssh' });
    } });
    assert.equal(executable, '/usr/bin/ssh');
    assert.equal(observed.file, '/usr/bin/python3');
    assert.deepEqual(observed.args.slice(0, 3), ['-I', '-S', '-c']);
    assert.equal(observed.args.at(-1), '4321');
    assert.equal(observed.options.timeout, 3000);
    assert.equal(observed.options.maxBuffer, 16384);
    assert.equal(observed.args[3].includes('libproc.dylib'), platform === 'darwin');
    assert.equal(observed.args[3].includes("'/proc/'"), platform === 'linux');
    assert.doesNotMatch(observed.args[3], /environ|cmdline|kern\.procargs/);
  }
});

test('executable observation refuses mismatched PIDs, relative paths, malformed and oversized output', () => {
  for (const result of [JSON.stringify({ pid: 7, executable: '/usr/bin/ssh' }), JSON.stringify({ pid: 4321, executable: 'ssh' }), JSON.stringify({ pid: 4321, executable: '/usr/bin/ssh\n' }), '{', 'x'.repeat(17000)]) {
    assert.throws(() => observeHostExecutable(4321, { platform: 'linux', execute: () => result }), /verified|observation/);
  }
  assert.throws(() => observeHostExecutable(4321, { execute: () => { throw Error('process disappeared'); } }), /verified/);
  for (const pid of [0, -1, 1, 1.5, '4321', 2147483648]) assert.throws(() => observeHostExecutable(pid), /PID/);
});

test('native host executable probe reads the actual current process', () => {
  if (!['darwin', 'linux'].includes(process.platform)) return;
  assert.equal(observeHostExecutable(process.pid), fs.realpathSync(process.execPath));
});

test('Linux tunnel observation still requires stable PID, UID, executable, launch argv and exclusive listener', async () => {
  const f = await profileFixture();
  try {
    const tunnel = await f.import('lima-runner.mjs');
    const pid = 4321, osStart = 'Sat Nov 28 09:00:00 2026';
    const command = ['/usr/bin/ssh', ...tunnel.tunnelArgv()].join(' ');
    const saved = { pid, osStart, instance: tunnel.INSTANCE, previewPort: tunnel.VM_PREVIEW_PORT,
      gatewayPort: f.project.tunnel.gatewayReverse.hostPort,
      bindingSHA256: f.project.bindingSHA256, driverContractSHA256: f.project.driver.contractSHA256,
      routes: f.project.tunnel, launchProvenance: tunnel.launchProvenance(pid, osStart) };
    let startReads = 0;
    const io = { accessSync(file) { if (file !== '/usr/bin/lsof') throw Error('missing'); },
      statSync() { return { isFile: () => true }; }, realpathSync: file => file };
    const execute = (file, args) => {
      if (file.endsWith('/lsof')) return `p${pid}\nn127.0.0.1:${tunnel.VM_PREVIEW_PORT}\n`;
      if (file === '/usr/bin/python3') {
        assert.match(args[3], /os\.readlink\('\/proc\//);
        return JSON.stringify({ pid, executable: '/usr/bin/ssh' });
      }
      assert.equal(file, '/bin/ps');
      if (args.includes('lstart=')) { startReads++; return osStart + '\n'; }
      if (args.includes('uid=')) return String(process.getuid()) + '\n';
      if (args.includes('command=')) return command + '\n';
      throw Error('Unexpected process metadata query');
    };
    const observed = tunnel.observeTunnel(pid, { platform: 'linux', execute, io });
    assert.equal(startReads, 2);
    assert.equal(tunnel.verifyTunnelAttachment(saved, { observe: () => observed }).launchVectorSource, 'controller_spawn');
    for (const altered of [
      { ...observed, pid: 4322 }, { ...observed, uid: observed.uid + 1 },
      { ...observed, osStart: 'different start' }, { ...observed, executable: '/tmp/ssh' },
      { ...observed, flattenedCommand: command + ' unexpected' },
      { ...observed, listeners: [{ pid: 4322, address: `127.0.0.1:${tunnel.VM_PREVIEW_PORT}` }] },
      { ...observed, listeners: [{ pid, address: `*:${tunnel.VM_PREVIEW_PORT}` }] },
    ]) assert.throws(() => tunnel.verifyTunnelAttachment(saved, { observe: () => altered }), /identity|owned exclusively/);
    assert.throws(() => tunnel.verifyTunnelAttachment({ ...saved, launchProvenance: { ...saved.launchProvenance, argv: [...saved.launchProvenance.argv, '-g'] } }, { observe: () => observed }), /launch-vector provenance/);
    let count = 0;
    assert.throws(() => tunnel.observeTunnel(pid, { platform: 'linux', io, execute(file, args, options) {
      if (file === '/bin/ps' && args.includes('lstart=') && ++count === 2) return 'changed start\n';
      return execute(file, args, options);
    } }), /identity changed/);
  } finally { f.close(); }
});
