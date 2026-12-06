import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import { ModelingSession } from "@arch-agent-studio/core";
import { PreviewServer } from "../src/index.js";
import { openSocket, sleep, socketRefused } from "./util.js";

const TOKEN = "preview-token-0123456789abcdef";
const room = (id: string, x: number) => ({ id, name: id, type: "office", x, y: 0, width: 6, depth: 5 });
const servers: PreviewServer[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((s) => s.stop())); });

async function start(token?: string, extra: { host?: string; allowedHosts?: string[] } = {}) {
  const session = new ModelingSession({ sessionId: "preview-test" });
  const preview = new PreviewServer(session, { host: "127.0.0.1", port: 0, ...(token ? { token } : {}), ...extra });
  servers.push(preview);
  const info = await preview.start();
  return { session, preview, info, base: info.url!, wsUrl: info.url!.replace("http", "ws") + "/ws" };
}

/** Raw request so we can send any method and any Host header. */
function raw(base: string, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, method, path, headers }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text, headers: res.headers }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

describe("preview bridge", () => {
  it("binds to loopback and reports itself as read-only", async () => {
    const { info } = await start();
    expect(info).toMatchObject({ enabled: true, running: true, readOnly: true, host: "127.0.0.1", loopbackOnly: true, tokenRequired: false });
    expect(info.port).toBeGreaterThan(0);
    expect(info.endpoints).toEqual(["GET /healthz", "GET /api/state", "GET /api/trace", "WS /ws"]);
  });

  it("serves state and trace over GET", async () => {
    const { session, base } = await start();
    const empty = await (await fetch(`${base}/api/state`)).json();
    expect(empty).toMatchObject({ readOnly: true, scene: null, stepCount: 0, validation: { valid: true } });
    session.createBuilding({ name: "P", width: 20, depth: 10 });
    session.addRoomsBatch(0, [room("a", 0), room("b", 4)]);
    const res = await fetch(`${base}/api/state`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    const state = await res.json();
    expect(state.scene.floors[0].rooms).toHaveLength(2);
    expect(state.validation).toMatchObject({ valid: false, errorCount: 1 });
    expect(state.summary.roomCount).toBe(2);
    const trace = await (await fetch(`${base}/api/trace`)).json();
    expect(trace).toMatchObject({ format: "arch-agent-studio.replay", stepCount: 2 });
    expect(trace.steps[1].toolName).toBe("add_rooms_batch");
    expect(await (await fetch(`${base}/healthz`)).json()).toEqual({ ok: true, readOnly: true });
  });

  it("exposes nothing else: unknown paths are 404, every write method is 405, the model is untouched", async () => {
    const { session, base } = await start();
    session.createBuilding({ name: "RO", width: 20, depth: 10 });
    const before = JSON.stringify(session.building);
    for (const p of ["/", "/index.html", "/api", "/api/state/../../etc/passwd", "/api/state/", "/api/rooms", "/etc/passwd", "/..%2f..%2fetc%2fpasswd", "/api/env", "/.env"]) {
      expect((await raw(base, "GET", p)).status, p).toBe(404);
    }
    for (const m of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      for (const p of ["/api/state", "/api/trace", "/api/rooms", "/"]) {
        const r = await raw(base, m, p, { "Content-Type": "application/json" }, m === "OPTIONS" ? undefined : JSON.stringify({ name: "hacked" }));
        expect(r.status, `${m} ${p}`).toBe(405);
        expect(r.headers.allow).toBe("GET, HEAD");
      }
    }
    expect(JSON.stringify(session.building)).toBe(before);
    expect(session.trace).toHaveLength(1);
  });

  it("rejects requests addressed to a non-loopback Host (DNS rebinding)", async () => {
    const { base, wsUrl } = await start();
    expect((await raw(base, "GET", "/api/state", { Host: "evil.example.com" })).status).toBe(403);
    expect((await raw(base, "GET", "/api/state", { Host: "localhost:1234" })).status).toBe(200);
    expect(await socketRefused(wsUrl, { Origin: "http://evil.example.com" })).toBe(true);
  });

  it("pushes hello on connect and an update after every step, and ignores client messages", async () => {
    const { session, wsUrl } = await start();
    const a = openSocket(wsUrl), b = openSocket(wsUrl);
    await Promise.all([a.opened, b.opened]);
    expect(await a.next()).toMatchObject({ type: "hello", readOnly: true, scene: null, stepCount: 0 });
    await b.next();

    session.createBuilding({ name: "Live", width: 20, depth: 10 });
    const created = await a.next();
    expect(created).toMatchObject({ type: "update", stepCount: 1, traceStep: { toolName: "create_building", ok: true, stepIndex: 0 } });
    expect(created.scene.name).toBe("Live");
    expect(created.traceStep.buildingSnapshot).toBeUndefined();

    session.addRoomsBatch(0, [room("a", 0), room("b", 4)]);
    const bad = await a.next();
    expect(bad.validation).toMatchObject({ valid: false, errorCount: 1 });
    expect(bad.validation.issues[0]).toMatchObject({ code: "ROOM_OVERLAP", roomIds: ["a", "b"] });

    session.modifyRoom(0, "b", { x: 6 });
    expect((await a.next()).validation).toMatchObject({ valid: true, errorCount: 0 });
    session.validateLayout();
    expect((await a.next()).traceStep).toMatchObject({ toolName: "validate_layout", mutated: false });
    expect((await b.next()).traceStep.toolName).toBe("create_building");

    const before = JSON.stringify(session.building);
    a.ws.send(JSON.stringify({ type: "add_room", room: room("evil", 12) }));
    a.ws.send("delete everything");
    await sleep(150);
    expect(JSON.stringify(session.building)).toBe(before);
    expect(session.trace).toHaveLength(4);
    expect(a.pending()).toBe(0);
    a.close(); b.close();
  });

  it("with a token: API and WebSocket need it, healthz does not, and it never appears in responses", async () => {
    const { session, preview, base, wsUrl, info } = await start(TOKEN);
    session.createBuilding({ name: "T", width: 20, depth: 10 });
    expect(info.tokenRequired).toBe(true);
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    const denied = await fetch(`${base}/api/state`);
    expect(denied.status).toBe(401);
    expect(await denied.text()).not.toContain(TOKEN);
    expect((await fetch(`${base}/api/trace`, { headers: { Authorization: "Bearer wrong-token-wrong-token" } })).status).toBe(401);
    expect((await fetch(`${base}/api/state?token=`)).status).toBe(401);
    const okHeader = await fetch(`${base}/api/state`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(okHeader.status).toBe(200);
    expect(await okHeader.text()).not.toContain(TOKEN);
    expect((await fetch(`${base}/api/trace?token=${TOKEN}`)).status).toBe(200);
    expect(JSON.stringify(preview.info())).not.toContain(TOKEN);

    expect(await socketRefused(wsUrl)).toBe(true);
    expect(await socketRefused(`${wsUrl}?token=nope-nope-nope-nope`)).toBe(true);
    const ok = openSocket(`${wsUrl}?token=${TOKEN}`);
    await ok.opened;
    expect(JSON.stringify(await ok.next())).not.toContain(TOKEN);
    ok.close();
  });

  it("start() rejects when the port is taken, and stop() frees the port", async () => {
    const { info, preview } = await start();
    const clash = new PreviewServer(new ModelingSession(), { host: "127.0.0.1", port: info.port! });
    await expect(clash.start()).rejects.toMatchObject({ code: "EADDRINUSE" });
    expect(clash.info().running).toBe(false);
    await preview.stop();
    expect(preview.info()).toMatchObject({ running: false, url: null });
    const again = new PreviewServer(new ModelingSession(), { host: "127.0.0.1", port: info.port! });
    servers.push(again);
    expect((await again.start()).port).toBe(info.port);
  });
  it("behind a named reverse proxy: the configured public name works for HTTP and WebSocket, other names do not", async () => {
    const { base, wsUrl } = await start(undefined, { allowedHosts: ["arch.example.com"] });
    expect((await raw(base, "GET", "/api/state", { Host: "arch.example.com" })).status).toBe(200);
    expect((await raw(base, "GET", "/api/state", { Host: "evil.example.com" })).status).toBe(403);
    const ok = openSocket(wsUrl, { Host: "arch.example.com", Origin: "https://arch.example.com" });
    await ok.opened;
    expect((await ok.next()).type).toBe("hello");
    ok.close();
    expect(await socketRefused(wsUrl, { Host: "arch.example.com", Origin: "https://evil.example.com" })).toBe(true);
    expect(await socketRefused(wsUrl, { Origin: "not a url" })).toBe(true);
    // without the option the public name is refused (default stays loopback names only)
    const plain = await start();
    expect((await raw(plain.base, "GET", "/api/state", { Host: "arch.example.com" })).status).toBe(403);
    expect(await socketRefused(plain.wsUrl, { Origin: "https://arch.example.com" })).toBe(true);
  });

  it("bound to all interfaces: answers to IP addresses only, never to a DNS name (rebinding)", async () => {
    const { info } = await start(TOKEN, { host: "0.0.0.0" });
    expect(info).toMatchObject({ loopbackOnly: false, tokenRequired: true });
    const base = `http://127.0.0.1:${info.port}`;
    const auth = { Authorization: `Bearer ${TOKEN}` };
    expect((await raw(base, "GET", "/api/state", { ...auth, Host: `127.0.0.1:${info.port}` })).status).toBe(200);
    expect((await raw(base, "GET", "/api/state", { ...auth, Host: "rebind.evil.example" })).status).toBe(403);
    expect((await raw(base, "GET", "/api/state", { ...auth, Host: "localhost" })).status).toBe(403);
  });

  it("odd request targets get a plain 404, not a crash", async () => {
    const { base } = await start();
    expect((await raw(base, "GET", "//")).status).toBe(404);
    expect((await raw(base, "GET", "//api/state")).status).toBe(404);
    expect((await raw(base, "GET", "/healthz")).status).toBe(200);
  });
});
