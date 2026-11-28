# Portable desktop adapter

The desktop adapter uses native accessibility targets, screenshots, mouse events and keyboard events. It performs no local OCR or model inference. Screenshot interpretation still uses the configured Agentaus image-analysis endpoint. A session must explicitly enable computer control before the model receives desktop tools.

## Linux

Use a logged-in **X11/Xorg session with one active monitor**. Wayland and headless sessions refuse input rather than silently using another control method.

On Ubuntu/Debian, install the native dependencies:

```sh
sudo apt-get install python3-pyatspi python3-venv xdotool
python3 -m venv --system-site-packages desktop/.venv
desktop/.venv/bin/python -m pip install -r desktop/requirements.txt
node --input-type=module -e "import {inspectPortableDesktopCapability as doctor} from './portable-desktop.mjs'; console.log(JSON.stringify(doctor(),null,2))"
```

The workbench selects `desktop/.venv/bin/python3` when it exists, and otherwise uses `/usr/bin/python3`. The virtual environment reads the system AT-SPI package through `--system-site-packages`; Pillow and mss come from its dependency manifest.

AT-SPI accessibility must be available in the same desktop session. On GNOME, enable accessibility if the doctor reports that the accessibility bus is unavailable. Run the workbench from a terminal in that session. SSH shells and system services generally do not inherit its display and accessibility environment.

The adapter currently operates controls exposed by AT-SPI in the active window. Password controls are never actionable. A window partly outside the primary display is refused; bring it fully onto that display before observing it.

## Windows

The coding workbench runs inside Ubuntu WSL2. Desktop operations use **Windows Python**, Windows UI Automation and ordinary Windows input events. Install Python on Windows, enable the `py` launcher, and install the desktop dependencies with that Windows interpreter:

```powershell
py -3 -m pip install -r "\\wsl.localhost\Ubuntu\home\YOUR_USER\agentau-workbench\desktop\requirements.txt"
```

Use the actual WSL distribution, username and checkout path. The workbench resolves its helper path through `wslpath`; it launches a fixed PowerShell transport and `py -3`, not a model-supplied command. Windows-to-WSL localhost forwarding must be available for the short-lived input authorization bridge.

Run the Node doctor command above from the WSL checkout to check the Windows helper. Calling `python3 desktop/portable_desktop.py doctor` directly inside WSL checks its Linux display instead. Native Windows Python is the desktop helper; the coding server and project VM run under WSL2.

Keep the visible foreground window fully on the primary display. Windows uses DWM extended frame bounds in physical pixels to exclude invisible resize borders, including those around a maximized window. Every accessibility target must still fit inside both that visible window and the primary display. Missing or invalid DWM geometry is refused.

Administrator/UAC secure desktops, locked sessions and controls without accessibility metadata are unsupported. Run the workbench and ordinary target applications under the same Windows user. The adapter does not elevate privileges or grant OS permissions.

## Structured image analysis

Native observation keeps the provider's `agentaus_image_analyse` feature and requests a strict JSON-schema response with seven closed fields: `version`, `captureID`, `imageSHA256`, `displayID`, `summary`, `targets` and `visionCandidates`. The schema fixes the version and exact capture/image/display identity, permits only eligible enabled, unprotected native target IDs, and bounds text, arrays and box components. If no native target is eligible, the selected-target array must be empty. See the provider's [response-format contract](https://agentaus.com.au/eng/docs/developers/chat-completions-api#response_format).

The prompt requires every informational box to remain fully inside the image: nonnegative `x`/`y`, positive width/height, `x + width <= image.pixelWidth` and `y + height <= image.pixelHeight`. The validator still checks these conditions, exact identity, closed fields and unique eligible targets after the provider responds. Prose, Markdown fences, trailing text and invalid geometry remain refused. Vision-only boxes cannot authorize input; selected native accessibility targets remain required.

A rejected analysis returns `errorStage: "image_analysis_invalid"` and a fixed `analysisRejectionCode`, such as `response_json_invalid`, `capture_identity_mismatch`, `target_selection_invalid` or `vision_geometry_invalid`, without provider response text. Transport failure, observation acceptance failure and verification-state write failure use distinct stages. An invalid observation grants no action authority. The bounded [probe summary](../docs/evidence/desktop-image-format-review-20261129.json) records response-format checks; complete repaired-source acceptance is still pending in the [acceptance record](../docs/acceptance.md#provisional-feedback-repair-checks--2026-11-29).

## Exact human text

For a task that directly asks to type supplied text unchanged, a separate Agentaus review runs before capture. It receives controller-recorded human instructions and returns a scope plus source-event and UTF-16 span positions. It never regenerates the selected text. The controller checks the source hash and Unicode boundaries, then copies the selected source itself, preserving its characters, spaces and line endings.

An admitted observation includes `textInputReview.literalTextRefs`. For `computer_action` with `action: "type"`, the agent should use one of those IDs as `text_ref`. The controller resolves it to the source text before native authorization. Supply exactly one of `text_ref` or `text`; an explicit `text` in direct-literal mode must equal a complete admitted source span. Stale or unknown refs and changed text are refused. Existing target, focus, one-use permit and Stop checks still apply. Spelling and paste shortcuts cannot bypass the direct-literal check.

The semantic model can still choose the wrong scope or source span. Composition, translation, copying screen/file text and mixed text-entry tasks remain outside this literal guard and use ordinary `text` mode. An uncertain, invalid or unavailable review refuses capture/input; restate the full instruction if its verified source is unavailable. Review has a 60-second deadline and at most three attempts per run. Exact submitted text does not prove the final application contents; observe again to verify the result. See the [provisional repair evidence](../docs/acceptance.md#provisional-feedback-repair-checks--2026-11-29) for the bounded checks performed so far.

## Completion after desktop input

Before native input, the controller saves a pending-verification state in the session. `finish_turn` with `completed_increment` is refused until a later real `computer_observe` completes capture and accepted image analysis for the current session and input generation. Assistant prose, reported checks and replayed observation results cannot clear this state. Stop, desktop disablement and session reload preserve it. A failed state write prevents native input.

`blocked` and `needs_input` can report unresolved verification and leave the pending state intact. Sessions without unverified desktop input can still finish coding work normally. An accepted observation proves that a real capture/analysis path ran; it does not prove that the model's description or conclusion is correct. Check the visible result before reporting success.

## Capture errors

Known capture failures show a specific reason and recovery guidance above the tool result JSON. The controller supplies fixed `errorStage`, `errorMessage` and `recoveryHint` values for these causes; unrecognized helper text and transport stderr stay out of the observation error message. A failed observation creates no action authority and submits no input.

| Capture cause | Recovery |
| --- | --- |
| `foreground_window_outside_primary` | Restore or move the visible window fully onto the primary display, then observe again |
| `foreground_window_changed` | Keep the target window in front until observation finishes, then observe again |
| `foreground_window_unavailable` | Bring the target window to the front, then observe again |
| `foreground_geometry_unavailable` | Restore the target window on the primary display, then observe again; unverified geometry remains refused |
| `desktop_locked` | Unlock the ordinary desktop and bring the target window to the front, then observe again |

## Checks and input authorization

```sh
python3 desktop/portable_desktop.py selftest
python3 desktop/portable_desktop.py doctor
node --test tests/portable-desktop.test.mjs
```

`doctor` reads dependency/session readiness only. It does not capture the screen, submit input, or grant permissions. `selftest` checks the bounded command schema and does not operate the desktop.

Actual actions require the existing one-use controller permit. The portable transport holds its live Unix-socket claim and creates a short-lived loopback bridge for the native helper. The bridge accepts one client, binds the exact action-body hash and closes on Stop/revocation. Native input re-reads the foreground process creation time, window, display and target role/label/geometry before each bounded input step. Keyboard input also rechecks focus. The model cannot provide raw coordinates or an arbitrary shell command to this helper.

The standalone X11 smoke test submits input only to a neutral window that it creates. Run it explicitly inside a disposable desktop session:

```sh
sudo apt-get install python3-gi gir1.2-gtk-3.0 openbox xvfb dbus-x11 at-spi2-core
dbus-run-session -- xvfb-run -a sh -c 'openbox >/tmp/agentau-openbox.log 2>&1 & desktop/.venv/bin/python desktop/gui_smoke.py --run'
```

OS-level smoke checks establish capture/accessibility/input behavior only. They do not establish end-to-end model understanding of screenshots or every application's compatibility. Keep those acceptance results separate.

The Windows fixture passed at revision `fba4ee5` in [CI run 46152329365](https://github.com/menjunyi/agentau-workbench/actions/runs/46152329365). Its owned maximized window reported UIA/Win32 bounds `(x=-8, y=-8, width=1040, height=736)`, DWM visible bounds `(0, 0, 1024, 720)` and primary-display bounds `(0, 0, 1024, 768)`. The previous UIA containment check would reject it; the visible-bounds observation passed. Moving the owned window partly off the primary display was still rejected. The fixture also verified typed-text readback, a button event and primary-display PNG capture. Physical Windows 11 and arbitrary application compatibility remain unverified; see the separate [WSL2 acceptance record](../docs/wsl2-acceptance.md).
