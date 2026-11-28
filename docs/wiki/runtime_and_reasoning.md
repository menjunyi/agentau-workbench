# Runtime and reasoning

The runtime and reasoning module runs project-bound coding sessions in AgentAU Workbench. It manages session settings and history, sends requests to Agentaus, records private failure diagnostics, and preserves human instructions when compacting context or recovering interrupted work.

The host controller reads and edits the configured workspace. Shell commands and application jobs execute in a dedicated Lima Linux VM. Desktop control is an optional capability with separate permissions and per-session opt-in.

```mermaid
flowchart TD
  A["Setup and validated project profile"] --> B["Bootstrap verifies binding and obtains your API key"]
  B --> C["Loopback UI and session API"]
  C --> D["Runtime and durable session history"]
  D --> E["Model transport and response validation"]
  E --> F["Agentaus endpoint"]
  E --> G["Private structural failure diagnostics"]
  D --> H["Authorized tools"]
  H --> I["Dedicated Lima Linux VM"]
  H --> J["Optional desktop adapter"]
  D --> K["Context compaction and interrupted-call recovery"]
  K --> D
```

## Installation and configuration

Start with the [installation and startup guide](environment_provisioning_and_isolation/build_deployment_and_configuration/host_setup_and_vm_maintenance.md). The configuration components have distinct roles:

| Component | What you configure or use |
| --- | --- |
| `scripts/setup.mjs` | Select your existing project workspace and installation mode. Full setup creates private configuration, prepares the dedicated VM, and verifies binding. `--prepare-only` stops before VM creation and binding. |
| `bootstrap.py` | Launch the prepared profile after verifying its resources and live binding. Enter your own Agentaus API key at the hidden terminal prompt. An explicit launch environment key is supported; `.env` is not loaded automatically. |
| `project-profile.mjs` | Validates workspace paths, ports, references, and resource identity, and renders the execution contract. It does not provision resources or grant permissions. See the [profile contract](environment_provisioning_and_isolation/project_identity_binding_and_provisioning/project_profile_and_resource_contract.md). |

Choose the capability mode before setup:

- **Coding-only:** the default, with isolated Lima execution and desktop operations unavailable.
- **macOS-native:** setup `--desktop` on macOS selects the experimental native helper. Desktop use also requires OS permissions and session opt-in.
- **Portable desktop:** setup `--desktop` on Linux or Ubuntu WSL2 selects Python adapters. Linux requires X11. Windows uses the included UI Automation backend through Windows Python; the [full WSL2 route](../wsl2-acceptance.md) passed on Windows Server 2025 x64 within its recorded scope.

Windows setup and controller commands run inside **Ubuntu WSL2**. Lima uses VZ on macOS and QEMU on Linux/WSL2. All modes retain isolated execution without an unrestricted host-shell fallback.

## Use a session

1. Complete setup and launch the prepared profile with `npm start`.
2. Supply your own API key, open the printed loopback URL, and confirm the selected workspace.
3. Create or select a session. Set Output limit, Reasoning, and Round limit while inactive, then submit a scoped task.
4. To continue after Stop or restart, inspect saved results, workspace changes, and background jobs before submitting another instruction.
5. For long sessions, stop active work, wait for cleanup, and select **Compact context**. Confirm its outcome in session status and events.

Stop preserves recorded work; it does not roll back changes or stop every background job. Compaction preserves exact active human instructions and uses deterministic controller records without a summary-model request.

## Core guide index

- [Runtime and session API](runtime_and_reasoning/runtime_and_session_api.md): session controls, settings, local routes, event polling, persistence, and the project gateway.
- [Model transport and diagnostics](runtime_and_reasoning/model_transport_and_diagnostics.md): API key configuration, model settings, response validation, and private failure investigation.
- [Context continuation and recovery](runtime_and_reasoning/context_continuation_and_recovery.md): continuation steps, interrupted tool calls, compaction, and recovery troubleshooting.

The supplied guides describe source behavior reviewed on 2026-11-28 and the [portable release design](../portable-release-design.md). The [full Windows route](../wsl2-acceptance.md) separately exercised installation, real-provider code changes, desktop actions and browser reload persistence. It adds no controller-restart, compaction or recovery acceptance; those descriptions and earlier results retain their original scope. Session status and journal completion markers alone do not establish successful tests.
Current installation and executed test evidence: [acceptance record](../acceptance.md).
