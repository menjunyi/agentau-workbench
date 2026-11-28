# Windows WSL2 deployment acceptance

Requested on 2026-11-28. This acceptance extends the native Windows fixture to the complete documented installation path.

Expected results:

1. A real WSL2 kernel executes Ubuntu under Windows; WSL1 does not qualify.
2. A regular Linux user follows the README prerequisites and clones a clean checkout inside its Linux home.
3. Setup provisions and binds the dedicated Lima QEMU VM, then starts the workbench using a privately supplied provider key.
4. The normal browser interface submits a code modification, runs its checks in the dedicated VM, and retains the result after reload.
5. The session enables desktop control, observes the native Windows fixture, types into it and clicks its button through the WSL-to-Windows transport. Actual resulting text and button state must match.
6. Temporary processes and the disposable VM are stopped after evidence capture. Stop/revocation contract tests remain separate from the model-driven fixture flow.

The environment probe runs without credentials. Native desktop fixture success from the earlier release remains separate from this full-route acceptance. Results will be added after execution.

## Verified installation checkpoint

[Run 46136731092](https://github.com/menjunyi/agentau-workbench/actions/runs/46136731092), application source `d96561d9e520e19abb44843fa10961e10871b873`, installed under a new regular WSL user (UID 1000) on Windows Server 2025. The actual kernel was `6.18.58.1-microsoft-standard-WSL2`, Ubuntu 24.04, Node 24.22.3, Lima 2.2.1 and functioning nested KVM. VM provisioning, root-marker attestation, project binding and controller startup all passed. The startup metadata excluded the provider key.

Through headful Edge's visible controls, the real provider modified the calculator module and test file, then ran seven tests in the dedicated VM: 7 passed, 0 failed. The initial browser checker misread a formatted TAP result as JSON and stopped before the desktop task; this was corrected to open the normal raw-result details control. Full desktop and final acceptance remain pending the next complete run.
