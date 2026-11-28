import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {spawn,spawnSync} from "node:child_process";
import { profileFixture } from "./fixtures/profile-fixture.mjs";
const fixture = await profileFixture();
delete process.env.AGENTAUS_KEY_FD;
process.env.AGENTAUS_API_KEY = "SYNTHETIC_SECURITY_KEY";
const outside=path.join(fixture.root,"outside.txt");fs.writeFileSync(outside,"AUDIT_EXTERNAL_SENTINEL");
const {execute,listSkills}=await fixture.import("tools.mjs");
const {WORKSPACE,STATE,NODE}=await fixture.import("config.mjs");
const context={session:{loadedSkills:[]}};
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
await test("file writes use a fresh non-symlink temporary path",async()=>{
 fs.symlinkSync(outside,path.join(WORKSPACE,"new.txt.agentau.tmp"));
 await execute("write_file",{path:"new.txt",content:"AUDIT_SAVED"},context);
 assert.equal(fs.readFileSync(path.join(WORKSPACE,"new.txt"),"utf8"),"AUDIT_SAVED");
 assert.equal(fs.readFileSync(outside,"utf8"),"AUDIT_EXTERNAL_SENTINEL");
});
await test("process status does not trust a persisted arbitrary log path",async()=>{
 const id=crypto.randomUUID();fs.writeFileSync(path.join(STATE,"processes",id+".json"),JSON.stringify({id,status:"exited",logFile:outside}));
 const r=await execute("process_status",{id},context);
 assert.equal(r.output.includes("AUDIT_EXTERNAL_SENTINEL"),false);
});
await test("private key loaded through an inherited FD stays out of process startup arguments", async () => {
  const fakeKey = "AUDIT_FD_SECRET_MARKER";
  const fdFixture = await profileFixture();
  const configURL = fdFixture.url("config.mjs");
  const script = `import fs from 'node:fs';import crypto from 'node:crypto';await new Promise(r=>setTimeout(r,100));const c=await import(${JSON.stringify(configURL)});let closed=false;try{fs.fstatSync(3);}catch{closed=true;}console.log(JSON.stringify({keyHash:crypto.createHash('sha256').update(c.API_KEY).digest('hex'),envHasKey:Boolean(process.env.AGENTAUS_API_KEY||process.env.AGENTAUS_KEY_FD),fdClosed:closed}));setInterval(()=>{},1000);`;
  const target = spawn(NODE, ["--input-type=module", "-e", script], {
    env: {
      ...fdFixture.environment,
      AGENTAUS_KEY_FD: "3",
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
    if (process.platform === "linux") {
      const command = fs.readFileSync(`/proc/${target.pid}/cmdline`);
      const environment = fs.readFileSync(`/proc/${target.pid}/environ`);
      assert(command.includes(Buffer.from("--input-type=module\0")), "inspect the actual child command line");
      assert(environment.includes(Buffer.from("AGENTAUS_KEY_FD=3\0")), "inspect the child's initial FD-only environment");
      assert.equal(command.includes(Buffer.from(fakeKey)), false);
      assert.equal(environment.includes(Buffer.from(fakeKey)), false);
      assert.equal(environment.includes(Buffer.from("AGENTAUS_API_KEY=")), false);
    } else if (process.platform === "darwin") {
      const probe = `import ctypes,json\nl=ctypes.CDLL(None,use_errno=True)\nm=(ctypes.c_int*3)(1,49,${target.pid})\nn=ctypes.c_size_t(262144)\nb=ctypes.create_string_buffer(n.value)\nr=l.sysctl(m,3,b,ctypes.byref(n),None,0)\nprint(json.dumps({'ret':r,'marker':b'AUDIT_FD_SECRET_MARKER' in b.raw[:n.value]}))`;
      const inspected = spawnSync("/usr/bin/python3", ["-c", probe], {
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin" },
      });
      assert.equal(inspected.status, 0, inspected.stderr);
      const parsed = JSON.parse(inspected.stdout);
      assert.equal(parsed.ret, 0);
      assert.equal(parsed.marker, false);
    } else throw Error("Startup process inspection requires the supported macOS or Linux controller host");
  } finally {
    target.kill();
    if (target.exitCode === null) await new Promise((resolve) => target.once("exit", resolve));
    fdFixture.close();
  }
});
fixture.close();
