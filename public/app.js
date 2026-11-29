const $ = (s) => document.querySelector(s);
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
  skillLoadPending = null,
  settingsSavePending = null,
  skillRenderKey = "",
  olderPending = false,
  busy = false;
const eventCaches = new Map();
const eventViewports = new Map();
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
  compaction: "Context compacted",
  completion: "Delivery and remaining work",
  permissions_requested: "Permissions window",
  permissions_result: "Permission checks",
  permissions_waiting: "Waiting for user",
  permissions_error: "Permissions window error",
  settings: "Settings saved",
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
function startupSessionID(sessions) {
  const active = new Set(["running", "waiting", "tool", "compacting"]);
  const timestamp = (session) => {
    for (const value of [session.updatedAt, session.createdAt]) {
      if (typeof value !== "string") continue;
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
  };
  return (Array.isArray(sessions) ? sessions : [])
    .filter(session => session && typeof session.id === "string" && session.id)
    .slice().sort((a, b) => Number(active.has(b.status)) - Number(active.has(a.status)) ||
      timestamp(b) - timestamp(a) || a.id.localeCompare(b.id))[0]?.id;
}
function latestTaskLabel(session) {
  const preview = session.latestTask?.preview;
  return typeof preview === "string" ? "Latest task: " + (preview || "(empty)") : "";
}
const runningStatuses = ["running", "waiting", "tool", "compacting"];
function statusTone(s) {
  const text = statusText(s);
  if (s.status === "error") return "error";
  if (runningStatuses.includes(s.status)) return "running";
  if (["Needs input", "Blocked", "Continue needed", "Interrupted", "Stopped"].includes(text)) return "attention";
  if (text === "Increment delivered") return "done";
  return "idle";
}
const taskTexts = new Map(), taskRequests = new Set();
let taskTextVersion = 0;
function latestUserEventID(s) {
  const id = s.activity?.latestUserEventId;
  if (Number.isSafeInteger(id)) return id;
  return s.events.findLast(e => e.type === "user")?.id ?? null;
}
function requestTaskText(s, id) {
  const key = s.id + ":" + id;
  if (taskRequests.has(key)) return;
  taskRequests.add(key);
  api(pageURL(s.id, { before: id + 1, limit: 1 })).then(next => {
    const event = next.eventPage?.events?.find(e => e.id === id && e.type === "user");
    if (typeof event?.detail?.content !== "string") return;
    taskTexts.set(key, event.detail.content);
    taskTextVersion++;
    render();
  }).catch(() => {});
}
function taskText(s) {
  const id = latestUserEventID(s);
  if (id === null) return { text: "", complete: true };
  const loaded = s.events.find(e => e.id === id && e.type === "user");
  if (typeof loaded?.detail?.content === "string") return { text: loaded.detail.content, complete: true };
  const fetched = taskTexts.get(s.id + ":" + id);
  if (typeof fetched === "string") return { text: fetched, complete: true };
  requestTaskText(s, id);
  const preview = s.latestTask?.preview;
  return { text: typeof preview === "string" && preview ? preview : s.title, complete: false };
}
const completionNames = { completed_increment: "Done", needs_input: "Needs your input", blocked: "Blocked" };
function completionText(d) {
  const list = (name, items) => Array.isArray(items) && items.length ? "\n\n" + name + ":\n" + items.map(x => "• " + x).join("\n") : "";
  return (d.summary || "") + list("Checks reported", d.checks) + list("Artifacts", d.artifacts) + list("Remaining work", d.remaining);
}
function resultFor(s) {
  const user = latestUserEventID(s);
  const turn = s.events.filter(e => user === null || e.id > user);
  const completion = turn.findLast(e => e.type === "completion");
  if (completion) return { label: completionNames[completion.detail.status] || "Finished", text: completionText(completion.detail), tone: completion.detail.status === "completed_increment" ? "done" : "attention" };
  if (s.activity?.completion) return { label: completionNames[s.activity.completion.status] || "Finished", text: s.activity.completion.summary || "", tone: s.activity.completion.status === "completed_increment" ? "done" : "attention" };
  const assistant = turn.findLast(e => e.type === "assistant" && typeof e.detail.content === "string" && e.detail.content.trim());
  const running = runningStatuses.includes(s.status);
  if (assistant) return { label: running ? "Latest message · still working" : "Latest message", text: assistant.detail.content, tone: running ? "running" : "idle" };
  if (running) return { label: "Working", text: "AgentAU is working on this task. The result appears here when it finishes.", tone: "running" };
  if (s.status === "error") return { label: "No result", text: "The run stopped with an error before it returned a result. The error is shown above.", tone: "error" };
  if (s.status === "stopped") return { label: "Stopped", text: "The run was stopped before it returned a result.", tone: "attention" };
  if (user === null) return { label: "", text: "No task yet. Type a task in the box below and choose Send task.", tone: "idle" };
  return { label: "", text: "No result was recorded for this task.", tone: "idle" };
}
const views = ["task", "activity", "files", "settings", "sessions"];
let currentView = "task";
function showView(view) {
  if (!views.includes(view)) view = "task";
  currentView = view;
  $("#shell").dataset.view = view;
  for (const name of views) {
    $("#view-tab-" + name).setAttribute("aria-selected", String(name === view));
    if (name !== "sessions") $("#view-" + name).hidden = name !== view;
  }
  if (view === "activity") {
    const panel = $("#conversation");
    if (eventViewport().follow) revealLatestEvent(panel);
    else restoreEventViewport(panel, eventViewport());
  }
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
function updateComposerLayout() {
  const visualHeight = window.visualViewport?.height;
  const viewportHeight = Number.isFinite(visualHeight) && visualHeight > 0 ? visualHeight : window.innerHeight;
  const headerHeight = document.querySelector("header")?.getBoundingClientRect?.().height ?? 0;
  const composer = $("#composer"), composerHeight = composer.getBoundingClientRect?.().height;
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0 || !Number.isFinite(headerHeight) || !Number.isFinite(composerHeight)) return;
  const available = Math.max(0, viewportHeight - Math.max(0, headerHeight));
  const mode = composerHeight > available / 2 ? "flow" : "sticky";
  if (composer.dataset.layoutMode !== mode) composer.dataset.layoutMode = mode;
}
function grow() {
  const t = $("#prompt");
  t.style.height = "auto";
  t.style.height = t.scrollHeight + "px";
  updateComposerLayout();
}
function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function tokenTotalText(total, unknownResponses) {
  return unknownResponses ? (total ? total.toLocaleString() + " + unknown" : "unknown") : total.toLocaleString();
}
function terminalCompletion(s) {
  if (s.activity) return s.activity.completion;
  const user = s.events.findLastIndex(e => e.type === "user");
  return s.events.slice(user + 1).findLast(e => e.type === "completion")?.detail;
}
function completedCompaction(s) {
  if (s.status !== "idle") return null;
  const latest = s.events.findLast(e => e.type !== "usage");
  const latestID = s.latestId ?? cacheFor(s.id).serverLatestId;
  return latest?.type === "compaction" &&
    (!Number.isSafeInteger(latestID) || s.events.at(-1)?.id === latestID) ? latest : null;
}
function statusText(s) {
  if (completedCompaction(s)) return "Context compacted";
  if (["idle", "incomplete"].includes(s.status)) {
    const finish = terminalCompletion(s);
    if (finish?.status === "needs_input") return "Needs input";
    if (finish?.status === "blocked") return "Blocked";
    if (finish?.status === "completed_increment") return "Increment delivered";
  }
  return statusNames[s.status] || s.status;
}
function activityText(s) {
  const compacted = completedCompaction(s);
  if (compacted)
    return `Context records compacted · event #${compacted.id}. Previous task delivery is unchanged.\nThese records do not assess understanding or successful actions.`;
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
const effortModes = ["none", "low", "high"];
function selectedEffort(session = selectedSession()) {
  if (settingsSavePending && settingsSavePending.sessionId === session?.id) return settingsSavePending.effort;
  return session?.settings && Object.hasOwn(session.settings, "effort") ? session.settings.effort : "none";
}
function retainedEffortStatus(session) {
  if (!session.settings || !Object.hasOwn(session.settings, "effort"))
    return "No saved reasoning value. None is the Harness default for the next settings or skill save; this record is unchanged.";
  if (effortModes.includes(session.settings.effort)) return "";
  const encoded = JSON.stringify(session.settings.effort) ?? "undefined";
  const description = encoded.length > 80 ? encoded.slice(0, 80) + "…" : encoded;
  return `Saved reasoning value ${description} is unsupported and retained unchanged. ${settingsSavePending?.sessionId === session.id ? "A supported replacement is being saved." : "Choose None, Low or High before saving settings, loading a skill or sending a task."}`;
}
function browserSettingDelta(session) {
  const enabled = $("#browser").checked;
  return enabled === (session.browserEnabled === true) ? {} : { browserEnabled: enabled };
}
function numericSettingsDirty(session = selectedSession()) {
  if (!session || draftSession !== session.id) return false;
  return ["maxTokens", "maxSteps"].some(id => {
    const text = String($("#" + id).value).trim();
    const value = Number(text), saved = Number(session.settings?.[id]);
    return $("#" + id).dataset.numericSaveUnconfirmed === "true" || !text || !Number.isFinite(value) || !Number.isFinite(saved) || value !== saved;
  });
}
function captureNumericSave(session) {
  const fields = {};
  for (const id of ["maxTokens", "maxSteps"]) {
    const input = $("#" + id);
    fields[id] = { view: input.dataset.settingsView, revision: input.dataset.editRevision };
    if (Number(input.value) !== Number(session.settings?.[id])) input.dataset.numericSaveUnconfirmed = "true";
  }
  return { sessionId: session.id, fields };
}
function acknowledgeNumericSave(saved, request) {
  if (saved?.id !== request.sessionId || !effortModes.includes(saved.settings?.effort)) return;
  for (const id of ["maxTokens", "maxSteps"]) {
    const input = $("#" + id), captured = request.fields[id];
    if (input.dataset.settingsSession === request.sessionId && input.dataset.settingsView === captured.view && Number.isFinite(saved.settings[id])) {
      input.dataset.savedSettingRevision = captured.revision;
      input.dataset.numericSaveUnconfirmed = "false";
    }
  }
}
async function saveSessionSettings(effort, projectNotesEnabled, shellEnabled) {
  const session = selectedSession();
  if (!session || settingsSavePending || skillLoadPending || state.maintenance === true ||
      ["running", "waiting", "tool", "compacting"].includes(session.status)) return;
  if (effort !== undefined && effort === session.settings.effort) return;
  const sessionId = session.id;
  const body = {
    sessionId,
    maxTokens: Number($("#maxTokens").value),
    maxSteps: Number($("#maxSteps").value),
    effort: effort ?? selectedEffort(session),
    computerEnabled: $("#computer").checked,
    ...browserSettingDelta(session),
    ...(typeof projectNotesEnabled === "boolean" ? { projectNotesEnabled } : {}),
    ...(typeof shellEnabled === "boolean" ? { shellEnabled } : {}),
  };
  if (!effortModes.includes(body.effort)) { settingsRenderKey = ""; error(Error("Choose None, Low or High reasoning before saving settings, loading a skill or sending a task.")); return; }
  const numericSave = captureNumericSave(session);
  settingsSavePending = { sessionId, effort: body.effort, projectNotesEnabled, shellEnabled };
  localError = ""; render();
  try {
    const saved = await api("/api/settings", body);
    acknowledgeNumericSave(saved, numericSave);
    if (saved.id === sessionId && effortModes.includes(saved.settings?.effort)) {
      const target = state.sessions.find(s => s.id === sessionId);
      if (target) { target.settings = { ...target.settings, ...saved.settings }; target.computerEnabled = saved.computerEnabled === true; if (typeof saved.browserEnabled === "boolean") target.browserEnabled = saved.browserEnabled; if (saved.projectNotes) target.projectNotes = saved.projectNotes; if (saved.shell) target.shell = saved.shell; }
    }
    await poll();
  } catch (e) {
    if (selected === sessionId) error(e);
  } finally { settingsSavePending = null; render(); }
}
function renderEffort(session, disabled) {
  const mode = selectedEffort(session);
  const pending = settingsSavePending?.sessionId === session.id;
  $("#effort-controls").setAttribute("aria-busy", String(pending));
  $("#effort-label").textContent = pending ? "Reasoning · saving…" : "Reasoning";
  const status = retainedEffortStatus(session);
  $("#effort-status").textContent = status;
  $("#effort-status").hidden = !status;
  for (const effort of effortModes) {
    const button = $("#effort-" + effort);
    button.setAttribute("aria-pressed", String(mode === effort));
    button.disabled = disabled || Boolean(settingsSavePending) || Boolean(skillLoadPending);
  }
}
function renderShell(session, disabled) {
  const pending = settingsSavePending?.sessionId === session.id && typeof settingsSavePending.shellEnabled === "boolean";
  const state = session.shell?.state || "unset";
  const enabled = pending ? settingsSavePending.shellEnabled : state === "unset" ? true : session.shell?.enabled === true;
  $("#shell-controls").setAttribute("aria-busy", String(pending));
  $("#shell-label").textContent = pending ? "Shell tool · saving…" : "Shell tool";
  $("#shell-status").textContent = state === "unsupported" ? "Unsupported saved value retained; the shell tool is off. Choose Off or On explicitly." : state === "unset" ? "Not configured; existing shell access is retained." : "Controls only the shell tool. File tools and run_program remain available; interpreter and filesystem permissions are unchanged.";
  for (const mode of ["off", "on"]) {
    const button = $("#shell-" + mode);
    button.setAttribute("aria-pressed", String(enabled === (mode === "on")));
    button.disabled = disabled || Boolean(settingsSavePending) || Boolean(skillLoadPending);
  }
}
function renderProjectNotes(session, disabled) {
  const pending = settingsSavePending?.sessionId === session.id && typeof settingsSavePending.projectNotesEnabled === "boolean";
  const value = pending ? settingsSavePending.projectNotesEnabled : session.projectNotes?.enabled === true;
  $("#project-notes-controls").setAttribute("aria-busy", String(pending));
  $("#project-notes-label").textContent = pending ? "Shared project notes · saving…" : "Shared project notes";
  const state = session.projectNotes?.state || "unset";
  $("#project-notes-status").textContent = state === "unsupported" ? "Unsupported saved value retained; recording is off. Choose Off or On explicitly." : state === "unset" ? "Not configured; recording is off. Existing record is unchanged." : "Controls the shared project note, not general shell or file permissions.";
  for (const mode of ["off", "on"]) {
    const button = $("#project-notes-" + mode);
    button.setAttribute("aria-pressed", String(value === (mode === "on")));
    button.disabled = disabled || Boolean(settingsSavePending) || Boolean(skillLoadPending);
  }
}
async function loadSelectedSkill(name, sessionId) {
  const session = selectedSession();
  if (!session || session.id !== sessionId || skillLoadPending || settingsSavePending ||
      ["running", "waiting", "tool", "compacting"].includes(session.status) || state.maintenance === true) return;
  if (!effortModes.includes(selectedEffort(session))) {
    error(Error("Choose None, Low or High reasoning before loading a skill. The unsupported saved value is retained.")); return;
  }
  const body = {
    sessionId,
    maxTokens: Number($("#maxTokens").value),
    maxSteps: Number($("#maxSteps").value),
    effort: selectedEffort(session),
    computerEnabled: $("#computer").checked,
    ...browserSettingDelta(session),
    skill: name,
  };
  const numericSave = captureNumericSave(session);
  skillLoadPending = { sessionId, name };
  localError = "";
  render();
  try {
    const saved = await api("/api/settings", body);
    acknowledgeNumericSave(saved, numericSave);
    await poll();
  } catch (e) {
    if (selected === sessionId) error(e);
  } finally {
    skillLoadPending = null;
    render();
  }
}
function renderSkillPicker(session, disabled) {
  const picker = $("#skill-picker");
  const discovery = state.discovery?.skills;
  const unavailable = discovery && discovery.status !== "ready";
  const key = JSON.stringify([session.id, state.skills, session.loadedSkills, disabled, skillLoadPending, discovery ? [discovery.status, discovery.reason, discovery.cached, discovery.pending] : null]);
  if (key === skillRenderKey) return;
  skillRenderKey = key;
  picker.setAttribute("aria-busy", String(Boolean(skillLoadPending)));
  picker.replaceChildren(...state.skills.map(skill => {
    const loaded = session.loadedSkills.includes(skill.name);
    const loading = skillLoadPending?.sessionId === session.id && skillLoadPending.name === skill.name;
    const button = node("button", undefined, "skill-choice");
    button.type = "button";
    button.dataset.skillName = skill.name;
    button.disabled = disabled || Boolean(skillLoadPending) || Boolean(unavailable);
    button.setAttribute("aria-label", `${loaded ? "Reload" : "Load"} skill ${skill.name}`);
    if (skill.description) button.title = skill.description;
    button.append(node("span", skill.name, "skill-name"),
      node("span", loading ? "Loading…" : loaded ? "Loaded · Reload" : "Load", "skill-load-state"));
    button.onclick = () => loadSelectedSkill(skill.name, session.id);
    return button;
  }));
  if (unavailable) picker.append(node("span", discovery.status === "pending" ? "Skill discovery pending." : discovery.cached ? "Cached skills shown; discovery unavailable or refreshing." : "Skill discovery unavailable. New sessions and saved history remain available.", "skill-empty"));
  else if (!state.skills.length) picker.append(node("span", "No skills available.", "skill-empty"));
}
function render() {
  if (!state) return;
  const s = selectedSession();
  if (!s) return;
  const sessionChanged = draftSession !== selected;
  if (sessionChanged) {
    flushDraft();
    $("#prompt").value = readDraft(selected).text;
    draftSession = selected;
    draftPersistedText = $("#prompt").value;
    grow();
  }
  const signature = JSON.stringify({
    selected,
    profile: state.profile,
    workspace: state.workspace,
    status: s.status,
    error: s.error,
    activity: s.activity,
    localError,
    eventPageError,
    noticeMessage,
    permissionRequestPending,
    skillLoadPending,
    settingsSavePending,
    permissionWindow: state.permissionWindow,
    maintenance: state.maintenance,
    events: [s.events.length, s.events[0]?.id, s.events.at(-1)?.id],
    taskTextVersion,
    olderPending,
    settings: s.settings,
    computer: s.computerEnabled,
    browser: s.browserEnabled,
    projectNotes: s.projectNotes,
    shell: s.shell,
    isolatedBrowser: state.isolatedBrowser,
    loaded: s.loadedSkills,
    rules: s.projectRules,
    skills: state.skills,
    discovery: state.discovery?.skills ? [state.discovery.skills.status, state.discovery.skills.reason, state.discovery.skills.cached, state.discovery.skills.pending] : null,
    sessions: state.sessions.map((x) => [x.id, x.title, x.status, x.latestTask?.eventId, x.latestTask?.preview]),
    processes: state.processes.map((x) => [x.id, x.status]),
  });
  if (signature === pageRenderKey) return;
  pageRenderKey = signature;

  const running = ["running", "waiting", "tool", "compacting"].includes(
    s.status,
  );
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
  $("#status").dataset.tone = state.maintenance ? "attention" : statusTone(s);
  const task = taskText(s);
  $("#task-text").textContent = task.text || "No task has been sent in this session yet.";
  $("#task-text").dataset.empty = String(!task.text);
  const counts = s.activity?.counts;
  const calls = counts ? counts.readCalls + counts.editCalls + counts.shellCalls + counts.otherCalls : null;
  $("#task-meta").textContent = [calls === null ? "" : calls + " tool " + (calls === 1 ? "call" : "calls") + " this turn", "round limit " + s.settings.maxSteps].filter(Boolean).join(" · ");
  const result = resultFor(s);
  $("#result-label").textContent = result.label;
  $("#result-text").textContent = result.text;
  $("#result-card").dataset.tone = result.tone;
  const desktopAvailable = state.capabilities?.desktop?.available === true;
  $("#permissions").disabled = !desktopAvailable ||
    permissionRequestPending ||
    state.permissionWindow?.open === true ||
    state.maintenance === true;
  $("#permissions").textContent =
    !desktopAvailable ? "Desktop unavailable" : permissionRequestPending || state.permissionWindow?.open === true
      ? "Waiting for the permissions window…"
      : "Desktop permissions";
  $("#desktop-note").textContent = desktopAvailable
    ? "Observation: required AgentAU image analysis and raw OS target geometry; acceptance pending"
    : state.capabilities?.desktop?.reason || "Desktop capture and input are unavailable.";
  const receipt =
    state.permissionWindow?.open === false
      ? state.permissionWindow?.receipt
      : null;
  const receiptText = receipt
    ? `Helper checks: screen recording ${receipt.screenRecording ? "available" : "unavailable"}; Accessibility ${receipt.accessibility ? "trusted" : "not trusted"}. ${receipt.requestedScreen === false && receipt.requestedAccessibility === false ? "Status only; no request button was used." : ""}`
    : "";

  const isolated = state.isolatedBrowser;
  $("#browser-state").textContent = isolated?.fault || isolated?.unresolvedPriorOwner
    ? "Isolated browser outcome is unresolved; owner inspection is required"
    : isolated?.closing ? "Closing owned preview browser…" : isolated?.open
    ? `Owned preview browser · ${isolated.width} × ${isolated.height} · recording ${isolated.recording?.status || "off"}`
    : "Isolated preview browser is closed; no physical desktop is used";
  $("#close-browser").disabled = running || !isolated?.open || isolated.sessionID !== selected || isolated.closing || state.maintenance === true || Boolean(settingsSavePending) || Boolean(skillLoadPending);

  $("#stop").disabled = !running;
  $("#stop").hidden = !running;
  $("#compact").disabled = running || state.maintenance === true;
  $("#usage").textContent =
    `${s.usage.requests} requests · ${tokenTotalText(s.usage.input, s.usage.unknownInputTokenResponses)} input / ${tokenTotalText(s.usage.output, s.usage.unknownOutputTokenResponses)} output tokens`;
  $("#rules").textContent =
    (s.projectRules || [])
      .map((r) => r.name + " · " + r.sha256.slice(0, 8))
      .join(", ") || "None; rediscovered each turn";
  $("#loaded").textContent = s.loadedSkills.join(", ") || "None";
  const settingKey = selected + JSON.stringify(s.settings) + s.computerEnabled + s.browserEnabled;
  if (settingKey !== settingsRenderKey) {
    for (const id of ["maxTokens", "maxSteps"]) {
      const input = $("#" + id);
      if (sessionChanged) {
        input.dataset.settingsSession = selected;
        input.dataset.settingsView = String(selectionIntent);
        input.dataset.editRevision = input.dataset.savedSettingRevision = "0";
        input.dataset.numericSaveUnconfirmed = "false";
      }
      if (sessionChanged || (document.activeElement !== input && input.dataset.editRevision === input.dataset.savedSettingRevision))
        input.value = s.settings[id];
    }
    $("#computer").checked = desktopAvailable && s.computerEnabled;
    $("#browser").checked = s.browserEnabled === true;
    settingsRenderKey = settingKey;
  }
  for (const id of ["maxTokens", "maxSteps"])
    $("#" + id).disabled = running || state.maintenance === true || Boolean(skillLoadPending);
  for (const id of ["computer", "browser"])
    $("#" + id).disabled = running || state.maintenance === true || Boolean(settingsSavePending) || Boolean(skillLoadPending);
  $("#computer").disabled ||= !desktopAvailable;
  $("#computer").title = desktopAvailable ? "Enable desktop control for this session" : state.capabilities?.desktop?.reason || "Desktop control is unavailable";
  const numericDirty = numericSettingsDirty(s);
  const settingsBlocked = running || state.maintenance === true || Boolean(settingsSavePending) || Boolean(skillLoadPending);
  $("#save-numeric-settings").disabled = settingsBlocked || !numericDirty || !effortModes.includes(selectedEffort(s));
  $("#send").disabled = settingsBlocked || numericDirty || !effortModes.includes(selectedEffort(s));
  const numericNotice = numericDirty ? "Output or round limits have unsaved edits or an unconfirmed save. Wait for any pending request, then choose Save limits before sending." : "";
  $("#notice").hidden = !(noticeMessage || receiptText || numericNotice);
  $("#notice").textContent = [noticeMessage || receiptText, numericNotice].filter(Boolean).join("\n");
  renderEffort(s, running || state.maintenance === true);
  renderProjectNotes(s, running || state.maintenance === true);
  renderShell(s, running || state.maintenance === true);
  $("#error").hidden = !(s.error || localError || eventPageError);
  if (s.error || localError || eventPageError)
    $("#error").textContent = s.error || localError || eventPageError;
  $("#sessions").replaceChildren(
    ...state.sessions
      .slice()
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")) || a.id.localeCompare(b.id))
      .map((x) => {
        const b = node("button", x.title, x.id === selected ? "active" : "");
        b.type = "button";
        if (x.id === selected) b.setAttribute("aria-current", "true");
        const chip = node("small", statusText(x), "session-status");
        chip.dataset.tone = statusTone(x);
        b.append(chip);
        const preview = latestTaskLabel(x);
        if (preview) b.append(node("small", preview, "session-task-preview"));
        b.onclick = () => {
          selectSession(x.id, { rememberDefault: true, historyMode: "push" });
          if (currentView === "sessions") showView("task");
          void poll();
        };
        return b;
      }),
  );
  renderSkillPicker(s, running || state.maintenance === true || Boolean(settingsSavePending) || !effortModes.includes(selectedEffort(s)));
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
  updateComposerLayout();
}
function toolErrorText(result) {
  const message = typeof result.errorMessage === 'string' && result.errorMessage.length <= 1000
    ? result.errorMessage : result.error;
  const hint = typeof result.recoveryHint === 'string' && result.recoveryHint.length <= 1000
    ? result.recoveryHint : '';
  return 'Tool returned an error: ' + message + (hint ? '\n' + hint : '');
}
function renderEvent(e) {
  const box = node("article", undefined, "message " + e.type);
  box.dataset.eventId = String(e.id);
  box.dataset.primary = String(!["status", "usage"].includes(e.type));
  const head = node("div", undefined, "message-head");
  head.append(
    node("span", (labels[e.type] || e.type) + (e.detail.name ? " · " + e.detail.name : "") + " · #" + e.id),
    node("time", new Date(e.time).toLocaleTimeString()),
  );
  box.append(head);
  const d = e.detail;
  if (e.type === "compaction") {
    let records;
    if (d.mode === "deterministic_controller_records_v1" && typeof d.summary === "string") {
      try {
        const parsed = JSON.parse(d.summary.slice(d.summary.indexOf("\n") + 1));
        if (parsed?.schema === "harness-continuation-records-v1") records = parsed;
      } catch {}
    }
    const count = value => Number.isSafeInteger(value) && value >= 0;
    const overview = node("div", undefined, "compaction-overview");
    if (d.originalTaskTextPreserved === true && count(d.continuation?.exactPinnedHumanMessages))
      overview.append(node("p", `${d.continuation.exactPinnedHumanMessages} exact human instruction records retained.`));
    else overview.append(node("p", "Stored context record; inspect the exact records for retention details."));
    const journal = records?.journal;
    if (count(journal?.totalEntries) && Array.isArray(journal.includedRows) && count(journal.omittedRows))
      overview.append(node("p", `Journal records: ${journal.totalEntries} retained · ${journal.includedRows.length} shown · ${journal.omittedRows} omitted from this card's records.`));
    const reads = records?.sourceReadCoverage;
    if ([reads?.responseConfirmedReadEntries, reads?.includedRecords, reads?.omittedRecords].every(count))
      overview.append(node("p", `Earlier response-confirmed read records: ${reads.responseConfirmedReadEntries} · ${reads.includedRecords} shown · ${reads.omittedRecords} omitted${count(reads.ledgerEntriesEvicted) ? ` · ${reads.ledgerEntriesEvicted} ledger entries evicted` : ""}.`));
    const shell = records?.completedShellEvidence;
    if (count(shell?.totalRecords) && Array.isArray(shell.includedRecords) && count(shell.omittedRecords))
      overview.append(node("p", `Completed-shell result records: ${shell.totalRecords} · ${shell.includedRecords.length} shown · ${shell.omittedRecords} omitted.`));
    overview.append(node("p", "These records do not assess semantic extraction or successful actions. Current-request source inclusion has a separate delivery receipt.", "compaction-caveat"));
    box.append(overview);
    const raw = node("div", undefined, "raw-block tool-metadata continuation-records");
    raw.append(node("div", "Exact continuation records · event #" + e.id, "raw-title"), node("pre", typeof d.summary === "string" ? d.summary : JSON.stringify(d, null, 2)));
    if (d.sourceFingerprints) raw.append(node("pre", JSON.stringify(d.sourceFingerprints, null, 2)));
    box.append(raw);
    return box;
  }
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
    if (r?.error) box.append(node("div", toolErrorText(r), "tool-outcome"));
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
    const raw = node("div", undefined, "raw-block tool-metadata");
    raw.append(node("div", e.type === "tool_result" ? "Raw result and delivery details" : "Exact tool argument text", "raw-title"), node("pre", e.type === "tool_result" ? JSON.stringify({ result: r, delivery: d.delivery }, null, 2) : typeof rawArguments === "string" ? rawArguments : "No argument text was recorded."));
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
function eventViewport(id = selected) {
  if (!eventViewports.has(id)) eventViewports.set(id, { follow: true, scrollTop: 0, anchorID: null, anchorOffset: 0 });
  return eventViewports.get(id);
}
function rememberEventViewport(panel, id = selected) {
  if (!id) return;
  const view = eventViewport(id);
  const rendered = Array.from(panel.children).filter(el => el.getClientRects().length > 0);
  const anchor = rendered.findLast(el => el.offsetTop <= panel.scrollTop + 1) || rendered[0];
  view.scrollTop = panel.scrollTop;
  view.anchorID = anchor?.dataset.eventId || null;
  view.anchorOffset = anchor ? panel.scrollTop - anchor.offsetTop : 0;
}
function restoreEventViewport(panel, view) {
  const anchor = Array.from(panel.children).find(el => el.dataset.eventId === view.anchorID);
  panel.scrollTop = anchor ? anchor.offsetTop + view.anchorOffset : view.scrollTop;
}
function eventTarget(kind, s = selectedSession()) {
  return s?.events.findLast(e => kind === "tool_result" ? e.type === "tool_result" : e.type !== "usage");
}
function revealEvent(panel, eventID, { bringIntoView = false } = {}) {
  const target = Array.from(panel.children).find(el => el.dataset.eventId === String(eventID));
  if (!target) return null;
  panel.scrollTop = Math.max(0, target.offsetTop - 8);
  if (bringIntoView) {
    const headerHeight = document.querySelector("header")?.getBoundingClientRect?.().height || 0;
    target.style.scrollMarginTop = `${headerHeight + 8}px`;
    target.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
  }
  rememberEventViewport(panel);
  return target;
}
function revealLatestEvent(panel, options) {
  const latest = eventTarget("event");
  if (latest) revealEvent(panel, latest.id, options);
}
function updateEventNavigation() {
  const s = selectedSession(), view = eventViewport();
  const latest = eventTarget("event", s), result = eventTarget("tool_result", s);
  for (const [id, target] of [["latest-event", latest], ["latest-tool-result", result]]) {
    const button = $("#" + id);
    button.disabled = !target;
    button.title = target ? `Go to loaded event #${target.id}` : "No matching event is loaded";
  }
  $("#follow-output").checked = view.follow;
  const first = s?.events[0]?.id, last = s?.events.at(-1)?.id;
  $("#event-position").textContent = `${first ? `Loaded #${first}–#${last}` : "No events loaded"} · ${view.follow ? "Following new output" : "Follow paused"}`;
}
function installEventNavigation() {
  const panel = $("#conversation"), controls = node("div", undefined, "event-navigation");
  controls.id = "event-navigation";
  controls.setAttribute("aria-label", "Conversation navigation");
  for (const [id, label, kind] of [["latest-event", "Latest event", "event"], ["latest-tool-result", "Latest tool result", "tool_result"]]) {
    const button = node("button", label, "quiet");
    button.id = id;
    button.type = "button";
    button.onclick = () => {
      const target = eventTarget(kind);
      if (!target) return;
      eventViewport().follow = false;
      const card = revealEvent(panel, target.id, { bringIntoView: true });
      if (card) { card.tabIndex = -1; card.focus({ preventScroll: true }); }
      updateEventNavigation();
    };
    controls.append(button);
  }
  const follow = node("input"), label = node("label", undefined, "event-follow");
  follow.id = "follow-output";
  follow.type = "checkbox";
  follow.checked = true;
  follow.onchange = () => {
    eventViewport().follow = follow.checked;
    if (follow.checked) revealLatestEvent(panel, { bringIntoView: true });
    rememberEventViewport(panel);
    updateEventNavigation();
  };
  label.append(follow, node("span", "Follow new output"));
  const position = node("span", "No events loaded", "event-position");
  position.id = "event-position";
  controls.append(label, position);
  panel.before(controls);
  const pauseFollowing = () => {
    eventViewport().follow = false;
    updateEventNavigation();
  };
  panel.addEventListener("wheel", pauseFollowing, { passive: true });
  panel.addEventListener("touchmove", pauseFollowing, { passive: true });
  panel.addEventListener("scroll", () => {
    const view = eventViewport();
    if (panel.scrollTop < view.scrollTop - 2) view.follow = false;
    rememberEventViewport(panel);
    updateEventNavigation();
  }, { passive: true });
}
function renderEvents(s) {
  const key = [selected, s.events.length, s.events[0]?.id, s.events.at(-1)?.id].join(":");
  if (key === renderKey) return;
  const panel = $("#conversation");
  const changedSession = panel.dataset.sessionId !== selected;
  if (panel.dataset.sessionId) rememberEventViewport(panel, panel.dataset.sessionId);
  const view = eventViewport();
  const children = Array.from(panel.children);
  const first = children[0]?.dataset.eventId;
  const position = first ? s.events.findIndex((e) => String(e.id) === first) : -1;
  const reusable = !changedSession && position >= 0 && children.every((el, i) => el.dataset.eventId === String(s.events[position + i]?.id));
  let loadedOlder = false;
  if (reusable) {
    const older = s.events.slice(0, position);
    const newer = s.events.slice(position + children.length);
    loadedOlder = older.length > 0;
    if (loadedOlder) panel.prepend(...older.map(renderEvent));
    if (newer.length) panel.append(...newer.map(renderEvent));
  } else panel.replaceChildren(...s.events.map(renderEvent));
  if (view.follow && !loadedOlder) revealLatestEvent(panel);
  else restoreEventViewport(panel, view);
  panel.dataset.sessionId = selected;
  rememberEventViewport(panel);
  updateEventNavigation();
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
      const fallback = startupSessionID(state.sessions);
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
  eventViewport(id).follow = false;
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
  if (!message.trim() || busy || settingsSavePending || skillLoadPending) return;
  if (numericSettingsDirty()) {
    error(Error("The output or round limit is not saved. Choose Save limits before sending; your task draft is retained.")); return;
  }
  if (!effortModes.includes(selectedEffort())) {
    error(Error("Choose None, Low or High reasoning before sending a task. Your draft and unsupported saved value are retained.")); return;
  }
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
for (const id of ["maxTokens", "maxSteps", "computer", "browser"])
  $("#" + id).onchange = () => saveSessionSettings();
for (const id of ["maxTokens", "maxSteps"])
  $("#" + id).oninput = () => {
    const input = $("#" + id);
    input.dataset.editRevision = String(Number(input.dataset.editRevision || "0") + 1);
    pageRenderKey = ""; render();
  };
$("#save-numeric-settings").onclick = () => { if (numericSettingsDirty()) return saveSessionSettings(); };
for (const effort of effortModes)
  $("#effort-" + effort).onclick = () => saveSessionSettings(effort);
for (const mode of ["off", "on"])
  $("#project-notes-" + mode).onclick = () => saveSessionSettings(undefined, mode === "on");
for (const mode of ["off", "on"])
  $("#shell-" + mode).onclick = () => saveSessionSettings(undefined, undefined, mode === "on");
$("#close-browser").onclick = async () => {
  const sessionId = selected;
  try { await api("/api/browser/close", { sessionId }); await poll(); }
  catch (e) { if (selected === sessionId) error(e); }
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
for (const name of views) $("#view-tab-" + name).onclick = () => showView(name);
$("#open-activity").onclick = () => showView("activity");
for (const mode of ["off", "on"])
  $("#raw-" + mode).onclick = () => {
    $("#conversation").dataset.raw = String(mode === "on");
    $("#raw-on").setAttribute("aria-pressed", String(mode === "on"));
    $("#raw-off").setAttribute("aria-pressed", String(mode === "off"));
  };
showView("task");
installEventNavigation();
window.addEventListener("resize", grow);
window.visualViewport?.addEventListener("resize", grow);
await poll();
await files();
grow();
setInterval(poll, 1500);
