import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import net from 'node:net';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { webcrypto } from 'node:crypto';
import { eventPage, sessionSummaries } from '../event-pages.mjs';
import { shellState } from '../shell-capability.mjs';
const deny=()=>{throw Error('No actual process, VM, browser or network in UI fixture')};
for(const key of ['spawn','spawnSync','execFile','execFileSync','exec','execSync','fork'])child[key]=deny;
net.connect=deny;net.createConnection=deny;net.Server.prototype.listen=deny;net.Socket.prototype.connect=deny;globalThis.fetch=deny;syncBuiltinESMExports();
const source=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const original=fs.readFileSync(new URL('./project-notes-ui-review.test.mjs',import.meta.url),'utf8');
let setup=original.slice(original.indexOf('function session(id)'),original.indexOf('\nconst noteButton'));
const replace=(a,b)=>{assert.equal(setup.split(a).length,2,'actual fixture setup anchor');setup=setup.replace(a,b)};
replace('new URL("../public/index.html", import.meta.url)','markupURL');
replace('    if (Object.hasOwn(body, "projectNotesEnabled")) target.projectNotesEnabled = body.projectNotesEnabled;',
 '    if (Object.hasOwn(body, "projectNotesEnabled")) target.projectNotesEnabled = body.projectNotesEnabled;\n    if (Object.hasOwn(body, "shellEnabled")) target.shellEnabled = body.shellEnabled;\n    target.shell = shellState(target);');
const fixture=new Function('fs','vm','webcrypto','source','eventPage','sessionSummaries','markupURL','shellState',setup+'\nreturn fixture;')(fs,vm,webcrypto,source,eventPage,sessionSummaries,new URL('../public/index.html',import.meta.url),shellState);
const button=(f,mode)=>f.elements.get('#shell-'+mode);
await test('visible Shell Off and On save explicit booleans while a full draft and reload projection persist',async()=>{
 const f=await fixture();f.type('Complete unsent task\n'.repeat(150));const draft=f.prompt.value;
 assert.equal(f.elements.get('#shell-controls').getAttribute('role'),'group');assert.equal(button(f,'on').getAttribute('aria-pressed'),'true');
 await button(f,'off').onclick();assert.equal(f.settingsRequests.at(-1).shellEnabled,false);assert.equal(button(f,'off').getAttribute('aria-pressed'),'true');assert.equal(f.prompt.value,draft);await f.poll();assert.equal(button(f,'off').getAttribute('aria-pressed'),'true');
 await button(f,'on').onclick();assert.equal(f.settingsRequests.at(-1).shellEnabled,true);assert.equal(button(f,'on').getAttribute('aria-pressed'),'true');assert.equal(f.prompt.value,draft);
});
await test('unrelated settings, skill loading and Send omit shell fields and preserve unsupported raw history',async()=>{
 const f=await fixture(),s=f.state.sessions[0];s.shellEnabled='historical';await f.poll();assert.match(f.elements.get('#shell-status').textContent,/Unsupported saved value retained/);
 await f.saveSessionSettings('low');const skill=f.elements.get('#skill-picker').children.find(b=>b.dataset.skillName==='build-project');await skill.onclick();
 let chats=0;f.chat(async body=>{chats++;assert.equal(Object.hasOwn(body,'shellEnabled'),false);return {acceptedEventId:1,acceptedEvent:{id:1,type:'user',detail:{content:body.message}}}});f.type('Complete focused task');await f.submit();
 assert.equal(chats,1);for(const b of f.settingsRequests)assert.equal(Object.hasOwn(b,'shellEnabled'),false);assert.equal(s.shellEnabled,'historical');
});
await test('unset, unsupported, explicit off and on remain distinct on unchanged polling without raw-value echo',async()=>{
 const f=await fixture(),s=f.state.sessions[0];assert.equal(Object.hasOwn(s,'shellEnabled'),false);assert.match(f.elements.get('#shell-status').textContent,/Not configured/);assert.equal(button(f,'on').getAttribute('aria-pressed'),'true');
 for(const v of [null,0,'','true',{}]){s.shellEnabled=v;await f.poll();assert.match(f.elements.get('#shell-status').textContent,/Unsupported saved value retained/);assert.equal(button(f,'off').getAttribute('aria-pressed'),'true');assert.deepEqual(s.shellEnabled,v)}
 await button(f,'off').onclick();assert.equal(s.shellEnabled,false);assert.doesNotMatch(f.elements.get('#shell-status').textContent,/Unsupported/);await button(f,'on').onclick();assert.equal(s.shellEnabled,true);
});
await test('a pending Shell toggle uses the click-time session snapshot and preserves both session drafts',async()=>{
 const f=await fixture(),first=f.state.sessions[0];f.type('First full draft');const other={...structuredClone(first),id:'other',title:'other'};f.state.sessions.push(other);let release;
 f.settings(body=>new Promise(resolve=>{release=()=>{assert.equal(body.sessionId,first.id);first.shellEnabled=body.shellEnabled;first.shell=shellState(first);resolve(structuredClone(first))}}));
 const pending=button(f,'off').onclick();assert.equal(button(f,'off').disabled,true);assert.equal(f.elements.get('#shell-controls').getAttribute('aria-busy'),'true');
 f.selectSession(other.id);f.render();release();await pending;assert.equal(first.shellEnabled,false);assert.equal(Object.hasOwn(other,'shellEnabled'),false);assert.equal(f.currentSession().id,other.id);assert.equal(button(f,'on').getAttribute('aria-pressed'),'true');f.selectSession(first.id);f.render();assert.equal(f.prompt.value,'First full draft');
});
await test('busy and maintenance prevent toggle dispatch and failed saves retain prior access and draft',async()=>{
 const f=await fixture(),s=f.state.sessions[0];f.type('Keep this task');
 for(const status of ['running','waiting','tool','compacting']){s.status=status;await f.poll();assert.equal(button(f,'off').disabled,true);const n=f.settingsRequests.length;await button(f,'off').onclick();assert.equal(f.settingsRequests.length,n)}
 s.status='idle';f.state.maintenance=true;await f.poll();const n=f.settingsRequests.length;await button(f,'off').onclick();assert.equal(f.settingsRequests.length,n);
 f.state.maintenance=false;await f.poll();f.settings(async()=>{throw Error('Synthetic save refusal')});await button(f,'off').onclick();assert.equal(Object.hasOwn(s,'shellEnabled'),false);assert.equal(button(f,'on').getAttribute('aria-pressed'),'true');assert.equal(f.prompt.value,'Keep this task');assert.equal(button(f,'off').disabled,false);
});
