# AgentAU Workbench implementation plan

Goal: deliver an Agentaus-only local coding harness usable entirely through mouse and keyboard.

Architecture: Node HTTP server, persisted sessions and serial model/tool loop. Memory-only Agentaus secret, scoped gateway and sandboxed project tools. Plain browser UI polls durable events.

- [x] Implement fixed Agentaus gateway and workspace boundaries; replace the failed host process boundary with the dedicated VM.
- [x] Implement durable loop, serial tools, bounded recovery, journal reconciliation, Stop and context locks; local fixture checks pass.
- [x] Implement skills, scoped project rules and read-only paged PRD references; expose loaded context and workspace.
- [x] Deliver UI early to operator, collect feedback and repair reported blocking issues; continue independent acceptance.
- [x] Implement OCR observation/actions, optional native Agentaus image analysis and visible passive permission preparation.
- [ ] Obtain normal OS grants after the pending user response; verify observation and actual desktop actions.
- [x] Cut over to the user LaunchAgent with session/gateway/permission safety gates and recoverable snapshots; independently verify process-exit recovery and registry/icon changes.
- [ ] Check the service-directory card and its link through the normal UI; verify the complete VM/app startup recipe separately.
- [x] Install local media/document tools in the dedicated VM; pass actual smoke, isolation and unchanged-data checks.
- [ ] Complete UI interaction/responsiveness/persistence and operation recording; report results independently from mirror acceptance.
