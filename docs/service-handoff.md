# Persistent local service handoff

The user LaunchAgent is now installed as release `0.1.0-10d8de1d7788`. The earlier private-launcher release passed ordinary process-exit recovery. Login and host-reboot behavior remain untested. `python3 scripts/service-stage.py --stage` prepares a new candidate without changing the active deployment, registry, route, VM or permission.

## Actual cutover attempt and recovery

On 28 November 2026 at 05:24 Sydney, release candidate `0.1.0-86b6847d663a` was installed as the user LaunchAgent. Python could not open the canonical bootstrap under Documents: `Errno 1 Operation not permitted`. Seven launch attempts recorded the same failure. The health gate correctly prevented any registry/icon update. Recovery booted out only this label, removed its plist and restored the upgraded temporary bootstrap at PID 33718. The private journal is `.runtime/service-backups/20261128-052410/cutover.json`.

Independent readback confirmed both workbench ports healthy; all 3556 saved events had their original SHA-256; 729 requests, step budget 10, disabled computer control and the four-false permission receipt were unchanged. The original dedicated tunnel and mirror page survived. Both registries and both dashboard files matched their exact original hashes. The operator then verified C's saved information and prior replies through the normal mirror UI and generated a new reply, r29. This is a successful recovery, not acceptance of persistent startup.

A separate temporary LaunchAgent probe performed no permission changes. The existing Node executable could read the canonical source and requirement index and write/read/remove a neutral `.agentau` workspace fixture. The Python executable was denied those same Documents paths. The selected deployment therefore contains only a byte-identical private Python launcher and a four-field nonsecret SSM reference under `~/.local/share/agentau-workbench/`. Node continues to execute the canonical GitHub `server.mjs`. The manifest tracks canonical and deployed launcher hashes; the deployed copy is not an editable second source of truth.

At 05:34 Sydney the revised private-launcher deployment succeeded. Release `0.1.0-9cd03a779802` initially ran as PID 38938; both listener PIDs, health PIDs and the LaunchAgent PID agreed. All 3556 saved events retained their exact hash before the installer added the single workbench entry, ignored gateway port and matching icon to both service directories. The private snapshot and result are in `.runtime/service-backups/20261128-053411/`. A controlled SIGTERM to that owned process caused KeepAlive to start PID 39208 with the same release, session events, settings and usage; it resumed no model task. The VM was not restarted during this check. Independent post-cutover readback and the operator's normal workbench/application checks are recorded separately as they complete.

Independent readback then verified the installed release, double-port/LaunchAgent identity, private file modes, canonical/deployed hashes, filtered reference, complete saved event prefix and narrowly changed registry/icons. It also verified the new dedicated tunnel, unchanged VM database hash, no host mounts/sudo and blocked control/production/external destinations. The unrelated postiz VM remained running with its original resources. This cleared the operator to resume; ordinary mirror startup and application checks follow through the workbench UI.

At 06:26 Sydney, the critical task-contract update used a separate three-file transaction and snapshot `.runtime/performance-updates/20261128-062634-85b320df/` (the directory name is historical; no performance UI changes were included). Release `0.1.0-d27ca888b826` ran as PID 63350. Independent readback matched all 25 manifest files and all three complete persisted sessions against the private pre-update archive, including messages, events, settings, usage and journals. The private launcher/reference were byte-identical; only the workbench registry entry's release changed and both icon maps were unchanged. The original guest application and tunnel retained their process identities. The operator could continue local document UI testing throughout because no application, VM or data restart was part of this update.

## Candidate

- Label: `com.junyi.agentau-workbench`.
- Interface: `http://127.0.0.1:8820`; dedicated Agentaus gateway: loopback `8821`.
- Health: `/healthz` on both listeners.
- Source: this repository's `harness/` directory, identified by a runtime-file SHA-256 manifest.
- Credentials: existing private SSM reference; bootstrap verifies the AWS account and passes the key through a private inherited pipe. No key is placed in the plist.
- State and logs: ignored, owner-only `.runtime/` directory.
- Startup: after user login. The service-only bootstrap flag starts only the existing `agentau-only` VM if it is Stopped; it never creates a VM or resumes a model task. Stop the workbench LaunchAgent before an intentional VM maintenance window to avoid an automatic restart race. `KeepAlive` restarts a failed workbench process. This does not establish pre-login availability.
- No new public or Tailscale route is planned. The service-directory entry uses the local URL and the same teal A mark as the header/favicon. Gateway port 8821 is recorded as a related internal port and excluded from duplicate discovery.

## Safe cutover

1. Coordinate a point when model turns are idle and the visible permission window is closed. Preserve all sessions, the VM application, authoritative VM data and the owned SSH tunnel. The development server must first load the current maintenance gate, gateway counter and persistent permission-window tracker. Source preparation alone does not update a running Node process.
2. Refresh the stage manifest. Verify source hashes, existing registry/dashboard hashes and the intended temporary listener's UID, command, workspace and start time before stopping it.
3. Run `python3 scripts/service-install.py` to inspect the four intended service-directory files without changes. At the agreed idle point, use its explicit `--apply` option. It checks both listener owners, exact working directory and process start time, idle sessions, no active gateway request and a closed permission window. It saves an owner-only private runtime snapshot and phase journal, then locks the maintenance gate to reject new tasks and new gateway calls before stopping the exact temporary process. It installs the owner-only plist and bootstraps only this label in the user's GUI domain.
4. Read back LaunchAgent status and the new process identity. The installer requires LaunchAgent PID, both listener PIDs and both health PIDs to agree with the staged release. It verifies every saved session event prefix by hash, as well as session identity. Independently verify normal workbench content, the selected persisted session, its output workspace and the existing mirror page.
5. Merge only the staged service entry, ignored internal port and this app's icon into the runtime and source registry/dashboard files. Preserve every unrelated field and icon. Read the service-directory API and review the rendered card.
6. Check the loaded JS/CSS/logo hashes against the manifest. Repeat affected normal-input checks after the cutover.
7. Boot out and bootstrap the workbench through this label and verify it returns with the same sessions while the VM application/data survive. Use `launchctl bootout gui/$(id -u)/com.junyi.agentau-workbench`, rather than only `launchctl stop`, for a planned maintenance shutdown: KeepAlive can immediately restart a merely stopped process. Record actual results and the installed release in the acceptance document and PRD.
8. Verify any login/reboot behavior that is actually tested. Do not restart the Mac merely to claim a test when that would disrupt unrelated work; label untested reboot behavior clearly.

The staged plist and `plan.json` remain private. The plan contains only a narrow registry patch and baseline hashes; it does not overwrite the full existing service registry. Any failure during actual startup must be resolved before claiming the entry remains available after the Codex task ends.

VM automatic startup, owned tunnel recovery and mirror application startup must be verified as separate components. The deployed launcher successfully recognizes an already running dedicated VM; startup from a stopped VM under launchd remains untested. Owned tunnel recovery passed after the actual VM-maintenance restart. The workbench never automatically resumes a model task after a process restart. A mirror startup unit, if needed, must be produced by Agentaus through the operating workflow rather than hand-written into the product by the harness builder.

## Recovery after a failed cutover

The installer keeps its journal, exact original service-directory files, candidate plist and private runtime archive in `.runtime/service-backups/<timestamp>/`. It does not restore or overwrite the running VM application's data. If startup or registration fails, the command reports the exact private backup path and an explicit `--recover <path>` invocation.

Recovery refuses active model/gateway work. It verifies the installed plist belongs to this cutover before booting out its own label; a bootout failure blocks removal and prevents a competing startup. It validates each backup hash and restores a service-directory file only if the current file matches this cutover's expected replacement. A separate edit is preserved for review. It returns to the same private temporary bootstrap, records PID and start time, and requires both health endpoints and the complete saved event prefixes before reporting recovery. Repeating recovery reuses an already owned temporary process. It never resumes a model task, changes another service label, reopens the native permission window or restores stale VM data.

Fixture tests cover narrowly merged registry fields, icon preservation, exact working-directory checks, private snapshots that do not follow symlinks, owner-only atomic files, repeated recovery, failed bootout and damaged-backup refusal. They are mocked checks; actual LaunchAgent cutover/recovery remains unverified until the coordinated maintenance window.


## Incremental history update, 07:08 Sydney

After the operator's explicit idle handoff, the reviewed four-file transaction installed release `0.1.0-5320b9cce04d` as Node PID 83476. Snapshot: `.runtime/performance-updates/20261128-070809-74922f4d/`. Only server.mjs, event-pages.mjs, public/app.js and public/index.html were promoted. The critical runtime/model/compaction files retained their exact d27 hashes. Both localhost listeners and the loaded label agreed with the new release.

Independent readback matched all 26 manifest files and all three complete session files byte for byte against the pre-update archive (3583 / 864 / 1182 events), including usage, settings, journals and computer-control state. Only this service's release changed in the two registries; icons, private bootstrap and credential reference were unchanged. The VM application, SSH tunnel and all 18 authoritative data-file hashes remained unchanged. Pagination, older history, empty deltas, invalid-cursor recovery and framing headers passed. No model task was sent by the installer or auditor.

Actual localhost response bodies were 4,791,247 bytes for legacy full state, 268,347 for the M03 latest 100 events and 190,964 for an empty newer-event response. The empty response still contains common process metadata. These are HTTP payload observations, not a browser rendering/latency benchmark. Normal UI acceptance is a separate operator check.

The first default regression run reported 49/55 because six older browser fixtures lacked URLSearchParams and accepted only query-free state requests. The fixture now uses the real paged event/summary contract and numeric event IDs; its original six semantic assertions are unchanged. The subsequent default run passed 55/55, with an additional 12 incremental-client cases passed. The initial failure is retained in feedback and private evidence. No served source was changed by this fixture repair.

The four-file publisher's recovery path preflights saved hashes before stopping anything, locks new submissions on a healthy listener, rechecks the gate and idle state, restores only this transaction's files, regenerates derived staging and verifies the old release/events. Unknown live health, foreign edits or damaged backups stop recovery for review. It never restores stale VM data. The historical initial-install recovery path above remains separate.


Normal operator UI acceptance after this update passed: three old sessions, explicitly loaded older real events, restored M03 settings and selection, and a three-line Chinese/English draft through polling/append/refresh. The operator resumed the next storage task. No additional maintenance is permitted during that active task without another agreed idle handoff.


## Versioned workspace tools update, 07:36 Sydney

After the root/operator idle handoff, the frozen seven-file update installed release `0.1.0-10d8de1d7788`, Node PID 99536, with snapshot `.runtime/performance-updates/20261128-073653-1fed9378/`. It adds inventory, SHA-guarded line editing, bounded text reads and a shared writer/synchronization queue; the runner's only change excludes special/device files from rsync. No runtime/model/compaction or performance UI file changed. The current active source manifest contains 31 files.

The builder's post-install readback matched all 31 files and the seven reviewed hashes. All three full event histories, usage, settings and control state stayed unchanged; the application remained guest Node 5017 in its original process group/start identity, with owned process 822fc951, tunnel 37952 and all 20 current data-file hashes unchanged. The fresh pre-update snapshot includes the legitimate ninth material; it was not compared against or restored from an older 18-file snapshot. Existing pagination/framing protection remained intact. Actual post-install default tests passed 55/55.

Independent readback and normal operator use of the new tools are tracked separately. The update does not resume a model task, alter VM provisioning/firewall, restart the application, restore data or request desktop permissions.


Independent post-update readback passed: all 31 files and the seven reviewed hashes; three complete session files byte for byte against the archive (3583 / 1125 / 1182 events) with requests 734 / 224 / 246 unchanged; four permission flags still false; only the own service release changed in both registries; private launcher/reference and icon maps unchanged. Fresh app/tunnel/socket identity and 20/20 data hashes were preserved. Host/Origin/gateway-control rejection and guest network restrictions remained in place. Root can release normal operator work; actual environment/line-tool use remains a separate task observation.

## Command execution update, 09:13 Sydney

The coordinated idle transaction installed `0.1.0-3445933378c9` as Node PID48353. Private recovery snapshot: `.runtime/performance-updates/20261128-091335-4e019778/`; journal phase `updated`. The exact nine-file execution package adds per-job signal/content/TCP restrictions, protected supervision and exact process identity, inventory policy metadata and a fixed owned-preview status tool. It does not change runtime/model/compaction, frontend files, native helper or VM provisioning. The source manifest now contains37 files.

A separate owner-only host legacy-authority file binds the existing formal b4 process to its independently checked PID6348/startTicks994673/cwd/command/boot identity. It is included in a distinct hash-checked recovery group. The deployment did not stop or restart that process, the VM or tunnel37952, and never restored application data. All22 fresh data hashes, both agentau-only/postiz configuration hashes, five complete durable session files and their event/usage/settings/skill state matched before/after. All37 source hashes and the preserved source set matched; installed default checks passed55/55. Independent readback and normal operator use remain separate gates.

A future recovery uses the reviewed private publisher's `--recover` with this exact snapshot. It locks submissions before stopping its own label and refuses unrelated edits, damaged snapshots, uncertain live listeners and changed private authority. It does not roll back the VM's authoritative data. The documented pathname IPC and filesystem metadata limitations still apply; this update is not universal malicious-command isolation.

## Read-source context update, 09:53 Sydney

The coordinated idle transaction installed `0.1.0-6a46fa94ba06` as Node PID 69185. Snapshot: `.runtime/performance-updates/20261128-095324-4b9536df/`; phase `updated`. Four reviewed files change runtime read-context handling and add three helpers. The source manifest now contains 40 files; all 36 preserved files, including model, compaction, guard, tools and public UI, stayed exact. New-result serialization is bounded and valid JSON; the historical recovery serializer is unchanged.

Fresh baseline and independent readback preserved all six complete durable session files, their messages/events/journals/usage/settings/skills/computer state, all 52 mirror project files selected by the explicit source-snapshot scope (including the legitimate 53,345-byte app.js), all 22 authoritative data hashes, formal PID 6348/startTicks 994673, tunnel 37952, both VM configuration hashes, legacy authority, private launcher/reference, native helper and permission state. No idle source-cache migration occurred. Only this service's registry release changed. Installed default tests passed 55/55; independent readback passed 57 checks. Browser draft storage was not read or changed; ordinary UI confirmation remains distinct.

Normal operation later confirmed post-compaction source inclusion: prepared and response-confirmed receipts had the same request hash and five bounded cached snapshots. Subsequent source edits invalidated old versions as intended. This establishes the observed inclusion/version path, not fewer calls, provider understanding or complete model efficiency. The application and VM were never stopped by the update and no application data was restored.
