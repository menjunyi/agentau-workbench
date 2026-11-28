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

The Windows deployment gate passed on a Windows Server 2025 x64 hosted machine in [run 46159970275](https://github.com/menjunyi/agentau-workbench/actions/runs/46159970275), source `0233607934936472b98e9426fe1a80579a3a97a4`. The [wsl2-environment artifact](https://github.com/menjunyi/agentau-workbench/actions/runs/46159970275/artifacts/15269766504) contains regular-user installation, six passing VM tests, 26 independent behavior cases with matching delivered-source hash, three genuine image observations around source-reference Chinese typing/clicking, independent native readback, reload persistence and zero-exit cleanup. Its 184-second recording passed full playback and decoding. The [detailed acceptance record](wsl2-acceptance.md) separates this one-fixture result from the three prior failed attempts and the remaining physical-device, platform and recovery limits.

The implementation design and verification plan are in [portable release design](portable-release-design.md) and [implementation plan](portable-release-plan.md).

## Feedback repairs, 2026-11-29

The required repair behavior is listed below. The [acceptance record](acceptance.md#provisional-feedback-repair-checks--2026-11-29) separates native fixture checks, synthetic regressions, provider diagnostics and the latest full Windows route.

- First-time VM creation must allow slow preparation, retain live Lima output, and preserve an interrupted installation for explicit attested resume.
- Desktop capture failures must show a bounded cause and recovery guidance without exposing arbitrary helper output or granting input authority.
- A maximized window's invisible borders must not be confused with visible content outside the primary display. Actual Windows fixture evidence must establish the geometry behavior.
- Image analysis must request a closed structured response tied to the exact capture and eligible native targets. Unsupported response formats and invalid vision geometry remain rejected, with bounded reasons that do not expose provider text.
- Direct literal typing identified from human instructions must use exact source text. A changed or unverified literal must not reach native input. Provider interpretation, generated text and other unsupported intent cases remain distinct from this check.
- A desktop action must be followed by a real validated observation before the task can report a completed increment. Assistant prose and claimed checks do not satisfy this condition; an honest blocked or needs-input report remains available.
- An empty primary assistant `stop` reply may be retried once within the existing turn budget. It must retain prior tool results, respect Stop, count usage, and avoid confirming unreceived source evidence or replaying input. Other failures remain explicit.
- The full Windows browser flow must verify Chinese text against independent native readback, with normal session opt-in, reload persistence and cleanup.
