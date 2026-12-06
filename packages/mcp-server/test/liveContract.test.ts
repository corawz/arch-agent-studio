/**
 * Contract test: the viewer's real LiveClient talking to the real PreviewServer over real
 * HTTP + WebSocket (no browser here, so this is the closest check that the two agree).
 */
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { ModelingSession } from "@arch-agent-studio/core";
import { PreviewServer } from "../src/index.js";
import { LiveClient, type LiveDeps, type LiveState, type SocketLike } from "../../viewer/src/model/liveClient.js";

const TOKEN = "live-contract-token-0123456789";
const room = (id: string, x: number) => ({ id, name: id, type: "office" as const, x, y: 0, width: 6, depth: 5 });
const stops: (() => unknown)[] = [];
afterEach(async () => { for (const s of stops.splice(0)) await s(); });

async function setup(token?: string) {
  const session = new ModelingSession({ sessionId: "contract" });
  const preview = new PreviewServer(session, { host: "127.0.0.1", port: 0, ...(token ? { token } : {}) });
  const info = await preview.start();
  const seen = { urls: [] as string[] };
  const deps: LiveDeps = {
    pageUrl: `${info.url}/`,
    fetch: (url, init) => { seen.urls.push(url); return fetch(url, { headers: init.headers }); },
    openSocket: (url, protocols) => { seen.urls.push(url); return new WebSocket(url, protocols) as unknown as SocketLike; },
    setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
  };
  let state: LiveState | null = null;
  const client = new LiveClient(deps, (s) => { state = s; });
  stops.push(() => client.stop(), () => preview.stop());
  const until = async (ok: (s: LiveState) => boolean, what: string) => {
    for (let i = 0; i < 200; i++) { if (state && ok(state)) return state; await new Promise((r) => setTimeout(r, 15)); }
    throw new Error(`timed out waiting for: ${what} (status ${state ? (state as LiveState).status : "none"})`);
  };
  return { session, client, until, seen };
}

describe("viewer LiveClient against the real preview server", () => {
  it("loads the trace, goes live, and receives every later step without reloading", async () => {
    const { session, client, until } = await setup();
    session.createBuilding({ name: "Contract", width: 20, depth: 10 });
    client.start();
    const first = await until((s) => s.status === "live", "live");
    expect(first.steps).toHaveLength(1);
    expect(first.sessionId).toBe("contract");
    session.addRoomsBatch(0, [room("a", 0), room("b", 4)]); // overlap
    const bad = await until((s) => s.steps.length === 2, "second step");
    expect(bad.steps[1]!.validation.errorCount).toBeGreaterThan(0);
    expect(bad.steps[1]!.buildingSnapshot!.floors[0]!.rooms).toHaveLength(2);
    session.modifyRoom(0, "b", { x: 6 });
    const fixed = await until((s) => s.steps.length === 3, "third step");
    expect(fixed.steps[2]!.validation.valid).toBe(true);
    expect(fixed.steps).toEqual(JSON.parse(JSON.stringify(session.exportTrace().steps)));
  });

  it("with a token: asks for it, rejects a wrong one, connects with the right one, and never puts it in a URL", async () => {
    const { session, client, until, seen } = await setup(TOKEN);
    session.createBuilding({ name: "Contract", width: 20, depth: 10 });
    client.start();
    expect((await until((s) => s.status === "need-token", "need-token")).tokenRejected).toBe(false);
    client.setToken("wrong-token-000000000000");
    expect((await until((s) => s.status === "need-token" && s.tokenRejected, "rejected")).steps).toHaveLength(0);
    client.setToken(TOKEN);
    expect((await until((s) => s.status === "live", "live")).steps).toHaveLength(1);
    session.addRoom(0, room("a", 0));
    await until((s) => s.steps.length === 2, "pushed step");
    for (const u of seen.urls) expect(u).not.toContain(TOKEN);
  });
});
