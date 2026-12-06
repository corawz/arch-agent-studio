import { describe, expect, it } from "vitest";
import { BACKOFF_MS, LiveClient, WS_PROTOCOL, apiUrl, backoffDelay, encodeTokenProtocol, socketUrl, type LiveDeps, type LiveState, type SocketLike } from "../src/model/liveClient.js";
import { sampleSession, toUpdate } from "./helpers.js";

const TOKEN = "viewer-test-token-0123456789";
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A scripted server: the test decides what fetch answers and drives the sockets by hand. */
function harness(opts: { pageUrl?: string } = {}) {
  const session = sampleSession();
  const all = session.exportTrace().steps;
  const env = {
    serverSteps: all.slice(0, 2),
    requireToken: null as string | null,
    fetchFails: false,
    fetches: [] as { url: string; headers: Record<string, string> }[],
    sockets: [] as (SocketLike & { url: string; protocols: string[]; closed: boolean })[],
    timers: [] as { fn: () => void; ms: number; cancelled: boolean }[],
    states: [] as LiveState[],
  };
  const deps: LiveDeps = {
    pageUrl: opts.pageUrl ?? "http://127.0.0.1:4747/",
    fetch: async (url, init) => {
      env.fetches.push({ url, headers: init.headers });
      if (env.fetchFails) throw new TypeError("network");
      if (env.requireToken && init.headers.Authorization !== `Bearer ${env.requireToken}`) return { status: 401, ok: false, json: async () => ({}) };
      return { status: 200, ok: true, json: async () => JSON.parse(JSON.stringify({ ...session.exportTrace(), steps: env.serverSteps })) };
    },
    openSocket: (url, protocols) => {
      const s = { url, protocols, closed: false, onopen: null, onmessage: null, onclose: null, onerror: null, close() { this.closed = true; } } as (typeof env.sockets)[number];
      env.sockets.push(s);
      return s;
    },
    setTimeout: (fn, ms) => { const t = { fn, ms, cancelled: false }; env.timers.push(t); return t; },
    clearTimeout: (h) => { (h as { cancelled: boolean }).cancelled = true; },
  };
  const client = new LiveClient(deps, (s) => env.states.push(s));
  const last = () => env.sockets.at(-1)!;
  const open = async () => { last().onopen?.({}); last().onmessage?.({ data: JSON.stringify({ type: "hello", stepCount: env.serverSteps.length }) }); await tick(); };
  const push = (i: number) => { env.serverSteps = all.slice(0, i + 1); last().onmessage?.({ data: JSON.stringify(toUpdate(all[i]!)) }); };
  const fireTimer = async () => { const t = env.timers.filter((x) => !x.cancelled).at(-1)!; t.cancelled = true; t.fn(); await tick(); };
  return { env, client, all, last, open, push, fireTimer };
}

describe("LiveClient", () => {
  it("loads the trace, subscribes, and follows pushed steps without a refresh", async () => {
    const h = harness();
    h.client.start(); await tick();
    expect(h.client.current.steps).toHaveLength(2);
    expect(h.client.current.status).toBe("connecting");
    await h.open();
    expect(h.client.current).toMatchObject({ status: "live", sessionId: "viewer-test", retryInMs: null });
    h.push(2); h.push(3);
    expect(h.client.current.steps.map((s) => s.toolName)).toEqual(["create_building", "add_rooms_batch", "modify_room", "modify_room"]);
    expect(h.client.current.steps[3]!.validation.valid).toBe(true);
    expect(h.env.fetches).toHaveLength(1);
    expect(h.last().protocols).toEqual([WS_PROTOCOL]);
    expect(h.env.fetches[0]).toEqual({ url: "http://127.0.0.1:4747/api/trace", headers: {} });
  });

  it("resyncs when the hello or a push shows it missed steps", async () => {
    const h = harness();
    h.client.start(); await tick();
    h.env.serverSteps = h.all.slice(0, 3); // a step landed between fetch and subscribe
    await h.open();
    expect(h.env.fetches).toHaveLength(2);
    expect(h.client.current.steps).toHaveLength(3);
    await h.open();
    h.env.serverSteps = h.all; // pretend step 3 arrives... but we are told about a far later index
    h.last().onmessage?.({ data: JSON.stringify(toUpdate({ ...h.all[3]!, stepIndex: 9 })) }); await tick();
    expect(h.env.fetches).toHaveLength(3);
    expect(h.client.current.steps).toHaveLength(4);
    h.last().onmessage?.({ data: "not json" });
    h.last().onmessage?.({ data: JSON.stringify({ type: "mystery" }) });
    expect(h.client.current.steps).toHaveLength(4);
  });

  it("reconnects with growing delays, reads 'disconnected' after repeated failures, and recovers", async () => {
    const h = harness();
    h.client.start(); await tick(); await h.open();
    h.env.fetchFails = true;
    h.last().onclose?.({});
    expect(h.client.current).toMatchObject({ status: "reconnecting", retryInMs: BACKOFF_MS[0] });
    expect(h.client.current.steps).toHaveLength(2); // keeps showing the last known model
    await h.fireTimer();
    expect(h.client.current).toMatchObject({ status: "reconnecting", retryInMs: BACKOFF_MS[1] });
    await h.fireTimer();
    expect(h.client.current).toMatchObject({ status: "disconnected", retryInMs: BACKOFF_MS[2] });
    await h.fireTimer(); await h.fireTimer(); await h.fireTimer();
    expect(h.client.current.retryInMs).toBe(BACKOFF_MS.at(-1)); // capped
    h.env.fetchFails = false;
    h.env.serverSteps = h.all;
    await h.fireTimer(); await h.open();
    expect(h.client.current).toMatchObject({ status: "live", retryInMs: null });
    expect(h.client.current.steps).toHaveLength(4);
    h.last().onerror?.({});
    expect(h.client.current.retryInMs).toBe(BACKOFF_MS[0]); // the counter was reset by the successful connection
    expect(backoffDelay(-1)).toBe(1000);
    expect(backoffDelay(99)).toBe(15000);
  });

  it("asks for a token on 401, sends it only in the header and the sub-protocol, and drops a refused one", async () => {
    const h = harness({ pageUrl: "https://arch.example.com/studio/?x=1#frag" });
    h.env.requireToken = TOKEN;
    h.client.start(); await tick();
    expect(h.client.current).toMatchObject({ status: "need-token", tokenRejected: false });
    expect(h.env.sockets).toHaveLength(0);
    expect(h.env.timers.filter((t) => !t.cancelled)).toHaveLength(0); // no blind retry loop against a 401

    h.client.setToken("wrong-token-0000000000"); await tick();
    expect(h.client.current).toMatchObject({ status: "need-token", tokenRejected: true });

    h.client.setToken(`  ${TOKEN} `); await tick(); await h.open();
    expect(h.client.current).toMatchObject({ status: "live", tokenRejected: false });
    expect(h.env.fetches.at(-1)).toEqual({ url: "https://arch.example.com/studio/api/trace", headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(h.last().url).toBe("wss://arch.example.com/studio/ws");
    expect(h.last().protocols).toEqual([WS_PROTOCOL, encodeTokenProtocol(TOKEN)]);
    for (const f of h.env.fetches) expect(f.url).not.toContain(TOKEN);
    for (const s of h.env.sockets) expect(s.url).not.toContain(TOKEN);
    expect(JSON.stringify(h.env.states)).not.toContain(TOKEN); // the token is never part of the published state

    // the server restarts with another token: ours is refused and forgotten
    h.env.requireToken = "another-token-9999999999";
    h.last().onclose?.({}); await h.fireTimer();
    expect(h.client.current).toMatchObject({ status: "need-token", tokenRejected: true });
    h.client.retryNow(); await tick(); // no-op while a token is needed
    h.client.setToken(""); await tick();
    expect(h.env.fetches.at(-1)!.headers).toEqual({});
  });

  it("stop() closes the socket, cancels the timer and ignores late answers", async () => {
    const h = harness();
    h.client.start(); await tick(); await h.open();
    const socket = h.last();
    h.client.stop();
    expect(socket.closed).toBe(true);
    const n = h.env.states.length;
    socket.onclose?.({});
    h.push(2);
    expect(h.env.states).toHaveLength(n);
    expect(h.env.timers.filter((t) => !t.cancelled)).toHaveLength(0);
  });

  it("builds URLs next to the page and encodes the token for a sub-protocol", () => {
    expect(socketUrl("http://localhost:4747/index.html?token=x#a")).toBe("ws://localhost:4747/ws");
    expect(apiUrl("https://h.example/a/b/", "state")).toBe("https://h.example/a/b/api/state");
    const p = encodeTokenProtocol("a+b/c=?é");
    expect(p).toMatch(/^bearer\.[A-Za-z0-9_-]+$/);
    const b64 = p.slice(7).replace(/-/g, "+").replace(/_/g, "/");
    expect(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))).toBe("a+b/c=?é");
  });
});
