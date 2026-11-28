# Acceptance record

Date: 2026-11-28. No credentials, personal background, private project or recorded sessions are distributed with the source.

## Real local coding acceptance

On an Apple Silicon Mac, the exported source created and provisioned a new dedicated Ubuntu 26.04 Lima VM. The first run exposed a missing private-state-directory initialization after VM provisioning; setup was corrected and the explicit `--resume` path verified the VM's root-owned project marker before completing the binding. Installer regression checks cover creation of these directories and refusal to bind an unrelated VM.

Using the normal browser task form and a real Agentaus account, the workbench:

1. Created a calculator module and three meaningful Node tests in an empty project, then ran those tests in the dedicated VM: 3 passed.
2. Modified the same module to reject non-number arguments, preserved its existing behavior and tests, added a rejection test, and ran the suite in the VM: 4 passed.
3. Retained the selected session, delivery result and usage after browser reload.

The resulting source was independently read and its four tests rerun outside the agent session: all passed. Browser screenshots were inspected at widths 390, 768 and 1280 with no horizontal page overflow. A 180-second recording of actual browser screenshots was encoded and played back in the browser; playback advanced without a media error. Private recordings remain outside Git.

## Automated checks

The repository's GitHub Actions workflow runs source, installation and desktop contract checks on supported runners. Its native desktop checks create a disposable neutral application and verify real screenshot capture, accessibility metadata, typed text and a button click. No model or API key is used by CI.

CI run results and the final source-test count are recorded here after the first published run completes.

## Platform limits

| Path | Evidence and limits |
| --- | --- |
| macOS Apple Silicon coding | Real fresh VM provision, binding, provider requests, create/edit/check through the browser and reload persistence passed. |
| macOS desktop | Existing signed-helper path retained. This portable release has not repeated full model-driven desktop acceptance on macOS. |
| Linux X11 desktop | Native fixture CI result pending. Requires an unlocked graphical X11 session, AT-SPI and one monitor. Wayland is refused. |
| Windows desktop | Native fixture CI result pending. Controller runs in Ubuntu WSL2 and calls Windows Python; the complete WSL2-to-Windows route still needs acceptance on a real destination machine. |
| Intel Mac, Linux ARM64, full Windows WSL2 installation | Architecture-specific configuration and unit checks exist; no physical-device deployment result is asserted. |

Desktop fixture success verifies the native adapter, not model judgment or every application's accessibility support. The coding workbench remains local-only and is not a publicly hosted multi-user service.
