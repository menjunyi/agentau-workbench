import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadProjectProfile, renderProjectProfile } from "../project-profile.mjs";
import { renderProvisionScript } from "../project-provision.mjs";
import { resolveLima } from "../host-platform.mjs";

const directory = path.dirname(fileURLToPath(import.meta.url));
let instance;
let instanceDirectory;
const canonical = path.join(directory, "vm-agentau.yaml");
const environment = {
  HOME: os.homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8",
};

export function renderConfig(template, script) {
  const reference = "    file: vm-provision.sh";
  if (template.split(reference).length !== 2)
    throw Error("Expected exactly one canonical provision-file reference");
  if (!script.startsWith("#!/bin/bash\n"))
    throw Error("Unexpected root provision script");
  return template.replace(reference, "    script: |\n" + script.trimEnd().split("\n").map((line) => "      " + line).join("\n"));
}

export function requireStopped(record, expectedDirectory, expectedInstance = path.basename(expectedDirectory)) {
  if (!record || record.name !== expectedInstance || record.status !== "Stopped")
    throw Error("The selected VM must already be Stopped. This tool never stops a running application.");
  if (path.resolve(record.dir) !== path.resolve(expectedDirectory))
    throw Error("Unexpected VM instance directory");
}

function run(args, options = {}) {
  const lima = resolveLima();
  return execFileSync(lima, args, { env: { ...environment, PATH: path.dirname(lima) + ":" + environment.PATH }, encoding: "utf8", timeout: 30000, ...options });
}
function record() {
  return run(["list", "--json"]).trim().split("\n").map((line) => JSON.parse(line)).find((entry) => entry.name === instance);
}
function hash(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

export function main(command = "plan", profileFile = process.env.AGENTAU_PROFILE) {
  if (!profileFile) throw Error("Select an owner-only project profile before VM maintenance");
  const loaded = loadProjectProfile(profileFile);
  const project = renderProjectProfile(loaded.profile);
  instance = project.driver.instance;
  instanceDirectory = path.join(os.homedir(), ".lima", instance);
  const provision = renderProvisionScript(loaded.profile, fs.readFileSync(path.join(directory, "vm-provision.sh"), "utf8"), fs.readFileSync(path.join(directory, "provision-paths.py"), "utf8"));
  const current = record();
  if (command === "plan") {
    console.log(JSON.stringify({
      instance, status: current?.status ?? "Missing", changesApplied: false,
      resources: "2 CPUs / 2 GiB RAM / 20 GiB sparse disk",
      source: canonical, bindingSHA256: project.bindingSHA256, provisionSHA256: hash(provision),
      packages: ["git", "python3", "ffmpeg", "poppler-utils", "unzip", "zip", "fontconfig", "fonts-noto-cjk", "python3-docx", "python3-pypdf", "python3-pil", "python3-reportlab"],
      maintenance: "Coordinate idle, stop only this VM, stage, start, verify, restore owned tunnel and application.",
      network: "UID 501 stays offline. UID 0 DNS/HTTP(S) whitelist expires after 15 minutes and has an independent rollback timer.",
    }, null, 2));
    return;
  }
  if (command === "verify") {
    if (current?.name !== instance || current.status !== "Running") throw Error("The selected VM is not running");
    const script = fs.readFileSync(path.join(directory, "vm-local-tools-smoke.py"), "utf8");
    console.log(run(["shell", instance, "--", "python3", "-"], { input: script, timeout: 120000 }).trim());
    return;
  }
  if (command !== "stage") throw Error("Usage: node vm-maintenance.mjs [plan|stage|verify] OWNER_PROFILE");
  requireStopped(current, instanceDirectory);
  if (fs.realpathSync(instanceDirectory) !== instanceDirectory)
    throw Error("The VM directory must not be a symlink");
  const target = path.join(instanceDirectory, "lima.yaml");
  if (!fs.lstatSync(target).isFile() || fs.lstatSync(target).isSymbolicLink())
    throw Error("The installed VM configuration must be a regular file");
  const content = renderConfig(fs.readFileSync(canonical, "utf8"), provision);
  const suffix = new Date().toISOString().replaceAll(":", "-") + "-" + crypto.randomBytes(4).toString("hex");
  const temporary = path.join(instanceDirectory, "lima.yaml.stage-" + suffix + ".yaml");
  const backup = path.join(instanceDirectory, "lima.yaml.before-local-tools-" + suffix);
  try {
    fs.writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
    run(["validate", temporary]);
    requireStopped(record(), instanceDirectory);
    fs.writeFileSync(backup, fs.readFileSync(target), { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, target);
    console.log(JSON.stringify({ instance, staged: true, started: false, backup, configSHA256: hash(content) }, null, 2));
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv[2], process.argv[3]); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
