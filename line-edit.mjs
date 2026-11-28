import { createHash } from "node:crypto";
import { isUtf8 } from "node:buffer";
const sha = (value) => createHash("sha256").update(value).digest("hex");
const hex = /^[a-f0-9]{64}$/i;
const MAX_BYTES = 2 * 1024 * 1024;
function fail(code, message, extra = {}) { const error = new Error(message); error.code = code; Object.assign(error, extra); throw error; }
function linesOf(bytes) {
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const lines = []; let start = bom ? 3 : 0;
  while (true) {
    const lf = bytes.indexOf(10, start);
    if (lf === -1) { lines.push({ start, bodyEnd: bytes.length, end: bytes.length, eol: "" }); break; }
    const crlf = lf > start && bytes[lf - 1] === 13;
    lines.push({ start, bodyEnd: crlf ? lf - 1 : lf, end: lf + 1, eol: crlf ? "\r\n" : "\n" });
    start = lf + 1;
  }
  return { bom, lines };
}
export function lineSnapshot(source) {
  if (!Buffer.isBuffer(source) || source.length > MAX_BYTES || !isUtf8(source) || source.includes(0)) fail("INVALID_SOURCE", "An existing UTF-8 text snapshot up to 2 MiB is required");
  const { bom, lines } = linesOf(source);
  const eols = [...new Set(lines.map((line) => line.eol).filter(Boolean))];
  return { sha256: sha(source), bytes: source.length, totalLines: lines.length, lineUnit: "one_based_inclusive_split_on_LF_including_terminal_empty_line", utf8BOM: bom, newlineStyle: eols.length === 0 ? "none" : eols.length > 1 ? "mixed" : eols[0] === "\r\n" ? "crlf" : "lf" };
}
export function planLineReplacement(source, args) {
  const original = lineSnapshot(source);
  if (typeof args?.expected_sha256 !== "string" || !hex.test(args.expected_sha256)) fail("EXPECTED_SHA_REQUIRED", "Supply the complete file SHA256 returned by a fresh read");
  if (args.expected_sha256.toLowerCase() !== original.sha256) fail("STALE_SOURCE", "The file changed; read the affected lines and new file SHA before retrying", { actualSHA256: original.sha256 });
  const { lines, bom } = linesOf(source), start = args.start_line, end = args.end_line;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > lines.length) fail("INVALID_RANGE", "Use one-based inclusive start_line/end_line inside this exact file snapshot", { totalLines: lines.length });
  if (!Array.isArray(args.replacement_lines)) fail("INVALID_REPLACEMENT", "replacement_lines must be an array of line bodies");
  const replacement = Array.from(args.replacement_lines);
  if (replacement.length > 10000 || replacement.some((line) => typeof line !== "string" || /[\r\n\u0000]/.test(line) || Buffer.from(line).toString("utf8") !== line)) fail("INVALID_REPLACEMENT", "replacement_lines must be an array of valid UTF-8 line bodies without literal CR/LF/NUL; use [] to delete the selected lines");
  if (bom && start === 1 && replacement[0]?.startsWith("\uFEFF")) fail("DUPLICATE_FILE_BOM", "The existing file BOM is preserved separately; omit the leading U+FEFF from replacement line bodies");
  if (replacement.reduce((size, line) => size + Buffer.byteLength(line) + 2, 0) > MAX_BYTES) fail("REPLACEMENT_TOO_LARGE", "Replacement exceeds the 2 MiB planning limit");
  if (args.newline_style !== undefined && !["preserve", "lf", "crlf"].includes(args.newline_style)) fail("INVALID_NEWLINE_STYLE", "newline_style must be preserve, lf or crlf");
  const selected = lines.slice(start - 1, end), first = selected[0], last = selected.at(-1), removed = source.subarray(first.start, last.end), rangeSHA256 = sha(removed);
  if (args.expected_range_sha256 !== undefined && (typeof args.expected_range_sha256 !== "string" || !hex.test(args.expected_range_sha256) || args.expected_range_sha256.toLowerCase() !== rangeSHA256)) fail("RANGE_MISMATCH", "The selected original byte range does not match the expected range SHA256");
  const unchangedBodies = replacement.length === selected.length && replacement.every((line, i) => source.subarray(selected[i].start, selected[i].bodyEnd).toString("utf8") === line);
  if (unchangedBodies && (args.newline_style === undefined || args.newline_style === "preserve")) return { saved: false, no_change: true, original, sha256: original.sha256, rangeSHA256, output: source };
  const styles = [...new Set(selected.map((line) => line.eol).filter(Boolean))];
  if (styles.length > 1 && (args.newline_style === undefined || args.newline_style === "preserve")) fail("MIXED_SELECTED_NEWLINES", "The selected lines have mixed newlines; explicitly choose lf or crlf rather than silently normalizing");
  const eol = args.newline_style === "crlf" ? "\r\n" : args.newline_style === "lf" ? "\n" : styles[0] || lines.slice(0, start - 1).at(-1)?.eol || "\n";
  const text = replacement.length ? replacement.join(eol) + (last.eol ? eol : "") : "";
  const output = Buffer.concat([source.subarray(0, first.start), Buffer.from(text, "utf8"), source.subarray(last.end)]);
  if (output.length > MAX_BYTES) fail("OUTPUT_TOO_LARGE", "Edited file exceeds the 2 MiB planning limit");
  return { saved: false, planned: true, no_change: output.equals(source), original, sha256: sha(output), bytes: output.length, start_line: start, end_line: end, removedLines: selected.length, insertedLines: replacement.length, rangeSHA256, changedByteRange: { start: first.start, endExclusive: last.end }, output };
}

export function sourceLineBodies(source) {
  lineSnapshot(source);
  return linesOf(source).lines.map(({ start, bodyEnd, end, eol }) => ({ body: source.subarray(start, bodyEnd).toString("utf8"), byteStart: start, byteEndExclusive: end, newline: eol === "\r\n" ? "crlf" : eol ? "lf" : "none" }));
}
