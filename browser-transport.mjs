import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { validBrowserURL, BROWSER_IMAGE_LIMIT } from './browser-observation-contract.mjs';
import { createBrowserRecorder } from './browser-recording.mjs';
import { createOwnedBrowserControls } from './browser-controls.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function safeFile(file, maxBytes, ownerOnly = false) {
  if (!path.isAbsolute(file) || path.resolve(file) !== file) throw Error('Unsafe browser installation path');
  const chain = []; let parent = path.dirname(file);
  for (;;) {
    const st = fs.lstatSync(parent);
    if (!st.isDirectory() || st.isSymbolicLink()) throw Error('Unsafe browser installation ancestor');
    chain.push([parent, st.dev, st.ino]);
    const next = path.dirname(parent); if (next === parent) break; parent = next;
  }
  const leaf = fs.lstatSync(file);
  if (!leaf.isFile() || leaf.isSymbolicLink()) throw Error('Browser installation must be regular');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.dev !== leaf.dev || st.ino !== leaf.ino || st.nlink !== 1 || st.size > maxBytes || (st.mode & 0o022) || ownerOnly && (st.uid !== process.getuid() || (st.mode & 0o777) !== 0o600)) throw Error('Unsafe browser installation file');
    for (const [dir, dev, ino] of chain) { const actual = fs.lstatSync(dir); if (!actual.isDirectory() || actual.isSymbolicLink() || actual.dev !== dev || actual.ino !== ino) throw Error('Browser installation ancestor changed'); }
    const buffer = Buffer.alloc(st.size + 1); let offset = 0;
    while (offset < buffer.length) { const count = fs.readSync(fd, buffer, offset, buffer.length - offset, offset); if (!count) break; offset += count; }
    const bytes = buffer.subarray(0, offset), after = fs.fstatSync(fd);
    if (bytes.length !== st.size || st.ino !== after.ino || st.dev !== after.dev || st.mtimeMs !== after.mtimeMs || st.ctimeMs !== after.ctimeMs) throw Error('Browser installation file changed');
    return bytes;
  } finally { fs.closeSync(fd); }
}
export function readBrowserInstallation(sourceRoot, workspace, state) {
  const file = path.join(sourceRoot, '.local/browser-installation.json');
  const bytes = safeFile(file, 8192, true), config = JSON.parse(bytes);
  if (!config || Object.keys(config).sort().join(',') !== 'chrome,ffmpeg,puppeteer,version' || config.version !== 1) throw Error('Invalid browser installation metadata');
  for (const name of ['chrome', 'ffmpeg', 'puppeteer']) {
    const pin = config[name];
    if (!pin || Object.keys(pin).sort().join(',') !== 'path,sha256' || typeof pin.path !== 'string' || !/^[a-f0-9]{64}$/.test(pin.sha256)) throw Error('Invalid browser dependency pin');
    if (!path.isAbsolute(pin.path) || path.resolve(pin.path) !== pin.path || fs.realpathSync(pin.path) !== pin.path) throw Error('Browser dependency path must be absolute and canonical');
    if (pin.path === workspace || pin.path.startsWith(workspace + path.sep) || pin.path === state || pin.path.startsWith(state + path.sep)) throw Error('Browser dependencies cannot come from project data');
  }
  // Validate every execution/import path before reading any dependency body.
  for (const name of ['chrome', 'ffmpeg', 'puppeteer']) {
    const pin = config[name];
    if (hash(safeFile(pin.path, name === 'puppeteer' ? 1024 * 1024 : 256 * 1024 * 1024)) !== pin.sha256) throw Error('Browser dependency pin changed');
  }
  return Object.freeze({ ...config, installationSHA256: hash(bytes) });
}
export function browserOwnerPending(state) {
  try { fs.lstatSync(path.join(state, 'browser-runs', 'current.json')); return true; }
  catch (error) { return error.code !== 'ENOENT'; }
}
function deadline(promise, milliseconds, label) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(label)), milliseconds); })]).finally(() => clearTimeout(timer));
}
export async function launchIsolatedBrowser({ sourceRoot, workspace, state, width, origin, signal }) {
  signal?.throwIfAborted();
  if (process.env.PUPPETEER_DANGEROUS_NO_SANDBOX || process.env.PUPPETEER_TEST_EXPERIMENTAL_CHROME_FEATURES) throw Error('Unsupported Puppeteer environment flag');
  const dependencies = readBrowserInstallation(sourceRoot, workspace, state);
  const parent = path.join(state, 'browser-runs');
  try { fs.mkdirSync(parent, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const st = fs.lstatSync(parent);
  if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid() || (st.mode & 0o777) !== 0o700) throw Error('Unsafe browser run directory');
  const slot = path.join(parent, 'current.json');
  const slotFD = fs.openSync(slot, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600);
  const slotIdentity = fs.fstatSync(slotFD), ownerEpoch = randomBytes(16).toString('hex');
  let slotExpected;
  const writeSlot = value => { slotExpected = JSON.stringify({ version: 1, ownerEpoch, controllerPID: process.pid, ...value }); fs.ftruncateSync(slotFD, 0); fs.writeSync(slotFD, slotExpected, 0, 'utf8'); fs.fsyncSync(slotFD); };
  writeSlot({ phase: 'preparing' });
  const releaseSlot = () => {
    const actual = fs.lstatSync(slot);
    if (!actual.isFile() || actual.dev !== slotIdentity.dev || actual.ino !== slotIdentity.ino || actual.uid !== process.getuid() || (actual.mode & 0o777) !== 0o600) throw Error('Browser owner record changed');
    const buffer = Buffer.alloc(Buffer.byteLength(slotExpected) + 1);
    const readFD = fs.openSync(slot, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const current = fs.fstatSync(readFD);
      if (current.dev !== slotIdentity.dev || current.ino !== slotIdentity.ino) throw Error('Browser owner record was replaced');
      const count = fs.readSync(readFD, buffer, 0, buffer.length, 0);
      if (buffer.subarray(0, count).toString('utf8') !== slotExpected) throw Error('Browser owner record bytes changed');
    } finally { fs.closeSync(readFD); }
    fs.closeSync(slotFD); fs.unlinkSync(slot);
  };
  const run = await fsp.mkdtemp(path.join(parent, 'run-')); await fsp.chmod(run, 0o700);
  const profile = path.join(run, 'profile'), evidence = path.join(run, 'evidence');
  await fsp.mkdir(profile, { mode: 0o700 }); await fsp.mkdir(evidence, { mode: 0o700 });
  let browser, cdp, recorder, controls, closePromise, idleTimer, absoluteTimer, closing = false, closedConfirmed = false, policyFault = null, generation = 0, page, pageID, launchDispatched = false;
  const browserEpoch = randomBytes(16).toString('hex');
  const record = entry => fsp.appendFile(path.join(run, 'actions.jsonl'), JSON.stringify({ time: new Date().toISOString(), browserEpoch, ...entry }) + '\n', { mode: 0o600 });
  const usable = () => {
    if (closing || !browser?.connected || policyFault) throw Error('Owned isolated browser is unavailable');
  };
  const close = () => {
    if (closePromise) return closePromise;
    closing = true; controls?.invalidate(); clearTimeout(idleTimer); clearTimeout(absoluteTimer);
    closePromise = (async () => {
      if (recorder) await recorder.stop();
      await deadline(browser.close(), 10000, 'Owned browser close unknown');
      await record({ operation: 'close', outcome: 'confirmed', pid: browser.process()?.pid });
      releaseSlot();
      closedConfirmed = true;
      return { closed: true, profileRetained: true, recording: recorder?.state() ?? { status: 'off' } };
    })(); return closePromise;
  };
  const touch = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => { void close().catch(() => {}); }, 15 * 60000); };
  try {
    const { default: puppeteer } = await import(pathToFileURL(dependencies.puppeteer.path));
    signal?.throwIfAborted();
    launchDispatched = true;
    browser = await puppeteer.launch({ executablePath: dependencies.chrome.path, headless: true, pipe: true, userDataDir: profile,
      defaultViewport: { width, height: 900, deviceScaleFactor: 1 }, timeout: 30000, protocolTimeout: 20000,
      dumpio: false, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
      ignoreDefaultArgs: ['--disable-popup-blocking', '--hide-scrollbars'],
      args: ['--disable-component-update', '--no-default-browser-check', '--no-pings'],
      env: { HOME: run, TMPDIR: run, PATH: '/usr/bin:/bin', LANG: 'en_AU.UTF-8' } });
    writeSlot({ phase: 'owned', browserPID: browser.process()?.pid ?? null, run });
    const pages = await browser.pages();
    if (pages.length !== 1 || pages[0].url() !== 'about:blank') throw Error('Unexpected isolated initial pages');
    page = pages[0]; page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(15000);
    cdp = await page.createCDPSession();
    await cdp.send('DOM.enable'); await cdp.send('Accessibility.enable');
    cdp.on('DOM.documentUpdated', () => { generation++; controls?.invalidate(); });
    await browser.defaultBrowserContext().overridePermissions(origin, []);
    const browserCDP = await browser.target().createCDPSession();
    await browserCDP.send('Browser.setDownloadBehavior', { behavior: 'deny' }); await browserCDP.detach();
    await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true });
    cdp.on('Page.fileChooserOpened', () => { policyFault = 'file_chooser_unsupported'; generation++; });
    await page.setBypassServiceWorker(true); await page.setRequestInterception(true);
    page.on('request', req => {
      if (req.isInterceptResolutionHandled()) return;
      const permitted = req.url() === 'about:blank' || validBrowserURL(req.url(), origin, req.isNavigationRequest());
      void (permitted ? req.continue() : req.abort('blockedbyclient')).catch(() => {});
    });
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) generation++; });
    page.on('dialog', () => { policyFault = 'page_dialog'; generation++; });
    page.on('error', () => { policyFault = 'page_crash'; generation++; });
    page.on('popup', popup => { policyFault = 'popup'; generation++; void popup.close().catch(() => {}); });
    page.on('workercreated', () => { policyFault = 'worker_unsupported'; generation++; void close().catch(() => {}); });
    browser.on('targetcreated', target => {
      if (['service_worker', 'shared_worker'].includes(target.type())) { policyFault = 'worker_unsupported'; generation++; void close().catch(() => {}); }
    });
    await cdp.send('Network.enable');
    for (const event of ['Network.webSocketCreated', 'Network.webTransportCreated']) cdp.on(event, () => { policyFault = 'socket_unsupported'; generation++; void close().catch(() => {}); });
    await page.goto(origin + '/', { waitUntil: 'domcontentloaded', timeout: 15000 });
    pageID = (await cdp.send('Page.getFrameTree')).frameTree.frame.id;
    recorder = createBrowserRecorder({ cdp, directory: evidence, record,
      spawnEncoder: () => spawn(dependencies.ffmpeg.path, ['-loglevel', 'error', '-f', 'image2pipe', '-vcodec', 'png', '-framerate', '10', '-i', 'pipe:0', '-an', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p', '-b:v', '0', '-crf', '35', '-f', 'webm', 'pipe:1'],
        { stdio: ['pipe', 'pipe', 'pipe'], env: { HOME: run, TMPDIR: run, PATH: '/usr/bin:/bin', LANG: 'C' } }) });
    await record({ operation: 'open', pid: browser.process()?.pid, origin, width, height: 900, profileFresh: true, installationSHA256: dependencies.installationSHA256 });
    const abort = () => { void close().catch(() => {}); };
    signal?.addEventListener('abort', abort, { once: true });
    browser.once('disconnected', () => { signal?.removeEventListener('abort', abort); clearTimeout(idleTimer); clearTimeout(absoluteTimer); });
    absoluteTimer = setTimeout(() => { void close().catch(() => {}); }, 45 * 60000);
    touch(); signal?.throwIfAborted();
    const getContext = async () => {
      usable(); touch();
      const frame = (await cdp.send('Page.getFrameTree')).frameTree.frame;
      const metrics = await cdp.send('Page.getLayoutMetrics'), viewport = metrics.cssVisualViewport;
      if (frame.id !== pageID || !viewport || viewport.scale !== 1 || viewport.clientWidth !== width || viewport.clientHeight !== 900) throw Error('Browser viewport or page changed');
      return { browserEpoch, pageID, generation, url: frame.url, width, height: 900, deviceScaleFactor: 1 };
    };
    controls = createOwnedBrowserControls({ send: (method, args) => cdp.send(method, args), context: getContext, guard: usable, origin, width,
      input: {
        click: (x, y) => deadline(page.mouse.click(x, y, { button: 'left', clickCount: 1 }), 15000, 'Browser input outcome unknown'),
        scroll: (x, y, deltaY) => deadline((async () => { await page.mouse.move(x, y); usable(); await page.mouse.wheel({ deltaY }); })(), 15000, 'Browser input outcome unknown'),
        type: text => deadline(page.keyboard.type(text, { delay: 0 }), 15000, 'Browser input outcome unknown'),
        reload: () => page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 }),
        key: key => deadline((async () => {
          const keys = key.split('+'), last = keys.pop();
          try { for (const modifier of keys) await page.keyboard.down(modifier); usable();
            if (key === 'Meta+A' || key === 'Control+A') await page.keyboard.press(last, { commands: ['selectAll'] });
            else await page.keyboard.press(last); }
          finally { for (const modifier of keys.reverse()) await page.keyboard.up(modifier); }
        })(), 15000, 'Browser input outcome unknown'),
      } });
    return {
      controls: options => controls.observe(options),
      revokeControls: () => controls.invalidate(),
      async controlAction(args, options) {
        let dispatched = false;
        try {
          const result = await controls.act(args, options); dispatched = result.dispatched === true;
          await record({ operation: 'control_' + args.action, observationID: args.observationID,
            ...(args.targetID ? { targetID: args.targetID } : {}), ...(args.action === 'type' ? { textUTF16Length: args.text.length } : {}), outcome: 'submitted_unverified' });
          return result;
        } catch (error) { if (dispatched) error.outcomeUnknown = true; throw error; }
      },
      lifecycleState: () => ({ closing: closing && !closedConfirmed, closed: closedConfirmed, disconnected: !browser.connected && !closedConfirmed }),
      context: getContext,
      async capture() {
        usable(); touch(); const bytes = Buffer.from(await deadline(page.screenshot({ type: 'png', fullPage: false, captureBeyondViewport: false }), 15000, 'Screenshot outcome unknown'));
        if (bytes.length > BROWSER_IMAGE_LIMIT) throw Error('Browser screenshot size limit');
        const imageSHA256 = hash(bytes);
        await fsp.writeFile(path.join(evidence, randomBytes(12).toString('hex') + '.png'), bytes, { flag: 'wx', mode: 0o600 });
        await record({ operation: 'capture', imageSHA256, bytes: bytes.length }); return bytes;
      },
      async action(plan) {
        usable(); touch();
        await deadline((async () => {
          if (plan.action === 'click') await page.mouse.click(plan.x, plan.y, { button: 'left', clickCount: 1 });
          if (plan.action === 'scroll') { await page.mouse.move(plan.x, plan.y); await page.mouse.wheel({ deltaY: plan.deltaY }); }
          if (plan.action === 'type') await page.keyboard.type(plan.text, { delay: 0 });
          if (plan.action === 'reload') await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
          if (plan.action === 'key') {
            const keys = plan.key.split('+'), key = keys.pop();
            try { for (const modifier of keys) await page.keyboard.down(modifier);
              if (plan.key === 'Meta+A' || plan.key === 'Control+A') await page.keyboard.press(key, { commands: ['selectAll'] });
              else await page.keyboard.press(key); }
            finally { for (const modifier of keys.reverse()) await page.keyboard.up(modifier); }
          }
        })(), 15000, 'Browser input outcome unknown');
        await record({ operation: plan.action, observationID: plan.observationID, x: plan.x, y: plan.y,
          ...(plan.action === 'type' ? { textUTF16Length: plan.text.length } : {}), outcome: 'submitted_unverified' });
        return { dispatched: true };
      },
      startRecording: () => { usable(); return recorder.start(); }, stopRecording: () => recorder.stop(), recordingState: () => recorder.state(), close,
    };
  } catch (error) {
    await record({ operation: 'launch', outcome: 'failed_or_unknown', pid: browser?.process()?.pid ?? null });
    if (browser) { try { await close(); } catch { error.outcomeUnknown = true; } }
    else if (launchDispatched) error.outcomeUnknown = true;
    else releaseSlot();
    throw error;
  }
}
