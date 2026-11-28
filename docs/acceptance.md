# Acceptance record

Initial acceptance date: 2026-11-28. Provisional feedback repair checks were added on 2026-11-29. No credentials, personal background, private project or recorded sessions are distributed with the source.

## Real local coding acceptance

On an Apple Silicon Mac, the exported source created and provisioned a new dedicated Ubuntu 26.04 Lima VM. The first run exposed a missing private-state-directory initialization after VM provisioning; setup was corrected and the explicit `--resume` path verified the VM's root-owned project marker before completing the binding. A second clean installation then completed provisioning and binding directly, without `--resume`. Installer regression checks cover creation of these directories and refusal to bind an unrelated VM.

Using the normal browser task form and a real Agentaus account, the workbench:

1. Created a calculator module and three meaningful Node tests in an empty project, then ran those tests in the dedicated VM: 3 passed.
2. Modified the same module to reject non-number arguments, preserved its existing behavior and tests, added a rejection test, and ran the suite in the VM: 4 passed.
3. Retained the selected session, delivery result and usage after browser reload.

The resulting source was independently read and its four tests rerun outside the agent session: all passed. Browser screenshots were inspected at widths 390, 768 and 1280 with no horizontal page overflow. A 180-second recording of actual browser screenshots was encoded and played back in the browser; playback advanced without a media error. Private recordings remain outside Git.

## Real Windows WSL2 coding and desktop acceptance

[Run 46140373472](https://github.com/menjunyi/agentau-workbench/actions/runs/46140373472), source `19d5f63ba16e1d13212bbc65aec725d3f079359c`, passed the full documented route on Windows Server 2025 x64: a fresh regular Ubuntu WSL2 user, dedicated Lima QEMU VM with KVM, private provider-key startup, normal browser code modification, eight passing VM tests, reopened code and reload persistence. An independent check inside the VM passed 26 additional behavior cases and matched the delivered host-source hash.

With explicit session opt-in, the real provider completed native Windows typing and a button click through the WSL transport; exact native readback and browser reload checks passed. Four invalid image-analysis responses were rejected during seven observation attempts; three accepted analyses supported the two submitted actions. Controller, VM and WSL termination all returned exit code 0. The [detailed WSL2 record](wsl2-acceptance.md) lists scope, hashes and artifact paths; the [wsl2-environment artifact](https://github.com/menjunyi/agentau-workbench/actions/runs/46140373472/artifacts/15261916885) retains receipts, screenshots and the operation recording.

## Provisional feedback repair checks — 2026-11-29

The checks below cover subsequent repair work. The successful full Windows WSL2 route above remains evidence for source `19d5f63ba16e1d13212bbc65aec725d3f079359c`. The first repaired-source attempt [run 46154169693](https://github.com/menjunyi/agentau-workbench/actions/runs/46154169693), source `2fffe8bfc6c28c160411f7f6bef95ac1f9932489`, failed its desktop evidence gate. A new attempt [run 46156044586](https://github.com/menjunyi/agentau-workbench/actions/runs/46156044586) is in progress at source `0b1a0663274c027ee841ed83cea9225479dd6375`; full-route acceptance of the repaired source remains pending.

- Native Windows [CI run 46152329365](https://github.com/menjunyi/agentau-workbench/actions/runs/46152329365), source `fba4ee5093117adc54286969a05fa40da3cbb204`, passed all five jobs. Its owned maximized window had UIA/Win32 bounds `(-8, -8, 1040, 736)` and DWM visible bounds `(0, 0, 1024, 720)` inside primary bounds `(0, 0, 1024, 768)`. The earlier containment check would reject it; the repaired observation passed, and a window partly outside the primary display remained rejected. The native fixture also passed its text, PNG and button checks with no provider calls.
- A real-provider source-span review probe passed 16/16 synthetic cases: 13 direct-literal tasks admitted the exact source and rejected a changed-language string, and three composition/copy cases stayed outside scope. Coverage included Chinese text, later corrections, spaces, newlines and emoji. The [sanitized receipt](evidence/desktop-text-span-review-20261129.json) identifies the tested guard hash and contains no raw prompts or provider-account details. The probe performed no desktop capture or input. Semantic scope/span selection remains fallible; these cases do not establish general model correctness.
- The regular five-job [CI run 46154168558](https://github.com/menjunyi/agentau-workbench/actions/runs/46154168558) passed at source `2fffe8bfc6c28c160411f7f6bef95ac1f9932489`. Fresh local source checks passed 116 tests with one platform-specific skip (117 total), including 16 focused literal-guard checks, plus syntax checks for 64 JavaScript modules. Synthetic UI checks showed the specific capture reason and recovery guidance at 390, 768 and 1280 CSS pixels with no horizontal page overflow. They do not replace the pending native end-to-end rerun.
- In the failed full-route attempt, normal browser code editing and reload persistence passed. The Windows fixture visibly contained the exact requested Chinese text and its button-handler title changed after the submitted click. Only two validated observation-tool receipts were recorded. After the click, the model wrote assistant prose that imitated a third observation and reported verification, but made no actual third observation call; that revision accepted its `completed_increment`. The independent workflow retained the three-real-observation requirement and failed the run. The later held-out VM behavior step was skipped, so no new result is claimed for it. Controller, VM and WSL cleanup each returned exit code 0.
- Completion enforcement was added in `889e9a503bc063633c0314c414f6ae95cfdead4a`: durable pending state precedes native input; an accepted real post-input observation must clear it before `completed_increment`. Tests cover prose-faked verification, Stop, uncertain transport, session reload, replayed observation/finish results, failed persistence and honest blocked completion. At executable source `0b1a0663274c027ee841ed83cea9225479dd6375`, fresh local checks passed 122 tests with one platform-specific skip (123 total), plus syntax checks for 66 JavaScript modules. The full-route harness now also checks the ordered real receipt sequence. These source checks do not establish a successful result for the new full WSL2 run.

## Automated checks

The [regular source workflow](../.github/workflows/ci.yml) runs source, installation and desktop contract checks on supported runners. Its native desktop checks create a disposable neutral application and verify real screenshot capture, accessibility metadata, typed text and a button click. That workflow uses no model or API key. The separately triggered [full Windows WSL2 workflow](../.github/workflows/wsl2-acceptance.yml) uses a private provider key for real browser-submitted model tasks; its results are tracked in the [WSL2 acceptance record](wsl2-acceptance.md).

[CI run 46135393056](https://github.com/menjunyi/agentau-workbench/actions/runs/46135393056), source commit `e0eb9b571d09aa0d62415b65c4d4342236a934ae`: all five jobs passed. The Linux and macOS jobs run the full 90-test Node suite and JavaScript syntax checks. The common portable helper passes 18 no-input contract checks. Windows also passes seven pure backend checks and its native fixture. Windows POSIX-only installer/permit tests are explicitly skipped on the native runner; they execute on Linux/macOS.

The native Linux job passed six checks: AT-SPI foreground identity, a real primary-display PNG, an observed-target click, its visible button result, focused text input and exact native text readback. Its artifact includes initial/final screenshots and metadata. The Windows native job passed five checks: owned foreground process, focused UI Automation edit control, SendInput text readback, primary-display PNG and button-click readback. CI artifacts retain the reports. These checks use a child-owned neutral window and zero provider calls.

## Platform limits

| Path | Evidence and limits |
| --- | --- |
| macOS Apple Silicon coding | Real fresh VM provision, binding, provider requests, create/edit/check through the browser and reload persistence passed. |
| macOS desktop | Existing signed-helper path retained. This portable release has not repeated full model-driven desktop acceptance on macOS. |
| Linux X11 desktop | Native fixture passed in CI. Requires an unlocked graphical X11 session, AT-SPI and one monitor. Wayland is refused. |
| Windows Server 2025 x64 through Ubuntu WSL2 | Fresh regular-user installation, dedicated VM, real-provider browser code edit, independent VM checks, native Windows desktop observation/type/click, reload persistence and cleanup passed in the full-route run. |
| Physical Windows 11, Intel Mac and Linux ARM64 deployment | No destination-device deployment result is asserted. Architecture-specific configuration and source checks remain separate from executed hosted Windows acceptance. |

Native fixture success alone verifies the adapter. The full Windows route additionally exercised model image analysis and actions on one owned neutral application, with the rejected analysis attempts recorded above. Arbitrary application compatibility and multiple active monitors remain unverified; Wayland and locked/UAC secure desktops remain unsupported. The coding workbench remains local-only and is not a publicly hosted multi-user service.
