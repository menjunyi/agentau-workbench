import { projectNotesState } from "./project-notes.mjs";
import { shellState } from "./shell-capability.mjs";

export const DEFAULT_EVENT_LIMIT = 100;
export const MAX_EVENT_LIMIT = 500;

function copy(value, fallback) {
  return structuredClone(value === undefined ? fallback : value);
}

function collection(sessions) {
  if (sessions instanceof Map) return sessions.values();
  if (Array.isArray(sessions)) return sessions;
  throw new TypeError("Sessions must be a Map or an array");
}

function validID(id) {
  return Number.isSafeInteger(id) && id > 0;
}

function boundary(events, end) {
  const id = events.length ? events[end ? events.length - 1 : 0]?.id : null;
  return validID(id) ? id : null;
}

export function turnActivity(events = []) {
  const latestUser = events.findLastIndex(e => e.type === 'user');
  const turn = events.slice(latestUser < 0 ? 0 : latestUser + 1);
  const counts = { readCalls: 0, editCalls: 0, shellCalls: 0, otherCalls: 0 };
  const reads = new Set(['read_file', 'read_lines', 'search_text', 'search_files', 'list_files']);
  const edits = new Set(['write_file', 'edit_file', 'replace_lines']);
  let lastTool = null, lastArguments = '', completion = null, latestMessage = '';
  for (const e of turn) {
    const d = e.detail || {};
    if (e.type === 'tool_start') {
      const name = typeof d.name === 'string' ? d.name.slice(0, 128) : 'unknown';
      counts[reads.has(name) ? 'readCalls' : edits.has(name) ? 'editCalls' : name === 'shell' ? 'shellCalls' : 'otherCalls']++;
      lastArguments = d.arguments;
      lastTool = { name, callID: d.id, eventId: e.id, target: '', resultRecorded: false };
      latestMessage = '';
    } else if (e.type === 'tool_result' && lastTool?.callID === d.id) {
      lastTool.resultRecorded = true;
      lastTool.error = typeof d.result?.error === 'string' ? d.result.error.slice(0, 512) : null;
      if (Number.isSafeInteger(d.result?.exitCode)) lastTool.exitCode = d.result.exitCode;
    } else if (e.type === 'completion') {
      completion = { status: d.status, summary: typeof d.summary === 'string' ? d.summary.slice(0, 1000) : '' };
    } else if (['status', 'error'].includes(e.type) && typeof d.message === 'string') {
      latestMessage = d.message.slice(0, 1000);
    }
  }
  if (lastTool) {
    let a = {};
    try { a = JSON.parse(lastArguments); } catch {}
    lastTool.target = [a?.path, a?.id, a?.command].find(v => typeof v === 'string')?.slice(0, 512) || '';
  }
  return { scope: 'current_turn_all_recorded_tool_starts', latestUserEventId: latestUser < 0 ? null : events[latestUser].id, counts, lastTool, completion, latestMessage };
}

export function sessionSummary(session) {
  if (!session || typeof session.id !== "string")
    throw new TypeError("A session must have a string ID");
  const events = Array.isArray(session.events) ? session.events : [];
  const latestUser = events.findLast(event => event?.type === "user");
  const latestContent = latestUser?.detail?.content;
  const latestTask = typeof latestContent === "string" ? {
    eventId: validID(latestUser.id) ? latestUser.id : null,
    preview: latestContent.replace(/\s+/g, " ").trim().slice(0, 160),
  } : null;
  return {
    id: session.id,
    title: session.title,
    status: session.status,
    error: session.error ?? null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    latestTask,
    loadedSkills: copy(session.loadedSkills, []),
    projectRules: (session.projectRules || []).map(({ name, sha256 }) => ({ name, sha256 })),
    usage: copy(session.usage, { input: 0, output: 0, requests: 0 }),
    settings: copy(session.settings, {}),
    computerEnabled: session.computerEnabled === true,
    browserEnabled: session.browserEnabled === true,
    projectNotes: projectNotesState(session),
    shell: shellState(session),
    eventCount: events.length,
    activity: turnActivity(events),
    oldestId: boundary(events, false),
    latestId: boundary(events, true),
  };
}

export function sessionSummaries(sessions) {
  return Array.from(collection(sessions), sessionSummary);
}

function integer(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value)) {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : null;
  }
  return null;
}

function has(value) {
  return value !== undefined && value !== null;
}

function lowerBound(events, value, exclusive = false) {
  let low = 0, high = events.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (events[middle].id < value || (exclusive && events[middle].id === value))
      low = middle + 1;
    else high = middle;
  }
  return low;
}

function streamValid(events) {
  let previous = 0;
  for (const event of events) {
    if (!event || !validID(event.id) || event.id <= previous) return false;
    previous = event.id;
  }
  return true;
}

function empty(sessionId, limit, error, action) {
  return {
    ok: false,
    sessionId: typeof sessionId === "string" ? sessionId : null,
    mode: "latest",
    events: [],
    total: 0,
    limit,
    oldestId: null,
    latestId: null,
    pageOldestId: null,
    pageLatestId: null,
    hasMore: false,
    hasMoreBefore: false,
    hasMoreAfter: false,
    cursor: { after: 0, before: null },
    reset: action === "refresh-sessions",
    error,
    recovery: { action },
  };
}

function selectPage(session, limit, mode, anchor) {
  const history = session.events;
  let start, end;
  if (mode === "after") {
    start = lowerBound(history, anchor, true);
    end = Math.min(history.length, start + limit);
  } else {
    end = mode === "before" ? lowerBound(history, anchor) : history.length;
    start = Math.max(0, end - limit);
  }
  const events = structuredClone(history.slice(start, end));
  const first = events[0]?.id ?? null, last = events.at(-1)?.id ?? null;
  const hasMoreBefore = start > 0, hasMoreAfter = end < history.length;
  return {
    ok: true,
    sessionId: session.id,
    mode,
    events,
    total: history.length,
    limit,
    oldestId: boundary(history, false),
    latestId: boundary(history, true),
    pageOldestId: first,
    pageLatestId: last,
    hasMore: mode === "after" ? hasMoreAfter : hasMoreBefore,
    hasMoreBefore,
    hasMoreAfter,
    cursor: {
      after: mode === "before" ? null : last ?? (mode === "after" ? anchor : 0),
      before: first ?? (mode === "before" ? anchor : null),
    },
    reset: false,
    error: null,
    recovery: null,
  };
}

function resetPage(session, limit, code, message) {
  return {
    ...selectPage(session, limit, "latest"),
    ok: false,
    reset: true,
    error: { code, message },
    recovery: { action: "replace-page" },
  };
}

export function eventPage(sessions, sessionId, options = {}) {
  const session = sessions instanceof Map
    ? sessions.get(sessionId)
    : Array.from(collection(sessions)).find((item) => item.id === sessionId);
  const requestedLimit = has(options.limit) ? integer(options.limit) : DEFAULT_EVENT_LIMIT;
  const limit = requestedLimit !== null && requestedLimit > 0
    ? Math.min(requestedLimit, MAX_EVENT_LIMIT)
    : DEFAULT_EVENT_LIMIT;
  if (!session || typeof sessionId !== "string" || session.id !== sessionId)
    return empty(sessionId, limit, { code: "SESSION_NOT_FOUND", message: "The session is unavailable. Refresh the session list." }, "refresh-sessions");
  if (!Array.isArray(session.events) || !streamValid(session.events)) {
    const response = empty(sessionId, limit, { code: "HISTORY_INVALID", message: "Stored event IDs must be positive, safe, strictly increasing integers. Use the full history readback." }, "legacy-readback");
    response.total = Array.isArray(session.events) ? session.events.length : 0;
    return response;
  }
  if (requestedLimit === null || requestedLimit <= 0)
    return resetPage(session, limit, "LIMIT_INVALID", "Use a positive integer event limit.");
  const hasAfter = has(options.after), hasBefore = has(options.before);
  if (hasAfter && hasBefore)
    return resetPage(session, limit, "CURSOR_CONFLICT", "Choose either after or before, not both.");
  if (!hasAfter && !hasBefore) return selectPage(session, limit, "latest");
  const mode = hasAfter ? "after" : "before";
  const anchor = integer(hasAfter ? options.after : options.before);
  if (anchor === null || anchor < 0)
    return resetPage(session, limit, "CURSOR_INVALID", "Use a nonnegative integer event ID.");
  const latest = boundary(session.events, true) ?? 0;
  if (anchor > latest)
    return resetPage(session, limit, "CURSOR_AHEAD", "The cursor is ahead of this stored history. Reload the latest page.");
  if (anchor !== 0) {
    const position = lowerBound(session.events, anchor);
    if (session.events[position]?.id !== anchor)
      return resetPage(session, limit, "CURSOR_MISSING", "The event cursor is absent from this history. Reload the latest page.");
  }
  return selectPage(session, limit, mode, anchor);
}
