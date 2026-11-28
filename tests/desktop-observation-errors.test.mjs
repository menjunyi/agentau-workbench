import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createDesktopController } from '../desktop-controller.mjs';

function fixture(capture) {
  let analyses = 0;
  const controller = createDesktopController({
    capture,
    analyse: () => { analyses++; throw Error('Capture failure must not reach image analysis'); },
    action: () => { throw Error('Capture failure must not submit input'); },
    authorize: () => { throw Error('Capture failure must not issue a permit'); },
  });
  return { controller, session: { id: 'desktop-error-fixture', computerEnabled: true }, analyses: () => analyses };
}

test('known portable capture errors expose a fixed reason and recovery without creating authority', async () => {
  for (const [code, message, hint] of [
    ['foreground_window_outside_primary', /extends beyond the primary display/, /Restore or move/],
    ['foreground_window_changed', /changed during capture/, /Keep the target window in front/],
    ['foreground_window_unavailable', /no foreground window/, /Bring the target window/],
    ['foreground_geometry_unavailable', /visible bounds could not be verified/, /Restore the target window/],
    ['desktop_locked', /locked or unavailable/, /Unlock the desktop/],
  ]) {
    const f = fixture(async () => ({ error: 'untrusted private helper detail', errorCode: code }));
    const result = await f.controller.observe(f.session);
    assert.equal(result.errorStage, code);
    assert.match(result.errorMessage, message);
    assert.match(result.recoveryHint, hint);
    assert.equal(result.inputSubmitted, false);
    assert.equal(f.controller.state(f.session.id).available, false);
    assert.equal(f.analyses(), 0);
    assert.doesNotMatch(JSON.stringify(result), /untrusted private helper detail/);
    await assert.rejects(f.controller.act(f.session, { action: 'click', observationID: 'missing', targetID: 'missing' }));
  }
});

test('existing helpers retain specific known geometry and focus errors', async () => {
  for (const [error, stage] of [
    ['The foreground window must be fully on the primary display', 'foreground_window_outside_primary'],
    ['The foreground window changed during observation', 'foreground_window_changed'],
  ]) {
    const f = fixture(async () => ({ error }));
    assert.equal((await f.controller.observe(f.session)).errorStage, stage);
  }
});

test('unknown helper text and transport stderr do not enter user-visible capture diagnostics', async () => {
  for (const capture of [
    async () => ({ error: 'secret-from-window-or-stderr', errorCode: 'not-a-known-code', recoveryHint: 'unsafe' }),
    async () => { throw Error('Portable desktop helper failed: secret-from-window-or-stderr'); },
  ]) {
    const f = fixture(capture);
    const result = await f.controller.observe(f.session);
    assert.doesNotMatch(JSON.stringify(result), /secret-from-window-or-stderr|unsafe/);
    assert.equal(result.inputSubmitted, false);
    assert.equal(f.controller.state(f.session.id).available, false);
  }
});

test('cancellation remains cancellation instead of a recoverable observation error', async () => {
  const abort = new AbortController();
  const f = fixture(async () => { abort.abort(Error('Fixture Stop')); abort.signal.throwIfAborted(); });
  await assert.rejects(f.controller.observe(f.session, { signal: abort.signal }), /Fixture Stop/);
  assert.equal(f.controller.state(f.session.id).available, false);
});

test('the tool result visibly includes its reason and recovery as plain text', () => {
  const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function toolErrorText(');
  const end = source.indexOf('function renderEvent(', start);
  const format = vm.runInNewContext(source.slice(start, end) + '\ntoolErrorText');
  assert.equal(format({ error: 'Capture failed', errorMessage: 'The foreground window changed during capture.',
    recoveryHint: 'Keep the target window in front, then observe again.' }),
  'Tool returned an error: The foreground window changed during capture.\nKeep the target window in front, then observe again.');
  assert.equal(format({ error: 'Existing tool error' }), 'Tool returned an error: Existing tool error');
  assert.equal(format({ error: 'Bounded fallback', errorMessage: 'x'.repeat(1001), recoveryHint: 'x'.repeat(1001) }),
    'Tool returned an error: Bounded fallback');
  assert.match(source, /node\("div", toolErrorText\(r\), "tool-outcome"\)/);
});
