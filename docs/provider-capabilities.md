# Agentaus capability reference

All model, summary, search and image-analysis requests must use the fixed Agentaus endpoint. The harness and isolated application's local gateway share that restriction. A capability is accepted only after its real result is checked; an upstream convention alone is not an acceptance result.

## Native image analysis

Agentaus accepts a supplier-native tool payload rather than a standard image message:

```json
{
  "model": "agentaus.v1",
  "messages": [
    {"role": "system", "content": "Inspect only the supplied image."},
    {"role": "user", "content": "Describe the visible controls and their locations."}
  ],
  "tools": [
    {"type": "agentaus_image_analyse", "images": [{"image_url": "data:image/png;base64,<image>"}]}
  ],
  "tool_choice": "required",
  "stream": false,
  "system_prompt_overwrite": true
}
```

This path returned actual image interpretations in the earlier local perception benchmark. Those coordinate judgments were inaccurate on the benchmark images. Native image support must therefore be distinguished from reliable pointer targeting. The workbench has integrated it as the optional `computer_observe` argument `analyse_image: true`; local macOS OCR supplies a separate text/coordinate observation. Actual workbench desktop image analysis remains pending normal OS permissions and an end-to-end check. No alternative vision provider is used.

## Provider web search convention

The current [official Chat Completions documentation](https://agentaus.com.au/eng/docs/developers/chat-completions-api) also documents native `{"type":"agentaus_web_search"}` and `{"type":"agentaus_web_fetch"}` entries. Those explicit built-in tools are the documented integration path; the prompt prefix below is an older upstream connector convention. A separate built-in-tool request avoids mixing the coding loop's custom function tools with native tools, which the general tools section currently describes as unsupported. Native search/fetch has not yet been accepted in this workbench. No live search probe was made for this documentation update.

The supplied connector implements `agentaus_web_search` with one Agentaus request whose user prompt begins:

```text
web search this: <query>
Answer from what the search returns, not from memory.
For each factual claim, provide the actual source URL.
If the search returns no usable result, say so.
```

The exact `web search this:` prefix is a convention described and used by the upstream connector. It is not a keyword rule used by this harness to interpret user intent. The model or operator explicitly chooses when to request search. The harness gateway forwards these messages unchanged to Agentaus; it does not call another search service. Search can take longer than an ordinary completion, and a returned answer without inspectable relevant sources must not be accepted as verified research.

The convention is available for the mirror's news/research requirements; those requirements should not be marked unsupported merely because the isolated guest cannot browse arbitrary external URLs. A real search result, relevant working citations and the stored provider request/usage record still need separate UI acceptance. No new search request was made while preparing this reference.

## System messages and language

The gateway preserves the caller's `messages` array. It fixes the provider/model, non-streaming mode and the upstream extension `system_prompt_overwrite: true`; it adds no English-language or locale instruction. The pinned upstream README claims the flag replaces the default persona. The current official documentation instead says caller system messages are layered onto a built-in prompt and cannot completely replace it. These sources conflict; the harness must not promise a full system-prompt override. The meaning/effect of this extension on the present service remains unverified.

Two fully synthetic live probes used the same short facts, an explicit Simplified Chinese requirement and a strict three-field JSON shape, with max_completion_tokens=16384. `none` returned valid JSON containing two Korean fragments; `low` returned valid JSON containing two English sentences. Both finished with `stop` and both failed the Chinese requirement. Usage was respectively 4156 input/43 output and 4156 input/161 output tokens. These two observations do not establish the cause or a general failure rate. No default was changed and no additional probe was attempted. Private diagnostic records preserve the exact prompts/responses and provider IDs.

The vendor's [Trellis Data Agentaus page](https://trellisdata.com/agentaus/) explicitly advertises Chinese questions and translation. The observed failures are unresolved instruction-following failures for these current requests/service responses; they do not establish that the supplier officially lacks Chinese support. The separate speech-transcription API's documented English-only language option must not be generalized to chat.

A third synthetic diagnostic tested a different delivery channel: one required, non-executed `deliver_reply` function with two sentence strings, the same Chinese requirement and none reasoning. The response completed with tool_calls, 4452 input / 70 output tokens, but its function arguments still contained English sentences. The harness only parsed and recorded the result; it executed no product action. This also failed the language requirement. No same-variable retry or automatic default change followed. Future diagnosis should compare complete original request metadata and actual wire behavior while retaining the vendor claim and observed discrepancy; a model-generated Chinese file or mechanically copied input is not a substitute for accepting Chinese generated replies.

The current official reasoning values are `none`, `low` and `high`; the workbench selector follows that list. The official `structured_outputs` and `response_format` options constrain shape; they are not evidence that factual or language instructions will be followed.

## Sources and evidence

- [Official Chat Completions documentation](https://agentaus.com.au/eng/docs/developers/chat-completions-api), checked 28 November 2026: system-message precedence, supported reasoning options, built-in search/fetch/image tools and structured output.

- Upstream connector commit `20d4ffaf8b0bbab1895900795d4a33df6f441786`: root README “Wire format”, “Web search”; `agentaus_bridge/tools.py::run_web_search`.
- Local Nexora perception benchmark, 28 November 2026: native `agentaus_image_analyse` payload and recorded interpretations. Private benchmark outputs and requirements are not included in this repository's public packaging.
- Workbench implementation: `model.mjs`, `server.mjs` and `tools.mjs`. The private gateway audit stores provider request ID, finish reason, usage and elapsed time without prompts or secrets.
