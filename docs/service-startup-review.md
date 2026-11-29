# Independent service startup and recovery review

Date: 28 November 2026, Australia/Sydney. Scope: preparation code only. No LaunchAgent was installed, stopped or started by this review. No VM, product code, application data or permission window was changed.

## Executed checks

The latest focused review run passed 31 tests:

| Area | Count | Evidence |
| --- | ---: | --- |
| Bootstrap | 7 | `tests/bootstrap-startup-review.test.mjs` |
| Private launcher deployment preparation | 4 | `tests/deployment-stage-review.test.mjs` |
| Permission-window recovery | 4 | `tests/permissions-recovery-review.test.mjs` |
| Service patching, identity and recovery | 12 | `tests/service-install-review.test.mjs` |
| Maintenance HTTP boundary and UTF-8 input | 4 | `tests/maintenance-gate-review.test.mjs` |

Bootstrap tests use fake SSM clients, fake credentials and mocked Lima/exec calls. They check that an already running VM is left running, only the existing `agentau-only` instance is started, missing/transient/failed startup stops, and the key is passed through a file descriptor without entering the replacement process environment or arguments. They make no AWS or model request.

Private-launcher fixtures check that staging leaves an existing active deployment untouched, copies the canonical bootstrap byte for byte, filters the lookup reference to its four allowed nonsecret fields, and writes mode-0600 candidates in a mode-0700 directory. An unchanged stage must first pass inspection; changes to the canonical bootstrap, candidate bootstrap or candidate reference must then block installation. The deployed-launcher bootstrap still executes the canonical Node server. Recovery tests cover both deleting a newly added deployment and restoring a previous deployment, then using the canonical temporary bootstrap with obsolete deployment-reference environment overrides removed.

Permission tests replace process lookup calls with fixtures. They check persistence after receipt-file cleanup, recovery of an existing helper, removal of an old receipt when a different helper opens, and rejection of unrelated processes and output paths. Any application-launch attempt fails the fixture. No macOS permission is requested or granted.

Service fixtures import the actual Python helpers. They check preservation of service extension fields and unrelated registry data, narrow and idempotent icon changes, exact working-directory identity, private snapshots that preserve external symlinks without following them, and mode-0600 atomic writes. Recovery checks cover repeated recovery without a second bootstrap, failed bootout leaving the installed plist intact, rejection of damaged snapshots, and refusal to stop a live listener when its idle state cannot be read. All launchctl, process and network operations in these recovery fixtures are mocked.

The HTTP tests start the actual workbench server on a temporary random loopback port pair with an empty temporary HOME, workspace and private state. Provider requests are replaced by a local stub; process execution is blocked. The tests send a partial chat body, lock maintenance, then finish the body and verify rejection without a saved user task or model request. They also verify gateway in-flight accounting, the interval between Stop and final cleanup, and preservation of a Chinese/emoji task split inside UTF-8 characters across three actual HTTP chunks. The temporary servers are terminated after each fixture.

## Repairs confirmed during review

- The release manifest now includes native helper artifacts and signature identity, plus Node/Python versions. Installation rechecks these dependencies.
- State responses now include the persisted permission-window receipt.
- Registry changes merge an existing service entry rather than replacing its extra fields.
- Listener working directories are matched as exact paths.
- Cutover records a private journal. Recovery checks bootout success, verifies backup hashes, tracks a fallback process identity, and verifies both listener health and the saved session event prefix before reporting success.
- Maintenance rejects requests that were still reading a body when the gate locked. It also rejects a cutover while an aborted model session still owns its runtime controller.
- An unreadable health endpoint with a live or uncertain listener now blocks recovery. Only the absence of both listeners permits the failed-startup path to continue.

## Still requiring actual acceptance

The first actual LaunchAgent attempt could not read `Documents/.../harness/bootstrap.py` and failed with `Errno 1: Operation not permitted`. Independent readback confirmed recovery to the temporary server, unchanged session event hashes, the original tunnel, a readable mirror homepage, unchanged registries/icons, and removal of that label/plist. No OS permission was changed. The revised private-launcher path is prepared and has not yet passed its actual cutover.

These fixtures do not establish non-interactive AWS credential access through the revised launcher, login/reboot behavior, VM/tunnel/application startup, native permission approval, or service-directory/UI acceptance. Refresh the stage after source changes. After the coordinated cutover, independently check the LaunchAgent PID, both listener PIDs, health release, persisted session event prefix, narrow registry/icon changes and normal UI entry. The VM application and authoritative data must survive the workbench restart. Maintain the guest application startup unit through the Agentaus operating workflow.
