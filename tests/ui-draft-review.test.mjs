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
    settings: { maxTokens: 16384, maxSteps: 80, effort: "medium" },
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
    constructor() {
      this.dataset = {};
      this.scrollTop = 0;
      this.scrollHeight = 100;
      this.clientHeight = 100;
      this.children = [];
      this.style = new Proxy({}, { set: (o, k, v) => { mutations++; o[k] = v; return true; } });
      for (const key of ["value", "disabled", "textContent", "hidden", "checked"]) {
        let value = key === "value" || key === "textContent" ? "" : false;
        Object.defineProperty(this, key, {
          get: () => value,
          set: (next) => { mutations++; value = next; },
        });
      }
    }
    append(...children) { mutations++; this.children.push(...children); }
    prepend(...children) { mutations++; this.children.unshift(...children); }
    replaceChildren(...children) { mutations++; this.children = children; }
    focus() { context.document.activeElement = this; }
    requestSubmit() { return elements.get("#composer").onsubmit({ preventDefault() {} }); }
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
      querySelector: (id) => {
        if (!elements.has(id)) elements.set(id, new Element());
        return elements.get(id);
      },
      createElement: () => new Element(),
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
    Option: function (text, value) { const e = new Element(); e.textContent = text; e.value = value; return e; },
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
