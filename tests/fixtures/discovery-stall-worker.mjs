import fs from 'node:fs';
import { parentPort } from 'node:worker_threads';
fs.readdirSync = () => { parentPort.postMessage({ fixtureStallEntered: true }); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); };
await import('../../discovery-worker.mjs');
