import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { eventPage, sessionSummaries } from "../event-pages.mjs";

const source = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

function session(id) {
  return {
    id,
    title: id,
    status: "idle",
    error: "",
    events: [],
    settings: { maxTokens: 16384, maxSteps: 80, effort: "none" },
    computerEnabled: false,
    loadedSkills: [],
    projectRules: [],
    usage: { requests: 0, input: 0, output: 0 },
  };
}

async function fixture() {
  const elements = new Map(), storage = new Map(), tabStorage = new Map(), listeners = new Map();
  const location = {pathname:"/", search:"", hash:""};
  let mutations = 0;
  class Element {
    constructor(tagName = "div") {
      this.tagName = tagName.toUpperCase();
      this.dataset = {};
      this.attributes = new Map();
      this.eventListeners = new Map();
      this.parentElement = null;
      this.scrollTop = 0;
      this.scrollHeight = 100;
      this.clientHeight = 100;
      this.children = [];
      this.className = "";
      this.style = new Proxy({}, { set: (o, k, v) => { mutations++; o[k] = v; return true; } });
      for (const key of ["value", "disabled", "textContent", "hidden", "checked"]) {
        let value = key === "value" || key === "textContent" ? "" : false;
        Object.defineProperty(this, key, {
          get: () => value,
          set: (next) => { mutations++; value = next; },
        });
      }
    }
    get id() { return this.attributes.get("id") || ""; }
    set id(value) {
      if (this.id) elements.delete("#" + this.id);
      this.attributes.set("id", String(value));
      if (this.id) elements.set("#" + this.id, this);
      mutations++;
    }
    setAttribute(name, value) {
      if (name === "id") this.id = value;
      else {
        this.attributes.set(name, String(value));
        if (name === "class") this.className = String(value);
        mutations++;
      }
    }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    insert(index, children) {
      for (const child of children) {
        if (child.parentElement) {
          const siblings = child.parentElement.children;
          const previous = siblings.indexOf(child);
          siblings.splice(previous, 1);
          if (child.parentElement === this && previous < index) index--;
        }
        child.parentElement = this;
        this.children.splice(index++, 0, child);
      }
      mutations++;
    }
    append(...children) { this.insert(this.children.length, children); }
    prepend(...children) { this.insert(0, children); }
    before(...children) {
      if (this.parentElement) this.parentElement.insert(this.parentElement.children.indexOf(this), children);
    }
    replaceChildren(...children) {
      for (const child of this.children) child.parentElement = null;
      this.children = [];
      this.append(...children);
    }
    addEventListener(type, callback, options) {
      const registered = this.eventListeners.get(type) || [];
      registered.push({ callback, options });
      this.eventListeners.set(type, registered);
    }
    dispatchEvent(event) {
      for (const { callback } of this.eventListeners.get(event.type) || []) callback.call(this, event);
      this["on" + event.type]?.call(this, event);
      return !event.defaultPrevented;
    }
    isRendered() {
      for (let el = this; el; el = el.parentElement)
        if (el.hidden || el.style.display === "none" || el.className.split(/\s+/).includes("usage")) return false;
      return true;
    }
    get offsetTop() {
      const siblings = this.parentElement?.children || [];
      return siblings.slice(0, siblings.indexOf(this)).filter(el => el.isRendered()).length * 100;
    }
    getClientRects() {
      return this.isRendered() ? [{ top: this.offsetTop, bottom: this.offsetTop + 100, height: 100 }] : [];
    }
    getBoundingClientRect() { return this.getClientRects()[0] || { top: 0, bottom: 0, height: 0 }; }
    scrollIntoView() {
      if (this.parentElement) this.parentElement.scrollTop = this.offsetTop;
    }
    focus() { context.document.activeElement = this; }
    requestSubmit() { return elements.get("#composer").onsubmit({ preventDefault() {} }); }
  }
  const root = new Element("main"), header = new Element("header");
  root.append(header);
  const markup = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const [, tag, attributes] of markup.matchAll(/<([a-z][a-z0-9]*)\b([^>]*\bid="[^"]+"[^>]*)>/g)) {
    const el = new Element(tag);
    for (const [, name, value] of attributes.matchAll(/\b([a-z][a-z0-9-]*)="([^"]*)"/g))
      el.setAttribute(name, value);
    root.append(el);
  }
  function querySelector(selector) {
    const matches = el => selector.startsWith("#") ? el.id === selector.slice(1) : el.tagName.toLowerCase() === selector;
    function find(el) {
      for (const child of el.children) {
        if (matches(child)) return child;
        const nested = find(child);
        if (nested) return nested;
      }
      return null;
    }
    return find(root);
  }
  const state = {
    sessions: [session("one")],
    skills: [{ name: "build-project", description: "Built-in project guidance" }, { name: "project/harness-practice", description: "Project practice guidance" }], processes: [], provider: "Agentaus", endpoint: "fixture", runner: "fixture",
    workspace: "/fixture/project", reference: "/fixture/reference",
    profile:{id:"standard-fixture",label:"Standard fixture",bindingSHA256:"b".repeat(64),configurationSHA256:"c".repeat(64)},
  };
  let chatHandler = async () => ({ acceptedEventId: 1 });
  let stateHandler = async () => state;
  let sessionHandler = async () => { const s = session("two"); state.sessions.push(s); return s; };
  const settingsRequests = [];
  let settingsHandler = async body => {
    const target = state.sessions.find(s => s.id === body.sessionId);
    if (!target) throw Error("fixture session missing");
    if (body.skill) target.loadedSkills = [...new Set([...target.loadedSkills, body.skill])];
    target.settings = { maxTokens: body.maxTokens, maxSteps: body.maxSteps, effort: body.effort };
    target.computerEnabled = body.computerEnabled;
    if (Object.hasOwn(body, "projectNotesEnabled")) target.projectNotesEnabled = body.projectNotesEnabled;
    target.projectNotes = { state: !Object.hasOwn(target, "projectNotesEnabled") ? "unset" : typeof target.projectNotesEnabled !== "boolean" ? "unsupported" : target.projectNotesEnabled ? "on" : "off", enabled: target.projectNotesEnabled === true };
    return structuredClone(target);
  };
  const context = vm.createContext({
    crypto: webcrypto,
    URLSearchParams,
    document: {
      querySelector,
      createElement: (tag) => new Element(tag),
      activeElement: null,
    },
    window: { location,
      sessionStorage:{getItem:key=>tabStorage.get(key)??null,setItem:(key,value)=>tabStorage.set(key,String(value))},
      history:{state:null,replaceState(_state,_title,url){location.search=new URL("http://synthetic"+url).search;},pushState(_state,_title,url){location.search=new URL("http://synthetic"+url).search;}},
      addEventListener: (type, callback) => listeners.set(type, callback) },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    Option: function (text, value) { const e = new Element("option"); e.textContent = text; e.value = value; return e; },
    setInterval: () => 1,
    fetch: async (url, options) => {
      let body;
      if (url.startsWith("/api/state")) {
        body = await stateHandler(url);
        const params = new URL("http://fixture" + url).searchParams;
        if (params.get("events") === "paged" && !body.eventPage) {
          const id = params.get("sessionId") || body.sessions[0]?.id;
          const number = (name) => params.has(name) ? Number(params.get(name)) : undefined;
          body = { ...body, sessions: sessionSummaries(body.sessions), eventPage: eventPage(body.sessions, id, { limit: number("limit"), after: number("after"), before: number("before") }) };
        }
      }
      else if (url === "/api/chat") body = await chatHandler(JSON.parse(options.body));
      else if (url === "/api/session") body = await sessionHandler();
      else if (url === "/api/settings") {
        const request = JSON.parse(options.body);
        settingsRequests.push(structuredClone(request));
        body = await settingsHandler(request);
      }
      else if (url.startsWith("/api/files")) body = { path: ".", files: [] };
      else throw Error("Unexpected fixture request: " + url);
      return { ok: true, json: async () => structuredClone(body) };
    },
  });
  const exposed = await vm.runInContext(`(async()=>{${source}\nreturn {poll,render,selectSession,saveSessionSettings,currentSession:selectedSession};})()`, context);
  const prompt = elements.get("#prompt");
  return {
    elements, storage, listeners, state, prompt, settingsRequests, ...exposed,
    settings(handler) { settingsHandler = handler; },
    mutations: () => mutations,
    type(value) { prompt.value = value; prompt.oninput(); },
    chat(handler) { chatHandler = handler; },
    nextState(handler) { stateHandler = handler; },
    submit: () => elements.get("#composer").onsubmit({ preventDefault() {} }),
  };
}


const noteButton = (f, mode) => f.elements.get("#project-notes-" + mode);
await test("Shared notes uses visible Off/On controls, preserves the draft and persists an explicit opt-in", async () => {
  const f = await fixture(); f.type("Draft remains");
  assert.equal(f.elements.get("#project-notes-controls").getAttribute("role"), "group");
  assert.equal(noteButton(f, "off").getAttribute("aria-pressed"), "true");
  await noteButton(f, "on").onclick();
  assert.equal(f.settingsRequests.at(-1).projectNotesEnabled, true);
  assert.equal(noteButton(f, "on").getAttribute("aria-pressed"), "true");
  assert.equal(f.prompt.value, "Draft remains"); await f.poll();
  assert.equal(noteButton(f, "on").getAttribute("aria-pressed"), "true");
  await noteButton(f, "off").onclick();
  assert.equal(f.settingsRequests.at(-1).projectNotesEnabled, false);
  assert.equal(noteButton(f, "off").getAttribute("aria-pressed"), "true");
});
await test("Unrelated settings, skill loading and Send omit the notes field and retain historical raw values", async () => {
  const f = await fixture(); const s = f.state.sessions[0]; s.projectNotesEnabled = "historical"; await f.poll();
  assert.match(f.elements.get("#project-notes-status").textContent, /Unsupported saved value retained/);
  await f.saveSessionSettings("low");
  const skillButton = f.elements.get("#skill-picker").children.find(el => el.dataset.skillName === "build-project");
  await skillButton.onclick(); let chats = 0;
  f.chat(async body => { chats++; assert.equal(Object.hasOwn(body, "projectNotesEnabled"), false); return { acceptedEventId: 1, acceptedEvent: { id: 1, type: "user", detail: { content: body.message } } }; });
  f.type("A complete focused task"); await f.submit();
  assert.equal(f.settingsRequests.length, 2); assert.equal(chats, 1);
  for (const body of f.settingsRequests) assert.equal(Object.hasOwn(body, "projectNotesEnabled"), false);
  assert.equal(s.projectNotesEnabled, "historical");
});
await test("Missing and falsy unsupported history remains off without coercion until an explicit supported selection", async () => {
  const f = await fixture(), s = f.state.sessions[0];
  assert.match(f.elements.get("#project-notes-status").textContent, /Not configured/);
  assert.equal(Object.hasOwn(s, "projectNotesEnabled"), false);
  for (const value of [null, 0, "", "false", {}]) {
    s.projectNotesEnabled = value; await f.poll();
    assert.match(f.elements.get("#project-notes-status").textContent, /Unsupported saved value retained/);
    assert.equal(noteButton(f, "off").getAttribute("aria-pressed"), "true");
    assert.deepEqual(s.projectNotesEnabled, value);
  }
  await noteButton(f, "off").onclick();
  assert.equal(s.projectNotesEnabled, false);
  assert.doesNotMatch(f.elements.get("#project-notes-status").textContent, /Unsupported/);
});
await test("A pending notes click is bound to its selected session and cannot affect a later selection", async () => {
  const f = await fixture(), first = f.state.sessions[0]; let release;
  const other = session("other"); f.state.sessions.push(other);
  f.settings(body => new Promise(resolve => { release = () => {
    assert.equal(body.sessionId, first.id); first.projectNotesEnabled = body.projectNotesEnabled;
    first.projectNotes = { state: "on", enabled: true }; resolve(structuredClone(first));
  }; }));
  f.type("First draft"); const pending = noteButton(f, "on").onclick();
  assert.equal(noteButton(f, "on").disabled, true);
  assert.equal(f.elements.get("#project-notes-controls").getAttribute("aria-busy"), "true");
  f.selectSession(other.id); f.render(); release(); await pending;
  assert.equal(first.projectNotesEnabled, true); assert.equal(Object.hasOwn(other, "projectNotesEnabled"), false);
  assert.equal(f.currentSession().id, other.id); assert.equal(noteButton(f, "off").getAttribute("aria-pressed"), "true");
  f.selectSession(first.id); f.render(); assert.equal(f.prompt.value, "First draft");
});
await test("Busy and maintenance states disable notes and reject handler invocation without dispatch", async () => {
  const f = await fixture(), s = f.state.sessions[0];
  for (const status of ["running", "waiting", "tool", "compacting"]) {
    s.status = status; await f.poll(); assert.equal(noteButton(f, "on").disabled, true);
    const before = f.settingsRequests.length; await noteButton(f, "on").onclick(); assert.equal(f.settingsRequests.length, before);
  }
  s.status = "idle"; f.state.maintenance = true; await f.poll();
  assert.equal(noteButton(f, "on").disabled, true); const before = f.settingsRequests.length;
  await noteButton(f, "on").onclick(); assert.equal(f.settingsRequests.length, before);
});
await test("A failed notes save retains the previous permission and draft without claiming success", async () => {
  const f = await fixture(); f.type("Keep failed-save draft"); f.settings(async () => { throw Error("Synthetic settings refusal"); });
  await noteButton(f, "on").onclick();
  assert.equal(f.state.sessions[0].projectNotes?.enabled === true, false);
  assert.equal(noteButton(f, "off").getAttribute("aria-pressed"), "true");
  assert.equal(f.prompt.value, "Keep failed-save draft"); assert.equal(noteButton(f, "on").disabled, false);
});
