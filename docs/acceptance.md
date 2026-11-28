# Acceptance record

Latest full Windows WSL2 acceptance passed on 2026-11-29 in [run 46159970275](https://github.com/menjunyi/agentau-workbench/actions/runs/46159970275), tested source `0233607934936472b98e9426fe1a80579a3a97a4`. No credentials, personal background, private project or recorded sessions are distributed with the source.

## Real Windows WSL2 coding and desktop acceptance

A fresh regular Ubuntu WSL2 user on Windows Server 2025 x64 installed and bound a dedicated Lima QEMU/KVM VM, then started the controller with a privately supplied provider key. The normal browser code task preserved numeric addition, added `TypeError` validation and ran **six passing tests** in the VM. The changed file reopened through the UI and persisted after reload. An independent VM verifier passed 26 additional cases (eight numeric and nine invalid inputs per operand) without using the model's tests. Its UID 501 Linux runtime and source hash were recorded; the host-delivered source and normalized UI file body matched the VM-tested bytes.

With explicit session opt-in, the provider performed source-reference typing and a button click on one owned native Windows fixture. Three genuine accepted image analyses formed the exact sequence `observe → type → observe → click → observe`; no image-analysis rejection was recorded. Independent native readback matched the requested Chinese text and clicked title. The resolved `text_ref` digest matched that text, and browser reload preserved the session and desktop result. Controller, VM and WSL cleanup each returned exit code 0; `fullWorkbenchAccepted` and `cleanupVerified` were true.

The [detailed WSL2 record](wsl2-acceptance.md) lists hashes and scope. The [wsl2-environment artifact](https://github.com/menjunyi/agentau-workbench/actions/runs/46159970275/artifacts/15269766504) retains receipts, screenshots and the 184-second operation recording. The recording was played continuously from 0 to 184 seconds at 2× speed, ended without a media error and independently decoded with exit code 0; its bytes matched the recorded SHA-256. This successful fixture run does not establish arbitrary application compatibility or general model correctness.

## Real local coding acceptance

On an Apple Silicon Mac, the exported source created and provisioned a new dedicated Ubuntu 26.04 Lima VM. The first run exposed a missing private-state-directory initialization after VM provisioning; setup was corrected and the explicit `--resume` path verified the VM's root-owned project marker before completing the binding. A second clean installation then completed provisioning and binding directly, without `--resume`. Installer regression checks cover creation of these directories and refusal to bind an unrelated VM.

Using the normal browser task form and a real Agentaus account, the workbench:

1. Created a calculator module and three meaningful Node tests in an empty project, then ran those tests in the dedicated VM: 3 passed.
2. Modified the same module to reject non-number arguments, preserved its existing behavior and tests, added a rejection test, and ran the suite in the VM: 4 passed.
3. Retained the selected session, delivery result and usage after browser reload.

The resulting source was independently read and its four tests rerun outside the agent session: all passed. Browser screenshots were inspected at widths 390, 768 and 1280 with no horizontal page overflow. A 180-second recording of actual browser screenshots was encoded and played back in the browser; playback advanced without a media error. Private recordings remain outside Git.

## Provisional feedback repair checks — 2026-11-29

The repaired source now has the complete passing result above. The evidence below separates native, provider, source and synthetic UI checks that supported those repairs.

- Native Windows [CI run 46152329365](https://github.com/menjunyi/agentau-workbench/actions/runs/46152329365), source `fba4ee5093117adc54286969a05fa40da3cbb204`, passed all five jobs. It reproduced a maximized window's invisible UIA/Win32 borders outside the display while DWM visible bounds remained inside. The repaired observation passed, a partly off-primary window remained refused, and text, PNG and button checks passed without provider calls. The [adapter guide](../desktop/README.md#checks-and-input-authorization) records dimensions.
- A real-provider source-span review passed 16/16 synthetic cases, including 13 direct-literal tasks and three outside-scope tasks. The [sanitized receipt](evidence/desktop-text-span-review-20261129.json) identifies the tested hash. Source copying preserved the admitted text, but scope/span selection remains model-dependent. No desktop capture or input occurred in this probe.
- Recorded-image diagnostics passed 3/8 baseline validations, 7/8 with strict schema and 8/8 with strict schema plus explicit complete-box bounds. The unchanged validator rejected prose/fences/trailing text and an out-of-image box. The [sanitized summary](evidence/desktop-image-format-review-20261129.json) records synthetic metadata, four before-input/four post-click bounded cases and absence of native authority. These reproductions do not identify every earlier live failure's cause.
- Source checks cover durable post-input verification, literal admission, strict image responses and one bounded empty-primary-reply recovery. Stop/reload, cached observation/finish results, failed persistence, budget exhaustion, refusals and source-delivery accounting remain checked separately from live acceptance. The passing full route contained no empty-retry status; that recovery branch has synthetic regression evidence. Specific capture-error UI rendering was inspected at 390, 768 and 1280 CSS pixels with no horizontal page overflow.

Three preceding full attempts failed and retain their own results:

| Run and source | Failed gate |
| --- | --- |
| [46154169693](https://github.com/menjunyi/agentau-workbench/actions/runs/46154169693), `2fffe8b` | Assistant prose imitated a final observation after two genuine observations; the independent three-observation gate failed. Durable completion enforcement was added afterward. |
| [46156044586](https://github.com/menjunyi/agentau-workbench/actions/runs/46156044586), `0b1a066` | Four invalid post-click analyses left the task blocked. Their raw responses were not retained, so individual causes remain unknown. |
| [46158346117](https://github.com/menjunyi/agentau-workbench/actions/runs/46158346117), `7986c41` | Both actual image analyses were valid, but a primary empty `stop` reply prevented final observation. |

Exact native text and the clicked title were visible in those attempts, but final required verification was incomplete and held-out VM checks were not reached. Cleanup returned exit code 0 in all three. The second and third failed-run recordings decoded and played to the end at 2× speed; playback did not change their failed results. The earlier complete [run 46140373472](https://github.com/menjunyi/agentau-workbench/actions/runs/46140373472) remains historical evidence for `19d5f63ba16e1d13212bbc65aec725d3f079359c`, with eight VM tests, 26 held-out cases and four rejected analyses among seven observation attempts.

## Automated checks

At tested source `0233607934936472b98e9426fe1a80579a3a97a4`, fresh local checks passed 134 tests with one platform-specific skip (135 total), plus syntax checks for 68 JavaScript modules. The [regular source workflow](../.github/workflows/ci.yml) runs source, installation and desktop contract checks. Its native fixtures create disposable neutral applications and verify capture, accessibility, typed text and button results without a model/API key. The separately triggered [full Windows workflow](../.github/workflows/wsl2-acceptance.yml) uses a private provider key for normal browser-submitted tasks.

Historical [CI run 46135393056](https://github.com/menjunyi/agentau-workbench/actions/runs/46135393056) at `e0eb9b571d09aa0d62415b65c4d4342236a934ae` passed all five jobs, including native Linux X11 and Windows fixtures. Native fixture success and full model-driven acceptance remain distinct results.

## Platform limits

| Path | Evidence and limits |
| --- | --- |
| macOS Apple Silicon coding | Real fresh VM provision, binding, provider requests, create/edit/check through the browser and reload persistence passed. |
| macOS desktop | Existing signed-helper path retained. This portable release has not repeated full model-driven desktop acceptance on macOS. |
| Linux X11 desktop | Native fixture passed in CI. Requires an unlocked graphical X11 session, AT-SPI and one monitor. Wayland is refused. |
| Windows Server 2025 x64 through Ubuntu WSL2 | Latest full route passed regular-user installation, dedicated VM, provider code edit, six VM tests, 26 independent cases, native observation/type/click/readback, reload and cleanup on one owned fixture. |
| Physical Windows 11, Intel Mac and Linux ARM64 deployment | No destination-device deployment result is asserted. Architecture-specific configuration and source checks remain separate from hosted Windows acceptance. |

Arbitrary application compatibility and multiple active monitors remain unverified; Wayland and locked/UAC secure desktops remain unsupported. Model scope selection and screenshot interpretation remain fallible. The coding workbench is local-only and is not a publicly hosted multi-user service.
