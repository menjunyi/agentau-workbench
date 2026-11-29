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
    return { saved: true };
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
  const exposed = await vm.runInContext(`(async()=>{${source}\nreturn {poll,render,selectSession};})()`, context);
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

const choices = f => f.elements.get("#skill-picker").children.filter(el => el.tagName === "BUTTON");
const choice = (f, name) => choices(f).find(el => el.dataset.skillName === name);
const caption = el => [el.textContent, ...el.children.map(caption)].filter(Boolean).join(" ");

await test("skills are visible buttons with exact namespace/name captions and accessible actions", async () => {
  const f = await fixture();
  assert.equal(f.elements.has("#skill"), false);
  assert.equal(f.elements.get("#skill-picker").getAttribute("role"), "group");
  assert.deepEqual(choices(f).map(b => b.dataset.skillName), ["build-project", "project/harness-practice"]);
  for (const b of choices(f)) {
    assert.equal(b.type, "button");
    assert.ok(caption(b).includes(b.dataset.skillName));
    assert.equal(b.getAttribute("aria-label"), "Load skill " + b.dataset.skillName);
    assert.equal(b.disabled, false);
  }
});

await test("load preserves the existing settings payload and a loaded skill remains explicitly reloadable", async () => {
  const f = await fixture();
  f.elements.get("#maxTokens").value = "8192";
  f.elements.get("#maxSteps").value = "6";
  await f.elements.get("#effort-none").onclick();
  await choice(f, "project/harness-practice").onclick();
  assert.deepEqual(f.settingsRequests[0], { sessionId: "one", maxTokens: 8192, maxSteps: 6, effort: "none", computerEnabled: false, skill: "project/harness-practice" });
  assert.equal(f.elements.get("#loaded").textContent, "project/harness-practice");
  const reload = choice(f, "project/harness-practice");
  assert.equal(reload.getAttribute("aria-label"), "Reload skill project/harness-practice");
  assert.ok(caption(reload).includes("Loaded · Reload"));
  assert.equal(reload.disabled, false);
  await reload.onclick();
  assert.equal(f.settingsRequests.length, 2);
  assert.equal(f.settingsRequests[1].skill, "project/harness-practice");
});

await test("a pending load disables choices and duplicate activation dispatches only once", async () => {
  const f = await fixture(); let resolve;
  f.settings(() => new Promise(r => { resolve = r; }));
  const pending = choice(f, "build-project").onclick();
  assert.equal(f.elements.get("#skill-picker").getAttribute("aria-busy"), "true");
  assert.ok(choices(f).every(b => b.disabled));
  assert.ok(caption(choice(f, "build-project")).includes("Loading…"));
  await choice(f, "project/harness-practice").onclick();
  assert.equal(f.settingsRequests.length, 1);
  resolve({ saved: true }); await pending;
  assert.equal(f.elements.get("#skill-picker").getAttribute("aria-busy"), "false");
  assert.ok(choices(f).every(b => !b.disabled));
});

await test("switching during a load keeps its original session/settings snapshot and both drafts", async () => {
  const f = await fixture(); let resolve;
  f.type("Draft for one");
  f.elements.get("#maxSteps").value = "6";
  f.settings(() => new Promise(r => { resolve = r; }));
  const pending = choice(f, "build-project").onclick();
  f.state.sessions.push(session("two")); await f.poll(); f.selectSession("two");
  f.type("Draft for two");
  f.state.sessions[0].loadedSkills.push("build-project");
  resolve({ saved: true }); await pending;
  assert.equal(f.settingsRequests.length, 1);
  assert.equal(f.settingsRequests[0].sessionId, "one");
  assert.equal(f.settingsRequests[0].maxSteps, 6);
  assert.equal(f.elements.get("#title").textContent, "two");
  assert.equal(f.prompt.value, "Draft for two");
  assert.equal(JSON.parse(f.storage.get("agentauDraft:one")).text, "Draft for one");
  assert.equal(JSON.parse(f.storage.get("agentauDraft:two")).text, "Draft for two");
  assert.equal(f.elements.get("#loaded").textContent, "None");
  assert.equal(choice(f, "build-project").getAttribute("aria-label"), "Load skill build-project");
});

await test("a failed load reports the existing error and retains the draft without a false loaded state", async () => {
  const f = await fixture(); f.type("Keep this draft");
  f.settings(async () => { throw Error("fixture skill load failed"); });
  await choice(f, "build-project").onclick();
  assert.equal(f.settingsRequests.length, 1);
  assert.equal(f.elements.get("#error").hidden, false);
  assert.equal(f.elements.get("#error").textContent, "fixture skill load failed");
  assert.equal(f.elements.get("#loaded").textContent, "None");
  assert.equal(f.prompt.value, "Keep this draft");
  assert.ok(choices(f).every(b => !b.disabled));
});

await test("running and maintenance states refuse button activation without a settings request", async () => {
  const f = await fixture();
  f.state.sessions[0].status = "running"; await f.poll();
  assert.ok(choices(f).every(b => b.disabled)); await choice(f, "build-project").onclick();
  f.state.sessions[0].status = "idle"; f.state.maintenance = true; await f.poll();
  assert.ok(choices(f).every(b => b.disabled)); await choice(f, "build-project").onclick();
  assert.equal(f.settingsRequests.length, 0);
});

await test("empty catalogs and literal skill metadata render without HTML interpretation", async () => {
  const f = await fixture();
  const literal = "project/<b>literal</b>";
  f.state.skills = [{ name: literal, description: "<img src=x>" }]; await f.poll();
  const b = choice(f, literal);
  assert.equal(b.children[0].textContent, literal);
  assert.equal(b.children[0].children.length, 0);
  assert.equal(b.title, "<img src=x>");
  f.state.skills = []; await f.poll();
  assert.equal(choices(f).length, 0);
  assert.equal(caption(f.elements.get("#skill-picker")), "No skills available.");
});
