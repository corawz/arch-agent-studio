/**
 * Live mode transport: fetch the trace, subscribe to the WebSocket, merge pushes, reconnect with backoff.
 * Read-only: it never sends anything to the server except the requests themselves.
 *
 * The access token (if the server wants one) lives only in this object's memory. It goes out in the
 * Authorization header for HTTP and in the WebSocket sub-protocol list, never in a URL (decisions.md D-006).
 */
import type { SessionTrace } from "@arch-agent-studio/core";
import { isUpdateMessage, mergeUpdate, parseReplay, type TraceStep } from "./steps.js";

export type LiveStatus =
  | "connecting"     // first attempt
  | "live"           // trace loaded and socket open
  | "reconnecting"   // lost it, retrying soon
  | "disconnected"   // several retries failed (still retrying, slowly)
  | "need-token";    // server answered 401

export interface LiveState {
  status: LiveStatus;
  steps: TraceStep[];
  sessionId: string | null;
  /** True when a token we sent was refused. */
  tokenRejected: boolean;
  /** Seconds until the next retry, for display. */
  retryInMs: number | null;
}

export const WS_PROTOCOL = "arch-preview";
export const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];
/** After this many failed attempts in a row the status reads "disconnected" instead of "reconnecting". */
export const DISCONNECTED_AFTER = 3;

export function backoffDelay(attempt: number): number {
  return BACKOFF_MS[Math.min(Math.max(attempt, 0), BACKOFF_MS.length - 1)]!;
}

/** base64url of the UTF-8 bytes; safe inside a Sec-WebSocket-Protocol token. */
export function encodeTokenProtocol(token: string): string {
  const bytes = new TextEncoder().encode(token);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return "bearer." + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** ws(s)://…/ws next to the page, whatever sub-path the page is served under. */
export function socketUrl(pageUrl: string): string {
  const u = new URL("./ws", pageUrl);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.search = ""; u.hash = "";
  return u.toString();
}
export function apiUrl(pageUrl: string, name: "state" | "trace"): string {
  const u = new URL(`./api/${name}`, pageUrl);
  u.search = ""; u.hash = "";
  return u.toString();
}

export interface SocketLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  close(): void;
}
export interface LiveDeps {
  pageUrl: string;
  fetch: (url: string, init: { headers: Record<string, string>; cache: "no-store"; credentials: "omit"; referrerPolicy: "no-referrer" }) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;
  openSocket: (url: string, protocols: string[]) => SocketLike;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export class LiveClient {
  private state: LiveState = { status: "connecting", steps: [], sessionId: null, tokenRejected: false, retryInMs: null };
  private token: string | null = null;
  private socket: SocketLike | null = null;
  private timer: unknown = null;
  private failures = 0;
  /** Bumped on every (re)start so answers from an older attempt are dropped. */
  private generation = 0;
  private stopped = true;

  constructor(private readonly deps: LiveDeps, private readonly onChange: (s: LiveState) => void) {}

  get current(): LiveState { return this.state; }

  start(): void { this.stopped = false; this.connect(); }

  stop(): void {
    this.stopped = true;
    this.generation++;
    this.clearTimer();
    this.dropSocket();
  }

  /** Supply the access token the user typed. Kept in memory only. */
  setToken(token: string): void {
    const t = token.trim();
    // An HTTP header can only carry visible ASCII; anything else cannot be a valid token.
    if (t && !/^[\x21-\x7e]+$/.test(t)) {
      this.token = null;
      this.generation++;
      this.clearTimer();
      this.dropSocket();
      return this.set({ status: "need-token", tokenRejected: true, retryInMs: null });
    }
    this.token = t || null;
    this.failures = 0;
    this.set({ status: "connecting", tokenRejected: false, retryInMs: null });
    if (!this.stopped) this.connect();
  }

  /** Retry now instead of waiting for the backoff timer. */
  retryNow(): void { if (!this.stopped && this.state.status !== "need-token") this.connect(); }

  private set(patch: Partial<LiveState>): void {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }
  private clearTimer(): void { if (this.timer !== null) { this.deps.clearTimeout(this.timer); this.timer = null; } }
  private dropSocket(): void {
    const s = this.socket;
    this.socket = null;
    if (s) { s.onopen = s.onmessage = s.onclose = s.onerror = null; try { s.close(); } catch { /* already closed */ } }
  }

  private headers(): Record<string, string> {
    return this.token ? { Authorization: `Bearer ${this.token}` } : {};
  }

  private async connect(): Promise<void> {
    const gen = ++this.generation;
    this.clearTimer();
    this.dropSocket();
    try {
      const res = await this.deps.fetch(apiUrl(this.deps.pageUrl, "trace"), { headers: this.headers(), cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
      if (gen !== this.generation) return;
      if (res.status === 401) {
        const rejected = this.token !== null;
        this.token = null; // never keep a token the server refused
        return this.set({ status: "need-token", tokenRejected: rejected, retryInMs: null });
      }
      if (!res.ok) throw new Error("bad status");
      const trace = parseReplay(await res.json()) as SessionTrace;
      if (gen !== this.generation) return;
      this.set({ steps: trace.steps, sessionId: trace.sessionId });
    } catch {
      if (gen === this.generation) this.failed();
      return;
    }
    this.openSocket(gen);
  }

  private openSocket(gen: number): void {
    let socket: SocketLike;
    try {
      socket = this.deps.openSocket(socketUrl(this.deps.pageUrl), this.token ? [WS_PROTOCOL, encodeTokenProtocol(this.token)] : [WS_PROTOCOL]);
    } catch { return this.failed(); }
    this.socket = socket;
    socket.onopen = () => {
      if (gen !== this.generation) return;
      this.failures = 0;
      this.set({ status: "live", retryInMs: null });
    };
    socket.onmessage = (ev) => {
      if (gen !== this.generation) return;
      let msg: unknown;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      const m = msg as { type?: string; stepCount?: number };
      if (m?.type === "hello") {
        // Steps recorded between our fetch and the subscription would be missed.
        if (typeof m.stepCount === "number" && m.stepCount !== this.state.steps.length) this.connect();
        return;
      }
      if (!isUpdateMessage(msg)) return;
      const merged = mergeUpdate(this.state.steps, msg);
      if (merged.resync) { this.connect(); return; }
      if (merged.steps !== this.state.steps) this.set({ steps: merged.steps });
    };
    const lost = () => { if (gen === this.generation) { this.dropSocket(); this.failed(); } };
    socket.onclose = lost;
    socket.onerror = lost;
  }

  private failed(): void {
    if (this.stopped) return;
    const delay = backoffDelay(this.failures);
    this.failures++;
    this.set({ status: this.failures >= DISCONNECTED_AFTER ? "disconnected" : "reconnecting", retryInMs: delay });
    this.clearTimer();
    this.timer = this.deps.setTimeout(() => { this.timer = null; this.connect(); }, delay);
  }
}
