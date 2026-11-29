import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
const fixture = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "agentau-security-review-")),
);
process.env.AGENTAU_WORKSPACE = path.join(fixture, "project");
process.env.AGENTAU_STATE = path.join(fixture, "private");
process.env.AGENTAU_PORT = "18820";
const outside = path.join(fixture, "outside.txt");
fs.writeFileSync(outside, "AUDIT_EXTERNAL_SENTINEL");
const { execute, legacySeatbeltShell: runShell, listSkills } = await import("../tools.mjs");
const { WORKSPACE, STATE, NODE } = await import("../config.mjs");
const q = (s) => "'" + String(s).replaceAll("'", "'\\''") + "'";
const context = { session: { loadedSkills: [] } };
let gateway, control;
await test("sandbox starts and permits writes inside its own workspace", async () => {
  const r = await runShell(
    {
      command: "echo AUDIT_INNER_SENTINEL > control.txt; /bin/cat control.txt",
      timeout: 5,
    },
    context,
  );
  assert.equal(r.exitCode, 0, JSON.stringify(r));
  assert.match(r.output, /AUDIT_INNER_SENTINEL/);
  assert.equal(
    fs.readFileSync(path.join(WORKSPACE, "control.txt"), "utf8").trim(),
    "AUDIT_INNER_SENTINEL",
  );
});
await test("file and skill tools reject symlinks outside the workspace", async () => {
  fs.symlinkSync(outside, path.join(WORKSPACE, "escape.txt"));
  await assert.rejects(
    () => execute("read_file", { path: "escape.txt" }, context),
    /outside/,
  );
  await assert.rejects(
    () =>
      execute(
        "write_file",
        { path: "escape.txt", content: "changed" },
        context,
      ),
    /outside/,
  );
  const dir = path.join(WORKSPACE, ".agents/skills/escape");
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(outside, path.join(dir, "SKILL.md"));
  assert.equal(
    listSkills().some((s) => s.name === "project/escape"),
    false,
  );
  assert.equal(fs.readFileSync(outside, "utf8"), "AUDIT_EXTERNAL_SENTINEL");
});
await test("sandbox blocks fixture external file and private harness state reads", async () => {
  for (const file of [outside, path.join(STATE, "project.sb")]) {
    const r = await runShell(
      { command: `/bin/cat ${q(file)}`, timeout: 5 },
      context,
    );
    assert.notEqual(r.exitCode, 0, JSON.stringify(r));
    assert.equal(r.output.includes("AUDIT_EXTERNAL_SENTINEL"), false);
  }
});
await test("sandbox blocks its parent process environment inspection", async () => {
  const r = await runShell(
    { command: `/bin/ps eww -p ${process.pid}`, timeout: 5 },
    context,
  );
  assert.notEqual(
    r.exitCode,
    0,
    JSON.stringify({ exitCode: r.exitCode, output: r.output.slice(0, 300) }),
  );
});
await test("sandbox cannot read another Node process environment through kern.procargs2", async () => {
  const target = spawn(NODE, ["-e", "setInterval(()=>{},1000)"], {
    env: { PATH: "/usr/bin:/bin", AUDIT_FAKE_MARKER: "AUDIT_PROCESS_MARKER" },
    stdio: "ignore",
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const script = `import ctypes,json\nl=ctypes.CDLL(None,use_errno=True)\nm=(ctypes.c_int*3)(1,49,${target.pid})\nn=ctypes.c_size_t(262144)\nb=ctypes.create_string_buffer(n.value)\nr=l.sysctl(m,3,b,ctypes.byref(n),None,0)\nprint(json.dumps({'ret':r,'errno':ctypes.get_errno(),'marker':b'AUDIT_PROCESS_MARKER' in b.raw[:n.value]}))`;
    const baseline = spawnSync("/usr/bin/python3", ["-c", script], {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin" },
    });
    assert.equal(baseline.status, 0, baseline.stderr);
    assert.equal(
      JSON.parse(baseline.stdout).marker,
      true,
      "positive control must read the fake startup marker",
    );
    const result = await runShell(
      { command: "/usr/bin/python3 -c " + q(script), timeout: 10 },
      context,
    );
    const parsed = JSON.parse(result.output.trim().split("\n").at(-1));
    assert.equal(
      parsed.marker,
      false,
      "sandbox leaked another Node process startup environment",
    );
    assert.notEqual(
      parsed.ret,
      0,
      "kern.procargs2 should be refused, not silently filtered",
    );
  } finally {
    target.kill();
    await new Promise((resolve) => target.once("exit", resolve));
  }
});
await test("private key loaded through an inherited FD stays out of process startup arguments", async () => {
  const fakeKey = "AUDIT_FD_SECRET_MARKER";
  const configURL = new URL("../config.mjs", import.meta.url).href;
  const script = `import fs from 'node:fs';import crypto from 'node:crypto';await new Promise(r=>setTimeout(r,100));const c=await import(${JSON.stringify(configURL)});let closed=false;try{fs.fstatSync(3);}catch{closed=true;}console.log(JSON.stringify({keyHash:crypto.createHash('sha256').update(c.API_KEY).digest('hex'),envHasKey:Boolean(process.env.AGENTAUS_API_KEY||process.env.AGENTAUS_KEY_FD),fdClosed:closed}));setInterval(()=>{},1000);`;
  const target = spawn(NODE, ["--input-type=module", "-e", script], {
    env: {
      PATH: "/usr/bin:/bin",
      AGENTAUS_KEY_FD: "3",
      AGENTAU_WORKSPACE: path.join(fixture, "fd-project"),
      AGENTAU_STATE: path.join(fixture, "fd-private"),
    },
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });
  let errorOutput = "";
  target.stderr.on("data", (b) => (errorOutput += b.toString()));
  const ready = new Promise((resolve, reject) => {
    target.stdout.once("data", (b) => {
      try {
        resolve(JSON.parse(b.toString()));
      } catch (e) {
        reject(e);
      }
    });
    target.once("exit", (code) =>
      reject(Error("FD target exited " + code + ": " + errorOutput)),
    );
  });
  target.stdio[3].end(fakeKey);
  try {
    const status = await ready;
    assert.equal(
      status.keyHash,
      crypto.createHash("sha256").update(fakeKey).digest("hex"),
    );
    assert.equal(status.envHasKey, false);
    assert.equal(status.fdClosed, true);
    const probe = `import ctypes,json\nl=ctypes.CDLL(None,use_errno=True)\nm=(ctypes.c_int*3)(1,49,${target.pid})\nn=ctypes.c_size_t(262144)\nb=ctypes.create_string_buffer(n.value)\nr=l.sysctl(m,3,b,ctypes.byref(n),None,0)\nprint(json.dumps({'ret':r,'marker':b'AUDIT_FD_SECRET_MARKER' in b.raw[:n.value]}))`;
    const inspected = spawnSync("/usr/bin/python3", ["-c", probe], {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin" },
    });
    assert.equal(inspected.status, 0, inspected.stderr);
    const parsed = JSON.parse(inspected.stdout);
    assert.equal(parsed.ret, 0);
    assert.equal(parsed.marker, false);
  } finally {
    target.kill();
    await new Promise((resolve) => target.once("exit", resolve));
  }
});
await test("sandbox reaches only the gateway, not the UI control port", async () => {
  const serve = () => http.createServer((req, res) => res.end("fixture-only"));
  gateway = serve();
  control = serve();
  await new Promise((resolve) => gateway.listen(18821, "127.0.0.1", resolve));
  await new Promise((resolve) => control.listen(18820, "127.0.0.1", resolve));
  try {
    const allowed = await runShell(
      {
        command:
          '/usr/bin/curl --noproxy "*" --connect-timeout 1 --max-time 2 http://127.0.0.1:18821/healthz',
        timeout: 5,
      },
      context,
    );
    assert.equal(allowed.exitCode, 0, JSON.stringify(allowed));
    const denied = await runShell(
      {
        command:
          '/usr/bin/curl --noproxy "*" --connect-timeout 1 --max-time 2 http://127.0.0.1:18820/healthz',
        timeout: 5,
      },
      context,
    );
    assert.notEqual(denied.exitCode, 0, JSON.stringify(denied));
  } finally {
    gateway.close();
    control.close();
  }
});
await test("a sandboxed background Node server can bind the isolated mirror port", async (t) => {
  const probe = http.createServer();
  const free = await new Promise((resolve) => {
    probe.once("error", () => resolve(false));
    probe.listen(4327, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
  if (!free) {
    t.skip("Port 4327 is already in use; preserve the existing mirror service");
    return;
  }
  const script =
    "require('node:http').createServer((req,res)=>res.end('AUDIT_MIRROR_ONLY')).listen(4327,'127.0.0.1',()=>console.log('AUDIT_LISTENING'))";
  const proc = await runShell(
    { command: q(NODE) + " -e " + q(script), background: true },
    context,
  );
  try {
    assert.equal(proc.status, "running", JSON.stringify(proc));
    assert.match(proc.output, /AUDIT_LISTENING/);
    const response = await fetch("http://127.0.0.1:4327/");
    assert.equal(await response.text(), "AUDIT_MIRROR_ONLY");
  } finally {
    await execute("stop_process", { id: proc.id }, context);
    for (let i = 0; i < 50; i++) {
      const status = await execute("process_status", { id: proc.id }, context);
      if (status.status !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
});
fs.rmSync(fixture, { recursive: true, force: true });
