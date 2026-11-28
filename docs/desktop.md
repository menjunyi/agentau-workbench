# Desktop installation

The maintained setup and platform requirements are in [desktop/README.md](../desktop/README.md). Follow its Linux X11 or Windows WSL2 instructions after selecting `--desktop` during the initial project setup.

An existing installation pins its desktop mode in `.local/core-installation.json`. To change that choice, stop all controllers using this checkout, back up that file, remove only that locator, and rerun the same setup command with the desired mode. Do not replace project bindings or copy a locator from another machine. The macOS helper must be built and granted Screen Recording and Accessibility permission on the destination Mac.

The [acceptance record](acceptance.md) distinguishes local coding checks, native desktop fixture checks, and platform deployment that still needs a real destination machine.
