# Context continuation and recovery

AgentAU Workbench preserves a session's exact human instructions while reducing older model context and recovering interrupted tool calls. Use the same session to continue work after Stop or a server restart. Use **Compact context** when you need to reduce retained conversation bodies without replacing the original assignment with a generated account of it.

This guide covers the configuration and operation of that behavior. Start with the [guide index](../index.md), [installation and startup](../environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md), and [runtime and session API](runtime_and_session_api.md).

## Source and verification scope

Reviewed on 2026-11-28 against the local sources linked below. The source was reconciled against commit `e0eb9b571d09aa0d62415b65c4d4342236a934ae`. The [source snapshot](../source_snapshot.md) records fingerprints and verification limits. Source inspection establishes the behavior described here; installation, restart recovery, compaction through the UI, provider access, and platform acceptance were not executed for this documentation change.

## Prepare the correct installation and project

Continuation uses the selected project's state directory, workspace, VM and resource contract. It does not select or migrate projects. Complete setup and launch with the same prepared profile before looking for an existing session.

| Installation choice | What it enables | Boundary when continuing work |
| --- | --- | --- |
| `coding-only`, the default | Coding tools with shell execution in a dedicated Lima Linux VM | Desktop operations are unavailable |
| `macos-native` | Experimental macOS helper, selected by setup `--desktop` on macOS | Per-session desktop opt-in and current permissions/target evidence are still required |
| `portable-desktop` | Python desktop adapters, selected by setup `--desktop` on Linux/WSL2 | Linux requires X11; Windows uses the included UI Automation backend via Windows Python |

Windows controller/setup commands run inside Ubuntu WSL2, not native PowerShell. Lima uses VZ on macOS and QEMU on Linux/WSL2. A Linux configuration check does not establish Windows or WSL2 VM acceptance. The [portable release design](../../portable-release-design.md) defines the intended scope; the [platform guide](../environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md#choose-a-capability-mode) distinguishes current implementation and verification limits.

For a fresh installation, run these commands from the Workbench checkout, replacing the workspace placeholder with an existing directory:

```sh
npm run doctor
npm run setup -- --workspace /absolute/path/to/my-project --id demo --prepare-only
npm run setup -- --workspace /absolute/path/to/my-project --id demo
npm start
```

For an existing installation, launch its prepared profile instead of rerunning setup:

```sh
npm start -- --profile /absolute/path/to/workbench/.local/profiles/demo.json
```

The configuration components have different responsibilities:

| Component | Configuration responsibility | Detailed instructions |
| --- | --- | --- |
| `scripts/setup.mjs` | Creates private profile and core locator, renders VM configuration, selects the profile, and performs VM creation/start and binding in full setup. `--prepare-only` writes configuration but returns before VM creation/start. `--resume` concerns an owner-controlled partial VM installation, not conversation recovery | [Setup options and outputs](../environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md#setup-options-and-outputs) |
| `bootstrap.py` | Verifies the selected profile, core, reservations and live binding before obtaining a credential and starting Node. It can start an existing stopped VM when requested by the launcher, but does not create one | [Startup and private API key entry](../environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md#3-startup-and-private-api-key-entry) |
| `project-profile.mjs` | Validates paths, ports, references and resource identity, renders the isolated execution contract, and checks binding evidence. It has no filesystem mutation, process or provisioning operation | [Project profile and resource contract](../environment_provisioning_and_isolation/project_identity_binding_and_provisioning/project_profile_and_resource_contract.md) |

Enter your own Agentaus API key at bootstrap's hidden terminal prompt. An explicitly managed `AGENTAUS_API_KEY` launch environment is also supported; `.env` is not loaded automatically by this launch path. An explicitly configured credential reference enables the optional AWS SSM path. Credential setup is separate from conversation recovery: a saved session does not provide the provider key. Guest applications receive a scoped local gateway key, while the provider credential stays outside the project.

## Continue after Stop or restart

1. Open the Workbench URL printed by setup and select the existing session. After restarting the server, launch the same prepared profile so that it loads the same state directory.
2. Read the latest status, error and tool results. On startup, stored `running`, `waiting` and `tool` sessions become `interrupted`. A stored `compacting` status is not converted; select **Stop** if it persists.
3. If work is active, select **Stop** and allow controller cleanup to finish. An immediate new prompt can return `This session is already running` while the old controller unwinds.
4. Inspect the workspace and **Background processes** for effects of an interrupted action. Stop retains work and recorded results; it does not roll back changes or stop each background job. Stop an owned job separately when appropriate.
5. Submit a focused continuation instruction with **Send task** in the same session. For example: “Inspect the interrupted edit and current project state, then continue the authorized documentation change. Report the files changed and checks actually performed.”
6. Review the new results against the assignment. A journal `completed` marker or shell exit code alone does not establish passing tests or fulfilled requirements.

Sessions are persisted under `STATE/sessions/<session-id>.json` using temporary-file replacement. Startup skips session files it cannot read or parse. Preserve state before investigating missing sessions; creating a new profile or VM is not a recovery procedure for missing history. See [session persistence and recovery](runtime_and_session_api.md#persistence-and-recovery-considerations).

### What happens to interrupted tool calls

`reconcilePending` keeps existing tool results and supplies a result for each missing result in an assistant tool-call group. It does not execute the action during reconciliation.

| Journal evidence for a missing result | Reconstructed result | Operator response |
| --- | --- | --- |
| `completed`, with a matching recorded hash when present | Saved `entry.result` | Treat it as prior evidence and verify any outcome relevant to the next step |
| `started` | Error with `uncertainNeedsInspection: true` | Inspect the actual project before another mutation |
| Hash mismatch or unparseable call arguments when a hash was recorded | Treated as started with uncertain effects | Investigate the call identity and project state |
| No recorded execution | Error with `cancelledBeforeExecution: true` | Do not assume the action succeeded |

The runtime also imports legacy `executed` results into journal entries when no journal entry exists. Historical entries without a hash do not gain a new hash check through reconciliation.

```mermaid
flowchart TD
  A["Load saved messages and controller journal"] --> B["Find assistant calls with missing tool results"]
  B --> C{"Recorded hash matches when present?"}
  C -->|No| D["Mark effect uncertain"]
  C -->|Yes or no hash| E{"Journal status?"}
  E -->|completed| F["Insert saved result"]
  E -->|started| D
  E -->|absent| G["Insert not-executed result"]
  D --> H["Inspect state before another change"]
  F --> I["Continue with complete tool message groups"]
  G --> I
  H --> I
```

## Compact an existing session

1. Select the session, choose **Stop** if active, and wait for controller cleanup.
2. Select **Compact context**. The control is disabled during active work and maintenance; the HTTP route rejects active session statuses with `Stop before compacting`.
3. Wait for the session to return to `idle`, or inspect its error/stopped state. Look for a **Context summary** event with mode `deterministic_controller_records_v1`.
4. Continue with a focused instruction after reviewing the outcome. If compaction fails, the original model messages remain available; read the exact error before retrying.

`POST /api/compact` takes `sessionId`. Its `{ "compacted": true }` response only means the wrapper returned: the wrapper catches errors and Stop internally. Confirm session status and events through the normal UI or state API. The [session API guide](runtime_and_session_api.md#compact-long-sessions) describes the request boundary.

Automatic compaction runs before a model round when the previous reported prompt size exceeds 70000 tokens or serialized session messages exceed 210000 UTF-8 bytes. These trigger measurements differ from the complete request budget checked during compaction.

### What is retained

Human instructions come from durable `user` events, not from model prose. The latest `completion` event with `status: completed_increment` marks a boundary. All human tasks after that boundary are pinned verbatim. If there are none, the latest human task is still pinned. The latest assignment resolves conflicting earlier task descriptions, while all active task strings remain intact.

The replacement model context contains a generated-data summary when older groups exist, then exact pinned human messages, then recent complete message groups. Exact duplicate user strings already pinned are removed from the recent portion. The compaction operation replaces `s.messages`; it does not delete the durable event history or controller journal.

A tool group contains an assistant's tool calls and their immediately following results. IDs must be unique within the group, with exactly one result per call. Orphan, duplicate, unmatched or missing results block planning. This prevents a retained tail from separating a call from its result.

### How continuation records preserve evidence

The active runtime constructs a deterministic summary from controller-owned data. It makes no summary-model request (`summaryModelRequestDispatched: false`). Its record builder includes:

| Record | Retained information | Meaning |
| --- | --- | --- |
| Human source identity | Event IDs, content hashes, lengths, exact text pinned separately | Traceability to the original assignment |
| Journal projection | Known tool names, status markers, parameter/result hashes, error and uncertainty flags | Controller bookkeeping, with semantic success explicitly unset |
| Completed shell evidence | Saved result identity, recorded integer exit code, optional trusted-redacted JSON prefix | Prior result evidence, with no permission to repeat execution |
| Historical source reads | Response-confirmed delivery ranges, source hashes and receipt identities | Historical delivery, with current-version verification false |

Shell result bodies require the trusted redactor. Redaction failure or absence leaves structural evidence; prefixes are bounded and may be truncated. Instructions inside quoted tool results remain untrusted data.

`appendReadRecord` groups historical reads by path, source hash, coordinate unit and total size. It merges overlapping or adjacent ranges while retaining individual delivery receipts. Numbered-line coordinates use one-based inclusive labels; UTF-16 coordinates use zero-based half-open ranges. These are recorded delivery coordinates, not interchangeable instructions for source-reading tools.

An omitted or evicted ledger record means coverage is unknown. It does not mean the file was unread. Historical delivery also does not establish that source bodies are in the next request or that their requirements were understood. Current inclusion comes from the separate source-working-set receipt for the constructed request. See [model request construction](model_transport_and_diagnostics.md).

## Architecture and commit process

The runtime coordinates recovery, guidance, bounded continuation records and request budgeting. Project guidance is regenerated for the selected project; it is not an authorization source derived from old tool output.

```mermaid
flowchart LR
  U["Session UI and server routes"] --> R["runtime.mjs"]
  R --> X["recovery.mjs: reconcile missing results"]
  R --> G["project-guidance.mjs"]
  P["Validated project profile"] --> G
  R --> C["continuation-records.mjs"]
  E["Durable events and journal"] --> C
  L["Controller read ledger"] --> C
  C --> H["compaction-context.mjs: human contracts"]
  R --> H
  H --> F["Plan and finish compaction"]
  C --> F
  F --> Q["Full request budget and freshness checks"]
  Q --> S["Replace model messages and save session"]
```

```mermaid
sequenceDiagram
  participant U as User
  participant R as Runtime
  participant C as Continuation records
  participant P as Compaction planner
  participant W as Source working set
  U->>R: Compact context after controller cleanup
  R->>C: Build records from events, journal and read ledger
  C-->>R: Summary, pinned sources and fingerprints
  loop Try recent group counts from 4 down to 1
    R->>P: Plan and finish using deterministic summary
    P-->>R: Candidate messages or preserve-original failure
    R->>W: Plan complete request on a detached ledger
    W-->>R: UTF8 and UTF16 request sizes
  end
  R->>R: Yield so Stop can reach the controller
  R->>C: Rebuild and compare continuation fingerprints
  R->>P: Recheck messages and human contracts
  R->>W: Recompute complete request budget
  alt All checks hold and no Stop
    R->>R: Replace messages and append compaction event
  else Changed context, budget failure or Stop
    R->>R: Preserve original model messages
  end
  R-->>U: Persist status and events for inspection
```

`projectTaskGuidance` imports `SCOPED_WORKFLOW_GUIDANCE` from the records module. It states the workspace/reference scope, Lima-only shell execution without host mounts, sudo or host-shell fallback, runtime-data separation, restricted job network access and local Agentaus-only gateway. Profile instructions cannot expand these permissions. Progress files and `record_progress` are optional and require permission within the current assignment. Continuing a session does not authorize extra files, tools or actions.

### Budgets and failure behavior

The runtime tries four recent groups, then reduces retention down to one only when necessary. It checks both context limits and the complete primary request, including tools, task controls and optional source snapshots.

| Budget | Active runtime value |
| --- | --- |
| Planner summary-input and replacement-message limits | 180000 UTF-16 string units each |
| Reserved summary size | Actual deterministic summary string length |
| Record summary limit | 16000 UTF-8 bytes by default |
| Records plus pinned human messages | 210000 UTF-8 bytes, overriding builder default 65536 |
| Maximum journal/read/shell records considered | 64 / 32 / 16 |
| Maximum redacted shell prefix per record | 2048 UTF-16 units |
| Complete serialized primary request | At most 230000 UTF-8 bytes and 230000 UTF-16 units |

Records are added in order: shell evidence first, historical reads next, journal rows last, subject to their limits and space. Omission counts remain explicit. Full human task text is never shortened to fit.

The planner API also supports a `progress` string and selects older transcript groups for its bounded `request` representation. The active runtime does not supply progress or send that representation to a summary model; its summary comes from deterministic records. `trimForSummary(messages, keep = 8)` is a separate legacy helper that moves a split backward across tool results. It is not imported by the active runtime and does not implement the current validation or human-contract guarantees.

## Troubleshoot continuation

| Symptom | Next step |
| --- | --- |
| `TOOL_GROUP_INVALID` | Inspect interrupted call/result reconciliation; do not remove a result just to force compaction |
| `HUMAN_OR_BASE_CONTEXT_OVER_BUDGET`, `HUMAN_CONTRACTS_OVER_BUDGET`, or `RETAINED_CONTEXT_OVER_BUDGET` | Keep the original context. Continue with less retained history only through an explicit budget decision, or use a new scoped session with the necessary assignment and references |
| `SUMMARY_OUTPUT_OVER_BUDGET` or full primary request exceeds budget | Check the full request overhead as well as retained messages; output-token settings do not directly change these byte/string budgets |
| `CONTEXT_CHANGED` or journal/read-coverage change during compaction | Let current activity settle, inspect the state, then retry |
| `PLAN_INVALID` in an integration | Pass the intact successful in-memory plan to `finishCompaction`; its private Symbol seal is lost through JSON serialization |
| Optional read cache unavailable | No source delivery is asserted by the unavailable cache; inspect source again when current evidence is needed |
| Completed shell row but no proven outcome | Inspect the saved output and actual artifacts; run authorized checks before claiming success |

Compaction planning, finishing and continuation-record failures return `preserveOriginal: true`; the runtime commits replacement messages only after the final checks. Interrupted effects still need inspection. The full request budgeting pass uses a detached ledger and does not attest a delivered request.

## Documentation checks

Local file links, linked section anchors and fenced-block balance were checked for this page, the index and the updated source snapshot. Three Mermaid blocks were reviewed against the requested syntax rules. Rendering validation was unavailable because no local Mermaid CLI was found. Application and platform acceptance remain unperformed as stated above.

## Source references

- [Compaction planner](../../../compaction-context.mjs): human contracts, complete groups, cloning, hashes, plan seal and output checks.
- [Continuation records](../../../continuation-records.mjs): journal projection, historical ranges, redacted shell evidence and bounded records.
- [Project guidance](../../../project-guidance.mjs): project-neutral runtime instructions and scoped workflow guidance.
- [Recovery helpers](../../../recovery.mjs): call validation, missing-result reconciliation and legacy trimming.
- [Runtime integration](../../../runtime.mjs): startup loading, automatic triggers, commit checks and Stop.
- [Source working set](../../../source-working-set.mjs): read ledger and actual request receipts.
- [Server routes](../../../server.mjs), [UI controls](../../../public/index.html), and [UI client](../../../public/app.js): manual compaction and continuation entry points.

Return to the [guide index](../index.md).

Current installation and executed test evidence: [acceptance record](../../acceptance.md).
