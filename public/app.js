const $ = (s) => document.querySelector(s);
let campaignFormKey = "", campaignPending = false, reviewSession = "";
let state,
  selected = initialSelection(),
  selectionIntent = 0,
  creatingSession = false,
  draftPersistedText = "",
  renderKey = "",
  settingsRenderKey = "",
  pageRenderKey = "",
  pollSequence = 0,
  appliedPollSequence = 0,
  draftSession = "",
  localError = "",
  eventPageError = "",
  noticeMessage = "",
  permissionRequestPending = false,
  olderPending = false,
  busy = false;
const eventCaches = new Map();
const statusNames = {
  idle: "Ready",
  waiting: "Waiting for Agentaus",
  running: "Running",
  tool: "Running a tool",
  error: "Error",
  stopped: "Stopped",
  interrupted: "Interrupted",
  incomplete: "Continue needed",
  compacting: "Compacting context",
};
const labels = {
  user: "Your task",
  assistant: "Agentaus",
  tool_start: "Tool call",
  tool_result: "Tool result",
  status: "Activity",
  usage: "Usage",
  error: "Error",
  skill: "Loaded skill",
  compaction: "Context summary",
  completion: "Delivery and remaining work",
  permissions_requested: "Permissions window",
  permissions_result: "Permission checks",
  permissions_waiting: "Waiting for user",
  permissions_error: "Permissions window error",
  settings: "Settings saved",
  campaign: "Verified campaign",
};
function tabSelectionStore() {
  try { return window.sessionStorage; } catch { return null; }
}
function readTabSelection() {
  try { return tabSelectionStore()?.getItem("agentauSession"); } catch { return null; }
}
function URLSelection() {
  return new URLSearchParams(window.location?.search || "").get("sessionId");
}
function initialSelection() {
  return URLSelection() || readTabSelection() || localStorage.getItem("agentauSessionDefaultV2") || localStorage.getItem("agentauSession");
}
function rememberSelection({ rememberDefault = false, historyMode = "replace" } = {}) {
  if (!selected) return;
  try {
    const storage = tabSelectionStore();
    if (storage && storage.getItem("agentauSession") !== selected)
      storage.setItem("agentauSession", selected);
  } catch {}
  if (rememberDefault && localStorage.getItem("agentauSessionDefaultV2") !== selected)
    localStorage.setItem("agentauSessionDefaultV2", selected);
  const location = window.location, history = window.history;
  if (!historyMode || !location || !history) return;
  const params = new URLSearchParams(location.search);
  if (params.get("sessionId") === selected) return;
  params.set("sessionId", selected);
  const url = location.pathname + "?" + params + location.hash;
  history[historyMode === "push" ? "pushState" : "replaceState"](history.state, "", url);
}
function selectSession(id, options = {}) {
  if (!id) return;
  selectionIntent++;
  selected = id;
  renderKey = "";
  rememberSelection(options);
  render();
}
function flushDraft() {
  if (draftSession && $("#prompt").value !== draftPersistedText)
    writeDraft(draftSession, $("#prompt").value);
}
window.addEventListener("popstate", () => {
  const id = URLSelection() || readTabSelection();
  if (!id) return;
  selectSession(id, { historyMode: null });
  void poll();
});
async function api(url, body) {
  const r = await fetch(
    url,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  const b = await r.json();
  if (!r.ok) throw Error(b.error || "Request failed");
  return b;
}
function error(e) {
  localError = e.message || String(e);
  $("#error").hidden = false;
  $("#error").textContent = e.message || e;
}
function selectedSession() {
  return state?.sessions.find((x) => x.id === selected);
}
function cacheFor(id) {
  if (!eventCaches.has(id))
    eventCaches.set(id, { events: [], initialized: false, hasMoreBefore: false });
  return eventCaches.get(id);
}
function mergePage(page, { stale = false } = {}) {
  const cache = cacheFor(page.sessionId);
  if (page.reset && !stale) cache.events = [];
  const events = new Map(cache.events.map((e) => [e.id, e]));
  for (const e of page.events) events.set(e.id, e);
  cache.events = [...events.values()].sort((a, b) => a.id - b.id);
  cache.initialized = true;
  cache.hasMoreBefore = Boolean(cache.events.length && page.oldestId && cache.events[0].id > page.oldestId);
  cache.oldestId = cache.events[0]?.id || 0;
  cache.latestLoadedId = cache.events.at(-1)?.id || 0;
  cache.serverLatestId = page.latestId;
  for (const s of state?.sessions || [])
    if (s.id === page.sessionId) s.events = cache.events;
  return cache;
}
function installState(next) {
  eventPageError = next.eventPage?.error?.message || "";
  if (next.eventPage) mergePage(next.eventPage);
  next.sessions = next.sessions.map((s) => ({
    ...s,
    events: s.events || cacheFor(s.id).events,
  }));
  state = next;
}
function readDraft(id) {
  if (!id) return { text: "", revision: null };
  const raw = localStorage.getItem("agentauDraft:" + id) || "";
  try {
    const v = JSON.parse(raw);
    if (v.format === "agentau-draft-v1" && typeof v.text === "string") return v;
  } catch {}
  return { text: raw, revision: "legacy" };
}
function writeDraft(id, text) {
  if (!id) return null;
  const revision = crypto.randomUUID();
  localStorage.setItem(
    "agentauDraft:" + id,
    JSON.stringify({ format: "agentau-draft-v1", text, revision }),
  );
  if (draftSession === id) draftPersistedText = text;
  return revision;
}
function grow() {
  const t = $("#prompt");
  t.style.height = "auto";
  t.style.height = t.scrollHeight + "px";
}
function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function terminalCompletion(s) {
  if (s.activity) return s.activity.completion;
  const user = s.events.findLastIndex(e => e.type === "user");
  return s.events.slice(user + 1).findLast(e => e.type === "completion")?.detail;
}
function statusText(s) {
  if (["idle", "incomplete"].includes(s.status)) {
    const finish = terminalCompletion(s);
    if (finish?.status === "needs_input") return "Needs input";
    if (finish?.status === "blocked") return "Blocked";
    if (finish?.status === "completed_increment") return "Increment delivered";
  }
  return statusNames[s.status] || s.status;
}
function activityText(s) {
  const activity = s.activity;
  if (activity) {
    const call = activity.lastTool;
    const counts = activity.counts;
    const countText = `This turn: ${counts.readCalls} read calls · ${counts.editCalls} edit calls · ${counts.shellCalls} shell calls · ${counts.otherCalls} other calls`;
    const target = call?.target ? " · " + call.target : "";
    const tool = call ? `${call.resultRecorded ? "Last tool" : "Tool call"}: ${call.name}${target}${call.error ? " · returned an error" : call.exitCode !== undefined ? " · exit " + call.exitCode : ""}` : "";
    return [activity.latestMessage, tool, activity.completion?.summary, countText].filter(Boolean).join("\n");
  }
  const user = s.events.findLastIndex(e => e.type === "user");
  const latest = s.events.slice(user + 1).findLast(e => ["status", "assistant", "completion", "tool_start", "error"].includes(e.type));
  return latest ? latest.type === "tool_start" ? "Tool call: " + latest.detail.name : latest.detail.summary || latest.detail.content || latest.detail.message || "" : "";
}
function render() {
  if (!state) return;
  const s = selectedSession();
  if (!s) return;
  if (draftSession !== selected) {
    flushDraft();
    $("#prompt").value = readDraft(selected).text;
    draftSession = selected;
    draftPersistedText = $("#prompt").value;
    grow();
  }
  const signature = JSON.stringify({
    selected,
    campaign: state.campaignSessionId === selected ? state.campaign : null,
    campaignPending,
    profile: state.profile,
    workspace: state.workspace,
    status: s.status,
    error: s.error,
    activity: s.activity,
    localError,
    eventPageError,
    noticeMessage,
    permissionRequestPending,
    permissionWindow: state.permissionWindow,
    maintenance: state.maintenance,
    events: [s.events.length, s.events[0]?.id, s.events.at(-1)?.id],
    olderPending,
    settings: s.settings,
    computer: s.computerEnabled,
    loaded: s.loadedSkills,
    rules: s.projectRules,
    skills: state.skills,
    sessions: state.sessions.map((x) => [x.id, x.title, x.status]),
    processes: state.processes.map((x) => [x.id, x.status]),
  });
  if (signature === pageRenderKey) return;
  pageRenderKey = signature;

  const running = ["running", "waiting", "tool", "compacting"].includes(
    s.status,
  );
  renderCampaign(running);
  $("#title").textContent = s.title;
  $("#activity").textContent = activityText(s);
  $("#provider").textContent =
    state.provider + " · " + state.endpoint + " · " + (state.runner || "");
  $("#project").textContent =
    typeof state.profile?.label === "string" ? state.profile.label : "Project label unavailable";
  $("#workspace").textContent = state.workspace;
  $("#reference").textContent = state.reference || "None configured";
  $("#status").textContent = state.maintenance
    ? "Maintenance · sessions saved"
    : statusText(s);
  $("#status").style.background =
    s.status === "error" ? "#47272c" : running ? "#233b50" : ["Needs input", "Blocked", "Continue needed", "Interrupted"].includes(statusText(s)) ? "#493b1f" : "#183a30";
  const desktopAvailable = state.capabilities?.desktop?.available === true;
  $("#permissions").disabled = !desktopAvailable ||
    permissionRequestPending ||
    state.permissionWindow?.open === true ||
    state.maintenance === true;
  $("#permissions").textContent =
    !desktopAvailable ? "Desktop unavailable" : permissionRequestPending || state.permissionWindow?.open === true
      ? "Waiting for the permissions window…"
      : "Desktop permissions";
  $("#permissions").nextElementSibling.textContent = desktopAvailable
    ? "Observation: required AgentAU image analysis and raw OS target geometry; acceptance pending"
    : state.capabilities?.desktop?.reason || "Desktop capture and input are unavailable.";
  const receipt =
    state.permissionWindow?.open === false
      ? state.permissionWindow?.receipt
      : null;
  const receiptText = receipt
    ? `Helper checks: screen recording ${receipt.screenRecording ? "available" : "unavailable"}; Accessibility ${receipt.accessibility ? "trusted" : "not trusted"}. ${receipt.requestedScreen === false && receipt.requestedAccessibility === false ? "Status only; no request button was used." : ""}`
    : "";
  $("#notice").hidden = !(noticeMessage || receiptText);
  $("#notice").textContent = noticeMessage || receiptText;
  $("#send").disabled = running || state.maintenance === true;
  $("#stop").disabled = !running;
  $("#compact").disabled = running || state.maintenance === true;
  $("#usage").textContent =
    `${s.usage.requests} requests · ${s.usage.input.toLocaleString()} input / ${s.usage.output.toLocaleString()} output tokens`;
  $("#rules").textContent =
    (s.projectRules || [])
      .map((r) => r.name + " · " + r.sha256.slice(0, 8))
      .join(", ") || "None; rediscovered each turn";
  $("#loaded").textContent = s.loadedSkills.join(", ") || "None";
  const settingKey = selected + JSON.stringify(s.settings) + s.computerEnabled;
  if (settingKey !== settingsRenderKey) {
    if (document.activeElement !== $("#maxTokens"))
      $("#maxTokens").value = s.settings.maxTokens;
    if (document.activeElement !== $("#effort"))
      $("#effort").value = s.settings.effort;
    if (document.activeElement !== $("#maxSteps"))
      $("#maxSteps").value = s.settings.maxSteps;
    $("#computer").checked = desktopAvailable && s.computerEnabled;
    settingsRenderKey = settingKey;
  }
  for (const id of ["maxTokens", "maxSteps", "effort", "computer", "skill"])
    $("#" + id).disabled = running || state.maintenance === true;
  $("#computer").disabled ||= !desktopAvailable;
  $("#computer").title = desktopAvailable ? "Enable desktop control for this session" : state.capabilities?.desktop?.reason || "Desktop control is unavailable";
  $("#error").hidden = !(s.error || localError || eventPageError);
  if (s.error || localError || eventPageError)
    $("#error").textContent = s.error || localError || eventPageError;
  $("#sessions").replaceChildren(
    ...state.sessions
      .slice()
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")) || a.id.localeCompare(b.id))
      .map((x) => {
        const b = node("button", x.title, x.id === selected ? "active" : "");
        b.append(node("small", statusText(x)));
        b.onclick = () => {
          selectSession(x.id, { rememberDefault: true, historyMode: "push" });
          void poll();
        };
        return b;
      }),
  );
  const opts = state.skills.map((x) => x.name).join();
  if ($("#skill").dataset.opts !== opts) {
    $("#skill").replaceChildren(
      new Option("Load a skill…", ""),
      ...state.skills.map((x) => new Option(x.name, x.name)),
    );
    $("#skill").dataset.opts = opts;
  }
  const cache = cacheFor(s.id);
  $("#older").hidden = !cache.hasMoreBefore;
  $("#older").disabled = olderPending;
  $("#older").textContent = olderPending ? "Loading earlier events…" : "Load earlier events";
  renderEvents(s);
  $("#processes").textContent = state.processes.length
    ? state.processes
        .map((x) => `${x.status} · ${x.id}\n${x.command}`)
        .join("\n\n")
    : "No background processes";
}
function renderCampaign(running) {
  const run = state.campaignSessionId === selected ? state.campaign : null;
  const formKey = JSON.stringify([selected, run?.input]);
  if (formKey !== campaignFormKey) {
    campaignFormKey = formKey;
    $("#campaign-price").value = run?.input.price ?? "AUD 48.00";
    $("#campaign-start").value = run?.input.start ?? "2026-12-10";
    $("#campaign-end").value = run?.input.end ?? "2026-12-24";
    $("#campaign-task").value = run?.input.task ?? "";
    $("#campaign-target").value = run?.input.target ?? "all";
    $("#campaign-strategy").value = run?.input.strategy ?? "local";
    $("#campaign-inject").checked = run?.input.inject ?? false;
  }
  const disabled = running || state.maintenance || campaignPending;
  $("#campaign-run").disabled = disabled;
  $("#campaign-revise").disabled = disabled || !run;
  $("#campaign-continue").disabled = disabled || !["stopped", "interrupted", "error"].includes(run?.status);
  $("#campaign-review").hidden = run?.status !== "verified";
  $("#campaign-review-save").disabled = disabled;
  const reviewKey = JSON.stringify([selected, run?.channels?.map((channel) =>
    run.nodes.find(({ node }) => node === channel)?.evidence)]);
  if (reviewSession !== reviewKey) {
    reviewSession = reviewKey;
    if (run?.channels) {
      const channelSelect = $("#campaign-review-channel");
      const previousChannel = channelSelect.value;
      channelSelect.replaceChildren(...run.channels.map((channel) =>
        new Option(channel[0].toUpperCase() + channel.slice(1), channel)));
      if (run.channels.includes(previousChannel)) channelSelect.value = previousChannel;
    }
    $("#campaign-review-note").value = "";
  }
  $("#campaign-review-context").textContent = run?.reviewContext
    ? JSON.stringify(run.reviewContext, null, 2) : "";
  $("#campaign-review-results").replaceChildren(...(run?.reviews || []).map((review) =>
    node("li", [review.channel, review.criterion.replaceAll("_", " "), review.verdict.replaceAll("_", " "), review.note].join(" · "))));
  const output = $("#campaign-output");
  output.replaceChildren();
  if (!run) return;
  output.append(node("p", run.status.replaceAll("_", " ") + " · " + run.requests + " / " + run.requestLimit + " model attempts"
    + " · " + run.tokens.input + " input / " + run.tokens.output + " output tokens reported"));
  const graph = node("div", undefined, "campaign-graph");
  const levels = new Map();
  const columns = [];
  for (const { node: id, dependencies = [], evidence, blockedBy } of run.nodes) {
    const level = Math.max(0, ...dependencies.map((parent) => levels.get(parent) + 1));
    levels.set(id, level);
    if (!columns[level]) columns[level] = node("ul", undefined, "campaign-graph-column");
    const card = node("li", undefined, "campaign-graph-node");
    const status = evidence?.verdict ?? (blockedBy?.length ? "blocked" : "pending");
    card.dataset.status = status;
    card.append(node("strong", id), node("span", status === "blocked"
      ? "Blocked by " + blockedBy.join(", ")
      : status + (evidence ? " · " + evidence.artifact.slice(0, 12) : "")));
    if (dependencies.length) card.append(node("small", "Depends on " + dependencies.join(", ")));
    columns[level].append(card);
  }
  for (const [index, column] of columns.entries()) {
    if (index > 0) {
      const arrow = node("span", "→", "campaign-graph-arrow");
      arrow.setAttribute("aria-hidden", "true");
      graph.append(arrow);
    }
    graph.append(column);
  }
  output.append(graph);
  if (run.lastFailure) {
    const evidence = node("details");
    evidence.append(node("summary", "Latest failed or unresolved check"), node("pre", JSON.stringify(run.lastFailure, null, 2)));
    output.append(evidence);
  }
  for (const [channel, copy] of Object.entries(run.final || {})) {
    output.append(node("h3", channel), node("pre", copy));
  }
}

async function submitCampaign(action) {
  if (campaignPending) return;
  campaignPending = true;
  render();
  try {
    await api("/api/campaign", {
      sessionId: selected, action,
      price: $("#campaign-price").value,
      start: $("#campaign-start").value,
      end: $("#campaign-end").value,
      task: $("#campaign-task").value,
      strategy: $("#campaign-strategy").value,
      target: $("#campaign-target").value,
      inject: $("#campaign-inject").checked,
    });
    await poll();
  } catch (e) {
    error(e);
  } finally {
    campaignPending = false;
    render();
  }
}

$("#campaign-review-form").onsubmit = async (event) => {
  event.preventDefault();
  if (campaignPending || state.campaignSessionId !== selected) return;
  const sessionId = selected;
  const channel = $("#campaign-review-channel").value;
  const evidence = state.campaign?.nodes.find(({ node }) => node === channel)?.evidence;
  const note = $("#campaign-review-note").value;
  campaignPending = true;
  render();
  try {
    await api("/api/campaign/review", {
      sessionId, channel, artifact: evidence?.artifact, input: evidence?.input, note,
      criterion: $("#campaign-review-criterion").value,
      verdict: $("#campaign-review-verdict").value,
    });
    if (selected === sessionId && $("#campaign-review-note").value === note)
      $("#campaign-review-note").value = "";
    await poll();
  } catch (e) {
    error(e);
  } finally {
    campaignPending = false;
    render();
  }
};

$("#campaign-form").onsubmit = (event) => {
  event.preventDefault();
  return submitCampaign("start");
};
$("#campaign-revise").onclick = () => submitCampaign("revise");
$("#campaign-continue").onclick = () => submitCampaign("continue");

function renderEvent(e) {
  const box = node("article", undefined, "message " + e.type);
  box.dataset.eventId = String(e.id);
  box.dataset.primary = String(!["status", "usage"].includes(e.type));
  const head = node("div", undefined, "message-head");
  head.append(
    node("span", (labels[e.type] || e.type) + (e.detail.name ? " · " + e.detail.name : "")),
    node("time", new Date(e.time).toLocaleTimeString()),
  );
  box.append(head);
  const d = e.detail;
  if (["tool_start", "tool_result"].includes(e.type)) {
    let args = {};
    const start = e.type === "tool_start" ? e : selectedSession()?.events.find(x => x.type === "tool_start" && x.detail.id === d.id);
    const rawArguments = start?.detail?.arguments;
    try {
      const parsed = JSON.parse(rawArguments || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed;
    } catch {}
    const r = e.type === "tool_result" ? d.result : null;
    const target = r?.path || args?.path || args?.id;
    if (target) box.append(node("div", target, "tool-target"));
    if (r?.error) box.append(node("div", "Tool returned an error: " + r.error, "tool-outcome"));
    else if (Number.isSafeInteger(r?.exitCode)) box.append(node("div", "Process exit code: " + r.exitCode + "; inspect the output for the actual check result.", "tool-outcome"));
    else if (r?.no_change) box.append(node("div", "No change was written.", "tool-outcome"));
    let content;
    if (e.type === "tool_start") content = args.command ?? args.content ?? args.new_string ?? (Array.isArray(args.replacement_lines) ? args.replacement_lines.join("\n") : undefined);
    else if (typeof r?.content === "string") {
      const lineRange = d.name === "read_lines" && [r.start_line, r.end_line, r.totalLines].every(Number.isSafeInteger) && r.start_line >= 1 && r.end_line >= r.start_line && r.totalLines >= r.end_line;
      const fileRange = d.name === "read_file" && r.unit === "utf16-code-units" && [r.offset, r.endOffset, r.totalCharacters].every(Number.isSafeInteger) && r.offset >= 0 && r.endOffset >= r.offset && r.totalCharacters >= r.endOffset;
      const range = lineRange ? `Lines ${r.start_line}–${r.end_line} of ${r.totalLines}` : fileRange ? `UTF16 units ${r.offset}–${r.endOffset} of ${r.totalCharacters}` : null;
      if (range) box.append(node("div", range + (r.truncated === true ? " · response truncated" : r.hasMore === true ? " · more available" : r.hasMore === false ? " · end of file" : ""), "tool-range"));
      content = r.content;
    } else if (typeof r?.output === "string") content = r.output;
    if (content === undefined) content = JSON.stringify(e.type === "tool_result" ? r : args, null, 2);
    const body = node("pre", content, "tool-body");
    body.tabIndex = 0;
    box.append(body);
    const raw = node("details", undefined, "tool-metadata");
    raw.append(node("summary", e.type === "tool_result" ? "Raw result and delivery details" : "Exact tool argument text"), node("pre", e.type === "tool_result" ? JSON.stringify({ result: r, delivery: d.delivery }, null, 2) : typeof rawArguments === "string" ? rawArguments : "No argument text was recorded."));
    box.append(raw);
    return box;
  }
  let text = e.type === "completion"
    ? d.summary + "\n\nReported checks:\n" + (d.checks || []).join("\n") + "\nArtifacts:\n" + (d.artifacts || []).join("\n") + "\nRemaining work:\n" + (d.remaining || []).join("\n")
    : (d.content ?? d.message ?? d.summary);
  if (text === undefined) text = JSON.stringify(d, null, 2);
  box.append(node("pre", text));
  return box;
}
function revealLatestEvent(panel) {
  const primary = Array.from(panel.children).findLast(el => el.dataset.primary === "true");
  panel.scrollTop = primary && Number.isFinite(primary.offsetTop) ? Math.max(0, primary.offsetTop - 8) : panel.scrollHeight;
}
function renderEvents(s) {
  const key = [selected, s.events.length, s.events[0]?.id, s.events.at(-1)?.id].join(":");
  if (key === renderKey) return;
  const panel = $("#conversation");
  const changedSession = panel.dataset.sessionId !== selected;
  const nearBottom = panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 180;
  const children = Array.from(panel.children);
  const first = children[0]?.dataset.eventId;
  const position = first ? s.events.findIndex((e) => String(e.id) === first) : -1;
  const reusable = !changedSession && position >= 0 && children.every((el, i) => el.dataset.eventId === String(s.events[position + i]?.id));
  if (reusable) {
    const older = s.events.slice(0, position);
    const newer = s.events.slice(position + children.length);
    if (older.length) {
      const height = panel.scrollHeight;
      panel.prepend(...older.map(renderEvent));
      panel.scrollTop += panel.scrollHeight - height;
    }
    if (newer.length) panel.append(...newer.map(renderEvent));
    if (!older.length && newer.length && nearBottom) revealLatestEvent(panel);
  } else {
    panel.replaceChildren(...s.events.map(renderEvent));
    if (changedSession || nearBottom) revealLatestEvent(panel);
  }
  panel.dataset.sessionId = selected;
  renderKey = key;
}
function pageURL(sessionId, extra = {}) {
  const params = new URLSearchParams({ events: "paged", limit: "100" });
  if (sessionId) params.set("sessionId", sessionId);
  for (const [key, value] of Object.entries(extra))
    if (value !== undefined) params.set(key, String(value));
  return "/api/state?" + params;
}
async function poll(options = {}) {
  const sequence = ++pollSequence;
  const intent = selectionIntent;
  const id = options.sessionId || selected;
  const cache = id ? cacheFor(id) : null;
  try {
    const next = await api(pageURL(id, {
      after: cache?.initialized ? cache.latestLoadedId : undefined,
    }));
    if (intent !== selectionIntent || sequence < appliedPollSequence) {
      if (next.eventPage) mergePage(next.eventPage, { stale: true });
      render();
      return;
    }
    appliedPollSequence = sequence;
    installState(next);
    const missing = id === selected && next.eventPage?.sessionId === selected &&
      next.eventPage?.error?.code === "SESSION_NOT_FOUND";
    if (!selected || (!selectedSession() && missing)) {
      const fallback = state.sessions[0]?.id;
      if (fallback) {
        selectSession(fallback, { rememberDefault: false, historyMode: "replace" });
        if (next.eventPage?.sessionId !== fallback) await poll();
        return;
      }
    }
    if (selectedSession()) rememberSelection();
    render();
  } catch (e) {
    if (intent === selectionIntent && sequence >= appliedPollSequence) error(e);
  }
}
$("#older").onclick = async () => {
  if (olderPending || !selected) return;
  olderPending = true;
  const id = selected;
  try {
    const cache = cacheFor(id);
    const next = await api(pageURL(id, { before: cache.oldestId }));
    if (next.eventPage) mergePage(next.eventPage);
    pageRenderKey = "";
    render();
  } catch (e) {
    error(e);
  } finally {
    olderPending = false;
    pageRenderKey = "";
    render();
  }
};
$("#composer").onsubmit = async (e) => {
  e.preventDefault();
  const message = $("#prompt").value;
  if (!message.trim() || busy) return;
  if (!selectedSession() || draftSession !== selected) {
    error(Error("The selected session is still loading. Your draft is saved; wait before sending."));
    return;
  }
  busy = true;
  localError = "";
  try {
    const sessionId = draftSession || selected;
    const submittedRevision = writeDraft(sessionId, message);
    const accepted = await api("/api/chat", { sessionId, message });
    await poll({ sessionId });
    const confirmed = (
      accepted.acceptedEvent?.id === accepted.acceptedEventId &&
      accepted.acceptedEvent?.type === "user" &&
      accepted.acceptedEvent?.detail?.content === message
    ) || state.sessions
      .find((x) => x.id === sessionId)
      ?.events.some(
        (e) =>
          e.type === "user" &&
          e.detail.content === message &&
          (!accepted.acceptedEventId || e.id === accepted.acceptedEventId),
      );
    if (!confirmed)
      throw Error(
        "The task save has not been confirmed. Your draft is retained; check the conversation before trying again.",
      );
    const saved = readDraft(sessionId);
    if (saved.revision === submittedRevision && saved.text === message) {
      if (draftSession === sessionId) {
        if ($("#prompt").value === message) {
          $("#prompt").value = "";
          draftPersistedText = "";
          grow();
          localStorage.removeItem("agentauDraft:" + sessionId);
        } else writeDraft(sessionId, $("#prompt").value);
      } else localStorage.removeItem("agentauDraft:" + sessionId);
    }
  } catch (e) {
    error(e);
  } finally {
    busy = false;
  }
};
$("#prompt").oninput = () => {
  writeDraft(draftSession, $("#prompt").value);
  grow();
};
window.addEventListener("beforeunload", flushDraft);
$("#prompt").onkeydown = (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    $("#composer").requestSubmit();
    e.preventDefault();
  }
};
$("#stop").onclick = async () => {
  try {
    await api("/api/stop", { sessionId: selected });
    await poll();
  } catch (e) {
    error(e);
  }
};
$("#new").onclick = async () => {
  if (creatingSession) return;
  creatingSession = true;
  $("#new").disabled = true;
  let intent = ++selectionIntent;
  try {
    const s = await api("/api/session", {});
    if (state && !state.sessions.some((x) => x.id === s.id))
      state.sessions.push({ ...s, events: cacheFor(s.id).events });
    if (intent !== selectionIntent) { render(); return; }
    selectSession(s.id, { rememberDefault: true, historyMode: "push" });
    intent = selectionIntent;
    await poll();
    if (intent === selectionIntent && selected === s.id) $("#prompt").focus();
  } catch (e) {
    if (intent === selectionIntent) error(e);
  } finally {
    creatingSession = false;
    $("#new").disabled = false;
  }
};
for (const id of ["maxTokens", "maxSteps", "effort", "computer", "skill"])
  $("#" + id).onchange = async () => {
    try {
      const b = {
        sessionId: selected,
        maxTokens: Number($("#maxTokens").value),
        maxSteps: Number($("#maxSteps").value),
        effort: $("#effort").value,
        computerEnabled: $("#computer").checked,
      };
      if (id === "skill" && $("#skill").value) b.skill = $("#skill").value;
      await api("/api/settings", b);
      $("#skill").value = "";
      await poll();
    } catch (e) {
      error(e);
    }
  };
$("#permissions").onclick = async () => {
  if (permissionRequestPending) return;
  permissionRequestPending = true;
  localError = "";
  noticeMessage =
    "Opening the permissions window. It does not request access automatically or enable desktop control in this session.";
  render();
  try {
    const r = await api("/api/computer/permissions", { sessionId: selected });
    noticeMessage = r.pending
      ? "The permissions window is still open. Wait for the user to apply or return; no final receipt is available yet."
      : r.screenRecording && r.accessibility
        ? "The helper permission checks are available. Desktop capture and input still require separate acceptance."
        : "The current helper checks are unavailable. Compare its exact application entry with macOS Privacy & Security; an on switch alone does not establish working capture or input. Preserve the receipt before another attempt.";
  } catch (e) {
    error(e);
    noticeMessage = "";
  } finally {
    permissionRequestPending = false;
    render();
  }
};
$("#compact").onclick = async () => {
  try {
    $("#compact").disabled = true;
    await api("/api/compact", { sessionId: selected });
    await poll();
  } catch (e) {
    error(e);
  } finally {
    $("#compact").disabled = false;
  }
};
async function files(p = ".") {
  try {
    const b = await api("/api/files?path=" + encodeURIComponent(p));
    if (b.files) {
      const base = b.path;
      const children = b.files.map((f) => {
        const btn = node(
          "button",
          (f.type === "directory" ? "▸ " : "") + f.name,
        );
        btn.onclick = () => files(base + "/" + f.name);
        return btn;
      });
      if (p !== ".") {
        const up = node("button", "Back to project root");
        up.onclick = () => files(".");
        children.unshift(up);
      }
      $("#files").replaceChildren(...children);
      $("#fileContent").hidden = true;
    } else {
      $("#fileContent").hidden = false;
      $("#fileContent").textContent = b.path + "\n\n" + b.content;
    }
  } catch (e) {
    error(e);
  }
}
$("#refreshFiles").onclick = () => files(".");
await poll();
await files();
grow();
setInterval(poll, 1500);
