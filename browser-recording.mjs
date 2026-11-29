import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';

export function createBrowserRecorder({ cdp, spawnEncoder, directory, record = async () => {}, now = () => performance.now(), durationMs = 120000, maxBytes = 64 * 1024 * 1024, commandTimeoutMs = 20000, exitTimeoutMs = 10000 }) {
  let current = null, last = { status: 'off' };
  const bounded = (promise, milliseconds) => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Recording deadline exceeded')), milliseconds); })]).finally(() => clearTimeout(timer));
  };
  function state() { return current ? { status: current.stopping ? 'stopping' : 'recording', frames: current.frames, sourceFrames: current.sourceFrames, droppedFrames: current.droppedFrames, bytes: current.bytes } : { ...last }; }
  async function stop() {
    if (!current) return { ...last };
    const c = current;
    if (c.stopping) return c.stopping;
    c.stopping = (async () => {
      clearInterval(c.timer); cdp.off('Page.screencastFrame', c.listener);
      try { await bounded(cdp.send('Page.stopScreencast'), commandTimeoutMs); } catch { c.failure ||= 'capture_stop_failed'; }
      c.process.stdin.end();
      let timeout;
      const exited = await Promise.race([c.exit.then(async code => { await c.outputClosed; return code; }), new Promise(resolve => { timeout = setTimeout(() => resolve(null), exitTimeoutMs); })]);
      clearTimeout(timeout);
      if (exited === null) { c.failure ||= 'encoder_exit_unknown'; throw Error('Owned recording encoder exit is unknown'); }
      const info = { status: !c.failure && exited === 0 && c.frames > 0 && c.bytes > 0 ? 'completed' : 'failed',
        file: path.basename(c.file), format: 'webm', fps: 10, elapsedMs: Math.max(0, Math.round(now() - c.started)),
        frames: c.frames, sourceFrames: c.sourceFrames, repeatedFrames: c.repeatedFrames, droppedFrames: c.droppedFrames,
        bytes: c.bytes, sha256: c.hash.digest('hex'), encoderExit: exited,
        ...(c.failure ? { failureCode: c.failure } : {}), playbackAcceptance: 'pending' };
      await record({ operation: 'recording_stop', encoderPID: c.process.pid ?? null, ...info });
      current = null; last = info; return { ...info };
    })();
    return c.stopping;
  }
  return {
    state, stop,
    async start() {
      if (current) throw Error('One recording is already active or its exit is unknown');
      const file = path.join(directory, 'page-' + randomBytes(12).toString('hex') + '.webm');
      const output = fs.createWriteStream(file, { flags: 'wx', mode: 0o600 });
      const process = spawnEncoder();
      const c = { process, file, output, frames: 0, sourceFrames: 0, repeatedFrames: 0, lastSequence: 0, droppedFrames: 0, bytes: 0, started: now(), hash: createHash('sha256'), latest: null, blocked: false, failure: null };
      const terminate = () => { if (!c.terminationRequested) { c.terminationRequested = true; process.kill('SIGTERM'); } };
      current = c;
      c.outputClosed = new Promise(resolve => { output.once('close', resolve); output.on('error', () => { c.failure ||= 'recording_write_failed'; terminate(); }); });
      c.exit = new Promise(resolve => { process.once('close', code => { output.end(); resolve(code ?? -1); }); process.once('error', () => { c.failure ||= 'encoder_spawn_failed'; output.end(); resolve(-1); }); });
      process.stderr.on('data', () => {});
      process.stdout.on('data', chunk => {
        if (c.bytes + chunk.length > maxBytes) { c.failure ||= 'recording_byte_limit'; terminate(); return; }
        c.bytes += chunk.length; c.hash.update(chunk);
        if (!output.write(chunk)) { process.stdout.pause(); output.once('drain', () => process.stdout.resume()); }
      });
      process.stdin.on('error', () => { c.failure ||= 'encoder_input_failed'; });
      process.stdin.on('drain', () => { c.blocked = false; });
      c.listener = frame => {
        void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => { c.failure ||= 'frame_ack_failed'; });
        if (typeof frame.data !== 'string' || frame.data.length > 13_333_336 || !/^[A-Za-z0-9+/]*={0,2}$/.test(frame.data)) { c.failure ||= 'invalid_recording_frame'; return; }
        const bytes = Buffer.from(frame.data, 'base64');
        if (bytes.length < 33 || bytes.length > 10_000_000) { c.failure ||= 'invalid_recording_frame'; return; }
        c.latest = bytes; c.sourceFrames++;
      };
      cdp.on('Page.screencastFrame', c.listener);
      c.timer = setInterval(() => {
        if (c.failure || now() - c.started >= durationMs) { void stop().catch(() => {}); return; }
        if (!c.latest) return;
        if (c.blocked) { c.droppedFrames++; return; }
        if (c.lastSequence === c.sourceFrames) c.repeatedFrames++;
        c.lastSequence = c.sourceFrames; c.frames++; c.blocked = !process.stdin.write(c.latest);
      }, 100);
      try {
        await record({ operation: 'recording_start', encoderPID: process.pid ?? null, file: path.basename(file), durationLimitMs: durationMs, byteLimit: maxBytes });
        await bounded(cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 }), commandTimeoutMs);
      }
      catch { c.failure = 'capture_start_failed'; await stop(); throw Error('Page recording could not start'); }
      return { status: 'recording', format: 'webm', fps: 10, durationLimitMs: durationMs, byteLimit: maxBytes,
        scope: 'Owned isolated page only; no physical screen or audio', playbackAcceptance: 'pending' };
    },
  };
}
