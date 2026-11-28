import { createHash } from "node:crypto";
import { lineSnapshot, sourceLineBodies } from "./line-edit.mjs";
const MAX_JSON = 28000;
function integer(value, fallback, minimum) { if (value === undefined) return fallback; if (!Number.isSafeInteger(value) || value < minimum) throw new RangeError("Read positions and limits must be safe integers within their documented range"); return value; }
function boundary(text, offset) { if (offset > 0 && offset < text.length) { const a = text.charCodeAt(offset - 1), b = text.charCodeAt(offset); if (a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff) return offset - 1; } return offset; }
export function fileReadCoordinates(args = {}) {
  const explicit = ['offset_utf16', 'limit_utf16'].some(key => Object.hasOwn(args, key));
  const legacy = ['offset', 'limit'].some(key => Object.hasOwn(args, key));
  if (explicit && legacy) throw new RangeError('Do not mix explicit UTF16 coordinates with legacy offset/limit fields');
  return explicit ? { offset: args.offset_utf16, limit: args.limit_utf16 } : { offset: args.offset, limit: args.limit };
}
export function versionedFileRead(path, bytes, args = {}) {
  const snapshot = lineSnapshot(bytes), text = bytes.toString("utf8");
  const coordinates = fileReadCoordinates(args);
  const requestedOffset = integer(coordinates.offset, 0, 0), limit = Math.min(integer(coordinates.limit, 16000, 0), 30000);
  const offset = boundary(text, Math.min(requestedOffset, text.length));
  const requestedEnd = boundary(text, Math.min(text.length, offset + limit));
  const result = (end) => ({ path, sha256: snapshot.sha256, bytes: snapshot.bytes, encoding: "utf8", totalCharacters: text.length, unit: "utf16-code-units", offset, requestedOffset, offsetAdjustedForSurrogatePair: offset !== Math.min(requestedOffset, text.length), returnedLength: end - offset, endOffset: end, requestedLimit: limit, content: text.slice(offset, end), hasMore: end < text.length, truncated: end < requestedEnd });
  let low = offset, high = requestedEnd, best = result(offset);
  if (JSON.stringify(best).length > MAX_JSON) throw Error("Read metadata exceeds the response budget");
  while (low <= high) {
    const end = boundary(text, Math.floor((low + high) / 2)), next = result(end);
    if (JSON.stringify(next).length <= MAX_JSON) { best = next; low = Math.max(end + 1, Math.floor((low + high) / 2) + 1); }
    else high = end - 1;
  }
  return best;
}
export function versionedLineRead(path, bytes, args = {}) {
  const snapshot = lineSnapshot(bytes), lines = sourceLineBodies(bytes);
  const start = integer(args.start_line, 1, 1), requestedEnd = integer(args.end_line, Math.min(lines.length, start + 149), 1);
  if (start > lines.length || requestedEnd < start) throw new RangeError("The requested line range is outside this exact source snapshot");
  const lastRequested = Math.min(requestedEnd, lines.length), cap = Math.min(lastRequested, start + 499);
  let content = "", best = null;
  for (let end = start; end <= cap; end++) {
    const body = lines[end - 1].body, candidate = content + (end > start ? "\n" : "") + end + ": " + body;
    const selectedBytes = bytes.subarray(lines[start - 1].byteStart, lines[end - 1].byteEndExclusive);
    const result = { path, sha256: snapshot.sha256, bytes: snapshot.bytes, encoding: "utf8", utf8BOM: snapshot.utf8BOM, newlineStyle: snapshot.newlineStyle, lineUnit: snapshot.lineUnit, bodyFormat: "numbered line bodies; omit number labels, file BOM and CR/LF delimiters from replacement_lines", start_line: start, end_line: end, requested_end_line: requestedEnd, totalLines: lines.length, rangeSHA256: createHash("sha256").update(selectedBytes).digest("hex"), content: candidate, hasMore: end < lines.length, truncated: end < lastRequested };
    if (JSON.stringify(result).length > MAX_JSON) break;
    content = candidate; best = result;
  }
  if (!best) throw Error("The first requested line exceeds the bounded line-view budget; inspect it with read_file instead");
  return best;
}
