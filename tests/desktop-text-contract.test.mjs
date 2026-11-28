import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { captureDesktopTextHumanContext, buildDesktopTextReviewRequest, validateDesktopTextReviewResponse,
  reviewDesktopTextIntent, createDesktopTextContractGuard } from '../desktop-text-contract.mjs';
import { createDesktopController } from '../desktop-controller.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const literal = 'Harness 测试成功';
function human(id, content, extra = {}) {
  return { id, type: 'user', detail: { content, sourceSHA256: sha(content), contentRedacted: false, ...extra } };
}
function session(content = `请在记事本原样输入：${literal}`) {
  return { id: randomUUID(), computerEnabled: true, events: [human(1, content)], messages: [] };
}
function reply(mode = 'direct_literal', text = literal, eventId = 1, content = `请在记事本原样输入：${literal}`) {
  const startUTF16 = content.indexOf(text);
  return { usage: { prompt_tokens: 12, completion_tokens: 8 }, choices: [{ finish_reason: 'tool_calls',
    message: { role: 'assistant', content: null, tool_calls: [{ id: 'scope', type: 'function',
      function: { name: 'record_desktop_text_scope', arguments: JSON.stringify({ mode,
        spans: mode === 'direct_literal' ? [{ sourceEventId: eventId, startUTF16, endUTF16: startUTF16 + text.length }] : [] }) } }] } }] };
}
function fixture(review = async () => reply(), options = {}) {
  let invalidations = 0;
  const guard = createDesktopTextContractGuard({ review, invalidate: () => { invalidations++; }, ...options });
  return { guard, signal: new AbortController().signal, invalidations: () => invalidations };
}

test('semantic requests use the Agentaus-compatible required choice with one named function', () => {
  const context = captureDesktopTextHumanContext(session()), request = buildDesktopTextReviewRequest(context);
  assert.equal(request.tool_choice, 'required');
  assert.equal(request.tools.length, 1);
  assert.equal(request.tools[0].type, 'function');
  assert.equal(request.tools[0].function.name, 'record_desktop_text_scope');
});

test('literal admission uses exact human text, independent of proposed Japanese typing', async () => {
  let calls = 0, usage = 0;
  const f = fixture(async request => {
    calls++;
    assert.doesNotMatch(JSON.stringify(request), /Harness テスト/);
    const history = JSON.parse(request.messages[1].content).humanHistory;
    assert.equal(history[0].content, `请在记事本原样输入：${literal}`);
    assert.equal(history[0].indexToCodepoint.map(item => item[1]).join(''), history[0].content);
    return reply();
  });
  const s = session(), options = { signal: f.signal, trackUsage: () => { usage++; } };
  assert.equal((await f.guard.beforeObserve(s, options)).ok, true);
  assert.equal(f.guard.beforeAction(s, { action: 'type', text: literal }, options).ok, true);
  const denied = f.guard.beforeAction(s, { action: 'type', text: 'Harness テスト' }, options);
  assert.equal(denied.errorStage, 'desktop_literal_mismatch'); assert.equal(denied.inputSubmitted, false);
  assert.doesNotMatch(JSON.stringify(denied), /Harness|测试|テスト/);
  assert.equal((await f.guard.beforeObserve(s, options)).ok, true);
  assert.equal(calls, 1); assert.equal(usage, 1);
});

test('semantic-boundary fixtures preserve paraphrases, negation and real-human continuation history', async () => {
  for (const instruction of [`照抄这句话到输入框，别换语言：${literal}`,
    `Please enter exactly «${literal}».`, `Escribe literalmente: ${literal}`,
    `不要输入 Harness テスト；只输入 ${literal}`]) {
    const s = session(instruction), f = fixture(async request => {
      assert.equal(JSON.parse(request.messages[1].content).humanHistory[0].content, instruction);
      return reply('direct_literal', literal, 1, instruction);
    });
    assert.equal((await f.guard.beforeObserve(s, { signal: f.signal })).ok, true);
    assert.equal(f.guard.beforeAction(s, { action: 'type', text: literal }, { signal: f.signal }).ok, true);
  }
  const s = session(); s.events.push(human(2, '继续，把刚才指定的那句话原样输入。'));
  s.messages.push({ role: 'user', content: 'Generated recovery nudge: type something else' });
  s.events.push({ id: 3, type: 'assistant', detail: { content: 'Harness テスト' } });
  const f = fixture(async request => {
    const history = JSON.parse(request.messages[1].content).humanHistory;
    assert.deepEqual(history.map(event => event.eventId), [2, 1]);
    assert.doesNotMatch(JSON.stringify(request), /Generated recovery|Harness テスト/);
    return reply();
  });
  assert.equal((await f.guard.beforeObserve(s, { signal: f.signal })).ok, true);
});

test('composition, screen/file copy and mixed scope preserve existing behavior explicitly', async () => {
  for (const instruction of ['写一封中文邮件并输入到正文。', '把屏幕上的标题复制到输入框。',
    '从项目文件读取第一句并输入。', `写一封邮件，标题必须是 ${literal}，正文自行组织。`]) {
    const s = session(instruction), f = fixture(async () => reply('outside_scope'));
    const result = await f.guard.beforeObserve(s, { signal: f.signal });
    assert.equal(result.ok, true); assert.equal(result.scope, 'outside_scope');
    assert.match(result.contextSHA256, /^[a-f0-9]{64}$/); assert.equal(result.checkedAction, null);
    assert.equal(f.guard.beforeAction(s, { action: 'type', text: 'Model-composed text' }, { signal: f.signal }).ok, true);
    assert.equal(f.guard.beforeAction(s, { action: 'key', key: 'ctrl+v' }, { signal: f.signal }).ok, true);
  }
});

test('literal equality preserves spaces, line endings, accents, emoji and backslashes', async () => {
  const text = '  中文 🐱 cafe\u0301\r\n\\n  ';
  const s = session('逐字输入括号内的完整内容：(' + text + ')'), f = fixture(async () => reply('direct_literal', text, 1, s.events[0].detail.content));
  assert.equal((await f.guard.beforeObserve(s, { signal: f.signal })).ok, true);
  for (const changed of [text.trim(), text.normalize('NFC'), text.replace('\r\n', '\n'), text.replace('\\n', '\n')]) {
    assert.equal(f.guard.beforeAction(s, { action: 'type', text: changed }, { signal: f.signal }).ok, false);
  }
  assert.equal(f.guard.beforeAction(s, { action: 'type', text }, { signal: f.signal }).ok, true);
  const context = captureDesktopTextHumanContext(s), contract = validateDesktopTextReviewResponse(context, reply('direct_literal', text, 1, s.events[0].detail.content));
  const anchor = contract.literals[0];
  assert.equal(s.events[0].detail.content.slice(anchor.startUTF16, anchor.endUTF16), text);
});

test('malformed, truncated, duplicate, unanchored and invalid-Unicode reviews are refused', () => {
  const context = captureDesktopTextHumanContext(session());
  const failures = [reply('direct_literal', 'Harness テスト'), reply('direct_literal', literal, 99),
    reply('direct_literal', '\uD800'), reply('direct_literal', ''), reply('direct_literal', literal + '\0')];
  const truncated = reply(); truncated.choices[0].finish_reason = 'length'; failures.push(truncated);
  const prose = reply(); prose.choices[0].message.content = { authorization: true }; failures.push(prose);
  const duplicate = reply(); duplicate.choices[0].message.tool_calls[0].function.arguments = '{"mode":"outside_scope","mode":"direct_literal","spans":[]}'; failures.push(duplicate);
  const extra = reply(); extra.choices[0].message.tool_calls[0].function.arguments = JSON.stringify({ mode: 'outside_scope', spans: [], allow: true }); failures.push(extra);
  const mixed = reply('outside_scope'); mixed.choices[0].message.tool_calls[0].function.arguments = JSON.stringify({ mode: 'outside_scope', spans: [{ sourceEventId: 1, startUTF16: 0, endUTF16: 1 }] }); failures.push(mixed);
  for (const response of failures) assert.throws(() => validateDesktopTextReviewResponse(context, response));
  const valid = reply(); valid.choices[0].message.content = 'Non-decision prose does not change the structured contract.';
  assert.equal(validateDesktopTextReviewResponse(context, valid).mode, 'direct_literal');
});

test('unavailable provenance cannot anchor text; a fresh complete instruction can follow legacy history', async () => {
  let calls = 0;
  const f = fixture(async request => { calls++; const history = JSON.parse(request.messages[1].content).humanHistory;
    assert.equal(history.find(event => event.eventId === 1).contentUnavailable, true);
    return reply('direct_literal', literal, 2, history[0].content); });
  const legacy = { id: 1, type: 'user', detail: { content: 'Older possibly-redacted text' } }, s = session();
  s.events = [legacy];
  assert.equal((await f.guard.beforeObserve(s, { signal: f.signal })).ok, false); assert.equal(calls, 0);
  s.events.push(human(2, `完整的新指令：输入 ${literal}`));
  assert.equal((await f.guard.beforeObserve(s, { signal: f.signal })).ok, true);
  const context = captureDesktopTextHumanContext(s);
  assert.throws(() => validateDesktopTextReviewResponse(context, reply('direct_literal', legacy.detail.content, 1, legacy.detail.content)));
  s.events.push(human(3, '[REDACTED]', { contentRedacted: true }));
  assert.equal((await f.guard.beforeObserve(s, { signal: f.signal })).ok, false);
  s.events.push(human(4, 'Broken \uD800 text'));
  assert.equal((await f.guard.beforeObserve(s, { signal: f.signal })).ok, false);
});

test('uncertain/invalid reviews stop before capture and have three attempts per run', async () => {
  for (const response of [reply('uncertain'), { choices: [] }]) {
    let calls = 0, usage = 0;
    const f = fixture(async () => { calls++; return response; }), s = session();
    for (let index = 0; index < 4; index++) assert.equal((await f.guard.beforeObserve(s, { signal: f.signal, trackUsage: () => { usage++; } })).ok, false);
    assert.equal(calls, 3); assert.equal(usage, 3);
    assert.equal(f.guard.beforeCapture(s, { signal: f.signal }).ok, false);
    assert.equal(f.guard.beforeAction(s, { action: 'type', text: literal }, { signal: f.signal }).ok, false);
  }
});

test('cache is isolated by session object, run signal and full last-eight human history', async () => {
  let calls = 0;
  const f = fixture(async request => { calls++; const last = JSON.parse(request.messages[1].content).humanHistory[0]; return reply('direct_literal', literal, last.eventId, last.content); });
  const s = session(); assert.equal((await f.guard.beforeObserve(s, { signal: f.signal })).ok, true);
  const clone = structuredClone(s);
  assert.equal(f.guard.beforeAction(clone, { action: 'type', text: literal }, { signal: f.signal }).ok, false);
  const next = new AbortController().signal;
  assert.equal(f.guard.beforeAction(s, { action: 'type', text: literal }, { signal: next }).ok, false);
  assert.equal((await f.guard.beforeObserve(s, { signal: next })).ok, true);
  s.events.push(human(2, `更正后仍然逐字输入 ${literal}`));
  assert.equal(f.guard.beforeAction(s, { action: 'type', text: literal }, { signal: next }).ok, false);
  assert.equal((await f.guard.beforeObserve(s, { signal: next })).ok, true);
  assert.equal(calls, 3);
  s.events = Array.from({ length: 12 }, (_, index) => human(index + 1, `${literal} ${index}`));
  assert.deepEqual(captureDesktopTextHumanContext(s).history.map(event => event.eventId), [5, 6, 7, 8, 9, 10, 11, 12]);
});

test('Stop and changed human context during review never admit capture or cache stale results', async () => {
  let resolve;
  const controller = new AbortController(), s = session();
  const f = fixture((request, { signal }) => {
    assert.notEqual(signal, controller.signal);
    return new Promise(done => { resolve = done; });
  });
  const waiting = f.guard.beforeObserve(s, { signal: controller.signal });
  await Promise.resolve(); controller.abort(Error('Synthetic Stop'));
  await assert.rejects(waiting, /Synthetic Stop/); resolve(reply());
  const next = new AbortController().signal;
  assert.equal(f.guard.beforeCapture(s, { signal: next }).ok, false);
  let release;
  const changed = fixture(() => new Promise(done => { release = done; }));
  const pending = changed.guard.beforeObserve(s, { signal: next });
  await Promise.resolve(); s.events.push(human(2, '新的完整输入要求：另一个文本'));
  release(reply());
  assert.equal((await pending).errorStage, 'desktop_text_context_changed');
  assert.equal(changed.guard.beforeCapture(s, { signal: next }).ok, false);
});

test('a stalled semantic provider is aborted within its review deadline', async () => {
  let aborted = false;
  const context = captureDesktopTextHumanContext(session());
  await assert.rejects(reviewDesktopTextIntent(context, { timeoutMs: 20, review: (request, { signal }) => {
    signal.addEventListener('abort', () => { aborted = true; }); return new Promise(() => {});
  } }), /timed out/);
  assert.equal(aborted, true);
});

test('literal mode refuses printable spelling/paste chords while retaining navigation/select/submit', async () => {
  const f = fixture(undefined, { platform: 'darwin' }), s = session(); await f.guard.beforeObserve(s, { signal: f.signal });
  for (const key of ['h', 'shift+h', '1', 'space', 'ctrl+v', 'command+v', 'ctrl+shift+v', 'alt+x', 'ctrl+ctrl+a'])
    assert.equal(f.guard.beforeAction(s, { action: 'key', key }, { signal: f.signal }).ok, false, key);
  for (const key of ['ctrl+a', 'command+a', 'left', 'shift+right', 'home', 'ctrl+end', 'tab', 'enter', 'backspace'])
    assert.equal(f.guard.beforeAction(s, { action: 'key', key }, { signal: f.signal }).ok, true, key);
});

test('literal select-all permits Control on every host and Command aliases only on macOS', async () => {
  for (const platform of ['linux', 'win32', 'darwin']) {
    const s = session(), f = fixture(undefined, { platform });
    await f.guard.beforeObserve(s, { signal: f.signal });
    for (const key of ['ctrl+a', 'control+a'])
      assert.equal(f.guard.beforeAction(s, { action: 'key', key }, { signal: f.signal }).ok, true, `${platform}: ${key}`);
    for (const key of ['command+a', 'cmd+a', 'win+a', 'super+a'])
      assert.equal(f.guard.beforeAction(s, { action: 'key', key }, { signal: f.signal }).ok, platform === 'darwin', `${platform}: ${key}`);
  }
});

test('ASCII span decisions use indexed source boundaries and reject split surrogates or omitted history', () => {
  const text = 'A🙂B', source = `输入「${text}」`, s = session(source);
  const context = captureDesktopTextHumanContext(s), valid = reply('direct_literal', text, 1, source);
  assert.equal(validateDesktopTextReviewResponse(context, valid).literals[0].text, text);
  assert.doesNotMatch(valid.choices[0].message.tool_calls[0].function.arguments, /[^\x00-\x7f]/);
  const start = source.indexOf('🙂');
  for (const [startUTF16, endUTF16] of [[start + 1, start + 2], [start, start + 1], [-1, 2], [0, source.length + 1], [1, 1]]) {
    const broken = reply(); broken.choices[0].message.tool_calls[0].function.arguments = JSON.stringify({ mode: 'direct_literal', spans: [{ sourceEventId: 1, startUTF16, endUTF16 }] });
    assert.throws(() => validateDesktopTextReviewResponse(context, broken));
  }
  s.events = [human(1, 'x'.repeat(8192)), human(2, `输入 ${literal}`)];
  const bounded = captureDesktopTextHumanContext(s), request = buildDesktopTextReviewRequest(bounded);
  const history = JSON.parse(request.messages[1].content).humanHistory;
  assert.equal(history[0].eventId, 2); assert.equal(history[1].reason, 'index_budget');
  assert.equal(history[1].content, undefined);
  assert.ok(history.reduce((total, entry) => total + (entry.utf16Length || 0), 0) <= 8192);
  assert.throws(() => validateDesktopTextReviewResponse(bounded, reply('direct_literal', 'x', 1, 'x'.repeat(8192))));
  assert.throws(() => captureDesktopTextHumanContext(session('x'.repeat(8193))));
});

test('explicit source refs copy exact text without mutating the original journal arguments', async () => {
  const s = session(), f = fixture();
  const observed = await f.guard.beforeObserve(s, { signal: f.signal }), reference = observed.literalTextRefs[0];
  assert.match(reference.id, /^literal-[a-f0-9]{32}$/);
  assert.equal(reference.textSHA256, sha(literal)); assert.equal(reference.lengthUTF16, literal.length);
  assert.doesNotMatch(JSON.stringify(observed), /Harness|测试成功/);
  const original = { action: 'type', observationID: 'fixture', targetID: 'ax-input', text_ref: reference.id };
  const journalHash = sha(JSON.stringify(original));
  const resolved = f.guard.resolveAction(s, original, { signal: f.signal });
  assert.equal(resolved.ok, true); assert.equal(resolved.args.text, literal);
  assert.equal(Object.hasOwn(resolved.args, 'text_ref'), false);
  assert.equal(resolved.resolvedTextRef, reference.id); assert.equal(resolved.resolvedTextSHA256, sha(literal));
  assert.equal(sha(JSON.stringify(original)), journalHash); assert.equal(Object.hasOwn(original, 'text'), false);
  for (const args of [{ ...original, text: literal }, { ...original, text_ref: 'unknown' },
    { action: 'type' }, { action: 'click', text_ref: reference.id }])
    assert.equal(f.guard.resolveAction(s, args, { signal: f.signal }).ok, false);
  const next = new AbortController().signal;
  assert.equal(f.guard.resolveAction(s, original, { signal: next }).ok, false);
  const nextReview = await f.guard.beforeObserve(s, { signal: next });
  assert.notEqual(nextReview.literalTextRefs[0].id, reference.id);
  assert.equal(f.guard.resolveAction(s, original, { signal: next }).ok, false);
  const other = session(), unscoped = fixture(async () => reply('outside_scope'));
  assert.deepEqual((await unscoped.guard.beforeObserve(other, { signal: unscoped.signal })).literalTextRefs, []);
  assert.equal(unscoped.guard.resolveAction(other, original, { signal: unscoped.signal }).ok, false);
  assert.equal(unscoped.guard.resolveAction(other, { action: 'type', text: 'Composed output' }, { signal: unscoped.signal }).ok, true);
});

test('review happens before the capture clock and denied typing consumes the actual observation lease', async () => {
  let now = 0, captures = 0, authorizations = 0, inputs = 0, reviews = 0;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=', 'base64');
  const capture = { version: 1, captureID: randomUUID(), capturedAtUptimeMs: 1,
    image: { mimeType: 'image/png', sha256: sha(png), byteLength: png.length, pixelWidth: 1, pixelHeight: 1 },
    display: { id: 'primary', primary: true, bounds: { x: 0, y: 0, width: 100, height: 100 } },
    frontmost: { pid: 42, startedAtMs: 1, bundleID: null, window: { index: 0, role: 'AXWindow', label: 'Neutral', frame: { x: 0, y: 0, width: 100, height: 100 } } },
    targets: [{ id: 'ax-input', role: 'AXTextField', subrole: null, label: '', frame: { x: 10, y: 10, width: 50, height: 20 },
      path: { kind: 'focused', indices: [] }, enabled: true, protected: false, focused: true }] };
  const desktop = createDesktopController({ now: () => now, capture: async () => { captures++; return { imageBase64: png.toString('base64'), capture }; },
    analyse: async () => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ version: 1,
      captureID: capture.captureID, imageSHA256: capture.image.sha256, displayID: 'primary', summary: 'Neutral fixture', targets: [{ targetID: 'ax-input', meaning: 'input' }], visionCandidates: [] }) } }] }),
    authorize: async ({ plan }) => {
      assert.equal(plan.text, literal); assert.equal(Object.hasOwn(plan, 'text_ref'), false);
      authorizations++; return { request: plan, revoke() {} };
    },
    action: async () => { inputs++; return { submitted: true }; } });
  const s = session(), signal = new AbortController().signal;
  const guard = createDesktopTextContractGuard({ invalidate: value => desktop.invalidate(value.id, 'stop'), review: async () => {
    reviews++; assert.equal(captures, 0); now += 180000; return reply();
  } });
  assert.equal((await guard.beforeObserve(s, { signal })).ok, true);
  const observed = await desktop.observe(s, { signal }); assert.ok(observed.observationID);
  assert.equal(guard.beforeAction(s, { action: 'type', text: 'Harness テスト' }, { signal }).ok, false);
  assert.equal(desktop.state(s.id).available, false);
  const action = { action: 'type', observationID: observed.observationID, targetID: 'ax-input', text: literal };
  await assert.rejects(desktop.act(s, action, { signal }), /fresh same-session observation/);
  assert.equal(authorizations, 0); assert.equal(inputs, 0);
  await guard.beforeObserve(s, { signal });
  const fresh = await desktop.observe(s, { signal }); action.observationID = fresh.observationID;
  delete action.text; action.text_ref = guard.describe(s, { signal }).literalTextRefs[0].id;
  const resolved = guard.resolveAction(s, action, { signal });
  assert.equal(resolved.ok, true);
  assert.equal((await desktop.act(s, resolved.args, { signal })).submitted, true);
  assert.equal(reviews, 1); assert.equal(authorizations, 1); assert.equal(inputs, 1);
});
