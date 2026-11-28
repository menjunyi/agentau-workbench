# Acceptance record

Date: 2026-11-28. No credentials, personal background, private project or recorded sessions are distributed with the source.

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

## Verified campaign development checks

- `npm run check` passed for 64 JavaScript modules.
- `npm test` passed with 89 passing, 8 skipped, and no failures. The new
  deterministic tests exercise local recovery versus full rerun, shared fact
  changes, missing input, persistent failure, and late cancellation. The
  runtime integration uses mocked Agentaus transport and verifies tool-free
  requests and the persisted result.
- Native Linux X11 acceptance was unavailable on the development host.
  Prerequisite checks found no Xvfb or Openbox and Python could not import
  `pyatspi`. Native macOS and Windows acceptance were unavailable on this
  Linux host.
- Live Agentaus, interactive browser acceptance, controller restart during a
  campaign, and repeated live comparison runs remain unverified.

### Blocked bundle follow-up

A user-reported live full rerun reached six attempts. The last poster candidate
had missing campaign fields and the bundle was withheld. A regression test
reproduces this outcome and verifies the bundle identifies the poster as its
blocker and the evidence records missing values as null. After the fix,
`npm run check` passed for 64 modules and `npm test` reported 90 passing,
8 skipped and no failures. The post-fix live run and browser rendering remain
unverified. The native platform limits above still apply.

### Interactive restart cleanup

`npm run check` passed for 64 modules and `npm test` reported 90 passing, 8 skipped and no failures. The dedicated paused-process exercise was declined at the approval prompt and live WSL2 restart remains unverified. No new native desktop run was performed.

### Per-channel local repair

`npm run check` passed for 64 modules and `npm test` reported 92 passing,
8 skipped and no failures. Scripted responses verified that independent email
and poster failures each receive one repair, that Instagram is reused, and
that a serialized interrupted run retains the consumed repair opportunity.
Live Agentaus and controller restart were not exercised for this change.
Native Linux X11 prerequisites remain unavailable. Native macOS and Windows
were unavailable on this Linux host.

### Qualitative review

`npm run check` passed for 64 modules and `npm test` reported 93 passing,
8 skipped and no failures. The new English test records an uncertain judgment,
changes the input while retaining identical draft text, and verifies the old
judgment is retained in history and rejected for the current version.
Interactive browser and live provider review were not exercised.
Native Linux X11 prerequisites remain unavailable, as do native macOS and
Windows checks on this host.

### Explicit campaign dependency graph

`npm run check` passed for 64 modules and `npm test` reported 93 passing,
8 skipped and no failures. The regression checks verify the graph sent to
the panel and the exact invalidation set after shared facts change. Live
provider and interactive browser checks were not exercised. Native desktop
platform limits listed above still apply.

### Goal-based campaign planning

`npm run check` passed for 64 modules and `npm test` reported 95 passing,
8 skipped and no failures. The English regression cases verify that a
single-channel plan calls only its target and that expanding the same
campaign reuses the existing verified channel. Live provider and interactive
browser checks remain unverified for this change. Native platform limits
listed above still apply.

## Local Telegram–Fieldnote bridge

- Harness `npm run check` passed for 64 JavaScript modules; `npm test`
  reported 97 passed, 8 skipped and no failures. The offline provider tests
  exercise HTTP authorization, idempotent submission, completion lookup and
  tool allowlisting through the existing Agent loop and journal.
- Fieldnote `npm run check` passed; `npm test` reported 9 passed.
  `python3 -B tests/telegram-queue.test.py` passed 2 tests. Test doubles
  exercise group binding, confirmed facts, asynchronous polling, restart
  deduplication and a reply to the original Telegram message.
- Real Telegram group and live Agentaus end-to-end acceptance were not run.
  Linux X11 prerequisites were unavailable on this host. Native Windows and
  macOS checks were unavailable on this Linux host.

The cross-repository smoke test was also run against both local checkouts
using actual loopback HTTP listeners, the real Python queue, the Harness
Agent runtime, synthetic project attestation, and simulated model and
Telegram responses. It recorded one model request, one completion event,
and one reply to fixture message 54 despite duplicate enqueue and reopening
the queue. Stopping the fixture Harness produced one failure reply to
fixture message 56. No installed profiles, credentials, or live Telegram
messages were used. The subsequent syntax check passed for 65 modules and
the full Harness suite reported 97 passing and 8 skipped.

### Live local Telegram success

A real Telegram test-group command was received by the Python Bot and first
returned the missing-confirmed-facts notice. After the operator confirmed
English booking facts in the linked Fieldnote business and sent a new command,
the Bot replied to the original message with the eight-guest limit. Read-only
lookup matched the delivered Telegram job to the authenticated Harness job
receipt and its recorded `finish_turn` completion. The live Harness outage
case remains unverified; the cross-repository smoke test covered that case.
