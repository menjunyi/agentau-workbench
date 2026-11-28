import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
import { profileFixture } from "./fixtures/profile-fixture.mjs";
const socketPaths = new Map();
function request(port, url, body, token) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const headers = { Host: "127.0.0.1:" + port };
    if (data) Object.assign(headers, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) });
    if (token) headers.Authorization = "Bearer " + token;
    const req = http.request({ socketPath: socketPaths.get(port), path: url, method: data ? "POST" : "GET", headers }, (response) => {
      let text = "";
      response.setEncoding("utf8"); response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => { try { resolve({ status: response.statusCode, data: JSON.parse(text) }); } catch (error) { reject(error); } });
    });
    req.on("error", reject); req.end(data);
  });
}
async function waitFor(check, timeout = 5000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { if (await check()) return; } catch {}
    await pause(15);
  }
  throw Error("Timed out waiting for fixture condition");
}
async function fixture({ fieldnote = false } = {}) {
  const scoped = await profileFixture();
  const {root, state, workspace} = scoped;
  const port = scoped.project.controller.uiPort;
  const sockets = {[port]:path.join(root,"ui.sock"),[port+1]:path.join(root,"gw.sock")};
  for(const [number,file] of Object.entries(sockets)) socketPaths.set(Number(number),file);
  const receipt = { screenRecording: false, accessibility: false, requestedScreen: false, requestedAccessibility: false };
  fs.writeFileSync(path.join(state, "permission-window.json"), JSON.stringify({ status: "closed", open: false, receipt }));
  const started = path.join(root, "request-started"), provider = path.join(root, "provider-attempted"), chunks = path.join(root, "chat-wire-chunks");
  const hold = path.join(root, "hold-provider"), aborted = path.join(root, "provider-aborted"), release = path.join(root, "release-provider");
  const runner = path.join(root, "runner.mjs");
  const serverURL = scoped.url("server.mjs");
  fs.writeFileSync(runner, `import fs from 'node:fs';import http from 'node:http';import childProcess from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
const sockets=${JSON.stringify(sockets)};
const original=http.createServer;http.createServer=function(handler){let selectedPort;const server=original.call(http,(req,res)=>{Object.defineProperty(req.socket,'localPort',{value:selectedPort,configurable:true});if(req.method==='POST'&&(req.url==='/api/chat'||req.url==='/api/gateway/chat/completions'))fs.writeFileSync(${JSON.stringify(started)},req.url);return handler(req,res);});const listen=server.listen;server.listen=function(port,...rest){selectedPort=port;if(!sockets[port])throw Error('Unconfigured fixture listener');const callback=rest.find(x=>typeof x==='function');return listen.call(this,sockets[port],callback);};return server;};
const push=http.IncomingMessage.prototype.push;http.IncomingMessage.prototype.push=function(chunk,...rest){if(this.method==='POST'&&this.url==='/api/chat'&&chunk)fs.appendFileSync(${JSON.stringify(chunks)},String(chunk.length)+'\\n');return push.call(this,chunk,...rest);};
childProcess.execFileSync=(program)=>{if(program==='/usr/bin/pgrep'||program==='/bin/ps')throw Error('fixture: no permission process');throw Error('Fixture forbids process launch: '+program);};syncBuiltinESMExports();
globalThis.fetch=async(_url,options)=>{fs.appendFileSync(${JSON.stringify(provider)},'attempt\\n');if(fs.existsSync(${JSON.stringify(hold)})){return await new Promise((_resolve,reject)=>{options.signal.addEventListener('abort',()=>fs.writeFileSync(${JSON.stringify(aborted)},'aborted'),{once:true});const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);reject(Error('Fixture aborted request released'));}},10);});}if (${fieldnote}) return Response.json({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'fieldnote-finish', type: 'function', function: { name: 'finish_turn', arguments: JSON.stringify({ status: 'completed_increment', summary: 'Up to eight guests.', artifacts: [], checks: [], remaining: [] }) } }] } }] });throw Error('Fixture provider blocks every external call');};
await import(${JSON.stringify(serverURL)});`);
  let stderr = "";
  const child = spawn(process.execPath, [runner], {
    env: { ...scoped.environment, ...(process.env.NODE_OPTIONS?{NODE_OPTIONS:process.env.NODE_OPTIONS}:{}), AGENTAUS_API_KEY: "AUDIT_FAKE_KEY_NO_NETWORK",
      ...(fieldnote ? { FIELDNOTE_HARNESS_TOKEN: "fixture-fieldnote-token", FIELDNOTE_HARNESS_PROJECT_ID: scoped.project.profileID } : {}) },
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  try { await waitFor(async () => (await request(port, "/healthz")).status === 200); }
  catch (error) { child.kill("SIGTERM"); throw Error(error.message + ": " + stderr); }
  return {
    root, state, workspace, port, started, provider, receipt, hold, aborted, release, chunks,
    async close() {
      child.kill("SIGTERM");
      if (child.exitCode === null) await new Promise((resolve) => child.once("exit", resolve));
      scoped.close();
    },
  };
}
function partial(port, url, body, token) {
  const text = JSON.stringify(body), split = Math.floor(text.length / 2);
  let req;
  const result = new Promise((resolve, reject) => {
    req = http.request({ socketPath: socketPaths.get(port), path: url, method: "POST", headers: { Host:"127.0.0.1:"+port, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text), ...(token ? { Authorization: "Bearer " + token } : {}) } }, (response) => {
      let content = ""; response.setEncoding("utf8"); response.on("data", (chunk) => { content += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, data: JSON.parse(content) }));
    });
    req.on("error", reject); req.write(text.slice(0, split));
  });
  return { finish: () => req.end(text.slice(split)), abort: () => req.destroy(), result };
}

await test("maintenance rejects a chat whose body finishes after the gate locks", async () => {
  const f = await fixture();
  try {
    const initial = (await request(f.port, "/api/state")).data;
    assert.equal(initial.capabilities.desktop.available, process.platform === "darwin");
    assert.equal(initial.permissionWindow.open, false);
    if (process.platform === "darwin") assert.deepEqual(initial.permissionWindow.receipt, f.receipt);
    else {
      assert.equal(initial.permissionWindow.status, "unavailable");
      assert.equal(initial.permissionWindow.available, false);
      assert.equal(initial.permissionWindow.receipt, undefined);
    }
    const session = initial.sessions[0], before = session.events.length;
    const pending = partial(f.port, "/api/chat", { sessionId: session.id, message: "fixture task must never execute" });
    await waitFor(() => fs.existsSync(f.started));
    const locked = await request(f.port, "/api/maintenance", { enabled: true });
    assert.equal(locked.status, 200);
    pending.finish();
    const rejected = await pending.result;
    assert(rejected.status >= 400 && rejected.status < 500);
    const final = (await request(f.port, "/api/state")).data;
    assert.equal(final.maintenance, true);
    assert.equal(final.sessions.find((entry) => entry.id === session.id).events.length, before);
    assert.equal(fs.existsSync(f.provider), false);
    assert.equal((await request(f.port, "/api/chat", { sessionId: session.id, message: "blocked fixture" })).status, 503);
    assert.equal((await request(f.port, "/api/maintenance", { enabled: false })).status, 200);
    assert.equal((await request(f.port, "/api/session", {})).status, 200);
  } finally { await f.close(); }
});

await test("an incomplete authenticated gateway request prevents maintenance locking and recovers its counter on abort", async () => {
  const f = await fixture();
  try {
    await request(f.port, "/api/state");
    const token = fs.readFileSync(path.join(f.state, "gateway-token"), "utf8").trim();
    const pending = partial(f.port + 1, "/api/gateway/chat/completions", { messages: [{ role: "user", content: "fixture only" }] }, token);
    const aborted = pending.result.catch(() => null);
    await waitFor(async () => (await request(f.port, "/api/state")).data.gatewayRequests === 1);
    assert.equal((await request(f.port, "/api/maintenance", { enabled: true })).status, 400);
    pending.abort(); await aborted;
    await waitFor(async () => (await request(f.port, "/api/state")).data.gatewayRequests === 0);
    assert.equal((await request(f.port, "/api/maintenance", { enabled: true })).status, 200);
    assert.equal(fs.existsSync(f.provider), false);
  } finally { await f.close(); }
});

await test("a stopped session must finish abort cleanup before maintenance can lock", async () => {
  const f = await fixture();
  try {
    fs.writeFileSync(f.hold, "hold fake request until explicitly released");
    const initial = (await request(f.port, "/api/state")).data;
    const id = initial.sessions[0].id;
    assert.equal((await request(f.port, "/api/chat", { sessionId: id, message: "fixture pending model" })).status, 202);
    await waitFor(async () => (await request(f.port, "/api/state")).data.activeSessions === 1);
    assert.equal((await request(f.port, "/api/stop", { sessionId: id })).status, 200);
    await waitFor(() => fs.existsSync(f.aborted));
    const stopping = (await request(f.port, "/api/state")).data;
    assert.equal(stopping.sessions.find((entry) => entry.id === id).status, "stopped");
    assert.equal(stopping.activeSessions, 1);
    assert.equal((await request(f.port, "/api/maintenance", { enabled: true })).status, 400);
    fs.writeFileSync(f.release, "allow fixture finally block");
    await waitFor(async () => (await request(f.port, "/api/state")).data.activeSessions === 0);
    assert.equal((await request(f.port, "/api/maintenance", { enabled: true })).status, 200);
    assert.equal(fs.readFileSync(f.provider, "utf8").trim().split("\n").length, 1);
  } finally { await f.close(); }
});

await test("UTF-8 accented text and emoji split across real Unix HTTP chunks persist as the exact user task", async () => {
  const f = await fixture();
  try {
    const initial = (await request(f.port, "/api/state")).data;
    const id = initial.sessions[0].id, message = "A café note 🧪 remains complete";
    const bytes = Buffer.from(JSON.stringify({ sessionId: id, message }), "utf8");
    const first = bytes.indexOf(Buffer.from("é")) + 1, second = bytes.indexOf(Buffer.from("🧪")) + 2;
    let req;
    const response = new Promise((resolve, reject) => {
      req = http.request({ socketPath: socketPaths.get(f.port), path: "/api/chat", method: "POST", headers: { Host:"127.0.0.1:"+f.port, "Content-Type": "application/json", "Content-Length": bytes.length } }, (reply) => {
        let text = ""; reply.setEncoding("utf8"); reply.on("data", (chunk) => { text += chunk; });
        reply.on("end", () => resolve({ status: reply.statusCode, data: JSON.parse(text) }));
      });
      req.on("error", reject);
    });
    const chunkCount = () => fs.existsSync(f.chunks) ? fs.readFileSync(f.chunks, "utf8").trim().split("\n").length : 0;
    req.write(bytes.subarray(0, first));
    await waitFor(() => chunkCount() >= 1);
    req.write(bytes.subarray(first, second));
    await waitFor(() => chunkCount() >= 2);
    req.end(bytes.subarray(second));
    assert.equal((await response).status, 202);
    const final = (await request(f.port, "/api/state")).data;
    const saved = final.sessions.find((entry) => entry.id === id).events.find((entry) => entry.type === "user").detail.content;
    assert.equal(saved, message);
    assert.equal(saved.includes("\uFFFD"), false);
    assert(chunkCount() >= 3, "the fixture must actually receive separate byte chunks");
  } finally { await f.close(); }
});

await test("Fieldnote jobs are authenticated and repeat submissions reuse the Agent completion", async () => {
  const f = await fixture({ fieldnote: true });
  try {
    const route = "/api/fieldnote/jobs";
    const token = "fixture-fieldnote-token";
    const body = { key: "d".repeat(64), question: "What is the booking limit?", facts: { limit: "Eight guests" } };
    assert.equal((await request(f.port, route, body)).status, 401);
    const accepted = await request(f.port, route, body, token);
    assert.equal(accepted.status, 202);
    const duplicate = await request(f.port, route, body, token);
    assert.equal(duplicate.data.sessionId, accepted.data.sessionId);
    assert.equal((await request(f.port, route, { ...body, question: "What is the price?" }, token)).status, 409);
    const statusRoute = route + "/" + body.key;
    await waitFor(async () => (await request(f.port, statusRoute, undefined, token)).data.status === "completed");
    const { data } = await request(f.port, statusRoute, undefined, token);
    assert.equal(data.reply, "Up to eight guests.");
    assert.equal(fs.readFileSync(f.provider, "utf8").trim(), "attempt");
  } finally {
    await f.close();
  }
});
