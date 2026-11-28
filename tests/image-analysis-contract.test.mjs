import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { validateNativeCapture, buildImageAnalysisRequest, validateImageAnalysis, imageAnalysisRejectionCode, createObservationLease } from '../observation-contract.mjs';
import { createDesktopController } from '../desktop-controller.mjs';
import { createDesktopVerification } from '../desktop-verification.mjs';
import { profileFixture } from './fixtures/profile-fixture.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=', 'base64');
const sha = value => createHash('sha256').update(value).digest('hex');
function fixture({ targets = true } = {}) {
  let now = 0;
  const envelope = { version: 1, captureID: randomUUID(), capturedAtUptimeMs: 1,
    image: { mimeType: 'image/png', sha256: sha(png), byteLength: png.length, pixelWidth: 1, pixelHeight: 1 },
    display: { id: 'primary', primary: true, bounds: { x: 0, y: 0, width: 100, height: 100 } },
    frontmost: { pid: 42, startedAtMs: 1, bundleID: null, window: { index: 0, role: 'AXWindow', label: 'Neutral', frame: { x: 0, y: 0, width: 100, height: 100 } } },
    targets: targets ? ['input', 'disabled', 'protected'].map((name, index) => ({ id: 'ax-' + name, role: 'AXTextField', subrole: null, label: '', frame: { x: 10, y: 10, width: 50, height: 20 },
      path: { kind: index === 0 ? 'focused' : 'window_children', indices: index === 0 ? [] : [index] }, enabled: name !== 'disabled', protected: name === 'protected', focused: index === 0 })) : [] };
  const capture = validateNativeCapture(envelope, png), lease = createObservationLease({ sessionID: 'image-fixture', now: () => now, maxAgeMs: 120000 });
  const ticket = lease.begin(), request = buildImageAnalysisRequest(capture, ticket);
  const body = { version: 1, captureID: capture.captureID, imageSHA256: capture.image.sha256, displayID: capture.display.id,
    summary: 'Neutral fixture', targets: targets ? [{ targetID: 'ax-input', meaning: 'input' }] : [],
    visionCandidates: [{ description: 'Informational image region', boxPixels: { x: 0, y: 0, width: 1, height: 1 } }] };
  return { envelope, capture, lease, ticket, request, body, expire() { now = 120000; } };
}
const response = body => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: typeof body === 'string' ? body : JSON.stringify(body) } }] });

test('native image request constrains seven closed fields and exact identities without adding action authority', () => {
  const f = fixture(), format = f.request.response_format, schema = format.json_schema.schema;
  assert.equal(format.type, 'json_schema'); assert.equal(format.json_schema.strict, true);
  assert.equal(f.request.tools.length, 1); assert.equal(f.request.tools[0].type, 'agentaus_image_analyse');
  assert.equal(f.request.tool_choice, 'required');
  assert.deepEqual(schema.required, ['version', 'captureID', 'imageSHA256', 'displayID', 'summary', 'targets', 'visionCandidates']);
  assert.deepEqual(schema.properties.captureID.enum, [f.capture.captureID]);
  assert.deepEqual(schema.properties.imageSHA256.enum, [f.capture.image.sha256]);
  assert.deepEqual(schema.properties.displayID.enum, [f.capture.display.id]);
  assert.deepEqual(schema.properties.targets.items.properties.targetID.enum, ['ax-input']);
  assert.equal(schema.properties.targets.maxItems, 64); assert.equal(schema.properties.visionCandidates.maxItems, 32);
  assert.equal(schema.properties.summary.maxLength, 2000);
  function closedObjects(value) {
    if (value?.type === 'object') { assert.equal(value.additionalProperties, false); assert.deepEqual(value.required, Object.keys(value.properties)); }
    for (const child of Object.values(value || {})) if (child && typeof child === 'object') closedObjects(child);
  }
  closedObjects(schema);
  for (const instruction of ['x >= 0', 'y >= 0', 'width > 0', 'height > 0', 'x + width <= image.pixelWidth', 'y + height <= image.pixelHeight', 'Omit a visionCandidate'])
    assert.ok(f.request.messages[0].content.includes(instruction));
  const accepted = validateImageAnalysis(f.capture, response(f.body));
  assert.equal(accepted.visionCandidates[0].actionable, false);
  assert.equal(f.lease.state().available, false, 'schema/validation alone cannot create an action lease');
  f.lease.accept(f.ticket, f.capture, accepted);
  assert.equal(f.lease.state().available, true);
});

test('zero eligible native targets produce a valid empty-array schema, not an empty enum', () => {
  const f = fixture({ targets: false }), schema = f.request.response_format.json_schema.schema;
  assert.equal(schema.properties.targets.maxItems, 0);
  assert.equal(Object.hasOwn(schema.properties.targets.items.properties.targetID, 'enum'), false);
  assert.doesNotThrow(() => validateImageAnalysis(f.capture, response(f.body)));
});

test('strict validation still rejects malformed JSON, identity/schema/target/box failures with bounded reason codes', () => {
  const cases = [
    ['response_json_invalid', f => response('PRIVATE_RESPONSE_PREFIX prose')],
    ['response_json_invalid', f => response('```json\n' + JSON.stringify(f.body) + '\n```')],
    ['response_json_invalid', f => response(JSON.stringify(f.body) + ' trailing PRIVATE_RESPONSE_PREFIX')],
    ['response_json_invalid', f => response(JSON.stringify(f.body).replace('"version":1', '"version":1,"version":1'))],
    ['response_envelope_invalid', f => ({ choices: [{ ...response(f.body).choices[0], finish_reason: 'length' }] })],
    ['response_schema_invalid', f => response({ ...f.body, unexpected: 'PRIVATE_RESPONSE_PREFIX' })],
    ['response_schema_invalid', f => response({ ...f.body, summary: 'x'.repeat(2001) })],
    ['capture_identity_mismatch', f => response({ ...f.body, captureID: randomUUID() })],
    ['capture_identity_mismatch', f => response({ ...f.body, imageSHA256: '0'.repeat(64) })],
    ['capture_identity_mismatch', f => response({ ...f.body, displayID: 'other' })],
    ...['ax-unknown', 'ax-disabled', 'ax-protected'].map(targetID => ['target_selection_invalid', f => response({ ...f.body, targets: [{ targetID, meaning: 'input' }] })]),
    ['target_selection_invalid', f => response({ ...f.body, targets: [f.body.targets[0], f.body.targets[0]] })],
    ['vision_geometry_invalid', f => response({ ...f.body, visionCandidates: [{ description: 'offscreen', boxPixels: { x: 0, y: 0.9, width: 1, height: 0.2 } }] })],
    ['vision_geometry_invalid', f => response({ ...f.body, visionCandidates: [{ description: 'empty', boxPixels: { x: 0, y: 0, width: 0, height: 1 } }] })],
  ];
  for (const [code, makeResponse] of cases) {
    const f = fixture();
    assert.throws(() => validateImageAnalysis(f.capture, makeResponse(f)), error => imageAnalysisRejectionCode(error) === code, code);
    assert.equal(f.lease.state().available, false);
  }
  const expired = fixture(); expired.expire();
  assert.throws(() => validateImageAnalysis(expired.capture, response(expired.body)), error => imageAnalysisRejectionCode(error) === 'request_expired');
  const stale = fixture(); stale.lease.begin();
  assert.throws(() => validateImageAnalysis(stale.capture, response(stale.body)), error => imageAnalysisRejectionCode(error) === 'request_context_invalid');
  assert.equal(imageAnalysisRejectionCode(Object.assign(Error('PRIVATE_RESPONSE_PREFIX'), { analysisRejectionCode: 'response_json_invalid' })), null, 'arbitrary errors cannot forge a validator diagnosis');
});

test('controller exposes only fixed rejection categories and distinguishes verification persistence failure', async () => {
  const f = fixture(), session = { id: 'image-errors', computerEnabled: true };
  const options = { capture: async () => ({ imageBase64: png.toString('base64'), capture: structuredClone(f.envelope) }),
    action: () => assert.fail('no input'), authorize: () => assert.fail('no permit') };
  const controller = createDesktopController({ ...options, analyse: async () => response('PRIVATE_RESPONSE_PREFIX cannot parse') });
  const rejected = await controller.observe(session);
  assert.equal(rejected.errorStage, 'image_analysis_invalid');
  assert.equal(rejected.analysisRejectionCode, 'response_json_invalid');
  assert.doesNotMatch(JSON.stringify(rejected), /PRIVATE_RESPONSE_PREFIX|Unexpected token/);
  const pending = { id: 'pending-record', computerEnabled: true, desktopVerification: { version: 1, sessionID: 'pending-record', generation: 1, pending: true } };
  const diskFailure = createDesktopController({ ...options, analyse: async () => response(f.body),
    verification: createDesktopVerification({ persist: () => { throw Error('PRIVATE_DISK_DETAIL'); } }) });
  const unsaved = await diskFailure.observe(pending);
  assert.equal(unsaved.errorStage, 'desktop_verification_record_unavailable');
  assert.equal(Object.hasOwn(unsaved, 'analysisRejectionCode'), false);
  assert.equal(pending.desktopVerification.pending, true);
  assert.equal(diskFailure.state(pending.id).available, false);
  assert.doesNotMatch(JSON.stringify(unsaved), /PRIVATE_DISK_DETAIL/);
  let clockReads = 0;
  const expiresAtAcceptance = createDesktopController({ ...options, analyse: async () => response(f.body),
    now: () => ++clockReads >= 4 ? 120000 : 0 });
  const obsolete = await expiresAtAcceptance.observe(session);
  assert.equal(obsolete.errorStage, 'observation_acceptance_invalid');
  assert.equal(Object.hasOwn(obsolete, 'analysisRejectionCode'), false);
  assert.equal(expiresAtAcceptance.state(session.id).available, false);
});

test('real tools analysis adapter forwards exact response_format on the completion wire; ordinary coding calls omit it', async () => {
  const source = await profileFixture(), originalFetch = globalThis.fetch;
  const key = '__imageAnalysisTransportFixture';
  try {
    const config = path.join(source.engine, 'config.mjs');
    fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace('export const DESKTOP_AVAILABLE = DESKTOP_CAPABILITY.available === true;', 'export const DESKTOP_AVAILABLE = true;'));
    fs.writeFileSync(path.join(source.engine, 'desktop-controller.mjs'), `export function createDesktopController(options){globalThis[${JSON.stringify(key)}]=options;return{invalidate(){}};}`);
    process.env.AGENTAUS_API_KEY = 'SYNTHETIC_NO_NETWORK';
    const wires = [];
    globalThis.fetch = async (_url, options) => { wires.push(JSON.parse(options.body)); return new Response(JSON.stringify(response('{}')), { status: 200 }); };
    await source.import('tools.mjs');
    const f = fixture();
    await globalThis[key].analyse(f.request, { signal: new AbortController().signal });
    assert.deepEqual(wires[0].response_format, f.request.response_format);
    assert.deepEqual(wires[0].tools, f.request.tools);
    assert.equal(wires[0].tool_choice, 'required'); assert.equal(wires[0].parallel_tool_calls, false);
    const { completion } = await source.import('model.mjs');
    await completion([{ role: 'user', content: 'Synthetic coding request' }]);
    assert.equal(Object.hasOwn(wires[1], 'response_format'), false);
  } finally { globalThis.fetch = originalFetch; delete globalThis[key]; source.close(); }
});
