import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {
  ROOT,
  PROJECT,
  DESKTOP_AVAILABLE,
  DESKTOP_UNAVAILABLE_REASON,
  DESKTOP_CAPABILITY,
  STATE,
  WORKSPACE,
  PORT,
  GATEWAY_PORT,
  API_KEY,
  ENDPOINT,
  GATEWAY_TOKEN,
  within,
  redact,
  atomic,
} from "./config.mjs";
import {
  sessions,
  createSession,
  start,
  startCampaign,
  reviewCampaign,
  stop,
  view,
  save,
  event,
  compact,
  startCompact,
  activeSessionCount,
} from "./runtime.mjs";
import {
  INPUTS,
  listSkills,
  processList,
  invalidateComputerSession,
  requestComputerPermissions,
} from "./tools.mjs";
import { VM_PREVIEW_PORT, VM_DATA } from "./lima-runner.mjs";
import { permissionWindowState } from "./permissions.mjs";
import { sessionSummaries, eventPage } from "./event-pages.mjs";
import { campaignView } from "./verified-campaign.mjs";
let permissionRequest = null;
let gatewayRequests = 0;
let maintenance = false;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};
function json(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}
async function body(req) {
  const chunks = [];
  let bytes = 0;
  for await (const b of req) {
    bytes += b.length;
    if (bytes > 2000000) throw Error("Request too large");
    chunks.push(b);
  }
  // A body can finish after a maintenance lock was acquired by another request.
  if (
    maintenance &&
    !["/api/maintenance", "/api/stop"].includes(req.url.split("?")[0])
  )
    throw Error("The workbench is undergoing maintenance. Saved sessions remain available; continue after maintenance.");
  return bytes ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}
function session(id) {
  const s = sessions.get(id);
  if (!s) throw Error("Session not found");
  return s;
}
const handler = async (req, res) => {
  let trackedGateway = false;
  try {
    const host = req.headers.host || "";
    if (!["127.0.0.1", "localhost"].includes(host.split(":")[0]))
      return json(res, 403, { error: "Loopback host required" });
    const isGateway = req.socket.localPort === GATEWAY_PORT;
    if (
      isGateway &&
      req.url !== "/api/gateway/chat/completions" &&
      req.url !== "/healthz"
    )
      return json(res, 403, {
        error: "Gateway exposes only Agentaus completions",
      });
    if (!isGateway && req.url === "/api/gateway/chat/completions")
      return json(res, 404, { error: "Use the dedicated project gateway" });
    const origin = req.headers.origin;
    if (
      origin &&
      ![`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`].includes(origin)
    )
      return json(res, 403, { error: "Foreign origin denied" });
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (
      maintenance &&
      req.method === "POST" &&
      !["/api/maintenance", "/api/stop"].includes(url.pathname)
    )
      return json(res, 503, {
        error: "The workbench is undergoing maintenance. Saved sessions remain available; continue after maintenance.",
      });
    if (url.pathname === "/healthz")
      return json(res, 200, {
        ok: true,
        service: "agentau-workbench",
        provider: "Agentaus",
        workspace: WORKSPACE,
        release: process.env.AGENTAU_RELEASE || "development",
        pid: process.pid,
      });
    if (req.method === "GET" && url.pathname === "/api/state") {
      if (!sessions.size) createSession();
      const paged = url.searchParams.get("events") === "paged";
      const requestedId = url.searchParams.get("sessionId") || sessions.keys().next().value;
      const numeric = (name) => url.searchParams.has(name) ? Number(url.searchParams.get(name)) : undefined;
      return json(res, 200, {
        provider: "Agentaus only",
        runner: `Dedicated Linux VM (${PROJECT.driver.instance})`,
        profile: { id: PROJECT.profileID, label: PROJECT.guidance.projectLabel, bindingSHA256: PROJECT.bindingSHA256, configurationSHA256: PROJECT.profileSHA256 },
        previewURL: `http://127.0.0.1:${VM_PREVIEW_PORT}`,
        runtimeData: VM_DATA,
        endpoint: ENDPOINT,
        connected: Boolean(API_KEY),
        workspace: WORKSPACE,
        reference: PROJECT.controller.referenceIndex,
        skills: listSkills(),
        sessions: paged ? sessionSummaries(sessions) : [...sessions.values()].map(view),
        ...(paged ? { eventPage: eventPage(sessions, requestedId, {
          limit: numeric("limit"), after: numeric("after"), before: numeric("before"),
        }) } : {}),
        campaignSessionId: requestedId,
        campaign: campaignView(sessions.get(requestedId)?.campaign),
        processes: processList(),
        permissionWindow: permissionWindowState(),
        gatewayRequests,
        activeSessions: activeSessionCount(),
        maintenance,
        capabilities: { desktop: { ...DESKTOP_CAPABILITY, available: DESKTOP_AVAILABLE,
          reason: DESKTOP_AVAILABLE ? null : DESKTOP_UNAVAILABLE_REASON } },
        nativeVision: {
          provider: "Agentaus built-in agentaus_image_analyse",
          integrated: DESKTOP_AVAILABLE,
          desktopAccepted: false,
          observation: DESKTOP_AVAILABLE ? "Required AgentAU image analysis with OS accessibility target geometry; platform acceptance remains separate" : DESKTOP_UNAVAILABLE_REASON,
        },
      });
    }
    if (req.method === "GET" && url.pathname === "/api/files") {
      const p = within(url.searchParams.get("path") || ".");
      if (fs.statSync(p).isDirectory())
        return json(res, 200, {
          path: p,
          files: fs
            .readdirSync(p, { withFileTypes: true })
            .filter(
              (e) => ![".npm-cache", "node_modules", ".git"].includes(e.name),
            )
            .map((e) => ({
              name: e.name,
              type: e.isDirectory() ? "directory" : "file",
            })),
        });
      return json(res, 200, {
        path: p,
        content: fs.readFileSync(p, "utf8").slice(0, 100000),
      });
    }
    if (req.method === "POST" && url.pathname === "/api/maintenance") {
      const b = await body(req);
      if (b.enabled === true) {
        if (
          [...sessions.values()].some((s) =>
            ["running", "waiting", "tool", "compacting"].includes(s.status),
          ) ||
          gatewayRequests ||
          activeSessionCount() ||
          permissionRequest ||
          permissionWindowState().open
        )
          throw Error(
            "Wait for all tasks, AI requests and permission windows to finish",
          );
        maintenance = true;
      } else if (b.enabled === false) maintenance = false;
      else throw Error("An explicit maintenance enabled flag is required");
      return json(res, 200, { maintenance });
    }
    if (req.method === "POST" && url.pathname === "/api/session")
      return json(res, 200, view(createSession()));
    if (req.method === "POST" && url.pathname === "/api/campaign/review") {
      const b = await body(req);
      return json(res, 200, { review: reviewCampaign(session(b.sessionId), b) });
    }
    if (req.method === "POST" && url.pathname === "/api/campaign") {
      const b = await body(req);
      startCampaign(session(b.sessionId), b);
      return json(res, 202, { accepted: true });
    }
    if (req.method === "POST" && url.pathname === "/api/chat") {
      const b = await body(req),
        s = session(b.sessionId);
      start(s, b.message);
      return json(res, 202, {
        id: s.id,
        status: s.status,
        acceptedEventId: s.events.findLast((e) => e.type === "user")?.id,
        acceptedEvent: s.events.findLast((e) => e.type === "user"),
      });
    }
    if (req.method === "POST" && url.pathname === "/api/stop") {
      const b = await body(req);
      stop(session(b.sessionId));
      return json(res, 200, { stopped: true });
    }
    if (req.method === "POST" && url.pathname === "/api/settings") {
      const b = await body(req),
        s = session(b.sessionId);
      if (b.computerEnabled === true && !DESKTOP_AVAILABLE) return json(res, 409, { error: DESKTOP_UNAVAILABLE_REASON });
      if (["running", "waiting", "tool", "compacting"].includes(s.status))
        throw Error("Stop the session before changing settings");
      if (b.maxTokens !== undefined)
        s.settings.maxTokens = Math.min(
          32768,
          Math.max(512, Number(b.maxTokens) || 16384),
        );
      if (b.effort !== undefined) {
        if (!["none", "low", "high"].includes(b.effort))
          throw Error("Agentaus supports reasoning effort none, low or high");
        s.settings.effort = b.effort;
      }
      if (b.maxSteps !== undefined)
        s.settings.maxSteps = Math.min(
          200,
          Math.max(1, Number(b.maxSteps) || 80),
        );
      if (b.computerEnabled !== undefined) {
        s.computerEnabled = b.computerEnabled === true;
        if (!s.computerEnabled) invalidateComputerSession(s.id, "stop");
      }
      if (b.skill) {
        const sk = listSkills().find((x) => x.name === b.skill);
        if (!sk) throw Error("Skill not found");
        s.loadedSkills = [...new Set([...s.loadedSkills, b.skill])];
        s.messages.push({
          role: "user",
          content: `Use this selected skill as working guidance:\n${fs.readFileSync(sk.path, "utf8")}`,
        });
        event(s, "skill", { name: b.skill });
      }
      save(s);
      event(s, "settings", {
        ...s.settings,
        computerEnabled: s.computerEnabled,
      });
      return json(res, 200, view(s));
    }
    if (req.method === "POST" && url.pathname === "/api/computer/permissions") {
      if (!DESKTOP_AVAILABLE) return json(res, 409, { error: DESKTOP_UNAVAILABLE_REASON });
      const b = await body(req),
        s = session(b.sessionId);
      if (permissionRequest || permissionWindowState().open)
        throw Error(
          "A desktop permissions window is already open. Complete or close it before retrying.",
        );
      event(s, "permissions_requested", {
        application: DESKTOP_CAPABILITY.mode === 'portable-desktop' ? 'AgentAU Portable Desktop' : 'AgentAU Computer',
        computerEnabled: s.computerEnabled,
      });
      try {
        permissionRequest = requestComputerPermissions(s.id);
        const result = await permissionRequest;
        event(
          s,
          result.pending ? "permissions_waiting" : "permissions_result",
          result,
        );
        return json(res, 200, result);
      } catch (e) {
        event(s, "permissions_error", { message: redact(e.message) });
        throw e;
      } finally {
        permissionRequest = null;
      }
    }
    if (req.method === "POST" && url.pathname === "/api/compact") {
      const b = await body(req),
        s = session(b.sessionId);
      if (["running", "waiting", "tool", "compacting"].includes(s.status))
        throw Error("Stop before compacting");
      await startCompact(s);
      save(s);
      return json(res, 200, { compacted: true });
    }
    if (
      req.method === "POST" &&
      url.pathname === "/api/gateway/chat/completions"
    ) {
      if (req.headers.authorization !== `Bearer ${GATEWAY_TOKEN}`)
        return json(res, 401, { error: "Project gateway token required" });
      gatewayRequests += 1;
      trackedGateway = true;
      const b = await body(req);
      if (!Array.isArray(b.messages) || b.stream === true)
        return json(res, 400, {
          error: "Gateway accepts non-streaming Chat Completions with messages",
        });
      const started = Date.now();
      let upstream, text;
      try {
        upstream = await fetch(ENDPOINT, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${API_KEY}`,
            "Content-Type": "application/json",
            Accept: "*/*",
            "User-Agent": "AgentAU-Workbench/0.1",
          },
          body: JSON.stringify({
            ...b,
            model: "agentaus.v1",
            stream: false,
            system_prompt_overwrite: true,
            reasoning_effort: b.reasoning_effort || "none",
          }),
          signal: AbortSignal.timeout(240000),
        });
        text = await upstream.text();
      } catch (e) {
        fs.appendFileSync(
          path.join(STATE, "gateway-audit.jsonl"),
          JSON.stringify({
            time: new Date().toISOString(),
            status: "transport_error",
            elapsedMs: Date.now() - started,
            endpoint: ENDPOINT,
            errorType: e.name,
          }) + "\n",
          { mode: 0o600 },
        );
        throw Error("Agentaus gateway request failed: " + e.name);
      }
      let response;
      try {
        response = JSON.parse(text);
      } catch {}
      fs.appendFileSync(
        path.join(STATE, "gateway-audit.jsonl"),
        JSON.stringify({
          time: new Date().toISOString(),
          status: upstream.status,
          elapsedMs: Date.now() - started,
          requestedModel: "agentaus.v1",
          returnedModel: response?.model || null,
          endpoint: ENDPOINT,
          requestId: response?.id || upstream.headers.get("x-request-id"),
          finishReason: response?.choices?.[0]?.finish_reason || null,
          usage: response?.usage || null,
          errorType: upstream.ok
            ? null
            : response?.error?.type || "provider_http_error",
          toolTypes: Array.isArray(b.tools) ? b.tools.map((x) => x.type) : [],
        }) + "\n",
        { mode: 0o600 },
      );
      res.writeHead(upstream.status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      return res.end(redact(text));
    }
    if (url.pathname.startsWith("/api/"))
      return json(res, 404, { error: "Unknown endpoint" });
    const file = path.join(
      ROOT,
      "public",
      url.pathname === "/" ? "index.html" : url.pathname.slice(1),
    );
    if (
      !file.startsWith(path.join(ROOT, "public") + path.sep) ||
      !fs.existsSync(file)
    )
      return json(res, 404, { error: "Not found" });
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; script-src 'self'; frame-ancestors 'none'",
    });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    json(res, 400, { error: redact(e.message) });
  } finally {
    if (trackedGateway) gatewayRequests -= 1;
  }
};
const server = http.createServer(handler);
const gateway = http.createServer(handler);
gateway.listen(GATEWAY_PORT, "127.0.0.1", () =>
  console.log(`Agentaus-only project gateway: 127.0.0.1:${GATEWAY_PORT}`),
);
server.listen(PORT, "127.0.0.1", () =>
  console.log(
    `AgentAU Workbench: http://127.0.0.1:${PORT} · isolated project ${WORKSPACE} · ${API_KEY ? "key loaded privately" : "NO KEY"}`,
  ),
);
