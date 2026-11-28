import test from "node:test";
import assert from "node:assert/strict";
import {
  validateCall,
  reconcilePending,
  trimForSummary,
} from "../recovery.mjs";
const schemas = [
  {
    type: "function",
    function: {
      name: "write_file",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, content: { type: "string" } },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "shell",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string" },
          timeout: { type: "integer" },
          background: { type: "boolean" },
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
  },
];
const call = (id, args = { path: "a.txt", content: "fixture" }) => ({
  id,
  type: "function",
  function: { name: "write_file", arguments: JSON.stringify(args) },
});
const assistant = (calls) => ({
  role: "assistant",
  content: null,
  tool_calls: calls,
});
const user = (content) => ({ role: "user", content });
const tool = (id, result) => ({
  role: "tool",
  tool_call_id: id,
  content: JSON.stringify(result),
});

test("validateCall checks required fields and complete schema before execution", () => {
  const valid = validateCall(call("a"), schemas);
  assert.equal(valid.name, "write_file");
  assert.deepEqual(valid.args, { path: "a.txt", content: "fixture" });
  assert.equal(valid.hash, validateCall(call("different-id"), schemas).hash);
  assert.notEqual(
    valid.hash,
    validateCall(call("a", { path: "a.txt", content: "changed" }), schemas)
      .hash,
  );
  for (const invalid of [
    { ...call("a"), id: "" },
    { ...call("a"), function: { name: "not-offered", arguments: "{}" } },
    { ...call("a"), function: { name: "write_file", arguments: '{"path":' } },
    call("a", { path: "a.txt" }),
    call("a", { path: "a.txt", content: 12 }),
    call("a", { path: "a.txt", content: "x", unexpected: true }),
    {
      id: "a",
      type: "function",
      function: {
        name: "shell",
        arguments: '{"command":"echo fixture","timeout":"2"}',
      },
    },
  ])
    assert.throws(
      () => validateCall(invalid, schemas),
      JSON.stringify(invalid),
    );
});

test("completed journal results reconcile pending calls before a later user prompt", () => {
  const a = call("a"),
    b = call("b", { path: "b.txt", content: "b" });
  const messages = [
    user("build fixture"),
    assistant([a, b]),
    tool("a", { saved: "a.txt" }),
    user("continue"),
  ];
  const before = structuredClone(messages);
  const next = reconcilePending(messages, {
    b: {
      hash: validateCall(b, schemas).hash,
      status: "completed",
      result: { saved: "b.txt" },
    },
  });
  assert.deepEqual(
    messages,
    before,
    "recovery must not mutate the persisted input array",
  );
  assert.deepEqual(
    next.map((m) => m.role),
    ["user", "assistant", "tool", "tool", "user"],
  );
  const recovered = next.find(
    (m) => m.role === "tool" && m.tool_call_id === "b",
  );
  assert.deepEqual(JSON.parse(recovered.content), { saved: "b.txt" });
  assert.equal(next.filter((m) => m.tool_call_id === "a").length, 1);
});

test("uncertain effects and unstarted calls get explicit recovery results without replay", () => {
  const a = call("a"),
    b = call("b", { path: "b.txt", content: "b" });
  const messages = [user("build fixture"), assistant([a, b])];
  const next = reconcilePending(messages, {
    a: { hash: validateCall(a, schemas).hash, status: "started" },
  });
  assert.equal(
    JSON.parse(next.find((m) => m.tool_call_id === "a").content)
      .uncertainNeedsInspection,
    true,
  );
  assert.equal(
    JSON.parse(next.find((m) => m.tool_call_id === "b").content)
      .cancelledBeforeExecution,
    true,
  );
  assert.equal(next.filter((m) => m.role === "tool").length, 2);
  assert.deepEqual(
    reconcilePending(next, {}),
    next,
    "recovery itself must be idempotent",
  );
});

test("compaction keeps every assistant tool group and its results on one side", () => {
  const messages = [
    user("first"),
    assistant([call("a"), call("b")]),
    tool("a", { ok: true }),
    tool("b", { ok: true }),
    { role: "assistant", content: "first done" },
    user("second"),
    assistant([call("c")]),
    tool("c", { ok: true }),
    { role: "assistant", content: "second done" },
    user("third"),
  ];
  const result = trimForSummary(messages, 3);
  assert.deepEqual([...result.old, ...result.recent], messages);
  assert.ok(result.recent.length >= 3);
  for (const part of [result.old, result.recent]) {
    const ids = new Set(
      part.flatMap((m) => m.tool_calls || []).map((c) => c.id),
    );
    for (const m of part)
      if (m.role === "tool")
        assert.ok(
          ids.has(m.tool_call_id),
          "orphan tool result after summary split: " + m.tool_call_id,
        );
    for (const id of ids)
      assert.equal(
        part.filter((m) => m.role === "tool" && m.tool_call_id === id).length,
        1,
        "tool group split: " + id,
      );
  }
});
