/**
 * Read-only preview bridge: a tiny HTTP + WebSocket server that lets a browser watch the
 * building evolve. It can never change the model, read local files or run anything.
 *
 *   GET /healthz     liveness, no token needed, reveals nothing about the scene
 *   GET /api/state   current building + validation
 *   GET /api/trace   the session trace (Replay document)
 *   WS  /ws          server -> client push of { type: "update", scene, validation, traceStep }
 *   GET /            the built viewer page and its assets, when a viewer build was found (see staticSite.ts)
 *
 * Everything else is 404, every non-GET method is 405, WebSocket messages from clients are ignored.
 *
 * The page itself is public (it contains no model data, and it has to load before it can ask
 * for the token); the model data behind /api and /ws needs the token when one is configured.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { summarizeBuilding, type ModelingSession, type TraceStep } from "@arch-agent-studio/core";
import { isIP } from "node:net";
import { hostNameOf, isLoopbackHost } from "./config.js";
import { loadStaticSite, type StaticSite } from "./staticSite.js";

/** WebSocket sub-protocol spoken by the viewer page; the only one the server ever echoes. */
export const WS_PROTOCOL = "arch-preview";
/** A second offered "protocol" of this form carries the access token: bearer.<base64url(token)>. */
const WS_TOKEN_PREFIX = "bearer.";

export interface PreviewOptions {
  host: string;
  port: number;
  token?: string;
  /** Extra host names accepted in Host / Origin (a reverse proxy's public name). */
  allowedHosts?: string[];
  /** Built viewer directory (packages/viewer/dist) to host read-only. Missing or unusable = API only. */
  viewerDir?: string;
}

export interface PreviewInfo {
  enabled: boolean;
  running: boolean;
  readOnly: true;
  host: string | null;
  port: number | null;
  url: string | null;
  loopbackOnly: boolean;
  tokenRequired: boolean;
  /** True when the 3D viewer page is served at the root URL. */
  viewerHosted: boolean;
  endpoints: string[];
  connectedClients: number;
  note: string;
}

const ENDPOINTS = ["GET /healthz", "GET /api/state", "GET /api/trace", "WS /ws"];
const SECURITY_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };

export function disabledPreviewInfo(note: string): PreviewInfo {
  return { enabled: false, running: false, readOnly: true, host: null, port: null, url: null,
    loopbackOnly: true, tokenRequired: false, viewerHosted: false, endpoints: [], connectedClients: 0, note };
}

function sha(s: string): Buffer { return createHash("sha256").update(s).digest(); }

export class PreviewServer {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private unsubscribe: (() => void) | null = null;
  private boundPort: number | null = null;
  private readonly tokenHash: Buffer | null;
  private site: StaticSite | null = null;

  constructor(private readonly session: ModelingSession, private readonly options: PreviewOptions) {
    this.tokenHash = options.token ? sha(options.token) : null;
  }

  /** Bind and start broadcasting. Rejects (e.g. port in use) without leaving anything open. */
  async start(): Promise<PreviewInfo> {
    this.site = this.options.viewerDir ? loadStaticSite(this.options.viewerDir) : null;
    const server = http.createServer((req, res) => this.handle(req, res));
    const wss = new WebSocketServer({
      noServer: true, maxPayload: 1024,
      // Echo only the fixed protocol name, never the entry that carries the token.
      handleProtocols: (offered) => (offered.has(WS_PROTOCOL) ? WS_PROTOCOL : false),
    });
    server.on("upgrade", (req, socket, head) => this.upgrade(req, socket, head));
    wss.on("connection", (ws) => {
      ws.on("error", () => { /* a dropped client is not our problem */ });
      this.send(ws, { type: "hello", readOnly: true, ...this.stateBody() });
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (e: Error) => { server.close(); wss.close(); reject(e); };
      server.once("error", onError);
      server.listen(this.options.port, this.options.host, () => { server.off("error", onError); resolve(); });
    });
    this.server = server;
    this.wss = wss;
    this.boundPort = (server.address() as AddressInfo).port;
    this.unsubscribe = this.session.onStep((step) => this.broadcast(step));
    return this.info();
  }

  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const c of this.wss?.clients ?? []) c.terminate();
    this.wss?.close();
    const server = this.server;
    this.server = null; this.wss = null; this.boundPort = null;
    if (server) await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); });
  }

  info(): PreviewInfo {
    const running = this.server !== null;
    const host = this.options.host;
    const urlHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    const loopbackOnly = isLoopbackHost(host);
    return {
      enabled: true, running, readOnly: true,
      host: running ? host : null,
      port: this.boundPort,
      url: running ? `http://${urlHost}:${this.boundPort}` : null,
      loopbackOnly,
      tokenRequired: this.tokenHash !== null,
      viewerHosted: running && this.site !== null,
      endpoints: running ? (this.site ? [...ENDPOINTS, "GET / (viewer page)"] : ENDPOINTS) : [],
      connectedClients: this.wss?.clients.size ?? 0,
      note: !running ? "Preview is not running."
        : (loopbackOnly ? "Reachable from this machine only" + (this.options.allowedHosts?.length ? " (or through the reverse proxy named in allowedHosts). " : ". ")
          : "Bound to a non-loopback address: expose it only over a private network or an authenticated reverse proxy. ")
          + (this.tokenHash ? "Model data needs the access token (Authorization: Bearer <token>; the viewer page asks for it and keeps it in memory only)." : "No access token is required.")
          + (this.site ? " Open the url in a browser to watch the model in 3D." : " No viewer build was found, so only the JSON API is served (build it with `npm run build:viewer`).")
          + " Read-only: it cannot modify the model.",
    };
  }

  private stateBody() {
    const building = this.session.building;
    return {
      sessionId: this.session.sessionId,
      stepCount: this.session.trace.length,
      scene: building,
      summary: building ? summarizeBuilding(building) : null,
      validation: this.session.validation,
    };
  }

  /**
   * Only answer requests addressed to a name we expect: loopback names when bound to loopback,
   * the bound address otherwise, plus any configured allowedHosts. This blocks DNS rebinding,
   * where a hostile web page reaches the preview under its own host name.
   */
  private nameAllowed(name: string): boolean {
    if (!name) return false;
    const bound = this.options.host.toLowerCase();
    const bare = (h: string) => h.replace(/^\[|\]$/g, "");
    if (isLoopbackHost(bound)) { if (isLoopbackHost(name)) return true; }
    else if (bare(bound) === "0.0.0.0" || bare(bound) === "::") { if (isIP(bare(name)) !== 0) return true; } // wildcard bind: any IP literal, never a DNS name
    else if (bare(name) === bare(bound)) return true;
    return (this.options.allowedHosts ?? []).includes(name);
  }

  private hostAllowed(req: IncomingMessage): boolean {
    return this.nameAllowed(hostNameOf(req.headers.host ?? ""));
  }

  private authorized(req: IncomingMessage, url: URL): boolean {
    if (!this.tokenHash) return true;
    const auth = req.headers.authorization;
    const given = auth?.startsWith("Bearer ") ? auth.slice(7) : (this.protocolToken(req) ?? url.searchParams.get("token"));
    return typeof given === "string" && given.length > 0 && timingSafeEqual(sha(given), this.tokenHash);
  }

  /** Token offered by a browser WebSocket as the sub-protocol "bearer.<base64url(token)>" (browsers cannot set headers). */
  private protocolToken(req: IncomingMessage): string | null {
    const header = req.headers["sec-websocket-protocol"];
    if (typeof header !== "string") return null;
    for (const p of header.split(",")) {
      const v = p.trim();
      if (!v.startsWith(WS_TOKEN_PREFIX)) continue;
      const encoded = v.slice(WS_TOKEN_PREFIX.length);
      if (!/^[A-Za-z0-9_-]{1,2048}$/.test(encoded)) return null;
      return Buffer.from(encoded, "base64url").toString("utf8");
    }
    return null;
  }

  private text(res: ServerResponse, status: number, body: string): void {
    res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Content-Length": Buffer.byteLength(body), ...SECURITY_HEADERS });
    res.end(body);
  }

  private json(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
    const text = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text), ...SECURITY_HEADERS, ...extra });
    res.end(text);
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    try {
      if (!this.hostAllowed(req)) return this.json(res, 403, { error: "forbidden host" });
      if (req.method !== "GET" && req.method !== "HEAD") {
        req.resume();
        return this.json(res, 405, { error: "read-only preview: only GET is allowed" }, { Allow: "GET, HEAD" });
      }
      let url: URL;
      try { url = new URL(req.url ?? "/", "http://preview.invalid"); } catch { return this.text(res, 404, "Not found\n"); }
      if (url.pathname === "/healthz") return this.json(res, 200, { ok: true, readOnly: true });
      if (url.pathname !== "/api/state" && url.pathname !== "/api/trace") {
        if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return this.json(res, 404, { error: "not found" });
        // Exact lookup in the table built at start-up; the request path never touches the disk.
        const asset = (req.url ?? "").startsWith("//") ? undefined : this.site?.assets.get(url.pathname);
        if (!asset) return this.text(res, 404, "Not found\n");
        res.writeHead(200, { "Content-Type": asset.type, "Content-Length": asset.body.length, ...SECURITY_HEADERS });
        return void res.end(req.method === "HEAD" ? undefined : asset.body);
      }
      if (!this.authorized(req, url)) return this.json(res, 401, { error: "access token required" }, { "WWW-Authenticate": "Bearer" });
      if (url.pathname === "/api/state") return this.json(res, 200, { readOnly: true, ...this.stateBody() });
      return this.json(res, 200, this.session.exportTrace());
    } catch {
      if (!res.headersSent) this.json(res, 500, { error: "internal error" });
      else res.end();
    }
  }

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on("error", () => { /* peer reset while we were answering */ });
    const deny = (status: string) => { socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); socket.destroy(); };
    try {
      let url: URL;
      try { url = new URL(req.url ?? "/", "http://preview.invalid"); } catch { return deny("404 Not Found"); }
      if (!this.hostAllowed(req)) return deny("403 Forbidden");
      if (url.pathname !== "/ws") return deny("404 Not Found");
      // Browsers send Origin: only pages served under an expected name may subscribe.
      const origin = req.headers.origin;
      if (origin) {
        let originName = "";
        try { originName = hostNameOf(new URL(origin).host); } catch { /* malformed */ }
        if (!this.nameAllowed(originName)) return deny("403 Forbidden");
      }
      if (!this.authorized(req, url)) return deny("401 Unauthorized");
      const wss = this.wss;
      if (!wss) return deny("503 Service Unavailable");
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    } catch { socket.destroy(); }
  }

  private send(ws: WebSocket, message: unknown): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message), () => { /* ignore send errors */ });
  }

  private broadcast(step: TraceStep): void {
    if (!this.wss || this.wss.clients.size === 0) return;
    const { buildingSnapshot, validation, ...rest } = step;
    const text = JSON.stringify({
      type: "update", readOnly: true, sessionId: this.session.sessionId, stepCount: this.session.trace.length,
      scene: buildingSnapshot, validation, traceStep: rest,
    });
    for (const ws of this.wss.clients) if (ws.readyState === ws.OPEN) ws.send(text, () => { /* ignore */ });
  }
}
