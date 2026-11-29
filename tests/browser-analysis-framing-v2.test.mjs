import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserObservationLease } from '../browser-observation-contract.mjs';
const context = { browserEpoch: 'a'.repeat(32), pageID: 'mixed-prose', generation: 0, url: 'http://127.0.0.1:4527/', width: 1280, height: 900, deviceScaleFactor: 1 };
function sample() {
  const png = Buffer.alloc(33); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png); png.writeUInt32BE(13, 8); png.write('IHDR', 12); png.writeUInt32BE(1280, 16); png.writeUInt32BE(900, 20);
  const lease = createBrowserObservationLease({ sessionID: 'mixed-prose' }), { capture } = lease.prepare(png, context);
  const payload = JSON.stringify({ version: 1, observationID: capture.observationID, imageSHA256: capture.imageSHA256, summary: 'Synthetic point', targets: [{ description: 'point', x: 5, y: 10 }] });
  return { lease, capture, fenced: '```json\n' + payload + '\n```' };
}
function reject(f, content) {
  const response = { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] };
  assert.throws(() => f.lease.accept(response), /Invalid browser analysis framing/);
  assert.throws(() => f.lease.consume({ action: 'reload', observationID: f.capture.observationID }, context));
}
await test('complete JSON literal prefix lines mixed with prose refuse before any authority', () => {
  for (const literal of ['null', 'true', 'false']) for (const newline of ['\n', '\r\n', '\r']) {
    const f = sample(); reject(f, literal + newline + 'A note:\n' + f.fenced);
  }
});
await test('complete JSON literal suffix lines mixed with prose refuse before any authority', () => {
  for (const literal of ['true', 'false', 'null']) for (const newline of ['\n', '\r\n', '\r']) {
    const f = sample(); reject(f, f.fenced + '\nA note:' + newline + literal + '\n');
  }
});
