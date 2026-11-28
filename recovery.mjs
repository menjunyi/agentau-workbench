import crypto from "node:crypto";
export function validateCall(call, schemas) {
  if (!call || typeof call.id !== "string" || !call.id || call.id.length > 256)
    throw Error("Tool call requires a valid ID");
  if (call.type !== undefined && call.type !== "function")
    throw Error("Unsupported tool call type");
  const name = call.function?.name,
    raw = call.function?.arguments;
  if (typeof name !== "string" || typeof raw !== "string")
    throw Error("Tool call name and JSON arguments must be strings");
  const schema = schemas.find((x) => x.function.name === name)?.function
    .parameters;
  if (!schema) throw Error("Unsupported tool " + name);
  const args = JSON.parse(raw);
  if (!args || Array.isArray(args) || typeof args !== "object")
    throw Error("Tool arguments must be an object");
  for (const required of schema.required || [])
    if (!(required in args)) throw Error(`Missing tool argument: ${required}`);
  for (const [key, value] of Object.entries(args)) {
    const field = schema.properties[key];
    if (!field) throw Error(`Unknown tool argument: ${key}`);
    if (field.type === "integer" && !Number.isSafeInteger(value))
      throw Error(`${key} must be an integer`);
    if (field.type === "string" && typeof value !== "string")
      throw Error(`${key} must be a string`);
    if (field.type === "boolean" && typeof value !== "boolean")
      throw Error(`${key} must be a boolean`);
    if (
      field.type === "array" &&
      (!Array.isArray(value) ||
        value.some((x) => typeof x !== field.items.type))
    )
      throw Error(`${key} must be an array of ${field.items.type}`);
    if (field.enum && !field.enum.includes(value))
      throw Error(`${key} has an unsupported value`);
  }
  const hash = crypto
    .createHash("sha256")
    .update(JSON.stringify({ name, args }))
    .digest("hex");
  return { name, args, hash };
}
export function reconcilePending(messages, journal = {}) {
  const out = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    out.push(m);
    if (m.role !== "assistant" || !m.tool_calls?.length) continue;
    const existing = new Set();
    while (messages[i + 1]?.role === "tool") {
      const result = messages[++i];
      out.push(result);
      existing.add(result.tool_call_id);
    }
    for (const call of m.tool_calls) {
      if (existing.has(call.id)) continue;
      let entry = journal[call.id];
      if (entry?.hash) {
        try {
          const hash = crypto
            .createHash("sha256")
            .update(
              JSON.stringify({
                name: call.function?.name,
                args: JSON.parse(call.function?.arguments || "{}"),
              }),
            )
            .digest("hex");
          if (hash !== entry.hash)
            entry = { status: "started", hashMismatch: true };
        } catch {
          entry = { status: "started", hashMismatch: true };
        }
      }
      const result =
        entry?.status === "completed"
          ? entry.result
          : {
              error:
                entry?.status === "started"
                  ? "Execution was interrupted after it started. Its side effect is uncertain; inspect project state before making another change."
                  : "The call was not executed before interruption. Do not assume it succeeded.",
              uncertainNeedsInspection: entry?.status === "started",
              cancelledBeforeExecution: entry?.status !== "started",
            };
      out.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(result),
      });
    }
  }
  return out;
}
export function trimForSummary(messages, keep = 8) {
  let split = Math.max(0, messages.length - keep);
  while (split > 0 && messages[split]?.role === "tool") split--;
  return { old: messages.slice(0, split), recent: messages.slice(split) };
}
