import { ENDPOINT, API_KEY, STATE, redact } from "./config.mjs";
import { requestReceipt, recordModelFailure } from "./model-diagnostics.mjs";
import { readCompletionStream, safeStreamReceipt, StreamCompletionError } from "./completion-stream.mjs";
import { createHash } from "node:crypto";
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
function emptyStreamReceipt() {
  return { receivedBytes: 0, hashedBytes: 0, frameCount: 0, doneSeen: false, finishSeen: false,
    usageSeen: false, contentUnits: 0, toolCallCount: 0, terminalBoundary: "error",
    bodyReadToEOF: false, prefixSHA256: createHash("sha256").update("").digest("hex"), complete: false };
}
async function captureHTTPFailure(response, signal) {
  const receipt = emptyStreamReceipt(), hash = createHash("sha256");
  const chunks = []; let kept = 0;
  if (!response.body) return { text: "", receipt: { ...receipt, bodyReadToEOF: true } };
  const reader = response.body.getReader();
  try {
    for (;;) {
      if (signal.aborted) throw signal.reason;
      let cancel;
      const interrupted = new Promise((_, reject) => { cancel = () => reject(signal.reason); signal.addEventListener("abort", cancel, { once: true }); });
      let next;
      try { next = await Promise.race([reader.read(), interrupted]); }
      finally { signal.removeEventListener("abort", cancel); }
      if (next.done) { receipt.bodyReadToEOF = true; break; }
      if (!(next.value instanceof Uint8Array) || next.value.byteLength === 0)
        throw new Error("Invalid HTTP response chunk");
      receipt.receivedBytes += next.value.byteLength;
      const prefix = Buffer.from(next.value.subarray(0, Math.max(0, 65536 - kept)));
      hash.update(prefix); chunks.push(prefix); kept += prefix.length;
      if (receipt.receivedBytes > 65536) break;
    }
  } catch (error) {
    const interrupted = new Error("HTTP response capture did not finish");
    interrupted.category = "http_error";
    interrupted.receipt = { ...receipt, hashedBytes: kept, prefixSHA256: hash.digest("hex") };
    throw interrupted;
  } finally { if (!receipt.bodyReadToEOF) void reader.cancel().catch(() => {}); }
  receipt.hashedBytes = kept;
  receipt.prefixSHA256 = hash.digest("hex");
  return { text: Buffer.concat(chunks).toString("utf8"), receipt };
}
export async function completion(
  messages,
  {
    tools = [],
    signal,
    maxTokens = 16384,
    effort = "none",
    toolChoice = "auto",
    responseFormat,
    stream = false,
  } = {},
) {
  if (!API_KEY) throw Error("No Agentaus API key is configured");
  const payload = {
    model: "agentaus.v1",
    messages,
    stream,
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
  const requestSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(240000)])
    : AbortSignal.timeout(240000);
  const request = requestReceipt(payload, { wireBody });
  let dispatched = false, r;
  const streamContext = { request, status: null, elapsedMs: 0 };
  try {
    if (requestSignal.aborted) throw requestSignal.reason;
    dispatched = true;
    r = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
        Accept: "*/*",
        "User-Agent": "AgentAU-Workbench/0.1",
      },
      body: wireBody,
      signal: requestSignal,
      ...(stream ? { redirect: "error" } : {}),
    });
    if (stream) {
      streamContext.status = r.status;
      if (!r.ok) {
        const captured = await captureHTTPFailure(r, requestSignal);
        streamContext.rawText = captured.text;
        streamContext.transport = captured.receipt;
        const error = new Error("Prestream HTTP failure");
        error.category = "http_error";
        throw error;
      }
      const data = await readCompletionStream(r, {
        signal: requestSignal,
        toolNames: tools.filter(t => t?.type === "function").map(t => t.function?.name),
      });
      data.streamReceipt = safeStreamReceipt({ ...data.streamReceipt, dispatchAttempted: true });
      contexts.set(data, { ...streamContext, elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)), transport: data.streamReceipt });
      return data;
    }
  } catch (cause) {
    if (!stream) throw cause;
    const category = ["http_error", "non_json_response", "truncated_completion", "malformed_tool_calls", "unsupported_content_type", "filtered_completion", "invalid_completion"].includes(cause?.category) ? cause.category : "invalid_completion";
    const elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));
    const transport = safeStreamReceipt({ ...(cause?.receipt || streamContext.transport || emptyStreamReceipt()), dispatchAttempted: dispatched });
    const message = category === "http_error"
      ? `Agentaus HTTP ${Number.isSafeInteger(r?.status) ? r.status : "unknown"} after ${elapsedMs} ms; response details were withheld from the task log. ${retained}`
      : cause instanceof StreamCompletionError && cause.code === "stream_length"
        ? `Agentaus response output limit reached after ${elapsedMs} ms. Split the requested output or increase the response token limit before continuing. ${retained}`
        : `Agentaus stream did not return a complete validated response after ${elapsedMs} ms. ${retained}`;
    const error = failure(message, undefined, category, { ...streamContext, elapsedMs, transport });
    if (["AbortError", "TimeoutError"].includes(requestSignal.reason?.name)) error.name = requestSignal.reason.name;
    error.streamAttempted = dispatched;
    error.streamReceipt = transport;
    if (cause instanceof StreamCompletionError) {
      error.reportedUsage = cause.reportedUsage;
      error.responseMetadata = cause.responseMetadata;
    }
    throw error;
  }
  const text = await r.text();
  const context = { rawText: text, request, status: r.status, elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)) };
  let data;
  try { data = JSON.parse(text); } catch {}
  if (data && typeof data === "object") {
    delete data.streamReceipt;
    contexts.set(data, context);
  }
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
