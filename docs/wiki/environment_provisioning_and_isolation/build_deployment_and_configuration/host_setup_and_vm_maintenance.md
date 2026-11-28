# Installation, host setup, and startup

Use `scripts/setup.mjs` to prepare an owner-private project profile and a dedicated Lima VM, then launch with `npm start`. The default installation provides coding tools. Add desktop capability only when the host adapter and its prerequisites are available.

This guide follows the [portable release design](../../../portable-release-design.md) and the inspected [setup source](../../../../scripts/setup.mjs), [launcher](../../../../scripts/start.py), and [bootstrap](../../../../bootstrap.py). Use the [adapter guide](../../../../desktop/README.md) for current desktop dependencies and the [acceptance record](../../../acceptance.md) for platform evidence. See the [source snapshot](../../source_snapshot.md) for freshness and verification limits. Return to the [index](../../index.md) or continue to [session operation](../../runtime_and_reasoning/runtime_and_session_api.md).

## Choose a capability mode

| Host | Default coding mode | With setup `--desktop` | Verification limit |
| --- | --- | --- | --- |
| macOS, ARM64 or x86-64 | Dedicated Linux VM using Lima VZ | `macos-native`: builds or verifies `AgentAU Computer.app` | Native control is experimental; signature verification and permission checks do not prove capture or input acceptance |
| Linux, ARM64 or x86-64 | Dedicated Linux VM using Lima QEMU | `portable-desktop`: Python adapter for a logged-in X11 desktop | Wayland global input is rejected; current capture path requires one active monitor |
| Windows through Ubuntu WSL2 | Run the Linux controller and Lima QEMU inside Ubuntu WSL2 | `portable-desktop`: Windows Python via Windows PowerShell | Complete installation, provider coding and desktop route passed on Windows Server 2025 x64; see [the tested scope](../../../wsl2-acceptance.md) |
| Native Windows PowerShell | Unsupported for the controller/setup | Controller setup is rejected | Setup directs users to Ubuntu WSL2 |

`coding-only` makes desktop unavailable, with each new session's desktop opt-in false. `macos-native` verifies a core helper bundle and signature. `portable-desktop` stores the Python adapter choice; the routed desktop doctor checks OS dependencies and current graphical-session readiness. These installation modes are separate from the per-session **Desktop control** checkbox.

## 1. Prepare the host

Use your regular user account. Setup refuses root. Install Node.js 22 or later, npm, Lima (`limactl`), and the required host executables `/usr/bin/ssh`, `/usr/bin/rsync`, and `/usr/bin/python3`. Preview listener verification also needs `lsof` at a supported system path.

The shipped VM template requires Lima 2.2.0 or later. It requests two CPUs, 2 GiB RAM, and a 20 GiB disk, and pins an Ubuntu 26.04 image and digest. Setup renders the architecture-specific image for ARM64 or x86-64. macOS uses VZ and vsock; Linux/WSL2 uses QEMU without vsock. Do not pass the raw template directly to `limactl`.

On Windows, first install Ubuntu as a WSL2 distribution and verify `VERSION 2` with `wsl --list --verbose`, then run all Workbench setup and launch commands in its Linux terminal. The QEMU process runs within that environment. `/dev/kvm` availability depends on the machine. Doctor and full setup require read/write access when the device exists; add the regular user to the `kvm` group and start a new login session when needed. If the device is absent, doctor reports slower TCG software virtualization. The [tested Windows host](../../../wsl2-acceptance.md) used functioning nested KVM; that result does not test TCG or every WSL2 host.

For macOS desktop mode, the build script also requires `/usr/bin/swiftc` and `/usr/bin/codesign`. It compiles the helper and uses an ad-hoc signature, then verifies that signature. This is not evidence of notarization or desktop permission acceptance.

Run from the Workbench checkout:

```sh
node --version
limactl --version
npm run doctor
```

If Lima is not on `PATH`, set its absolute executable path before running these commands:

```sh
export AGENTAU_LIMACTL=/absolute/path/to/limactl
npm run doctor
```

Doctor resolves Lima and reports platform, architecture, Node version and missing prerequisite paths. Linux/WSL2 also reports a `virtualization` object with the selected accelerator and KVM presence/access. Access checks alone do not establish a working VM. On supported controller hosts it reports `desktopSupported: true`, `desktopEnabledByDefault: false`, and `desktopModes`: `macos-native` on macOS, or `linux-x11` and `windows-via-wsl2` on Linux/WSL2. These fields describe supported installation paths; use the routed desktop doctor below to check current adapter dependencies. Setup doctor does not create a VM or test the provider, VM isolation, capture or input.

## 2. Prepare a project

Choose an existing project directory outside the Workbench checkout and outside the Workbench state root. Setup does not create the workspace. Use a fresh ID starting with a lowercase letter, with at most 36 lowercase letters, digits, or hyphens.

The examples use `/absolute/path/to/my-project` as a placeholder. Replace it with your actual existing directory. First prepare the configuration without creating or starting a VM:

```sh
npm run setup -- --workspace /absolute/path/to/my-project --id demo --prepare-only
```

This creates local profile/configuration files, selects the profile, and writes a coding-only core locator. It writes configuration before returning. With `--desktop`, it can also build the macOS helper or write a portable-desktop locator even in prepare-only mode.

To complete the default coding-only installation, rerun with the same values and omit `--prepare-only`:

```sh
npm run setup -- --workspace /absolute/path/to/my-project --id demo
```

To choose desktop mode for a fresh installation, include `--desktop` in both preparation and completion commands:

```sh
npm run setup -- --workspace /absolute/path/to/my-project --id demo --desktop --prepare-only
npm run setup -- --workspace /absolute/path/to/my-project --id demo --desktop
```

The core locator is shared across projects in this checkout. Existing configuration must match exactly; toggling `--desktop` on an already prepared checkout can fail with “Existing configuration differs or is unsafe.” Setup does not migrate the mode automatically. Follow the [mode-change instructions](../../../desktop.md) and preserve project bindings and session state.

### Setup options and outputs

| Option | Behavior |
| --- | --- |
| `--workspace PATH` | Required existing directory, resolved to a real absolute path |
| `--id ID` | Required project ID; also names profile, state directory and VM |
| `--port PORT` | UI host port, default 8820; integer 1024–65435 |
| `--desktop` | Select native macOS or portable Linux/WSL2 desktop installation mode |
| `--prepare-only` | Write configuration and selected profile, then return before VM creation/start and binding |
| `--resume` | Allows attested reuse of an owner-controlled running VM after a partial installation when its state binding is absent |
| `--doctor` | Check host prerequisites and report configuration-independent host facts |
| `--help` | Print usage; unknown/incomplete flags are rejected |

The default port allocation is UI 8820, gateway 8821, and preview 8920. With `--port 9020`, these become 9020, 9021, and 9120. Guest gateway and preview ports remain 8821 and 4327. For a newly created VM, setup checks the three host ports are free.

| Artifact | Location |
| --- | --- |
| Owner profile | `<workbench>/.local/profiles/<id>.json` |
| Selected profile pointer | `<workbench>/.local/selected-profile` |
| Rendered Lima YAML | `<workbench>/.local/<id>.yaml` |
| Shared core locator | `<workbench>/.local/core-installation.json` |
| Project state | `~/.local/share/agentau-workbench/p/<id>` |
| Dedicated VM | `agentau-<id>` |
| Guest authoritative data | `/home/agentau/.local/share/<id>/data` |

Configuration writes use owner-only files and refuse unsafe ownership, symlinks or differing existing contents. Full setup creates private state/reservation directories, validates and creates a missing VM, starts it if necessary, and invokes trusted startup binding verification. It prints the Workbench and preview URLs after that function returns. Preview transport still requires an owned application job and its own verification.

VM creation allows up to 60 minutes and shows Lima's progress and errors directly. The separate startup and guest provisioning limits still apply. If creation reaches its deadline, setup preserves the profile and any partial VM and reports how to inspect it. Start only your own partial instance, then rerun the same setup command with `--resume`; a matching running-VM project marker is still required before binding.

```mermaid
flowchart TD
  A["Parse setup flags"] --> B["Validate host, Node, owner and workspace"]
  B --> C["Write private profile and core locator"]
  C --> D["Render architecture-specific Lima configuration"]
  D --> E["Select profile"]
  E --> F{"Prepare only?"}
  F -->|Yes| G["Return without VM creation or start"]
  F -->|No| H["Inspect existing instance and host ports"]
  H --> I["Validate and create missing VM"]
  I --> J["Start selected VM if needed"]
  J --> K["Attest driver and verify project binding"]
  K --> L["Print launch instructions"]
```

An existing VM without the expected installation binding is refused by default. `--resume` requires it to be running and pass driver attestation. It is not permission to adopt an arbitrary VM or change an existing project's identity. See the [profile contract](../project_identity_binding_and_provisioning/project_profile_and_resource_contract.md) for reservations and binding checks.

## 3. Startup and private API key entry

From the Workbench checkout:

```sh
npm start
```

To select an already prepared profile explicitly:

```sh
npm start -- --profile /absolute/path/to/workbench/.local/profiles/demo.json
```

`start.py` reads either `--profile` or `.local/selected-profile`, sets `AGENTAU_PROFILE` and `AGENTAU_AUTOSTART_VM=1`, then replaces itself with `bootstrap.py`. It does not create a missing VM.

Bootstrap performs these checks before starting the HTTP server:

1. Resolve Node and require an owner-selected profile.
2. Run `project-contract.mjs` to inspect the profile and verified core installation; compare any expected binding/core fingerprints.
3. Run `project-reservation.mjs` to verify existing state and VM reservations and global conflicts. This check deliberately does not claim live driver verification.
4. When autostart is enabled, find the selected Lima instance and start it only if it is stopped. Refuse a missing or non-startable instance.
5. Run `project-activate.mjs` and require verified binding, driver, profile and core fingerprints.
6. Obtain your own Agentaus key, pass it to Node through an inherited pipe, and replace the process with `server.mjs`.

When no environment key or explicit credential reference is configured, an interactive terminal displays `Agentaus API key (input hidden):`. Enter your own key there. Noninteractive startup without a key fails. Do not paste keys into chat, project files, example files, or issue reports.

`AGENTAUS_API_KEY` is an alternative for an explicitly managed launch environment. The shipped `.env.example` is a placeholder; the inspected launch path does not load `.env` automatically. Prefer the hidden prompt for an interactive installation.

An explicitly configured `AGENTAU_CREDENTIAL_REFERENCE` activates an optional AWS SSM path that requires `boto3`, verifies the AWS account, and reads that selected parameter. This is not needed for a portable first-run installation. Bootstrap strips inherited variable names containing `API_KEY`, `AUTH_TOKEN`, `SECRET_ACCESS`, or `SESSION_TOKEN` before exec. The Node config reads and closes the key pipe and removes its key variables. That targeted filtering does not promise removal of every possible credential in an arbitrary parent environment.

Bootstrap reports only `AgentAU could not start: <exception type>` on failure. Check prerequisites, profile and reservation state before retrying; the underlying subprocess may also print diagnostics. Avoid publishing raw environment values or private files while diagnosing startup.

## 4. Optional desktop prerequisites

On macOS, `--desktop` builds `.runtime/AgentAU Computer.app` if absent, inspects its inventory and signature, and records hashes in the shared core locator. The build itself does not launch/register the app or request permissions. After startup, use **Desktop permissions** and enable **Desktop control** for the intended session. Screen Recording and Accessibility checks concern the exact helper identity; verify capture and input separately.

On Linux, the source adapter requires the following packages and a logged-in X11 session with a working window manager, `DISPLAY`, and AT-SPI bus:

```sh
sudo apt-get install python3-pyatspi python3-venv xdotool
python3 -m venv --system-site-packages desktop/.venv
desktop/.venv/bin/python -m pip install -r desktop/requirements.txt
```

Run these commands in the desktop host environment from the Workbench checkout. The virtual environment reads the system AT-SPI package; Pillow and mss come from `desktop/requirements.txt`. The adapter selects `desktop/.venv/bin/python3` when present. The capture path requires one active monitor, and Wayland sessions are refused. Inspect the routed check-only report with:

```sh
node --input-type=module -e "import {inspectPortableDesktopCapability as doctor} from './portable-desktop.mjs'; console.log(JSON.stringify(doctor(),null,2))"
```

For WSL2, install the Windows Python dependencies as described in the [adapter guide](../../../../desktop/README.md#windows). The routed Node doctor uses Windows interoperability, `/usr/bin/wslpath`, Windows PowerShell at `/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe`, and Windows Python via `py -3`. The implemented `windows_backend.py` uses UI Automation, mss/Pillow capture and ordinary SendInput events. A Linux Python doctor under WSL does not exercise this Windows route.

Portable permission requests report dependency checks; they do not grant OS permissions or automatically enable session control. `/api/state` reports the selected mode and capability reason, and deliberately reports `nativeVision.desktopAccepted: false`.

## Troubleshooting and maintenance boundaries

| Symptom | Action |
| --- | --- |
| Lima unavailable | Install it or set an absolute executable in `AGENTAU_LIMACTL` |
| Required prerequisite missing | Install the exact reported system executable; rerun doctor |
| Port already in use | Choose a fresh ID and free three-port allocation; do not silently reuse another project's ports |
| Existing configuration differs | Compare the saved profile/mode and exact flags; setup refuses overwrite rather than migrating |
| Existing VM lacks binding | Use a fresh ID, or `--resume` only for your own running partial installation |
| Profile ownership/path error | Correct the owner-private canonical paths; do not loosen validation |
| Missing VM at startup | Complete setup first; bootstrap only starts an existing reserved VM |
| Desktop disabled/unavailable | Check installation mode and runtime capability reason, then per-session opt-in |
| Session stopped but a job still runs | Stop the owned background process separately; session Stop is not VM shutdown |

Setup prepares installations; it does not migrate existing bindings. `scripts/vm-maintenance.mjs` and the service staging/install/update scripts are separate administrative paths. This guide does not prescribe updating an existing installation before that path has its own reviewed runbook and acceptance evidence. Preserve profiles, reservations, sessions, tokens, and guest authoritative data during investigation.

## What verification establishes

The regular CI workflow runs source checks on Linux and macOS, portable contracts, and native desktop fixtures without a provider key. The native Windows fixture passed in [CI run 46135251169](https://github.com/menjunyi/agentau-workbench/actions/runs/46135251169): it verified UI Automation targets, a real primary-display PNG, typed-text readback and a button event in its own neutral window. The separately triggered [full Windows WSL2 acceptance](../../../wsl2-acceptance.md) passed installation, real-provider coding, native desktop actions and cleanup on Windows Server 2025 x64. Consult the [acceptance record](../../../acceptance.md) for platform and provider limits. The portable helper `selftest` submits no desktop input.

Before reporting a platform installation accepted, record its host/architecture, source hashes, fresh synthetic project, actual VM launch, normal UI task, saved edit/check results, restart recovery, and any separately exercised desktop capture/input/outcome.
