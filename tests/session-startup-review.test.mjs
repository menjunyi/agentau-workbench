import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { sessionSummary, sessionSummaries, eventPage } from '../event-pages.mjs';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const markup = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const oldFixture = fs.readFileSync(new URL('./ui-draft-review.test.mjs', import.meta.url), 'utf8');
let helperSource = oldFixture.slice(oldFixture.indexOf('function session(id)'), oldFixture.indexOf('\nawait test('));
assert.ok(helperSource.includes('async function fixture()'));
helperSource = helperSource.replace('async function fixture()', 'async function fixture(options = {})')
  .replace('storage = new Map(), tabStorage', 'storage = new Map(options.storage || []), tabStorage')
  .replace('const location = {pathname:"/", search:"", hash:""};', 'const location = {pathname:"/", search:options.search || "", hash:""};')
  .replace('sessions: [session("one")],', 'sessions: options.sessions || [session("one")],')
  .replace('fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8")', 'htmlMarkup');
const { fixture, session } = new Function('source', 'htmlMarkup', 'vm', 'webcrypto', 'sessionSummaries', 'eventPage',
  helperSource + '\nreturn {fixture,session};')(source, markup, vm, webcrypto, sessionSummaries, eventPage);
const item = (id, status, updatedAt, createdAt = updatedAt) => ({ ...session(id), status, updatedAt, createdAt });
const human = (id, content) => ({ id, type: 'user', time: '2026-11-29T03:00:00Z', detail: { content } });
const tick = () => new Promise(resolve => setImmediate(resolve));
async function page(options) { const f = await fixture(options); await tick(); await f.poll(); return f; }
function button(f, title) { return f.elements.get('#sessions').children.find(x => x.textContent === title); }

await test('paged summary exposes only a bounded latest actual task and does not rewrite history or title', () => {
  const s = item('one', 'waiting', '2026-11-29T03:00:00Z'); s.title = 'Original task';
  s.events = [human(1, 'Older task'), human(2, '  Latest\n task  ' + 'x'.repeat(500))];
  const before = JSON.stringify(s), summary = sessionSummary(s);
  assert.equal(summary.title, 'Original task'); assert.equal(summary.latestTask.eventId, 2);
  assert.equal(summary.latestTask.preview, ('Latest task ' + 'x'.repeat(500)).slice(0, 160));
  assert.equal(JSON.stringify(s), before);
  s.events.push(human(3, null)); assert.equal(sessionSummary(s).latestTask, null);
});

await test('fresh startup picks the newest active session instead of the API insertion order', async () => {
  const sessions = [item('old-client', 'idle', '2026-11-30T00:00:00Z'), item('active-old', 'running', '2026-11-28T00:00:00Z'), item('active-new', 'waiting', '2026-11-29T00:00:00Z')];
  const order = sessions.map(x => x.id); const f = await page({ sessions });
  assert.equal(f.elements.get('#title').textContent, 'active-new');
  assert.deepEqual(sessions.map(x => x.id), order); assert.equal(f.prompt.value, '');
});

await test('without active work startup uses latest valid update with created-time fallback and stable ties', async () => {
  const f = await page({ sessions: [item('z', 'idle', 'invalid', '2026-11-28T00:00:00Z'), item('b', 'stopped', '2026-11-29T00:00:00Z'), item('a', 'error', '2026-11-29T00:00:00Z')] });
  assert.equal(f.elements.get('#title').textContent, 'a');
});

await test('a valid remembered selection remains selected even with newer active work', async () => {
  const f = await page({ sessions: [item('old', 'idle', '2026-11-27T00:00:00Z'), item('active', 'waiting', '2026-11-29T00:00:00Z')], storage: [['agentauSessionDefaultV2', 'old']] });
  f.type('draft on the explicitly remembered session'); await f.poll();
  assert.equal(f.elements.get('#title').textContent, 'old'); assert.equal(f.prompt.value, 'draft on the explicitly remembered session');
});

await test('an explicit URL selection takes precedence and stale missing IDs fall back safely', async () => {
  const sessions = [item('old', 'idle', '2026-11-27T00:00:00Z'), item('active', 'tool', '2026-11-29T00:00:00Z')];
  const explicit = await page({ sessions, search: '?sessionId=old', storage: [['agentauSessionDefaultV2', 'active']] });
  assert.equal(explicit.elements.get('#title').textContent, 'old');
  const missing = await page({ sessions, search: '?sessionId=missing' });
  assert.equal(missing.elements.get('#title').textContent, 'active');
});

await test('user sidebar selection and both session drafts survive later active-session polls', async () => {
  const f = await page({ sessions: [item('old', 'idle', '2026-11-27T00:00:00Z'), item('active', 'waiting', '2026-11-29T00:00:00Z')] });
  f.type('draft for active'); button(f, 'old').onclick(); await tick(); await f.poll();
  f.type('draft for old'); f.state.sessions[1].updatedAt = '2026-12-01T00:00:00Z'; await f.poll();
  assert.equal(f.elements.get('#title').textContent, 'old'); assert.equal(f.prompt.value, 'draft for old');
  assert.equal(JSON.parse(f.storage.get('agentauDraft:active')).text, 'draft for active');
});

await test('continuation preview updates on an unselected session without changing selection or draft', async () => {
  const sessions = [item('one', 'idle', '2026-11-27T00:00:00Z'), item('other', 'idle', '2026-11-26T00:00:00Z')];
  sessions[1].title = 'Stable original title'; sessions[1].events = [human(1, 'Original request')];
  const f = await page({ sessions }); f.type('unsent draft');
  f.state.sessions[1].events.push(human(2, '<b>New descriptor correction</b>')); await f.poll();
  const row = button(f, 'Stable original title');
  assert.equal(row.children.at(-1).textContent, 'Latest task: <b>New descriptor correction</b>');
  assert.equal(row.children.at(-1).className, 'session-task-preview');
  assert.equal(row.children.length, 2); assert.equal(f.elements.get('#title').textContent, 'one'); assert.equal(f.prompt.value, 'unsent draft');
});

await test('sessions without a submitted task show no placeholder preview and previews wrap in full', async () => {
  const sessions = [item('one', 'idle', '2026-11-29T00:00:00Z'), item('other', 'idle', '2026-11-28T00:00:00Z')]; sessions[1].events = [human(1, '')];
  const f = await page({ sessions });
  assert.equal(button(f, 'one').children.some(child => child.className === 'session-task-preview'), false);
  assert.equal(button(f, 'one').children.at(-1).className, 'session-status');
  assert.equal(button(f, 'other').children.at(-1).textContent, 'Latest task: (empty)');
  const style = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const block = style.match(/\.session-task-preview\s*\{([^}]*)\}/)[1];
  assert.match(block, /white-space:\s*normal/); assert.doesNotMatch(block, /nowrap|ellipsis|overflow:\s*hidden/);
});


// Reuse the actual full-app fixture; disabling a focused input clears focus, and
// assigning its value resets the fixture's editing selection.
const notesFixtureSource = fs.readFileSync(new URL('./project-notes-ui-review.test.mjs',import.meta.url),'utf8');
let numericHelper = notesFixtureSource.slice(notesFixtureSource.indexOf('function session(id)'),notesFixtureSource.indexOf('const noteButton ='));
numericHelper = numericHelper.replaceAll('import.meta.url',JSON.stringify(new URL('./project-notes-ui-review.test.mjs',import.meta.url).href))
  .replace('set: (next) => { mutations++; value = next; },', 'set: (next) => { mutations++; value = next; if (key === "disabled" && next && context.document.activeElement === this) context.document.activeElement = null; if (key === "value") { this.selectionStart = this.selectionEnd = String(next).length; } },')
  .replace('focus() { context.document.activeElement = this; }','focus() { if (!this.disabled) context.document.activeElement = this; }')
  .replace('const context = vm.createContext({','const applySettings = settingsHandler;\n  const context = vm.createContext({')
  .replace('elements, storage, listeners, state, prompt, settingsRequests, ...exposed,','elements, storage, listeners, state, prompt, settingsRequests, applySettings, focused:()=>context.document.activeElement, ...exposed,');
const numericFixture = new Function('fs','vm','webcrypto','eventPage','sessionSummaries','source',numericHelper+';return fixture;')(fs,vm,webcrypto,eventPage,sessionSummaries,source);
function heldSettings(f) {
  let release;
  f.settings(body=>new Promise(resolve=>{release=async()=>resolve(await f.applySettings(body));}));
  return ()=>release();
}
for (const [saving,editing,savedValue,draftValue] of [
  ['maxTokens','maxSteps','8192','37'],
  ['maxSteps','maxTokens','20','32768'],
]) await test('pending '+saving+' save preserves '+editing+' focus, unsaved value and selection through acknowledgement',async()=>{
  const f=await numericFixture(),a=f.elements.get('#'+saving),b=f.elements.get('#'+editing),release=heldSettings(f);
  a.focus();a.value=savedValue;a.oninput();const pending=a.onchange();
  assert.equal(f.settingsRequests.length,1);assert.equal(a.disabled,false);assert.equal(b.disabled,false);
  for(const id of ['send','computer','browser','effort-low','project-notes-on','shell-off'])assert.equal(f.elements.get('#'+id).disabled,true,id+' gate while saving');
  b.focus();b.value=draftValue;b.oninput();b.selectionStart=1;b.selectionEnd=draftValue.length-1;
  assert.equal(f.focused(),b);await release();await pending;
  assert.equal(f.focused(),b);assert.equal(b.value,draftValue);assert.equal(b.selectionStart,1);assert.equal(b.selectionEnd,draftValue.length-1);
  assert.equal(f.settingsRequests.length,1,'no queued or replayed settings save');
  assert.equal(f.elements.get('#send').disabled,true);assert.equal(f.elements.get('#save-numeric-settings').disabled,false);assert.match(f.elements.get('#notice').textContent,/unsaved edits/);
  assert.equal(f.state.sessions[0].settings[saving],Number(savedValue));
  assert.notEqual(f.state.sessions[0].settings[editing],Number(draftValue),'unsaved other field is not claimed persisted');
});
await test('switching sessions during a numeric save installs the new session values and an old acknowledgement cannot overwrite its focused edit',async()=>{
  const f=await numericFixture(),first=f.state.sessions[0],other=session('other');other.settings={maxTokens:4096,maxSteps:33,effort:'none'};f.state.sessions.push(other);await f.poll();
  const a=f.elements.get('#maxTokens'),b=f.elements.get('#maxSteps'),release=heldSettings(f);
  a.value='8192';a.oninput();const pending=a.onchange();b.focus();b.value='21';b.oninput();b.selectionStart=0;b.selectionEnd=1;
  f.selectSession(other.id);assert.equal(f.currentSession().id,other.id);assert.equal(b.value,33,'the old session edit must not leak into the new selection');
  b.focus();b.value='44';b.oninput();b.selectionStart=1;b.selectionEnd=1;
  await release();await pending;
  assert.equal(f.currentSession().id,other.id);assert.equal(other.settings.maxTokens,4096);assert.equal(other.settings.maxSteps,33);
  assert.equal(f.focused(),b);assert.equal(b.value,'44');assert.equal(b.selectionStart,1);assert.equal(b.selectionEnd,1);assert.equal(f.settingsRequests.length,1);
  f.selectSession(first.id);assert.equal(a.value,8192);assert.equal(b.value,80);
});
await test('numeric editing remains disabled during running, maintenance and skill loading with no settings dispatch',async()=>{
  const f=await numericFixture(),s=f.state.sessions[0];
  for(const status of ['running','waiting','tool','compacting']){
    s.status=status;await f.poll();for(const id of ['maxTokens','maxSteps']){const field=f.elements.get('#'+id);assert.equal(field.disabled,true);field.focus();assert.notEqual(f.focused(),field);await field.onchange();}assert.equal(f.settingsRequests.length,0);
  }
  s.status='idle';f.state.maintenance=true;await f.poll();assert.equal(f.elements.get('#maxSteps').disabled,true);await f.elements.get('#maxSteps').onchange();assert.equal(f.settingsRequests.length,0);
  f.state.maintenance=false;await f.poll();const release=heldSettings(f);const load=f.elements.get('#skill-picker').children.find(x=>x.dataset.skillName==='build-project').onclick();
  assert.equal(f.settingsRequests.length,1);for(const id of ['maxTokens','maxSteps'])assert.equal(f.elements.get('#'+id).disabled,true);await f.elements.get('#maxSteps').onchange();assert.equal(f.settingsRequests.length,1);await release();await load;
});
await test('a failed numeric save preserves the other focused unsaved field and draft without another dispatch',async()=>{
  const f=await numericFixture();let reject;f.settings(()=>new Promise((_resolve,no)=>{reject=no;}));f.type('Unsent task draft');
  const a=f.elements.get('#maxTokens'),b=f.elements.get('#maxSteps');a.value='8192';a.oninput();const pending=a.onchange();b.focus();b.value='27';b.oninput();b.selectionStart=0;b.selectionEnd=1;
  reject(Error('Synthetic numeric save refusal'));await pending;
  assert.equal(f.focused(),b);assert.equal(b.value,'27');assert.equal(b.selectionStart,0);assert.equal(b.selectionEnd,1);assert.equal(f.prompt.value,'Unsent task draft');assert.equal(f.settingsRequests.length,1);assert.match(f.elements.get('#error').textContent,/Synthetic numeric save refusal/);assert.equal(f.state.sessions[0].settings.maxTokens,16384);
});

await test('a second numeric field blurred while another save is pending retains its unsaved value without queued dispatch',async()=>{
  const f=await numericFixture(),a=f.elements.get('#maxTokens'),b=f.elements.get('#maxSteps'),release=heldSettings(f);
  a.value='8192';a.oninput();const pending=a.onchange();b.focus();b.value='29';b.oninput();b.selectionStart=1;b.selectionEnd=1;
  f.prompt.focus();await b.onchange();assert.equal(f.settingsRequests.length,1);
  await release();await pending;
  assert.equal(b.value,'29');assert.equal(b.selectionStart,1);assert.equal(b.selectionEnd,1);assert.equal(f.focused(),f.prompt);
  assert.equal(f.state.sessions[0].settings.maxSteps,80);assert.equal(f.settingsRequests.length,1,'a suppressed change is not automatically replayed');
  f.type('Task stays unsent until limits are saved');let chats=0;f.chat(async body=>{chats++;return {acceptedEventId:1,acceptedEvent:{id:1,type:'user',detail:{content:body.message}}};});
  assert.equal(f.elements.get('#send').disabled,true);await f.submit();assert.equal(chats,0);assert.equal(f.settingsRequests.length,1);assert.equal(f.prompt.value,'Task stays unsent until limits are saved');
  f.settings(f.applySettings);await f.elements.get('#save-numeric-settings').onclick();assert.equal(f.settingsRequests.length,2);assert.equal(f.state.sessions[0].settings.maxSteps,29);assert.equal(f.elements.get('#send').disabled,false);await f.submit();assert.equal(chats,1);
});

await test('unknown pending save cannot dispatch Save limits or Send and never replays a second field change',async()=>{
  const f=await numericFixture();let reject;f.settings(()=>new Promise((_yes,no)=>{reject=no;}));
  const a=f.elements.get('#maxTokens'),b=f.elements.get('#maxSteps');a.value='8192';a.oninput();const pending=a.onchange();b.focus();b.value='27';b.oninput();f.prompt.focus();await b.onchange();f.type('Retained unknown-save draft');
  await f.poll();await f.poll();assert.equal(f.elements.get('#save-numeric-settings').disabled,true);assert.equal(f.elements.get('#send').disabled,true);await f.elements.get('#save-numeric-settings').onclick();await f.submit();assert.equal(f.settingsRequests.length,1);assert.equal(b.value,'27');
  reject(Error('Synthetic pending request settlement failure'));await pending;assert.equal(f.settingsRequests.length,1);assert.equal(f.elements.get('#send').disabled,true);assert.equal(f.elements.get('#save-numeric-settings').disabled,false);assert.equal(f.prompt.value,'Retained unknown-save draft');
});
await test('numeric dirty state accepts equivalent finite text and exposes empty or invalid edits until an explicit save',async()=>{
  const f=await numericFixture(),b=f.elements.get('#maxSteps');
  b.focus();b.value='00080';b.oninput();assert.equal(f.elements.get('#send').disabled,false);assert.equal(f.elements.get('#save-numeric-settings').disabled,true);assert.equal(b.value,'00080');
  for(const value of ['', 'not-a-number', 'Infinity']){b.value=value;b.oninput();assert.equal(f.elements.get('#send').disabled,true);assert.equal(f.elements.get('#save-numeric-settings').disabled,false);assert.match(f.elements.get('#notice').textContent,/unsaved edits/);}
  b.value='80';b.oninput();assert.equal(f.elements.get('#send').disabled,false);assert.equal(f.settingsRequests.length,0);
});

await test('a successful limits save acknowledges only its captured numeric values and preserves a newer edit as unsaved',async()=>{
  const f=await numericFixture(),b=f.elements.get('#maxSteps'),release=heldSettings(f);
  b.focus();b.value='29';b.oninput();const pending=f.elements.get('#save-numeric-settings').onclick();assert.equal(f.settingsRequests.length,1);
  b.value='31';b.oninput();b.selectionStart=1;b.selectionEnd=2;b.oninput();f.prompt.focus();await b.onchange();assert.equal(f.settingsRequests.length,1);
  await release();await pending;
  assert.equal(f.state.sessions[0].settings.maxSteps,29);assert.equal(b.value,'31');assert.equal(b.selectionStart,1);assert.equal(b.selectionEnd,2);assert.equal(f.elements.get('#send').disabled,true);assert.equal(f.elements.get('#save-numeric-settings').disabled,false);assert.match(f.elements.get('#notice').textContent,/unsaved edits/);assert.equal(f.settingsRequests.length,1);
  f.settings(f.applySettings);await f.elements.get('#save-numeric-settings').onclick();assert.equal(f.settingsRequests.length,2);assert.equal(f.state.sessions[0].settings.maxSteps,31);assert.equal(f.elements.get('#send').disabled,false);
});

await test('a newer edit back to the previous saved number is not overwritten by an older save acknowledgement after blur',async()=>{
  const f=await numericFixture();f.state.sessions[0].settings.maxSteps=40;await f.poll();const b=f.elements.get('#maxSteps'),release=heldSettings(f);
  b.focus();b.value='20';b.oninput();const pending=f.elements.get('#save-numeric-settings').onclick();assert.equal(f.settingsRequests.length,1);
  b.value='40';b.selectionStart=0;b.selectionEnd=1;b.oninput();f.prompt.focus();await b.onchange();assert.equal(f.settingsRequests.length,1);
  await release();await pending;
  assert.equal(f.state.sessions[0].settings.maxSteps,20);assert.equal(b.value,'40');assert.equal(b.selectionStart,0);assert.equal(b.selectionEnd,1);assert.equal(f.elements.get('#send').disabled,true);assert.equal(f.elements.get('#save-numeric-settings').disabled,false);assert.match(f.elements.get('#notice').textContent,/unsaved edits/);assert.equal(f.settingsRequests.length,1);
  f.settings(f.applySettings);await f.elements.get('#save-numeric-settings').onclick();assert.equal(f.state.sessions[0].settings.maxSteps,40);assert.equal(f.settingsRequests.length,2);assert.equal(f.elements.get('#send').disabled,false);
});
await test('a failed numeric-changing request stays unconfirmed when the newer visible number equals the old saved number',async()=>{
  const f=await numericFixture();f.state.sessions[0].settings.maxSteps=40;await f.poll();let reject;f.settings(()=>new Promise((_yes,no)=>{reject=no;}));const b=f.elements.get('#maxSteps');
  b.focus();b.value='20';b.oninput();const pending=f.elements.get('#save-numeric-settings').onclick();b.value='40';b.oninput();f.prompt.focus();await b.onchange();reject(Error('Synthetic unconfirmed numeric save'));await pending;
  assert.equal(b.value,'40');assert.equal(f.state.sessions[0].settings.maxSteps,40);assert.equal(f.settingsRequests.length,1);assert.equal(f.elements.get('#send').disabled,true);assert.equal(f.elements.get('#save-numeric-settings').disabled,false);assert.match(f.elements.get('#notice').textContent,/unconfirmed save/);
  f.settings(f.applySettings);await f.elements.get('#save-numeric-settings').onclick();assert.equal(f.settingsRequests.length,2);assert.equal(f.state.sessions[0].settings.maxSteps,40);assert.equal(f.elements.get('#send').disabled,false);
});
