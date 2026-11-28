import test from "node:test";
import assert from "node:assert/strict";
import { campaignInput, campaignView, createCampaign, executeCampaign } from "../verified-campaign.mjs";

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
