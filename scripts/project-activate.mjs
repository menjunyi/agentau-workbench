#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveStartupProject } from '../project-startup.mjs';

const [file, expectedSHA256, legacyAdoption, ...unexpected] = process.argv.slice(2);
if (!file || !/^[a-f0-9]{64}$/.test(expectedSHA256 || '') || unexpected.length) throw Error('Usage: project-activate.mjs OWNER_PROFILE EXPECTED_CONFIGURATION_SHA [OWNER_LEGACY_ADOPTION]');
const environment = { AGENTAU_PROFILE: file, AGENTAU_EXPECTED_PROFILE_SHA256: expectedSHA256,
  ...(process.env.AGENTAU_EXPECTED_BINDING_SHA256 !== undefined ? { AGENTAU_EXPECTED_BINDING_SHA256: process.env.AGENTAU_EXPECTED_BINDING_SHA256 } : {}),
  ...(process.env.AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256 !== undefined ? { AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256: process.env.AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256 } : {}),
  ...(legacyAdoption ? { AGENTAU_LEGACY_ADOPTION: legacyAdoption } : {}) };
const selection = resolveStartupProject({ environment, sourceRoot: path.dirname(path.dirname(fileURLToPath(import.meta.url))) });
// This contains identity/hash metadata only. It does not import config, read a
// provider credential, initialize tokens, or load/rewrite session histories.
console.log(JSON.stringify({ version: 1, activationFile: selection.file,
  profileSHA256: selection.profileSHA256, bindingSHA256: selection.bindingSHA256,
  driverContractSHA256: selection.project.driver.contractSHA256, stateRoot: selection.project.controller.stateRoot,
  coreInstallationSHA256: selection.coreInstallation.locatorSHA256,
  bindingVerified: true, driverVerified: true, rawSessionWrites: false, tokenReplacement: false }));
