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
  for (const [, tag, id] of markup.matchAll(/<([a-z][a-z0-9]*)\b[^>]*\bid="([^"]+)"/g)) {
    const el = new Element(tag);
    el.id = id;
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
    skills: [], processes: [], provider: "Agentaus", endpoint: "fixture", runner: "fixture",
    workspace: "/fixture/project", reference: "/fixture/reference",
    profile:{id:"standard-fixture",label:"Standard fixture",bindingSHA256:"b".repeat(64),configurationSHA256:"c".repeat(64)},
  };
  let chatHandler = async () => ({ acceptedEventId: 1 });
  let stateHandler = async () => state;
  let sessionHandler = async () => { const s = session("two"); state.sessions.push(s); return s; };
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
      else if (url.startsWith("/api/files")) body = { path: ".", files: [] };
      else throw Error("Unexpected fixture request: " + url);
      return { ok: true, json: async () => structuredClone(body) };
    },
  });
  const exposed = await vm.runInContext(`(async()=>{${source}\nreturn {poll,render};})()`, context);
  const prompt = elements.get("#prompt");
  return {
    elements, storage, listeners, state, prompt, ...exposed,
    mutations: () => mutations,
    type(value) { prompt.value = value; prompt.oninput(); },
    chat(handler) { chatHandler = handler; },
    nextState(handler) { stateHandler = handler; },
    submit: () => elements.get("#composer").onsubmit({ preventDefault() {} }),
  };
}

await test("an unchanged idle poll does not mutate the DOM", async () => {
  const f = await fixture();
  const before = f.mutations();
  await f.poll();
  assert.equal(f.mutations(), before);
});

await test("sending a task preserves edits made before its acknowledgement", async () => {
  const f = await fixture();
  let accept;
  f.chat(() => new Promise((resolve) => { accept = resolve; }));
  f.type("task being submitted");
  const pending = f.submit();
  f.type("next task typed while waiting");
  f.state.sessions[0].events.push({
    id: 1, type: "user", time: "2026-11-27T17:10:00Z",
    detail: { content: "task being submitted" },
  });
  accept({ acceptedEventId: 1 });
  await pending;
  assert.equal(f.prompt.value, "next task typed while waiting");
  assert.equal(JSON.parse(f.storage.get("agentauDraft:one")).text, "next task typed while waiting");
});

await test("a failed refresh after new-session creation cannot reassign the previous draft", async () => {
  const f = await fixture();
  f.type("draft for original session");
  f.nextState(async () => { throw Error("fixture refresh failed"); });
  await f.elements.get("#new").onclick();
  f.listeners.get("beforeunload")();
  assert.equal(JSON.parse(f.storage.get("agentauDraft:one")).text, "draft for original session");
  assert.equal(f.storage.get("agentauDraft:two"), undefined);
});

await test("a response from an older poll cannot replace a newer state", async () => {
  const f = await fixture();
  const requests = [];
  f.nextState(() => new Promise((resolve) => requests.push(resolve)));
  const older = f.poll(), newer = f.poll();
  requests[1]({ ...f.state, sessions: [{ ...f.state.sessions[0], title: "newer state" }] });
  await newer;
  requests[0]({ ...f.state, sessions: [{ ...f.state.sessions[0], title: "stale state" }] });
  await older;
  assert.equal(f.elements.get("#title").textContent, "newer state");
});

await test("a failed chat acknowledgement leaves the submitted draft available", async () => {
  const f = await fixture();
  f.type("unsaved server task");
  f.chat(async () => { throw Error("fixture connection interrupted"); });
  await f.submit();
  assert.equal(f.prompt.value, "unsaved server task");
  assert.equal(JSON.parse(f.storage.get("agentauDraft:one")).text, "unsaved server task");
});

await test("an accepted task clears only its submitted draft after a session switch", async () => {
  const f = await fixture();
  let accept;
  f.chat(() => new Promise((resolve) => { accept = resolve; }));
  f.type("first session task");
  const pending = f.submit();
  await f.elements.get("#new").onclick();
  f.type("second session draft");
  f.state.sessions[0].events.push({
    id: 1, type: "user", time: "2026-11-27T17:10:00Z",
    detail: { content: "first session task" },
  });
  accept({ acceptedEventId: 1 });
  await pending;
  assert.equal(f.storage.get("agentauDraft:one"), undefined);
  assert.equal(f.prompt.value, "second session draft");
  assert.equal(JSON.parse(f.storage.get("agentauDraft:two")).text, "second session draft");
});
