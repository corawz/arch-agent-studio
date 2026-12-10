// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { App } from "../src/app/App.js";
import { parseReplayUrlParams, type ReplayEntry, type ReplayLoader } from "../src/app/sources.js";
import type { ViewFactory, ViewLike } from "../src/components/Viewport.js";
import type { LiveDeps, SocketLike } from "../src/model/liveClient.js";
import { encodeTokenProtocol } from "../src/model/liveClient.js";
import type { SceneModel } from "../src/model/sceneModel.js";
import type { RenderStyle } from "../src/three/SceneView.js";
import { LANG_STORAGE_KEY } from "../src/i18n/messages.js";
import { FIXTURE_LABEL } from "../src/components/panels.js";
import { sampleSession, toUpdate } from "./helpers.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

/** Stand-in for the WebGL view: records what the app asks it to draw. */
function fakeView() {
  const log = {
    models: [] as (SceneModel | null)[],
    focus: [] as { center: number[]; radius: number }[],
    resets: 0,
    selected: [] as (string | null)[],
    styles: [] as RenderStyle[],
    ariaLabels: [] as string[],
    pick: (_: string | null) => {},
  };
  const createView: ViewFactory = (_el, callbacks) => {
    log.pick = callbacks.onPick;
    const v: ViewLike = {
      setModel: (m, s) => { log.models.push(m); log.selected.push(s); },
      setSelected: (s) => { log.selected.push(s); },
      setStyle: (s) => { log.styles.push(s); },
      setAriaLabel: (l) => { log.ariaLabels.push(l); },
      resetCamera: () => { log.resets++; },
      focus: (center, radius) => { log.focus.push({ center, radius }); },
      dispose: () => {},
    };
    return v;
  };
  return { log, createView };
}
const lastModel = (log: ReturnType<typeof fakeView>["log"]) => log.models.at(-1)!;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPLAYS = path.join(HERE, "fixtures"); // hand-scripted dev fixtures: a long, stable story to drive the UI with
const fileLoader: ReplayLoader = {
  catalog: async () => (JSON.parse(readFileSync(path.join(REPLAYS, "index.json"), "utf8")) as { replays: ReplayEntry[] }).replays,
  load: async (e) => JSON.parse(readFileSync(path.join(REPLAYS, e.file), "utf8")),
};

describe("Static Replay page (dev fixtures)", () => {
  async function open() {
    const v = fakeView();
    render(<App mode="replay" replayLoader={fileLoader} createView={v.createView} />);
    await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("15 / 15"));
    return v;
  }

  it("opens on the finished building, is labelled as static replay + dev fixture, never as live", async () => {
    const { log } = await open();
    expect(screen.getByTestId("mode-badge").textContent).toBe("Static Replay Demo");
    expect(screen.getByTestId("fixture-label").textContent).toBe(FIXTURE_LABEL);
    expect(screen.queryByText("Live")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Riverside Office Block");
    expect(lastModel(log)!.rooms.length).toBeGreaterThan(10); // completed building shown immediately
  });

  it("stepping shows the error turning the rooms red, then the repair turning everything green", async () => {
    const { log } = await open();
    fireEvent.change(screen.getByLabelText("Timeline"), { target: { value: "0" } });
    expect(screen.getByTestId("step-counter").textContent).toBe("1 / 15");
    expect(screen.getByTestId("validation-badge").textContent).toContain("Valid");
    fireEvent.click(screen.getByLabelText("Next step"));
    expect(screen.getByTestId("step-counter").textContent).toBe("2 / 15");
    expect(screen.getByTestId("validation-badge").textContent).toBe("✕ 2 errors");
    expect(lastModel(log)!.rooms.filter((r) => r.error).map((r) => r.roomId).sort()).toEqual(["g-cafe", "g-meeting"]);
    expect(screen.getByTestId("step-note").textContent).toMatch(/add_rooms_batch.*2 errors/);
    expect(screen.getAllByText("ROOM_OVERLAP").length).toBe(1);
    expect(screen.getAllByText("OUT_OF_BOUNDS").length).toBe(1);

    fireEvent.click(screen.getByLabelText("Next step"));
    fireEvent.click(screen.getByLabelText("Next step")); // the modify_room repair
    expect(screen.getByTestId("validation-badge").textContent).toContain("Valid");
    expect(lastModel(log)!.rooms.some((r) => r.error)).toBe(false);
    expect(screen.getByTestId("all-clear")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Previous step"));
    expect(screen.getByTestId("validation-badge").textContent).toBe("✕ 2 errors");
  });

  it("pressing Play from the default final frame restarts from step 1; timeline seeks and auto-play stops at the end", async () => {
    await open();
    vi.useFakeTimers();
    fireEvent.click(screen.getByLabelText("Play"));
    expect(screen.getByTestId("step-counter").textContent).toBe("1 / 15");
    expect(screen.getByLabelText("Pause")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Pause"));
    vi.useRealTimers();

    fireEvent.change(screen.getByLabelText("Timeline"), { target: { value: "8" } });
    expect(screen.getByTestId("step-counter").textContent).toBe("9 / 15");
    expect(screen.getByTestId("step-note").textContent).toMatch(/add_room.*refused/);
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText("Timeline"), { target: { value: "12" } });
    fireEvent.click(screen.getByLabelText("Play"));
    expect(screen.getByLabelText("Pause")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1700); });
    expect(screen.getByTestId("step-counter").textContent).toBe("14 / 15");
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.getByTestId("step-counter").textContent).toBe("15 / 15");
    expect(screen.getByLabelText("Play")).toBeTruthy(); // stopped by itself
    expect((screen.getByLabelText("Next step") as HTMLButtonElement).disabled).toBe(true);
  });

  it("switches to the second case on its final finished building step, and honors initial ?case=&step= URL params once", async () => {
    expect(parseReplayUrlParams("?case=community-hub&step=2", "")).toEqual({ caseId: "community-hub", stepIndex: 1 });
    expect(parseReplayUrlParams("", "#step=7")).toEqual({ caseId: null, stepIndex: 6 });
    expect(parseReplayUrlParams("?case=../etc&step=0", "")).toEqual({ caseId: null, stepIndex: null });

    window.history.replaceState(null, "", "/?case=office-block&step=7");
    const v = fakeView();
    render(<App mode="replay" replayLoader={fileLoader} createView={v.createView} />);
    await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("7 / 15"));
    expect(screen.getByTestId("validation-badge").textContent).toBe("✕ 1 error");

    fireEvent.change(screen.getByLabelText("Choose a replay"), { target: { value: "community-hub" } });
    await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Maple Street Community Hub");
    expect(screen.getByTestId("fixture-label").textContent).toBe(FIXTURE_LABEL);
  });

  it("clicking an issue focuses its rooms; floor filter and exploded view reshape the model; reset works", async () => {
    const { log } = await open();
    fireEvent.change(screen.getByLabelText("Timeline"), { target: { value: "6" } }); // overlap on level 2
    fireEvent.click(screen.getByRole("button", { name: "2F" }));
    expect(lastModel(log)!.rooms.every((r) => r.floorLevel === 1)).toBe(true);
    fireEvent.click(screen.getByText("ROOM_OVERLAP").closest("button")!);
    await waitFor(() => expect(log.focus).toHaveLength(1));
    expect(lastModel(log)!.rooms.every((r) => r.floorLevel === 2)).toBe(true); // jumped to the issue's floor
    expect(log.selected.at(-1)).toBe("2/l2-riser");
    expect(within(screen.getByTestId("room-details")).getByText("Riser")).toBeTruthy();

    // From "All floors" with the floors pulled apart, an issue still isolates its own floor and the
    // camera aims at the room where it is drawn there (not at its lifted, exploded position).
    fireEvent.click(screen.getByRole("button", { name: "All floors" }));
    fireEvent.change(screen.getByLabelText(/Exploded view/), { target: { value: "1" } });
    fireEvent.click(screen.getByText("ROOM_OVERLAP").closest("button")!);
    await waitFor(() => expect(log.focus).toHaveLength(2));
    expect(lastModel(log)!.rooms.every((r) => r.floorLevel === 2)).toBe(true);
    expect(log.focus[1]!.center).toEqual(log.focus[0]!.center);
    const riser = lastModel(log)!.rooms.find((r) => r.roomId === "l2-riser")!;
    expect(Math.abs(log.focus[1]!.center[1]! - riser.center[1])).toBeLessThan(2);
    fireEvent.change(screen.getByLabelText("Timeline"), { target: { value: "14" } });
    fireEvent.click(screen.getByRole("button", { name: "All floors" }));
    fireEvent.change(screen.getByLabelText(/Exploded view/), { target: { value: "0" } });
    expect(screen.getByTestId("grid-scale").textContent).toBe("Grid: 1 m · N ↑ is +Y");
    const stacked = lastModel(log)!.floors.map((f) => f.elevation);
    fireEvent.change(screen.getByLabelText(/Exploded view/), { target: { value: "1" } });
    const apart = lastModel(log)!.floors.map((f) => f.elevation);
    expect(apart[0]).toBe(stacked[0]);
    expect(apart[2]! - stacked[2]!).toBeGreaterThan(5);
    fireEvent.click(screen.getByLabelText("Reset camera"));
    expect(log.resets).toBe(1);
  });

  it("tapping a room in the 3D view shows its name, type, floor, size and area", async () => {
    const { log } = await open();
    act(() => log.pick("0/g-lobby"));
    const details = within(screen.getByTestId("room-details"));
    expect(details.getByText("Lobby")).toBeTruthy();
    expect(details.getByText("lobby")).toBeTruthy();
    expect(details.getByText("1F (level 0)")).toBeTruthy();
    expect(details.getByText("8 × 8 m · 64 m²")).toBeTruthy();
    fireEvent.click(details.getByText("Clear"));
    expect(screen.queryByTestId("room-details")).toBeNull();
  });

  it("a fixture never gets a 'Recorded with' line, even if its catalogue entry or file claims a source", async () => {
    const v = fakeView();
    const lying: ReplayLoader = {
      catalog: async () => (await fileLoader.catalog()).map((e) => ({ ...e, recordedBy: "Somebody", recordedAt: "2026-01-01T00:00:00Z" })),
      load: async (e) => { const d = (await fileLoader.load(e)) as { meta: object }; return { ...d, meta: { ...d.meta, recordedBy: "Somebody" } }; },
    };
    render(<App mode="replay" replayLoader={lying} createView={v.createView} />);
    await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("15 / 15"));
    expect(screen.getByTestId("fixture-label").textContent).toBe(FIXTURE_LABEL);
    expect(screen.queryByTestId("recorded-label")).toBeNull();
    expect(screen.queryByText(/Recorded with/)).toBeNull();
  });

  it("a broken or missing replay file gives a plain message instead of a blank page", async () => {
    const v = fakeView();
    const bad: ReplayLoader = { catalog: fileLoader.catalog, load: async () => ({ format: "something-else" }) };
    render(<App mode="replay" replayLoader={bad} createView={v.createView} />);
    await waitFor(() => expect(screen.getByTestId("step-note").textContent).toMatch(/not an arch-agent-studio replay/));
    cleanup();
    render(<App mode="replay" replayLoader={{ catalog: async () => { throw new Error("x"); }, load: async () => ({}) }} createView={v.createView} />);
    await waitFor(() => expect(screen.getByTestId("step-note").textContent).toMatch(/Could not load the list/));
  });

  it("without WebGL the page still works and says why the 3D view is missing", async () => {
    render(<App mode="replay" replayLoader={fileLoader} createView={() => { throw new Error("no webgl"); }} />);
    await waitFor(() => expect(screen.getByText(/needs WebGL/)).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("15 / 15"));
  });
});

describe("Static Replay page (the bundled real recordings)", () => {
  const SHIPPED = path.join(HERE, "../replay-public/replays");
  const shipped: ReplayLoader = {
    catalog: async () => (JSON.parse(readFileSync(path.join(SHIPPED, "index.json"), "utf8")) as { replays: ReplayEntry[] }).replays,
    load: async (e) => JSON.parse(readFileSync(path.join(SHIPPED, e.file), "utf8")),
  };

  it("opens the first recording on its finished building, names its real source, and shows no dev-fixture label", async () => {
    const v = fakeView();
    render(<App mode="replay" replayLoader={shipped} createView={v.createView} />);
    await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9"));
    expect(screen.getByTestId("mode-badge").textContent).toBe("Static Replay Demo");
    expect(screen.queryByTestId("fixture-label")).toBeNull();
    expect(screen.queryByText(/Dev Fixture/)).toBeNull();
    expect(screen.getByTestId("recorded-label").textContent).toBe("Recorded with Claude Code + Fable 5.2 · 2026-12-06");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sydney Corner Café & Bookshop");
    expect(screen.getByTestId("validation-badge").textContent).toContain("Valid");
    expect((screen.getByLabelText("Choose a replay") as HTMLSelectElement).options).toHaveLength(4);

    // The follow-up revision in this session really did run into an overlap, and the model repaired it.
    fireEvent.change(screen.getByLabelText("Timeline"), { target: { value: "5" } });
    expect(screen.getByTestId("validation-badge").textContent).toBe("✕ 1 error");
    expect(screen.getAllByText("ROOM_OVERLAP").length).toBe(1);
    expect(lastModel(v.log)!.rooms.filter((r) => r.error).length).toBe(2);
    fireEvent.click(screen.getByLabelText("Next step"));
    expect(screen.getByTestId("validation-badge").textContent).toContain("Valid");
    expect(lastModel(v.log)!.rooms.some((r) => r.error)).toBe(false);
  });

  it("every other recording loads from the picker and ends on a clean layout", async () => {
    const v = fakeView();
    render(<App mode="replay" replayLoader={shipped} createView={v.createView} />);
    await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9"));
    for (const [id, count] of [["urban-courtyard-house", "4 / 4"], ["arch-studio-gallery", "8 / 8"], ["community-library-hub", "10 / 10"]] as const) {
      fireEvent.change(screen.getByLabelText("Choose a replay"), { target: { value: id } });
      await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe(count));
      expect(screen.getByTestId("validation-badge").textContent).toContain("Valid");
      expect(screen.getByTestId("recorded-label").textContent).toMatch(/^Recorded with Claude Code \+ Fable 5\.2/);
      expect(screen.queryByTestId("fixture-label")).toBeNull();
    }
  });

  it("auto-detects browser language without touching localStorage, supports ?lang=, dropdown menu (open/select/Escape/outside click) + Studio/Blocks", async () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["zh-HK", "en-US"]);
    const v1 = fakeView();
    render(<App mode="replay" replayLoader={shipped} createView={v1.createView} />);
    await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9"));
    expect(document.documentElement.lang).toBe("zh-HK");
    expect(screen.getByTestId("mode-badge").textContent).toBe("靜態回放示範");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("悉尼街角咖啡館與獨立書店");
    // Auto-detection never writes localStorage.
    expect(window.localStorage.length).toBe(0);

    // Style switch calls ViewLike.setStyle("blocks") and back to "studio".
    expect(v1.log.styles[0]).toBe("studio");
    fireEvent.click(screen.getByRole("button", { name: "色塊" }));
    expect(v1.log.styles.at(-1)).toBe("blocks");
    fireEvent.click(screen.getByRole("button", { name: "精模" }));
    expect(v1.log.styles.at(-1)).toBe("studio");

    // Language dropdown starts closed, opens on trigger click, lists all 4 locales with menuitemradio
    const trigger = screen.getByTestId("lang-trigger");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.textContent).toContain("繁");
    expect(screen.queryByTestId("lang-menu")).toBeNull();

    // Open and close with Escape
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByTestId("lang-menu");
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items).toHaveLength(4);
    expect(within(menu).getByRole("menuitemradio", { name: /繁體中文（香港）/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("lang-menu")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    // Open and close by clicking outside
    fireEvent.click(trigger);
    expect(screen.getByTestId("lang-menu")).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("lang-menu")).toBeNull();

    // Manual switch to Català updates UI + <html lang="ca"> + localStorage and closes menu
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByTestId("lang-menu")).getByRole("menuitemradio", { name: /Català/ }));
    expect(screen.queryByTestId("lang-menu")).toBeNull();
    expect(document.documentElement.lang).toBe("ca");
    expect(trigger.textContent).toContain("CA");
    expect(screen.getByTestId("mode-badge").textContent).toBe("Demo de reproducció estàtica");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Cafeteria cantonera i llibreria independent de Sydney");
    expect(window.localStorage.getItem(LANG_STORAGE_KEY)).toBe("ca");

    // Manual switch to 简体中文 writes localStorage and updates everything immediately.
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByTestId("lang-menu")).getByRole("menuitemradio", { name: /简体中文/ }));
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(screen.getByTestId("mode-badge").textContent).toBe("静态回放演示");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("悉尼街角咖啡馆与独立书店");
    expect(window.localStorage.getItem(LANG_STORAGE_KEY)).toBe("zh-CN");

    cleanup();
    // ?lang=en overrides the stored zh-CN value cleanly.
    window.history.replaceState(null, "", "/?lang=en");
    const v2 = fakeView();
    render(<App mode="replay" replayLoader={shipped} createView={v2.createView} />);
    await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9"));
    expect(document.documentElement.lang).toBe("en");
    expect(screen.getByTestId("mode-badge").textContent).toBe("Static Replay Demo");
  });
});

describe("Live page", () => {
  const TOKEN = "live-page-token-0123456789";
  function server(requireToken: string | null = null) {
    const session = sampleSession();
    const all = session.exportTrace().steps;
    const env = { steps: all.slice(0, 2), sockets: [] as (SocketLike & { protocols: string[]; url: string })[], urls: [] as string[], auth: [] as (string | undefined)[], down: false };
    const deps: LiveDeps = {
      pageUrl: "http://127.0.0.1:4747/",
      fetch: async (url, init) => {
        env.urls.push(url); env.auth.push(init.headers.Authorization);
        if (env.down) throw new TypeError("network");
        if (requireToken && init.headers.Authorization !== `Bearer ${requireToken}`) return { status: 401, ok: false, json: async () => ({}) };
        return { status: 200, ok: true, json: async () => JSON.parse(JSON.stringify({ ...session.exportTrace(), steps: env.steps })) };
      },
      openSocket: (url, protocols) => { const s = { url, protocols, onopen: null, onmessage: null, onclose: null, onerror: null, close() {} } as (typeof env.sockets)[number]; env.sockets.push(s); return s; },
      setTimeout: () => 0, clearTimeout: () => {},
    };
    const open = () => act(() => { const s = env.sockets.at(-1)!; s.onopen?.({}); s.onmessage?.({ data: JSON.stringify({ type: "hello", stepCount: env.steps.length }) }); });
    const push = (i: number) => act(() => { env.steps = all.slice(0, i + 1); env.sockets.at(-1)!.onmessage?.({ data: JSON.stringify(toUpdate(all[i]!)) }); });
    return { env, deps, open, push };
  }

  it("shows Live, follows pushed steps without a reload, and goes green when the agent repairs the layout", async () => {
    const v = fakeView(), s = server();
    render(<App mode="live" liveDeps={s.deps} createView={v.createView} />);
    await waitFor(() => expect(s.env.sockets).toHaveLength(1));
    s.open();
    expect(screen.getByTestId("mode-badge").textContent).toBe("Live");
    expect(screen.getByTestId("validation-badge").textContent).toMatch(/✕ \d+ errors?/);
    expect(lastModel(v.log)!.rooms.filter((r) => r.error).length).toBeGreaterThan(0);
    s.push(2); s.push(3);
    expect(screen.getByTestId("validation-badge").textContent).toContain("Valid");
    expect(lastModel(v.log)!.rooms.some((r) => r.error)).toBe(false);
    expect(screen.getAllByRole("listitem").filter((li) => li.querySelector(".step"))).toHaveLength(4);
    expect(screen.queryByTestId("replaybar")).toBeNull();
    expect(screen.queryByText("Static Replay Demo")).toBeNull();
  });

  it("looking at an older step pins it; new steps do not yank the view until 'follow' is pressed", async () => {
    const v = fakeView(), s = server();
    render(<App mode="live" liveDeps={s.deps} createView={v.createView} />);
    await waitFor(() => expect(s.env.sockets).toHaveLength(1));
    s.open();
    fireEvent.click(screen.getAllByRole("button").find((b) => b.className === "step")!); // step 1: empty building
    expect(screen.getByTestId("validation-badge").textContent).toContain("Valid");
    s.push(2);
    expect(lastModel(v.log)!.rooms).toHaveLength(0); // still on step 1
    fireEvent.click(screen.getByText("Jump to latest and follow"));
    expect(lastModel(v.log)!.rooms).toHaveLength(3);
  });

  it("shows reconnecting / disconnected with the last model still on screen", async () => {
    const v = fakeView(), s = server();
    render(<App mode="live" liveDeps={s.deps} createView={v.createView} />);
    await waitFor(() => expect(s.env.sockets).toHaveLength(1));
    s.open();
    s.env.down = true;
    act(() => s.env.sockets.at(-1)!.onclose?.({}));
    expect(screen.getByTestId("mode-badge").textContent).toBe("Reconnecting…");
    expect(screen.getByTestId("offline-notice").textContent).toMatch(/last model received/);
    expect(lastModel(v.log)!.rooms).toHaveLength(3);
    for (let i = 0; i < 3; i++) { fireEvent.click(screen.getByText("Retry now")); await act(async () => { await Promise.resolve(); await Promise.resolve(); }); }
    expect(screen.getByTestId("mode-badge").textContent).toBe("Disconnected");
  });

  it("a protected server asks for the token, keeps it out of URLs and storage, and reports a wrong one", async () => {
    const v = fakeView(), s = server(TOKEN);
    render(<App mode="live" liveDeps={s.deps} createView={v.createView} />);
    const input = (await screen.findByTestId("token-input")) as HTMLInputElement;
    expect(input.type).toBe("text"); // masked by CSS; a password field would invite the browser to save it
    expect(input.className).toContain("secret");
    fireEvent.change(input, { target: { value: "口令-不是-ascii-0123456789" } });
    fireEvent.click(screen.getByText("Connect"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/not accepted/);
    expect(s.env.auth.every((a) => a === undefined)).toBe(true); // never even sent
    expect(input.getAttribute("autocomplete")).toBe("off");
    fireEvent.change(input, { target: { value: "wrong-token-000000000000" } });
    fireEvent.click(screen.getByText("Connect"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/not accepted/);
    fireEvent.change(screen.getByTestId("token-input"), { target: { value: TOKEN } });
    fireEvent.click(screen.getByText("Connect"));
    await waitFor(() => expect(s.env.sockets).toHaveLength(1));
    s.open();
    expect(screen.queryByTestId("token-input")).toBeNull();
    expect(screen.getByTestId("mode-badge").textContent).toBe("Live");
    expect(s.env.auth.at(-1)).toBe(`Bearer ${TOKEN}`);
    expect(s.env.sockets[0]!.protocols).toEqual(["arch-preview", encodeTokenProtocol(TOKEN)]);
    for (const u of [...s.env.urls, s.env.sockets[0]!.url, window.location.href]) expect(u).not.toContain(TOKEN);
    expect(document.body.innerHTML).not.toContain(TOKEN);
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
    // Live mode must never render the replay-only 2-mode workspace switcher.
    expect(screen.queryByTestId("workspace-mode-switch")).toBeNull();
  });
});

describe("M4 Workstream A UI (localized core, compare bar, sandbox — no built-in harness/BYOK)", () => {
  const SHIPPED = path.join(HERE, "../replay-public/replays");
  const shipped: ReplayLoader = {
    catalog: async () => (JSON.parse(readFileSync(path.join(SHIPPED, "index.json"), "utf8")) as { replays: ReplayEntry[] }).replays,
    load: async (e) => JSON.parse(readFileSync(path.join(SHIPPED, e.file), "utf8")),
  };

  it("A1 + A2: shows Error->Repair highlight on sydney-corner-cafe and translates issue & step text in zh-CN", async () => {
    window.history.replaceState(null, "", "/?lang=zh-CN");
    const v = fakeView();
    render(<App mode="replay" replayLoader={shipped} createView={v.createView} />);
    await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9"));

    // Compare bar is present for sydney-corner-cafe (Step 6 -> Step 7)
    expect(screen.getByTestId("compare-bar")).toBeTruthy();
    fireEvent.click(screen.getByTestId("compare-error-btn"));
    expect(screen.getByTestId("step-counter").textContent).toBe("6 / 9");
    expect(screen.getByTestId("validation-badge").textContent).toBe("✕ 1 处错误");
    expect(screen.getByTestId("step-note").textContent).toContain("修改第 1 层房间「f2-reading」");
    expect(screen.getByText(/第 1 层房间「f2-reading」与「f2-bookshop」重叠/)).toBeTruthy();
    expect(lastModel(v.log)!.rooms.filter((r) => r.error)).toHaveLength(2);

    fireEvent.click(screen.getByTestId("compare-repair-btn"));
    expect(screen.getByTestId("step-counter").textContent).toBe("7 / 9");
    expect(screen.getByTestId("validation-badge").textContent).toContain("✓ 校验通过");
    expect(lastModel(v.log)!.rooms.some((r) => r.error)).toBe(false);

    // Zero storage touched when using ?lang=zh-CN
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it("A3: Free Build sandbox triggers violations, repairs deterministically via rule engine, and imports replay", async () => {
    const v = fakeView();
    render(<App mode="replay" replayLoader={shipped} createView={v.createView} />);
    await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9"));

    fireEvent.click(screen.getByTestId("mode-btn-sandbox"));
    expect(screen.getByTestId("sandbox-panel")).toBeTruthy();
    expect(screen.getByTestId("mode-badge").textContent).toBe("Free Build Sandbox");
    expect(screen.getByTestId("validation-badge").textContent).toContain("Valid");

    // Honest naming: Auto-Repair (Rule Engine), never "AI Repair"
    const repairBtn = screen.getByTestId("auto-repair-btn") as HTMLButtonElement;
    expect(repairBtn.textContent).toBe("Auto-Repair (Rule Engine)");
    expect(repairBtn.disabled).toBe(true);

    // Trigger Room Overlap -> red error -> click Auto-Repair -> green valid
    fireEvent.click(screen.getByTestId("trigger-overlap"));
    expect(screen.getByTestId("validation-badge").textContent).toMatch(/✕ \d+ error/);
    expect(lastModel(v.log)!.rooms.some((r) => r.error)).toBe(true);
    expect(repairBtn.disabled).toBe(false);

    fireEvent.click(repairBtn);
    expect(screen.getByTestId("validation-badge").textContent).toContain("Valid");
    expect(lastModel(v.log)!.rooms.some((r) => r.error)).toBe(false);
    expect(screen.getByTestId("repair-status").textContent).toContain("Rule engine fixed");

    // Import current replay into sandbox
    fireEvent.click(screen.getByTestId("sandbox-import-btn"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sydney Corner Café & Bookshop");
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);

    // D-001 / D-010: No built-in chat UI or BYOK panel in the viewer.
    expect(screen.queryByTestId("mode-btn-ai")).toBeNull();
    expect(screen.queryByTestId("byok-panel")).toBeNull();
  });
});
