import { extractHumanContracts } from "./compaction-context.mjs";
import { recoverReadLedger } from "./source-working-set.mjs";

export const PRIMARY_PROGRESS_PREFIX = "\nTrusted turn record hint: ";
export const PRIMARY_PROGRESS_MAX_BYTES = 1024;
const reads = new Set(["read_file", "read_lines", "search_text", "search_files", "list_files"]);
const edits = new Set(["write_file", "edit_file", "replace_lines"]);

export function primaryProgressRecord(session) {
  const events = session.events;
  const human = extractHumanContracts(events).latestHumanTask;
  const activity = { starts: 0, results: 0, pairedStarts: 0, pendingStarts: 0, unpairedResults: 0,
    errorFieldResults: 0, categories: { read: 0, edit: 0, shell: 0, other: 0 } };
  let throughToolEventId = human?.eventId ?? null;
  const pending = new Map();
  if (human) for (const event of events) {
    if (event.id <= human.eventId || !["tool_start", "tool_result"].includes(event.type)) continue;
    throughToolEventId = event.id;
    const d = event.detail || {}, key = typeof d.id === "string" && d.id ? JSON.stringify([d.id, d.name]) : null;
    if (event.type === "tool_start") {
      activity.starts++;
      activity.categories[reads.has(d.name) ? "read" : edits.has(d.name) ? "edit" : d.name === "shell" ? "shell" : "other"]++;
      if (key) pending.set(key, (pending.get(key) || 0) + 1);
    } else {
      activity.results++;
      if (d.result !== null && typeof d.result === "object" && Object.hasOwn(d.result, "error")) activity.errorFieldResults++;
      if (key && pending.get(key)) {
        activity.pairedStarts++;
        if (pending.get(key) === 1) pending.delete(key); else pending.set(key, pending.get(key) - 1);
      } else activity.unpairedResults++;
    }
  }
  activity.pendingStarts = activity.starts - activity.pairedStarts;
  const recovered = recoverReadLedger(session.readLedger);
  const available = session.readLedger != null && !recovered.reset && session.sourceCacheHealth?.available !== false;
  const ledger = available ? recovered.ledger : null;
  return { schema: "primary-turn-records-v1", humanEventId: human?.eventId ?? null,
    throughToolEventId, scope: human ? "after_latest_actual_human_event" : "no_human_boundary", activity,
    sourceDelivery: { scope: "retained_session_ledger_prior_delivery_not_current_inclusion", available,
      responseConfirmedEntries: ledger ? ledger.entries.filter(e => e.everDelivered).length : null,
      queuedEntries: ledger ? ledger.entries.filter(e => !e.everDelivered).length : null,
      evictedEntryCount: ledger?.evictedEntryCount ?? null },
    meaning: "Attempts/results and prior delivery only; no write/test success, current body inclusion, comprehension or repeat authority is asserted." };
}
export function primaryProgressHint(session) {
  let record;
  try { record = primaryProgressRecord(session); }
  catch { record = { schema: "primary-turn-records-v1", available: false, reason: "controller_record_metadata_unavailable" }; }
  let text = PRIMARY_PROGRESS_PREFIX + JSON.stringify(record);
  if (Buffer.byteLength(text, "utf8") > PRIMARY_PROGRESS_MAX_BYTES)
    text = PRIMARY_PROGRESS_PREFIX + JSON.stringify({ schema: "primary-turn-records-v1", available: false, reason: "metadata_byte_bound" });
  return text;
}
