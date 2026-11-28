# Windows WSL2 deployment acceptance

Latest full route passed on 2026-11-29 in [run 46159970275](https://github.com/menjunyi/agentau-workbench/actions/runs/46159970275), tested source `0233607934936472b98e9426fe1a80579a3a97a4`. The complete route ran on a Windows Server 2025 x64 hosted machine, with Ubuntu WSL2 hosting the controller and a separate Lima QEMU VM executing project commands.

The [wsl2-environment artifact](https://github.com/menjunyi/agentau-workbench/actions/runs/46159970275/artifacts/15269766504) contains the receipts, visible conversation, screenshots and operation recording named below. Runtime artifacts are not part of the distributed source.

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
| Normal browser code task | Real provider preserved numeric addition, added `TypeError` validation and tests, and ran six passing tests in the dedicated VM | `ui/coding-visible-conversation.txt`, `independent-code-check.txt` |
| Saved result and reload | The normal project-file viewer reopened the changed source; code and session results persisted after browser reload | `ui/ui-result.json`, `ui/model-created-code-visible.txt`, `ui/03-code-file-browser.png`, `ui/04-code-reloaded-browser.png` |
| Independent behavior check | Eight numeric cases and nine invalid values for each operand passed: 26 cases, without relying on the model's test file. Verification ran as UID 501 inside the dedicated Linux VM, kernel `7.0.0-34-generic` | `held-out-vm-check.json` |
| Native Windows desktop task | Explicit session opt-in, three accepted image analyses, submitted typing and clicking, exact native text/button readback, and persistence after browser reload passed | `ui/ui-result.json`, `ui/desktop-visible-conversation.txt`, `ui/07-model-desktop-result.png`, `ui/09-desktop-reloaded-browser.png` |
| Cleanup | Controller stop, VM stop and WSL distribution termination each returned exit code 0 | `cleanup.json`, `controller-stop.json`, `distributions-final.txt`, `result.json` |

The final delivered host source and independently tested VM source share SHA-256 `5a70e0b3080241d05cf04fb9b92edd075bc950559d22fde0e465deb6dd5b3e64`. The captured project-file viewer text includes a path header before the source body. Removing that header at the first blank line, normalizing CRLF and restoring the source's final newline yields the same hash. `ui/ui-result.json` separately records the whole viewer-text hash, including its header.

Three genuine image analyses passed with no rejected analysis in this run. Exactly two submitted actions formed the ordered receipt sequence `observe → type → observe → click → observe`. Independent Win32 readback verified text `Harness 测试成功 0fc346b45d71` and title `AgentAU fixture clicked 0fc346b45d71`. The direct-literal review resolved `text_ref` to SHA-256 `65981b55a792b4ec699b42fc2800aeb484625333385484908156d33c4a298a5a`, matching the actual text. Reload preserved session opt-in and the native field/button result. No desktop-session shell call was needed.

The UI viewer's whole-text SHA-256 is `f82a33080ef0618be79232bea71df017976a02eb3cb252d5bee5ad1781247c7c`; removing the path header and restoring the final source newline independently produced the delivered/VM hash above. `held-out-vm-check.json` records all 26 cases as passed with `modelTestsUsed: false`. The calculator tests ran inside the dedicated VM; the WSL host comparison used a fingerprint without executing the model-written module.

The empty-primary-reply retry branch was not observed in this successful run; its bounded behavior is covered by source regression tests. Provider screenshot interpretation and semantic text-span selection remain fallible.

## Operation recording

The artifact includes `ui/windows-wsl2-operation.mp4`: H.264, 1024×768, 368 frames at 2 fps, duration 184 seconds. SHA-256: `0774e11d69a67e8caddb7b08d66bc97ca59f1551bb43df4c1d0d6f0647f1b44e`. Independent full-file decoding returned exit code 0. Interactive browser playback ran continuously from 0 to 184 seconds at 2× speed, reached the ended state and reported no media error. The entry, delivered code, exact Chinese field, clicked title and final result were visually reviewed. Private review receipts retain playback and hash results.

## Scope and limits

This is real Windows Server 2025 x64 and WSL2 acceptance on a hosted machine. Physical Windows 11 deployment, Intel Mac deployment and Linux ARM64 deployment remain unverified. Linux Wayland input, multiple active monitors, locked/UAC secure desktops and inaccessible controls remain outside the documented desktop path. The tested host used KVM; slower software-only TCG execution was not tested by this run. Browser reload persistence does not add controller-restart, compaction or recovery acceptance. Stop/revocation contract checks remain separate from this model-driven fixture flow.

## Historical runs

The earlier complete [run 46140373472](https://github.com/menjunyi/agentau-workbench/actions/runs/46140373472) passed at `19d5f63ba16e1d13212bbc65aec725d3f079359c`: eight VM tests, 26 held-out cases, three accepted analyses and native text/button readback. Four invalid analyses were rejected among seven observation attempts. Its [artifact](https://github.com/menjunyi/agentau-workbench/actions/runs/46140373472/artifacts/15261916885) retains the separate 167-second recording and receipts.

Three subsequent repair attempts failed before the current pass: [46154169693](https://github.com/menjunyi/agentau-workbench/actions/runs/46154169693) lacked a genuine final observation; [46156044586](https://github.com/menjunyi/agentau-workbench/actions/runs/46156044586) stayed blocked after invalid post-click analyses; [46158346117](https://github.com/menjunyi/agentau-workbench/actions/runs/46158346117) had two valid analyses but an empty primary reply before final observation. Their final verification/held-out checks were incomplete; all cleanup results were zero. The [acceptance history](acceptance.md#provisional-feedback-repair-checks--2026-11-29) records the repairs and diagnostic limits.

## Earlier installation checkpoint

[Run 46136731092](https://github.com/menjunyi/agentau-workbench/actions/runs/46136731092), application source `d96561d9e520e19abb44843fa10961e10871b873`, installed under a new regular WSL user (UID 1000) on Windows Server 2025. The actual kernel was `6.18.58.1-microsoft-standard-WSL2`, Ubuntu 24.04, Node 24.22.3, Lima 2.2.1 and functioning nested KVM. VM provisioning, root-marker attestation, project binding and controller startup all passed. The startup metadata excluded the provider key.

Through headful Edge's visible controls, the real provider modified the calculator module and test file, then ran seven tests in the dedicated VM: 7 passed, 0 failed. That run stopped before the desktop task because the browser checker misread a formatted TAP result as JSON. The passing full-route run above supplies its own installation, code, desktop, independent-check and cleanup evidence.
