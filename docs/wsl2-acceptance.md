# Windows WSL2 deployment acceptance

Requested on 2026-11-28. This acceptance extends the native Windows fixture to the complete documented installation path.

Expected results:

1. A real WSL2 kernel executes Ubuntu under Windows; WSL1 does not qualify.
2. A regular Linux user follows the README prerequisites and clones a clean checkout inside its Linux home.
3. Setup provisions and binds the dedicated Lima QEMU VM, then starts the workbench using a privately supplied provider key.
4. The normal browser interface submits a code modification, runs its checks in the dedicated VM, and retains the result after reload.
5. The session enables desktop control, observes the native Windows fixture, types into it and clicks its button through the WSL-to-Windows transport. Actual resulting text and button state must match.
6. Stop revokes future input. Temporary processes and the disposable VM are stopped after evidence capture.

The environment probe runs without credentials. Native desktop fixture success from the earlier release remains separate from this full-route acceptance. Results will be added after execution.
