import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export async function profileFixture({ references = false, ports = {}, prefix = 'au-' } = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(process.platform === 'darwin' ? '/private/tmp' : os.tmpdir()), prefix));
  fs.chmodSync(root, 0o700);
  const engine = path.join(root, 'e'), workspace = path.join(root, 'w'), state = path.join(root, 's'), home = path.join(root, 'h');
  for (const name of ['e', 'w', 's', 'h', 'c', 'r']) fs.mkdirSync(path.join(root, name), { mode: 0o700 });
  // Copy source only. Installed state, credentials and helpers never enter fixtures.
  for (const entry of fs.readdirSync(sourceRoot, { withFileTypes: true })) {
    if (entry.isFile() && /\.(?:mjs|py|swift|json)$/.test(entry.name)) fs.copyFileSync(path.join(sourceRoot, entry.name), path.join(engine, entry.name));
    if (entry.isDirectory() && ['scripts', 'skills', 'public'].includes(entry.name))
      fs.cpSync(path.join(sourceRoot, entry.name), path.join(engine, entry.name), { recursive: true, filter: file => !['__pycache__', '.DS_Store'].includes(path.basename(file)) });
  }
  const raw = {
    schemaVersion: 1, project: { id: 'standard-fixture', label: 'Standard fixture' },
    paths: { workspace, stateRoot: state },
    references: references ? { root: path.join(root, 'r'), index: path.join(root, 'r/INDEX.md') } : null,
    runner: { driver: 'lima', instance: 'standard-fixture-vm', guestWorkspace: workspace,
      runtimeData: '/home/agentau/.local/share/standard-fixture/data', controlRoot: '/home/agentau/.agentau-harness-control/standard-fixture' },
    ports: { uiHost: 15020, gatewayHost: 15021, gatewayGuest: 15121, previewHost: 15027, previewGuest: 15127, ...ports },
    applicationEnvironment: { APP_DATA_DIR: 'runtimeData', PORT: 'previewGuestPort' },
    projectSyncExcludes: [], discoveryOmitDirectoryNames: [], instructions: ['Use only this synthetic standard-test fixture.'],
  };
  if (references) fs.writeFileSync(raw.references.index, 'Synthetic requirement.\n', { mode: 0o600 });
  const profileFile = path.join(root, 'c/profile.json');
  fs.writeFileSync(profileFile, JSON.stringify(raw), { mode: 0o600 });
  const { loadProjectProfile, renderProjectProfile } = await import(pathToFileURL(path.join(engine, 'project-profile.mjs')));
  const loaded = loadProjectProfile(profileFile, { bindingRoot: path.join(home, '.local/share/agentau-workbench/project-bindings'), protectedRoots: [engine] });
  const { inspectCoreBundle, loadCoreInstallation } = await import(pathToFileURL(path.join(engine, 'core-installation.mjs')));
  const app = path.join(root, 'Shared.app'), contents = path.join(app, 'Contents');
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(contents, 'Info.plist'), 'Synthetic bundle metadata.\n', { mode: 0o600 });
  fs.writeFileSync(path.join(contents, 'MacOS/agentau-computer'), 'Synthetic nonexecuted helper.\n', { mode: 0o600 });
  const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const signature = { Identifier: 'com.junyi.agentau-computer', CDHash: 'a'.repeat(40), Signature: 'adhoc', TeamIdentifier: 'not set' };
  const locator = { version: 1, applicationPath: app,
    executableSHA256: hash(path.join(contents, 'MacOS/agentau-computer')),
    infoPlistSHA256: hash(path.join(contents, 'Info.plist')),
    bundleInventorySHA256: inspectCoreBundle(app).sha256, signature };
  fs.mkdirSync(path.join(engine, '.local'), { mode: 0o700 });
  fs.writeFileSync(path.join(engine, '.local/core-installation.json'), JSON.stringify(locator), { mode: 0o600 });
  // The real owner-file, bundle inventory and startup validators run. Only OS
  // signature inspection and VM/activation boundaries return synthetic evidence.
  const coreInstallation = loadCoreInstallation({ sourceRoot: engine, profile: loaded.profile, inspectSignature: () => signature });
  const project = renderProjectProfile(loaded.profile, { coreNativeHelper: coreInstallation.applicationPath });
  const startupEnvironment = { HOME: home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', AGENTAU_PROFILE: profileFile,
    AGENTAU_EXPECTED_BINDING_SHA256: project.bindingSHA256, AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256: coreInstallation.locatorSHA256 };
  fs.renameSync(path.join(engine, 'project-startup.mjs'), path.join(engine, 'fixture-real-project-startup.mjs'));
  fs.writeFileSync(path.join(engine, 'project-startup.mjs'), `import { resolveStartupProject as actual } from './fixture-real-project-startup.mjs';
import { loadCoreInstallation } from './core-installation.mjs';
export function resolveStartupProject(options = {}) { return actual({ ...options,
  environment: options.environment ?? ${JSON.stringify(startupEnvironment)}, home: ${JSON.stringify(home)}, sourceRoot: ${JSON.stringify(engine)},
  coreLoader: args => loadCoreInstallation({ ...args, inspectSignature: () => (${JSON.stringify(signature)}) }),
  attest: () => ({ fixtureOnly: true }), binderFactory: () => ({ bind: () => ({ verified: true, fixtureOnly: true }) }) }); }
`);
  return { root, engine, workspace, state, home, profileFile, raw, project, coreInstallation,
    import: name => import(pathToFileURL(path.join(engine, name))),
    url: name => pathToFileURL(path.join(engine, name)).href,
    environment: startupEnvironment,
    close() {
      const after = loadCoreInstallation({ sourceRoot: engine, profile: loaded.profile,
        expectedLocatorSHA256: coreInstallation.locatorSHA256, inspectSignature: () => signature });
      console.log(JSON.stringify({ event: 'synthetic_core_locator_preserved',
        locatorBeforeSHA256: coreInstallation.locatorSHA256, locatorAfterSHA256: after.locatorSHA256,
        inventoryBeforeSHA256: coreInstallation.bundleInventorySHA256, inventoryAfterSHA256: after.bundleInventorySHA256,
        executableBeforeSHA256: coreInstallation.executableSHA256, executableAfterSHA256: after.executableSHA256,
        infoPlistBeforeSHA256: coreInstallation.infoPlistSHA256, infoPlistAfterSHA256: after.infoPlistSHA256,
        signatureBoundary: 'synthetic', nativeExecuted: false }));
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
