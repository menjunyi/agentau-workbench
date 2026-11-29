import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import vm from 'node:vm';
import child from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';

const deny = () => { throw Error('No actual network, browser, encoder, VM, native or provider action is permitted'); };
for (const key of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) child[key] = deny;
net.connect = deny; net.createConnection = deny; net.Socket.prototype.connect = deny; net.Server.prototype.listen = deny;
globalThis.fetch = deny; syncBuiltinESMExports();
const { createOwnedBrowserControls } = await import('../browser-controls.mjs');
const { projectNotesGuidance } = await import('../project-notes.mjs');
const { shellGuidance } = await import('../shell-capability.mjs');
const { createBrowserController } = await import('../browser-controller.mjs');
const { launchIsolatedBrowser } = await import('../browser-transport.mjs');
const hash = value => createHash('sha256').update(value).digest('hex');
const origin = 'http://127.0.0.1:4527', sessionID = 'controls-session';
const session = () => ({ id: sessionID, browserEnabled: true, computerEnabled: false });
const context = () => ({ browserEpoch: 'a'.repeat(32), pageID: 'top-frame', generation: 0, url: origin + '/', width: 1280, height: 900, deviceScaleFactor: 1 });
const quad = (x, y, right, bottom) => [x, y, right, y, right, bottom, x, bottom];
const clone = value => JSON.parse(JSON.stringify(value));
function fixture(options = {}) {
  const state = { frame: context(), document: 100, clock: 0, alive: true, focused: false, inputType: 'text', inputName: 'Note', selectionAll: false, value: 'Practice note42', savedText: 'Saved practice note42', autocomplete: '',
    inputBounds: quad(40, 50, 240, 80), buttonBounds: quad(260, 50, 340, 80), disabled: false, readonly: false, overlay: false, foreignHit: false,
    icon: false, noFocus: false, role: 'textbox', ...options.state };
  const facts = { commands: [], inputs: [] };
  const inputAX = () => ({ nodeId: 'input-ax', ignored: false, backendDOMNodeId: 2, frameId: 'top-frame', role: { value: state.role }, name: { value: state.inputName }, value: { value: state.value },
    childIds: ['value-ax'], properties: [{ name: 'focused', value: { value: state.focused } }, { name: 'focusable', value: { value: true } }, { name: 'disabled', value: { value: state.disabled } }, { name: 'readonly', value: { value: state.readonly } }] });
  const buttonAX = () => ({ nodeId: 'button-ax', ignored: false, backendDOMNodeId: 3, frameId: 'top-frame', role: { value: 'button' }, name: { value: 'Save note' }, properties: [{ name: 'focusable', value: { value: true } }] });
  const rootAX = () => ({ nodeId: 'root-ax', ignored: false, backendDOMNodeId: state.document, frameId: 'top-frame', role: { value: 'RootWebArea' }, childIds: ['input-ax', 'button-ax', 'status-ax'] });
  async function send(method, args) {
    facts.commands.push([method, clone(args)]);
    const changed = await options.hook?.(method, args, state, facts);
    if (changed !== undefined) return changed;
    if (method === 'DOM.getDocument') return { root: { nodeType: 9, backendNodeId: state.document, nodeId: 1, documentURL: state.frame.url } };
    if (method === 'Accessibility.getRootAXNode') return { node: rootAX() };
    if (method === 'Accessibility.getFullAXTree') return { nodes: [rootAX(), inputAX(), buttonAX(), { nodeId: 'status-ax', backendDOMNodeId: 4, ignored: false, frameId: 'top-frame', role: { value: 'StaticText' }, name: { value: state.savedText } }, { nodeId: 'value-ax', backendDOMNodeId: 5, ignored: false, frameId: 'top-frame', role: { value: 'StaticText' }, name: { value: state.value } }] };
    if (method === 'Accessibility.getPartialAXTree') return { nodes: [args.backendNodeId === 2 ? inputAX() : buttonAX()] };
    if (method === 'DOM.describeNode') return { node: { nodeType: 1, backendNodeId: args.backendNodeId, localName: args.backendNodeId === 2 ? 'input' : 'button',
      attributes: args.backendNodeId === 2 ? ['type', state.inputType, 'value', 'SECRET_ATTRIBUTE_VALUE', 'autocomplete', state.autocomplete] : [] } };
    if (method === 'DOM.getContentQuads') return { quads: [args.backendNodeId === 2 ? clone(state.inputBounds) : args.backendNodeId === 4 ? quad(40, 120, 340, 140) : clone(state.buttonBounds)] };
    if (method === 'DOM.getNodeForLocation') return { frameId: state.foreignHit ? 'foreign-frame' : 'top-frame',
      backendNodeId: state.overlay ? 999 : args.y >= 120 && args.y <= 140 ? 4 : args.x >= 260 && args.x < 340 && args.y < 80 ? state.icon ? 33 : 3 : args.x < 240 && args.y < 80 ? 2 : state.document };
    if (method === 'Accessibility.getAXNodeAndAncestors') return { nodes: state.overlay ? [{ nodeId: 'overlay-ax', backendDOMNodeId: 999, frameId: 'top-frame', role: { value: 'button' } }] : [{ nodeId: 'icon-ax', backendDOMNodeId: 33, frameId: 'top-frame' }, buttonAX(), rootAX()] };
    throw Error('Unexpected fake protocol method');
  }
  const input = {
    click: async (x, y) => { facts.inputs.push(['click', x, y]); if (x < 240 && !state.noFocus) { state.focused = true; state.selectionAll = false; } await options.inputHook?.('click', state); },
    scroll: async (...args) => { facts.inputs.push(['scroll', ...args]); await options.inputHook?.('scroll', state); },
    type: async value => { facts.inputs.push(['type', value]); state.value = state.selectionAll ? value : state.value + value; state.selectionAll = false; await options.inputHook?.('type', state); },
    key: async value => { facts.inputs.push(['key', value]); if (value === 'Meta+A') state.selectionAll = true; await options.inputHook?.('key', state); },
    reload: async () => { facts.inputs.push(['reload']); await options.inputHook?.('reload', state); },
  };
  const controls = createOwnedBrowserControls({ send, context: async () => ({ ...state.frame }), guard: () => { if (!state.alive) throw Error('Owned isolated browser is unavailable'); },
    input, origin, width: 1280, now: () => state.clock });
  return { state, facts, controls, send };
}
const observe = f => f.controls.observe({ sessionID });
const target = (snapshot, role) => snapshot.targets.find(item => item.role === role);
const action = (snapshot, role, extra = {}) => ({ action: 'click', observationID: snapshot.observationID, targetID: target(snapshot, role).targetID, ...extra });

test('actual control helper returns ordinary values and visible text with opaque IDs and no raw AX or attributes', async () => {
  const f = fixture(), snapshot = await observe(f);
  assert.equal(snapshot.targets.length, 3); assert.equal(snapshot.protectedValuesMasked, true); assert.equal(snapshot.oneUse, true);
  const item = target(snapshot, 'textbox'); assert.equal(item.name, 'Note'); assert.equal(item.value, 'Practice note42'); assert.equal(item.valueMasked, false); assert.equal(item.valueTruncated, false); assert.equal(snapshot.visibleText[0].text, 'Saved practice note42'); assert.equal(snapshot.textTruncated, false);
  assert.deepEqual(item.bounds, { x: 40, y: 50, right: 240, bottom: 80 }); assert.ok(item.allowedActions.includes('type'));
  assert.match(item.targetID, /^control-[a-f0-9]{24}$/);
  assert.doesNotMatch(JSON.stringify(snapshot), /SECRET|backend|input-ax|attributes|sources|nodeValue/);
  assert.deepEqual(Object.keys(snapshot).sort(), ['truncation', 'examinedAXNodes', 'complete', 'deviceScaleFactor', 'documentSHA256', 'height', 'inputSubmitted', 'protectedValuesMasked', 'textTruncated', 'visibleText', 'leaseMaxAgeMs', 'observationID', 'oneUse', 'source', 'targets', 'untrustedPageText', 'width'].sort());
});

test('actual helper dispatches a verified control center once and cannot replay the consumed observation', async () => {
  const f = fixture(), snapshot = await observe(f); await f.controls.act(action(snapshot, 'button'), { sessionID });
  assert.deepEqual(f.facts.inputs, [['click', 300, 65]]);
  await assert.rejects(f.controls.act(action(snapshot, 'button'), { sessionID }), /fresh same-session/); assert.equal(f.facts.inputs.length, 1);
});

test('typing uses mouse focus then actual focused metadata before virtual keyboard typing', async () => {
  const f = fixture(), snapshot = await observe(f);
  await f.controls.act(action(snapshot, 'textbox', { action: 'type', text: 'A café 🚀' }), { sessionID });
  assert.deepEqual(f.facts.inputs, [['click', 140, 65], ['type', 'A café 🚀']]);
  const g = fixture({ state: { noFocus: true } }), s = await observe(g);
  await assert.rejects(g.controls.act(action(s, 'textbox', { action: 'type', text: 'never typed' }), { sessionID }), error => error.outcomeUnknown === true);
  assert.deepEqual(g.facts.inputs, [['click', 140, 65]]);
});

test('keys require an already focused target and retain the existing literal key allowlist', async () => {
  const f = fixture(), snapshot = await observe(f);
  await assert.rejects(f.controls.act(action(snapshot, 'textbox', { action: 'key', key: 'Tab' }), { sessionID }), /focused/); assert.deepEqual(f.facts.inputs, []);
  const g = fixture({ state: { focused: true } }), s = await observe(g);
  await g.controls.act(action(s, 'textbox', { action: 'key', key: 'Control+A' }), { sessionID }); assert.deepEqual(g.facts.inputs, [['key', 'Control+A']]);
  const q = await observe(g); await assert.rejects(g.controls.act(action(q, 'textbox', { action: 'key', key: 'Meta+V' }), { sessionID }), /focused/);
  assert.equal(g.facts.inputs.length, 1);
});

test('only structurally protected values are masked; checkbox and readonly controls cannot accept typing', async () => {
  const password = fixture({ state: { inputType: 'password', inputName: 'CREDENTIAL_VALUE', value: 'CREDENTIAL_VALUE' } }), p = await observe(password);
  assert.equal(target(p, 'textbox').name, '[password field]'); assert.equal(target(p, 'textbox').value, '[masked]'); assert.doesNotMatch(JSON.stringify(p), /CREDENTIAL/);
  for (const autocomplete of ['username', 'current-password', 'new-password', 'one-time-code', 'section-login username']) {
    const f = fixture({ state: { autocomplete, value: 'CREDENTIAL_VALUE', inputName: 'CREDENTIAL_VALUE' } }), s = await observe(f);
    assert.equal(target(s, 'textbox').valueMasked, true); assert.equal(target(s, 'textbox').value, '[masked]'); assert.doesNotMatch(JSON.stringify(s), /CREDENTIAL/);
  }
  const ordinary = fixture({ state: { autocomplete: 'email', inputName: 'Password label is just page text', value: 'ordinary@example.invalid' } }), r = await observe(ordinary);
  assert.equal(target(r, 'textbox').value, 'ordinary@example.invalid'); assert.equal(target(r, 'textbox').name, 'Password label is just page text');
  for (const state of [{ readonly: true }, { disabled: true }, { role: 'checkbox', inputType: 'checkbox' }]) {
    const f = fixture({ state }), s = await observe(f), item = target(s, state.role ?? 'textbox');
    assert.equal(item.allowedActions.includes('type'), false);
    await assert.rejects(f.controls.act(action(s, state.role ?? 'textbox', { action: 'type', text: 'no' }), { sessionID })); assert.deepEqual(f.facts.inputs, []);
  }
  for (const inputType of ['file', 'hidden']) { const f = fixture({ state: { inputType } }), s = await observe(f); assert.equal(s.targets.some(t => t.role === 'textbox'), false); }
});

test('ordinary value and visible-text bounds are explicit without fabricating unavailable AX values', async () => {
  const f = fixture({ state: { value: 'é'.repeat(2000), savedText: 'é'.repeat(500), inputName: '界'.repeat(300) } }), s = await observe(f), item = target(s, 'textbox');
  assert.ok(Buffer.byteLength(item.value) <= 2048); assert.equal(item.valueTruncated, true); assert.equal(item.nameTruncated, true);
  assert.ok(Buffer.byteLength(s.visibleText[0].text) <= 512); assert.equal(s.visibleText[0].truncated, true);
  const g = fixture({ state: { value: undefined } }), q = await observe(g); assert.equal(target(q, 'textbox').valueAvailable, false); assert.equal(target(q, 'textbox').value, null);
});

test('document, generation, role, name, value, editable kind, state and bounds changes refuse before input', async () => {
  const mutations = [s => s.document++, s => s.frame.generation++, s => s.role = 'searchbox', s => s.inputName = 'Changed', s => s.value = 'OTHER',
    s => s.inputType = 'email', s => s.disabled = true, s => s.readonly = true, s => s.inputBounds = quad(60, 50, 260, 80)];
  for (const mutate of mutations) {
    const f = fixture(), snapshot = await observe(f); mutate(f.state);
    await assert.rejects(f.controls.act(action(snapshot, 'textbox'), { sessionID })); assert.deepEqual(f.facts.inputs, []);
  }
});

test('opaque IDs reject selectors, backend IDs, foreign sessions, stale leases and invalid argument shapes', async () => {
  for (const change of [a => ({ ...a, selector: '#save' }), a => ({ ...a, backendNodeID: 3 }), a => ({ ...a, targetID: '3' }), a => ({ ...a, observationID: 'foreign' }), a => ({ ...a, expression: 'document.body.click()' })]) {
    const f = fixture(), s = await observe(f); await assert.rejects(f.controls.act(change(action(s, 'button')), { sessionID })); assert.deepEqual(f.facts.inputs, []);
  }
  const f = fixture(), s = await observe(f); await assert.rejects(f.controls.act(action(s, 'button'), { sessionID: 'other' }), /same-session/);
  const q = await observe(f); f.state.clock = 60000; await assert.rejects(f.controls.act(action(q, 'button'), { sessionID }), /fresh/); assert.deepEqual(f.facts.inputs, []);
});

test('covered and foreign-frame points do not issue controls and reject later-changed hit targets', async () => {
  for (const state of [{ overlay: true }, { foreignHit: true }]) {
    const f = fixture({ state }), s = await observe(f); assert.deepEqual(s.targets.map(t => t.role), ['viewport']); assert.deepEqual(f.facts.inputs, []);
  }
  for (const field of ['overlay', 'foreignHit']) {
    const f = fixture(), s = await observe(f); f.state[field] = true; await assert.rejects(f.controls.act(action(s, 'button'), { sessionID })); assert.deepEqual(f.facts.inputs, []);
  }
});

test('a visible button icon is accepted only through bounded actual AX ancestor evidence', async () => {
  const f = fixture({ state: { icon: true } }), s = await observe(f);
  await f.controls.act(action(s, 'button'), { sessionID }); assert.deepEqual(f.facts.inputs, [['click', 300, 65]]);
  assert.ok(f.facts.commands.some(([method]) => method === 'Accessibility.getAXNodeAndAncestors'));
});

test('foreign frame subtrees are omitted while duplicate and cyclic trees fail closed', async () => {
  const root = { nodeId: 'r', ignored: false, frameId: 'top-frame', childIds: ['f'] };
  const f = fixture({ hook(method) {
    if (method === 'Accessibility.getRootAXNode') return { node: root };
    if (method === 'Accessibility.getFullAXTree') return { nodes: [root, { nodeId: 'f', role: { value: 'Iframe' }, childIds: ['secret-child'] }] };
  } });
  assert.deepEqual((await observe(f)).targets.map(t => t.role), ['viewport']);
  assert.equal(f.facts.commands.some(([method]) => method === 'DOM.describeNode'), false);
  for (const nodes of [[root, root], [{ ...root, childIds: ['r'] }]]) {
    const g = fixture({ hook(method) { if (method === 'Accessibility.getRootAXNode') return { node: root }; if (method === 'Accessibility.getFullAXTree') return { nodes }; } });
    await assert.rejects(observe(g)); assert.deepEqual(g.facts.inputs, []);
  }

});

test('large, depth-truncated and offscreen-heavy pages return explicit useful partial metadata', async () => {
  const leaf = { nodeId: 'input-ax', backendDOMNodeId: 2, ignored: false, frameId: 'top-frame', role: { value: 'textbox' } };
  for (const count of [600, 4500]) {
    const ids = Array.from({ length: count }, (_, i) => 'generic-' + i), root = { nodeId: 'r', ignored: false, frameId: 'top-frame', childIds: ['input-ax', ...ids, 'below-depth'] };
    const f = fixture({ hook(method) {
      if (method === 'Accessibility.getRootAXNode') return { node: root };
      if (method === 'Accessibility.getFullAXTree') return { nodes: [root, leaf, ...ids.map(nodeId => ({ nodeId, ignored: false, role: { value: 'generic' } }))] };
    } });
    const s = await observe(f); assert.equal(s.complete, false); assert.equal(s.truncation.tree, true); assert.ok(target(s, 'textbox')); assert.ok(target(s, 'viewport'));
    assert.ok(s.examinedAXNodes <= 4096); assert.deepEqual(f.facts.inputs, []);
  }
  for (const count of [100, 300]) {
    const ids = Array.from({ length: count }, (_, i) => 'offscreen-' + i), root = { nodeId: 'r', ignored: false, frameId: 'top-frame', childIds: [...ids, 'input-ax'] };
    const f = fixture({ hook(method, args) {
      if (method === 'Accessibility.getRootAXNode') return { node: root };
      if (method === 'Accessibility.getFullAXTree') return { nodes: [root, ...ids.map((nodeId, i) => ({ nodeId, backendDOMNodeId: 1000 + i, ignored: false, role: { value: 'button' } })), leaf] };
      if (method === 'DOM.getContentQuads' && args.backendNodeId >= 1000) return { quads: [quad(-200, -200, -100, -100)] };
    } });
    const s = await observe(f); assert.ok(target(s, 'viewport')); assert.equal(f.facts.commands.some(([method, args]) => method === 'Accessibility.getPartialAXTree' && args.backendNodeId >= 1000), false);
    if (count === 100) assert.ok(target(s, 'textbox')); else { assert.equal(s.complete, false); assert.equal(s.truncation.budget, true); }
    assert.ok(f.facts.commands.length <= 256);
  }
});

test('visible-control cap applies after visibility and mixed pressed state remains exact', async () => {
  const controls = Array.from({ length: 34 }, (_, i) => ({ nodeId: 'button-' + i, backendDOMNodeId: 1000 + i, ignored: false, frameId: 'top-frame', role: { value: 'button' }, name: { value: 'Choice ' + i }, properties: [{ name: 'pressed', value: { type: 'tristate', value: 'mixed' } }] }));
  const root = { nodeId: 'r', ignored: false, frameId: 'top-frame', childIds: controls.map(n => n.nodeId) };
  const f = fixture({ hook(method, args) {
    if (method === 'Accessibility.getRootAXNode') return { node: root };
    if (method === 'Accessibility.getFullAXTree') return { nodes: [root, ...controls] };
    if (method === 'Accessibility.getPartialAXTree') return { nodes: [controls[args.backendNodeId - 1000]] };
    if (method === 'DOM.describeNode') return { node: { nodeType: 1, backendNodeId: args.backendNodeId, localName: 'button', attributes: [] } };
    if (method === 'DOM.getContentQuads') { const i = args.backendNodeId - 1000, x = i % 10 * 100, y = Math.floor(i / 10) * 100; return { quads: [quad(x, y, x + 50, y + 40)] }; }
    if (method === 'DOM.getNodeForLocation') return { frameId: 'top-frame', backendNodeId: 1000 + Math.floor(args.y / 100) * 10 + Math.floor(args.x / 100) };
  } });
  const s = await observe(f); assert.equal(s.targets.length, 33); assert.equal(s.truncation.controls, true); assert.equal(s.complete, false); assert.equal(s.targets[0].states.pressed, 'mixed');
});

test('viewport scrolling and reload remain one-use document-bound actions with closed limits', async () => {
  const f = fixture(), s = await observe(f);
  await f.controls.act(action(s, 'viewport', { action: 'scroll', deltaY: 1000 }), { sessionID }); assert.deepEqual(f.facts.inputs, [['scroll', 640, 450, 1000]]);
  const r = await observe(f); await f.controls.act({ action: 'reload', observationID: r.observationID }, { sessionID }); assert.deepEqual(f.facts.inputs.at(-1), ['reload']);
  const q = await observe(f); await assert.rejects(f.controls.act(action(q, 'viewport', { action: 'scroll', deltaY: 1001 }), { sessionID }), /bounds/); assert.equal(f.facts.inputs.length, 2);
});

test('Stop/revocation or cancellation during pending CDP reads cannot release late target or input authority', async () => {
  let release, block = false;
  const f = fixture({ hook(method) { if (block && method === 'Accessibility.getPartialAXTree') return new Promise(resolve => { release = () => resolve({ nodes: [] }); }); } });
  const s = await observe(f); block = true; const pending = f.controls.act(action(s, 'button'), { sessionID });
  while (!release) await new Promise(resolve => setImmediate(resolve)); f.controls.invalidate(); release(); await assert.rejects(pending, /revoked/); assert.deepEqual(f.facts.inputs, []);
  const aborted = new AbortController(); aborted.abort(); const g = fixture(); await assert.rejects(g.controls.observe({ sessionID, signal: aborted.signal }), /canceled/); assert.equal(g.facts.commands.length, 0);
});

test('monotonic setup/lease deadlines and closed unavailable contexts fail before input', async () => {
  const f = fixture({ hook(method, args, state) { if (method === 'Accessibility.getFullAXTree') state.clock = 30000; } });
  await assert.rejects(observe(f), /fresh/); assert.deepEqual(f.facts.inputs, []);
  const g = fixture(), s = await observe(g); g.state.clock = -1; await assert.rejects(g.controls.act(action(s, 'button'), { sessionID }), /clock/);
  const h = fixture({ state: { frame: { ...context(), url: 'http://foreign/' } } }); await assert.rejects(observe(h), /identity/); assert.deepEqual(h.facts.inputs, []);
});

test('partial or rejected virtual input is explicitly unknown and cannot be replayed', async () => {
  const f = fixture({ inputHook: async () => { throw Error('Synthetic missing response'); } }), s = await observe(f);
  await assert.rejects(f.controls.act(action(s, 'button'), { sessionID }), error => error.outcomeUnknown === true);
  await assert.rejects(f.controls.act(action(s, 'button'), { sessionID }), /same-session/); assert.equal(f.facts.inputs.length, 1);
});

function controllerFixture(options = {}) {
  const f = fixture(options), facts = { launches: 0, attaches: 0, closed: 0, analyses: 0 }; let wrongAttachment = false;
  const handle = { context: async () => ({ ...f.state.frame }), controls: o => f.controls.observe(o), controlAction: (a, o) => f.controls.act(a, o), revokeControls: () => f.controls.invalidate(),
    recordingState: () => ({ status: 'off' }), capture: async () => { const b = Buffer.alloc(33); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12); b.writeUInt32BE(1280, 16); b.writeUInt32BE(900, 20); return b; },
    close: async () => { facts.closed++; f.state.alive = false; f.controls.invalidate(); return { closed: true }; } };
  const controller = createBrowserController({ project: { preview: { url: origin } }, now: () => f.state.clock,
    attach: async () => { facts.attaches++; return { owned: !wrongAttachment }; }, launch: async () => { facts.launches++; return handle; },
    analyse: async request => { facts.analyses++; const capture = JSON.parse(request.messages[1].content); return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ version: 1, observationID: capture.observationID, imageSHA256: capture.imageSHA256, summary: 'Synthetic estimate', targets: [{ description: 'Estimated point', x: 1, y: 1 }] }) } }] }; } });
  return { ...f, controller, controllerFacts: facts, changeAttachment: () => { wrongAttachment = true; } };
}
const open = f => f.controller.open(session(), { jobID: '11111111-1111-4111-8111-111111111111', width: 1280 });

test('actual controller gates controls by session opt-in and closed no-arg schema without widening ownership', async () => {
  const f = controllerFixture(); await assert.rejects(f.controller.controls({ ...session(), browserEnabled: false }, {}), /off/); assert.equal(f.controllerFacts.attaches, 0);
  await open(f); const before = f.controllerFacts.attaches;
  await assert.rejects(f.controller.controls(session(), { nodeID: 1 }), /no arguments/); assert.equal(f.controllerFacts.attaches, before);
  await assert.rejects(f.controller.controls({ ...session(), id: 'foreign' }, {}), /another session/); assert.deepEqual(f.facts.inputs, []);
  await f.controller.close(sessionID); assert.equal(f.controller.maintenanceReady(), true);
});

test('actual controller treats AU image points as informational and never releases image-only input', async () => {
  const f = controllerFixture(); await open(f); const visual = await f.controller.observe(session());
  assert.equal(visual.inputAuthority, false); assert.equal(visual.actionableTargetCount, 0); assert.equal('targetID' in visual.analysis.targets[0], false);
  await assert.rejects(f.controller.act(session(), { action: 'click', observationID: visual.capture.observationID, targetID: 'browser-0' }), /informational/); assert.deepEqual(f.facts.inputs, []);
  const s = await f.controller.controls(session(), {}); await f.controller.observe(session());
  await assert.rejects(f.controller.act(session(), action(s, 'button')), /browser_controls/); assert.deepEqual(f.facts.inputs, []); assert.equal(f.controllerFacts.analyses, 2);
  await f.controller.close(sessionID);
});

test('actual controller rechecks attachment, preserves unknown input fault and stops owned browser only', async () => {
  const f = controllerFixture(); await open(f); const s = await f.controller.controls(session(), {}); f.changeAttachment();
  await assert.rejects(f.controller.act(session(), action(s, 'button')), /tunnel changed/); assert.deepEqual(f.facts.inputs, []); await f.controller.close(sessionID);
  const g = controllerFixture({ inputHook: async () => { throw Error('Synthetic dispatch uncertainty'); } }); await open(g); const t = await g.controller.controls(session(), {});
  await assert.rejects(g.controller.act(session(), action(t, 'button')), /unknown/); await assert.rejects(g.controller.controls(session(), {}), /unknown/); assert.equal(g.facts.inputs.length, 1);
  g.controller.invalidate(sessionID); await new Promise(resolve => setImmediate(resolve)); assert.equal(g.controllerFacts.closed, 1); assert.equal(g.controller.maintenanceReady(), true);
});

test('actual tools schema and execute route expose only closed no-arg controls through trusted session', async () => {
  const source = fs.readFileSync(new URL('../tools.mjs', import.meta.url), 'utf8');
  const line = source.split('\n').find(value => value.includes('spec("browser_controls"'));
  const spec = vm.runInNewContext(line.trim().replace(/,$/, ''), { spec: (name, description, properties, required) => ({ name, description, properties, required }) });
  assert.equal(spec.name, 'browser_controls'); assert.deepEqual(Object.keys(spec.properties), []); assert.equal(spec.required.length, 0);
  const route = source.match(/case "browser_controls": return ([^;]+);/)[1], selected = session(), args = {}, signal = new AbortController().signal;
  let observed;
  const returned = vm.runInNewContext(route, { isolatedBrowser: { controls: (...values) => { observed = values; return 'route'; } }, ctx: { session: selected, signal }, a: args });
  assert.equal(returned, 'route'); assert.equal(observed[0], selected); assert.equal(observed[1], args); assert.equal(observed[2].signal, signal);
});

test('actual transport wires private CDP controls to mouse/keyboard only with masked safe action evidence', async () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'owned-controls-')); fs.chmodSync(root, 0o700);
  const sourceRoot = path.join(root, 'source'), workspace = path.join(root, 'workspace'), stateRoot = path.join(root, 'state');
  for (const dir of [sourceRoot, workspace, stateRoot, path.join(sourceRoot, '.local'), path.join(root, 'deps')]) fs.mkdirSync(dir, { mode: 0o700 });
  const pins = { version: 1 };
  for (const [name, body] of [['puppeteer', 'export default globalThis.__ownedControlsFake;\n'], ['chrome', 'UNEXECUTED_CHROME'], ['ffmpeg', 'UNEXECUTED_ENCODER']]) {
    const file = path.join(root, 'deps', name + (name === 'puppeteer' ? '.mjs' : '')); fs.writeFileSync(file, body, { mode: 0o700 }); pins[name] = { path: file, sha256: hash(body) };
  }
  fs.writeFileSync(path.join(sourceRoot, '.local/browser-installation.json'), JSON.stringify(pins), { mode: 0o600 });
  const f = fixture(), browser = new EventEmitter(), page = new EventEmitter(), cdp = new EventEmitter(); let url = 'about:blank';
  Object.assign(page, { url: () => url, mainFrame: () => page, setDefaultTimeout() {}, setDefaultNavigationTimeout() {}, createCDPSession: async () => cdp,
    setBypassServiceWorker: async () => {}, setRequestInterception: async () => {}, goto: async value => { url = value; page.emit('framenavigated', page); },
    mouse: { click: async (x, y) => { f.facts.inputs.push(['click', x, y]); f.state.focused = true; }, move: async () => {}, wheel: async () => {} },
    keyboard: { type: async value => f.facts.inputs.push(['type', value]), down: async () => {}, up: async () => {}, press: async () => {} } });
  cdp.send = async (method, args = {}) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'top-frame', url } } };
    if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 1280, clientHeight: 900, scale: 1 } };
    if (['DOM.enable', 'Accessibility.enable', 'Browser.setDownloadBehavior', 'Page.setInterceptFileChooserDialog', 'Network.enable'].includes(method)) return {};
    return f.send(method, args);
  };
  Object.assign(browser, { connected: true, pages: async () => [page], process: () => ({ pid: 12345 }), target: () => ({ createCDPSession: async () => ({ send: cdp.send, detach: async () => {} }) }),
    defaultBrowserContext: () => ({ overridePermissions: async () => {} }), close: async () => { browser.connected = false; browser.emit('disconnected'); } });
  globalThis.__ownedControlsFake = { launch: async () => browser };
  try {
    const handle = await launchIsolatedBrowser({ sourceRoot, workspace, state: stateRoot, width: 1280, origin });
    const s = await handle.controls({ sessionID }); await handle.controlAction(action(s, 'textbox', { action: 'type', text: 'SECRET_TYPED_VALUE' }), { sessionID });
    assert.deepEqual(f.facts.inputs, [['click', 140, 65], ['type', 'SECRET_TYPED_VALUE']]);
    const marker = JSON.parse(fs.readFileSync(path.join(stateRoot, 'browser-runs/current.json'), 'utf8'));
    const log = fs.readFileSync(path.join(marker.run, 'actions.jsonl'), 'utf8'); assert.match(log, /control_type/); assert.doesNotMatch(log, /SECRET|input-ax|backendNode/);
    const s2 = await handle.controls({ sessionID }); cdp.emit('DOM.documentUpdated'); await assert.rejects(handle.controlAction(action(s2, 'button'), { sessionID }), /fresh same-session/);
    assert.ok(f.facts.commands.every(([method]) => !method.startsWith('Runtime.') && !/querySelector|focus|setValue|OuterHTML/.test(method)));
    await handle.close(); assert.equal(fs.existsSync(path.join(stateRoot, 'browser-runs/current.json')), false);
  } finally { delete globalThis.__ownedControlsFake; fs.rmSync(root, { recursive: true, force: true }); }
});


test('declared CDP tristate strings map exactly and wrong types or other strings refuse', async () => {
  for (const property of ['checked', 'pressed']) for (const value of ['true', 'false', 'mixed']) {
    const f = fixture({ hook(method, args) {
      if (method === 'Accessibility.getPartialAXTree' && args.backendNodeId === 3) return { nodes: [{ nodeId: 'button-ax', backendDOMNodeId: 3, ignored: false, frameId: 'top-frame', role: { value: 'button' }, name: { value: 'Save note' }, properties: [{ name: property, value: { type: 'tristate', value } }] }] };
    } }), s = await observe(f);
    assert.equal(target(s, 'button').states[property], value === 'mixed' ? 'mixed' : value === 'true');
  }
  for (const bad of [{ type: 'boolean', value: 'false' }, { type: 'tristate', value: false }, { type: 'tristate', value: 'FALSE' }, { type: 'tristate', value: 'yes' }, { value: 'true' }]) {
    const f = fixture({ hook(method, args) { if (method === 'Accessibility.getPartialAXTree' && args.backendNodeId === 3) return { nodes: [{ nodeId: 'button-ax', backendDOMNodeId: 3, ignored: false, frameId: 'top-frame', role: { value: 'button' }, name: { value: 'Save note' }, properties: [{ name: 'checked', value: bad }] }] }; } });
    await assert.rejects(observe(f), /tristate/); assert.deepEqual(f.facts.inputs, []);
  }
});

test('actual runtime Browser guidance permits only deterministic controls and preserves the native Computer sentence', () => {
  const current = fs.readFileSync(new URL('../runtime.mjs', import.meta.url), 'utf8');
  const nativeBaseline = "Computer control enabled; each observation requires exactly one AgentAU native image-analysis response. Raw OS AX metadata supplies bounded target IDs/frames, with no local OCR or inference. Only AgentAU-selected current IDs can authorize native target revalidation and ordinary mouse/keyboard events. Vision-only boxes are informational and cannot authorize input. Keyboard input requires the same observed focused target. Actions consume the observation; observe again to verify the actual outcome. Capture/interpretation/positioning/input acceptance remain distinct. ";
  const extract = source => source.slice(source.indexOf('function system(s) {'), source.indexOf('function modelMessages('));
  const execute = source => vm.runInNewContext(extract(source) + ';system(s)', { projectTaskGuidance: () => 'Synthetic project', projectNotesGuidance, shellGuidance, PROJECT: {}, skillDiscoverySnapshot: () => ({items:[],status:'ready',cached:true,pending:false}), s: { loadedSkills: [], browserEnabled: true, computerEnabled: true } });
  const actual = execute(current);
  const native = value => value.slice(value.indexOf('Computer control '), value.indexOf('Isolated preview browser '));
  assert.equal(native(actual), nativeBaseline); assert.match(actual, /browser_controls/); assert.match(actual, /browser_previews/);
  assert.match(actual, /image estimates are informational and cannot authorize actions/); assert.doesNotMatch(actual.slice(actual.indexOf('Isolated preview browser ')), /One AgentAU image analysis is required|No DOM,/);
});


test('focused select-all survives reobservation and replacement typing without another collapsing click', async () => {
  const f = fixture({ state: { value: 'Original nonempty note' } });
  let s = await observe(f); await f.controls.act(action(s, 'textbox'), { sessionID });
  s = await observe(f); await f.controls.act(action(s, 'textbox', { action: 'key', key: 'Meta+A' }), { sessionID });
  assert.equal(f.state.selectionAll, true);
  s = await observe(f); await f.controls.act(action(s, 'textbox', { action: 'type', text: 'Replacement note' }), { sessionID });
  assert.deepEqual(f.facts.inputs, [['click', 140, 65], ['key', 'Meta+A'], ['type', 'Replacement note']]);
  assert.equal(f.state.value, 'Replacement note');
  const after = await observe(f); assert.equal(target(after, 'textbox').value, 'Replacement note');
});
