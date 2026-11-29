import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const deny = () => { throw Error('This fixture forbids actual processes, sockets, providers and browsers'); };
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) child[name] = deny;
net.Socket.prototype.connect = deny;
net.Server.prototype.listen = deny;
globalThis.fetch = deny;
syncBuiltinESMExports();

const source = fs.readFileSync(new URL('../browser-transport.mjs', import.meta.url), 'utf8');
function between(start, end) {
  assert.equal(source.split(start).length, 2, 'one exact production branch');
  const first = source.indexOf(start) + start.length, last = source.indexOf(end, first);
  assert.ok(last >= first, 'the production branch has its bounded end');
  return source.slice(first, last);
}
function fixture(kind, rejectPress = false) {
  const calls = [], failure = Error('Synthetic keyboard rejection');
  let usableCalls = 0;
  const record = (method, args) => {
    assert.ok(calls.length < 16, 'bounded fake input');
    calls.push({ method, args: structuredClone(args) });
  };
  const page = { keyboard: {
    async down(...args) { record('down', args); },
    async press(...args) { record('press', args); if (rejectPress) throw failure; },
    async up(...args) { record('up', args); },
  } };
  const usable = () => { usableCalls++; };
  let invoke;
  if (kind === 'controls') {
    const body = between('key: key => deadline((async () => {\n', "\n        })(), 15000, 'Browser input outcome unknown')");
    invoke = new Function('page', 'usable', 'return async key => {' + body + '\n};')(page, usable);
  } else {
    const body = between("          if (plan.action === 'key') {\n", "\n          }\n        })(), 15000, 'Browser input outcome unknown')");
    const action = new Function('page', 'return async plan => {' + body + '\n};')(page);
    invoke = key => action({ action: 'key', key });
  }
  return { calls, invoke, failure, usableCalls: () => usableCalls };
}

await test('actual inner dispatch branches use one fixed editor command only for the two existing select-all chords', async () => {
  for (const kind of ['controls', 'legacy-gated']) for (const [key, modifier] of [['Meta+A', 'Meta'], ['Control+A', 'Control']]) {
    const f = fixture(kind);
    await f.invoke(key);
    assert.deepEqual(f.calls, [
      { method: 'down', args: [modifier] },
      { method: 'press', args: ['A', { commands: ['selectAll'] }] },
      { method: 'up', args: [modifier] },
    ]);
    assert.equal(f.usableCalls(), kind === 'controls' ? 1 : 0);
  }
});

await test('ordinary keys retain one-argument presses and their original modifier sequence', async () => {
  const cases = [
    ['Enter', [{ method: 'press', args: ['Enter'] }]],
    ['ArrowLeft', [{ method: 'press', args: ['ArrowLeft'] }]],
    ['Shift+Tab', [{ method: 'down', args: ['Shift'] }, { method: 'press', args: ['Tab'] }, { method: 'up', args: ['Shift'] }]],
    ['Meta+Enter', [{ method: 'down', args: ['Meta'] }, { method: 'press', args: ['Enter'] }, { method: 'up', args: ['Meta'] }]],
    ['Control+Enter', [{ method: 'down', args: ['Control'] }, { method: 'press', args: ['Enter'] }, { method: 'up', args: ['Control'] }]],
  ];
  for (const kind of ['controls', 'legacy-gated']) for (const [key, expected] of cases) {
    const f = fixture(kind);
    await f.invoke(key);
    assert.deepEqual(f.calls, expected);
    assert.equal(f.calls.some(call => call.args.length > 1), false);
  }
});

await test('a rejected select-all press releases the modifier and propagates the failure without replay', async () => {
  for (const kind of ['controls', 'legacy-gated']) for (const [key, modifier] of [['Meta+A', 'Meta'], ['Control+A', 'Control']]) {
    const f = fixture(kind, true);
    await assert.rejects(f.invoke(key), error => error === f.failure);
    assert.deepEqual(f.calls, [
      { method: 'down', args: [modifier] },
      { method: 'press', args: ['A', { commands: ['selectAll'] }] },
      { method: 'up', args: [modifier] },
    ]);
    assert.equal(f.calls.filter(call => call.method === 'press').length, 1);
  }
});
