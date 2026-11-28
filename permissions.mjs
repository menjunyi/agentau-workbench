import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { STATE, CORE_NATIVE_APP, DESKTOP_MODE, DESKTOP_AVAILABLE, DESKTOP_UNAVAILABLE_REASON, atomic } from "./config.mjs";
const recordFile = path.join(STATE, "permission-window.json");
const binary = DESKTOP_AVAILABLE && DESKTOP_MODE === 'macos-native' ? path.join(
  CORE_NATIVE_APP,
  "Contents/MacOS/agentau-computer",
) : null;
function safeOutput(file) {
  if (
    typeof file !== "string" ||
    path.dirname(file) !== STATE ||
    !/^computer-[a-f0-9-]{36}\.json$/i.test(path.basename(file))
  )
    throw Error("Unexpected computer permission receipt path");
  return file;
}
function processInfo(pid) {
  try {
    const command = execFileSync(
      "/bin/ps",
      ["-p", String(pid), "-o", "command="],
      { encoding: "utf8" },
    ).trim();
    const prefix = binary + " permissions --output ";
    if (!command.startsWith(prefix)) return null;
    const output = safeOutput(command.slice(prefix.length));
    const started = execFileSync(
      "/bin/ps",
      ["-p", String(pid), "-o", "lstart="],
      { encoding: "utf8" },
    ).trim();
    return { pid: Number(pid), started, output };
  } catch {
    return null;
  }
}
function discover() {
  let text = "";
  try {
    text = execFileSync(
      "/usr/bin/pgrep",
      ["-f", binary + " permissions --output"],
      { encoding: "utf8" },
    );
  } catch {
    return null;
  }
  for (const line of text.trim().split("\n")) {
    const info = processInfo(Number(line));
    if (info) return info;
  }
  return null;
}
export function registerPermissionOutput(output, sessionId) {
  if (!DESKTOP_AVAILABLE) throw Error(DESKTOP_UNAVAILABLE_REASON);
  safeOutput(output);
  atomic(recordFile, {
    mode: DESKTOP_MODE,
    status: "opening",
    output,
    sessionId: sessionId || null,
    createdAt: new Date().toISOString(),
  });
}
export function permissionWindowState() {
  if (!DESKTOP_AVAILABLE) return { status: 'unavailable', available: false, open: false, reason: DESKTOP_UNAVAILABLE_REASON };
  if (DESKTOP_MODE === 'portable-desktop') {
    let record;
    try { record = JSON.parse(fs.readFileSync(recordFile, 'utf8')); } catch {}
    return { status: 'closed', available: true, open: false, application: 'AgentAU Portable Desktop',
      ...(record?.mode === DESKTOP_MODE && record.receipt ? { receipt: record.receipt } : {}) };
  }
  let record = {};
  try {
    record = JSON.parse(fs.readFileSync(recordFile, "utf8"));
    if (record.output) safeOutput(record.output);
  } catch {}
  let info = record.pid ? processInfo(record.pid) : null;
  if (info && record.started && info.started !== record.started) info = null;
  if (!info) info = discover();
  if (info) {
    if (record.output && record.output !== info.output) {
      delete record.receipt;
      delete record.closedAt;
    }
    const next = {
      ...record,
      ...info,
      status: "open",
      open: true,
      application: "AgentAU Computer",
    };
    atomic(recordFile, next);
    return next;
  }
  let receipt = record.receipt;
  try {
    if (record.output && fs.existsSync(record.output)) {
      const result = JSON.parse(
        fs.readFileSync(safeOutput(record.output), "utf8"),
      );
      if (
        typeof result.screenRecording === "boolean" &&
        typeof result.accessibility === "boolean"
      )
        receipt = result;
    }
  } catch {}
  const next = {
    ...record,
    status: "closed",
    open: false,
    ...(receipt ? { receipt } : {}),
  };
  if (Object.keys(record).length) atomic(recordFile, next);
  return next;
}
export function finishPermissionOutput(output, result) {
  if (!DESKTOP_AVAILABLE) throw Error(DESKTOP_UNAVAILABLE_REASON);
  safeOutput(output);
  let record = {};
  try {
    record = JSON.parse(fs.readFileSync(recordFile, "utf8"));
  } catch {}
  atomic(recordFile, {
    ...record,
    mode: DESKTOP_MODE,
    output,
    status: "closed",
    open: false,
    receipt: result,
    closedAt: new Date().toISOString(),
  });
}
