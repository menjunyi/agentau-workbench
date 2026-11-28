import { createHash } from "node:crypto";
import fixture from "./little-fern-fixture.mjs";

const channels = ["instagram", "email", "poster"];
const nodes = ["facts", "brief", ...channels, "bundle"];
const detector = { type: "fieldnote-campaign", version: 1 };
const fingerprint = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function campaignInput(body) {
  const { price = fixture.campaign.price, start = fixture.campaign.start,
    end = fixture.campaign.end, inject = false, strategy = "local", task = "" } = body;
  const date = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (typeof price !== "string" || (price && !/^AUD \d{1,6}\.\d{2}$/.test(price)))
    throw Error("Use a price such as AUD 48.00, or leave it empty to test missing facts.");
  if ((start !== "" && !date(start)) || (end !== "" && !date(end)) || (end && start > end))
    throw Error("Enter valid campaign dates in order.");
  if (typeof inject !== "boolean" || !["local", "full"].includes(strategy)
    || typeof task !== "string" || task.length > 2000) throw Error("Invalid campaign options.");
  return { price, start, end, inject, strategy, task: task.trim() };
}

export function createCampaign(input) {
  return { input, status: "running", records: {}, history: [], requests: 0, tokens: { input: 0, output: 0 }, final: null };
}

function channelChecks(candidate, facts, brief) {
  if (!candidate || typeof candidate.copy !== "string" || !candidate.copy.trim()
    || candidate.copy.length > 2400) return [{ condition: "valid_copy" }];
  const issues = [];
  for (const field of ["price", "start", "end"]) {
    if (candidate[field] !== facts[field])
      issues.push({ condition: "matches_campaign", field, expected: facts[field], observed: candidate[field] ?? null });
  }
  // Generated prose uses a fixed footer for all campaign dates and prices.
  if (/\p{N}|\p{Sc}|\b(?:AUD|dollars?|cents?|January|February|March|April|May|June|July|August|September|October|November|December)\b/iu.test(candidate.copy))
    issues.push({ condition: "use_fact_footer_for_numbers" });
  if (candidate.copy.toLowerCase().includes(brief.forbiddenPhrase.toLowerCase()))
    issues.push({ condition: "forbidden_phrase", expected: brief.forbiddenPhrase });
  return issues;
}

export async function executeCampaign(run, { signal, generate, publish, configuration }) {
  const { input, records } = run;
  if (!run.localRepairs) {
    const legacyFailure = input.strategy === "local" && run.repairUsed
      ? run.history.findLast(({ verdict }) => verdict === "fail")
      : null;
    run.localRepairs = legacyFailure ? [legacyFailure.node] : [];
  }
  const facts = { merchant: fixture.merchant, product: fixture.product, sources: fixture.sources,
    price: input.price, start: input.start, end: input.end };
  const brief = { ...fixture.brief, task: input.task };
  run.final = null;
  function record(node, key, artifact, violations, verdict) {
    const evidence = { node, input: key, artifact: fingerprint(artifact), detector,
      verdict: verdict ?? (violations.length ? "fail" : "pass"), violations };
    records[node] = { artifact, evidence };
    run.history.push(evidence);
    return evidence;
  }
  function reuse(node, key) {
    const prior = records[node];
    if (prior?.evidence.verdict !== "pass" || prior.evidence.input !== key
      || prior.evidence.artifact !== fingerprint(prior.artifact)) return false;
    publish({ type: "reuse", node, artifact: prior.evidence.artifact });
    return true;
  }
  function invalidate(affected) {
    const invalidated = affected.filter((node) => records[node]);
    for (const node of invalidated) delete records[node];
    if (invalidated.length) publish({ type: "invalidate", nodes: invalidated });
  }
  const key = (node, value, dependencies = []) => fingerprint({ node, detector, value,
    dependencies: dependencies.map((id) => records[id].evidence.artifact) });
  signal.throwIfAborted();
  const factsKey = key("facts", facts);
  if (!reuse("facts", factsKey)) {
    invalidate(["facts", ...channels, "bundle"]);
    const missing = ["price", "start", "end"].filter((field) => !facts[field]);
    if (missing.length) {
      run.status = "needs_input";
      publish({ type: "evidence", ...record("facts", factsKey, facts, missing.map((field) => ({ condition: "required", field })), "unknown") });
      return;
    }
    publish({ type: "evidence", ...record("facts", factsKey, facts, []) });
  }
  const briefKey = key("brief", brief);
  if (!reuse("brief", briefKey)) {
    invalidate(["brief", ...channels, "bundle"]);
    publish({ type: "evidence", ...record("brief", briefKey, brief, []) });
  }
  while (true) {
    let failed = false;
    for (const channel of channels) {
      signal.throwIfAborted();
      const channelKey = key(channel, configuration, ["facts", "brief"]);
      if (reuse(channel, channelKey)) continue;
      delete records.bundle;
      if (run.requests >= 6) {
        run.status = "budget_exhausted";
        return;
      }
      const feedback = run.history.findLast((evidence) => evidence.node === channel
        && evidence.input === channelKey && evidence.verdict === "fail")?.violations || [];
      const inject = channel === "poster" && input.inject && !run.injected;
      run.requests++;
      publish({ type: "attempt", node: channel, request: run.requests });
      let candidate = (await generate({ channel, facts, brief, feedback })) ?? null;
      signal.throwIfAborted();
      if (inject) {
        candidate = { ...candidate, price: "AUD 0.01" };
        if (facts.price === candidate.price) candidate.price = "AUD 0.02";
        run.injected = true;
      }
      const issues = channelChecks(candidate, facts, brief);
      const evidence = record(channel, channelKey, candidate, issues);
      let invalidated = [];
      if (issues.length) {
        failed = true;
        const full = input.strategy === "full";
        const repairUsed = full ? run.repairUsed : run.localRepairs.includes(channel);
        if (repairUsed) run.status = "budget_exhausted";
        else {
          if (full) run.repairUsed = true;
          else run.localRepairs.push(channel);
          const affected = full ? [...channels, "bundle"] : [channel, "bundle"];
          invalidated = affected.filter((node) => records[node]);
          for (const node of invalidated) delete records[node];
        }
      }
      publish({ type: "evidence", ...evidence, injected: inject, invalidated });
      if (run.status === "budget_exhausted") return;
      if (failed) break;
    }
    if (failed) continue;
    const bundle = Object.fromEntries(channels.map((channel) => [channel,
      records[channel].artifact.copy.trim() + "\n\n" + facts.price + " · " + facts.start + " to " + facts.end]));
    signal.throwIfAborted();
    const evidence = record("bundle", key("bundle", null, channels), bundle, []);
    run.final = bundle;
    run.status = "verified";
    publish({ type: "verified", ...evidence });
    return;
  }
}

const reviewCriteria = ["source_support", "channel_fit", "creative_distinction"];

export function recordCampaignReview(run, { channel, artifact, input, criterion, verdict, note }) {
  if (run?.status !== "verified" || !channels.includes(channel))
    throw Error("Select a channel from a verified campaign.");
  const record = run.records[channel];
  if (!record || record.evidence.artifact !== artifact || record.evidence.input !== input
    || fingerprint(record.artifact) !== artifact)
    throw Error("The draft changed. Refresh and review the current version.");
  if (!reviewCriteria.includes(criterion) || !["pass", "needs_revision", "uncertain"].includes(verdict)
    || typeof note !== "string" || !note.trim() || note.length > 2000)
    throw Error("Choose a review outcome and provide a reason of up to 2000 characters.");
  const review = { channel, artifact, input, criterion, verdict, note: note.trim(), at: new Date().toISOString() };
  (run.reviews ||= []).push(review);
  return review;
}

function currentReviews(run) {
  const current = new Map();
  for (const review of run.reviews || []) {
    const evidence = run.records[review.channel]?.evidence;
    if (evidence?.artifact === review.artifact && evidence.input === review.input)
      current.set(review.channel + ":" + review.criterion, review);
  }
  return [...current.values()];
}

export function campaignView(run) {
  if (!run) return null;
  const bundleBlockedBy = run.status !== "running"
    ? channels.filter((channel) => run.records[channel]?.evidence.verdict !== "pass")
    : [];
  return { input: run.input, status: run.status, requests: run.requests, tokens: run.tokens, final: run.final,
    nodes: nodes.map((node) => ({
      node,
      evidence: run.records[node]?.evidence ?? null,
      ...(node === "bundle" && bundleBlockedBy.length ? { blockedBy: bundleBlockedBy } : {}),
    })),
    reviews: currentReviews(run),
    reviewContext: { sources: fixture.sources, brief: run.records.brief?.artifact ?? null },
    lastFailure: run.history.findLast(({ verdict }) => verdict !== "pass") ?? null };
}
