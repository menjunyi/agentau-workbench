import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { setImmediate as yieldToController } from "node:timers/promises";
import { STATE, WORKSPACE, PORT, PROJECT, atomic, redact } from "./config.mjs";
import { projectTaskGuidance } from "./project-guidance.mjs";
import { completion, validateMessage, ModelResponseError } from "./model.mjs";
import { extractHumanContracts, planCompaction, finishCompaction } from "./compaction-context.mjs";
import { validateCall, reconcilePending } from "./recovery.mjs";
import { buildContinuationRecords } from "./continuation-records.mjs";
import { primaryProgressHint } from "./primary-progress.mjs";
import { projectNotesState, projectNotesSchemas, projectNotesGuidance } from "./project-notes.mjs";
import { shellState, shellSchemas, shellGuidance } from "./shell-capability.mjs";
import { schemas, execute, INPUTS, skillDiscoverySnapshot, invalidateComputerSession, invalidateBrowserSession, revokeBrowserObservation } from "./tools.mjs";
import { serializeToolResult } from "./tool-result-delivery.mjs";
import { createReadLedger, recoverReadLedger, observeReadCandidate, planSourceWorkingSet, attestSourceRequest, confirmSourceResponse } from "./source-working-set.mjs";
import { createSourceFreshness } from "./source-freshness.mjs";
import { withWorkspaceMutation } from "./workspace-mutations.mjs";
import { checkDesktopCompletion } from './desktop-verification.mjs';
export const sessions = new Map();
for (const name of fs.readdirSync(path.join(STATE, "sessions"))) {
  if (name.endsWith(".json")) {
    try {
      const s = JSON.parse(
        fs.readFileSync(path.join(STATE, "sessions", name), "utf8"),
      );
      if (["running", "waiting", "tool"].includes(s.status)) {
        s.status = "interrupted";
        s.error = "The server restarted. Continue this session to resume.";
      }
      sessions.set(s.id, s);
    } catch {}
  }
}
for (const s of sessions.values()) {
  s.journal ||= {};
  for (const [id, result] of Object.entries(s.executed || {}))
    if (!s.journal[id]) s.journal[id] = { status: "completed", result };
  s.messages = reconcilePending(s.messages, s.journal);
}
const controls = new Map();
export function save(s) {
  atomic(path.join(STATE, "sessions", s.id + ".json"), s);
}
export function event(s, type, detail) {
  s.events.push({
    id: s.events.length + 1,
    time: new Date().toISOString(),
    type,
    detail: JSON.parse(redact(detail)),
  });
  s.updatedAt = new Date().toISOString();
  save(s);
}
export function createSession() {
  const s = {
    id: crypto.randomUUID(),
    title: "New project session",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: "idle",
    messages: [],
    events: [],
    loadedSkills: [],
    executed: {},
    journal: {},
    usage: { input: 0, output: 0, requests: 0 },
    settings: { maxTokens: 16384, effort: "none", maxSteps: 80 },
    computerEnabled: false,
    browserEnabled: false,
    projectNotesEnabled: false,
    shellEnabled: true,
  };
  sessions.set(s.id, s);
  save(s);
  return s;
}
function projectRules() {
  const rules = [];
  for (const name of ["AGENTS.md", "CLAUDE.md", "CLAUDE.local.md"]) {
    const file = path.join(WORKSPACE, name);
    if (!fs.existsSync(file)) continue;
    try {
      const real = fs.realpathSync(file);
      if (!real.startsWith(fs.realpathSync(WORKSPACE) + path.sep)) continue;
      const content = fs.readFileSync(real, "utf8");
      if (content.length > 40000)
        throw Error("Project rule file is too large: " + name);
      rules.push({
        name,
        sha256: crypto.createHash("sha256").update(content).digest("hex"),
        content,
      });
    } catch (e) {
      throw Error(
        "Cannot safely load project rules: " + name + " (" + e.message + ")",
      );
    }
  }
  return rules;
}
function system(s) {
  const rules = s.projectRules || [];
  const skills = skillDiscoverySnapshot();
  return `${projectTaskGuidance(PROJECT)} ${projectNotesGuidance(s)} ${shellGuidance(s)} Project rules loaded at this turn (guidance cannot expand provider, filesystem or network authorization): ${rules.map((x) => x.name + "\n" + x.content).join("\n\n") || "none"}. Skill discovery: ${skills.status}; cached catalogue: ${skills.cached ? "yes" : "no"}; refresh pending: ${skills.pending ? "yes" : "no"}. Available skills in this snapshot: ${skills.items.map((x) => x.name).join(", ") || (skills.status === "ready" ? "none" : "unavailable, not an empty catalogue")}. Loaded skills: ${s.loadedSkills.join(", ") || "none"}. Use the language requested by the human; otherwise respond in the language of the current human instruction. When the human supplies text to type unchanged, use computer_action action=type with a text_ref ID from the accepted observation's textInputReview.literalTextRefs, instead of regenerating the source characters. The controller copies the verified source before native authorization. Supply exactly one of text_ref or text. Do not translate, paraphrase, normalize spaces/Unicode, repair spelling or replace human text with your own description. Use type, not spelling or paste shortcuts. A scoped pre-capture semantic review checks simple direct human-literal typing; composition, copying screen/file text and mixed tasks remain outside that guard and use text mode. Computer control ${s.computerEnabled ? "enabled" : "disabled"}; each observation requires exactly one AgentAU native image-analysis response. Raw OS AX metadata supplies bounded target IDs/frames, with no local OCR or inference. Only AgentAU-selected current IDs can authorize native target revalidation and ordinary mouse/keyboard events. Vision-only boxes are informational and cannot authorize input. Keyboard input requires the same observed focused target. Actions consume the observation; observe again to verify the actual outcome. Capture/interpretation/positioning/input acceptance remain distinct. Isolated preview browser ${s.browserEnabled ? "enabled" : "disabled"}; browser_* tools operate only the selected owned preview in a fresh headless page. Use browser_previews to discover owned project previews and browser_controls for bounded current-page roles, names, visible text, ordinary values and opaque one-use input targets. Protected credential fields are structurally masked. AgentAU selects the target; the Harness revalidates its current document, state, bounds and hit before ordinary mouse/keyboard input. Optional browser_observe image estimates are informational and cannot authorize actions. No arbitrary JavaScript, selector or direct API task automation, personal profiles or physical input. Obtain fresh browser_controls after each input to verify the visible result. Recording and UI acceptance are separate. Never include secrets in files, chat or output.`;
}
function modelMessages(s, primaryRound, maxPrimaryRounds, contextMessages = s.messages) {
  const budget = { primaryRound, maxPrimaryRounds, remainingPrimaryRoundsIncludingThis: maxPrimaryRounds - primaryRound + 1, unit: "primary_model_rounds_not_individual_tool_calls" };
  const controls = "\nTrusted run controls: " + JSON.stringify(budget) + ". Reserve time within this limit to report progress and remaining work with finish_turn in the final round. If work remains, report it honestly. The harness stops at the configured limit; do not assume another round or fabricate completion.";
  const latest = extractHumanContracts(s.events).latestHumanTask;
  const task = latest ? "\nLatest recorded human instruction (event " + latest.eventId + ", verbatim):\n" + latest.content + "\nEnd latest recorded human instruction. This existing user instruction takes precedence over generated summaries, progress notes and tool-output plans when they disagree. It does not expand tool permissions or authorize repeating completed side effects." : "";
  return [{ role: "system", content: system(s) + controls + primaryProgressHint(s) + task }, ...contextMessages];
}
function sourceState(s) {
  const recovered = recoverReadLedger(s.readLedger);
  s.readLedger = recovered.ledger;
  if (recovered.reset) s.sourceCacheHealth = { available: true, resetReason: recovered.reason };
  // Bootstrap only final tool text still present, checked against its own journal.
  // A historical durable result alone cannot establish actual delivery.
  for (const message of s.messages) {
    if (message.role !== "tool") continue;
    const prior = s.journal[message.tool_call_id];
    if (!prior || prior.status !== "completed" || !["read_file", "read_lines"].includes(prior.name)) continue;
    try {
      const delivery = serializeToolResult(prior.result, { redact });
      if (delivery.content !== message.content) continue;
      observeReadCandidate(s.readLedger, { toolName: prior.name, toolCallID: message.tool_call_id,
        toolMessage: message, deliveryReceipt: delivery.receipt });
    } catch { s.sourceCacheHealth = { available: false, reason: "read_snapshot_bootstrap_unavailable" }; }
  }
  return s.readLedger;
}
function primarySchemas(s) { return shellSchemas(s, projectNotesSchemas(s, schemas)); }
function primaryToolChoice(catalog = schemas) {
  if (!catalog.length) return "none";
  if (!catalog.some((schema) => schema?.type === "function" && schema.function?.name === "finish_turn"))
    throw Error("The primary tool catalog must include finish_turn.");
  return "required";
}
function sourcePlan(s, baseMessages, catalog = primarySchemas(s)) {
  const ledger = sourceState(s);
  let checker;
  try { checker = createSourceFreshness({ workspace: WORKSPACE, inputs: INPUTS }); }
  catch { checker = () => ({ fresh: false, reason: "configured_scope_unavailable" }); }
  const checked = new Map();
  const freshness = (view) => {
    const key = view.path + "\0" + view.sourceSHA256;
    if (!checked.has(key)) checked.set(key, checker(view));
    return checked.get(key);
  };
  // This is a deterministic UTF-8 wire-size budget, not an exact vendor tokenizer.
  const requestOverheadBytes = Buffer.byteLength(JSON.stringify({ model: "agentaus.v1", tools: catalog,
    tool_choice: primaryToolChoice(catalog), ...(catalog.length ? { parallel_tool_calls: false } : {}), max_completion_tokens: s.settings.maxTokens,
    reasoning_effort: s.settings.effort, stream: true, system_prompt_overwrite: true }), "utf8") + 256;
  return planSourceWorkingSet(ledger, baseMessages, { freshness, maxSourceBytes: 65536,
    maxRequestBytes: 230000, requestOverheadBytes });
}
function sourceHealth(s) {
  const known = ["invalid_optional_source_cache", "read_snapshot_bootstrap_unavailable", "optional_source_cache_unavailable", "read_snapshot_tracking_unavailable", "source_response_confirmation_unavailable"];
  return { available: s.sourceCacheHealth?.available !== false,
    ...(known.includes(s.sourceCacheHealth?.reason) ? { reason: s.sourceCacheHealth.reason } : {}),
    ...(known.includes(s.sourceCacheHealth?.resetReason) ? { resetReason: s.sourceCacheHealth.resetReason } : {}) };
}
function sourceEventReceipt(s, receipt, budget) {
  // Full latest evidence stays private; polling events carry a bounded projection.
  s.sourceLatestRequestEvidence = { ...receipt, budget };
  const key = receipt.phase === "prepared" ? "preparedIncluded" : "currentlyIncluded";
  const views = receipt[key] || [];
  const result = { ...receipt, [key]: [], rangeRowsComplete: true,
    fullRangeRowCount: views.length,
    fullRangeRowsSHA256: crypto.createHash("sha256").update(JSON.stringify(views)).digest("hex"),
    budget: budget ? { maxSourceBytes: budget.maxSourceBytes, maxRequestBytes: budget.maxRequestBytes,
      requestOverheadBytes: budget.requestOverheadBytes, sourceMessageBytes: budget.sourceMessageBytes,
      totalConstructedRequestBytes: budget.totalConstructedRequestBytes, baseOverBudget: budget.baseOverBudget,
      optionalCacheOmitted: budget.optionalCacheOmitted, cachedSnapshotCount: budget.cachedSnapshots.length,
      decisionCount: budget.decisions.length,
      decisionsSHA256: crypto.createHash("sha256").update(JSON.stringify(budget.decisions)).digest("hex") } : null };
  for (const view of views) {
    const next = { ...result, [key]: [...result[key], view] };
    if (result[key].length >= 16 || Buffer.byteLength(JSON.stringify(next), "utf8") > 9500) break;
    result[key].push(view);
  }
  result.rangeRowsComplete = result[key].length === views.length;
  result.omittedRangeRows = views.length - result[key].length;
  return result;
}
async function prepareSourceRequest(s, baseMessages, signal, catalog) {
  return withWorkspaceMutation(() => {
  try {
    const workingSet = sourcePlan(s, baseMessages, catalog);
    const receipt = attestSourceRequest(s.readLedger, workingSet.messages, workingSet);
    return { messages: workingSet.messages, preparedProof: receipt, budget: workingSet.receipt,
      sourceContext: { ...sourceEventReceipt(s, receipt, workingSet.receipt),
        optionalCacheHealth: sourceHealth(s) } };
  } catch {
    s.readLedger = createReadLedger();
    s.sourceCacheHealth = { available: false, reason: "optional_source_cache_unavailable" };
    return { messages: baseMessages, sourceContext: { optionalCacheHealth: s.sourceCacheHealth,
      currentlyIncluded: [], explanation: "No source delivery is asserted by the unavailable optional cache; the original task/tool messages remain intact." } };
  }
  }, { signal });
}
function stopIfAborted(signal) {
  if (signal?.aborted) throw new DOMException("Stopped; saved context is preserved", "AbortError");
}
function compactedRequestBudget(s, contextMessages, primaryRound, maxPrimaryRounds) {
  // Planning uses a detached ledger and never attests a request or source delivery.
  const shadow = structuredClone(s);
  shadow.messages = contextMessages;
  const workingSet = sourcePlan(shadow, modelMessages(shadow, primaryRound, maxPrimaryRounds));
  const catalog = primarySchemas(shadow);
  const wire = JSON.stringify({
    model: "agentaus.v1", messages: workingSet.messages, stream: true,
    system_prompt_overwrite: true, max_completion_tokens: s.settings.maxTokens,
    reasoning_effort: s.settings.effort, tools: catalog, tool_choice: primaryToolChoice(catalog),
    ...(catalog.length ? { parallel_tool_calls: false } : {}),
  });
  return { utf8Bytes: Buffer.byteLength(wire, "utf8"), utf16Units: wire.length,
    maxUTF8Bytes: 230000, maxUTF16Units: 230000,
    optionalSourceBytes: workingSet.receipt.sourceMessageBytes,
    requestMessagesSHA256: crypto.createHash("sha256").update(JSON.stringify(workingSet.messages)).digest("hex") };
}
export async function compact(s, signal, {
  primaryRound = s.settings.maxSteps, maxPrimaryRounds = s.settings.maxSteps,
} = {}) {
  stopIfAborted(signal);
  sourceState(s);
  s.status = "compacting";
  event(s, "status", { message: "Compacting context with deterministic controller records" });
  const records = buildContinuationRecords({ events: s.events, journal: s.journal,
    knownToolNames: schemas.map(schema => schema.function.name), readLedger: s.readLedger, redactResult: redact, maxContinuationBytes: 210000 });
  if (!records.ok) throw Error(records.error.message);
  const journalSHA256 = crypto.createHash("sha256").update(JSON.stringify(s.journal)).digest("hex");
  let plan, finished, budget, lastError;
  for (let recentGroups = 4; recentGroups >= 1; recentGroups--) {
    plan = planCompaction({ messages: s.messages, events: s.events, recentGroups,
      maxInputUnits: 180000, maxOutputUnits: 180000, summaryReserveUnits: records.summary.length });
    if (!plan.ok) { lastError = plan.error.message; continue; }
    finished = finishCompaction(plan, records.summary, { messages: s.messages, events: s.events });
    if (!finished.ok) { lastError = finished.error.message; continue; }
    budget = compactedRequestBudget(s, finished.messages, primaryRound, maxPrimaryRounds);
    if (budget.utf8Bytes <= budget.maxUTF8Bytes && budget.utf16Units <= budget.maxUTF16Units) break;
    lastError = "The full compacted primary request, including tools, task controls and source snapshots, exceeds its UTF8 or UTF16 budget.";
    finished = null;
  }
  if (!finished?.ok) throw Error("Context compression could not preserve the complete human task and tool groups within budget. Original context retained. " + (lastError || "Narrow the task or use a new scoped session."));
  // Let an accepted Stop reach the controller before the synchronous commit gate.
  await yieldToController();
  stopIfAborted(signal);
  if (crypto.createHash("sha256").update(JSON.stringify(s.journal)).digest("hex") !== journalSHA256)
    throw Error("Controller journal changed during compaction. Original context retained.");
  const current = buildContinuationRecords({ events: s.events, journal: s.journal,
    knownToolNames: schemas.map(schema => schema.function.name), readLedger: s.readLedger, redactResult: redact, maxContinuationBytes: 210000 });
  if (!current.ok || current.sourceFingerprints.humanSourcesSHA256 !== records.sourceFingerprints.humanSourcesSHA256 || current.sourceFingerprints.sourceReadLedgerSHA256 !== records.sourceFingerprints.sourceReadLedgerSHA256 || current.summary !== records.summary)
    throw Error("Durable human instructions, read coverage or structural continuation records changed during compaction. Original context retained.");
  const checked = finishCompaction(plan, records.summary, { messages: s.messages, events: s.events });
  if (!checked.ok) throw Error(checked.error.message);
  // Recompute the complete request after the yield; source freshness can change.
  budget = compactedRequestBudget(s, checked.messages, primaryRound, maxPrimaryRounds);
  if (budget.utf8Bytes > budget.maxUTF8Bytes || budget.utf16Units > budget.maxUTF16Units)
    throw Error("Complete compacted primary request exceeds its UTF8 or UTF16 budget; original context retained.");
  stopIfAborted(signal);
  s.messages = checked.messages;
  event(s, "compaction", {
    mode: "deterministic_controller_records_v1", summary: plan.requiresSummary ? records.summary : "Exact human instructions and recent complete groups retained; no older groups required continuation records.",
    summaryModelRequestDispatched: false, sourceFingerprints: records.sourceFingerprints,
    originalMessages: plan.stats.originalMessages, originalGroups: plan.stats.originalGroups,
    retainedRecentGroups: plan.stats.retainedRecentGroups, retainedRecentMessages: plan.stats.retainedRecentMessages,
    omittedOldGroups: plan.stats.originalGroups - plan.stats.retainedRecentGroups,
    omittedOldTranscriptBodies: plan.stats.originalGroups > plan.stats.retainedRecentGroups, continuation: records.stats, fullPrimaryRequestBudget: budget,
    pinnedHumanEvents: checked.pinnedHumanEvents, originalTaskTextPreserved: true,
    controllerMarkersEstablishSemanticSuccess: false,
  });
}
function tokenCount(usage, primary, alias) {
  for (const key of [primary, alias])
    if (Number.isSafeInteger(usage?.[key]) && usage[key] >= 0) return usage[key];
  return null;
}
function usage(s, r, sourceContext, failedStreamResponse = false) {
  const u = r.usage || null;
  const input = tokenCount(u, "input_tokens", "prompt_tokens");
  const output = tokenCount(u, "output_tokens", "completion_tokens");
  if (input !== null) s.usage.input += input;
  else s.usage.unknownInputTokenResponses = (s.usage.unknownInputTokenResponses || 0) + 1;
  if (output !== null) s.usage.output += output;
  else s.usage.unknownOutputTokenResponses = (s.usage.unknownOutputTokenResponses || 0) + 1;
  s.usage.requests++;
  if (failedStreamResponse)
    s.usage.failedStreamResponses = (s.usage.failedStreamResponses || 0) + 1;
  event(s, "usage", {
    usage: u,
    usageAvailability: input !== null && output !== null ? "reported" : input === null && output === null ? "unavailable" : "partial",
    responseComplete: !failedStreamResponse,
    ...(r.streamReceipt ? { streamReceipt: r.streamReceipt } : {}),
    ...(sourceContext ? { sourceContext } : {}),
    model: r.model,
    finishReason: r.choices?.[0]?.finish_reason,
    requestId: r.id,
  });
}
export async function startCompact(s) {
  if (controls.has(s.id)) throw Error("This session is already running");
  const ctl = new AbortController();
  controls.set(s.id, ctl);
  s.status = "compacting";
  s.error = null;
  save(s);
  try {
    await compact(s, ctl.signal);
    s.status = ctl.signal.aborted ? "stopped" : "idle";
  } catch (e) {
    s.status = ctl.signal.aborted ? "stopped" : "error";
    if (!ctl.signal.aborted) {
      s.error = redact(e.message);
      event(s, "error", { message: s.error });
    }
  } finally {
    controls.delete(s.id);
    save(s);
  }
}
export function stop(s) {
  invalidateBrowserSession(s.id);
  invalidateComputerSession(s.id, "stop");
  controls.get(s.id)?.abort();
  s.status = "stopped";
  event(s, "status", {
    message: "Stopped. Saved work and tool results are retained.",
  });
}
export function activeSessionCount() {
  return controls.size;
}
export function start(s, message) {
  if (controls.has(s.id)) throw Error("This session is already running");
  if (typeof message !== "string" || !message.trim())
    throw Error("Enter a prompt");
  if (message.length > 120000)
    throw Error("Prompt is too long. Reference a requirements file instead.");
  s.projectRules = projectRules();
  revokeBrowserObservation(s.id);
  s.messages = reconcilePending(s.messages, s.journal);
  if (
    s.title === "New project session" &&
    !s.events.some((e) => e.type === "user")
  )
    s.title = message.trim().slice(0, 50);
  s.messages.push({ role: "user", content: message });
  event(s, "user", { content: message,
    sourceSHA256: crypto.createHash('sha256').update(message, 'utf8').digest('hex'),
    contentRedacted: redact(message) !== message });
  s.status = "running";
  s.error = null;
  save(s);
  invalidateComputerSession(s.id, "stop");
  const ctl = new AbortController();
  controls.set(s.id, ctl);
  run(s, ctl).finally(() => {
    s.messages = reconcilePending(s.messages, s.journal);
    controls.delete(s.id);
    save(s);
  });
}
async function run(s, ctl) {
  try {
    for (let step = 0, nudges = 0, emptyRetries = 0; step < s.settings.maxSteps; step++) {
      if (ctl.signal.aborted) return;
      const size = JSON.stringify(s.messages).length;
      if (
        (s.lastPromptTokens || 0) > 70000 ||
        Buffer.byteLength(JSON.stringify(s.messages), "utf8") > 210000
      )
        await compact(s, ctl.signal, { primaryRound: step + 1, maxPrimaryRounds: s.settings.maxSteps });
        stopIfAborted(ctl.signal);
      const catalog = primarySchemas(s);
      const toolChoice = primaryToolChoice(catalog);
      s.status = "waiting";
      const sourceRequest = await prepareSourceRequest(s, modelMessages(s, step + 1, s.settings.maxSteps), ctl.signal, catalog);
      stopIfAborted(ctl.signal);
      const requestMessages = sourceRequest.messages;
      const latestHuman = extractHumanContracts(s.events).latestHumanTask;
      event(s, "status", {
        message: `Waiting for Agentaus · step ${step + 1}`,
        step: step + 1,
        sourceContext: sourceRequest.sourceContext,
        modelRequestMessagesSHA256: crypto.createHash("sha256").update(JSON.stringify(requestMessages)).digest("hex"),
        latestHumanContract: latestHuman ? {
          eventId: latestHuman.eventId,
          sha256: crypto.createHash("sha256").update(latestHuman.content).digest("hex"),
          utf16Units: latestHuman.content.length,
          verbatimIncluded: requestMessages.some((message) => typeof message.content === "string" && message.content.includes(latestHuman.content)),
        } : null,
      });
      let r;
      try {
        r = await completion(requestMessages, {
          tools: catalog,
          toolChoice,
          signal: ctl.signal,
          maxTokens: s.settings.maxTokens,
          effort: s.settings.effort,
          stream: true,
        });
      } catch (error) {
        if (error.streamAttempted === true)
          usage(s, { ...error.responseMetadata, usage: error.reportedUsage, streamReceipt: error.streamReceipt }, undefined, true);
        throw error;
      }
      const promptTokens = tokenCount(r.usage, "input_tokens", "prompt_tokens");
      if (promptTokens !== null) s.lastPromptTokens = promptTokens;
      let msg, validationError;
      try { msg = validateMessage(r); } catch (error) { validationError = error; }
      let confirmedSource;
      try { if(!validationError && !ctl.signal.aborted && sourceRequest.preparedProof) confirmedSource = confirmSourceResponse(s.readLedger, sourceRequest.preparedProof, r); }
      catch { s.sourceCacheHealth = { available: false, reason: "source_response_confirmation_unavailable" }; }
      usage(s, r, confirmedSource ? sourceEventReceipt(s, confirmedSource, sourceRequest.budget) : null);
      stopIfAborted(ctl.signal);
      if (validationError) {
        const choice = r.choices?.[0], message = choice?.message;
        if (validationError instanceof ModelResponseError && validationError.modelFailureCategory === 'empty_completion'
          && Array.isArray(r.choices) && r.choices.length === 1 && choice.finish_reason === 'stop'
          && message?.role === 'assistant' && !message.content?.trim()
          && (message.tool_calls == null || Array.isArray(message.tool_calls) && message.tool_calls.length === 0)
          && message.function_call == null && message.refusal == null
          && emptyRetries === 0 && step + 1 < s.settings.maxSteps) {
          emptyRetries++;
          event(s, 'status', {
            message: 'Agentaus returned an empty response. Retrying once within the current turn budget; saved tool results are retained.',
            reason: 'empty_completion', attempt: emptyRetries, nextStep: step + 2,
          });
          await yieldToController();
          stopIfAborted(ctl.signal);
          continue;
        }
        throw validationError;
      }
      if (r.choices[0].finish_reason === "length" && msg.tool_calls?.length)
        throw Error(
          "Agentaus truncated a tool call. No tool was executed. Continue with a smaller change.",
        );
      s.messages.push(msg);
      if (msg.content)
        event(s, "assistant", {
          content: msg.content,
          finishReason: r.choices[0].finish_reason,
        });
      save(s);
      if (!msg.tool_calls?.length) {
        if (r.choices[0].finish_reason !== "length" && nudges < 2) {
          nudges++;
          s.messages.push({
            role: "user",
            content:
              "The turn has no tool action and no finish_turn. Execute the next small concrete tool step now, or call finish_turn with the actual blockers/remaining work. Do not only announce an intention.",
          });
          event(s, "status", {
            message:
              "Agentaus returned prose without an action. Requesting a concrete step (bounded recovery).",
            attempt: nudges,
          });
          continue;
        }
        s.status = "incomplete";
        event(s, "status", {
          message:
            "No executable action or explicit completion received. Progress saved; continue with a smaller step.",
        });
        return;
      }
      for (const call of msg.tool_calls) {
        stopIfAborted(ctl.signal);
        const fn = call.function || {};
        s.status = "tool";
        event(s, "tool_start", {
          id: call.id,
          name: fn.name,
          arguments: fn.arguments,
        });
        let result;
        try {
          const validated = validateCall(call, schemas);
          const previous = s.journal[call.id];
          if (previous) {
            if (previous.hash && previous.hash !== validated.hash)
              throw Error(
                "Tool ID was reused with different arguments; execution refused",
              );
            if (previous.status !== "completed")
              throw Error(
                "Previous execution is uncertain; inspect project state first",
              );
            result = previous.result;
            event(s, "status", {
              message:
                "Reusing saved tool result; side effect was not repeated",
              id: call.id,
            });
          } else {
            s.journal[call.id] = {
              name: fn.name,
              hash: validated.hash,
              status: "started",
              startedAt: new Date().toISOString(),
            };
            save(s);
            result = await execute(fn.name, validated.args, {
              session: s,
              signal: ctl.signal,
              trackUsage: (r) => usage(s, r),
            });
            s.journal[call.id] = {
              ...s.journal[call.id],
              status: "completed",
              result,
            };
            s.executed[call.id] = result;
            save(s);
          }
        } catch (e) {
          result = { error: redact(e.message) };
          if (s.journal[call.id]?.status === "started") {
            s.journal[call.id] = {
              ...s.journal[call.id],
              status: "completed",
              result,
            };
            save(s);
          }
        }
        if (fn.name === "finish_turn" && !result.error)
          result = checkDesktopCompletion(s, result.status, { signal: ctl.signal }) || result;
        const sourceLedger = sourceState(s);
        const delivery = serializeToolResult(result, { redact });
        const toolMessage = { role: "tool", tool_call_id: call.id, content: delivery.content };
        s.messages.push(toolMessage);
        try {
          observeReadCandidate(sourceLedger, { toolName: fn.name, toolCallID: call.id,
            toolMessage, eventID: s.events.length + 1, deliveryReceipt: delivery.receipt });
        } catch { s.sourceCacheHealth = { available: false, reason: "read_snapshot_tracking_unavailable" }; }
        event(s, "tool_result", { id: call.id, name: fn.name, result, delivery: delivery.receipt });
        if (fn.name === "finish_turn" && !result.error) {
          s.status = result.status === "blocked" ? "incomplete" : "idle";
          event(s, "completion", result);
          return;
        }
        if (ctl.signal.aborted) return;
      }
    }
    s.status = "incomplete";
    event(s, "status", {
      message: "Step budget reached. Progress is saved; continue the session.",
    });
  } catch (e) {
    if (ctl.signal.aborted) {
      s.status = "stopped";
    } else {
      s.status = "error";
      s.error = redact(e.message);
      invalidateBrowserSession(s.id);
      event(s, "error", { message: s.error });
    }
  }
}
export function view(s) {
  return {
    id: s.id,
    title: s.title,
    status: s.status,
    error: s.error,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    loadedSkills: s.loadedSkills,
    projectRules: (s.projectRules || []).map(({ name, sha256 }) => ({
      name,
      sha256,
    })),
    usage: s.usage,
    settings: s.settings,
    computerEnabled: s.computerEnabled,
    browserEnabled: s.browserEnabled === true,
    projectNotes: projectNotesState(s),
    shell: shellState(s),
    events: s.events,
  };
}
