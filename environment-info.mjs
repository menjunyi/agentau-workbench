import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { assertProjectContract, markerProbeSource } from "./job-protocol.mjs";

const execFileAsync = promisify(execFile);
export const COMMANDS = Object.freeze(["node", "npm", "git", "python3", "pdftotext", "pdfinfo", "pdftoppm", "ffmpeg", "ffprobe", "zip", "unzip", "fc-match"]);
export const PYTHON_MODULES = Object.freeze(["docx", "pypdf", "PIL", "reportlab"]);
const quote = (s) => "'" + String(s).replaceAll("'", "'\\''") + "'";
const safeString = (value, max = 160) => typeof value === "string" && !/[\x00-\x1f\x7f]/.test(value) && value.length <= max ? value : null;
function approvedExecutable(value) {
  return typeof value === "string" && value.length < 200 && /^(?:\/usr\/bin|\/usr\/local\/bin|\/bin)\/[a-zA-Z0-9_.+-]+$/.test(value) ? value : null;
}
function absolute(value, label) {
  if (typeof value !== "string" || !path.isAbsolute(value) || /[\x00-\x1f\x7f]/.test(value)) throw Error("Invalid fixed " + label);
  return path.normalize(value);
}
export function probeScript(project) {
  assertProjectContract(project);
  return markerProbeSource(project) + `\nimport importlib.util,platform,shutil\np=${JSON.stringify(project.driver.guestWorkspace)}\ntry: ready=verify_marker()\nexcept (OSError,ValueError,RuntimeError): ready=False\nr={'uid':os.getuid(),'isolationReady':ready,'platform':platform.system(),'release':platform.release(),'architecture':platform.machine(),'workspaceReal':os.path.realpath(p),'workspaceExists':os.path.isdir(p),'workspaceWritable':os.access(p,os.W_OK),'commands':{k:shutil.which(k) for k in ${JSON.stringify(COMMANDS)}},'pythonModules':{k:importlib.util.find_spec(k) is not None for k in ${JSON.stringify(PYTHON_MODULES)}}}\nprint(json.dumps(r,ensure_ascii=True))`;
}
export function describeEnvironment(raw, options) {
  const project = assertProjectContract(options.project);
  const workspace = project.controller.workspace;
  const inputs = project.controller.referenceRoot;
  const runtimeData = project.driver.runtimeData;
  if (!raw || typeof raw !== "object" || raw.uid !== 501 || raw.isolationReady !== true || raw.platform !== "Linux" || raw.workspaceReal !== workspace || raw.workspaceExists !== true) throw Error("The fixed dedicated-VM environment could not be verified");
  return {
    observedAt: new Date().toISOString(),
    runner: "dedicated_linux_vm_no_host_fallback", bindingSHA256: project.bindingSHA256, driverContractSHA256: project.driver.contractSHA256,
    shell: { cwd: workspace, home: "/home/agentau", uid: 501, platform: "Linux", architecture: safeString(raw.architecture), release: safeString(raw.release), workspaceWritable: raw.workspaceWritable === true },
    isolationPolicy: { sudo: "disabled_by_provisioning", externalNetwork: "blocked_by_provisioning", evidence: "configured_boundary_not_retested_by_this_inventory_probe", foreground: project.driver.enforcement.foreground, background: project.driver.enforcement.background, signal: "separate_per_job_Landlock_scope", temporaryHTTP: "Use isolated data and a temporary pathname Unix socket, with fixed application Host/Origin as required. Temporary TCP ports are blocked. Use preview_status for owned live health/root GET status.", ipcLimitation: "Pathname Unix IPC proxies are not fully isolated by Landlock ABI8" },
    fileTools: {
      workspace, readOnlyInputs: inputs, inputsAccess: "file_tools_only_not_a_guest_mount",
      workspaceAccess: { location: "HOST FILE TOOLS AND GUEST SHELL", hostPath: workspace, guestPath: project.driver.guestWorkspace, codeSynchronized: true },
      referenceAccess: {
        configured: inputs !== null, location: "HOST/TOOL-ONLY", root: inputs, index: project.controller.referenceIndex,
        readOnly: true, guestMounted: false, guestShellAccessible: false,
        readTools: ["read_file", "read_lines"], searchTool: { name: "search_files", scope: "requirements" },
        guidance: inputs === null ? "No owner reference package is configured. Do not invent a reference path." : "Use read_file/read_lines with the configured reference path. Use search_files with scope=requirements to find owner inputs. Do not use guest shell ls or cd for reference paths; they are not mounted in the VM.",
      },
    },
    aiGateway: {
      baseURLEnvironmentVariable: "AGENTAUS_BASE_URL",
      baseURL: project.guestEnvironmentWithoutToken.AGENTAUS_BASE_URL,
      chatCompletions: { method: "POST", url: project.guestEnvironmentWithoutToken.AGENTAUS_BASE_URL + "/chat/completions" },
      authorization: { scheme: "Bearer", credentialEnvironmentVariable: "AGENTAUS_API_KEY", credentialKind: "project_scoped_local_gateway_token", credentialValuesReturned: false, realProviderKeyExposed: false },
      usage: "Use the full chatCompletions.url for POST requests. AGENTAUS_BASE_URL is the local gateway base prefix. Read the local project token from the named environment variable; never print or persist its value.",
    },
    skills: {
      supportedProjectRoots: [
        { directory: path.join(workspace, ".agents/skills"), skillFile: "<name>/SKILL.md", loadName: "project/<name>", preferred: true },
        { directory: path.join(workspace, ".claude/skills"), skillFile: "<name>/SKILL.md", loadName: "claude/<name>", preferred: false },
      ],
      unsupportedWorkspaceRoot: path.join(workspace, "skills"),
      builtIn: { directoryRelativeToCore: "skills", access: "read_only", loadName: "<name> returned by list_skills" },
      discovery: { tool: "list_skills", resultType: "array", refreshAfterCreation: true },
      loading: { tool: "load_skill", name: "exact returned name", receipt: "session.loadedSkills" },
      creationGuidance: "Create <name>/SKILL.md under the preferred .agents/skills directory, then call list_skills and load_skill with the returned project/<name>. The .claude/skills directory uses claude/<name>. Workspace skills/ is not discovered; built-in core skills are read-only.",
    },
    runtimeData: { directory: runtimeData, authority: "guest_persistent_not_code_synced", location: "GUEST-ONLY", guestPath: runtimeData, hostFileToolPath: null },
    codeSync: { hostWorkspace: workspace, guestWorkspace: workspace, beforeShell: true, afterShell: true, binaryFiles: true, excluded: project.driver.codeSync.excludes, guidance: "Generate export/fixture binaries in a foreground shell call under the workspace and wait for its successful completion before selecting the identical host path. Background writes after the call returns are not continuously synchronized. Runtime databases never synchronize to the host." },
    commands: Object.fromEntries(COMMANDS.map((name) => { const p = approvedExecutable(raw.commands?.[name]); return [name, { discoverable: !!p, path: p }]; })),
    pythonModules: Object.fromEntries(PYTHON_MODULES.map((name) => [name, { discoverable: raw.pythonModules?.[name] === true, note: "Discovery only; not an import or document-compatibility test" }])),
    limits: ["This is a fixed-path, allowlisted discovery snapshot; no environment-variable values, credentials, home-file contents or application data are returned.", "Installed tools do not establish PDF font/CMap support or successful extraction/rendering. Check actual results.", "Do not use find / or probe unrelated directories to rediscover these paths; report any specific missing dependency for controlled provisioning."],
  };
}
export async function queryEnvironment(options, { signal, run = execFileAsync } = {}) {
  // Never return an execFile error, command, stdout, stderr or JSON parser snippet.
  // Only this closed set of stages is surfaced; errors carry no original cause.
  let stage = "configuration";
  try {
    const config = absolute(options.sshConfig, "SSH config");
    const project = assertProjectContract(options.project);
    const source = probeScript(project);
    const command = "/usr/bin/env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/home/agentau LANG=C.UTF-8 /usr/bin/python3 -I -c " + quote(source);
    stage = "ssh";
    const { stdout } = await run("/usr/bin/ssh", ["-F", config, "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", project.driver.sshAlias, command], { signal, timeout: 10000, maxBuffer: 32768, encoding: "utf8", env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: os.homedir(), LANG: "en_US.UTF-8" } });
    stage = "response";
    if (typeof stdout !== "string" || Buffer.byteLength(stdout) > 32768) throw Error();
    const raw = JSON.parse(stdout);
    stage = "identity";
    return describeEnvironment(raw, options);
  } catch {
    if (signal?.aborted) throw new DOMException("Dedicated-VM environment query cancelled", "AbortError");
    const error = new Error("The fixed dedicated-VM inventory is unavailable; no host fallback or installation was attempted");
    error.code = "ENVIRONMENT_UNAVAILABLE";
    error.stage = stage;
    throw error;
  }
}
