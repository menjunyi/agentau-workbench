export function shellState(session) {
  if (!session || !Object.hasOwn(session, "shellEnabled"))
    return { state: "unset", enabled: true };
  if (typeof session.shellEnabled !== "boolean")
    return { state: "unsupported", enabled: false };
  return { state: session.shellEnabled ? "on" : "off", enabled: session.shellEnabled };
}

export function shellSchemas(session, catalog) {
  return shellState(session).enabled
    ? catalog
    : catalog.filter(schema => schema?.function?.name !== "shell");
}

export function requireShell(session) {
  if (shellState(session).enabled) return;
  const error = Error("The shell tool is disabled for this session. Use the available file tools and run_program for assigned foreground programs.");
  error.code = "SHELL_DISABLED";
  throw error;
}

export function shellSetting(body) {
  if (!Object.hasOwn(body, "shellEnabled")) return {};
  if (typeof body.shellEnabled !== "boolean") {
    const error = Error("An explicit shell boolean is required");
    error.code = "SHELL_SETTING_INVALID";
    throw error;
  }
  return { shellEnabled: body.shellEnabled };
}

export function shellGuidance(session) {
  return shellState(session).enabled
    ? "The shell tool is enabled. Follow the actual assignment and report each program's verified native result accurately."
    : "The shell tool is disabled. File tools and run_program remain available for assigned work. This is a named-tool setting; it is not a general executable or filesystem policy. A requested interpreter's exit does not establish a nested program's exit.";
}
