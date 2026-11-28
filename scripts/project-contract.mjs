#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectProfile, renderProjectProfile } from '../project-profile.mjs';
import { renderProvisionScript } from '../project-provision.mjs';
import { renderConfig } from './vm-maintenance.mjs';
import { loadCoreInstallation } from '../core-installation.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const file = args[0] || process.env.AGENTAU_PROFILE;
if (!file || args.length > 2 || args.some((a, i) => i > 0 && !['--render-provision', '--render-vm-config'].includes(a))) throw Error('Usage: project-contract.mjs OWNER_PROFILE [--render-provision|--render-vm-config]');
const loaded = loadProjectProfile(file, { protectedRoots: [root, path.join(os.homedir(), '.local/share/agentau-workbench')] });
const coreInstallation = loadCoreInstallation({ sourceRoot: root, profile: loaded.profile, expectedLocatorSHA256: process.env.AGENTAU_EXPECTED_CORE_INSTALLATION_SHA256 });
const project = renderProjectProfile(loaded.profile, { coreNativeHelper: coreInstallation.applicationPath });
if (args.includes('--render-provision') || args.includes('--render-vm-config')) {
  const provision = renderProvisionScript(loaded.profile, fs.readFileSync(path.join(root, 'scripts/vm-provision.sh'), 'utf8'), fs.readFileSync(path.join(root, 'scripts/provision-paths.py'), 'utf8'));
  process.stdout.write(args.includes('--render-vm-config') ? renderConfig(fs.readFileSync(path.join(root, 'scripts/vm-agentau.yaml'), 'utf8'), provision) : provision);
} else {
  process.stdout.write(JSON.stringify({ version: 1, activationFile: loaded.file, profileSHA256: loaded.profileSHA256, bindingSHA256: loaded.bindingSHA256, project, coreInstallation }) + '\n');
}
