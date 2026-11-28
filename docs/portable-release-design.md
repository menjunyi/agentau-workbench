# Portable release design

Requested result: share the independent AgentAU Workbench source with a README that lets another person deploy it. The owner requires macOS, Windows and Linux deployment. Desktop operation is a separate platform capability.

## Agreed scope and implementation decisions

- Export the existing generic harness implementation to a standalone repository. Exclude credentials, inputs, sessions, profiles, recordings and personal service state.
- Preserve Agentaus-only model calls, owner-selected project roots, isolated execution, versioned edits, durable sessions and explicit computer permissions.
- Reuse the Lima Linux execution boundary. macOS uses VZ; Linux and Windows via Ubuntu WSL2 use QEMU. Do not add an unrestricted host shell fallback.
- Generate a fresh profile, reservation and VM binding for each installation. Users provide their own Agentaus API key.
- Make native desktop capability optional. Existing native control supports macOS only and is experimental. Windows/Linux desktop control uses dedicated Python OS adapters with fresh target proofs and one-shot action authorization. Linux requires X11; Windows desktop control is bridged from Ubuntu WSL2 to Windows Python.
- Document platform checks separately from operating-system tests actually performed. Run CI on Linux and macOS, and validate the Windows WSL path as Linux rather than claim native Windows support.

## Acceptance

A clean checkout contains no owner credentials or private session data. Setup validates prerequisites, renders owner-local paths and fails clearly on unsupported configurations. The README gives dependency installation, setup, key entry, launch, project selection, stop, update and troubleshooting steps. A new isolated instance must launch and edit/check a synthetic repository through the normal UI. Existing instances are not changed.
