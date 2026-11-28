# Project profile and resource contract

`project-profile.mjs` validates an owner-controlled configuration and renders the paths, ports, execution contract, tunnels, and project guidance used by the runtime. It does not provision resources, execute shell commands, or grant permissions. Use [setup](../build_deployment_and_configuration/host_setup_and_vm_maintenance.md) to generate a profile, then use the [session guide](../../runtime_and_reasoning/runtime_and_session_api.md) to operate that configured project.

Source: [project-profile.mjs](../../../../project-profile.mjs), [setup](../../../../scripts/setup.mjs), and [bootstrap](../../../../bootstrap.py). See [source fingerprints](../../source_snapshot.md). The profile schema is version 1; the driver contract is `lima-landlock-single-project-v1`.

## Inspect your generated profile

1. Find `<workbench>/.local/profiles/<id>.json` from the setup output.
2. Check project identity, canonical workspace, state root, VM instance and port allocation.
3. Confirm the workspace and state root are separate and the profile is outside the model workspace.
4. Check `references` is `null` unless you have deliberately configured a separate read-only package.
5. Start with that profile using `npm start -- --profile /absolute/path/to/profile.json`.
6. Compare `/api/state` or the UI's project display with the intended project before submitting a task.

Do not change identity-bearing fields on a bound installation as a shortcut for project switching. Prepare another project profile and select it at launch. The process has one selected project; a new conversation does not change that project.

## Field guide

| Field | Meaning and validation |
| --- | --- |
| `schemaVersion` | Must be 1 |
| `project.id`, `project.label` | Stable ID and display label; profile ID supports up to 48 characters, while setup limits its ID flag to 36 |
| `paths.workspace` | Existing owner-selected code root, outside protected Workbench/state roots |
| `paths.stateRoot` | Private controller state, separate from workspace and reference root |
| `references` | `null`, or separate `root` and contained file `index`; index must not equal root |
| `runner.driver` | Exactly `lima` |
| `runner.instance` | Dedicated VM identity, generated as `agentau-<id>` |
| `runner.guestWorkspace` | Must equal the host workspace's absolute path; this is a guest copy, not a host mount |
| `runner.runtimeData` | Authoritative guest data under `/home/agentau/.local/share/` |
| `runner.controlRoot` | Job-control records under `/home/agentau/.agentau-harness-control/` |
| `ports` | `uiHost`, `gatewayHost`, `gatewayGuest`, `previewHost`, `previewGuest`; integer 1024–65535 |
| `applicationEnvironment` | 1–8 uppercase variable names mapped only to `runtimeData` or `previewGuestPort`; at least one data mapping required |
| `projectSyncExcludes` | Up to 16 unique bounded relative path patterns, added to standard exclusions |
| `discoveryOmitDirectoryNames` | Optional bounded list of names omitted from discovery; does not change authorization |
| `instructions` | Up to 12 project guidance strings, at most 24000 UTF-8 bytes each |

Paths must be absolute, normalized POSIX paths and cannot be `/` or contain backslashes, `$`, or `~`. Expand user paths before putting them in JSON. Workspace, state and reference roots cannot overlap. Guest workspace, runtime data and control paths must also be disjoint. The three host ports must differ, as must guest gateway and preview ports. The complete serialized profile must fit 65536 bytes.

The owner profile must be a regular single-link file, owned by the current UID with mode 0400 or 0600. Its parent must be owner-private. Ancestry checks reject symlinks and unsafe writable ancestors, and detect replacement during reads. Existing workspace/reference roots must be canonical. The optional reference index must be a regular, nonsymlink, single-link file.

The native authorization socket layout is planned as `STATE/native-actions/<16 hex>/s`. The UTF-8 path must fit 100 bytes even in coding-only mode. A shorter state path may be needed. Path-length compatibility is not a runtime permission check.

## Execution and data boundaries

```mermaid
flowchart LR
  A["Private owner profile"] --> B["Validate schema and safe paths"]
  B --> C["Render immutable project contract"]
  C --> D["Host controller: workspace and private state"]
  C --> E["Dedicated Lima driver"]
  C --> F["Gateway reverse tunnel"]
  C --> G["Preview forward tunnel"]
  E --> H["Guest workspace copy"]
  E --> I["Authoritative guest runtime data"]
  J["State and global VM reservations"] --> K["Live driver attestation and resource checks"]
  C --> K
  K --> L["Bound startup and job authority"]
```

The rendered driver uses guest UID 501 and `/home/agentau`. It declares no host mounts, sudo, or host-shell fallback. Code synchronization adds exclusions for `.git/`, `.agentau/`, `node_modules/`, `.npm-cache/`, `.env`, and `.env.*`; it does not follow escaping links or synchronize authoritative runtime data. Application data belongs in the guest runtime data directory rather than the synchronized code tree.

Foreground jobs may connect to the guest gateway port, cannot bind TCP, and cannot write authoritative data. Explicit background jobs may additionally bind the configured preview port and write runtime data. Neither mode may connect to the live preview. Generated guidance directs HTTP tests to isolated pathname Unix sockets and preview checks to the exact owned job ID. These are rendered enforcement/guidance contracts; actual isolation still needs guest acceptance evidence.

The gateway reverse tunnel maps guest loopback `gatewayGuest` to host loopback `gatewayHost`. The preview forward tunnel maps host loopback `previewHost` to guest loopback `previewGuest`. Rendered preview checks use GET on `/health` and `/`, without redirects or cookies and with a 65536-byte body limit.

The guest environment sets the local gateway base URL and `agentaus.v1` model. Setup maps `APP_DATA_DIR` to runtime data and `PORT` to the guest preview port. Custom environment names cannot override execution variables such as `PATH`, `HOME`, `NODE_OPTIONS`, or `LD_PRELOAD`, or reserved prefixes including `AGENTAU_`, `AGENTAUS_`, and `AWS_`. The renderer's `guestEnvironmentWithoutToken` excludes credentials; trusted execution adds the project gateway token separately.

## Fingerprints, reservations, and safe changes

The profile fingerprint covers the validated configuration. The binding fingerprint covers identity and resource-bearing fields: schema and driver version, project ID, paths, references, runner, ports, application environment, synchronization exclusions, and discovery omissions. Label and instruction changes affect the profile fingerprint but not the binding fingerprint. This distinction does not make setup overwrite existing differing files.

Binding planning requires trusted evidence of state, VM, dedicated owner-attested driver, and other reservations. It checks duplicate IDs, VM instances, overlapping roots, activation profiles and host ports across projects. A populated unbound state or existing unbound VM needs explicit matching legacy adoption evidence; planning is limited to binding metadata and does not authorize session writes, token reads, or token replacement.

Startup can inspect already activated reservations while a VM is stopped. That result explicitly has `driverVerified: false` and `mutationAllowed: false`. Bootstrap then starts the selected existing VM and obtains live activation evidence. A reservation check alone does not establish a working isolation driver.

`assertResourceBindings` compares state and VM records with the profile, verifies live driver evidence, and checks supplied tunnel routes and job authority against the binding and driver contract. It refuses mismatches rather than redirecting work to a different project.

## Configuration failures

| Error code | Configuration to inspect |
| --- | --- |
| `OVERLAPPING_PROFILE_ROOTS` | Workspace, state, reference and guest-root separation |
| `DRIVER_REQUIRES_SAME_WORKSPACE_PATH` | Host and guest workspace paths must match |
| `COLLIDING_PROFILE_PORTS` | Three distinct host ports and distinct guest gateway/preview ports |
| `PROFILE_DIRECTORY_NOT_PRIVATE`, `UNSAFE_PROFILE_FILE` | Profile ownership, modes, type, hard links and ancestry |
| `NATIVE_AUTHORIZATION_SOCKET_PATH_TOO_LONG` | Use a shorter state root in a newly prepared configuration |
| `STATE_PROFILE_MISMATCH`, `VM_PROFILE_MISMATCH` | Selected profile versus existing reservation; restore intended selection before retrying |
| `HOST_PORT_ALREADY_BOUND_TO_ANOTHER_PROFILE`, `ROOT_ALREADY_BOUND_TO_ANOTHER_PROFILE` | Choose fresh nonconflicting resources |
| `EXPLICIT_LEGACY_ADOPTION_REQUIRED` | Existing resources require reviewed migration evidence; do not delete reservations to bypass it |
| `TUNNEL_PROFILE_MISMATCH`, `JOB_PROFILE_MISMATCH` | Resource evidence must match selected binding and driver contract |

`renderGenericInstructions` describes the configured workspace, optional reference index, isolated shell, authoritative data, network limits and local-only provider gateway. Instructions guide the model; they cannot expand permissions or replace resource verification.
