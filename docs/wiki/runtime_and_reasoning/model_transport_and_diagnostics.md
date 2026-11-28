# Model transport and diagnostics

AgentAU Workbench sends conversation requests to Agentaus through `model.mjs`. `model-diagnostics.mjs` records bounded, private structural evidence when a response fails transport or message checks. Use this guide to configure model access, choose response settings, and investigate a failure without exposing provider response text in the task log.

Start with the [guide index](../index.md), [installation and bootstrap guide](../environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md), and [project profile contract](../environment_provisioning_and_isolation/project_identity_binding_and_provisioning/project_profile_and_resource_contract.md). Session controls and the project gateway are covered in the [runtime and session API guide](runtime_and_session_api.md).

## Source and verification scope

This page was generated on 2026-11-28 from [model.mjs](../../../model.mjs), [model-diagnostics.mjs](../../../model-diagnostics.mjs), [config.mjs](../../../config.mjs), [runtime.mjs](../../../runtime.mjs), and [server.mjs](../../../server.mjs). Installation details were checked against [scripts/setup.mjs](../../../scripts/setup.mjs), [bootstrap.py](../../../bootstrap.py), [project-profile.mjs](../../../project-profile.mjs), and the [portable release design](../../portable-release-design.md). The source was reconciled against commit `e0eb9b571d09aa0d62415b65c4d4342236a934ae`. See [source fingerprints and verification limits](../source_snapshot.md).

The optional response-format path was reconciled against `7986c41`, and bounded empty-primary-reply recovery against `e2a18c5`, on 2026-11-29. Other sections retain their earlier review scope. This documentation edit did not execute installation, provider requests, Lima isolation or desktop acceptance; see the [acceptance record](../../acceptance.md) for separately executed results.

## 1. Prepare the installation and enter your own key

Choose the installation mode before running setup:

| Mode | Selection and boundary |
| --- | --- |
| Coding-only | Setup default. Coding uses a dedicated Lima Linux VM; desktop capture/input is unavailable. |
| macOS-native | `--desktop` on macOS builds or inspects the native helper and verifies its signature. Desktop use additionally requires OS permissions and per-session opt-in. |
| Portable desktop (`portable-desktop`) | `--desktop` on Linux or Ubuntu WSL2 selects the Python adapter path. Linux requires X11. Windows desktop bridging calls the included `windows_backend.py` through Windows Python. Native fixture checks and the [complete Windows Server 2025 WSL2 route](../../wsl2-acceptance.md) have separate acceptance evidence. |

Windows controller commands run inside Ubuntu WSL2; native PowerShell setup is rejected. Setup selects VZ on macOS and QEMU on Linux, including WSL2. All modes retain isolated Lima execution, with no unrestricted host-shell fallback. Desktop mode does not change the provider endpoint or supply an API key.

Follow the installation guide for platform prerequisites, then run these commands from the Workbench checkout, replacing the path and ID with your own existing project:

```sh
npm run setup -- --doctor
npm run setup -- --workspace /absolute/path/to/my-project --id demo
npm start
```

For a fresh desktop installation, add `--desktop` to setup. Setup writes private owner-local profiles, state paths, a core locator and Lima configuration. It creates/starts the dedicated VM and verifies binding. `--prepare-only` stops before VM creation/start and binding; complete setup before launching. Existing configuration must match, so changing flags is not a mode migration. The [setup guide](../environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md#setup-options-and-outputs) documents each flag, generated artifact, and recovery boundary.

At the hidden `Agentaus API key (input hidden):` prompt, enter your own Agentaus key. This prompt occurs after bootstrap verifies the selected profile, reservations, VM and live activation. An earlier startup failure can prevent the prompt from appearing.

Bootstrap checks credentials in this order:

1. A nonempty `AGENTAUS_API_KEY` in the launch environment.
2. An explicitly configured `AGENTAU_CREDENTIAL_REFERENCE`, which enables the optional AWS SSM lookup and account check. This requires `boto3` and is unnecessary for an ordinary portable installation.
3. The hidden prompt, when standard input is an interactive terminal.

Without a key, noninteractive startup fails. `.env.example` is a placeholder; this launch path does not automatically load `.env`. Keep the key outside the project and out of task text and reports.

Bootstrap passes the selected key through an inherited pipe, removes inherited environment variables whose names contain its credential-related filter strings, and replaces itself with Node. `config.mjs` reads and closes `AGENTAUS_KEY_FD`, or reads `AGENTAUS_API_KEY` when no descriptor is supplied, then removes both key variables. The key remains available to the controller in memory. To replace it, restart with the new key through the supported launch path; these modules provide no live key-update control.

The selected profile controls workspace, private state, ports, VM identity and runtime-data paths. `project-profile.mjs` validates and renders that contract; it does not execute commands or grant permissions. Its generated guidance directs guest AI requests through the local gateway and keeps authoritative application data separate from synchronized code. See the [profile guide](../environment_provisioning_and_isolation/project_identity_binding_and_provisioning/project_profile_and_resource_contract.md) before changing bound resources.

## 2. Choose model settings and submit a task

Open the Workbench URL printed by setup, confirm the intended project, and create or select a session. Stop an active session before changing its settings. Use the session controls described in the [session guide](runtime_and_session_api.md), then submit a small task against a disposable project for installation acceptance.

| Setting | Default and effect |
| --- | --- |
| Output limit | `maxTokens: 16384`, sent as `max_completion_tokens`. The settings endpoint bounds values to 512–32768. This is a requested limit, not a promised output length. |
| Reasoning effort | `none`; the settings endpoint accepts `none`, `low`, or `high`. |
| Tool choice | Transport default `auto` when tools exist; forced to `none` when the tool list is empty. The ordinary runtime supplies its tool schemas. |
| Parallel tool calls | Explicitly `false` when tools exist; omitted otherwise. Tool authorization and execution remain runtime responsibilities. |
| Timeout | 240000 ms. A caller cancellation signal is combined with this timeout. |

`completion()` itself does not clamp token limits or validate effort/tool-choice options; the session endpoint supplies the user-facing settings checks. It always requests model `agentaus.v1`, `stream: false`, and `system_prompt_overwrite: true`. The endpoint is fixed in config as `https://agentaus.com.au/api/v1/chat/completions`; this source provides no endpoint/model environment override.

`completion()` also accepts an optional `responseFormat` value and forwards it as `response_format` only when supplied. The native-image caller uses this path for a strict seven-field schema tied to the exact capture, image digest, display and eligible native target IDs, while retaining `agentaus_image_analyse` and required tool choice. The provider documents [JSON-schema response formatting](https://agentaus.com.au/eng/docs/developers/chat-completions-api#response_format). Ordinary coding calls omit this option and retain their existing wire format. Transport forwarding does not validate the analysis: the [desktop observation contract](../authorized_execution_and_evidence/desktop_observation_and_authorization.md#structured-native-image-response) separately rejects malformed JSON, identity/target mismatches and boxes outside the image before accepting an observation.

A small output budget can truncate a response. If the runtime reports a truncated tool call, continue with a smaller change, as the error directs. Increasing the output limit does not repair malformed responses or grant tools permission.

## Architecture and dependencies

```mermaid
flowchart LR
  A["Setup: profile and dedicated VM"] --> B["Bootstrap: verify binding and obtain own key"]
  B --> C["Config: endpoint, key, private state, redaction"]
  C --> D["Model transport"]
  R["Session runtime"] --> D
  D --> P["Agentaus HTTPS endpoint"]
  P --> D
  D --> V["Message validation"]
  V --> R
  D --> F["Diagnostic recorder"]
  V --> F
  F --> S["Private state/model-failures JSON"]
  R --> T["Runtime call validation and authorized execution"]
```

| Component | Responsibility |
| --- | --- |
| `config.mjs` | Selects the project, exports endpoint/key/state and redacts the configured provider key and gateway token. |
| `completion()` | Serializes the request, performs one POST, reads the response, handles HTTP/JSON/message-presence failures and records truncation. |
| `validateMessage()` | Checks the first choice's message and returns the normalized assistant message or a categorized error. |
| `requestReceipt()` | Captures request hashes, byte counts, message/tool counts and allowlisted settings/tool metadata. |
| `recordModelFailure()` | Validates private storage, projects structural response metadata, bounds record size and writes one exclusive file. |
| `count()` | Accepts only nonnegative safe integers; invalid numeric diagnostic values become `null` or are omitted by their caller. It does not estimate token usage. |
| `runtime.mjs` | Builds context, accounts for usage, checks cancellation, validates messages and calls, and governs execution. |

The transport imports config and diagnostics. Diagnostics imports only Node filesystem, path and crypto modules. It has no model request or tool-execution dependency. Context preparation and recovery belong to the runtime; the supplied module tree groups them under context continuation and recovery, documented in [context continuation and recovery](context_continuation_and_recovery.md). Use the [session guide](runtime_and_session_api.md) for operation guidance.

## Request, validation and dispatch flow

```mermaid
sequenceDiagram
  participant R as Session runtime
  participant M as Model transport
  participant P as Agentaus
  participant D as Diagnostics
  R->>M: completion(messages, tools, signal, settings)
  M->>P: POST serialized JSON with bearer key
  P-->>M: HTTP status and response body
  M->>M: Read text, build request receipt, parse JSON
  alt HTTP, JSON or message-presence failure
    M->>D: Attempt private structural record
    D-->>M: Diagnostic ID if saved
    M-->>R: Sanitized failure
  else Response available
    opt First choice finish_reason is length
      M->>D: Record truncated_completion
    end
    M-->>R: Parsed provider response
    R->>M: validateMessage(response)
    M-->>R: Normalized message or categorized failure
    R->>R: Check truncated tool calls and runtime call contracts
  end
```

`completion()` returns the provider response, not the normalized message. The primary runtime calls `validateMessage()` before confirming source delivery, records reported usage even for an invalid reply, and checks cancellation before dispatch or recovery. A successful normalized message has `role: "assistant"`, string content or `null`, and `tool_calls` only when nonempty. Provider reasoning, refusal and extra fields are not copied into that normalized message.

Validation rejects non-string content except `null`/missing, `content_filter`, non-array tool calls, and a response with neither nonblank content nor tool calls. It does not validate every tool-call name, argument or identifier. Those checks occur later in runtime recovery/call validation. A nonempty array can therefore pass message validation while containing an invalid call.

Only `choices[0]` drives completion behavior. Other choices may appear in bounded diagnostic metadata. An unknown finish reason alone does not reject a message with usable content. `finish_reason: "length"` records a diagnostic but does not itself make `completion()` throw. The runtime separately rejects truncated tool calls before executing them; truncated text can remain usable.

The diagnostic error wording says that this response dispatched no new local tool action and earlier saved results are retained. This refers to the rejected response. It does not roll back earlier actions or prove whether a provider-side tool ran.

### One bounded empty-primary-reply retry

The custom-tool runtime can retry once per run when validation throws a typed `ModelResponseError` with `modelFailureCategory: "empty_completion"` and the actual envelope has exactly one assistant choice, finish reason `stop`, blank/null/missing content, `tool_calls` absent, null or an empty array, no legacy function call and no refusal. At least one round must remain. The retry consumes the next existing `maxSteps` round; it does not extend that budget. A second empty response, even after a successful intervening round, remains an error.

The empty response is not appended as an assistant/tool message and dispatches no local tool. Earlier messages and journaled results remain intact; the retry uses normal context preparation rather than replaying actions. Reported usage includes the empty reply, and its private structural diagnostic is retained when safe storage succeeds. Only a valid, uncancelled primary response can confirm source delivery. A fixed visible status announces the one retry; the runtime yields and checks Stop before another request.

This is a primary conversation-loop recovery. Image analysis, native actions, HTTP failures, filtered/truncated replies, explicit refusals, malformed content and ambiguous envelopes are not automatically retried by this rule. The transport and diagnostic recorder still issue no retry of their own. The next reply can fail or require a new observation; recovery does not clear desktop verification or establish task success.

## 3. Investigate a failed response

1. Read the session error and note its category/message and diagnostic UUID, if shown. HTTP errors include status and elapsed time while withholding response details.
2. Find the selected profile's `paths.stateRoot`. Setup defaults it to `~/.local/share/agentau-workbench/p/<id>`; do not assume that path for a custom profile.
3. Inspect `<stateRoot>/model-failures/<UUID>.json` locally. Check `category`, `status`, `elapsedMs`, `observed`, and request settings before retrying.
4. Compare counts, lengths and hashes to determine whether failures repeat with the same request/response structure. Diagnostic files cannot reconstruct the prompt or provider body.
5. Correct the indicated setting, key, connection or task size, then continue through the normal session UI. The transport and recorder send no additional request themselves; the primary runtime has only the bounded empty-stop retry described above.

| Category or symptom | Meaning and next step |
| --- | --- |
| No Agentaus API key is configured | No request was sent. Restart through bootstrap with your own key. |
| `http_error` | Non-success HTTP status. Check the status and provider access; a 401/403 warrants checking key/account authorization. Response error text is withheld. |
| `non_json_response` | A successful HTTP response could not be parsed as JSON. Inspect structural evidence and service/network conditions. |
| `missing_message` | First-choice message absent or invalid. Retry only after considering service compatibility. |
| `unsupported_content_type` | Content was neither string, null nor missing. The consumer expects text content. |
| `filtered_completion` | First choice reports `content_filter`. Review the task before resubmission. |
| `malformed_tool_calls` | The tool-call container has an unsupported type. Individual call failures are checked elsewhere. |
| `empty_completion` | Neither nonblank text nor a nonempty tool-call array was supplied. The primary runtime retries only the eligible single-assistant `stop` case once within its remaining round budget; reasoning-only content does not satisfy validation. |
| `truncated_completion` | Provider reported `length`. Check whether the runtime blocked a truncated tool call; reduce task size. |
| `invalid_completion` | Fallback category for unexpected message-validation errors. |
| Fetch failure, cancellation or timeout | Fetch/body-read exceptions propagate outside the diagnostic-recording path. A private file is not guaranteed. |
| Failure without a diagnostic ID | Storage may have been refused or writing failed. The model error still propagates; inspect private directory ownership/mode without loosening safeguards. |

A successfully saved record is reused for the same response object through a `WeakMap`. If truncation was recorded before a later validation error, that existing record/ID is reused and can retain category `truncated_completion`. A truncation diagnostic on an otherwise accepted response does not necessarily appear as an error ID in the task log.

## Private diagnostic format and storage

```mermaid
flowchart TD
  A["Failure or truncation observed"] --> B["Verify canonical owner-only state directory"]
  B --> C["Verify or create private model-failures directory"]
  C --> D["Normalize request receipt and project response structure"]
  D --> E{"Encoded record at most 65536 bytes?"}
  E -->|No| F["Reduce node, choice and tool detail budgets"]
  F --> E
  E -->|Yes| G["Write UUID JSON exclusively with mode 0600"]
  B --> H["Refuse unsafe storage"]
  C --> H
  F --> I["Fail if final projection still exceeds bound"]
```

State must be its canonical real path, a directory owned by the current UID with mode exactly `0700`. The diagnostic subdirectory has the same ownership/mode requirement and must not be a symlink. New files use UUID names, exclusive `wx` creation, and mode `0600`. Record encoding is capped at 65536 bytes. These checks use POSIX identity/mode APIs, consistent with the Linux/WSL2 controller path.

Version 2 records contain:

| Area | Stored evidence |
| --- | --- |
| Envelope | Timestamp, allowlisted category, HTTP status 100–599 or null, elapsed milliseconds rounded within a 24-hour bound. |
| Request | Allowlisted settings, exact serialized body SHA-256 and UTF-8 size, message/tool hashes and counts, up to 32 sanitized tool entries. |
| Observed response | Content/container types, content UTF-16 length, tool-call count, recognized finish reason, supported usage counters. |
| Response projection | Types, counts, lengths, hashes, selected choice/message/tool structures, hashed unknown keys and values. |
| Policy | `rawResponseText: null`, no additional request, no diagnostic local action, and `providerToolExecution: "not_inferred"`. |

`responseBytes` measures decoded response text reencoded as UTF-8, not compressed network bytes. Content lengths use UTF-16 units where labeled. Request-body and message/tool hashes cover the serialized request data without redaction; response hashes apply the configured redactor before hashing. Hashes are comparison metadata, not encryption or an anonymization guarantee.

The projection preserves only allowlisted literal model names, roles, tool types/names, finish reasons, settings and numeric counters. Arbitrary text, unknown keys and tool arguments are represented structurally. `safeRequest()` rebuilds caller metadata through an allowlist and checks hash formats rather than copying arbitrary fields. Unknown tool-name shapes from the initial receipt are not copied into the final sanitized tool list.

Shape traversal stops at depth 2 and selects at most four entries per array/object. Encoding attempts use node/choice/tool limits of `128/8/16`, then `32/2/4`, then `0/1/1`; `responseShapeTruncated` marks omitted shape detail. Token usage accepts known nonnegative safe-integer counters, including selected cached/reasoning/audio/prediction details. The recorder does not calculate missing usage.

No retention cleanup or diagnostic-download endpoint is implemented by these two modules. Treat the files as private support evidence and review them before sharing.

## Project gateway boundary

Applications inside the isolated VM use the project gateway URL and token rendered by the project execution environment. The controller holds the provider key. The gateway handler in `server.mjs` performs its own upstream `fetch`; it does not call `completion()` or `recordModelFailure()`. A gateway request therefore does not automatically produce this module's private failure envelope.

For gateway authentication, port routing, status and response behavior, use the [gateway section of the session guide](runtime_and_session_api.md). For VM networking and token placement, use the [project profile contract](../environment_provisioning_and_isolation/project_identity_binding_and_provisioning/project_profile_and_resource_contract.md#execution-and-data-boundaries). Keep normal session transport, application gateway checks, and live platform acceptance as separate verification results.

## Documentation checks

Local links, section anchors, fenced blocks, required content and recorded source fingerprints were checked after writing. The three Mermaid diagrams received syntax review against the requested label/message rules. Mermaid rendering validation was unavailable because no local `mmdc` executable or validator tool was available. These documentation checks do not add application or platform acceptance; separately executed results retain their own revision and scope.

Current installation and executed test evidence: [acceptance record](../../acceptance.md).
