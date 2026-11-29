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

const modes = ["none", "low", "high"];
const button = (f, mode) => f.elements.get("#effort-" + mode);
const pressed = f => modes.filter(mode => button(f, mode).getAttribute("aria-pressed") === "true");
const skill = (f, name) => f.elements.get("#skill-picker").children.find(el => el.dataset.skillName === name);

await test("Reasoning is three visible real buttons with exact modes and accessible selection", async () => {
  const f = await fixture();
  assert.equal(f.elements.has("#effort"), false);
  assert.equal(f.elements.get("#effort-controls").getAttribute("role"), "group");
  assert.equal(f.elements.get("#effort-controls").getAttribute("aria-label"), "Reasoning");
  assert.deepEqual(pressed(f), ["none"]);
  for (const mode of modes) {
    assert.equal(button(f, mode).tagName, "BUTTON");
    assert.equal(button(f, mode).getAttribute("type"), "button");
    assert.equal(typeof button(f, mode).onclick, "function");
  }
  await button(f, "none").onclick();
  assert.equal(f.settingsRequests.length, 0, "a repeated selected-mode click does not write settings");
});
await test("each ordinary button saves the exact existing API value and renders its acknowledgement", async () => {
  const f = await fixture();
  for (const mode of ["low", "high", "none"]) {
    await button(f, mode).onclick();
    assert.equal(f.settingsRequests.at(-1).effort, mode);
    assert.equal(f.settingsRequests.at(-1).sessionId, "one");
    assert.deepEqual(pressed(f), [mode]);
    assert.equal(f.elements.get("#effort-controls").getAttribute("aria-busy"), "false");
  }
  assert.equal(f.settingsRequests.length, 3);
});
await test("an async mode save keeps its click-time session and settings after selecting another session", async () => {
  const f = await fixture(); let release;
  const two = session("two"); two.settings.effort = "low"; f.state.sessions.push(two);
  f.elements.get("#maxTokens").value = "8192"; f.elements.get("#maxSteps").value = "24"; f.elements.get("#computer").checked = true;
  f.settings(body => new Promise(resolve => { release = () => {
    const target = f.state.sessions.find(s => s.id === body.sessionId); target.settings = { effort: body.effort, maxTokens: body.maxTokens, maxSteps: body.maxSteps }; target.computerEnabled = body.computerEnabled; resolve(structuredClone(target));
  }; }));
  const pending = button(f, "high").onclick();
  f.selectSession("two"); await f.poll();
  assert.deepEqual(pressed(f), ["low"]);
  assert.ok(modes.every(mode => button(f, mode).disabled));
  assert.deepEqual(f.settingsRequests[0], { sessionId: "one", maxTokens: 8192, maxSteps: 24, effort: "high", computerEnabled: true });
  release(); await pending;
  assert.equal(f.state.sessions[0].settings.effort, "high"); assert.equal(two.settings.effort, "low"); assert.deepEqual(pressed(f), ["low"]);
});
await test("pending mode saves block overlapping settings, skills and task submission while preserving drafts", async () => {
  const f = await fixture(); let release, chats = 0;
  f.type("Unsent reasoning draft"); f.chat(async () => { chats++; return {}; });
  f.settings(body => new Promise(resolve => { release = () => { const target = f.state.sessions[0]; target.settings.effort = body.effort; resolve(structuredClone(target)); }; }));
  const pending = button(f, "high").onclick();
  assert.equal(f.elements.get("#effort-controls").getAttribute("aria-busy"), "true");
  assert.ok(modes.every(mode => button(f, mode).disabled));
  await skill(f, "build-project").onclick(); await f.elements.get("#maxSteps").onchange(); await f.submit();
  assert.equal(f.settingsRequests.length, 1); assert.equal(chats, 0); assert.equal(f.prompt.value, "Unsent reasoning draft");
  assert.equal(JSON.parse(f.storage.get("agentauDraft:one")).text, "Unsent reasoning draft");
  release(); await pending; assert.deepEqual(pressed(f), ["high"]); assert.equal(f.prompt.value, "Unsent reasoning draft");
});
await test("busy and maintenance states refuse mode saves even when a handler is invoked directly", async () => {
  const f = await fixture();
  for (const status of ["running", "waiting", "tool", "compacting"]) {
    f.state.sessions[0].status = status; await f.poll(); assert.ok(modes.every(mode => button(f, mode).disabled));
    await button(f, "high").onclick();
  }
  f.state.sessions[0].status = "idle"; f.state.maintenance = true; await f.poll(); await button(f, "low").onclick();
  assert.equal(f.settingsRequests.length, 0);
});
await test("a rejected save retains the draft and prior selected value without retry", async () => {
  const f = await fixture(); f.type("Keep this draft"); f.settings(async () => { throw Error("Synthetic settings refusal"); });
  await button(f, "low").onclick();
  assert.equal(f.settingsRequests.length, 1); assert.deepEqual(pressed(f), ["none"]); assert.equal(f.prompt.value, "Keep this draft");
  assert.match(f.elements.get("#error").textContent, /Synthetic settings refusal/);
  await f.saveSessionSettings("medium"); assert.equal(f.settingsRequests.length, 1);
});
await test("skill loading snapshots the acknowledged visible mode with the other settings", async () => {
  const f = await fixture(); await button(f, "high").onclick();
  f.elements.get("#maxTokens").value = "4096"; f.elements.get("#maxSteps").value = "12"; f.elements.get("#computer").checked = true;
  await skill(f, "project/harness-practice").onclick();
  assert.deepEqual(f.settingsRequests.at(-1), { sessionId: "one", maxTokens: 4096, maxSteps: 12, effort: "high", computerEnabled: true, skill: "project/harness-practice" });
  assert.deepEqual(f.state.sessions[0].loadedSkills, ["project/harness-practice"]);
});
await test("a saved acknowledgement keeps the new mode when only the following poll fails", async () => {
  const f = await fixture(); f.nextState(async () => { throw Error("Synthetic refresh failure"); });
  await button(f, "high").onclick();
  assert.deepEqual(pressed(f), ["high"]); assert.equal(f.settingsRequests.length, 1);
  assert.match(f.elements.get("#error").textContent, /Synthetic refresh failure/);
});

await test("loaded unsupported and falsy values stay exact on render and block all invalid dispatch", async () => {
  for (const value of ["medium", "", 0, false, null, undefined]) {
    const f = await fixture(); f.state.sessions[0].settings.effort = value;
    let chats = 0; f.chat(async () => { chats++; return {}; }); await f.poll();
    assert.equal(Object.hasOwn(f.currentSession().settings, "effort"), true);
    assert.equal(Object.is(f.currentSession().settings.effort, value), true);
    assert.deepEqual(pressed(f), []);
    assert.equal(f.elements.get("#effort-status").hidden, false);
    assert.match(f.elements.get("#effort-status").textContent, /unsupported and retained unchanged/);
    assert.ok(f.elements.get("#effort-status").textContent.includes("Saved reasoning value " + (JSON.stringify(value) ?? "undefined")));
    assert.equal(f.elements.get("#effort-controls").getAttribute("aria-describedby"), "effort-status");
    assert.equal(f.elements.get("#send").disabled, true);
    f.type("Retain this unsupported-mode draft");
    f.elements.get("#maxSteps").value = "24";
    await f.elements.get("#maxSteps").onchange();
    await skill(f, "build-project").onclick(); await f.submit();
    assert.equal(f.settingsRequests.length, 0); assert.equal(chats, 0);
    assert.equal(Object.is(f.currentSession().settings.effort, value), true);
    assert.equal(f.prompt.value, "Retain this unsupported-mode draft");
  }
});
await test("an absent historical value shows the Harness default without rewriting the record on render", async () => {
  const f = await fixture(); delete f.state.sessions[0].settings.effort; await f.poll();
  assert.equal(Object.hasOwn(f.currentSession().settings, "effort"), false);
  assert.deepEqual(pressed(f), ["none"]);
  assert.match(f.elements.get("#effort-status").textContent, /No saved reasoning value.*Harness default/);
  assert.equal(f.settingsRequests.length, 0);
  f.elements.get("#maxSteps").value = "24"; await f.elements.get("#maxSteps").onchange();
  assert.equal(f.settingsRequests.length, 1); assert.equal(f.settingsRequests[0].effort, "none");
});
await test("only an explicit supported choice replaces a retained unsupported value and restores skill saving", async () => {
  const f = await fixture(); f.state.sessions[0].settings.effort = "medium"; await f.poll();
  f.type("Keep draft while choosing a supported value"); await button(f, "high").onclick();
  assert.equal(f.settingsRequests.length, 1); assert.equal(f.settingsRequests[0].effort, "high");
  assert.equal(f.currentSession().settings.effort, "high"); assert.deepEqual(pressed(f), ["high"]);
  assert.equal(f.elements.get("#effort-status").hidden, true);
  await skill(f, "build-project").onclick();
  assert.equal(f.settingsRequests.length, 2); assert.equal(f.settingsRequests[1].effort, "high");
  assert.equal(f.prompt.value, "Keep draft while choosing a supported value");
});
