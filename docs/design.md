# AgentAU Workbench design

Date: 2026-11-28. User-authorized implementation with two main agents.

## Requirements

A local, prompt-driven coding and desktop harness. All model requests go to Agentaus, including context summaries. The operating agent uses only ordinary mouse and keyboard input in the UI. It submits prompts; the model performs code changes through auditable tools. The builder agent implements the harness only. Nexora mirror code must be produced by Agentaus through the harness.

## Approach

Extend the supplied connector repository with an independent web harness. Use the supplier's OpenAI-compatible Chat Completions protocol, Accept */*, serial tool turns, small tasks and bounded recovery. The upstream protocol sends system_prompt_overwrite, but the current official documentation says caller system messages cannot completely replace the supplier's internal prompt; full replacement is not a guaranteed capability. This avoids Claude Code's direct Anthropic checks. Keep the upstream connector implementation unchanged; the repository README provides an entry to the independent workbench. Any public packaging must contain only independently written harness files and source references because no repository-wide license was found upstream.

A Node HTTP server holds credentials in memory. A private Python bootstrap retrieves the exact encrypted SSM record after verifying the AWS account and execs Node. It never persists the API key. A project-specific local gateway forwards only to Agentaus. No provider fallback exists. File tools enforce real paths. Shell tools now run only inside a dedicated plain-mode Lima VM with a sanitized environment, no host mounts, guest agent or sudo. A failed host Seatbelt environment-isolation test caused this architectural change; its failure remains recorded. Host file tools validate real paths, and controlled code synchronization never follows escaping links. VM runtime data lives outside synchronization. Separate workspace, state, gateway token and port isolate the mirror from production.

## Interface

Compact conversation UI, sessions, visible execution events, Stop and continuation, loaded skills, reference documents, output workspace, token usage, errors, processes and file browsing. Text input grows with content. Sessions persist before/after side effects. Incomplete model replies remain errors rather than completed tasks.

## Computer capability

Desktop observations use local OCR text and coordinates. An explicit option invokes Agentaus’s built-in image-analysis tool with the supplier's native tools payload; its end-to-end desktop use remains to be verified. Mouse/keyboard actions require the explicit desktop capability. Screenshot metadata alone is never described as visual understanding. The operator owns the shared desktop during acceptance.

## Acceptance

Test protocol errors, blank/truncated replies, tool arguments, path/symlink escape, side-effect deduplication, stop/reload/resume, skills loading, gateway restrictions and key redaction. Operating agent tests actual UI at desktop/tablet/mobile sizes and records a playable operation video. Root reviews evidence. Mirror acceptance is separate from harness unit tests.

Sources: upstream commit 20d4ffaf8b0bbab1895900795d4a33df6f441786; agentaus_api_doc.md; README API contract; agentaus_bridge/{upstream_http,harmony,skills,compact}.py inspected as protocol reference. Superpowers entry, brainstorming and writing-plans read from obra/superpowers, 2026-11-28. Explicit current implementation authorization overrides repeated design approval defaults.
