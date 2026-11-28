import { ENDPOINT, API_KEY, STATE, redact } from "./config.mjs";
import { requestReceipt, recordModelFailure } from "./model-diagnostics.mjs";
const contexts = new WeakMap();
const finishValues = new Set(["stop", "length", "tool_calls", "content_filter", "function_call"]);
const failureCategories = new Set(['http_error', 'non_json_response', 'missing_message', 'truncated_completion', 'empty_completion', 'malformed_tool_calls', 'unsupported_content_type', 'filtered_completion', 'invalid_completion']);
const retained = "This response did not dispatch a new local tool action. Earlier saved tool results are retained.";
export class ModelResponseError extends Error {
  constructor(message, category) {
    super(message);
    this.name = 'ModelResponseError';
    this.modelFailureCategory = failureCategories.has(category) ? category : 'invalid_completion';
  }
}
function diagnostic(data, category, fallback = {}) {
  let context = data && typeof data === "object" ? contexts.get(data) : null;
  if (!context) { context = { ...fallback }; if (data && typeof data === "object") contexts.set(data, context); }
  if (context.diagnostic) return context.diagnostic;
  try { context.diagnostic = recordModelFailure({ stateDirectory: STATE, reason: category, response: data, ...context, redact }); return context.diagnostic; }
  catch { return null; }
}
function failure(message, data, category, context) {
  const saved = diagnostic(data, category, context);
  return new ModelResponseError(message + (saved ? ` Diagnostic ${saved.id} saved privately.` : ""), category);
}
function validation(message, category) { const error = new Error(message); error.category = category; return error; }
export async function completion(
  messages,
  {
    tools = [],
    signal,
    maxTokens = 16384,
    effort = "none",
    toolChoice = "auto",
    responseFormat,
  } = {},
) {
  if (!API_KEY) throw Error("No Agentaus API key is configured");
  const payload = {
    model: "agentaus.v1",
    messages,
    stream: false,
    system_prompt_overwrite: true,
    max_completion_tokens: maxTokens,
    reasoning_effort: effort,
    tools,
    tool_choice: tools.length ? toolChoice : "none",
  };
  if (responseFormat !== undefined) payload.response_format = responseFormat;
  if (tools.length) {
    payload.parallel_tool_calls = false;
  }
  const wireBody = JSON.stringify(payload);
  const startedAt = performance.now();
  const r = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
      Accept: "*/*",
      "User-Agent": "AgentAU-Workbench/0.1",
    },
    body: wireBody,
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(240000)])
      : AbortSignal.timeout(240000),
  });
  const text = await r.text();
  const context = { rawText: text, request: requestReceipt(payload, { wireBody }), status: r.status, elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)) };
  let data;
  try { data = JSON.parse(text); } catch {}
  if (data && typeof data === "object") contexts.set(data, context);
  if (!r.ok) {
    const status = Number.isSafeInteger(r.status) && r.status >= 100 && r.status <= 599 ? r.status : "unknown";
    throw failure(`Agentaus HTTP ${status} after ${context.elapsedMs} ms; response details were withheld from the task log. ${retained}`, data, "http_error", context);
  }
  if (data === undefined)
    throw failure(`Agentaus returned an unexpected non-JSON response. ${retained}`, data, "non_json_response", context);
  if (!data?.choices?.[0]?.message)
    throw failure(`Agentaus returned no completion message. ${retained}`, data, "missing_message", context);
  if (data.choices[0].finish_reason === "length") diagnostic(data, "truncated_completion", context);
  return data;
}
function validateValue(data) {
  const choice = data?.choices?.[0], m = choice?.message;
  if (!m || typeof m !== "object" || Array.isArray(m)) throw validation(`Agentaus returned no completion message. ${retained}`, "missing_message");
  if (m.content !== undefined && m.content !== null && typeof m.content !== "string") throw validation(`Agentaus returned an unsupported completion content type. ${retained}`, "unsupported_content_type");
  if (choice.finish_reason === "content_filter") throw validation(`Agentaus filtered this completion. ${retained}`, "filtered_completion");
  if (m.tool_calls !== undefined && m.tool_calls !== null && !Array.isArray(m.tool_calls)) throw validation(`Agentaus returned malformed tool calls. ${retained}`, "malformed_tool_calls");
  if (!m.content?.trim() && !m.tool_calls?.length) {
    const finish = finishValues.has(choice.finish_reason) ? choice.finish_reason : "unknown";
    throw validation(`Agentaus returned no executable content (finish_reason=${finish}). ${retained}`, "empty_completion");
  }
  return { role: "assistant", content: m.content || null, ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}) };
}
export function validateMessage(data) {
  try { return validateValue(data); }
  catch (error) {
    const category = ["missing_message", "unsupported_content_type", "filtered_completion", "malformed_tool_calls", "empty_completion"].includes(error?.category) ? error.category : "invalid_completion";
    const message = category !== "invalid_completion" ? error.message : `Agentaus returned an invalid completion. ${retained}`;
    throw failure(message, data, category);
  }
}
