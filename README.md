# AgentAU Workbench

A local Agentaus workbench that reads and changes a selected code repository, runs commands in a dedicated Linux VM, and keeps sessions and tool results on your computer. Optional desktop adapters provide screen observation and bounded mouse/keyboard actions.

The browser is the control panel for software running on your computer. Keep the local controller running; Windows desktop actions also require the local Windows Python helper. The desktop target is the machine running that helper.

Use your own Agentaus API key. No account, key, private project, session history or machine configuration is included in this repository.

## Platform support

| Host | Coding workbench | Desktop control |
| --- | --- | --- |
| macOS, Apple Silicon | Lima VZ VM | Signed macOS helper; Screen Recording and Accessibility permission required |
| macOS, Intel | Architecture-specific Lima VZ VM | Same macOS helper; device acceptance is recorded separately |
| Linux, x86-64 or ARM64 | Lima QEMU VM | X11 desktop with AT-SPI; a graphical user session is required |
| Windows | Run the controller in Ubuntu WSL2; Lima QEMU VM | Windows Python helper bridges to the logged-in Windows desktop |

Native Windows PowerShell hosting and Linux Wayland input are not interchangeable with these supported paths. See [verification status](docs/acceptance.md) for the actual tests performed on each platform.

The workbench is a local tool. Keep both HTTP ports on `127.0.0.1`; it has no multi-user authentication layer for public hosting.

## 1. Install prerequisites

Install **Node.js 22 or newer**, **Python 3.9 or newer**, Git, OpenSSH client, rsync and **Lima 2.2 or newer**. Linux and WSL2 also need QEMU. A project VM uses 2 CPUs, 2 GiB RAM and a 20 GiB sparse disk. The first setup downloads an Ubuntu image and packages.

### macOS

With [Homebrew](https://brew.sh/):

```sh
brew install node python lima rsync
xcode-select --install
```

Xcode Command Line Tools are needed to build the optional native desktop helper. If they are already installed, the last command can report that no installation is needed.

### Linux

On Ubuntu/Debian, install the host tools, then install Node.js 22+ using your preferred supported Node distribution:

```sh
sudo apt-get update
sudo apt-get install -y git python3 openssh-client rsync lsof qemu-system-x86 qemu-utils ovmf curl ca-certificates
```

For an ARM64 Linux host use `qemu-system-arm` and `qemu-efi-aarch64` instead of `qemu-system-x86` and `ovmf`. If `/dev/kvm` exists, your regular user must have read/write access to it. When doctor reports missing access, run `sudo usermod -aG kvm "$USER"`, sign out and back in (on WSL, close and reopen the Ubuntu terminal), and confirm `id` lists `kvm`. Run the workbench as your regular user.

If you do not already have Node.js 22+, this installs the official Node 24 build in your Linux home:

```sh
NODE_VERSION=24.22.3
case "$(uname -m)" in
  x86_64) NODE_ARCH=x64 ;;
  aarch64) NODE_ARCH=arm64 ;;
  *) echo "Use an x86-64 or ARM64 host"; exit 1 ;;
esac
NODE_DOWNLOAD_DIR="$(mktemp -d)"
cd "$NODE_DOWNLOAD_DIR"
curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.gz"
curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"
sha256sum --ignore-missing --check SHASUMS256.txt
mkdir -p "$HOME/.local/opt"
tar --no-same-owner -xzf "node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.gz" -C "$HOME/.local/opt"
export PATH="$HOME/.local/opt/node-v${NODE_VERSION}-linux-${NODE_ARCH}/bin:$HOME/.local/bin:$PATH"
printf '\nexport PATH="$HOME/.local/opt/node-v%s-linux-%s/bin:$HOME/.local/bin:$PATH"\n' "$NODE_VERSION" "$NODE_ARCH" >> "$HOME/.profile"
node --version
npm --version
```

Install Lima using its [official Linux instructions](https://lima-vm.io/docs/installation/), or use this pinned release:

```sh
LIMA_VERSION=2.2.1
LIMA_ARCH="$(uname -m)"
LIMA_DOWNLOAD_DIR="$(mktemp -d)"
cd "$LIMA_DOWNLOAD_DIR"
curl -fsSLO "https://github.com/lima-vm/lima/releases/download/v${LIMA_VERSION}/lima-${LIMA_VERSION}-Linux-${LIMA_ARCH}.tar.gz"
curl -fsSLO "https://github.com/lima-vm/lima/releases/download/v${LIMA_VERSION}/SHA256SUMS"
sha256sum --ignore-missing --check SHA256SUMS
mkdir -p "$HOME/.local"
tar --no-same-owner -xzf "lima-${LIMA_VERSION}-Linux-${LIMA_ARCH}.tar.gz" -C "$HOME/.local"
export PATH="$HOME/.local/bin:$PATH"
printf '\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "$HOME/.profile"
limactl --version
```

Keep that PATH addition in your shell configuration. Hardware virtualization makes the VM faster; software emulation can be slow. In WSL2, nested virtualization support depends on the Windows/WSL host.

### Windows

In an administrator PowerShell terminal, install Ubuntu WSL2 if it is not already present:

```powershell
wsl --install -d Ubuntu-24.04 --web-download
```

Restart if requested and finish Ubuntu's first-launch prompts to create your regular Linux user. In PowerShell, select and verify WSL2:

```powershell
wsl --set-default-version 2
wsl --list --verbose
```

The installed distribution must show `VERSION 2`. If an existing distribution shows version 1, convert it with `wsl --set-version Ubuntu-24.04 2`, using its actual name from the list. Open its Ubuntu terminal, then follow the Linux prerequisite commands above. Clone this repository and your coding project **inside the WSL Linux home directory**, such as `~/code`; avoid `/mnt/c` for owner-only profile and state permissions. Windows desktop operation needs Windows Python with the `py` launcher and the additional [Windows helper setup](desktop/README.md#windows). The [Windows deployment acceptance](docs/wsl2-acceptance.md) records the completed Windows Server 2025 WSL2 route and its device limits.

## 2. Clone and check the installation

```sh
mkdir -p ~/code
cd ~/code
git clone https://github.com/menjunyi/agentau-workbench.git
cd agentau-workbench
npm run doctor
```

The JavaScript runtime uses Node built-ins; it does not need `npm install`. Doctor checks the host and required tools without creating a VM or using an API key. If Lima is installed outside PATH, set `AGENTAU_LIMACTL` to its absolute executable path.

## 3. Select your repository and create its VM

Clone or create the project you want the agent to work on, outside the workbench source directory. To include desktop control, install its [platform dependencies](desktop/README.md) and add `--desktop` to this first setup command:

```sh
git clone YOUR_REPOSITORY_URL ../my-project
npm run setup -- --workspace ../my-project --id my-project
```

Use a short lowercase project ID. Setup creates a private profile, renders the host's architecture-specific VM configuration, provisions a new dedicated VM, and verifies its project binding. It refuses to take over an existing unbound VM. The agent cannot switch to arbitrary directories through a prompt.

Default ports are 8820 for the workbench, 8821 for its project-only AI gateway and 8920 for the generated application's preview. If any is occupied, choose a different base port:

```sh
npm run setup -- --workspace ../my-project --id my-project --port 9120
```

The three ports will then be 9120, 9121 and 9220. To inspect the generated files without creating or starting a VM, add `--prepare-only`.

## 4. Start and enter your key

```sh
npm start
```

Enter **your own Agentaus API key** at the hidden terminal prompt. The launcher passes it through a private pipe to Node; it is not saved in the repository or supplied to the project shell. If you explicitly set `AGENTAUS_API_KEY` instead, the launcher removes it from the server's startup environment after transfer. No AWS account is required for this path.

Open [http://127.0.0.1:8820](http://127.0.0.1:8820), or your selected port. Create a session, describe one code change and review its file edits and check results. For example: “Read the repository instructions, add a small health endpoint, run the relevant checks, and report the changed files.”

Changes are local. Review your Git diff and commit/push through your normal Git workflow. The VM shell has restricted network access and is not a GitHub publishing service.

## Local Fieldnote bridge

A Fieldnote backend on the same host can submit Telegram reply jobs to the
existing Agent runtime. Set `FIELDNOTE_HARNESS_PROJECT_ID` to this installation's
profile ID and `FIELDNOTE_HARNESS_TOKEN` to an owner-provided service token
shared with Fieldnote. Keep the controller on loopback. See the
[bridge API and execution limits](docs/wiki/runtime_and_reasoning/runtime_and_session_api.md#local-fieldnote-jobs).

## Verified campaign demo

Open **Verified campaign · Little Fern Workshop** in a session. Start with the
sample price and dates, select **All three channels**, enable **Inject a wrong poster price once**, and choose
**Local repair**. The Workbench generates Instagram, email, and poster copy
through Agentaus, then displays their dependency graph, verification evidence, and the final copy. Use
a new run with **Full rerun** for comparison. Local repair allows one repair
per channel within the shared six-attempt limit. Apply a changed price to
invalidate the three channels. Use **Human review** to record judgments about
source support, channel fit or creative distinction for a specific draft. Select a
single deliverable to run only its dependency path. See the [campaign workflow and limits](docs/wiki/runtime_and_reasoning/runtime_and_session_api.md#verified-campaign-demo).

## Desktop control

Desktop control is optional and separate from code execution. Enable it when creating the installation with `--desktop`, then explicitly enable Desktop control for the session. The model observes the screen through Agentaus image analysis and receives opaque IDs for current OS targets. It cannot submit arbitrary shell commands or raw screen coordinates to the desktop helper.

```sh
npm run setup -- --workspace ../my-project --id my-project --desktop
npm start
```

Choose desktop mode on the first setup. An existing coding-only installation refuses a silent change to its saved core identity. See [desktop installation](docs/desktop.md) for mode changes, Linux/Windows dependencies, graphical-session requirements, permissions and actual acceptance status.

## Sessions, projects and stopping

Profiles and the selected profile pointer live under `.local/` and are ignored by Git. Sessions and process records live in the owner-private state path recorded in the profile. Project files and VM runtime data have separate paths; code synchronization excludes `.git`, `.env`, dependencies and runtime state.

Use Stop in the workbench to cancel its current task. Use Ctrl+C in the terminal to stop the controller. To stop only this project's VM:

```sh
limactl stop agentau-my-project
```

To reopen a different configured project, pass its profile explicitly:

```sh
npm start -- --profile .local/profiles/other-project.json
```

Each project needs its own setup, VM, state path and host ports. Do not copy activation metadata from another machine. For updates, stop the controller, save your local changes, pull source updates, run `npm test`, then restart. Do not delete `.local/` or session data as an upgrade step.

## Checks and troubleshooting

```sh
npm run check
npm test
```

- **Missing Lima or tools:** run `npm run doctor`; install the listed prerequisites and check PATH.
- **Port occupied:** On supported Linux and WSL2 hosts, `npm start` closes a paused controller matching the selected project and source checkout before binding. Stop a running controller from its original terminal with Ctrl+C. For a different project using those ports, configure three free ports with `--port`.
- **Unsafe profile or path:** keep source/profile/state on your local user filesystem, not a world-writable directory or Windows drive mount.
- **Native authorization socket path too long:** use a shorter project ID and a shorter user-local state path; inspect the generated profile before retrying.
- **VM binding error:** use a fresh project ID for a new machine. Setup deliberately refuses copied state or a VM belonging to another project.
- **A first install stopped after VM provisioning:** if this is your own running VM and the profile is unchanged, rerun the same setup command with `--resume`. It verifies the VM's root-owned marker before binding; a mismatch is refused.
- **Desktop unavailable:** check [desktop setup](docs/desktop.md). Headless Linux and a locked/disconnected Windows user session cannot provide ordinary interactive desktop control.
- **AI request rejected:** confirm your own key and provider account access. Provider limits and model quality still apply.

See [first tasks and expected results](docs/examples.md), [architecture and boundaries](docs/architecture.md), [verification status](docs/acceptance.md), and [source provenance](NOTICE.md).
