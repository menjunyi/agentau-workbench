import test from "node:test";
import assert from "node:assert/strict";
import { campaignInput, campaignView, createCampaign, executeCampaign, recordCampaignReview } from "../verified-campaign.mjs";

const draft = ({ facts }) => ({ copy: "Bring a little green to your balcony.", price: facts.price,
  start: facts.start, end: facts.end });

function exercise(run, generate = draft, signal = new AbortController().signal) {
  const calls = [], events = [];
  const result = executeCampaign(run, { signal, configuration: { effort: "none" },
    generate: async (request) => {
      calls.push(request.channel);
      return generate(request);
    },
    publish: (event) => events.push(event),
  });
  return { calls, events, result };
}

test("both recovery strategies verify the bundle with different rerun scopes", async () => {
  for (const strategy of ["local", "full"]) {
    const run = createCampaign(campaignInput({ inject: true, strategy }));
    const { calls, events, result } = exercise(run);
    await result;
    assert.equal(run.status, "verified");
    assert.match(run.final.poster, /AUD 48\.00/);
    assert.deepEqual(calls, ["instagram", "email", "poster",
      ...(strategy === "full" ? ["instagram", "email"] : []), "poster"]);
    const failure = run.history.find(({ verdict }) => verdict === "fail");
    assert.equal(failure.node, "poster");
    assert.equal(failure.violations[0].field, "price");
    if (strategy === "local") assert.ok(events.some(({ type, node }) => type === "reuse" && node === "email"));
  }
});

test("missing facts block dispatch and changing a shared fact invalidates all channels", async () => {
  const run = createCampaign(campaignInput({ start: "" }));
  const first = exercise(run);
  await first.result;
  assert.deepEqual(first.calls, []);
  assert.equal(run.status, "needs_input");
  assert.equal(run.records.facts.evidence.verdict, "unknown");
  run.input = campaignInput({});
  run.status = "running";
  await exercise(run).result;
  const old = run.records.email.evidence.input;
  run.input = campaignInput({ price: "AUD 55.00" });
  run.status = "running";
  run.requests = 0;
  const changed = exercise(run);
  await changed.result;
  assert.deepEqual(changed.calls, ["instagram", "email", "poster"]);
  assert.deepEqual(changed.events.find(({ type }) => type === "invalidate").nodes,
    ["facts", "instagram", "email", "poster", "bundle"]);
  const graph = Object.fromEntries(campaignView(run).nodes.map(({ node, dependencies }) => [node, dependencies]));
  assert.deepEqual(graph, {
    facts: [], brief: [], instagram: ["facts", "brief"], email: ["facts", "brief"],
    poster: ["facts", "brief"], bundle: ["instagram", "email", "poster"],
  });
  assert.notEqual(run.records.email.evidence.input, old);
  assert.match(run.final.email, /AUD 55\.00/);
});

test("persistent failure and cancellation with a late draft withhold publication", async () => {
  const failed = createCampaign(campaignInput({}));
  await exercise(failed, () => null).result;
  assert.equal(failed.status, "budget_exhausted");
  assert.equal(failed.requests, 2);
  assert.equal(failed.final, null);

  const cancelled = createCampaign(campaignInput({}));
  const controller = new AbortController();
  const { result } = exercise(cancelled, (request) => {
    controller.abort();
    return draft(request);
  }, controller.signal);
  await assert.rejects(result, { name: "AbortError" });
  assert.equal(cancelled.final, null);
  assert.equal(cancelled.records.instagram, undefined);
  await exercise(cancelled).result;
  assert.equal(cancelled.status, "verified");
});


test("a full rerun with missing poster fields blocks the bundle after six attempts", async () => {
  const run = createCampaign(campaignInput({ strategy: "full", inject: true }));
  let posters = 0;
  await exercise(run, (request) => {
    if (request.channel === "poster" && ++posters === 2) return { copy: "A gift for your balcony." };
    return draft(request);
  }).result;
  const view = campaignView(run);
  assert.equal(view.requests, 6);
  assert.equal(view.status, "budget_exhausted");
  assert.equal(view.final, null);
  assert.deepEqual(view.nodes.find(({ node }) => node === "bundle").blockedBy, ["poster"]);
  assert.deepEqual(view.lastFailure.violations.map(({ observed }) => observed), [null, null, null]);
});

test("independent channels can each repair once within the shared request limit", async () => {
  const run = createCampaign(campaignInput({ inject: true }));
  let emailAttempts = 0;
  const { calls, result } = exercise(run, (request) => {
    if (request.channel === "email" && ++emailAttempts === 1)
      return { ...draft(request), start: "2026-12-11" };
    return draft(request);
  });
  await result;
  assert.equal(run.status, "verified");
  assert.deepEqual(calls, ["instagram", "email", "email", "poster", "poster"]);
  assert.deepEqual(run.localRepairs, ["email", "poster"]);
});

test("resuming a stored run preserves the repair already assigned to a channel", async () => {
  const run = createCampaign(campaignInput({}));
  const controller = new AbortController();
  let emailAttempts = 0;
  const firstRun = exercise(run, (request) => {
    if (request.channel !== "email") return draft(request);
    if (++emailAttempts === 2) controller.abort();
    return null;
  }, controller.signal);
  await assert.rejects(firstRun.result, { name: "AbortError" });
  const restored = JSON.parse(JSON.stringify(run));
  const resumed = exercise(restored, () => null);
  await resumed.result;
  assert.deepEqual(resumed.calls, ["email"]);
  assert.equal(restored.status, "budget_exhausted");
  assert.equal(restored.final, null);
});

test("qualitative review is tied to both the draft and its source context", async () => {
  const run = createCampaign(campaignInput({}));
  await exercise(run).result;
  const evidence = run.records.poster.evidence;
  const review = { channel: "poster", artifact: evidence.artifact, input: evidence.input,
    criterion: "source_support", verdict: "uncertain", note: "The source does not establish where the planter was made." };
  assert.equal(recordCampaignReview(run, review).verdict, "uncertain");
  assert.equal(campaignView(run).reviews.length, 1);
  run.input = campaignInput({ task: "Use a warmer tone." });
  run.status = "running";
  run.requests = 0;
  await exercise(run).result;
  assert.equal(run.records.poster.evidence.artifact, evidence.artifact);
  assert.equal(campaignView(run).reviews.length, 0);
  assert.equal(run.reviews.length, 1);
  assert.throws(() => recordCampaignReview(run, review), /draft changed/);
});

test("a single deliverable selects only its required dependency path", async () => {
  const run = createCampaign(campaignInput({ target: "instagram", inject: true }));
  const execution = exercise(run);
  await execution.result;
  const view = campaignView(run);
  assert.deepEqual(execution.calls, ["instagram"]);
  assert.deepEqual(view.nodes.map(({ node }) => node), ["facts", "brief", "instagram"]);
  assert.deepEqual(Object.keys(view.final), ["instagram"]);
  assert.equal(view.status, "verified");
  assert.equal(view.requestLimit, 2);
  assert.throws(() => campaignInput({ target: "newsletter" }), /Invalid campaign options/);
});

test("expanding a verified single channel reuses its output under the same inputs", async () => {
  const run = createCampaign(campaignInput({ target: "instagram" }));
  await exercise(run).result;
  const instagram = run.records.instagram.evidence.artifact;
  run.input = campaignInput({});
  run.status = "running";
  run.requests = 0;
  const expanded = exercise(run);
  await expanded.result;
  assert.deepEqual(expanded.calls, ["email", "poster"]);
  assert.equal(run.records.instagram.evidence.artifact, instagram);
  assert.equal(campaignView(run).requestLimit, 6);
  assert.deepEqual(Object.keys(run.final), ["instagram", "email", "poster"]);
});
