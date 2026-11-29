import { createHash, randomBytes, randomUUID } from "node:crypto";

export const TRANSCRIPTION_PATH = "/api/gateway/audio/transcriptions";
export const TRANSCRIPTION_ENDPOINT = "https://agentaus.com.au/api/v1/audio/transcriptions";
export const TRANSCRIPTION_LIMITS = Object.freeze({
  fileBytes: 100_000_000, requestBytes: 100_016_384, headerBytes: 4096,
  fieldBytes: 64, parts: 5, responseBytes: 2_000_000,
  uploadMs: 120_000, upstreamMs: 240_000,
});
const extensions = new Set(["mp3", "mpeg", "mpga", "wav", "m4a", "mp4", "ogg", "flac", "webm"]);
const fields = new Set(["file", "model", "language", "response_format", "stream"]);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
class RelayError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}
function checkAbort(signal) { if (signal?.aborted) throw signal.reason; }
function pending(operation, signal) {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal?.addEventListener("abort", aborted, { once: true });
    Promise.resolve().then(() => { checkAbort(signal); return operation(); }).then(resolve, reject).finally(() => signal?.removeEventListener("abort", aborted));
  });
}
function lengthHeader(value, max) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !/^\d{1,12}$/.test(value)) throw new RelayError("invalid_content_length");
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n > max) throw new RelayError("request_too_large", 413);
  return n;
}
function boundaryHeader(value) {
  if (typeof value !== "string") throw new RelayError("multipart_required", 415);
  const match = /^multipart\/form-data\s*;\s*boundary=(?:"([a-zA-Z0-9'()+_,.\/:=?-]{1,70})"|([a-zA-Z0-9'()+_,.\/:=?-]{1,70}))\s*$/i.exec(value);
  if (!match) throw new RelayError("invalid_multipart_boundary", 415);
  return match[1] || match[2];
}

// Retain at most one delimiter tail while moving file bytes into bounded chunks.
export async function parseTranscriptionMultipart(input, headers, signal, limits = TRANSCRIPTION_LIMITS) {
  const boundary = boundaryHeader(headers["content-type"]);
  if (headers["content-encoding"] && headers["content-encoding"] !== "identity") throw new RelayError("content_encoding_not_supported", 415);
  const declared = lengthHeader(headers["content-length"], limits.requestBytes);
  const iterator = input[Symbol.asyncIterator]();
  let buffer = Buffer.alloc(0), ended = false, total = 0;
  async function more() {
    const next = await pending(() => iterator.next(), signal);
    if (next.done) { ended = true; return; }
    const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
    total += chunk.length;
    if (total > limits.requestBytes) throw new RelayError("request_too_large", 413);
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
  }
  async function enough(n) { while (buffer.length < n && !ended) await more(); if (buffer.length < n) throw new RelayError("incomplete_multipart"); }
  async function consume(expected) {
    await enough(expected.length);
    if (!buffer.subarray(0, expected.length).equals(expected)) throw new RelayError("invalid_multipart_framing");
    buffer = buffer.subarray(expected.length);
  }
  await consume(Buffer.from("--" + boundary + "\r\n"));
  const values = new Map(), delimiter = Buffer.from("\r\n--" + boundary);
  let file = null, complete = false;
  while (!complete) {
    if (values.size >= limits.parts) throw new RelayError("too_many_parts");
    let split;
    while ((split = buffer.indexOf("\r\n\r\n")) < 0) {
      if (buffer.length > limits.headerBytes) throw new RelayError("part_headers_too_large", 413);
      if (ended) throw new RelayError("incomplete_multipart");
      await more();
    }
    if (split > limits.headerBytes) throw new RelayError("part_headers_too_large", 413);
    const rawHeaders = buffer.subarray(0, split).toString("latin1");
    buffer = buffer.subarray(split + 4);
    const partHeaders = new Map();
    for (const line of rawHeaders.split("\r\n")) {
      const h = /^([a-zA-Z-]+):[ \t]*([^\r\n]*)$/.exec(line);
      if (!h || !["content-disposition", "content-type"].includes(h[1].toLowerCase()) || partHeaders.has(h[1].toLowerCase())) throw new RelayError("invalid_part_headers");
      partHeaders.set(h[1].toLowerCase(), h[2]);
    }
    const disposition = /^form-data;\s*name="([a-z_]+)"(?:;\s*filename="([^"\r\n]{1,200})")?$/.exec(partHeaders.get("content-disposition") || "");
    const name = disposition?.[1], filename = disposition?.[2];
    if (!name || !fields.has(name) || values.has(name) || ((name === "file") !== !!filename)) throw new RelayError("invalid_or_duplicate_part");
    let extension;
    if (filename) {
      extension = /\.([a-zA-Z0-9]+)$/.exec(filename)?.[1]?.toLowerCase();
      if (!extensions.has(extension)) throw new RelayError("unsupported_audio_extension");
    }
    let size = 0, block = null, blockUsed = 0;
    const chunks = [], digest = createHash("sha256");
    const append = (bytes) => {
      size += bytes.length;
      if (size > (name === "file" ? limits.fileBytes : limits.fieldBytes)) throw new RelayError(name === "file" ? "audio_too_large" : "field_too_large", 413);
      if (!bytes.length) return;
      digest.update(bytes);
      if (name !== "file") { chunks.push(bytes); return; }
      for (let offset = 0; offset < bytes.length;) {
        block ??= Buffer.allocUnsafe(65536);
        const count = Math.min(block.length - blockUsed, bytes.length - offset);
        bytes.copy(block, blockUsed, offset, offset + count);
        blockUsed += count; offset += count;
        if (blockUsed === block.length) { chunks.push(block); block = null; blockUsed = 0; }
      }
    };
    for (;;) {
      const index = buffer.indexOf(delimiter);
      if (index >= 0) {
        await enough(index + delimiter.length + 2);
        const suffix = buffer.subarray(index + delimiter.length, index + delimiter.length + 2).toString("latin1");
        if (suffix === "--" || suffix === "\r\n") {
          append(buffer.subarray(0, index));
          buffer = buffer.subarray(index + delimiter.length + 2);
          complete = suffix === "--";
          break;
        }
        append(buffer.subarray(0, index + 1)); buffer = buffer.subarray(index + 1);
      } else {
        const safe = buffer.length - delimiter.length - 2;
        if (safe > 0) { append(buffer.subarray(0, safe)); buffer = buffer.subarray(safe); }
        if (ended) throw new RelayError("incomplete_multipart");
        await more();
      }
    }
    values.set(name, name === "file" ? null : Buffer.concat(chunks).toString("utf8"));
    if (name === "file") {
      if (blockUsed) chunks.push(block.subarray(0, blockUsed));
      file = { chunks, size, extension, sha256: digest.digest("hex") };
    }
  }
  while (!ended) await more();
  if (buffer.length && !buffer.equals(Buffer.from("\r\n"))) throw new RelayError("multipart_epilogue_not_supported");
  if (declared !== null && declared !== total) throw new RelayError("content_length_mismatch");
  if (!file || !file.size) throw new RelayError("nonempty_audio_required");
  if (values.has("model") && values.get("model") !== "agentaus-models") throw new RelayError("unsupported_model");
  if (values.has("language") && values.get("language") !== "en") throw new RelayError("english_only");
  const format = values.get("response_format") ?? "json";
  if (!["json", "text"].includes(format)) throw new RelayError("unsupported_response_format");
  if (values.has("stream") && values.get("stream") !== "false") throw new RelayError("streaming_not_supported");
  return { file, format, requestBytes: total };
}

function upstreamMultipart(parsed) {
  const boundary = "agentau-" + randomBytes(24).toString("hex");
  const fields = { model: "agentaus-models", language: "en", response_format: parsed.format, stream: "false" };
  const prefix = Buffer.from(Object.entries(fields).map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`).join("") + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.${parsed.file.extension}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { boundary, size: prefix.length + parsed.file.size + suffix.length,
    body: (async function* () { yield prefix; yield* parsed.file.chunks; yield suffix; })() };
}
async function boundedResponse(response, signal, maxBytes) {
  const length = response.headers.get("content-length");
  try { lengthHeader(length, maxBytes); }
  catch { void response.body?.cancel().catch(() => {}); throw new RelayError("upstream_response_too_large", 502); }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader(), bytes = Buffer.allocUnsafe(maxBytes);
  let size = 0, complete = false;
  try {
    for (;;) {
      const next = await pending(() => reader.read(), signal);
      if (next.done) { complete = true; break; }
      size += next.value.byteLength;
      if (size > maxBytes) throw new RelayError("upstream_response_too_large", 502);
      bytes.set(next.value, size - next.value.byteLength);
    }
    return bytes.subarray(0, size);
  } finally { if (!complete) void reader.cancel().catch(() => {}); }
}
function usageRecord(value) {
  if (!value || value.type !== "tokens") return null;
  const row = { type: "tokens" };
  for (const key of ["output_tokens", "total_tokens"]) {
    if (!Number.isSafeInteger(value[key]) || value[key] < 0) return null;
    row[key] = value[key];
  }
  return row;
}

export async function relayTranscription(req, res, { apiKey, redact, audit, fetchImpl = globalThis.fetch, isMaintenance = () => false }) {
  const started = Date.now(), controller = new AbortController();
  const receipt = { schema: "agentau-transcription-receipt-v1", localRequestId: randomUUID(), endpoint: TRANSCRIPTION_ENDPOINT, model: "agentaus-models", language: "en", dispatchAttempted: false, upstreamStatus: null, outcome: "not_dispatched" };
  const abort = () => controller.abort(new RelayError("client_disconnected", 499));
  const close = () => { if (!res.writableEnded) abort(); };
  req.once("aborted", abort); res.once("close", close);
  let timer = setTimeout(() => controller.abort(new RelayError("upload_timeout", 408)), TRANSCRIPTION_LIMITS.uploadMs);
  let reply;
  const send = (status, type, text, headers = {}) => {
    reply = { status, type, text, headers };
  };
  const deliver = () => {
    if (!reply) return;
    const { status, type, text, headers } = reply;
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-AgentAU-Relay-Request-ID": receipt.localRequestId, ...headers });
    res.end(text);
  };
  try {
    const parsed = await parseTranscriptionMultipart(req, req.headers, controller.signal);
    receipt.audioBytes = parsed.file.size; receipt.audioSHA256 = parsed.file.sha256; receipt.responseFormat = parsed.format;
    if (isMaintenance()) throw new RelayError("maintenance", 503);
    if (!apiKey) throw new RelayError("provider_not_configured", 503);
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new RelayError("upstream_timeout", 504)), TRANSCRIPTION_LIMITS.upstreamMs);
    checkAbort(controller.signal);
    const upload = upstreamMultipart(parsed);
    const upstream = await pending(() => {
      receipt.dispatchAttempted = true; receipt.outcome = "unknown";
      return fetchImpl(TRANSCRIPTION_ENDPOINT, {
      method: "POST", redirect: "error", duplex: "half", signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": `multipart/form-data; boundary=${upload.boundary}`, "Content-Length": String(upload.size), Accept: parsed.format === "json" ? "application/json" : "text/plain", "User-Agent": "AgentAU-Workbench/0.1" },
      body: upload.body,
      });
    }, controller.signal);
    receipt.upstreamStatus = upstream.status;
    const requestId = upstream.headers.get("x-request-id");
    if (requestId) {
      receipt.upstreamRequestIdSHA256 = sha(requestId);
      if (/^[\x20-\x7e]{1,200}$/.test(requestId)) receipt.upstreamRequestId = redact(requestId);
    }
    if (upstream.status >= 300 && upstream.status < 400) throw new RelayError("upstream_redirect_refused", 502);
    const bytes = await boundedResponse(upstream, controller.signal, TRANSCRIPTION_LIMITS.responseBytes);
    receipt.upstreamBodyBytes = bytes.length; receipt.upstreamBodySHA256 = sha(bytes);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const contentType = (upstream.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (upstream.ok) {
      if (upstream.status !== 200 || contentType !== (parsed.format === "json" ? "application/json" : "text/plain")) throw new RelayError("invalid_upstream_response", 502);
      if (parsed.format === "json") {
        let data;
        try { data = JSON.parse(text); } catch { throw new RelayError("invalid_upstream_json", 502); }
        if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.text !== "string") throw new RelayError("invalid_upstream_transcript", 502);
        receipt.usage = usageRecord(data.usage);
      }
    } else if (!["application/json", "text/plain"].includes(contentType)) throw new RelayError("invalid_upstream_error_type", 502);
    const delivered = redact(text);
    receipt.deliveredBodySHA256 = sha(delivered); receipt.redacted = delivered !== text;
    receipt.outcome = upstream.ok ? "response_received" : "provider_http_error";
    const headers = {};
    const retry = upstream.headers.get("retry-after");
    if (retry && /^\d{1,6}$/.test(retry)) headers["Retry-After"] = retry;
    if (receipt.upstreamRequestId) headers["X-AgentAU-Upstream-Request-ID"] = receipt.upstreamRequestId;
    send(upstream.status, contentType + "; charset=utf-8", delivered, headers);
  } catch (error) {
    const known = error instanceof RelayError ? error : controller.signal.aborted ? controller.signal.reason : new RelayError("transcription_transport_error", 502);
    receipt.errorCode = known.code; receipt.outcome = receipt.dispatchAttempted ? "unknown" : "not_dispatched";
    send(known.status || 502, "application/json; charset=utf-8", JSON.stringify({ error: { code: known.code, message: "Transcription did not return a validated result. Earlier completed work is retained; no automatic retry was made.", upstreamOutcome: receipt.outcome, upstreamStatus: receipt.upstreamStatus }, relayRequestId: receipt.localRequestId }), { Connection: "close" });
  } finally {
    clearTimeout(timer); req.off("aborted", abort); res.off("close", close);
    receipt.elapsedMs = Date.now() - started;
    // Persist the bounded receipt before returning a result to the caller.
    try { audit(receipt); }
    catch {
      send(503, "application/json; charset=utf-8", JSON.stringify({ error: { code: "receipt_persistence_failed", upstreamOutcome: receipt.outcome, upstreamStatus: receipt.upstreamStatus }, relayRequestId: receipt.localRequestId }));
    }
    deliver();
  }
}
