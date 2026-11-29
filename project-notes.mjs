import path from "node:path";

export function projectNotesState(session) {
  if (!session || !Object.hasOwn(session, "projectNotesEnabled"))
    return { state: "unset", enabled: false };
  if (typeof session.projectNotesEnabled !== "boolean")
    return { state: "unsupported", enabled: false };
  return { state: session.projectNotesEnabled ? "on" : "off", enabled: session.projectNotesEnabled };
}

export function projectNotesSchemas(session, catalog) {
  return projectNotesState(session).enabled
    ? catalog
    : catalog.filter(schema => schema?.function?.name !== "record_progress");
}

export function requireProjectNotes(session) {
  if (projectNotesState(session).enabled) return;
  const error = Error("Shared project-note recording is disabled for this session. Report progress with finish_turn.");
  error.code = "PROJECT_NOTES_DISABLED";
  throw error;
}

export function projectNotesSetting(body) {
  if (!Object.hasOwn(body, "projectNotesEnabled")) return {};
  if (typeof body.projectNotesEnabled !== "boolean") {
    const error = Error("An explicit shared project-notes boolean is required");
    error.code = "PROJECT_NOTES_SETTING_INVALID";
    throw error;
  }
  return { projectNotesEnabled: body.projectNotesEnabled };
}

export function projectNotesGuidance(session) {
  return projectNotesState(session).enabled
    ? "Shared project-note recording is enabled. Use record_progress only when the actual assignment permits shared project notes; otherwise report progress with finish_turn."
    : "Shared project-note recording is disabled. Report progress and remaining work with finish_turn or controller records. Do not work around this setting by using another tool to record project notes. An exact shared-note repair also requires the trusted Shared project notes control to be enabled; its assignment scope and compare-and-swap requirements still apply.";
}

export function requireProjectNoteWrite(session, file, workspace) {
  if (path.resolve(workspace, file) === path.join(path.resolve(workspace), ".agentau-progress.md"))
    requireProjectNotes(session);
}
