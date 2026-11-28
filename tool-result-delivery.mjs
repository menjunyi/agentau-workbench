import { createHash } from 'node:crypto';
const hash = text => createHash('sha256').update(text, 'utf8').digest('hex');
function boundary(text, end) {
  if (end > 0 && end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) return end - 1;
  return end;
}
export function serializeToolResult(result, { redact = text => text, maxUnits = 32000 } = {}) {
  if (!Number.isSafeInteger(maxUnits) || maxUnits < 512) throw new RangeError('Tool result budget must be at least 512 UTF-16 units');
  let original;
  try { original = JSON.stringify(result); }
  catch { original = JSON.stringify({ error: 'Tool result could not be serialized; inspect the saved execution state' }); }
  if (typeof original !== 'string') original = JSON.stringify({ error: 'Tool result was not a JSON value; inspect the saved execution state' });
  let serialized = redact(original);
  if (typeof serialized !== 'string') throw new TypeError('Redaction must return a string');
  try { JSON.parse(serialized); }
  catch { serialized = JSON.stringify({ error: 'Tool result could not be safely encoded after redaction; inspect the saved execution state' }); }
  const redactionChanged = serialized !== original;
  const base = { version: 1, originalSerializedUTF16Units: serialized.length, originalSerializedSHA256: hash(serialized), redactionChanged };
  if (serialized.length <= maxUnits) return { content: serialized, receipt: { ...base, clipped: false, serializedRange: { start: 0, end: serialized.length }, finalContentSHA256: hash(serialized) } };
  const envelope = end => ({ schema: 'agentau-tool-result-prefix-v1', clipped: true, originalSerializedUTF16Units: serialized.length, originalSerializedSHA256: base.originalSerializedSHA256, preview: { unit: 'serialized-json-utf16-code-units', start: 0, end, text: serialized.slice(0, end) }, note: 'The preview is only a prefix of serialized JSON text, not a complete tool result or verified source-file range. Full durable execution evidence is preserved; use scoped tools for the next required portion.' });
  let low = 0, high = serialized.length, best = JSON.stringify(envelope(0)), end = 0;
  if (best.length > maxUnits) throw new RangeError('Tool result metadata exceeds its delivery budget');
  while (low <= high) {
    const mid = Math.floor((low + high) / 2), nextEnd = boundary(serialized, mid), next = JSON.stringify(envelope(nextEnd));
    if (next.length <= maxUnits) { best = next; end = nextEnd; low = mid + 1; }
    else high = mid - 1;
  }
  return { content: best, receipt: { ...base, clipped: true, serializedRange: { start: 0, end }, finalContentSHA256: hash(best), sourceFileRangeVerified: false } };
}
