# Architecture and boundaries

The controller is a local Node HTTP server. The browser sends user tasks to a durable session; `runtime.mjs` calls Agentaus and executes its typed tools. Source edits use bounded project paths and versioned file hashes. Sessions preserve model messages, tool attempts, errors, usage and the structured completion result.

`scripts/setup.mjs` selects the user's project, creates an owner-private profile, renders a dedicated Lima Linux VM and verifies its root-owned binding marker. Each project has separate ports, state, VM runtime data and an instance reservation. Existing profiles cannot silently change workspace identity.

Shell jobs execute through the selected VM, not the host shell. Code is copied between the selected workspace and guest directory; `.git`, `.env`, dependencies and runtime state are excluded. Foreground jobs have bounded write/network privileges. A managed background job additionally permits the configured preview listener and runtime data writes. An unsupported boundary stops execution rather than falling back to a host shell.

The controller keeps the real provider credential. The project's local AI gateway accepts only authenticated, non-streaming Agentaus completion requests. Project tools receive a scoped token for that gateway, not the user's provider API key.

Desktop control is a separate session capability outside the coding VM. macOS uses a signed native helper. Portable desktop mode uses a platform dependency doctor and OS-specific Python adapter. The model chooses only fresh OS target IDs from an observation; the native helper rechecks target/window/focus metadata and the one-shot authorization before input. Missing dependencies, unsupported sessions and stale observations produce explicit errors. See [desktop setup](desktop.md).

The HTTP interface binds loopback and is intended for one local owner. Public hosting requires a separate authentication and access-control design. The setup command creates local virtualization resources and downloads pinned Ubuntu images; it does not create cloud infrastructure.
