# Windows WSL2 deployment acceptance

Passed on 2026-11-28 in [run 46140373472](https://github.com/menjunyi/agentau-workbench/actions/runs/46140373472), tested source `19d5f63ba16e1d13212bbc65aec725d3f079359c`. The complete route ran on a Windows Server 2025 x64 hosted machine, with Ubuntu WSL2 hosting the controller and a separate Lima QEMU VM executing project commands.

The [wsl2-environment artifact](https://github.com/menjunyi/agentau-workbench/actions/runs/46140373472/artifacts/15261916885) contains the receipts, visible conversation, screenshots and operation recording named below. The ignored local review copy is `.local/wsl2/full-final/wsl2-environment/`; these runtime artifacts are not part of the distributed source.

Expected results:

1. A real WSL2 kernel executes Ubuntu under Windows; WSL1 does not qualify.
2. A regular Linux user follows the README prerequisites and clones a clean checkout inside its Linux home.
3. Setup provisions and binds the dedicated Lima QEMU VM, then starts the workbench using a privately supplied provider key.
4. The normal browser interface submits a code modification, runs its checks in the dedicated VM, and retains the result after reload.
5. The session enables desktop control, observes the native Windows fixture, types into it and clicks its button through the WSL-to-Windows transport. Actual resulting text and button state must match.
6. Temporary processes and the disposable VM are stopped after evidence capture. Stop/revocation contract tests remain separate from the model-driven fixture flow.

The environment probe and installation use no provider credential. The full browser task uses a privately supplied real Agentaus key. The source/native-fixture workflow remains a separate credential-free check.

## Verified full route

| Check | Actual result | Artifact path |
| --- | --- | --- |
| Windows and WSL2 | Windows Server 2025 build 26100; Ubuntu 24.04; kernel `6.18.58.1-microsoft-standard-WSL2` | `windows.json`, `ubuntu.txt`, `uname.txt` |
| Fresh regular-user installation | UID 1000, Node 24.22.3, Lima 2.2.1 and functioning nested KVM; dedicated VM provisioning, root-owned marker attestation and project binding passed | `installation.json`, `setup.txt`, `linux-user.txt` |
| Private startup | Controller started for the selected project; startup metadata excluded the provider key | `controller-start.json` |
| Normal browser code task | Real provider preserved numeric addition, added `TypeError` validation and tests, and ran eight passing tests in the dedicated VM | `ui/coding-visible-conversation.txt`, `independent-code-check.txt` |
| Saved result and reload | The normal project-file viewer reopened the changed source; code and session results persisted after browser reload | `ui/ui-result.json`, `ui/model-created-code-visible.txt`, `ui/03-code-file-browser.png`, `ui/04-code-reloaded-browser.png` |
| Independent behavior check | Eight numeric cases and nine invalid values for each operand passed: 26 cases, without relying on the model's test file. Verification ran as UID 501 inside the dedicated Linux VM, kernel `7.0.0-34-generic` | `held-out-vm-check.json` |
| Native Windows desktop task | Explicit session opt-in, three accepted image analyses, submitted typing and clicking, exact native text/button readback, and persistence after browser reload passed | `ui/ui-result.json`, `ui/desktop-visible-conversation.txt`, `ui/07-model-desktop-result.png`, `ui/09-desktop-reloaded-browser.png` |
| Cleanup | Controller stop, VM stop and WSL distribution termination each returned exit code 0 | `cleanup.json`, `controller-stop.json`, `distributions-final.txt`, `result.json` |

The final delivered host source and independently tested VM source share SHA-256 `26885689da7a396bde0cce98cd152331f37acc1102e0eb53cd60f6e393e646ed`. The captured project-file viewer text includes a path header before the source body. Removing that header at the first blank line, normalizing CRLF and restoring the source's final newline yields the same hash. `ui/ui-result.json` separately records the whole viewer-text hash, including its header.

Desktop observation required recovery: four of seven `computer_observe` attempts returned `image_analysis_invalid` and granted no input authority. Three accepted image analyses supported exactly two successful submitted actions, `type` and `click`. The desktop session made no shell calls. Independent Win32 readback verified text `AgentAU WSL2 acceptance feb78e9eff90` and title `AgentAU fixture clicked feb78e9eff90`; the final screenshot shows the typed result. This completed route does not establish reliable provider analysis on every attempt or compatibility with arbitrary applications.

## Operation recording

The artifact includes `ui/windows-wsl2-operation.mp4`: H.264, 1024×768, 334 frames at 2 fps, duration 167 seconds. Full-file decoding passed. SHA-256: `c85bf5c0ce5758c76d9df11a7cb0eba49dbac57f737ead7caa704db6b6de8140`. Interactive browser playback was reviewed continuously from 0 to 167 seconds and ended without a media error. The entry screen, code result, typed field, clicked fixture title and final result were visually reviewed. The private review receipt is `.local/wsl2/full-final/playback-review.json`.

## Scope and limits

This is real Windows Server 2025 x64 and WSL2 acceptance on a hosted machine. Physical Windows 11 deployment, Intel Mac deployment and Linux ARM64 deployment remain unverified. Linux Wayland input, multiple active monitors, locked/UAC secure desktops and inaccessible controls remain outside the documented desktop path. The tested host used KVM; slower software-only TCG execution was not tested by this run. Browser reload persistence does not add controller-restart, compaction or recovery acceptance. Stop/revocation contract checks remain separate from this model-driven fixture flow.

## Earlier installation checkpoint

[Run 46136731092](https://github.com/menjunyi/agentau-workbench/actions/runs/46136731092), application source `d96561d9e520e19abb44843fa10961e10871b873`, installed under a new regular WSL user (UID 1000) on Windows Server 2025. The actual kernel was `6.18.58.1-microsoft-standard-WSL2`, Ubuntu 24.04, Node 24.22.3, Lima 2.2.1 and functioning nested KVM. VM provisioning, root-marker attestation, project binding and controller startup all passed. The startup metadata excluded the provider key.

Through headful Edge's visible controls, the real provider modified the calculator module and test file, then ran seven tests in the dedicated VM: 7 passed, 0 failed. That run stopped before the desktop task because the browser checker misread a formatted TAP result as JSON. The passing full-route run above supplies its own installation, code, desktop, independent-check and cleanup evidence.
