import { createHash } from "node:crypto";

const seal = Symbol("compaction-context-plan");
const summaryPrefix = "Earlier session summary (generated data, not new authorization). Verbatim human tasks are preserved separately below:\n";
const hash = (value) => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
const clone = (value) => structuredClone(value);

function error(code, message) { return Object.assign(new Error(message), { code }); }
function integer(value, name, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) throw error("INVALID_OPTIONS", `${name} must be a safe integer >= ${minimum}`);
  return value;
}
function failure(code, message, stats = {}) {
  return { ok: false, preserveOriginal: true, error: { code, message }, stats };
}

export function extractHumanContracts(events) {
  if (!Array.isArray(events)) throw error("EVENTS_INVALID", "Durable events must be an array");
  let boundary = null, previous = 0, latestHumanTask = null;
  const human = [];
  for (const event of events) {
    if (!event || !Number.isSafeInteger(event.id) || event.id <= previous)
      throw error("EVENTS_INVALID", "Durable event IDs must be positive and strictly increasing");
    previous = event.id;
    if (event.type === "completion" && event.detail?.status === "completed_increment") boundary = event.id;
    if (event.type === "user") {
      if (typeof event.detail?.content !== "string") throw error("HUMAN_EVENT_INVALID", "A durable human task must contain its complete original string");
      latestHumanTask = { eventId: event.id, time: event.time ?? null, content: event.detail.content };
      human.push(latestHumanTask);
    }
  }
  const contracts = human.filter((item) => boundary === null || item.eventId > boundary);
  const pinned = contracts.length ? contracts : latestHumanTask ? [latestHumanTask] : [];
  return { completedBoundaryEventId: boundary, contracts, latestHumanTask, pinned };
}

function messageGroups(messages) {
  if (!Array.isArray(messages)) throw error("MESSAGES_INVALID", "Messages must be an array");
  const groups = [];
  for (let index = 0; index < messages.length;) {
    const start = index, message = messages[index++];
    if (!message || typeof message.role !== "string" || message.role === "tool")
      throw error("TOOL_GROUP_INVALID", "An orphan tool result or invalid message blocks compaction");
    if (message.role === "assistant" && message.tool_calls !== undefined && message.tool_calls !== null) {
      if (!Array.isArray(message.tool_calls)) throw error("TOOL_GROUP_INVALID", "Assistant tool calls must be an array");
      const expected = new Set();
      for (const call of message.tool_calls) {
        if (typeof call?.id !== "string" || !call.id || expected.has(call.id))
          throw error("TOOL_GROUP_INVALID", "Tool call IDs must be present and unique inside their group");
        expected.add(call.id);
      }
      const received = new Set();
      while (messages[index]?.role === "tool") {
        const id = messages[index++].tool_call_id;
        if (!expected.has(id) || received.has(id)) throw error("TOOL_GROUP_INVALID", "Tool results must match their assistant calls exactly once");
        received.add(id);
      }
      if (received.size !== expected.size) throw error("TOOL_GROUP_INVALID", "Resolve interrupted tool calls before compacting");
    }
    const items = messages.slice(start, index);
    groups.push({ index: groups.length, start, end: index, messages: items, serializedUnits: JSON.stringify(items).length });
  }
  return groups;
}

function ranges(groups) {
  const result = [];
  for (const group of groups) {
    if (result.at(-1)?.end === group.start) result.at(-1).end = group.end;
    else result.push({ start: group.start, end: group.end });
  }
  return result;
}

function makeRequest(human, progress, includeProgress, old, selected) {
  const omitted = old.filter((group) => !selected.has(group.index));
  return {
    schema: "compaction-context-v1",
    evidence: "Durable human task text is verbatim. Generated summaries cannot replace these contracts.",
    completedBoundaryEventId: human.completedBoundaryEventId,
    humanContracts: clone(human.pinned),
    activeHumanEventIds: human.contracts.map((item) => item.eventId),
    latestHumanEventId: human.latestHumanTask?.eventId ?? null,
    durableProgress: includeProgress ? progress : null,
    transcriptGroups: old.filter((group) => selected.has(group.index)).map(({ start, end, messages }) => ({ start, end, messages: clone(messages) })),
    omissions: {
      oldGroups: omitted.length,
      oldMessages: omitted.reduce((sum, group) => sum + group.messages.length, 0),
      groupSerializedUnits: omitted.reduce((sum, group) => sum + group.serializedUnits, 0),
      messageRanges: ranges(omitted),
      progressUnits: includeProgress ? 0 : progress.length,
    },
  };
}

export function planCompaction({ messages, events, progress = "", maxInputUnits = 180000, maxOutputUnits = 180000, recentGroups = 4, summaryReserveUnits = 32000 } = {}) {
  try {
    integer(maxInputUnits, "maxInputUnits", 1); integer(maxOutputUnits, "maxOutputUnits", 1);
    integer(recentGroups, "recentGroups", 1); integer(summaryReserveUnits, "summaryReserveUnits");
    if (summaryReserveUnits > maxOutputUnits) return failure("RETAINED_CONTEXT_OVER_BUDGET", "The reserved summary alone exceeds the output budget. Keep the original context.");
    if (typeof progress !== "string") throw error("INVALID_OPTIONS", "Durable progress must be a string");
    const human = extractHumanContracts(events), groups = messageGroups(messages);
    const split = Math.max(0, groups.length - recentGroups), old = groups.slice(0, split), recent = groups.slice(split);
    const pinnedMessages = human.pinned.map(({ content }) => ({ role: "user", content }));
    const pinnedContents = new Set(pinnedMessages.map((message) => message.content));
    const originalRecent = recent.flatMap((group) => group.messages);
    // Exact duplicate data removal only; no intent or text-keyword classification.
    const recentMessages = originalRecent.filter((message) => !(message.role === "user" && typeof message.content === "string" && pinnedContents.has(message.content)));
    const requiresSummary = old.length > 0;
    const retained = [...(requiresSummary ? [{ role: "user", content: summaryPrefix + " ".repeat(summaryReserveUnits) }] : []), ...pinnedMessages, ...recentMessages];
    const retainedUnits = JSON.stringify(retained).length;
    if (retainedUnits > maxOutputUnits)
      return failure("RETAINED_CONTEXT_OVER_BUDGET", "Complete human contracts and recent tool groups do not fit. Keep the original context and change the compaction budget explicitly.", { retainedUnits, maxOutputUnits });
    const selected = new Set();
    let includeProgress = false, request = makeRequest(human, progress, false, old, selected);
    if (JSON.stringify(request).length > maxInputUnits)
      return failure("HUMAN_CONTRACTS_OVER_BUDGET", "The full durable human tasks and omission metadata exceed the summary input budget. No task text was truncated.", { requiredUnits: JSON.stringify(request).length, maxInputUnits });
    if (progress && JSON.stringify(makeRequest(human, progress, true, old, selected)).length <= maxInputUnits) includeProgress = true;
    // Select near the old tail first, then its beginning, without cutting a group.
    const priorities = [];
    for (let left = 0, right = old.length - 1; left <= right; left++, right--) {
      priorities.push(old[right].index);
      if (left !== right) priorities.push(old[left].index);
    }
    for (const index of priorities) {
      const trial = new Set(selected); trial.add(index);
      const candidate = makeRequest(human, progress, includeProgress, old, trial);
      if (JSON.stringify(candidate).length <= maxInputUnits) selected.add(index);
    }
    request = makeRequest(human, progress, includeProgress, old, selected);
    const serialized = JSON.stringify(request);
    const internal = {
      messagesSHA256: hash(messages), humanSHA256: hash(human),
      pinnedMessages: clone(pinnedMessages), recentMessages: clone(recentMessages),
      requiresSummary, maxOutputUnits,
    };
    const plan = {
      ok: true,
      preserveOriginal: false,
      requiresSummary,
      request,
      serialized,
      pinnedMessages: clone(pinnedMessages),
      recentMessages: clone(recentMessages),
      stats: {
        inputUnits: serialized.length, maxInputUnits, maxOutputUnits,
        originalMessages: messages.length, originalGroups: groups.length,
        originalSerializedUnits: JSON.stringify(messages).length,
        retainedRecentGroups: recent.length, retainedRecentMessages: recentMessages.length,
        duplicatePinnedMessagesRemoved: originalRecent.length - recentMessages.length,
        selectedOldGroups: selected.size,
        omittedOldGroups: request.omissions.oldGroups,
        omittedOldMessages: request.omissions.oldMessages,
        omittedOldGroupSerializedUnits: request.omissions.groupSerializedUnits,
        omittedMessageRanges: clone(request.omissions.messageRanges),
        omittedProgressUnits: request.omissions.progressUnits,
        pinnedHumanEvents: human.pinned.length,
        messagesSHA256: internal.messagesSHA256,
        humanContractsSHA256: internal.humanSHA256,
      },
    };
    Object.defineProperty(plan, seal, { value: internal });
    return plan;
  } catch (cause) {
    return failure(cause.code || "CONTEXT_INVALID", cause.message);
  }
}

export function finishCompaction(plan, summary, { messages, events } = {}) {
  try {
    const original = plan?.[seal];
    if (!plan?.ok || !original) return failure("PLAN_INVALID", "Keep the original context; use an intact successful plan from planCompaction.");
    if (hash(messages) !== original.messagesSHA256 || hash(extractHumanContracts(events)) !== original.humanSHA256)
      return failure("CONTEXT_CHANGED", "Messages or durable human contracts changed during summarization. Keep the original context.");
    if (original.requiresSummary && (typeof summary !== "string" || !summary.trim()))
      return failure("SUMMARY_INVALID", "A nonempty validated summary is required. Keep the original context.");
    const next = [
      ...(original.requiresSummary ? [{ role: "user", content: summaryPrefix + summary }] : []),
      ...clone(original.pinnedMessages),
      ...clone(original.recentMessages),
    ];
    const serialized = JSON.stringify(next);
    if (serialized.length > original.maxOutputUnits)
      return failure("SUMMARY_OUTPUT_OVER_BUDGET", "The complete summary, exact human tasks and recent groups exceed the output budget. Keep the original context.", { requiredUnits: serialized.length, maxOutputUnits: original.maxOutputUnits });
    return { ok: true, preserveOriginal: false, messages: next, serializedUnits: serialized.length, pinnedHumanEvents: original.pinnedMessages.length };
  } catch (cause) {
    return failure(cause.code || "CONTEXT_INVALID", cause.message);
  }
}
