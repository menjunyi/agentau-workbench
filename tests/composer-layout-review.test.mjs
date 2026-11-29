import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import net from 'node:net';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { webcrypto } from 'node:crypto';
import { eventPage, sessionSummaries } from '../event-pages.mjs';

const deny = () => { throw Error('No actual provider, browser, process, VM or network is allowed'); };
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) child[name] = deny;
net.connect = deny; net.createConnection = deny; net.Server.prototype.listen = deny; net.Socket.prototype.connect = deny;
globalThis.fetch = deny; syncBuiltinESMExports();
const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const original = fs.readFileSync(new URL('./ui-draft-review.test.mjs', import.meta.url), 'utf8');
let setup = original.slice(original.indexOf('function session(id)'), original.indexOf('await test('));
const replace = (before, after) => { assert.equal(setup.split(before).length, 2, 'explicit existing fixture setup anchor'); setup = setup.replace(before, after); };
replace('new URL("../public/index.html", import.meta.url)', 'markupURL');
replace('async function fixture() {', 'async function fixture(measure = {}) {\n  const geometry = { viewportHeight: 900, headerHeight: 80, composerHeight: 200, ...measure };\n  const visualListeners = new Map();');
replace('  const state = {', `  header.getBoundingClientRect = () => ({ top: 0, bottom: geometry.headerHeight, height: geometry.headerHeight });
  const composer = elements.get("#composer");
  composer.getBoundingClientRect = () => ({ top: 1200, bottom: 1200 + geometry.composerHeight, height: geometry.composerHeight });
  const state = {`);
replace('    window: { location,', `    window: { location,
      get innerHeight() { return geometry.viewportHeight; },
      visualViewport: measure.visualViewportHeight === undefined ? undefined : { height: measure.visualViewportHeight, addEventListener: (type, fn) => visualListeners.set(type, fn) },`);
replace('    elements, storage, listeners, state, prompt, ...exposed,', `    elements, storage, listeners, state, prompt, ...exposed, geometry, window: context.window, makeSession: session,
    resize: () => listeners.get("resize")?.(), visualResize: () => visualListeners.get("resize")?.(),`);
const fixture = new Function('fs', 'vm', 'webcrypto', 'source', 'eventPage', 'sessionSummaries', 'markupURL', setup + '\nreturn fixture;')(fs, vm, webcrypto, source, eventPage, sessionSummaries, new URL('../public/index.html', import.meta.url));
const composer = f => f.elements.get('#composer');
const mode = f => composer(f).dataset.layoutMode;
const stored = (f, id) => JSON.parse(f.storage.get('agentauDraft:' + id)).text;

test('the actual full UI uses measured geometry at the half-viewport boundary without shortening a draft', async () => {
  const f = await fixture({ composerHeight: 410 });
  f.prompt.scrollHeight = 330;
  const draft = 'Full unsent draft.\n'.repeat(160);
  f.type(draft);
  assert.equal(mode(f), 'sticky');
  assert.equal(f.prompt.style.height, '330px');
  f.geometry.composerHeight = 411; f.prompt.scrollHeight = 331; f.type(draft);
  assert.equal(mode(f), 'flow');
  assert.equal(f.prompt.style.height, '331px');
  assert.equal(f.prompt.value, draft); assert.equal(stored(f, 'one'), draft);
});

test('a measured oversized composer returns to the incumbent sticky layout when content shrinks', async () => {
  const f = await fixture({ composerHeight: 1000 }); f.prompt.scrollHeight = 920;
  f.type('Long entered text remains complete.\n'.repeat(90));
  assert.equal(mode(f), 'flow'); assert.equal(f.prompt.style.height, '920px');
  f.geometry.composerHeight = 180; f.prompt.scrollHeight = 100; f.type('Short draft');
  assert.equal(mode(f), 'sticky'); assert.equal(f.prompt.value, 'Short draft'); assert.equal(f.prompt.style.height, '100px');
});

test('window resize recomputes flow using viewport and measured wrapping, with no draft change', async () => {
  const f = await fixture({ composerHeight: 300 }); f.prompt.scrollHeight = 220; f.type('Unchanged draft across measured resize');
  assert.equal(mode(f), 'sticky');
  f.geometry.viewportHeight = 500; f.resize(); assert.equal(mode(f), 'flow');
  f.geometry.viewportHeight = 900; f.resize(); assert.equal(mode(f), 'sticky');
  f.geometry.composerHeight = 700; f.prompt.scrollHeight = 620; f.resize(); assert.equal(mode(f), 'flow'); assert.equal(f.prompt.style.height, '620px');
  f.geometry.composerHeight = 200; f.prompt.scrollHeight = 120; f.resize(); assert.equal(mode(f), 'sticky');
  assert.equal(stored(f, 'one'), 'Unchanged draft across measured resize');
});

test('visual viewport and changed header geometry update layout without coercing settings or notes', async () => {
  const f = await fixture({ composerHeight: 300, visualViewportHeight: 500 });
  f.type('Keep full text'); assert.equal(mode(f), 'flow');
  f.window.visualViewport.height = 900; f.visualResize(); assert.equal(mode(f), 'sticky');
  f.geometry.headerHeight = 600; f.state.sessions[0].title = 'Changed header state'; await f.poll();
  assert.equal(mode(f), 'flow'); assert.equal(f.prompt.value, 'Keep full text');
  assert.equal(f.state.sessions[0].settings.effort, 'none'); assert.equal(f.state.sessions[0].projectNotesEnabled, undefined);
});

test('long drafts restore per session and unchanged polls preserve both layout and entered text', async () => {
  const f = await fixture({ composerHeight: 900 }); f.prompt.scrollHeight = 820;
  const draft = 'Retained multiline draft.\n'.repeat(130); f.type(draft); assert.equal(mode(f), 'flow');
  const before = f.mutations(); await f.poll(); assert.equal(f.mutations(), before); assert.equal(f.prompt.value, draft);
  f.state.sessions.push(f.makeSession('two')); await f.poll();
  f.geometry.composerHeight = 180; f.prompt.scrollHeight = 100;
  f.elements.get('#sessions').children.find(button => button.textContent === 'two').onclick(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.prompt.value, ''); assert.equal(mode(f), 'sticky'); assert.equal(stored(f, 'one'), draft);
  f.geometry.composerHeight = 900; f.prompt.scrollHeight = 820;
  f.elements.get('#sessions').children.find(button => button.textContent === 'one').onclick(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.prompt.value, draft); assert.equal(mode(f), 'flow');
});

test('flow removes floating obstruction while retaining complete-text textarea and short-layout CSS', () => {
  const block = css.match(/#composer\[data-layout-mode="flow"\]\s*\{([^}]+)\}/)[1];
  const declarations = Object.fromEntries(block.split(';').filter(part => part.trim()).map(part => part.split(':').map(value => value.trim())));
  assert.equal(declarations.position, 'static'); assert.equal(declarations.bottom, 'auto'); assert.equal(declarations['z-index'], 'auto'); assert.equal(declarations['box-shadow'], 'none');
  assert.match(css, /#composer\s*\{\s*position: sticky;\s*bottom: 0;/);
  const textarea = [...css.matchAll(/(?:^|\n)textarea\s*\{([^}]+)\}/g)].map(match => match[1]).join('\n');
  assert.match(textarea, /overflow: hidden/); assert.doesNotMatch(textarea, /max-height|text-overflow|overflow-y|overflow: (?:auto|scroll)/);
});
