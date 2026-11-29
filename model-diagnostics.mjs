import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { safeStreamReceipt } from "./completion-stream.mjs";

const knownTools = new Set(["environment_info", "replace_lines", "list_files", "search_files", "search_text", "read_file", "read_lines", "write_file", "edit_file", "shell", "process_status", "stop_process", "list_skills", "load_skill", "finish_turn", "record_progress", "computer_observe", "computer_action"]);
const toolTypes = new Set(["function", "agentaus_web_search", "agentaus_web_fetch", "agentaus_image_analyse"]);
const finishes = new Set(["stop", "length", "tool_calls", "content_filter", "function_call"]);
const reasons = new Set(["http_error", "non_json_response", "missing_message", "truncated_completion", "empty_completion", "malformed_tool_calls", "unsupported_content_type", "filtered_completion", "invalid_completion"]);
const counters = ["input_tokens", "output_tokens", "prompt_tokens", "completion_tokens", "total_tokens", "cached_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"];
const detailCounters = ["cached_tokens", "reasoning_tokens", "audio_tokens", "accepted_prediction_tokens", "rejected_prediction_tokens"];
const hash = (text) => crypto.createHash("sha256").update(text).digest("hex");
const kind = (value) => value === undefined ? "missing" : value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
const digest = (value, redact) => {
  if (value === undefined) return null;
  try { const text = typeof value === "string" ? value : JSON.stringify(value); return typeof text === "string" ? hash(redact(text)) : null; } catch { return null; }
};
const rawDigest = (value) => { try { return hash(JSON.stringify(value)); } catch { return null; } };
function shape(value, context, depth = 0) {
  const type = kind(value), result = { type };
  if (type === "missing" || type === "null") return result;
  result.sha256 = digest(value, context.redact);
  if (typeof value === "string") { result.utf16Units = value.length; result.utf8Bytes = Buffer.byteLength(value); return result; }
  if (Array.isArray(value)) result.count = value.length;
  else if (typeof value === "object") result.fieldCount = Object.keys(value).length;
  if (--context.nodes < 0 || depth >= 2) { context.truncated = true; result.shapeOmitted = true; return result; }
  if (Array.isArray(value)) {
    const selected = value.slice(0, 4); result.itemShapes = selected.map((item) => shape(item, context, depth + 1)); result.omittedItems = value.length - selected.length;
  } else if (value && typeof value === "object") {
    const entries = Object.entries(value), selected = entries.slice(0, 4);
    result.fields = selected.map(([key, item]) => ({ keySHA256: hash(context.redact(key)), keyUnits: key.length, valueShape: shape(item, context, depth + 1) }));
    result.omittedFields = entries.length - selected.length;
  }
  return result;
}
function tokenUsage(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out = {};
  for (const name of counters) if (count(value[name]) !== null) out[name] = value[name];
  for (const name of ["input_tokens_details", "prompt_tokens_details", "completion_tokens_details", "output_tokens_details"]) {
    const input = value[name]; if (!input || typeof input !== "object" || Array.isArray(input)) continue;
    const detail = {}; for (const key of detailCounters) if (count(input[key]) !== null) detail[key] = input[key];
    if (Object.keys(detail).length) out[name] = detail;
  }
  return out;
}
function toolMetadata(tool, context) {
  const type = toolTypes.has(tool?.type) ? tool.type : "unknown";
  const name = tool?.function?.name ?? tool?.name;
  return { type, ...(knownTools.has(name) ? { name } : { nameShape: shape(name, context) }) };
}
export function requestReceipt(payload, { wireBody } = {}) {
  const settings = {};
  if (payload?.model === "agentaus.v1") settings.model = payload.model;
  if (typeof payload?.stream === "boolean") settings.stream = payload.stream;
  if (typeof payload?.system_prompt_overwrite === "boolean") settings.system_prompt_overwrite = payload.system_prompt_overwrite;
  if (["none", "low", "high"].includes(payload?.reasoning_effort)) settings.reasoning_effort = payload.reasoning_effort;
  if (count(payload?.max_completion_tokens) !== null) settings.max_completion_tokens = payload.max_completion_tokens;
  if (["auto", "none", "required"].includes(payload?.tool_choice)) settings.tool_choice = payload.tool_choice;
  else if (payload?.tool_choice?.type === "function" && knownTools.has(payload.tool_choice.function?.name)) settings.tool_choice = { type: "function", function: { name: payload.tool_choice.function.name } };
  if (typeof payload?.parallel_tool_calls === "boolean") settings.parallel_tool_calls = payload.parallel_tool_calls;
  const tools = Array.isArray(payload?.tools) ? payload.tools : [], context = { nodes: 32, redact: String, truncated: false };
  const serialized = typeof wireBody === "string" ? wireBody : JSON.stringify(payload || {});
  return { settings, requestBodySHA256: hash(serialized), requestBodyBytes: Buffer.byteLength(serialized), messageSHA256: rawDigest(payload?.messages || []), messageCount: Array.isArray(payload?.messages) ? payload.messages.length : null, toolsSHA256: rawDigest(tools), toolCount: tools.length, tools: tools.slice(0, 32).map((tool) => toolMetadata(tool, context)) };
}
function safeRequest(value) {
  // Never copy arbitrary caller metadata into a diagnostic envelope.
  const validHash = (item) => typeof item === "string" && /^[a-f0-9]{64}$/.test(item) ? item : null;
  const receipt = value || {}, normalized = requestReceipt(receipt.settings || {});
  return { settings: normalized.settings, requestBodySHA256: validHash(receipt.requestBodySHA256), requestBodyBytes: count(receipt.requestBodyBytes), messageSHA256: validHash(receipt.messageSHA256), messageCount: count(receipt.messageCount), toolsSHA256: validHash(receipt.toolsSHA256), toolCount: count(receipt.toolCount), tools: (Array.isArray(receipt.tools) ? receipt.tools : []).slice(0, 32).map((tool) => ({ type: toolTypes.has(tool?.type) ? tool.type : "unknown", ...(knownTools.has(tool?.name) ? { name: tool.name } : {}) })) };
}
function providerFrame(response, context) {
  const result = { type: kind(response), sha256: digest(response, context.redact) };
  if (!response || typeof response !== "object" || Array.isArray(response)) return result;
  result.id = shape(response.id, context);
  result.model = ["agentaus", "agentaus.v1"].includes(response.model) ? response.model : shape(response.model, context);
  result.created = count(response.created);
  result.usage = tokenUsage(response.usage);
  result.usageShape = shape(response.usage, context);
  result.choices = { type: kind(response.choices), count: Array.isArray(response.choices) ? response.choices.length : null };
  if (Array.isArray(response.choices)) result.choices.omittedItems = Math.max(0, response.choices.length - context.choiceLimit);
  if (Array.isArray(response.choices)) result.choices.items = response.choices.slice(0, context.choiceLimit).map((choice) => {
    const item = { type: kind(choice), index: count(choice?.index), finishReason: finishes.has(choice?.finish_reason) ? choice.finish_reason : null, finishReasonShape: shape(choice?.finish_reason, context), message: { type: kind(choice?.message) } };
    const m = choice?.message;
    if (m && typeof m === "object" && !Array.isArray(m)) {
      item.message.role = ["assistant", "tool", "user", "system"].includes(m.role) ? m.role : null;
      for (const field of ["content", "reasoning", "reasoning_content", "analysis", "thinking", "refusal", "function_call"]) item.message[field] = shape(m[field], context);
      item.message.tool_calls = { type: kind(m.tool_calls), count: Array.isArray(m.tool_calls) ? m.tool_calls.length : null };
      if (Array.isArray(m.tool_calls)) item.message.tool_calls.omittedItems = Math.max(0, m.tool_calls.length - context.toolLimit);
      if (Array.isArray(m.tool_calls)) item.message.tool_calls.items = m.tool_calls.slice(0, context.toolLimit).map((call) => ({ ...toolMetadata(call, context), id: shape(call?.id, context), arguments: shape(call?.function?.arguments, context), frameShape: shape(call, context) }));
      const extra = Object.fromEntries(Object.entries(m).filter(([key]) => !["role", "content", "reasoning", "reasoning_content", "analysis", "thinking", "refusal", "function_call", "tool_calls"].includes(key)));
      item.message.extraFields = shape(extra, context);
    }
    if (choice && typeof choice === "object" && !Array.isArray(choice)) item.extraFields = shape(Object.fromEntries(Object.entries(choice).filter(([key]) => !["index", "finish_reason", "message"].includes(key))), context);
    return item;
  });
  const extra = Object.fromEntries(Object.entries(response).filter(([key]) => !["id", "model", "created", "usage", "choices"].includes(key)));
  result.extraFields = shape(extra, context);
  return result;
}
export function recordModelFailure({ stateDirectory, reason, response, rawText, request, status, elapsedMs, transport, redact = String }) {
  const configured = path.resolve(stateDirectory), base = fs.realpathSync(configured), st = fs.lstatSync(configured);
  if (base !== configured || st.isSymbolicLink() || !st.isDirectory() || (st.mode & 0o777) !== 0o700 || st.uid !== process.getuid()) throw Error("Diagnostic state is not a canonical owner-only directory");
  const directory = path.join(base, "model-failures");
  if (fs.existsSync(directory)) { const d = fs.lstatSync(directory); if (d.isSymbolicLink() || !d.isDirectory() || (d.mode & 0o777) !== 0o700 || d.uid !== process.getuid()) throw Error("Diagnostic directory is not private"); }
  else fs.mkdirSync(directory, { mode: 0o700 });
  if (fs.realpathSync(directory) !== directory) throw Error("Diagnostic directory path changed");
  const choice = response?.choices?.[0], message = choice?.message;
  const record = { version: 2, time: new Date().toISOString(), category: reasons.has(reason) ? reason : "invalid_completion", status: Number.isSafeInteger(status) && status >= 100 && status <= 599 ? status : null, elapsedMs: Number.isFinite(elapsedMs) && elapsedMs >= 0 && elapsedMs <= 86400000 ? Math.round(elapsedMs) : null, request: safeRequest(request), observed: { responseBytes: typeof rawText === "string" ? Buffer.byteLength(rawText) : null, responseBytesUnit: "decoded-text-reencoded-as-utf8-not-compressed-wire", contentType: kind(message?.content), contentUnits: typeof message?.content === "string" ? message.content.length : null, toolCallsType: kind(message?.tool_calls), toolCallsCount: Array.isArray(message?.tool_calls) ? message.tool_calls.length : null, finishReason: finishes.has(choice?.finish_reason) ? choice.finish_reason : null, usage: tokenUsage(response?.usage) }, rawResponseText: null, capturePolicy: "closed structural projection; arbitrary values, unknown keys and text are represented only by type/count/length/hash", redactedFrameSHA256: typeof rawText === "string" ? hash(redact(rawText)) : null, noAdditionalRequest: true, localActionExecutedByDiagnostic: false, providerToolExecution: "not_inferred" };
  if (transport !== undefined) {
    record.transport = safeStreamReceipt(transport);
    // Stream transport has its own bounded byte capture, not a whole-body assertion.
    record.observed.responseBytes = null;
    record.observed.responseBytesUnit = null;
    record.redactedFrameSHA256 = null;
    if (typeof rawText === "string") record.capturedResponseText = {
      scope: record.transport.bodyReadToEOF === true ? "complete-http-error-body" : "bounded-http-error-prefix",
      decodedTextReencodedUTF8Bytes: Buffer.byteLength(rawText),
      redactedTextSHA256: hash(redact(rawText)),
    };
  }
  let encoded;
  for (const options of [{ nodes: 128, choiceLimit: 8, toolLimit: 16 }, { nodes: 32, choiceLimit: 2, toolLimit: 4 }, { nodes: 0, choiceLimit: 1, toolLimit: 1 }]) {
    const context = { ...options, redact, truncated: false };
    encoded = JSON.stringify({ ...record, response: providerFrame(response, context), responseShapeTruncated: context.truncated });
    if (Buffer.byteLength(encoded) <= 65536) break;
  }
  if (Buffer.byteLength(encoded) > 65536) throw Error("Diagnostic metadata exceeded its private size bound");
  const id = crypto.randomUUID(), file = path.join(directory, id + ".json");
  fs.writeFileSync(file, encoded, { flag: "wx", mode: 0o600 });
  return { id, file };
}
