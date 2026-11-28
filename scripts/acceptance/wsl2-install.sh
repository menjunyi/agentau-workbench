#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() { printf '%s\n' "$*" >&2; exit 1; }
repo_url='https://github.com/menjunyi/agentau-workbench.git'
selected_ref=''
while (($#)); do
  case "$1" in
    --ref) (($# >= 2)) || fail '--ref needs a Git revision'; selected_ref=$2; shift 2 ;;
    --repo-url) (($# >= 2)) || fail '--repo-url needs an HTTPS URL'; repo_url=$2; shift 2 ;;
    *) fail "Unknown argument: $1" ;;
  esac
done
[[ -n "$selected_ref" && "$selected_ref" != -* ]] || fail 'Pass --ref with the source revision to test.'
[[ "$repo_url" == https://github.com/* && "$repo_url" != *'@'* && "$repo_url" != *'?'* && "$repo_url" != *'#'* ]] || fail 'Use a public GitHub HTTPS repository URL without credentials.'
[[ $(uname -s) == Linux ]] || fail 'Run this acceptance installer inside Ubuntu WSL2.'
[[ $(id -u) != 0 ]] || fail 'Run as the new regular Linux user, not root.'
[[ -z ${AGENTAUS_API_KEY+x} ]] || fail 'Install without an API key; provide the key separately when starting the controller.'
kernel=$(cat /proc/sys/kernel/osrelease)
[[ "$kernel" == *microsoft-standard-WSL2* ]] || fail "A real WSL2 kernel is required; observed: $kernel"
[[ "$HOME" == /home/* && "$HOME" != *$'\n'* ]] || fail 'Use a regular Linux home directory under /home, outside Windows drive mounts.'

checkout="$HOME/code/agentau-workbench"
workspace="$HOME/code/sample-project"
evidence="$HOME/code/agentau-acceptance-evidence"
result_file="$HOME/code/agentau-wsl2-install-result.json"
environment_file="$HOME/code/agentau-wsl2.env"
for target in "$checkout" "$workspace" "$evidence" "$result_file" "$environment_file"; do
  [[ ! -e "$target" && ! -L "$target" ]] || fail "Fresh acceptance destination already exists: $target"
done

case $(uname -m) in
  x86_64)
    node_arch=x64; lima_arch=x86_64; qemu_package=qemu-system-x86; qemu_binary=qemu-system-x86_64; firmware_package=ovmf
    node_sha256=061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2
    lima_sha256=b391ac7fcac2b2a5a1628107756463188ded4d18d3104a40a66a8bb6fec01bcb ;;
  aarch64)
    node_arch=arm64; lima_arch=aarch64; qemu_package=qemu-system-arm; qemu_binary=qemu-system-aarch64; firmware_package=qemu-efi-aarch64
    node_sha256=261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8
    lima_sha256=fbcf4d127936666aa2cf6013b663c250431f2a59394757b404070f8d6a160e10 ;;
  *) fail 'Only x86-64 and ARM64 WSL2 hosts are supported.' ;;
esac

missing=()
for executable in git python3 ssh rsync lsof curl tar sha256sum "$qemu_binary" qemu-img; do
  command -v "$executable" >/dev/null 2>&1 || missing+=("$executable")
done
if ((${#missing[@]})); then
  command -v sudo >/dev/null 2>&1 || fail "Install README prerequisites as administrator first; missing: ${missing[*]}"
  sudo -n apt-get update
  sudo -n apt-get install -y git python3 openssh-client rsync lsof "$qemu_package" qemu-utils curl ca-certificates "$firmware_package"
fi
for executable in git python3 ssh rsync lsof curl tar sha256sum "$qemu_binary" qemu-img; do
  command -v "$executable" >/dev/null 2>&1 || fail "Prerequisite unavailable after installation: $executable"
done
if [[ -e /dev/kvm && (! -r /dev/kvm || ! -w /dev/kvm) ]]; then
  fail 'This regular user cannot access /dev/kvm. Add it to the kvm group as administrator, then start a new WSL user process before retrying.'
fi

node_version=24.22.3
lima_version=2.2.1
node_archive="node-v${node_version}-linux-${node_arch}.tar.gz"
lima_archive="lima-${lima_version}-Linux-${lima_arch}.tar.gz"
node_root="$HOME/.local/opt/node-v${node_version}-linux-${node_arch}"
for target in "$node_root" "$HOME/.local/bin/node" "$HOME/.local/bin/npm" "$HOME/.local/bin/npx" "$HOME/.local/bin/limactl"; do
  [[ ! -e "$target" && ! -L "$target" ]] || fail "Fresh tool destination already exists: $target"
done
mkdir -p "$HOME/.local/bin" "$HOME/.local/opt" "$HOME/code" "$evidence"
download_dir=$(mktemp -d)
trap 'rm -rf -- "$download_dir"' EXIT
curl --fail --silent --show-error --location --retry 3 "https://nodejs.org/dist/v${node_version}/${node_archive}" -o "$download_dir/$node_archive"
curl --fail --silent --show-error --location --retry 3 "https://github.com/lima-vm/lima/releases/download/v${lima_version}/${lima_archive}" -o "$download_dir/$lima_archive"
printf '%s  %s\n' "$node_sha256" "$download_dir/$node_archive" | sha256sum --check --strict -
printf '%s  %s\n' "$lima_sha256" "$download_dir/$lima_archive" | sha256sum --check --strict -
tar --no-same-owner -xzf "$download_dir/$node_archive" -C "$HOME/.local/opt"
tar --no-same-owner -xzf "$download_dir/$lima_archive" -C "$HOME/.local"
ln -s "$node_root/bin/node" "$HOME/.local/bin/node"
ln -s "$node_root/bin/npm" "$HOME/.local/bin/npm"
ln -s "$node_root/bin/npx" "$HOME/.local/bin/npx"
export PATH="$HOME/.local/bin:$PATH"
export AGENTAU_LIMACTL="$HOME/.local/bin/limactl"
node --version
npm --version
limactl --version
printf 'WSL kernel: %s\nRegular user: %s\n' "$kernel" "$(id)"

git clone --no-checkout -- "$repo_url" "$checkout"
git -C "$checkout" checkout --detach "$selected_ref"
source_revision=$(git -C "$checkout" rev-parse HEAD)
if [[ "$selected_ref" =~ ^[0-9a-f]{40}$ && "$source_revision" != "$selected_ref" ]]; then
  fail 'The cloned source does not match the requested commit.'
fi
mkdir "$workspace"
cat >"$workspace/calculator.mjs" <<'EOF'
export function add(a, b) {
  return a + b;
}
EOF
cat >"$workspace/calculator.test.mjs" <<'EOF'
import test from 'node:test';
import assert from 'node:assert/strict';
import { add } from './calculator.mjs';

test('adds positive numbers', () => assert.equal(add(2, 3), 5));
test('adds negative numbers', () => assert.equal(add(-2, -3), -5));
test('adds zero', () => assert.equal(add(0, 0), 0));
EOF
cat >"$workspace/package.json" <<'EOF'
{
  "name": "agentau-wsl2-acceptance-project",
  "private": true,
  "type": "module",
  "scripts": { "test": "node --test calculator.test.mjs" }
}
EOF
git -C "$workspace" init --initial-branch=main
git -C "$workspace" config user.name 'AgentAU Acceptance'
git -C "$workspace" config user.email 'acceptance@example.invalid'
git -C "$workspace" add calculator.mjs calculator.test.mjs package.json
git -C "$workspace" commit -m 'Seed numeric calculator acceptance project'
(cd "$workspace" && npm test) | tee "$evidence/baseline-tests.log"

cd "$checkout"
npm run doctor | tee "$evidence/doctor.log"
npm run setup -- --workspace "$workspace" --id w2 --desktop --port 18820 | tee "$evidence/setup.log"
node --input-type=module - "$checkout" "$workspace" "$result_file" "$source_revision" "$kernel" <<'EOF'
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const [sourceRoot, workspace, resultFile, sourceRevision, kernel] = process.argv.slice(2);
const { resolveStartupProject } = await import(pathToFileURL(path.join(sourceRoot, 'project-startup.mjs')));
const profileFile = path.join(sourceRoot, '.local/profiles/w2.json');
const activation = resolveStartupProject({ sourceRoot, environment: { AGENTAU_PROFILE: profileFile } });
assert.equal(activation.profile.project.id, 'w2');
assert.equal(activation.profile.paths.workspace, workspace);
assert.equal(activation.profile.runner.instance, 'agentau-w2');
assert.equal(activation.driver.ownerAttested, true);
assert.equal(activation.driver.dedicated, true);
assert.equal(activation.driver.guestUID, 501);
assert.equal(activation.coreInstallation.mode, 'portable-desktop');
for (const file of [profileFile, path.join(sourceRoot, '.local/core-installation.json'), path.join(activation.profile.paths.stateRoot, 'project-binding.json')]) {
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && !stat.isSymbolicLink());
  assert.equal(stat.uid, process.getuid());
  assert.equal(stat.mode & 0o077, 0);
}
const result = {
  status: 'installed-and-bound', sourceRevision, kernel, uid: process.getuid(), sourceRoot, workspace,
  profileFile, stateRoot: activation.profile.paths.stateRoot, instance: activation.profile.runner.instance,
  profileSHA256: activation.profileSHA256, bindingSHA256: activation.bindingSHA256,
  driverEvidenceSHA256: activation.driver.evidenceSHA256, coreMode: activation.coreInstallation.mode,
  ports: { ui: 18820, gateway: 18821, preview: 18920 }, providerCalled: false,
};
fs.writeFileSync(resultFile, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify(result, null, 2));
EOF
{
  printf 'export PATH=%q:"$PATH"\n' "$HOME/.local/bin"
  printf 'export AGENTAU_LIMACTL=%q\n' "$AGENTAU_LIMACTL"
  printf 'export AGENTAU_ACCEPTANCE_REPO=%q\n' "$checkout"
  printf 'export AGENTAU_ACCEPTANCE_WORKSPACE=%q\n' "$workspace"
  printf 'export AGENTAU_ACCEPTANCE_PROFILE=%q\n' "$checkout/.local/profiles/w2.json"
  printf 'export AGENTAU_ACCEPTANCE_EVIDENCE=%q\n' "$evidence"
} >"$environment_file"
printf 'Installation result: %s\nEnvironment for later WSL processes: %s\n' "$result_file" "$environment_file"
