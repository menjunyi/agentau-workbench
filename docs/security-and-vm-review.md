# Independent harness security and recovery review

Date: 28 November 2026, Australia/Sydney. Reviewer: connector_audit subagent.

## Tested scope

Local fixture data only. No real provider key was inspected or printed. No external model completion was called. No mirror product source or data was edited by this reviewer. The existing postiz VM remained running with its original 4 CPU / 8 GiB configuration.

## Findings and implemented repairs

- Project skill symlinks could escape the workspace. A fixture demonstrated an external marker read through `load_skill`. File and skill realpath checks now reject it.
- Shell could reach the harness control listener. Gateway and control listeners were separated; fixture tests allow only the dedicated gateway address.
- Seatbelt network rules initially used unsupported numeric host syntax. A positive shell control caught the profile startup failure; localhost rules now start correctly.
- Interrupted tool groups could leave incomplete request history. Recovery helpers now preserve whole tool groups and create explicit results for completed, uncertain and cancelled calls.
- Manual compaction could race a new task and overwrite its transcript. It now holds the session control lock and can be cancelled without replacing the original transcript.
- A sandboxed process can still read another same-user Node process startup environment through numeric `kern.procargs2`, even after narrowing named sysctl permissions. This remains a known failure of the legacy host Seatbelt approach. The regression remains in the legacy security test; it must not be reported as fixed by Seatbelt.
- The provider key is now passed through an inherited pipe/file descriptor and closed after loading. A fake-key test confirmed correct import while numeric process-argument inspection could not find that key in startup arguments. This protects that key; it does not establish host process isolation.

## Dedicated VM

The `agentau-only` Lima instance uses 2 CPUs, 2 GiB RAM and a 20 GiB sparse disk. It runs Ubuntu aarch64, Node v22.22.1 and npm 9.2.0. It is in plain mode with no guest agent, host filesystem mounts or SSH agent forwarding. Its user is `agentau` (UID 501), without sudo. The automatic password file was removed, the account password locked and sudo explicitly denied. The readiness marker is root-owned and read-only.

Lima 2.2.1 requires plain mode when passwordless sudo is disabled. Plain mode removes configured mounts. The harness therefore uses a controlled code synchronization path, rather than mounting any host directory. Application data stays separately in `/home/agentau/.local/share/nexora-agentau/data`.

Root-provisioned nftables permits the fixed loopback gateway and preview ports, SSH replies and root DHCP only. Host gateway, UI and production addresses are not generally exposed to the VM. The gateway remains bound to host loopback; an explicit SSH reverse tunnel maps guest `127.0.0.1:8821` to host `127.0.0.1:8821`. A forward maps host `127.0.0.1:4328` to guest `127.0.0.1:4327` during cutover.

## Actual verification

- Active file/credential security tests: 4 passed. They cover file/skill symlink containment, fresh temporary writes, untrusted persisted log paths and inherited-FD credential loading.
- Recovery helper tests: 4 passed.
- Runtime tests with a mocked provider: 3 passed. They cover write/finish journaling, cancelling a pending model request, and manual compaction locking/cancellation. They make no network/model call and never execute shell against the product workspace.
- Dedicated VM tests: 2 passed with `AGENTAU_VM_TEST=1`. They verify no host mounts, host credentials or production tree; non-sudo user; read-only root marker; reachable tunneled Agentaus health endpoint; blocked host direct gateway/UI/production and external HTTPS TCP connections.
- A temporary in-memory guest HTTP fixture bound guest loopback 4327. Host loopback 4328 returned HTTP 200 and the exact fixture marker. The fixture was terminated and the guest port released before handing control to the builder.
- The inherited-FD fake-key test passed. The legacy numeric process-environment leak test still fails by design as a retained finding.

Product UI acceptance, full Nexora requirements coverage and operation recording belong to the operating agent and lead reviewer. These infrastructure checks do not establish those outcomes.

## Reproduction

Run pure fixtures from the harness directory:

```sh
node --test tests/active-security-review.test.mjs tests/recovery-review.test.mjs tests/runtime-integration-review.test.mjs
AGENTAU_VM_TEST=1 node --test tests/vm-isolation-review.test.mjs
```

The legacy host security suite (`tests/legacy-seatbelt-review.test.mjs`) must remain separately identified as a known failed boundary. The checked file hashes are recorded in `security-review-hashes.json`.

## Composer regression review

The operator reported that idle polling closed a settings selector and that an unsent multiline task had disappeared. Static review found a separate reproducible loss path: after a task submission, edits made while the acknowledgement was pending were cleared by its success callback. Switching the selected session before a failed refresh could also save the previous session's text under the new session.

The client now leaves the DOM untouched for an unchanged state, persists drafts under their actual session with revision IDs, clears only the acknowledged revision, and rejects older poll responses after a newer response has applied. An independent browser-free fixture in `tests/ui-draft-review.test.mjs` passed six checks: unchanged idle rendering, edits during acknowledgement, failed refresh after session creation, poll response ordering, failed chat acknowledgement, and accepted submission after switching sessions. The fixture runs the actual client source against fake DOM and HTTP objects. It never calls the real harness, submits a real prompt, or operates the shared desktop. Native selector focus still needs the operator's real UI check.

## Prepared local-tool maintenance

The canonical VM template now references a separate root provision script for local PDF/DOCX, ZIP, CJK rendering and media processing dependencies. This configuration has not been applied to the running instance. The maintenance entry refuses a running or unrelated VM and does not stop/start one. Four isolated mock tests passed for configuration staging safeguards, APT failure recovery, successful readiness publication and rollback-timer failure. The planned package archives total 166.4 MiB from cached metadata. Actual installation, root firewall validation and guest processing smoke checks remain pending. See [the maintenance procedure](vm-local-tools-maintenance.md) for the fixed package list, network controls and coordinated maintenance window.

## Primary references

- https://lima-vm.io/docs/config/sudo/
- https://lima-vm.io/docs/config/network/user/
- https://lima-vm.io/docs/config/port/
- https://raw.githubusercontent.com/lima-vm/lima/v2.2.1/pkg/limayaml/defaults.go
