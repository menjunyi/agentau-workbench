# Portable release implementation plan

Goal: distributable AgentAU Workbench with an executable setup flow and deployment README.

1. Curate the independent generic source snapshot and record its file hashes.
2. Adapt native capability and runner host probes for macOS/Linux. Keep the VM contract and no-host-shell rule.
3. Add a first-run setup CLI that creates owner-private profile state, renders an architecture-correct Lima VM, verifies provisioning and activates project binding.
4. Add a start CLI with private key entry and useful startup errors. Share only a placeholder environment example.
5. Generate source documentation with CodeWiki, then reconcile README instructions with executable commands.
6. Run isolated setup/security tests, a fresh VM launch and ordinary UI coding test; record unavailable platform/device checks.
7. Scan the full tracked export for credentials/private data, publish the standalone source and return the source/README links.

Verification follows the source-grounded Superpowers planning and verification workflow read on November 28, 2026. Existing task authorization covers implementation and sharing.
