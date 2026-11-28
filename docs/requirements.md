# Portable workbench requirements

The requested deliverable is a shareable independent source repository and an executable deployment README for macOS, Windows and Linux. It must support modifying a selected repository and optional direct desktop observation/input on those platforms.

## Release requirements

- A clean checkout contains implementation, synthetic tests, examples and deployment instructions only.
- New users supply their own API key and choose their own project, ports and state. No original owner's account is required.
- Coding runs in the dedicated Linux execution boundary. No unrestricted host-shell fallback is introduced for portability.
- Windows runs the controller inside Ubuntu WSL2. Its desktop adapter operates the Windows graphical session through Windows Python.
- Linux desktop mode uses X11, AT-SPI and ordinary native input. Unsupported Wayland/headless environments must refuse clearly.
- macOS desktop mode retains native signature and explicit Screen Recording/Accessibility permissions.
- Every desktop action requires explicit session opt-in, a fresh observation, OS target proof and one-shot native authorization.
- Installation validates prerequisites, refuses unrelated VM/state takeover, and supports explicit resume only after a matching running-VM attestation.
- Session reload and code changes must be verified through the normal workbench interface.
- Windows WSL2 deployment acceptance must execute the full documented route on one Windows machine: regular-user installation, real dedicated VM, browser-submitted provider code edit, native Windows desktop actions through the WSL transport, independent result checks and cleanup. A native Windows fixture alone does not satisfy this gate. See [the WSL2 acceptance record](wsl2-acceptance.md).
- [Acceptance](acceptance.md) distinguishes source tests, real model/UI tests and actual desktop/device tests by platform.

The Windows deployment gate passed on a Windows Server 2025 x64 hosted machine in [run 46140373472](https://github.com/menjunyi/agentau-workbench/actions/runs/46140373472), source `19d5f63ba16e1d13212bbc65aec725d3f079359c`. The [wsl2-environment artifact](https://github.com/menjunyi/agentau-workbench/actions/runs/46140373472/artifacts/15261916885) contains `installation.json`, `ui/ui-result.json`, `held-out-vm-check.json`, `cleanup.json` and the operation recording under `ui/`. The [detailed acceptance record](wsl2-acceptance.md) preserves rejected image-analysis attempts and the remaining physical-device, platform and recovery limits.

The implementation design and verification plan are in [portable release design](portable-release-design.md) and [implementation plan](portable-release-plan.md).
