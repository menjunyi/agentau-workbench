#!/usr/bin/env node
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectProfile } from '../project-profile.mjs';
import { createProjectBinder, defaultBindingRoot } from '../project-binding.mjs';

const [file, expectedConfigurationSHA256, expectedBindingSHA256, ...unexpected] = process.argv.slice(2);
if (!file || !/^[a-f0-9]{64}$/.test(expectedConfigurationSHA256 || '') || !/^[a-f0-9]{64}$/.test(expectedBindingSHA256 || '') || unexpected.length)
  throw Error('Usage: project-reservation.mjs OWNER_PROFILE EXPECTED_CONFIGURATION_SHA EXPECTED_BINDING_SHA');
const home = os.homedir();
const sourceRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const bindingRoot = defaultBindingRoot(home);
const protectedRoots = [sourceRoot, path.join(home, '.local/share/agentau-workbench'), path.dirname(process.execPath)];
const loaded = loadProjectProfile(file, { bindingRoot, protectedRoots });
if (loaded.profileSHA256 !== expectedConfigurationSHA256 || loaded.bindingSHA256 !== expectedBindingSHA256)
  throw Error('The selected profile changed before host reservation verification.');
const reservation = createProjectBinder({ bindingRoot, protectedRoots }).verifyAlreadyActivated(loaded.profile, { activationFile: loaded.file });
// Identity metadata only: no live driver attestation, credential access, token
// initialization, raw state snapshot, session-body load or reservation write.
console.log(JSON.stringify(reservation));
