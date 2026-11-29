import { parentPort, workerData } from 'node:worker_threads';
import { runDiscoveryJob } from './discovery-files.mjs';
const codes = new Set(['invalid_request', 'outside_scope', 'missing', 'unavailable', 'bound']);
parentPort.on('message', message => {
  if (!message || !Number.isSafeInteger(message.id) || message.id <= 0 || Buffer.byteLength(JSON.stringify(message)) > 32768) return;
  try {
    const result = runDiscoveryJob(workerData, message.job);
    if (Buffer.byteLength(JSON.stringify(result)) > 4194304) throw Error('bound');
    parentPort.postMessage({ id: message.id, ok: true, result });
  } catch (e) {
    const code = codes.has(e.discoveryCode) ? e.discoveryCode : e.code === 'ENOENT' ? 'missing' : 'unavailable';
    parentPort.postMessage({ id: message.id, ok: false, code });
  }
});
