import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { ModelingSession } from "@arch-agent-studio/core";
import { PreviewServer, loadStaticSite, parseConfig, WS_PROTOCOL } from "../src/index.js";

const TOKEN = "viewer-hosting-token-0123456789";
const SECRET = "TOP-SECRET-OUTSIDE-THE-BUILD";
const INDEX = `<!doctype html><title>viewer</title><script type="module" src="./assets/app.js"></script>`;
let tmp = "", dist = "";

beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "arch-viewer-"));
  dist = path.join(tmp, "dist");
  mkdirSync(path.join(dist, "assets"), { recursive: true });
  writeFileSync(path.join(dist, "index.html"), INDEX);
  writeFileSync(path.join(dist, "assets", "app.js"), "console.log('viewer')");
  writeFileSync(path.join(dist, "assets", "app.css"), "body{margin:0}");
  writeFileSync(path.join(dist, "assets", "chair.glb"), "glTF");
  writeFileSync(path.join(dist, "assets", "plaster.jpg"), "JPEG");
  writeFileSync(path.join(dist, ".env"), SECRET);                 // dotfile: never listed
  writeFileSync(path.join(dist, "notes.sh"), SECRET);             // unknown type: never listed
  writeFileSync(path.join(tmp, "secret.txt"), SECRET);            // sibling of the build dir
  writeFileSync(path.join(tmp, "secret.json"), JSON.stringify({ SECRET }));
  symlinkSync(path.join(tmp, "secret.json"), path.join(dist, "link.json")); // symlink out of the build
  symlinkSync(tmp, path.join(dist, "up"));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const servers: PreviewServer[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((s) => s.stop())); });

async function start(opts: { token?: string; viewerDir?: string } = { viewerDir: undefined }) {
  const session = new ModelingSession({ sessionId: "hosting-test" });
  const preview = new PreviewServer(session, { host: "127.0.0.1", port: 0, viewerDir: "viewerDir" in opts ? opts.viewerDir : dist, ...(opts.token ? { token: opts.token } : {}) } as never);
  servers.push(preview);
  const info = await preview.start();
  return { session, info, base: info.url!, wsUrl: info.url!.replace("http", "ws") + "/ws" };
}
const hosted = (token?: string) => start({ viewerDir: dist, ...(token ? { token } : {}) });

/** Raw request: the path is sent exactly as written (fetch would normalise "../" away). */
function raw(base: string, method: string, target: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, method, path: target, headers }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text, headers: res.headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

/** Open a WebSocket offering sub-protocols; resolves with what happened. */
function dial(url: string, protocols: string[], headers: Record<string, string> = {}): Promise<{ open: boolean; protocol: string; hello?: any }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, protocols, { headers });
    const fail = () => { try { ws.terminate(); } catch { /* gone */ } resolve({ open: false, protocol: "" }); };
    ws.once("error", fail);
    ws.once("unexpected-response", fail);
    ws.once("message", (data) => { const protocol = ws.protocol; ws.terminate(); resolve({ open: true, protocol, hello: JSON.parse(String(data)) }); });
  });
}
const bearer = (t: string) => "bearer." + Buffer.from(t, "utf8").toString("base64url");

describe("preview hosts the built viewer page, read-only", () => {
  it("GET / returns the page, assets come back with their real content types and the security headers", async () => {
    const { base, info } = await hosted();
    expect(info.viewerHosted).toBe(true);
    expect(info.endpoints).toContain("GET / (viewer page)");
    for (const p of ["/", "/index.html"]) {
      const r = await raw(base, "GET", p);
      expect(r.status).toBe(200);
      expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(r.body).toBe(INDEX);
    }
    const js = await raw(base, "GET", "/assets/app.js?v=1");
    expect(js).toMatchObject({ status: 200, body: "console.log('viewer')" });
    expect(js.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect((await raw(base, "GET", "/assets/app.css")).headers["content-type"]).toBe("text/css; charset=utf-8");
    expect((await raw(base, "GET", "/assets/chair.glb")).headers["content-type"]).toBe("model/gltf-binary");
    expect((await raw(base, "GET", "/assets/plaster.jpg")).headers["content-type"]).toBe("image/jpeg");
    for (const r of [js, await raw(base, "GET", "/")]) {
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.headers["referrer-policy"]).toBe("no-referrer");
      expect(r.headers["cache-control"]).toBe("no-store");
    }
    const head = await raw(base, "HEAD", "/");
    expect(head).toMatchObject({ status: 200, body: "" });
    expect(head.headers["content-length"]).toBe(String(Buffer.byteLength(INDEX)));
  });

  it("a missing asset is a plain-text 404, not JSON and not the page; unknown /api paths stay JSON 404", async () => {
    const { base } = await hosted();
    for (const p of ["/assets/missing.js", "/favicon.ico", "/assets", "/assets/", "/index.htm", "/some/page"]) {
      const r = await raw(base, "GET", p);
      expect(r.status, p).toBe(404);
      expect(r.headers["content-type"], p).toBe("text/plain; charset=utf-8");
      expect(r.body, p).toBe("Not found\n");
    }
    const api = await raw(base, "GET", "/api/rooms");
    expect(api.status).toBe(404);
    expect(api.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect((await raw(base, "GET", "/api/state")).status).toBe(200);
    expect((await raw(base, "GET", "/healthz")).status).toBe(200);
  });

  it("nothing outside the build can be read: traversal, encodings, dotfiles, symlinks, other file types", async () => {
    const { base } = await hosted();
    const attempts = [
      "/../secret.txt", "/assets/../../secret.txt", "/assets/../../secret.json", "/%2e%2e/secret.txt", "/%2e%2e%2fsecret.json",
      "/..%2fsecret.txt", "/assets/..%2f..%2fsecret.json", "/assets/%2e%2e/%2e%2e/secret.txt", "/..\\secret.txt", "/assets\\..\\..\\secret.txt",
      "/....//secret.txt", "/%252e%252e/secret.txt", "//secret.txt", "/assets//app.js", "/./.env", "/.env", "/notes.sh", "/link.json",
      "/up/secret.txt", "/up/secret.json", "/etc/passwd", "/../../../../etc/passwd", "/%00", "/index.html%00.js", "/index.html/", "/assets/app.js/..",
      `/${encodeURIComponent(path.join(tmp, "secret.txt"))}`, "/C:/Windows/win.ini", "/file:///etc/passwd",
    ];
    for (const a of attempts) {
      const r = await raw(base, "GET", a);
      expect(r.body, a).not.toContain(SECRET);
      expect([404, 400], a).toContain(r.status);
    }
    // A path that normalises to a real asset serves that asset and nothing else.
    expect((await raw(base, "GET", "/assets/../index.html")).body).toBe(INDEX);
    const site = loadStaticSite(dist)!;
    expect([...site.assets.keys()].sort()).toEqual(["/", "/assets/app.css", "/assets/app.js", "/assets/chair.glb", "/assets/plaster.jpg", "/index.html"]);
  });

  it("still GET/HEAD only: every write method is 405 on the page and its assets, and the Host check still applies", async () => {
    const { base, session } = await hosted();
    for (const m of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      for (const p of ["/", "/index.html", "/assets/app.js"]) {
        const r = await raw(base, m, p);
        expect(r.status, `${m} ${p}`).toBe(405);
        expect(r.headers.allow).toBe("GET, HEAD");
      }
    }
    expect(session.trace).toHaveLength(0);
    for (const p of ["/", "/assets/app.js"]) expect((await raw(base, "GET", p, { Host: "evil.example" })).status).toBe(403);
  });

  it("without a usable build it runs API-only and says so", async () => {
    for (const viewerDir of [undefined, path.join(tmp, "nope"), path.join(dist, "assets") /* no index.html */, path.join(dist, "index.html") /* a file */]) {
      const { base, info } = await start({ viewerDir });
      expect(info.viewerHosted).toBe(false);
      expect(info.endpoints).toEqual(["GET /healthz", "GET /api/state", "GET /api/trace", "WS /ws"]);
      if (viewerDir) expect(info.note).toMatch(/No viewer build was found/);
      const r = await raw(base, "GET", "/");
      expect(r).toMatchObject({ status: 404, body: "Not found\n" });
      expect((await raw(base, "GET", "/api/state")).status).toBe(200);
    }
    expect(loadStaticSite(path.join(tmp, "nope"))).toBeNull();
  });

  it("--viewer-dir / ARCH_VIEWER_DIR choose the build directory", () => {
    expect(parseConfig([], {}, "/work").viewerDir).toBeUndefined();
    expect(parseConfig(["--viewer-dir", "site"], {}, "/work").viewerDir).toBe(path.resolve("/work", "site"));
    expect(parseConfig([], { ARCH_VIEWER_DIR: "/srv/viewer" }, "/work").viewerDir).toBe("/srv/viewer");
  });

  it("allows .webm cutscene assets with video/webm MIME type", () => {
    const dir = path.join(tmp, "webm-site");
    mkdirSync(path.join(dir, "cutscenes"), { recursive: true });
    writeFileSync(path.join(dir, "index.html"), INDEX);
    writeFileSync(path.join(dir, "cutscenes", "intro.webm"), "WEBM");
    const site = loadStaticSite(dir)!;
    expect(site.assets.get("/cutscenes/intro.webm")?.type).toBe("video/webm");
  });
});

describe("token gate with the hosted page", () => {
  it("the page loads without the token, the model data does not (401), and the token never appears in a response", async () => {
    const { base, session, info } = await hosted(TOKEN);
    session.createBuilding({ name: "Gate", width: 20, depth: 10 });
    expect(info.tokenRequired).toBe(true);
    expect(JSON.stringify(info)).not.toContain(TOKEN);
    const page = await raw(base, "GET", "/");
    expect(page.status).toBe(200);
    expect((await raw(base, "GET", "/assets/app.js")).status).toBe(200);
    for (const p of ["/api/state", "/api/trace"]) {
      const no = await raw(base, "GET", p);
      expect(no.status, p).toBe(401);
      expect(no.headers["www-authenticate"]).toBe("Bearer");
      expect(no.body).not.toContain("Gate");
      expect((await raw(base, "GET", p, { Authorization: "Bearer wrong-token-0000000000" })).status).toBe(401);
      const ok = await raw(base, "GET", p, { Authorization: `Bearer ${TOKEN}` });
      expect(ok.status).toBe(200);
      expect(ok.body).toContain("Gate");
      expect(ok.body + JSON.stringify(ok.headers) + page.body + JSON.stringify(page.headers)).not.toContain(TOKEN);
    }
  });

  it("WebSocket: the token travels as a sub-protocol, only 'arch-preview' is echoed, wrong or missing tokens are refused", async () => {
    const { wsUrl, session } = await hosted(TOKEN);
    session.createBuilding({ name: "Gate", width: 20, depth: 10 });
    const good = await dial(wsUrl, [WS_PROTOCOL, bearer(TOKEN)]);
    expect(good.open).toBe(true);
    expect(good.protocol).toBe("arch-preview");
    expect(good.hello).toMatchObject({ type: "hello", readOnly: true, stepCount: 1 });
    expect(JSON.stringify(good.hello)).not.toContain(TOKEN);

    expect((await dial(wsUrl, [WS_PROTOCOL])).open).toBe(false);
    expect((await dial(wsUrl, [WS_PROTOCOL, bearer("wrong-token-0000000000")])).open).toBe(false);
    expect((await dial(wsUrl, [WS_PROTOCOL, "bearer."])).open).toBe(false);
    expect((await dial(wsUrl, [WS_PROTOCOL, `bearer.${TOKEN}`.replace(/[^\w.-]/g, "")])).open).toBe(false); // raw, not base64url of it
    // A page on another origin cannot subscribe even with the right token.
    expect((await dial(wsUrl, [WS_PROTOCOL, bearer(TOKEN)], { Origin: "http://evil.example" })).open).toBe(false);
    // Header and query forms from M1 keep working for scripts.
    expect((await dial(wsUrl, [WS_PROTOCOL], { Authorization: `Bearer ${TOKEN}` })).open).toBe(true);
    expect((await dial(`${wsUrl}?token=${TOKEN}`, [WS_PROTOCOL])).open).toBe(true);
  });

  it("without a token the page's plain 'arch-preview' offer is accepted and echoed", async () => {
    const { wsUrl } = await hosted();
    const r = await dial(wsUrl, [WS_PROTOCOL]);
    expect(r).toMatchObject({ open: true, protocol: "arch-preview" });
    expect(r.hello).toMatchObject({ type: "hello", scene: null });
  });
});
