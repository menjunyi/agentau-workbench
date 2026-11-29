# AgentAU Workbench

A local coding workbench powered only by [Agentaus](https://agentaus.com.au). Open the web interface, describe a task and watch the model read requirements, load skills, edit files and run checks in an isolated project. Each session preserves prompts, tool calls, results, token usage and progress.

This independently written extension follows the protocol documented in [Cheng Yu's Agentaus connector](https://github.com/chengyu2/agentaus_connector_for_claude_code). It does not launch Claude Code or send model requests to Anthropic. The upstream connector implementation is unchanged; the repository README links to this independent workbench.

## Run

On this Mac, open [the local workbench](http://127.0.0.1:8820). Release `0.1.0-e454fde3e5dd` is installed as the user LaunchAgent `com.junyi.agentau-workbench`, with an entry in the [local service directory](http://127.0.0.1:8787/). The earlier private-launcher release passed process-exit recovery; login and host-reboot recovery have not been tested. See [service handoff and recovery](service-handoff.md) before changing the running service.

For a separate manual development setup, use Node.js 22 or later, macOS, the dedicated Lima VM and an existing private credential reference with `boto3`. The bootstrap retrieves the saved Agentaus credential and passes it to Node through a private inherited pipe:

```sh
cd harness
python3 bootstrap.py
```

Defaults:

| Setting | Default |
| --- | --- |
| Web interface | `http://127.0.0.1:8820` |
| Project-only AI gateway | `http://127.0.0.1:8821/api/gateway` |
| Generated application | `http://127.0.0.1:4327` |
| Project directory | `~/Documents/GitHub/nexora-agentau` |
| Read-only requirements | `../.local/inputs/nexora/INDEX.md` |
| Session and gateway state | `.runtime/` (private, ignored) |

Set `AGENTAU_WORKSPACE`, `AGENTAU_STATE`, `AGENTAU_INPUTS` and `AGENTAU_PORT` before launch to use other directories or a different UI port. The gateway uses UI port + 1. The project server port is fixed at 4327 in the VM firewall and SSH forwarding. A different project directory also needs the matching dedicated-VM provisioning directory; the model cannot select an arbitrary host directory. Do not expose either workbench port publicly.

`bootstrap.py` loads a credential from an existing encrypted AWS SSM record when a private `.local/credential-reference.json` is configured. It verifies the account, passes the decrypted key through a private pipe and replaces itself with Node. Node reads the pipe and closes it; the real provider key is absent from its startup environment. It requires `boto3` and creates no credential records. The installed service uses a verified private launcher/reference copy outside Documents while Node reads the canonical source and workspace. The environment-key path remains a compatibility option for controlled development, not the installed credential mechanism.

## Work through the interface

1. Load a skill from the dropdown, or ask the model to list and load one. Skills are discovered on each request from `skills/`, the project's `.agents/skills/` and `.claude/skills/` directories. New project skills become available without a server edit.
2. Ask the model to confirm its environment when beginning work. The `environment_info` tool reports the fixed guest/workspace/data paths, installed local tools and output synchronization; discovery is separate from compatibility checks.
3. Ask for one concrete increment. For a large project, start with the requirements index and a coverage checklist, then implement one module at a time.
4. Review tool results and generated files. `Stop` interrupts the active request. Saved files remain available. Continue in the same session to reuse its progress.
5. Select a session explicitly to keep its choice in this tab and URL. Other tabs polling older sessions do not replace that choice. Refresh or reopen to restore it; first-upgrade tabs without a saved URL/tab choice need one explicit selection. Server restart reconciles interrupted tool calls; uncertain side effects are not automatically replayed.
6. The conversation loads the latest 100 records; select “加载更早记录” to retrieve older records without discarding durable history. Polling fetches new records for the selected session.
7. Use context compression for a long session. Compression also uses Agentaus, preserves recent tool groups and reads the durable progress note.

The latest recorded human instruction is included verbatim in each primary model request. Compression preserves the current increment's original human instructions separately from its generated summary, and reports omitted old groups instead of silently clipping JSON. Numeric round-budget metadata tells the model how many rounds remain. These controls preserve instructions; actual model compliance still requires checking the result.

Read snapshots now have a separate bounded working set. A prepared request is distinct from a response-confirmed delivery; generated summaries cannot create source evidence. After compression, the harness can restore previously confirmed, still-current read fragments missing from the direct tool messages. It reports actual included ranges and hashes, checks file versions without silently loading new text, and omits stale or over-budget portions. This is read context, not a promise to retain every generated write or skill forever. Normal use has verified five restored snapshots in a real request that received a response; reduced model calls or general efficiency have not been established.

For an existing file, the model can use `read_lines` to obtain a fresh file SHA and replace a bounded range with `replace_lines`. Each replacement array entry is one physical line; legal backslashes are preserved. Stale versions and unsafe paths are rejected. Text reads are bounded to regular UTF-8 snapshots up to 2 MiB. Real inventory, versioned edits and source readback passed in the operator's ordinary task; broader long-task usability remains under review.

The output limit defaults to 16,384 tokens and reasoning to `none`, following live tool-call diagnostics. A blank, filtered or truncated reply stays incomplete. An empty response reports only that response's lack of a new local action; previously saved results remain. Failure evidence is a private bounded projection of types, lengths, hashes and finite metadata, not stored provider prose or raw error HTML. This does not change successful request bytes or add retries. The harness uses an explicit `finish_turn` tool to distinguish a delivered increment, missing input and blocked work. This status is not independent product acceptance.

## Isolation

File tools validate real paths and reject symlink escapes. Shell commands run only in the dedicated **agentau-only** Linux VM, with no host mounts, guest agent, SSH agent forwarding, sudo or host-shell fallback. The VM can reach only the fixed Agentaus gateway tunnel and its own application port. Its firewall rejects production host services and external network connections.

Each shell command now receives a separate kernel signal domain. Foreground coding/tests can write workspace and temporary file contents, connect only to the Agentaus gateway on TCP8821, and cannot bind TCP or connect to live TCP4327. Use isolated data with a temporary pathname Unix socket for HTTP tests. Explicit background mode additionally permits authoritative-data content writes and bind4327; it still cannot connect to4327. Use exact process IDs with `stop_process` and `preview_status`. The preview tool verifies the owned listener before and after fixed GET /health and /, without cookies, arbitrary targets or redirects. A trusted supervisor installs protection before readiness, tracks stable process identity and cleans its own descendants on Stop/timeout.

These boundaries cover direct cross-job signals and accidental live TCP tests. They do not constrain chmod/chown/timestamps or every pathname Unix IPC proxy. Background mode deliberately grants additional rights and is not a malicious-job isolation guarantee. Existing live servers require independently checked host-side identity for controller stop; guest-writable PID files do not authorize signals.

The controller synchronizes code before and after shell execution with `--safe-links`; it never follows escaping symlinks. Special/device files are excluded, so a guest-created named pipe cannot be copied into host controller read paths. Regular binary outputs still synchronize. A shared workspace queue serializes controller edits and both synchronization directions across sessions. `.git`, `.agentau`, `node_modules`, `data`, `.npm-cache` and `.env` files are excluded. Runtime data has one authoritative location, `/home/agentau/.local/share/nexora-agentau/data`, outside code synchronization. New code synchronization cannot overwrite that live data. The old host development data remains untouched and is not automatically migrated.

The VM configuration is [scripts/vm-agentau.yaml](../scripts/vm-agentau.yaml). It uses 2 CPUs, 2 GiB RAM and a 20 GiB sparse disk. The controller verifies a root-owned readiness marker before executing a command. Direct dependency downloads are disabled for the model user; required local tools are installed through reviewed root provisioning. When a dependency is missing, report it for controlled installation rather than enabling general network or sudo access.

An earlier host Seatbelt implementation failed a numeric `kern.procargs2` process-environment isolation test. It was replaced by the VM. The legacy test remains available through `npm run test:legacy-audit` to reproduce that known failure; no production tool routes to that legacy runner.

The generated backend receives a project gateway token, not the provider key. Keep it server-side. The gateway accepts only non-streaming Chat Completions and always forwards to the fixed Agentaus endpoint. It has no control-plane routes and no alternative-provider fallback. Session files and input requirements remain private. Review generated code, data, logs and secrets before publishing it.

## Desktop tools

The optional **AgentAU Computer** helper uses local macOS Vision OCR to return text and desktop coordinates, then submits mouse/keyboard events. `computer_observe` can additionally request Agentaus's built-in `agentaus_image_analyse` tool with `analyse_image: true`. This is the provider's image-tool interface; ordinary Chat Completions image messages are not used. OCR coordinates and the provider's screenshot interpretation remain distinct.

[Provider capabilities](provider-capabilities.md) records the native image payload and the upstream `web search this:` convention. Search and image support remain separate from their actual task acceptance.

Select `电脑权限` to open the visible **AgentAU Computer** permission window. Starting this window does not request either permission. After review, use its separate Screen Recording and Accessibility buttons and the normal macOS prompts. Close the window to return a receipt. This preparation does not enable model control; enable computer control separately when the session is idle. The app bundle is `.runtime/AgentAU Computer.app`, with stable identifier `com.junyi.agentau-computer`. Missing permissions are reported as unavailable. The helper captures only for an explicit observation, removes its temporary image and returns the observation. Live desktop/image-analysis acceptance is still pending.

Build the helper with `node scripts/build-computer.mjs` on macOS. Its app bundle stays in the ignored private runtime directory. Computer-control acceptance is separate from coding-tool acceptance.

## Checks and evidence

```sh
npm test
```

The default tests use local fixtures and mocked model replies. They check file/skill symlink containment, private-FD credential loading, schema validation, journal recovery, Stop and context-compression locking. `npm run test:vm` separately tests the provisioned VM and fixed gateway tunnel. The historical failed host-boundary test is separate and explicitly identified. Actual Agentaus requests and interface operation are recorded separately in the acceptance report.

See [requirements](prd.md), [design](design.md), [implementation plan](plan.md), [feedback](feedback.md) and [acceptance](acceptance.md).
