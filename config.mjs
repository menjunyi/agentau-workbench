import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { resolveStartupProject } from "./project-startup.mjs";
import { inspectPortableDesktopCapability } from './portable-desktop.mjs';
export const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_SELECTION = resolveStartupProject({ sourceRoot: ROOT });
export const PROJECT = PROJECT_SELECTION.project;
export const WORKSPACE = PROJECT.controller.workspace;
export const STATE = PROJECT.controller.stateRoot;
export const PORT = PROJECT.controller.uiPort;
export const GATEWAY_PORT = PROJECT.controller.gatewayPort;
export const CORE_NATIVE_APP = PROJECT.native.coreApplication;
export const CORE_INSTALLATION = PROJECT_SELECTION.coreInstallation;
export const DESKTOP_MODE = CORE_INSTALLATION.mode || 'macos-native';
export const DESKTOP_CAPABILITY = Object.freeze(DESKTOP_MODE === 'portable-desktop'
  ? { ...inspectPortableDesktopCapability(), mode: DESKTOP_MODE, signatureVerified: false }
  : DESKTOP_MODE === 'macos-native'
    ? { available: process.platform === 'darwin' && CORE_INSTALLATION.signatureVerified === true && typeof CORE_NATIVE_APP === 'string',
      platform: 'macos-native', mode: DESKTOP_MODE, reason: 'Native desktop control requires the verified macOS helper.', signatureVerified: CORE_INSTALLATION.signatureVerified === true }
    : { available: false, platform: null, mode: 'coding-only', reason: 'Desktop control is unavailable in this coding-only installation.', signatureVerified: false });
export const DESKTOP_AVAILABLE = DESKTOP_CAPABILITY.available === true;
export const DESKTOP_UNAVAILABLE_REASON = DESKTOP_CAPABILITY.reason || 'Desktop capture and input dependencies are unavailable.';
export const ENDPOINT = "https://agentaus.com.au/api/v1/chat/completions";
const keyFD = process.env.AGENTAUS_KEY_FD;
export const API_KEY = keyFD
  ? fs.readFileSync(Number(keyFD), "utf8").trim()
  : process.env.AGENTAUS_API_KEY || "";
if (keyFD) fs.closeSync(Number(keyFD));
delete process.env.AGENTAUS_KEY_FD;
delete process.env.AGENTAUS_API_KEY;
export const NODE = process.execPath;
for (const p of [
  path.join(WORKSPACE, ".agentau/home"),
  path.join(WORKSPACE, ".agentau/tmp"),
  WORKSPACE,
  STATE,
  path.join(STATE, "sessions"),
  path.join(STATE, "processes"),
  path.join(STATE, "home"),
])
  fs.mkdirSync(p, { recursive: true, mode: 0o700 });
const tokenFile = path.join(STATE, "gateway-token");
export const GATEWAY_TOKEN = fs.existsSync(tokenFile)
  ? fs.readFileSync(tokenFile, "utf8").trim()
  : crypto.randomBytes(32).toString("hex");
if (!fs.existsSync(tokenFile))
  fs.writeFileSync(tokenFile, GATEWAY_TOKEN, { mode: 0o600 });
export function redact(x) {
  let s = typeof x === "string" ? x : JSON.stringify(x);
  for (const secret of [API_KEY, GATEWAY_TOKEN])
    if (secret) s = s.split(secret).join("[REDACTED]");
  return s;
}
export function atomic(file, value) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
export function within(file, root = WORKSPACE) {
  const abs = path.resolve(root, file || ".");
  let ancestor = abs;
  while (!fs.existsSync(ancestor)) {
    const next = path.dirname(ancestor);
    if (next === ancestor) throw Error("Cannot resolve path");
    ancestor = next;
  }
  const real = fs.realpathSync(ancestor),
    base = fs.realpathSync(root);
  if (
    !(real === base || real.startsWith(base + path.sep)) ||
    !(abs === base || abs.startsWith(base + path.sep))
  )
    throw Error("Path is outside the isolated workspace");
  return abs;
}
export function safeEnv() {
  return {
    PATH: `${path.dirname(NODE)}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: path.join(WORKSPACE, ".agentau/home"),
    TMPDIR: path.join(WORKSPACE, ".agentau/tmp"),
    LANG: "en_US.UTF-8",
    AGENTAUS_BASE_URL: `http://127.0.0.1:${GATEWAY_PORT}/api/gateway`,
    AGENTAUS_API_KEY: GATEWAY_TOKEN,
    AGENTAUS_MODEL: "agentaus.v1",
    ...Object.fromEntries(Object.entries(PROJECT.guestEnvironmentWithoutToken).filter(([key]) => !["PATH", "HOME", "TMPDIR", "LANG", "AGENTAUS_BASE_URL", "AGENTAUS_MODEL", "npm_config_cache"].includes(key))),
    npm_config_cache: path.join(WORKSPACE, ".npm-cache"),
  };
}
