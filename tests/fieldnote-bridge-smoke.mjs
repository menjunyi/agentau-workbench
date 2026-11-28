import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { profileFixture } from "./fixtures/profile-fixture.mjs";

const fieldnote = process.argv[2];
if (!fieldnote || !path.isAbsolute(fieldnote))
  throw Error("Pass the absolute path to the Fieldnote source checkout.");

async function availablePorts() {
  const listeners = Array.from({ length: 4 }, () => net.createServer());
  try {
    await Promise.all(listeners.map(async (listener) => {
      listener.listen(0, "127.0.0.1");
      await once(listener, "listening");
    }));
    return listeners.map((listener) => listener.address().port);
  } finally {
    await Promise.all(listeners.map((listener) => new Promise((resolve) => listener.close(resolve))));
  }
}

const [harnessPort, gatewayPort, previewPort, fieldnotePort] = await availablePorts();
const fixture = await profileFixture({
  ports: { uiHost: harnessPort, gatewayHost: gatewayPort, previewHost: previewPort },
});
const harnessOrigin = "http://127.0.0.1:" + harnessPort;
const fieldnoteOrigin = "http://127.0.0.1:" + fieldnotePort;
const attempts = path.join(fixture.root, "provider-attempts.log");
const children = [];

function launch(command, args, env) {
  const child = spawn(command, args, { env, cwd: fixture.root, stdio: ["ignore", "pipe", "pipe"] });
  const started = { child, output: "", wait: once(child, "exit") };
  started.wait.catch(() => {});
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding("utf8").on("data", (chunk) => { started.output += chunk; });
  children.push(started);
  return started;
}

async function ready(process, url) {
  for (let count = 0; count < 150; count++) {
    if (process.child.exitCode !== null || process.child.signalCode !== null) break;
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return;
    } catch {}
    await delay(30);
  }
  throw Error("Service did not become ready at " + url + "\n" + process.output);
}

try {
  const harness = launch(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { appendFile } from "node:fs/promises";
    import { setTimeout as delay } from "node:timers/promises";
    globalThis.fetch = async (_url, options) => {
      const request = JSON.parse(options.body);
      assert.deepEqual(request.tools.map(({ function: tool }) => tool.name), ["finish_turn"]);
      const { question, facts } = JSON.parse(request.messages[1].content);
      assert.equal(question, "What is the booking limit?");
      assert.deepEqual(facts, { limit: "Eight guests" });
      await appendFile(${JSON.stringify(attempts)}, "attempt\\n");
      await delay(1000, undefined, { signal: options.signal });
      return Response.json({ choices: [{ finish_reason: "tool_calls", message: {
        role: "assistant", content: null, tool_calls: [{
          id: "fixture-finish", type: "function", function: { name: "finish_turn",
            arguments: JSON.stringify({ status: "completed_increment",
              summary: "We can accommodate up to eight guests.", artifacts: [], remaining: [] }) },
        }],
      } }] });
    };
    await import(${JSON.stringify(fixture.url("server.mjs"))});
  `], {
    ...fixture.environment, AGENTAUS_API_KEY: "fixture-provider-key",
    FIELDNOTE_HARNESS_PROJECT_ID: fixture.project.profileID, FIELDNOTE_HARNESS_TOKEN: "fixture-harness-token",
  });
  await ready(harness, harnessOrigin + "/healthz");

  const web = launch(process.execPath, ["-e", `
    const { createApp } = require(${JSON.stringify(path.join(fieldnote, "app/server.js"))});
    const { server, store } = createApp({ noListen: true });
    const user = store.createUser({ email: "fixture@example.invalid", passwordHash: "fixture", name: "Fixture owner" });
    const business = store.createBusiness({ ownerId: user.id, name: "Fixture business" });
    store.setFact(business.id, "limit", { value: "Eight guests", confirmed: true });
    store.setFact(business.id, "internal_note", { value: "Private draft", confirmed: false });
    server.listen(${fieldnotePort}, "127.0.0.1");
  `], {
    PATH: process.env.PATH,
    FIELDNOTE_DATA_DIR: path.join(fixture.root, "fieldnote-data"),
    FIELDNOTE_ALLOWED_HOSTS: "127.0.0.1:" + fieldnotePort,
    FIELDNOTE_ALLOWED_ORIGINS: fieldnoteOrigin,
    FIELDNOTE_TELEGRAM_CHAT_ID: "-123", FIELDNOTE_TELEGRAM_BUSINESS_ID: "b1",
    FIELDNOTE_TELEGRAM_BRIDGE_TOKEN: "fixture-bridge-token",
    FIELDNOTE_HARNESS_ORIGIN: harnessOrigin, FIELDNOTE_HARNESS_TOKEN: "fixture-harness-token",
  });
  await ready(web, fieldnoteOrigin + "/");

  const botSource = String.raw`
import json
import sys
import time

sys.path.insert(0, sys.argv[1])
import bot
bot.FIELDNOTE_ORIGIN = sys.argv[2]
state_dir = sys.argv[3]
bridge = ("-123", "fixture-bridge-token")
sent = []
def telegram(method, payload):
    sent.append((method, payload))
    return {"message_id": 55}

queue = bot.FieldnoteQueue(state_dir, bridge)
message = {"chat": {"id": -123, "type": "group"}, "message_id": 54,
           "text": "/ask@FixtureBot What is the booking limit?",
           "entities": [{"type": "bot_command", "offset": 0, "length": 15}]}
for _ in range(2):
    bot.handle_message(message, "FixtureBot", "", telegram, queue=queue)
queue.tick(telegram)
assert sent == [], sent
queue.db.close()
queue = bot.FieldnoteQueue(state_dir, bridge)
for _ in range(40):
    queue.tick(telegram)
    if sent:
        break
    time.sleep(0.1)
queue.tick(telegram)
assert sent == [("sendMessage", {"chat_id": -123, "reply_parameters": {"message_id": 54},
    "text": "We can accommodate up to eight guests."})], sent
row = queue.db.execute("SELECT job_id, reply_id, phase FROM jobs").fetchone()
assert row[1:] == (55, "delivered"), row
print(json.dumps({"jobId": row[0], "originalMessageId": 54, "replyId": row[1]}))
`;
  const bot = launch("python3", ["-B", "-c", botSource, path.join(fieldnote, "telegram-agentaus"),
    fieldnoteOrigin, path.join(fixture.root, "bot-state")], { PATH: process.env.PATH });
  const [exit] = await bot.wait;
  assert.equal(exit, 0, bot.output);
  const receipt = JSON.parse(bot.output.trim().split("\n").at(-1));
  const response = await fetch(harnessOrigin + "/api/fieldnote/jobs/" + receipt.jobId, {
    headers: { Authorization: "Bearer fixture-harness-token" },
  });
  assert.ok(response.ok);
  const job = await response.json();
  assert.equal(job.status, "completed");
  assert.equal(await fs.readFile(attempts, "utf8"), "attempt\n");
  const saved = JSON.parse(await fs.readFile(path.join(fixture.state, "sessions", job.sessionId + ".json"), "utf8"));
  assert.ok(saved.events.some(({ type, detail }) => type === "completion" && detail.summary === job.reply));
  assert.ok(web.output.includes(receipt.jobId) && web.output.includes(job.sessionId));
  console.log(JSON.stringify({ ...receipt, harnessSessionId: job.sessionId, status: job.status,
    provider: "simulated", telegram: "simulated" }));
  harness.child.kill("SIGTERM");
  await harness.wait;
  const outage = launch("python3", ["-B", "-c", String.raw`
import sys
sys.path.insert(0, sys.argv[1])
import bot
bot.FIELDNOTE_ORIGIN = sys.argv[2]
queue = bot.FieldnoteQueue(sys.argv[3], ("-123", "fixture-bridge-token"))
queue.enqueue({"chat": {"id": -123}, "message_id": 56}, "What is the booking limit?")
with queue.db:
    queue.db.execute("UPDATE jobs SET started = started - 21 WHERE message_id = 56")
sent = []
def telegram(method, payload):
    sent.append((method, payload))
    return {"message_id": 57}
queue.tick(telegram)
queue.tick(telegram)
assert sent == [("sendMessage", {"chat_id": -123, "reply_parameters": {"message_id": 56},
    "text": "Fieldnote could not run this request through Harness."})], sent
`, path.join(fieldnote, "telegram-agentaus"), fieldnoteOrigin, path.join(fixture.root, "bot-state")],
  { PATH: process.env.PATH });
  assert.equal((await outage.wait)[0], 0, outage.output);
  console.log(JSON.stringify({ originalMessageId: 56, replyId: 57, status: "harness_unavailable",
    telegram: "simulated" }));
} finally {
  for (const { child, wait } of children) {
    if (child.exitCode === null && child.signalCode === null && child.pid) child.kill("SIGTERM");
    await wait.catch(() => {});
  }
  fixture.close();
}
