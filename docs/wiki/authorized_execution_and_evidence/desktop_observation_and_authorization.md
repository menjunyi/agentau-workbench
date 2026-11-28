# Desktop observation and authorization

Desktop control lets an explicitly enabled session inspect the primary display and submit bounded mouse or keyboard input to current accessibility targets. It is optional: coding tasks continue to use the project's dedicated Lima VM. This guide explains installation choices, permissions, the observation/action cycle, and the evidence needed to verify a desktop result.

Start with the [guide index](../index.md), [installation tutorial](../environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md), and [portable release design](../../portable-release-design.md). Source fingerprints and this documentation run's checks are in the [source snapshot](../source_snapshot.md#desktop-module-review).

## Choose an installation mode

| Mode | Host and requirements | What enables it |
| --- | --- | --- |
| `coding-only` | macOS or Linux; Windows controller inside Ubuntu WSL2 | Setup without `--desktop`; desktop tools are unavailable |
| `macos-native` | macOS, verified helper bundle, Screen Recording and Accessibility permissions | Setup with `--desktop` builds or verifies the native helper |
| `portable-desktop` | Linux X11 with AT-SPI, or Windows desktop bridged from Ubuntu WSL2 to Windows Python | Setup with `--desktop` selects the Python transport; runtime doctor must report availability |

Installation mode, OS permission, and session opt-in are separate gates. A permission receipt does not enable a session or prove successful capture/input. New sessions start with computer control off. `/api/state` reports the installation capability and permission-window state; `nativeVision.desktopAccepted` remains false rather than treating dependency checks as acceptance.

Windows setup and the controller run in Ubuntu WSL2, not native PowerShell. Keep the checkout, profiles and project on the WSL Linux filesystem for owner-only permissions. Linux/WSL2 coding uses Lima QEMU; macOS uses Lima VZ. Desktop input targets the interactive host desktop, while project shell commands stay in the isolated VM. There is no host-shell fallback.

## 1. Prepare setup and configuration

Run these commands from the Workbench checkout as your regular user. Install Node.js 22+, Lima and the required SSH, rsync and Python executables first, following the [host setup guide](../environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md#1-prepare-the-host).

```sh
npm run doctor
npm run setup -- --workspace /absolute/path/to/my-project --id desktop-demo --desktop --prepare-only
npm run setup -- --workspace /absolute/path/to/my-project --id desktop-demo --desktop
```

Replace the workspace placeholder with an existing repository outside the Workbench source/state roots. For coding-only use, omit `--desktop` from both setup commands. Choose the mode on first setup: the checkout-wide `.local/core-installation.json` must match existing contents. Setup refuses a silent mode change. For an existing installation, follow the separate [mode-change instructions](../../desktop.md); preserve project bindings and session state.

[`scripts/setup.mjs`](../../../scripts/setup.mjs) validates the host, workspace, project ID and ports, writes an owner-private profile/core locator, renders architecture-specific Lima configuration and selects the profile. `--prepare-only` still writes those files and can build the macOS helper; it returns before VM creation/start and binding. Full setup creates private state directories, checks new-instance ports, provisions/starts the VM and verifies its binding. `--resume` is only for an owner-controlled running partial installation whose root-owned marker passes attestation. It does not adopt an unrelated VM.

Defaults are UI port 8820, gateway 8821 and preview 8920; `--port P` selects P, P+1 and P+100. The profile lives at `.local/profiles/<id>.json`, state at `~/.local/share/agentau-workbench/p/<id>`, and the VM is `agentau-<id>`. See the [setup options](../environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md#setup-options-and-outputs) for the full command reference.

[`project-profile.mjs`](../../../project-profile.mjs) validates canonical paths, disjoint workspace/state/data/control roots, distinct configured ports and the Lima-only driver contract. The guest workspace must equal the host workspace path. Its rendered native contract uses the verified core helper, keeps receipts in project state and requires session opt-in; the profile cannot supply an arbitrary desktop executable. `assertResourceBindings` checks state/VM bindings, driver evidence and any tunnel/job authority against the same profile. The planned private authorization socket must fit the 100-byte limit, so use a short state path and project ID. Continue with the [profile and resource contract](../environment_provisioning_and_isolation/project_identity_binding_and_provisioning/project_profile_and_resource_contract.md) for field-level details.

```mermaid
flowchart TD
  A["Run setup as regular user"] --> B["Write private profile and selected mode"]
  B --> C{"Prepare only?"}
  C -->|Yes| D["Inspect generated configuration"]
  C -->|No| E["Provision or start dedicated Lima VM"]
  E --> F["Verify profile and VM binding"]
  F --> G["Start with own API key"]
  G --> H["Check desktop dependencies and permissions"]
  H --> I["Enable Desktop control for selected session"]
```

## 2. Start with your own API key

```sh
npm start
```

[`scripts/start.py`](../../../scripts/start.py) selects the prepared profile and invokes [`bootstrap.py`](../../../bootstrap.py). Bootstrap verifies the core locator and existing reservation, starts the selected VM when needed, then requires trusted activation/driver/binding verification before starting Node. It refuses a missing VM rather than creating one during launch.

At `Agentaus API key (input hidden):`, explicitly enter your own key. Bootstrap passes it through an inherited private pipe; Node reads and closes that descriptor and removes its key variables. An explicitly supplied `AGENTAUS_API_KEY` is also supported. No bundled key or AWS account is needed. The optional credential-reference path is separate from this first-run procedure. The launch path does not automatically load `.env`.

Open the printed loopback Workbench URL and select or create a session. Keep the UI and gateway on loopback. See [startup and private key entry](../environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md#3-startup-and-private-api-key-entry) for startup checks and [model transport](../runtime_and_reasoning/model_transport_and_diagnostics.md) for provider failures. Screen observation sends screenshot bytes to the configured Agentaus image-analysis service using this key.

## 3. Prepare the host desktop

### macOS native

Setup builds `.runtime/AgentAU Computer.app` when absent and verifies its bundle inventory and signature. This requires Swift and codesign tooling. Build/signature checks do not grant desktop access.

1. Start the Workbench and select the intended session.
2. Click **Desktop permissions** to open the helper's permission window.
3. Use its controls and macOS privacy settings to grant Screen Recording and Accessibility to the exact helper identity.
4. Complete or close the helper window and inspect the returned checks. If the Workbench says it is waiting, finish that window before requesting another one.
5. Enable **Desktop control** for the selected session, then request an observation.

[`permissions.mjs`](../../../permissions.mjs) records opening/closed state and private receipts. It verifies the helper command, PID and process start identity, and can rediscover a running permission window through `pgrep`/`ps`. An open window is a pending interaction; a closed window alone does not mean permissions were granted.

### Linux X11

Run the controller from a terminal in an unlocked X11 session with a working window manager, `DISPLAY`, AT-SPI accessibility bus and one active monitor. Wayland/headless sessions are refused. On Ubuntu/Debian:

```sh
sudo apt-get install python3-pyatspi python3-venv xdotool
python3 -m venv --system-site-packages desktop/.venv
desktop/.venv/bin/python -m pip install -r desktop/requirements.txt
node --input-type=module -e "import {inspectPortableDesktopCapability as doctor} from './portable-desktop.mjs'; console.log(JSON.stringify(doctor(),null,2))"
```

The adapter selects `desktop/.venv/bin/python3` when present. `--system-site-packages` exposes the system AT-SPI package, while pip supplies Pillow and mss from the dependency manifest. Resolve the reported dependency/session issue before restarting the controller, because configuration inspects capability at startup. Keep the target window entirely on the primary display. Controls must expose accessibility metadata. The [adapter guide](../../../desktop/README.md) covers graphical-session troubleshooting.

### Windows through Ubuntu WSL2

Install Windows Python with the `py` launcher. From Windows PowerShell, install dependencies using the actual distribution, username and checkout path:

```powershell
py -3 -m pip install -r "\\wsl.localhost\Ubuntu\home\YOUR_USER\agentau-workbench\desktop\requirements.txt"
```

Run the Node doctor command above from the WSL checkout. It detects WSL, resolves the helper with `/usr/bin/wslpath`, and calls Windows PowerShell at `/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe` to launch `py -3`. Windows interoperability and localhost forwarding to the short-lived WSL permit bridge must work. Running the Python helper directly with Linux `python3` checks Linux rather than the Windows route.

The implemented `desktop/windows_backend.py` uses Windows UI Automation, mss/Pillow screenshots and ordinary SendInput events. Its neutral native fixture passed at revision `fba4ee5` in [CI run 46152329365](https://github.com/menjunyi/agentau-workbench/actions/runs/46152329365), verifying targets, capture, typed-text readback, a button event, maximized-window observation and rejection of a window partly outside the primary display. The fixture reproduced invisible borders extending beyond the primary display in UIA/Win32 geometry while DWM visible bounds remained inside it. Windows now uses those DWM bounds in physical pixels for foreground-window proof. All accessibility targets must still fit inside both the visible window and the primary display; unavailable or invalid DWM geometry is refused. The [adapter checks](../../../desktop/README.md#checks-and-input-authorization) record the observed dimensions.

Use the same Windows user for the desktop helper and ordinary target applications. Locked/UAC secure desktops and inaccessible controls are outside the documented path. The latest [complete WSL2-to-Windows route](../../wsl2-acceptance.md) passed separately on Windows Server 2025 x64 at source `0233607`, including three genuine accepted model image analyses, exact source-reference Chinese typing, a click, independent native readback and reload persistence. No analysis was rejected in that run. Earlier failed attempts retain their own evidence; arbitrary application compatibility and physical Windows 11 deployment remain unverified.

Portable **Desktop permissions** returns check-only readiness. It neither opens the macOS permission UI nor grants permissions or enables the session automatically. `permissionWindowState` reports portable mode as closed, with any saved receipt.

## 4. Observe, act once, and verify

1. Bring a neutral target window fully onto the primary display. Keep secrets out of the screen capture.
2. Enable **Desktop control** in the selected session.
3. Ask the agent to observe the window and identify the intended control before changing it.
4. Review the observation summary and selected accessibility targets. A visual box without a selected OS target cannot authorize input.
5. Request one bounded action. For typing, the intended non-protected control must already have focus in the observation. A click to focus it requires another observation before typing.
6. Ask for another observation to verify the visible result. Repeat the cycle for each subsequent action.

For example: “Observe the neutral editor window, identify its focused text field, type `Desktop demo`, then observe again and report the visible result.” This is an example task, not acceptance evidence.

| Action | Extra argument beyond `action`, `observationID`, `targetID` | Constraint |
| --- | --- | --- |
| `click`, `double_click`, `move` | None | Current selected enabled, unprotected target |
| `drag` | `endTargetID` | Both targets selected from the same observation |
| `type` | Exactly one of `text_ref` or `text` | `text_ref` selects an admitted human source span; resolved text is nonempty and at most 4096 UTF-16 units; observed focus required |
| `key` | `key` | Bounded chord, at most 64 characters, no CR/LF; observed focus and backend-supported chord required |
| `scroll` | `amount` | Nonzero integer from -1000 to 1000 |

These are agent tool arguments, not settings a user must enter manually. Raw coordinates and caller-supplied accessibility paths are rejected. The controller derives target centers from native geometry; serialized authorization contains target provenance rather than an arbitrary coordinate API.

### Structured native-image response

[`buildImageAnalysisRequest`](../../../observation-contract.mjs) retains the `agentaus_image_analyse` native image feature and requires one strict `json_schema` response. Its seven required fields are `version`, `captureID`, `imageSHA256`, `displayID`, `summary`, `targets` and `visionCandidates`; every object is closed. Version and capture/image/display identity are exact enums. Selected target IDs are restricted to the supplied enabled, unprotected native targets, or an empty array when none are eligible. Text and array sizes and individual box components are bounded. The provider documents this wire option under [response_format](https://agentaus.com.au/eng/docs/developers/chat-completions-api#response_format).

The request explicitly requires fully visible image boxes with `x >= 0`, `y >= 0`, positive width/height, `x + width <= image.pixelWidth` and `y + height <= image.pixelHeight`. An uncertain box can be omitted; an empty `visionCandidates` array is valid. The response validator independently retains complete-box containment, exact identity, closed-field and unique eligible-target checks. It accepts no prose, Markdown wrapper or trailing text. A structured response can still be semantically wrong or fail geometry validation. Vision-only regions remain informational and never establish input authority.

The tools adapter forwards this request's `response_format` through the model transport's optional `responseFormat` argument. Ordinary coding calls omit it. A rejected response exposes only a fixed `analysisRejectionCode`, not provider text:

| Rejection code | Failed check |
| --- | --- |
| `request_context_invalid`, `request_expired` | Matching live observation request or freshness |
| `response_envelope_invalid` | One complete assistant choice, finish reason `stop`, no returned tool call |
| `response_json_invalid`, `response_schema_invalid` | One bounded JSON object, unique keys and closed fields |
| `capture_identity_mismatch` | Exact version, capture ID, image digest and display ID |
| `target_selection_invalid` | Unique, observed, enabled and unprotected native target IDs |
| `vision_geometry_invalid` | Valid nonempty boxes wholly inside the image |

`image_analysis_invalid` is separate from transport failure, `observation_acceptance_invalid` and `desktop_verification_record_unavailable`. Any failure invalidates the observation lease. The [sanitized image probe receipt](../../evidence/desktop-image-format-review-20261129.json) and [provisional acceptance record](../../acceptance.md#provisional-feedback-repair-checks--2026-11-29) distinguish format diagnostics from live observation acceptance and native input.

### Direct human-literal text

Before capture, [`desktop-text-contract.mjs`](../../../desktop-text-contract.mjs) asks the configured Agentaus provider to classify the current human text-entry task. This review receives verified controller-recorded human events, without assistant plans, screen contents or tool output. It returns only a scope and integer source-event/UTF-16 span positions. The controller verifies the source hash, redaction status, available source index and complete Unicode boundaries, then copies the selected source itself. It preserves the admitted characters, spaces and line endings without asking the model to regenerate them.

For `direct_literal`, the observation's `textInputReview.literalTextRefs` exposes opaque IDs with source/hash/span metadata. The agent should send `computer_action` with `action: "type"` and the chosen `text_ref`; the controller replaces that ref with the exact source text before planning and issuing native authorization. An explicit `text` remains supported only when it equals a complete admitted literal. Supplying both fields, an unknown/stale ref or a changed literal is refused and invalidates the current observation. Refs are bound to the session, current run and human-context fingerprint. Direct-literal mode also refuses printable spelling and paste shortcuts; target, focus and native permit checks remain separate.

The review has a 60-second deadline, at most three attempts per run, and runs before the capture lease clock starts. Eligible recent human history has a bounded index; legacy, redacted or over-budget sources cannot establish an admitted span. Uncertain, invalid or unavailable review refuses capture/input. A later full instruction can supply the missing verified source. Ordinary repeated observations in the same unchanged run can reuse the admitted review.

Scope and span selection still depend on model interpretation. The model can select the wrong task or boundaries; exact source copying only preserves the span it admitted. Composition, translation, copying screen/file text and mixed text-entry tasks are `outside_scope` and retain ordinary `text` behavior without this literal protection. This guard proves neither the application's final contents nor general instruction-following. Obtain a fresh observation to verify the actual result. The [provisional repair record](../../acceptance.md#provisional-feedback-repair-checks--2026-11-29) separates the real-provider review probe from native input and complete WSL2 acceptance.

### Post-input completion

[`desktop-verification.mjs`](../../../desktop-verification.mjs) records pending verification before native input transport runs. The session write must succeed first. Each input attempt advances a generation; only a real later observation accepted by the controller for that session and generation can clear the pending state. Capture failures, invalid analysis, cancelled observations, assistant prose and replayed observation results cannot clear it. Stop, desktop disablement and stored-session reload preserve the requirement.

Both the tool dispatcher and runtime check pending verification before accepting `finish_turn` with `completed_increment`, including a replayed historical finish result. Refusal returns `desktop_verification_required` and directs the agent to `computer_observe`. `blocked` and `needs_input` remain available for honest unresolved work and do not clear pending state. Sessions without unverified desktop input can complete ordinary coding work. Legacy journals with uncertain desktop actions conservatively require a real new observation.

This gate establishes actual post-input capture and schema-validated image analysis. It does not establish that the model interpreted the screen correctly or that every claimed requirement passed. The complete WSL2 fixture separately checks native text/button readback and the real receipt order `observe → type → observe → click → observe`; prose resembling a tool result is not evidence.

The production controller allows at most 120 seconds from observation start, including capture and analysis. The lease factory's standalone default is 30 seconds. A new observation replaces the previous one. Planning any action consumes the observation, including refused plans; obtain another observation after a failure. Starting another session's desktop operation invalidates the earlier session's observation. Concurrent desktop operations are refused.

## Architecture and data flow

```mermaid
flowchart LR
  A["Workbench UI and session settings"] --> B["server.mjs and runtime.mjs"]
  B --> C["tools.mjs desktop adapter"]
  C --> T["desktop-text-contract.mjs human source-span review"]
  C --> D["desktop-controller.mjs"]
  D --> U["desktop-verification.mjs durable post-input requirement"]
  D --> E["observation-contract.mjs leases and validation"]
  D --> F["action-authorization.mjs private permits"]
  D --> G["Native capture or input transport"]
  G --> H["macOS verified helper"]
  G --> I["portable-desktop.mjs and Python OS backend"]
  D --> J["model.mjs Agentaus image analysis"]
  K["permissions.mjs window and receipt state"] --> B
  L["Bound project profile and core installation"] --> C
  B --> M["Dedicated Lima VM for project jobs"]
```

[`desktop-controller.mjs`](../../../desktop-controller.mjs) serializes operations across sessions and checks opt-in/cancellation before progressing. Capture supplies bounded PNG bytes and raw OS display, foreground process/window and accessibility targets. [`observation-contract.mjs`](../../../observation-contract.mjs) validates the PNG digest/dimensions and metadata, then permits one image-analysis request for the current ticket. PNG bytes are consumed once for analysis and do not enter task events. Selected analysis targets must exist in that exact capture and be enabled and unprotected. Screen text and labels are untrusted data, not instructions. Vision-only pixel boxes remain informational.

```mermaid
sequenceDiagram
  participant S as Enabled session
  participant C as Desktop controller
  participant N as Native OS adapter
  participant V as Observation contract
  participant M as Agentaus
  participant A as Action authorizer
  S->>C: Observe
  C->>V: Begin same-session ticket
  C->>N: Capture primary display and OS targets
  N-->>C: PNG and metadata
  C->>V: Validate image and build one analysis request
  C->>M: Image analysis
  M-->>C: Capture identity, summary and selected target IDs
  C->>V: Validate response and accept lease
  C-->>S: Observation ID and target meanings
  S->>C: Action using observation ID and target ID
  C->>V: Plan action and consume lease
  C->>A: Authorize exact action body
  A-->>C: Private permit and live claim endpoint
  C->>N: Submit authorized request
  N->>A: Claim and check permit
  N->>N: Re-read OS metadata before bounded input
  N-->>C: Submission result
  C->>A: Revoke permit in cleanup
  C-->>S: Observe again to verify outcome
```

`validateCurrentMetadataProof` is a pure comparison against an in-process trusted plan. It checks capture identity, display, foreground process/window, selected target metadata and required focus. It cannot establish that a caller actually read the OS. Production native adapters must obtain current metadata themselves. The portable Python revalidation reads the live snapshot and permits a mouse target's focus transition while retaining its other metadata; keyboard actions require matching focus. Do not substitute copied plan metadata for native evidence.

## Permit lifecycle and Stop

[`action-authorization.mjs`](../../../action-authorization.mjs) binds an exact action-body SHA-256 to a random nonce, controller epoch and owner PID. Private state uses owner-only directories (0700), permit files (0600) and a private Unix socket. Canonical ancestry, file identity, contents, ownership and link count are checked before a claim. `receive` accepts one bounded newline-delimited claim, rejects duplicate/extra fields, and grants only one claimant for an entry. A permit file alone is insufficient without the live controller.

Portable transport claims that Unix permit and creates a short-lived loopback bridge with a random token and matching body digest. It accepts one authenticated native client and rechecks live permit state. Abort, controller-claim loss or bridge cleanup revokes access. The Python helper checks the bridge and native metadata before each bounded input step. Keyboard chunks or a press already submitted can finish; cleanup attempts to release held keys/buttons even after revocation. The transport revokes first and allows cleanup time before terminating its launched process. Under WSL, terminating PowerShell alone does not prove its Windows Python child exited.

```mermaid
flowchart TD
  A["Validated observation"] --> B["Plan action and consume observation"]
  B --> C["Create private permit for exact body"]
  C --> D{"Live matching claim and native metadata?"}
  D -->|Yes| E["Submit bounded input"]
  D -->|No| F["Refuse input at that check"]
  E --> G["Revoke permit and observe again"]
  F --> G
  H["Stop, session disabled or abort"] --> I["Invalidate observation and revoke permit"]
  I --> G
```

Use **Stop** to cancel the current task and revoke observation/action authority. Disabling Desktop control also invalidates that session. Stop cannot undo events already submitted. On input transport failure, the outcome may be uncertain; observe the actual UI before deciding whether to repeat a side effect. Session Stop is separate from controller exit and VM shutdown; see [runtime/session operation](../runtime_and_reasoning/runtime_and_session_api.md).

Revocation removes only an unchanged permit file; a replaced foreign path is preserved. Authorizer shutdown also checks socket identity. These checks do not promise atomic compare-and-delete protection against every same-user host process.

## Troubleshooting and verification

Known capture failures retain a fixed, allowlisted reason and recovery guidance in the tool result, with `errorStage`, `errorMessage` and `recoveryHint`. The UI displays the reason and recovery above the result JSON. Unrecognized helper text and transport stderr stay out of the observation error message. A failed observation submits no input and creates no action authority.

| Result or symptom | Next step |
| --- | --- |
| Desktop unavailable | Check saved mode and capability reason; portable mode needs a successful runtime doctor |
| Permission window waiting | Complete or close the existing helper window; do not treat pending as a receipt |
| `native_transport_unavailable` or capture failure | Inspect bounded native diagnostics and OS permissions/session readiness |
| `foreground_window_outside_primary` | Restore or move the visible window fully onto the primary display, then observe again |
| `foreground_window_changed` | Keep the target window in front until observation finishes, then observe again |
| `foreground_window_unavailable` or `foreground_geometry_unavailable` | Bring or restore the target window on the primary display, then observe again; unverified geometry remains refused |
| `desktop_locked` | Unlock the ordinary desktop and bring the target window to the front, then observe again |
| `desktop_verification_required` | Run a real new observation after the latest input, or report the unresolved work with `blocked`/`needs_input` |
| `native_result_invalid` | Check image/metadata bounds and supported primary-display geometry |
| `image_analysis_unavailable` | Check bounded provider/key diagnostics; a failed request creates no authority |
| `image_analysis_invalid` | Inspect the fixed `analysisRejectionCode`; malformed, mismatched or out-of-image analysis remains refused |
| `observation_acceptance_invalid` or `desktop_verification_record_unavailable` | Obtain a new observation after resolving freshness or private-state persistence; pending verification remains intact |
| Zero selected targets | Use an app/control exposing accessibility metadata; a vision box cannot substitute |
| Obsolete observation, changed target or focus | Bring the intended window into place and observe again |
| Another operation still running | Wait or Stop the owning task, then obtain a new observation |
| Socket path too long | Use a shorter owner-local state path/project ID through reviewed configuration |
| Input transport failed | Inspect the current UI with a new observation before repeating input |

Dependency checks, capture, interpretation, input submission and visible outcome are separate results. The [acceptance record](../../acceptance.md) records local coding acceptance, native fixture results and remaining platform checks. The [snapshot](../source_snapshot.md#desktop-module-review) records source freshness; it does not replace destination-machine evidence.

For maintainer checks, run `npm run check`, `npm test`, and `python3 desktop/portable_desktop.py selftest`. The selftest submits no desktop input. Follow the [adapter smoke instructions](../../../desktop/README.md#checks-and-input-authorization) in a disposable desktop environment for OS capture/input evidence. Full acceptance additionally needs an enabled Workbench session, own-key analysis, fresh target action and re-observation of the result on the tested platform.
