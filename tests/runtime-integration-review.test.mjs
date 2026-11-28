import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { profileFixture } from "./fixtures/profile-fixture.mjs";
const fixture = await profileFixture();
process.env.AGENTAUS_API_KEY = "AUDIT_FAKE_KEY_NO_NETWORK";
const realFetch = globalThis.fetch;
let responses = [];
const response = (message) =>
  new Response(
    JSON.stringify({
      id: "audit-mock-completion",
      model: "agentaus",
      usage: { input_tokens: 1, output_tokens: 1 },
      choices: [
        {
          finish_reason: message.tool_calls?.length ? "tool_calls" : "stop",
          message,
        },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
globalThis.fetch = async (url, options) => {
  assert.equal(url, "https://agentaus.com.au/api/v1/chat/completions");
  const next = responses.shift();
  assert.ok(next, "unexpected model request in isolated mock test");
  return typeof next === "function" ? next(options) : response(next);
};
const runtime = await fixture.import("runtime.mjs");
const { WORKSPACE } = await fixture.import("config.mjs");
const call = (id, name, args) => ({
  id,
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});
const tools = (calls) => ({
  role: "assistant",
  content: null,
  tool_calls: calls,
});
async function until(check) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error("Timed out waiting for fixture runtime");
}

await test("runtime persists tool results and explicit finish using only mock completions", async () => {
  const s = runtime.createSession();
  responses = [
    tools([
      call("write-a", "write_file", {
        path: "fixture.txt",
        content: "AUDIT_GENERATED_FIXTURE",
      }),
    ]),
    tools([
      call("finish-a", "finish_turn", {
        status: "completed_increment",
        summary: "fixture saved",
        artifacts: ["fixture.txt"],
        remaining: [],
      }),
    ]),
  ];
  runtime.start(s, "Write one test fixture and finish");
  await until(
    () => s.status === "idle" && s.events.some((e) => e.type === "completion"),
  );
  assert.equal(
    fs.readFileSync(path.join(WORKSPACE, "fixture.txt"), "utf8"),
    "AUDIT_GENERATED_FIXTURE",
  );
  assert.equal(s.journal["write-a"].status, "completed");
  assert.equal(
    s.messages.filter((m) => m.tool_call_id === "write-a").length,
    1,
  );
  assert.equal(responses.length, 0);
});

await test("Fieldnote runs through the Agent journal with a restricted finish tool", async () => {
  const s = runtime.createSession({ key: "a".repeat(64), deadline: Date.now() + 10000 });
  const question = JSON.stringify({ question: "What is the booking limit?", facts: { limit: "Eight guests" } });
  responses = [
    (options) => {
      const request = JSON.parse(options.body);
      assert.deepEqual(request.tools.map(({ function: tool }) => tool.name), ["finish_turn"]);
      assert.equal(request.messages[1].content, question);
      return response(tools([call("denied", "write_file", {
        path: "forbidden-fieldnote.txt", content: "Unexpected write",
      })]));
    },
    tools([call("finish-fieldnote", "finish_turn", {
      status: "completed_increment", summary: "We can accommodate up to eight guests.",
      artifacts: [], checks: [], remaining: [],
    })]),
  ];
  runtime.start(s, question);
  await until(() => runtime.activeSessionCount() === 0);
  assert.equal(s.events.find(({ type }) => type === "completion").detail.summary,
    "We can accommodate up to eight guests.");
  assert.match(s.events.find(({ type, detail }) => type === "tool_result" && detail.id === "denied").detail.result.error, /tool/i);
  assert.equal(fs.existsSync(path.join(WORKSPACE, "forbidden-fieldnote.txt")), false);
});

await test("verified campaign uses tool-free Agentaus requests and persists local repair", async () => {
  const s = runtime.createSession();
  const { STATE } = await fixture.import("config.mjs");
  const channels = [];
  const reply = (options) => {
    const payload = JSON.parse(options.body);
    assert.deepEqual(payload.tools, []);
    const { channel, facts, feedback } = JSON.parse(payload.messages[1].content);
    channels.push(channel);
    if (channels.length === 4) assert.equal(feedback[0].field, "price");
    return response({ role: "assistant", content: JSON.stringify({
      copy: "Give a small gift for a sheltered balcony.",
      price: facts.price, start: facts.start, end: facts.end,
    }) });
  };
  responses = Array(4).fill(reply);
  runtime.startCampaign(s, { action: "start", inject: true });
  assert.throws(() => runtime.start(s, "Concurrent chat"), /already running/);
  await until(() => runtime.activeSessionCount() === 0);
  assert.equal(s.status, "idle");
  assert.deepEqual(channels, ["instagram", "email", "poster", "poster"]);
  const stored = JSON.parse(fs.readFileSync(path.join(STATE, "sessions", s.id + ".json")));
  assert.equal(stored.campaign.status, "verified");
  assert.equal(stored.campaign.tokens.input, 4);
  assert.match(stored.campaign.final.poster, /AUD 48\.00/);
});

await test("Stop cancels a pending model request without executing a tool", async () => {
  const s = runtime.createSession();
  let requested = false;
  responses = [
    (options) =>
      new Promise((resolve, reject) => {
        requested = true;
        options.signal.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      }),
  ];
  runtime.start(s, "Wait for the fixture model");
  await until(() => requested);
  runtime.stop(s);
  await until(() => s.status === "stopped");
  assert.equal(s.messages.filter((m) => m.role === "tool").length, 0);
  assert.equal(
    fs.existsSync(path.join(WORKSPACE, "forbidden-after-stop.txt")),
    false,
  );
});

await test("manual deterministic compaction locks the session and Stop preserves original context without a summary request", async () => {
  const s = runtime.createSession();
  s.messages = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "fixture message " + i }));
  const before = structuredClone(s.messages);
  responses = [];
  const pending = runtime.startCompact(s);
  assert.equal(s.status, "compacting");
  assert.throws(() => runtime.start(s, "A concurrent task must be rejected"), /already running/);
  runtime.stop(s);
  await pending;
  assert.equal(s.status, "stopped");
  assert.deepEqual(s.messages, before);
  assert.equal(s.usage.requests, 0);
  assert.equal(s.events.some(e => e.type === "compaction"), false);
});

await test("deterministic compaction retains exact human instructions and rejects an oversized request without replacing context", async () => {
  const s = runtime.createSession();
  const human = "The functions now exist. Check the assigned wiring only. No progress-note edits.";
  s.events = [{ id: 1, type: "user", detail: { content: human } }];
  s.messages = [{ role: "user", content: human }, ...Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "complete fixture context " + i }))];
  responses = [];
  await runtime.startCompact(s);
  assert.equal(s.status, "idle");
  assert.equal(s.usage.requests, 0);
  assert.equal(s.usage.input, 0);
  assert.ok(s.messages.some(m => m.role === "user" && m.content === human));
  const compacted = s.events.find(e => e.type === "compaction");
  assert.equal(compacted.detail.mode, "deterministic_controller_records_v1");
  assert.equal(compacted.detail.summaryModelRequestDispatched, false);
  const rejected = runtime.createSession();
  rejected.events = [{id:1,type:"user",detail:{content:human}}];
  rejected.messages = [{role:"user",content:human},...Array.from({length:12},(_,i)=>({role:i%2?"assistant":"user",content:"Retained budget fixture "+i}))];
  rejected.projectRules = [{name:"AGENTS.md",content:"Synthetic bounded rule. ".repeat(15000)}];
  const before = structuredClone(rejected.messages);
  await runtime.startCompact(rejected);
  assert.equal(rejected.status,"error");
  assert.match(rejected.error,/budget|limit|exceed/i);
  assert.deepEqual(rejected.messages,before,"a rejected compaction must preserve the complete original context");
  assert.equal(rejected.usage.requests,0);
  assert.equal(rejected.events.some(e=>e.type==="compaction"),false);
});

globalThis.fetch = realFetch;
fixture.close();
