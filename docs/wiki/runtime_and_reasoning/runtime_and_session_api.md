# Runtime and session API

AgentAU Workbench runs a local, project-bound coding session with durable history, Agentaus model requests, and tools whose shell execution uses a dedicated Lima Linux VM. This guide explains how to configure and operate sessions after installation. Desktop control is a separate, optional capability.

Start with the [installation and startup guide](../environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md), then review the [project profile contract](../environment_provisioning_and_isolation/project_identity_binding_and_provisioning/project_profile_and_resource_contract.md). The [wiki index](../index.md) lists the available guides.

## Source and verification scope

Generated on 2026-11-28 from the local checkout, including `event-pages.mjs`, `runtime.mjs`, `server.mjs`, `public/index.html`, and `public/app.js`. The source was reconciled against commit `e0eb9b571d09aa0d62415b65c4d4342236a934ae`. [Source fingerprints](../source_snapshot.md) identify the reviewed content. Recheck source before using these instructions after an update.

The [portable release design](../../portable-release-design.md) defines the intended platform boundary. This documentation records source behavior, not successful installation, model, VM, or desktop acceptance. No such acceptance was executed for this documentation change.

## How the pieces fit together

```mermaid
flowchart LR
  A["Browser on loopback"] --> B["server.mjs: HTTP routes"]
  B --> C["runtime.mjs: session lifecycle"]
  B --> D["event-pages.mjs: summaries and event pages"]
  D --> E["In-memory sessions"]
  C --> E
  C --> F["Owner-private session JSON"]
  C --> G["model.mjs: Agentaus requests"]
  C --> H["tools.mjs: authorized tool execution"]
  H --> I["Dedicated Lima VM: shell and jobs"]
  H --> J["Optional desktop adapter"]
  K["Project profile and verified binding"] --> B
  K --> C
  I --> L["Dedicated project gateway"]
  L --> M["Agentaus endpoint"]
  G --> M
```

`server.mjs` binds the UI and a separate gateway to `127.0.0.1`. `runtime.mjs` creates and persists sessions, dispatches model rounds, journals tools, and handles Stop. `event-pages.mjs` supplies lightweight session summaries and bounded event history for polling. Configuration and execution boundaries come from the selected profile; changing a conversation does not select another workspace.

The host controller reads and edits files under the configured workspace. Shell and application jobs run in the isolated VM. See the [profile guide](../environment_provisioning_and_isolation/project_identity_binding_and_provisioning/project_profile_and_resource_contract.md#execution-and-data-boundaries) for code synchronization, authoritative data, and gateway restrictions.

## Start and configure a session

1. Complete setup for an existing project directory outside the Workbench source tree.
2. Run `npm start` in the Workbench checkout. Enter your own Agentaus API key at the hidden terminal prompt. See [bootstrap and key handling](../environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md#3-startup-and-private-api-key-entry).
3. Open the loopback Workbench URL printed by setup, normally `http://127.0.0.1:8820`.
4. Check the displayed workspace, project label, reference index, and project rules before submitting work. Setup defaults to no reference package.
5. Select **New session**, or choose an existing session in the sidebar.
6. Set Output limit, Reasoning, and Round limit while the session is inactive. Changes are saved through `/api/settings`.
7. Optionally select a skill from **Load a skill…**. Its contents become working guidance in that session; loading guidance does not expand tool permissions.
8. Enter a scoped task and select **Send task**, or press Ctrl+Enter / Command+Enter. Use Shift+Enter for another line.

| Setting | Initial value | Accepted behavior |
| --- | --- | --- |
| Output limit (`maxTokens`) | 16384 | Numeric conversion, clamped to 512–32768; zero or nonnumeric input falls back to 16384 |
| Reasoning (`effort`) | `none` | Exactly `none`, `low`, or `high` |
| Round limit (`maxSteps`) | 80 | Numeric conversion, clamped to 1–200; zero or nonnumeric input falls back to 80 |
| Desktop control (`computerEnabled`) | `false` | Per-session opt-in; enabling requires an available installation capability |

The server clamps the numeric settings but does not explicitly round fractional values. Use whole numbers. It rejects settings changes while status is `running`, `waiting`, `tool`, or `compacting`.

A prompt must contain non-whitespace text and be at most 120000 JavaScript string units. For longer requirements, refer to a file inside the configured scope. The first prompt supplies the session title, using up to 50 trimmed characters. Root-level `AGENTS.md`, `CLAUDE.md`, and `CLAUDE.local.md` are reloaded at the start of each turn and their names and hashes are exposed to the UI.

## Observe progress, stop, and continue

The activity area reports recorded tool starts in the current human turn: reads, edits, shell, and other calls. It also reports the last tool, whether its result was recorded, and the latest completion or status message. These counts describe recorded activity; they do not establish that a task or test succeeded.

```mermaid
sequenceDiagram
  participant U as User or local client
  participant S as HTTP server
  participant R as Runtime
  participant P as Private session storage
  participant M as Agentaus
  participant T as Tools
  U->>S: POST /api/chat with sessionId and message
  S->>R: start(session, message)
  R->>P: Save human event and running state
  S-->>U: 202 with accepted human event ID
  R->>M: Request next model round
  M-->>R: Assistant message and tool calls
  R->>P: Save journal entry before execution
  R->>T: Execute validated call
  T-->>R: Return tool result
  R->>P: Save result, delivery and events
  U->>S: GET /api/state?events=paged
  S-->>U: Session summaries and event page
  U->>S: POST /api/stop
  S->>R: Invalidate desktop observation and abort controller
  R->>P: Save stopped status event
```

Select **Stop** to abort the session controller and invalidate its desktop authorization. Recorded work, messages, and tool results remain saved. Stop is not rollback and does not itself call the background-process stop tool. Check **Background processes** and stop an owned background job separately when needed.

Before changing settings or restarting work, allow the active controller to unwind. Stop changes the status immediately, but its controller entry can remain until asynchronous cleanup finishes; an immediate new prompt can return “This session is already running.” Continue by submitting a new instruction in the same session once cleanup completes.

| Status | Meaning and next action |
| --- | --- |
| `idle` | New session or a turn ended with a successful `finish_turn`; inspect the reported result |
| `running` | Turn accepted; runtime is preparing work |
| `waiting` | Preparing or waiting for a primary model request |
| `tool` | Runtime is processing a tool call |
| `compacting` | Context compaction is in progress |
| `stopped` | Stop requested; retained work can be continued after controller cleanup |
| `incomplete` | Round budget exhausted, blocked completion, or no executable action; inspect remaining work and continue with a scoped prompt |
| `error` | Inspect the recorded error before continuing |
| `interrupted` | A stored `running`, `waiting`, or `tool` session was loaded after restart; continue after checking actual project state |

Restart loading does not convert a stored `compacting` status to `interrupted`. If that status persists after restart, use Stop before changing settings or requesting compaction. A status or completion marker is controller state, not independent acceptance evidence.

### Compact long sessions

1. Stop active work and wait for controller cleanup.
2. Select **Compact context**.
3. Poll the selected session and inspect its status and events for a compaction record or error.
4. Continue with a focused instruction after successful compaction.

Compaction uses deterministic controller records, preserves exact human instructions and recent complete message groups, and dispatches no summary-model request. It also happens automatically when prompt usage or serialized context crosses the runtime thresholds. If preservation or request budgets fail, the runtime retains the original message context and records an error.

`POST /api/compact` returns `{ "compacted": true }` after `startCompact` finishes, even when `startCompact` caught an error or Stop. Confirm the session status and recorded events; this response field alone does not prove successful compaction.

## Verified campaign demo

The optional campaign panel runs a fixed workflow for the fictional Little Fern
Workshop. Product and delivery details come from the [public Fieldnote Studio
sample](https://menjunyi.github.io/fieldnote-studio/app.js). Campaign prices,
dates, and creative constraints are local experiment data.

The panel shows the task DAG in dependency order. Facts and the brief feed
each channel, and all channels feed the bundle. The scheduler uses the same
dependency declarations to bind evidence to upstream artifacts and invalidate
affected downstream records. For example, a price change invalidates all
channels and the bundle, while a local poster repair preserves its siblings.
Use **Deliverables** to choose a single channel or all three. The plan contains
the chosen result and its transitive prerequisites. A single channel has a
two-attempt ceiling and does not need the multi-channel bundle. Expanding
the target with **Apply changes** can reuse an already verified channel
when its effective inputs match. The optional campaign request guides copy
generation; the explicit deliverable selection controls scope.

1. Start a new campaign with fault injection and **Local repair**. A passing
   Instagram and email can be reused after the first poster price fails.
2. Start another campaign with **Full rerun** and the same inputs. On the first
   rejection this strategy regenerates all three channels once. Local repair
   allows one retry for each failed channel. Both strategies retain a shared
   limit of six model attempts per input revision for the three-channel plan. Continuing a saved run
   preserves its consumed repair opportunities.
3. Change the price and select **Apply changes**. The three channels depend on
   the shared facts and must be rechecked. Clearing a required field pauses
   before dispatch. Supply it and apply the changes to proceed.
4. Use **Stop** to cancel a live request. Use **Continue interrupted run** after
   cancellation, interruption, or a provider error to recheck saved evidence
   and continue with the remaining budget.

The controller uses tool-free Agentaus completions. Each evidence record names
the node, input and artifact fingerprints, check version, verdict and failed
conditions. Price and dates are compared against the submitted facts and
rendered from verified values. The copy check covers required fields, explicit
number and currency markers, month names and the configured forbidden phrase.
Marketing quality, implied claims, and semantic repetition require separate
review. The panel reports attempts and provider-reported tokens. Paged events
record failures, reuse and final verification. When a run ends without all
channels passing, the bundle lists its blocking channels and no final copy
is published. A missing candidate field is recorded as an observed null.

`POST /api/campaign` takes `sessionId` and action `start`, `revise`, or
`continue`. Start and revise accept `price`, `start`, `end`, `task`, boolean
`inject`, strategy `local` or `full`, and target `all`, `instagram`, `email` or
`poster`. Older runs default to `all`. Continue uses the saved inputs.
`GET /api/state` returns the selected session's campaign as `campaign`, keyed
by `campaignSessionId`. The run shares the session lock, private persistence,
maintenance gate, and Stop with ordinary chat.

### Qualitative review

After automatic verification, open **Human review** and compare the draft
against **Source facts and creative brief**. Select a channel and criterion,
then record **Pass**, **Needs revision**, or **Uncertain** with a reason.
For example, a shipping policy for Australia does not establish where the
product was made. Creative distinction can remain uncertain when only a past
phrase is available rather than the past campaign itself.

`POST /api/campaign/review` saves the judgment for the selected session,
channel, artifact fingerprint and input fingerprint. An identical draft with
changed inputs requires fresh review. Current judgments appear in the panel;
previous judgments remain in the session event history. Human review is
advisory and does not change automated verification or trigger generation.

## Local HTTP interface

Use the UI port from the selected profile for the following routes. Requests need a loopback `Host`; supplied origins must match `http://127.0.0.1:<uiPort>` or `http://localhost:<uiPort>`. The UI API has no separate bearer-token check. Keep it local. JSON bodies have a 2000000-byte limit, and responses use `Cache-Control: no-store`.

| Route | Request | Result or constraint |
| --- | --- | --- |
| `GET /healthz` | No body | Service identity, workspace, release, PID; does not exercise the provider or VM |
| `GET /api/state` | Optional paging query | Configuration, sessions, processes, permission state and capabilities |
| `POST /api/session` | `{}` | Creates and persists an idle session, returns its public view |
| `POST /api/chat` | `sessionId`, `message` | 202 acceptance with accepted human event; work proceeds asynchronously |
| `POST /api/stop` | `sessionId` | `{ "stopped": true }`; preserves recorded work |
| `POST /api/settings` | `sessionId`, optional settings, `computerEnabled`, `skill` | Public session view; unavailable desktop opt-in returns 409 |
| `POST /api/computer/permissions` | `sessionId` | Permission/check receipt; unavailable desktop returns 409; only one permission request/window at a time |
| `POST /api/compact` | `sessionId` | Waits for the compaction wrapper; check state for the actual outcome |
| `GET /api/files?path=...` | Workspace-relative path, default `.` | Directory entries or up to 100000 string units of UTF-8 file content; rejects scope escape |
| `POST /api/maintenance` | Explicit boolean `enabled` | Acquires or releases maintenance lock; acquisition requires no active sessions, gateway requests or permission windows |

Most thrown errors become HTTP 400 with a redacted `error` string. Foreign hosts/origins return 403; unknown API paths return 404. Maintenance rejects most POST operations with 503, while reads, Stop, and maintenance control remain available. The lock is in process memory.

### Local Fieldnote jobs

The optional integration is enabled only when `FIELDNOTE_HARNESS_PROJECT_ID`
matches the selected bound profile and `FIELDNOTE_HARNESS_TOKEN` is set. A
same-host Fieldnote backend authenticates with that token on the controller
port. These endpoints are separate from the model gateway.

- `POST /api/fieldnote/jobs` accepts a 64-character lowercase hex idempotency
  key, a question, and a bounded dictionary of confirmed fact strings. It
  returns HTTP 202 with the job and session IDs. Submitting the same input
  reuses the original session; changed input under the same key returns 409.
- `GET /api/fieldnote/jobs/<key>` returns the job ID, session ID, status, and
  the customer-facing summary from `finish_turn` for completed or
  needs-input jobs.

Jobs share the Agent loop, persistence, tool journal, project binding and
Stop. This integration supplies only the submitted facts and allows only
`finish_turn` without artifacts. It omits workspace context, runs up to four
model rounds within five minutes, and reports interruption after restart.
Fieldnote tasks cannot be resumed or reassigned via the ordinary chat API.
The Telegram bridge and scheduling logic live in the Fieldnote repository.

With both checkouts available, run
`node tests/fieldnote-bridge-smoke.mjs /absolute/path/to/fieldnote-studio`
from Harness to exercise the real loopback HTTP services and Bot queue with
synthetic model and Telegram responses. The smoke test uses temporary state
and also verifies the reply when the Harness listener is unavailable.

### Poll event history without downloading everything

Prefer paged state for a client integration:

```text
GET /api/state?events=paged&sessionId=SESSION_ID&limit=100
GET /api/state?events=paged&sessionId=SESSION_ID&limit=100&after=LAST_EVENT_ID
GET /api/state?events=paged&sessionId=SESSION_ID&limit=100&before=FIRST_EVENT_ID
```

Omit the cursor for the latest page. `after` selects strictly newer events in ascending order; `before` selects the nearest earlier events, also in ascending order. Follow `hasMoreAfter` when catching up, and `hasMoreBefore` when loading older history. `hasMore` follows the requested direction. Use event IDs, not array offsets, and deduplicate events by session and ID.

The default limit is 100 and maximum is 500. Event IDs must be positive, safe, strictly increasing integers. Zero is allowed as a cursor sentinel. A nonzero cursor must exist in that history. With `events=paged`, sessions contain summaries and a separate `eventPage` carries the selected history. Without it, `/api/state` returns full public session histories.

| Page error | Recovery |
| --- | --- |
| `SESSION_NOT_FOUND` | Refresh sessions and select an available session; `reset: true` |
| `HISTORY_INVALID` | Use legacy full-history readback; do not interpret this as an empty history |
| `LIMIT_INVALID`, `CURSOR_CONFLICT`, `CURSOR_INVALID`, `CURSOR_AHEAD`, `CURSOR_MISSING` | Replace the displayed page with the returned latest page; `ok: false`, `reset: true`, recovery action `replace-page` |

Page errors are embedded in the HTTP 200 state response. Inspect `eventPage.ok`, `error`, `reset`, and `recovery`. Direct `eventPage` calls use strict integer parsing; the HTTP handler first converts query strings with `Number`. Send plain decimal integer query values for consistent behavior.

`sessionSummary` includes identity, timestamps, status/error, loaded skills, rule names/hashes, cumulative usage, settings, desktop opt-in, event count, activity, and oldest/latest event IDs. It excludes the full event stream, model messages, journal, rule contents and read ledger. Usage is cumulative reported provider usage; it is not billing evidence.

### Project gateway configuration

The gateway listens on the separate profile `gatewayHost` port, normally 8821. Its only permitted routes are `/healthz` and `/api/gateway/chat/completions`; the completion route is unavailable on the UI listener.

The completion route requires `Authorization: Bearer <project gateway token>` and a non-streaming request with a `messages` array. The controller keeps the real provider key outside the project and forces `model: agentaus.v1`, `stream: false`, and `system_prompt_overwrite: true`. A gateway request has a 240000 ms timeout. Audit metadata is appended to `STATE/gateway-audit.jsonl`; it records timing, status, model, usage and request identifiers rather than request message bodies.

Guest applications receive the gateway URL and project token through the execution environment. Do not put the provider key in project files or copy it into gateway examples. See the [profile contract](../environment_provisioning_and_isolation/project_identity_binding_and_provisioning/project_profile_and_resource_contract.md) for tunnel ports and environment mappings.

## Persistence and recovery considerations

Sessions are stored as `STATE/sessions/<uuid>.json` using temporary-file replacement and mode 0600. The runtime loads readable session JSON at startup, reconciles pending model tool messages with the journal, and upgrades legacy `executed` results into completed journal entries. Unreadable or invalid JSON files are silently skipped by the loader; preserve the state directory before investigating missing history.

The journal records a validated call hash before execution and stores its result afterward. Reusing a completed call ID reuses its saved result. Reusing an ID with different arguments is refused; an uncertain prior execution is refused pending state inspection. These controls reduce repeated side effects within retained session state. After an interruption, inspect the actual workspace and background jobs before asking for another change.

Desktop capture, interpretation, target positioning, input, and outcome verification remain distinct checks. A capability report or permission receipt does not prove all of them work. Configure desktop mode using the [platform guide](../environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md#choose-a-capability-mode), then enable it per session.

## Source references

- [HTTP server](../../../server.mjs): listener restrictions, API routes, maintenance and gateway.
- [Runtime](../../../runtime.mjs): creation, settings defaults, persistence, Stop, run loop and compaction.
- [Event pages](../../../event-pages.mjs): summary fields, cursor validation and recovery payloads.
- [UI controls](../../../public/index.html) and [client](../../../public/app.js): visible labels, submission and polling.
