import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectProfile, renderProjectProfile, readOwnerJSON } from './project-profile.mjs';
import { createProjectBinder, defaultBindingRoot } from './project-binding.mjs';
import { getDriverAttestation } from './driver-attestation.mjs';
import { loadCoreInstallation } from './core-installation.mjs';

export function resolveStartupProject({ environment = process.env, home = os.homedir(),
  sourceRoot = path.dirname(fileURLToPath(import.meta.url)), attest = getDriverAttestation,
  binderFactory = createProjectBinder, coreLoader = loadCoreInstallation } = {}) {
  const file = environment.AGENTAU_PROFILE;
  if (!file) throw Error('Select an owner-only AgentAU project profile before starting the workbench.');
  const bindingRoot = defaultBindingRoot(home);
  const protectedRoots = [sourceRoot, path.join(home, '.local/share/agentau-workbench'), path.dirname(process.execPath)];
  const loaded = loadProjectProfile(file, { bindingRoot, protectedRoots });
  const expectedBinding = environment.AGENTAU_EXPECTED_BINDING_SHA256;
  if (expectedBinding !== undefined && (!/^[a-f0-9]{64}$/.test(expectedBinding) || loaded.bindingSHA256 !== expectedBinding)) throw Error('The selected project binding changed. Keep the staged project identity and use an explicit migration for security changes.');
  if (environment.AGENTAU_EXPECTED_PROFILE_SHA256 && loaded.profileSHA256 !== environment.AGENTAU_EXPECTED_PROFILE_SHA256) throw Error('The selected profile changed during startup. Restart with the current owner-selected configuration.');
  const expectedCore = environment.AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256;
  const coreInstallation = coreLoader({ sourceRoot, profile: loaded.profile, expectedLocatorSHA256: expectedCore });
  if (expectedCore !== undefined && (!/^[a-f0-9]{64}$/.test(expectedCore) || expectedCore !== coreInstallation.locatorSHA256)) throw Error('The staged core installation locator changed.');
  const project = renderProjectProfile(loaded.profile, { coreNativeHelper: coreInstallation.applicationPath });
  const aliases = { AGENTAU_WORKSPACE: project.controller.workspace, AGENTAU_STATE: project.controller.stateRoot,
    AGENTAU_INPUTS: project.controller.referenceRoot, AGENTAU_PORT: String(project.controller.uiPort), AGENTAU_VM_PREVIEW_PORT: String(project.tunnel.previewForward.hostPort) };
  for (const [name, wanted] of Object.entries(aliases)) {
    if (environment[name] !== undefined && environment[name] !== wanted) throw Error('A legacy startup override conflicts with the selected project profile: ' + name);
  }
  const binder = binderFactory({ bindingRoot, protectedRoots });
  const driver = attest(loaded.profile, { home });
  const legacyAdoption = environment.AGENTAU_LEGACY_ADOPTION ? readOwnerJSON(environment.AGENTAU_LEGACY_ADOPTION).value : null;
  const binding = binder.bind(loaded.profile, { driver, activationFile: loaded.file, legacyAdoption });
  return Object.freeze({ ...loaded, project, binding, driver, bindingRoot, coreInstallation });
}
