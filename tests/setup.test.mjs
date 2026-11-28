import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseOptions, platformTemplate } from '../scripts/setup.mjs';

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const armDigest = '63a93bd5a8d76e33b15ceb5daa3657bd79be804748051ab178e643b0f5da22e7';
const amdDigest = '8800651811af9a85465ad1d552add729947bb16488dddb4a9b5305a3d97332b2';
const template = fs.readFileSync(path.join(sourceRoot, 'scripts/vm-agentau.yaml'), 'utf8');
const posixUser = ['darwin', 'linux'].includes(process.platform) && process.getuid?.() !== 0;
// These children exercise configuration and mocked VM state, not host hardware.
// Real KVM permissions and denied-device refusal are checked in host-platform.test.mjs.
const absentKvmPrelude = `import fs from 'node:fs';
const fixtureStat=fs.statSync;
fs.statSync=function(file,...args){
 if(file==='/dev/kvm')throw Object.assign(Error('Synthetic fixture has no KVM device'),{code:'ENOENT'});
 return fixtureStat.call(this,file,...args);
};`;

test('setup parses supported options and rejects incomplete or unknown arguments', () => {
  assert.deepEqual(parseOptions(['--workspace', '/repo', '--id', 'demo', '--port', '8920', '--desktop', '--prepare-only']),
    { workspace: '/repo', id: 'demo', port: '8920', desktop: true, 'prepare-only': true });
  assert.deepEqual(parseOptions(['--doctor', '--help', '--resume']), { doctor: true, help: true, resume: true });
  for (const args of [['--workspace'], ['--id', '--desktop'], ['--port'], ['--unknown'], ['repo']]) {
    assert.throws(() => parseOptions(args), /Unknown or incomplete setup option/);
  }
});

test('VM templates select the pinned image, architecture and virtualization for macOS/Linux', () => {
  for (const platform of ['darwin', 'linux']) for (const arch of ['arm64', 'x64']) {
    const rendered = platformTemplate(template, platform, arch), arm = arch === 'arm64';
    assert.match(rendered, new RegExp('vmType: ' + (platform === 'darwin' ? 'vz' : 'qemu')));
    assert.match(rendered, new RegExp('^arch: ' + (arm ? 'aarch64' : 'x86_64') + '$', 'm'));
    assert.match(rendered, new RegExp('    arch: ' + (arm ? 'aarch64' : 'x86_64')));
    assert.match(rendered, new RegExp('ubuntu-26.04-server-cloudimg-' + (arm ? 'arm64' : 'amd64') + '\\.img'));
    assert.ok(rendered.includes('digest: sha256:' + (arm ? armDigest : amdDigest)));
    assert.match(rendered, new RegExp('overVsock: ' + (platform === 'darwin' ? 'true' : 'false')));
    assert.match(rendered, /^mounts: \[\]$/m);
    assert.match(rendered, /^portForwards: \[\]$/m);
    assert.match(rendered, /passwordlessSudo: false/);
  }
});

test('native Windows and unknown architectures fail with an actionable WSL2 message', () => {
  assert.throws(() => platformTemplate(template, 'win32', 'x64'), /Ubuntu WSL2/);
  assert.throws(() => platformTemplate(template, 'freebsd', 'x64'), /Ubuntu WSL2/);
  assert.throws(() => platformTemplate(template, 'linux', 'ia32'), /ARM64 and x86-64/);
});

function fixture() {
  const temporaryBase = fs.realpathSync(process.platform === 'darwin' ? '/private/tmp' : os.tmpdir());
  const base = fs.mkdtempSync(path.join(temporaryBase, 'au-'));
  fs.chmodSync(base, 0o700);
  const root = path.join(base, 'source'), workspace = path.join(base, 'repo');
  fs.mkdirSync(root, { mode: 0o700 }); fs.mkdirSync(workspace, { mode: 0o700 });
  for (const entry of fs.readdirSync(sourceRoot, { withFileTypes: true })) {
    if (entry.isFile() && /\.(?:mjs|py|swift|json)$/.test(entry.name)) fs.copyFileSync(path.join(sourceRoot, entry.name), path.join(root, entry.name));
    if (entry.isDirectory() && ['scripts', 'public', 'skills'].includes(entry.name)) {
      fs.cpSync(path.join(sourceRoot, entry.name), path.join(root, entry.name), { recursive: true,
        filter: file => !['__pycache__', '.DS_Store'].includes(path.basename(file)) });
    }
  }
  const id = 't-' + path.basename(base).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(-6);
  const content = 'Synthetic project content.\n';
  fs.writeFileSync(path.join(workspace, 'README.md'), content);
  const called = path.join(base, 'lima-was-executed');
  const lima = path.join(base, 'limactl');
  fs.writeFileSync(lima, '#!/bin/sh\nprintf invoked > ' + "'" + called.replaceAll("'", "'\\''") + "'" + '\nexit 88\n', { mode: 0o700 });
  const args = ['--workspace', workspace, '--id', id, '--port', '18020', '--prepare-only'];
  function run(extraArgs = [], override = '') {
    const main = path.join(root, 'scripts/setup.mjs');
    const program = `${absentKvmPrelude}\n${override};const {main}=await import(${JSON.stringify('file://' + main)});await main(${JSON.stringify([...args, ...extraArgs])});`;
    return spawnSync(process.execPath, ['--input-type=module', '-e', program], { cwd: root,
      env: { ...process.env, AGENTAU_LIMACTL: lima, AGENTAUS_API_KEY: 'SYNTHETIC_SETUP_KEY_NEVER_USED' },
      encoding: 'utf8', timeout: 15000, maxBuffer: 100000 });
  }
  return { root, base, workspace, called, lima, id, content, args, run,
    profileFile: path.join(root, '.local/profiles', id + '.json'),
    close: () => fs.rmSync(base, { recursive: true, force: true }) };
}

function requireSuccess(result) {
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr);
}

test('prepare-only child creates owner-private local files without VM execution or changing the project', { skip: !posixUser }, () => {
  const f = fixture();
  try {
    const result = f.run(); requireSuccess(result);
    assert.match(result.stdout, /without creating or starting a VM/);
    assert.doesNotMatch(result.stdout + result.stderr, /SYNTHETIC_SETUP_KEY_NEVER_USED/);
    assert.equal(fs.existsSync(f.called), false);
    assert.equal(fs.readFileSync(path.join(f.workspace, 'README.md'), 'utf8'), f.content);
    assert.deepEqual(fs.readdirSync(f.workspace), ['README.md']);
    const local = path.join(f.root, '.local');
    assert.equal(fs.statSync(local).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(local, 'profiles')).mode & 0o777, 0o700);
    for (const file of [f.profileFile, path.join(local, f.id + '.yaml'), path.join(local, 'core-installation.json'), path.join(local, 'selected-profile')]) {
      const stat = fs.lstatSync(file);
      assert.equal(stat.isFile(), true); assert.equal(stat.uid, process.getuid());
      assert.equal(stat.mode & 0o777, 0o600);
      assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /SYNTHETIC_SETUP_KEY_NEVER_USED|AGENTAUS_API_KEY/);
    }
    const profile = JSON.parse(fs.readFileSync(f.profileFile));
    assert.equal(profile.paths.workspace, f.workspace);
    assert.equal(profile.references, null);
    assert.deepEqual(profile.instructions, []);
    assert.equal(profile.runner.instance, 'agentau-' + f.id);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(local, 'core-installation.json'))), { version: 1, mode: 'coding-only' });
    const config = fs.readFileSync(path.join(local, f.id + '.yaml'), 'utf8');
    assert.match(config, /mounts: \[\]/);
    assert.match(config, /script: \|/);
    assert.ok(config.includes(f.workspace));
    requireSuccess(f.run());
    assert.equal(fs.existsSync(f.called), false);
  } finally { f.close(); }
});

test('prepare-only refuses changed configuration, unsafe file ownership, and mismatched saved project ID', { skip: !posixUser }, () => {
  const f = fixture();
  try {
    requireSuccess(f.run());
    const original = fs.readFileSync(f.profileFile, 'utf8');
    const selected = fs.readFileSync(path.join(f.root, '.local/selected-profile'), 'utf8');
    fs.writeFileSync(f.profileFile, original + ' ');
    let result = f.run(); assert.notEqual(result.status, 0); assert.match(result.stderr, /differs or is unsafe/);
    fs.writeFileSync(f.profileFile, original); fs.chmodSync(f.profileFile, 0o644);
    result = f.run(); assert.notEqual(result.status, 0); assert.match(result.stderr, /differs or is unsafe/);
    fs.chmodSync(f.profileFile, 0o600);
    result = f.run([], 'const uid=process.getuid();process.getuid=()=>uid+1000');
    assert.notEqual(result.status, 0); assert.match(result.stderr, /differs or is unsafe/);
    fs.writeFileSync(f.profileFile, JSON.stringify({ ...JSON.parse(original), project: { id: f.id + '-other', label: 'different' } }));
    result = f.run();
    assert.notEqual(result.status, 0); assert.match(result.stderr, /differs or is unsafe/);
    assert.equal(fs.readFileSync(path.join(f.root, '.local/selected-profile'), 'utf8'), selected);
    assert.equal(fs.existsSync(f.called), false);
  } finally { f.close(); }
});

test('preparing another valid ID selects it without overwriting an existing project profile', { skip: !posixUser }, () => {
  const f = fixture();
  try {
    requireSuccess(f.run());
    const original = fs.readFileSync(f.profileFile, 'utf8');
    const nextID = f.id + '-two';
    requireSuccess(f.run(['--id', nextID, '--port', '19020']));
    assert.equal(fs.readFileSync(f.profileFile, 'utf8'), original);
    assert.equal(fs.readFileSync(path.join(f.root, '.local/selected-profile'), 'utf8'), path.join(f.root, '.local/profiles', nextID + '.json') + '\n');
    assert.equal(fs.existsSync(f.called), false);
  } finally { f.close(); }
});

test('setup rejects root execution and invalid project IDs before provisioning', { skip: !posixUser }, () => {
  const f = fixture();
  try {
    let result = f.run([], 'process.getuid=()=>0');
    assert.notEqual(result.status, 0); assert.match(result.stderr, /regular user, not root/);
    assert.equal(fs.existsSync(path.join(f.root, '.local')), false);
    result = f.run(['--id', '../escape']);
    assert.notEqual(result.status, 0); assert.match(result.stderr, /Project ID/);
    result = f.run(['--port', '80']);
    assert.notEqual(result.status, 0); assert.match(result.stderr, /between 1024 and 65435/);
    assert.equal(fs.existsSync(f.called), false);
  } finally { f.close(); }
});

test('doctor reports available desktop adapter modes without enabling desktop or starting a VM', { skip: !posixUser }, () => {
  const f = fixture();
  try {
    const result = f.run(['--doctor']); requireSuccess(result);
    const start = result.stdout.indexOf('{');
    const report = JSON.parse(result.stdout.slice(start));
    assert.equal(report.desktopSupported, true);
    assert.equal(report.desktopEnabledByDefault, false);
    assert.deepEqual(report.desktopModes, process.platform === 'darwin' ? ['macos-native'] : ['linux-x11', 'windows-via-wsl2']);
    if (process.platform === 'linux') {
      assert.equal(report.virtualization.accelerator, 'tcg');
      assert.equal(report.virtualization.kvmPresent, false);
      assert.equal(report.virtualization.kvmAccessible, false);
    } else assert.equal(report.virtualization, null);
    assert.equal(fs.existsSync(f.called), false);
    assert.equal(fs.existsSync(path.join(f.root, '.local')), false);
  } finally { f.close(); }
});

function resumeFixture() {
  const f = fixture(), home = path.join(f.base, 'h'), events = path.join(f.base, 'events');
  fs.mkdirSync(home, { mode: 0o700 });
  const prefix = `const os=await import('node:os');os.default.homedir=()=>${JSON.stringify(home)}`;
  const startup = `import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
export function resolveStartupProject({environment}) {
 const profile=JSON.parse(fs.readFileSync(environment.AGENTAU_PROFILE));
 for(const directory of [profile.paths.stateRoot,path.join(os.homedir(),'.local/share/agentau-workbench/project-bindings'),path.join(os.homedir(),'.local/share/agentau-workbench/project-bindings/instances')]) {
  const info=fs.lstatSync(directory);if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==process.getuid()||(info.mode&0o077))throw Error('private startup directory missing or unsafe');
 }
 fs.appendFileSync(${JSON.stringify(events)},'startup verified\\n');return {};
}`;
  fs.writeFileSync(path.join(f.root, 'project-startup.mjs'), startup);
  function setVM(status, matching = true) {
    const list = JSON.stringify({ name: 'agentau-' + f.id, status, dir: path.join(home, '.lima', 'agentau-' + f.id) });
    fs.writeFileSync(f.lima, '#!/bin/sh\nif test "$1" = list; then printf \'%s\\n\' \'' + list + '\'; exit 0; fi\nprintf unexpected >> \'' + events + '\'\nexit 88\n', { mode: 0o700 });
    fs.writeFileSync(path.join(f.root, 'driver-attestation.mjs'), `import fs from 'node:fs';
export function getDriverAttestation(profile) {
 fs.appendFileSync(${JSON.stringify(events)},'attest called\\n');
 if(${JSON.stringify(matching)}!==true||profile.runner.instance!==${JSON.stringify('agentau-' + f.id)}||profile.paths.workspace!==${JSON.stringify(f.workspace)})throw Error('Fixture VM binding does not match');
 return {ownerAttested:true};
}`);
  }
  // Drop the prepare-only option while keeping every real setup path and write.
  const full = (extra = []) => {
    const main = path.join(f.root, 'scripts/setup.mjs');
    const args = f.args.filter(value => value !== '--prepare-only');
    return spawnSync(process.execPath, ['--input-type=module', '-e', `${absentKvmPrelude}\n${prefix};const {main}=await import(${JSON.stringify('file://' + main)});await main(${JSON.stringify([...args, ...extra])});`],
      { cwd: f.root, env: { ...process.env, AGENTAU_LIMACTL: f.lima, AGENTAUS_API_KEY: 'SYNTHETIC_SETUP_KEY_NEVER_USED' }, encoding: 'utf8', timeout: 15000 });
  };
  return { ...f, home, events, prefix, full, setVM,
    state: path.join(home, '.local/share/agentau-workbench/p', f.id),
    eventText: () => fs.existsSync(events) ? fs.readFileSync(events, 'utf8') : '' };
}

test('resume requires opt-in and matching running VM, and creates private startup directories before binding', { skip: !posixUser }, () => {
  const f = resumeFixture();
  try {
    f.setVM('Running');
    let result = f.full(); assert.notEqual(result.status, 0); assert.match(result.stderr, /use --resume/);
    assert.equal(f.eventText(), '');
    result = f.full(['--resume']); requireSuccess(result);
    assert.equal(f.eventText(), 'attest called\nstartup verified\n');
    assert.equal(fs.statSync(f.state).mode & 0o777, 0o700);
    assert.equal(fs.readFileSync(path.join(f.workspace, 'README.md'), 'utf8'), f.content);
    fs.writeFileSync(f.events, '');
    f.setVM('Running', false);
    result = f.full(['--resume']); assert.notEqual(result.status, 0); assert.match(result.stderr, /VM binding does not match/);
    assert.equal(f.eventText(), 'attest called\n');
    fs.writeFileSync(f.events, '');
    f.setVM('Stopped');
    result = f.full(['--resume']); assert.notEqual(result.status, 0); assert.match(result.stderr, /own running VM/);
    assert.equal(f.eventText(), '');
  } finally { f.close(); }
});

test('resume refuses an unsafe or redirected state directory before any VM action', { skip: !posixUser }, () => {
  const f = resumeFixture();
  try {
    f.setVM('Running');
    fs.mkdirSync(f.state, { recursive: true, mode: 0o700 });fs.chmodSync(f.state, 0o755);
    let result = f.full(['--resume']);assert.notEqual(result.status, 0);assert.match(result.stderr, /owner-private directory/);
    assert.equal(f.eventText(), '');
    fs.rmdirSync(f.state);
    const target = path.join(f.base, 'foreign-state');fs.mkdirSync(target, { mode: 0o700 });fs.symlinkSync(target, f.state);
    result = f.full(['--resume']);assert.notEqual(result.status, 0);assert.match(result.stderr, /owner-private directory|SYMLINK|UNSAFE_PROFILE_ANCESTOR/i);
    assert.equal(f.eventText(), '');assert.deepEqual(fs.readdirSync(target), []);
  } finally { f.close(); }
});
