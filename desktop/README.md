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

Administrator/UAC secure desktops, locked sessions and controls without accessibility metadata are unsupported. Run the workbench and ordinary target applications under the same Windows user. The adapter does not elevate privileges or grant OS permissions.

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
