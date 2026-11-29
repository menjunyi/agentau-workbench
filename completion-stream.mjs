import { createHash } from "node:crypto";

export const COMPLETION_STREAM_LIMITS = Object.freeze({ totalBytes: 4 * 1024 * 1024, eventBytes: 256 * 1024, frames: 8192 });
const categories = Object.freeze({
  stream_http_status: "http_error", stream_content_type: "unsupported_content_type",
  stream_json_invalid: "non_json_response", stream_length: "truncated_completion",
  stream_filtered: "filtered_completion", stream_total_limit: "truncated_completion",
  stream_event_limit: "truncated_completion", stream_frame_limit: "truncated_completion",
  stream_done_missing: "truncated_completion", stream_finish_missing: "truncated_completion",
  stream_read_failed: "truncated_completion", stream_tool_invalid: "malformed_tool_calls",
  stream_tool_fragment: "malformed_tool_calls", stream_tool_duplicate: "malformed_tool_calls",
  stream_tool_unknown: "malformed_tool_calls", stream_tool_finish: "malformed_tool_calls",
});
const codes = new Set([...Object.keys(categories), "stream_invalid_completion", "stream_body_missing", "stream_body_locked", "stream_body_chunk", "stream_utf8_invalid", "stream_envelope_invalid", "stream_metadata_conflict", "stream_metadata_invalid", "stream_delta_invalid", "stream_choice_invalid", "stream_usage_invalid", "stream_usage_conflict", "stream_provider_error", "stream_finish_duplicate", "stream_after_finish", "stream_trailing_data", "stream_finish_unsupported", "stream_aborted"]);
const finishes = new Set(["stop", "tool_calls", "length", "content_filter"]);
const boundaries = new Set(["none", "done", "eof", "error", "aborted"]);
const formats = new Set(["sse", "json", "unknown"]);
const counts = ["receivedBytes", "hashedBytes", "frameCount", "contentUnits", "toolCallCount"];
const booleans = ["doneSeen", "finishSeen", "bodyReadToEOF", "complete", "usageSeen", "dispatchAttempted"];
const counterNames = ["input_tokens", "output_tokens", "prompt_tokens", "completion_tokens", "total_tokens", "cached_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"];
const detailNames = ["cached_tokens", "reasoning_tokens", "audio_tokens", "accepted_prediction_tokens", "rejected_prediction_tokens"];
const detailGroups = ["input_tokens_details", "prompt_tokens_details", "completion_tokens_details", "output_tokens_details"];
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const counter = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => createHash("sha256").update(value).digest("hex");
function own(value, key) {
  try { return Object.getOwnPropertyDescriptor(value, key)?.value; } catch { return undefined; }
}
export function safeStreamReceipt(value) {
  const out = { version: 1 };
  if (!record(value)) return out;
  for (const key of counts) { const item = own(value, key); if (counter(item)) out[key] = item; }
  for (const key of booleans) { const item = own(value, key); if (typeof item === "boolean") out[key] = item; }
  for (const key of ["prefixSHA256", "providerIdSHA256", "providerModelSHA256"]) {
    const item = own(value, key); if (typeof item === "string" && /^[a-f0-9]{64}$/.test(item)) out[key] = item;
  }
  const finish = own(value, "finishReason"), boundary = own(value, "terminalBoundary");
  if (finishes.has(finish)) out.finishReason = finish;
  if (boundaries.has(boundary)) out.terminalBoundary = boundary;
  const format = own(value, "format"); if (formats.has(format)) out.format = format;
  const failureCode = own(value, "failureCode"); if (codes.has(failureCode)) out.failureCode = failureCode;
  return out;
}
export class StreamCompletionError extends Error {
  constructor(code, receipt, reportedUsage, responseMetadata = {}) {
    const closedCode = codes.has(code) ? code : "stream_invalid_completion";
    super("Agentaus streaming response was not completed: " + closedCode);
    this.name = "StreamCompletionError";
    this.code = closedCode;
    this.category = categories[closedCode] || "invalid_completion";
    this.receipt = { ...safeStreamReceipt(receipt), failureCode: closedCode };
    if (record(reportedUsage)) {
      this.reportedUsage = {};
      for (const key of counterNames) if (counter(own(reportedUsage, key))) this.reportedUsage[key] = own(reportedUsage, key);
      for (const group of detailGroups) if (record(own(reportedUsage, group))) {
        const detail = {};
        for (const key of detailNames) if (counter(own(own(reportedUsage, group), key))) detail[key] = own(own(reportedUsage, group), key);
        if (Object.keys(detail).length) this.reportedUsage[group] = detail;
      }
    } else this.reportedUsage = undefined;
    this.responseMetadata = {};
    for (const key of ["id", "model"]) {
      const value = own(responseMetadata, key);
      if (typeof value === "string" && /^[\x20-\x7e]{1,200}$/.test(value)) this.responseMetadata[key] = value;
    }
    if (counter(own(responseMetadata, "created"))) this.responseMetadata.created = own(responseMetadata, "created");
  }
}
async function interrupted(operation, signal) {
  if (signal?.aborted) throw new Error("stream_aborted");
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error("stream_aborted"));
    signal?.addEventListener("abort", abort, { once: true });
    Promise.resolve().then(() => {
      if (signal?.aborted) throw new Error("stream_aborted");
      return operation();
    }).then(resolve, reject).finally(() => signal?.removeEventListener("abort", abort));
  });
}

export async function readCompletionStream(response, { signal, toolNames = [] } = {}) {
  const receipt = { receivedBytes: 0, hashedBytes: 0, frameCount: 0, doneSeen: false, finishSeen: false, bodyReadToEOF: false, complete: false, contentUnits: 0, toolCallCount: 0, usageSeen: false, terminalBoundary: "none" };
  const hash = createHash("sha256"), metadata = {}, names = new Set(Array.isArray(toolNames) ? toolNames.filter(x => typeof x === "string") : []);
  let reader, usage, finishReason, toolCall, contentSeen = false;
  const content = [];
  const snapshot = () => safeStreamReceipt({ ...receipt, prefixSHA256: hash.copy().digest("hex") });
  const fail = code => {
    if (code === "stream_aborted") receipt.terminalBoundary = "aborted";
    else if (!receipt.doneSeen && !receipt.bodyReadToEOF) receipt.terminalBoundary = "error";
    throw new StreamCompletionError(code, snapshot(), usage === undefined ? undefined : structuredClone(usage), { ...metadata });
  };
  const checkAbort = () => { if (signal?.aborted) fail("stream_aborted"); };
  const checkEventSize = n => { if (n > COMPLETION_STREAM_LIMITS.eventBytes) fail("stream_event_limit"); };
  const boundedMetadata = frame => {
    for (const key of ["id", "model", "created"]) {
      const value = frame[key];
      if (value === undefined || value === null) continue;
      if (key === "created" ? !counter(value) : typeof value !== "string" || value.length < 1 || value.length > 200 || !/^[\x20-\x7e]+$/.test(value)) fail("stream_metadata_invalid");
      if (key !== "created" && metadata[key] !== undefined && metadata[key] !== value) fail("stream_metadata_conflict");
      // Provider chunk timestamps may change; retain the first reported timestamp.
      if (key !== "created" || metadata[key] === undefined) metadata[key] = value;
      if (key === "id") receipt.providerIdSHA256 = digest(value);
      if (key === "model") receipt.providerModelSHA256 = digest(value);
    }
  };
  const reportedUsage = value => {
    if (value === undefined || value === null) return;
    if (!record(value)) fail("stream_usage_invalid");
    const out = {};
    for (const key of counterNames) if (Object.hasOwn(value, key)) {
      if (!counter(value[key])) fail("stream_usage_invalid");
      out[key] = value[key];
    }
    for (const group of detailGroups) if (Object.hasOwn(value, group)) {
      if (!record(value[group])) fail("stream_usage_invalid");
      const nested = {};
      for (const key of detailNames) if (Object.hasOwn(value[group], key)) {
        if (!counter(value[group][key])) fail("stream_usage_invalid");
        nested[key] = value[group][key];
      }
      if (Object.keys(nested).length) out[group] = nested;
    }
    if (usage !== undefined && JSON.stringify(usage) !== JSON.stringify(out)) fail("stream_usage_conflict");
    usage = out; receipt.usageSeen = true;
  };
  const frameJSON = text => {
    let frame;
    try { frame = JSON.parse(text); } catch { fail("stream_json_invalid"); }
    if (!record(frame)) fail("stream_envelope_invalid");
    boundedMetadata(frame);
    reportedUsage(frame.usage);
    if (Object.hasOwn(frame, "error")) fail("stream_provider_error");
    if (!Array.isArray(frame.choices) || frame.choices.length > 1) fail("stream_choice_invalid");
    if (!frame.choices.length) {
      if (frame.usage === undefined || frame.usage === null) fail("stream_choice_invalid");
      return;
    }
    if (receipt.finishSeen) fail("stream_after_finish");
    const choice = frame.choices[0];
    if (!record(choice) || choice.index !== 0 || !record(choice.delta)) fail("stream_choice_invalid");
    const delta = choice.delta, reason = choice.finish_reason;
    if (Object.keys(delta).some(key => !["role", "content", "tool_calls"].includes(key))) fail("stream_delta_invalid");
    if (delta.role !== undefined && delta.role !== "assistant") fail("stream_delta_invalid");
    if (delta.content !== undefined && delta.content !== null) {
      if (typeof delta.content !== "string") fail("stream_delta_invalid");
      contentSeen = true; content.push(delta.content); receipt.contentUnits += delta.content.length;
    }
    if (reason !== undefined && reason !== null) {
      receipt.finishSeen = true;
      if (!finishes.has(reason)) fail("stream_finish_unsupported");
      receipt.finishReason = reason;
      if (reason === "length") fail("stream_length");
      if (reason === "content_filter") fail("stream_filtered");
    }
    if (delta.tool_calls !== undefined) {
      if (toolCall) fail("stream_tool_duplicate");
      if (reason !== "tool_calls") fail("stream_tool_fragment");
      if (!Array.isArray(delta.tool_calls) || delta.tool_calls.length !== 1) fail("stream_tool_invalid");
      const call = delta.tool_calls[0], fn = call?.function;
      if (!record(call) || call.index !== 0 || call.type !== "function" || typeof call.id !== "string" || !/^[\x21-\x7e]{1,200}$/.test(call.id) || !record(fn) || typeof fn.name !== "string" || typeof fn.arguments !== "string") fail("stream_tool_invalid");
      if (Object.keys(call).some(key => !["index", "id", "type", "function"].includes(key)) || Object.keys(fn).some(key => !["name", "arguments"].includes(key))) fail("stream_tool_invalid");
      if (!names.has(fn.name)) fail("stream_tool_unknown");
      let args;
      try { args = JSON.parse(fn.arguments); } catch { fail("stream_tool_fragment"); }
      if (!record(args)) fail("stream_tool_invalid");
      toolCall = { id: call.id, type: "function", function: { name: fn.name, arguments: fn.arguments } };
      receipt.toolCallCount = 1;
    }
    if (reason === "tool_calls" && !toolCall) fail("stream_tool_finish");
    if (reason === "stop" && toolCall) fail("stream_tool_finish");
    if (receipt.finishSeen) finishReason = reason;
  };
  const line = Buffer.allocUnsafe(COMPLETION_STREAM_LIMITS.eventBytes + 1);
  let used = 0, eventBytes = 0, dataLines = [], eventType = "", skipLF = false, previousCRFrameBytes = null, firstLine = true;
  const decodeLine = bytes => {
    try {
      let text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      if (firstLine) { firstLine = false; if (text.startsWith("\uFEFF")) text = text.slice(1); }
      return text;
    } catch { fail("stream_utf8_invalid"); }
  };
  const handleLine = bytes => {
    const text = decodeLine(bytes);
    if (receipt.doneSeen) {
      if (text && !text.startsWith(":") && !/^[ \t]*$/.test(text)) fail("stream_trailing_data");
    } else if (text) {
      if (text.startsWith(":")) return;
      const at = text.indexOf(":"), field = at < 0 ? text : text.slice(0, at);
      let value = at < 0 ? "" : text.slice(at + 1); if (value.startsWith(" ")) value = value.slice(1);
      if (field === "data") dataLines.push(value);
      else if (field === "event") eventType = value;
      return;
    }
    if (text) return;
    receipt.frameCount++;
    if (receipt.frameCount > COMPLETION_STREAM_LIMITS.frames) fail("stream_frame_limit");
    if (!receipt.doneSeen && dataLines.length) {
      if (eventType && eventType !== "message") fail(eventType === "error" ? "stream_provider_error" : "stream_envelope_invalid");
      const data = dataLines.join("\n");
      if (data === "[DONE]") {
        receipt.doneSeen = true; receipt.terminalBoundary = "done";
        if (!receipt.finishSeen) fail("stream_finish_missing");
      } else frameJSON(data);
    }
    dataLines = []; eventType = "";
  };
  const processChunk = bytes => {
    let offset = 0;
    while (offset < bytes.length) {
      if (skipLF) {
        skipLF = false;
        if (bytes[offset] === 10) {
          if (previousCRFrameBytes !== null) checkEventSize(previousCRFrameBytes + 1);
          else { eventBytes++; checkEventSize(eventBytes); }
          previousCRFrameBytes = null; offset++; continue;
        }
        previousCRFrameBytes = null;
      }
      const cr = bytes.indexOf(13, offset), lf = bytes.indexOf(10, offset);
      const end = cr < 0 ? lf : lf < 0 ? cr : Math.min(cr, lf), stop = end < 0 ? bytes.length : end;
      const length = stop - offset;
      eventBytes += length; checkEventSize(eventBytes);
      if (used + length > line.length) fail("stream_event_limit");
      bytes.copy(line, used, offset, stop); used += length; offset = stop;
      if (end < 0) break;
      eventBytes++; checkEventSize(eventBytes);
      const blank = used === 0, terminatedBytes = eventBytes, isCR = bytes[offset] === 13;
      handleLine(line.subarray(0, used)); used = 0; offset++;
      if (blank) eventBytes = 0;
      if (isCR) { skipLF = true; previousCRFrameBytes = blank ? terminatedBytes : null; }
    }
  };
  try {
    checkAbort();
    if (response?.status !== 200) fail("stream_http_status");
    const contentType = (response.headers?.get("content-type") || "").split(";")[0].trim().toLowerCase();
    receipt.format = contentType === "text/event-stream" ? "sse"
      : contentType === "application/json" || /^application\/[a-z0-9!#$&^_.+-]+\+json$/.test(contentType) ? "json" : "unknown";
    if (contentType !== "text/event-stream") fail("stream_content_type");
    if (!response.body || typeof response.body.getReader !== "function") fail("stream_body_missing");
    try { reader = response.body.getReader(); } catch { fail("stream_body_locked"); }
    for (;;) {
      checkAbort();
      let next;
      try { next = await interrupted(() => reader.read(), signal); }
      catch { if (signal?.aborted) fail("stream_aborted"); fail("stream_read_failed"); }
      if (next.done) {
        receipt.bodyReadToEOF = true; receipt.terminalBoundary = "eof";
        if (used) decodeLine(line.subarray(0, used));
        fail("stream_done_missing");
      }
      if (!(next.value instanceof Uint8Array) || !next.value.byteLength) fail("stream_body_chunk");
      const bytes = Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength);
      receipt.receivedBytes += bytes.length;
      const hashed = Math.min(bytes.length, COMPLETION_STREAM_LIMITS.totalBytes - receipt.hashedBytes);
      if (hashed) { hash.update(bytes.subarray(0, hashed)); receipt.hashedBytes += hashed; }
      if (receipt.receivedBytes > COMPLETION_STREAM_LIMITS.totalBytes) fail("stream_total_limit");
      processChunk(bytes);
      if (receipt.doneSeen) {
        if (used) handleLine(line.subarray(0, used));
        checkAbort(); receipt.complete = true;
        const message = { role: "assistant", content: contentSeen ? content.join("") : toolCall ? null : "" };
        if (toolCall) message.tool_calls = [toolCall];
        return { ...metadata, object: "chat.completion", choices: [{ index: 0, message, finish_reason: finishReason }], ...(usage === undefined ? {} : { usage: structuredClone(usage) }), streamReceipt: snapshot() };
      }
    }
  } catch (error) {
    if (error instanceof StreamCompletionError) throw error;
    if (signal?.aborted) fail("stream_aborted");
    fail("stream_invalid_completion");
  } finally {
    try {
      const cancellation = reader ? reader.cancel() : response?.body?.cancel?.();
      Promise.resolve(cancellation).catch(() => {});
    } catch {}
  }
}
