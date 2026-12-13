// @vitest-environment happy-dom
// Phase 2.5: preset names in four languages, the three-step beginner guide, the slimmer 2D toolbar.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { App } from "../src/app/App.js";
import type { ReplayEntry, ReplayLoader } from "../src/app/sources.js";
import type { ViewFactory, ViewLike } from "../src/components/Viewport.js";
import { planViewportFor } from "../src/components/FloorPlan2D.js";
import {
  PRESET_BUILDING_NAMES, PRESET_FLOOR_NAMES, PRESET_ROOM_NAMES,
  fitLabel, localizeBuildingName, localizeFloorName, localizeRoomName, visualWidth,
} from "../src/i18n/localizeModel.js";
import { LOCALES, MESSAGES } from "../src/i18n/messages.js";
import type { LiveDeps, SocketLike } from "../src/model/liveClient.js";
import { planToPixel } from "../src/model/floorplan2d.js";
import { createPresetSession, triggerViolation, type ViolationKind } from "../src/model/sandbox.js";
import { EMPTY_GUIDE_PROGRESS, currentGuideStep, guideProgressFromSteps, mergeGuideProgress } from "../src/model/sandboxGuide.js";
import type { RoomBox, SceneModel } from "../src/model/sceneModel.js";
import type { EditModeOptions, SceneViewCallbacks } from "../src/three/SceneView.js";
import type { TraceStep } from "../src/model/steps.js";
import { sampleSession } from "./helpers.js";

function setWidth(width: number, height = 844) {
  (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport({ width, height });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  setWidth(1024);
});

function fakeView() {
  const models: (SceneModel | null)[] = [];
  const editModes: EditModeOptions[] = [];
  let callbacks: SceneViewCallbacks | null = null;
  const createView: ViewFactory = (_el, cb) => {
    callbacks = cb;
    const v: ViewLike = {
      setModel: (m) => { models.push(m); },
      setSelected: () => {}, setStyle: () => {}, setAriaLabel: () => {}, resetCamera: () => {}, focus: () => {}, dispose: () => {},
      setEditMode: (o) => { editModes.push(o); },
    };
    return v;
  };
  return { models, editModes, createView, cb: () => callbacks! };
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHIPPED = path.join(HERE, "../replay-public/replays");
const shipped: ReplayLoader = {
  catalog: async () => (JSON.parse(readFileSync(path.join(SHIPPED, "index.json"), "utf8")) as { replays: ReplayEntry[] }).replays,
  load: async (e) => JSON.parse(readFileSync(path.join(SHIPPED, e.file), "utf8")),
};

async function openApp(lang?: string) {
  if (lang) window.history.replaceState(null, "", `/?lang=${lang}`);
  const v = fakeView();
  render(<App mode="replay" replayLoader={shipped} createView={v.createView} />);
  await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9"));
  const rooms3d = (): RoomBox[] => v.models.at(-1)?.rooms ?? [];
  const room3d = (id: string) => rooms3d().find((r) => r.roomId === id);
  return { ...v, rooms3d, room3d };
}
async function openSandbox(lang?: string) {
  const s = await openApp(lang);
  fireEvent.click(screen.getByTestId("mode-btn-sandbox"));
  return s;
}

const VP = planViewportFor({ width: 16, depth: 12 });
const at = (x: number, y: number) => {
  const p = planToPixel(VP, { x, y });
  return { clientX: p.px, clientY: p.py, pointerId: 1, button: 0, pointerType: "mouse" };
};
const svg = () => screen.getByTestId("plan-svg");
function drag(from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(svg(), at(...from));
  fireEvent.pointerMove(svg(), at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2));
  fireEvent.pointerMove(svg(), at(...to));
  fireEvent.pointerUp(svg(), at(...to));
}
const tool = (name: "select" | "draw" | "door" | "window") => fireEvent.click(screen.getByTestId(`plan-tool-${name}`));
const openMore = () => { if (!screen.queryByTestId("plan-more-menu")) fireEvent.click(screen.getByTestId("plan-more-toggle")); };
const app = () => document.querySelector(".app") as HTMLElement;
const planNames = () => Array.from(document.querySelectorAll(".plan-room-name")).map((el) => el.textContent ?? "");
const floorOptions = () => Array.from(screen.getByTestId("plan-floor").querySelectorAll("option")).map((o) => o.textContent);
const guide = () => screen.getByTestId("sandbox-guide");
const pip = (n: number) => screen.getByTestId(`sandbox-guide-step-${n}`).getAttribute("data-done");
function switchLang(locale: string) {
  fireEvent.click(screen.getByTestId("lang-trigger"));
  fireEvent.click(screen.getByTestId("lang-menu").querySelector(`[data-locale="${locale}"]`)!);
}
/** Move the café hall a little in the 2D plan (a real modify_room with x / y). */
function moveCafe(s: { room3d(id: string): RoomBox | undefined }) {
  const r = s.room3d("f1-cafe")!;
  const c: [number, number] = [r.x + r.width / 2, r.y + r.depth / 2];
  tool("select");
  drag(c, c); // select
  drag(c, [c[0] + 0.5, c[1] + 0.5]);
  return r;
}
/** Draw a room on a new empty floor. */
function drawRoom() {
  openMore();
  fireEvent.click(screen.getByTestId("plan-add-floor"));
  tool("draw");
  drag([1, 1], [5, 4]);
}

describe("Phase 2.5: preset names follow the page language (pure helpers)", () => {
  it("the word lists are exactly the names the preset and the demo violations write", () => {
    const s = createPresetSession();
    for (const kind of ["ROOM_OVERLAP", "OUT_OF_BOUNDS", "MIN_DIMENSION", "OPENING_OUT_OF_WALL"] as ViolationKind[]) triggerViolation(s, kind);
    const b = s.building!;
    expect(PRESET_BUILDING_NAMES as readonly string[]).toContain(b.name);
    for (const f of b.floors) {
      expect(PRESET_FLOOR_NAMES as readonly string[]).toContain(f.name);
      for (const r of f.rooms) expect(PRESET_ROOM_NAMES as readonly string[], r.name).toContain(r.name);
    }
  });

  it("every preset name has its own translation in zh-CN, zh-HK and ca; English shows the model name", () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale];
      for (const [names, fn] of [
        [PRESET_ROOM_NAMES, localizeRoomName], [PRESET_FLOOR_NAMES, localizeFloorName], [PRESET_BUILDING_NAMES, localizeBuildingName],
      ] as const) {
        for (const name of names) {
          const shown = fn({ name }, t);
          expect(shown.length).toBeGreaterThan(0);
          if (locale === "en") expect(shown).toBe(name);
          else expect(shown, `${locale}: ${name}`).not.toBe(name);
          // Chinese names carry no English words (a single letter such as "A" is fine).
          if (locale === "zh-CN" || locale === "zh-HK") expect(shown, `${locale}: ${name}`).not.toMatch(/[A-Za-z]{2,}/);
        }
      }
    }
    expect(localizeRoomName({ name: "Café Hall" }, MESSAGES["zh-CN"])).toBe("咖啡厅");
    expect(localizeFloorName({ name: "1F Café" }, MESSAGES["zh-CN"])).toBe("1层 咖啡厅");
    expect(localizeBuildingName({ name: "Corner Café Sandbox" }, MESSAGES["zh-CN"])).toBe("街角咖啡馆沙盒");
  });

  it("a name the user typed is never translated, even when it is close to a preset name", () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale];
      for (const name of ["我的小猫书房", "Café Hall 2", "café hall", "Restroom ", "toString", "constructor"]) {
        expect(localizeRoomName({ name }, t)).toBe(name);
        expect(localizeFloorName({ name }, t)).toBe(name);
        expect(localizeBuildingName({ name }, t)).toBe(name);
      }
    }
  });

  it("labels are cut by visual width: wide characters count 1.85, a label that fits stays whole", () => {
    expect(visualWidth("abc")).toBe(3);
    expect(visualWidth("咖啡厅")).toBeCloseTo(5.55);
    expect(fitLabel("咖啡厅", 6)).toBe("咖啡厅");
    expect(fitLabel("厨房吧台", 7.4)).toBe("厨房吧台");
    expect(fitLabel("重叠演示房", 6)).toBe("重叠…");
    expect(fitLabel("Corner Lobby", 12)).toBe("Corner Lobby");
    expect(fitLabel("Corner Lobby", 8)).toBe("Corner…");
    // Never wider than the budget, never empty.
    for (const text of ["重叠演示房", "Out-of-Bounds Demo", "房间 A", "我的小猫书房abc"]) {
      for (const units of [0, 3, 4.5, 6, 9, 14]) {
        const out = fitLabel(text, units);
        expect(out.length).toBeGreaterThan(0);
        if (out !== text) expect(visualWidth(out)).toBeLessThanOrEqual(Math.max(3, units) + 0.001);
      }
    }
  });
});

describe("Phase 2.5: the plan and the panels speak the page language", () => {
  it("zh-CN: no English left in the plan or the floor list, nothing cut; en / zh-HK / ca switch at once", async () => {
    const s = await openSandbox("zh-CN");
    expect(planNames().sort()).toEqual(["厨房吧台", "咖啡厅", "大堂", "楼梯间", "洗手间"].sort());
    for (const n of planNames()) { expect(n).not.toMatch(/[A-Za-z]/); expect(n).not.toContain("…"); }
    expect(floorOptions()).toEqual(["1层 咖啡厅", "2层 工作室"]);
    expect(svg().getAttribute("aria-label")).toContain("1层 咖啡厅");
    // The model itself keeps the English names, so code and exports are unchanged.
    expect(s.room3d("f1-cafe")!.name).toBe("Café Hall");
    expect(screen.getByTestId("code-box").textContent).toContain("Café Hall");
    // Floor chips and the room details in the side panel.
    expect(Array.from(document.querySelectorAll(".sec-floors .chip")).map((b) => b.textContent)).toEqual(expect.arrayContaining(["1层 咖啡厅", "2层 工作室"]));
    act(() => { s.cb().onPick(s.room3d("f1-cafe")!.key); });
    expect(screen.getByTestId("room-details").textContent).toContain("咖啡厅");
    expect(screen.getByTestId("room-details").textContent).not.toContain("Café Hall");

    switchLang("zh-HK");
    expect(planNames()).toEqual(expect.arrayContaining(["咖啡廳", "樓梯間", "廚房吧枱"]));
    expect(floorOptions()).toEqual(["1樓 咖啡廳", "2樓 工作室"]);
    switchLang("ca");
    expect(floorOptions()).toEqual(["PB Cafè", "P1 Estudi"]);
    expect(planNames()).toEqual(expect.arrayContaining(["Vestíbul", "Lavabo"]));
    switchLang("en");
    expect(planNames()).toEqual(expect.arrayContaining(["Café Hall", "Corner Lobby"]));
    expect(floorOptions()).toEqual(["1F Café", "2F Studio"]);
    expect(window.localStorage.length + window.sessionStorage.length).toBeLessThanOrEqual(1); // only the language the user picked
  });

  it("a room the user renamed keeps its name in every language; saving an untouched form keeps the preset name", async () => {
    const s = await openSandbox("zh-CN");
    act(() => { s.cb().onPick(s.room3d("f1-wc")!.key); });
    const form = screen.getByTestId("edit-room-form");
    const nameInput = form.querySelector("input[type='text']") as HTMLInputElement;
    expect(nameInput.value).toBe("洗手间");
    // Saving without touching the name does not turn the translation into a custom name.
    fireEvent.submit(form);
    expect(s.room3d("f1-wc")!.name).toBe("Restroom");
    switchLang("en");
    expect(planNames()).toContain("Restroom");
    switchLang("zh-CN");

    act(() => { s.cb().onPick(s.room3d("f1-cafe")!.key); });
    const input = screen.getByTestId("edit-room-form").querySelector("input[type='text']") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "我的小猫书房" } });
    fireEvent.submit(screen.getByTestId("edit-room-form"));
    expect(s.room3d("f1-cafe")!.name).toBe("我的小猫书房");
    for (const locale of ["en", "zh-HK", "ca", "zh-CN"]) {
      switchLang(locale);
      expect(planNames()).toContain("我的小猫书房");
    }
  });
});

describe("Phase 2.5: three-step beginner guide", () => {
  it("reads the steps off real edits only (pure)", () => {
    const step = (toolName: string, args: unknown, ok = true, mutated = true) => ({ toolName, args, ok, mutated }) as unknown as TraceStep;
    expect(guideProgressFromSteps([])).toEqual({ moved: false, added: false });
    expect(guideProgressFromSteps([step("modify_room", { floorLevel: 0, id: "a", patch: { name: "x", type: "office" } })])).toEqual({ moved: false, added: false });
    expect(guideProgressFromSteps([step("modify_room", { floorLevel: 0, id: "a", patch: { x: 1, y: 2 } })])).toEqual({ moved: true, added: false });
    // Doors and windows: only a step that leaves the room with more of them than before is "something new".
    const snap = (n: number) => ({ floors: [{ level: 0, rooms: [{ id: "a", openings: Array.from({ length: n }, (_, k) => ({ id: `o${k}` })) }] }] });
    const withSnap = (n: number, patchOpenings: number) => ({ ...step("modify_room", { floorLevel: 0, id: "a", patch: { openings: Array.from({ length: patchOpenings }, () => ({})) } }), buildingSnapshot: snap(n) }) as unknown as TraceStep;
    const base = { ...step("create_building", {}), buildingSnapshot: snap(1) } as unknown as TraceStep;
    expect(guideProgressFromSteps([base, withSnap(2, 2)], 1)).toEqual({ moved: false, added: true }); // one more
    expect(guideProgressFromSteps([base, withSnap(1, 1)], 1)).toEqual({ moved: false, added: false }); // slid along the wall
    expect(guideProgressFromSteps([base, withSnap(0, 0)], 1)).toEqual({ moved: false, added: false }); // deleted
    expect(guideProgressFromSteps([base, withSnap(2, 2)], 2)).toEqual({ moved: false, added: false }); // before the baseline: not the user's
    // A rotation rewrites the openings too: it is a move, not "something new".
    expect(guideProgressFromSteps([step("modify_room", { floorLevel: 0, id: "a", patch: { x: 1, y: 1, width: 2, depth: 3, openings: [] } })])).toEqual({ moved: true, added: false });
    expect(guideProgressFromSteps([step("add_room", {})])).toEqual({ moved: false, added: true });
    expect(guideProgressFromSteps([step("add_rooms_batch", {})])).toEqual({ moved: false, added: true });
    expect(guideProgressFromSteps([step("add_room", {}, false), step("modify_room", { patch: { x: 1 } }, true, false), step("upsert_floor", {}), step("delete_room", {})])).toEqual({ moved: false, added: false });
    const p = mergeGuideProgress(EMPTY_GUIDE_PROGRESS, { moved: true });
    expect(mergeGuideProgress(p, { moved: false })).toBe(p); // sticky, and the same object when nothing changed
    expect(currentGuideStep(EMPTY_GUIDE_PROGRESS)).toBe(1);
    expect(currentGuideStep({ moved: true, added: false, code: true })).toBe(2);
    expect(currentGuideStep({ moved: true, added: true, code: false })).toBe(3);
    expect(currentGuideStep({ moved: true, added: true, code: true })).toBe("done");
  });

  it("free build shows it without blocking; moving, drawing and looking at the code tick the steps; it hides and comes back", async () => {
    const s = await openSandbox("zh-CN");
    expect(guide().getAttribute("data-step")).toBe("1");
    expect(guide().textContent).toContain("第 1 步");
    expect(screen.getByTestId("sandbox-guide-progress").textContent).toBe("✦ 新手 1/3");
    expect(screen.queryByTestId("sandbox-guide-show-code")).toBeNull();
    expect(screen.queryByTestId("sandbox-guide-reopen")).toBeNull();
    expect(document.querySelector("[aria-modal='true'], dialog[open]")).toBeNull();
    // Entering free build, the preset itself, a selection: none of them is "moving a room".
    act(() => { s.cb().onPick(s.room3d("f1-cafe")!.key); });
    expect(guide().getAttribute("data-step")).toBe("1");

    const before = moveCafe(s);
    expect(s.room3d("f1-cafe")!.x).not.toBe(before.x);
    expect(guide().getAttribute("data-step")).toBe("2");
    expect([pip(1), pip(2), pip(3)]).toEqual(["true", "false", "false"]);
    expect(guide().textContent).toContain("第 2 步");

    // Undo rebuilds the model; what the user already learned stays ticked.
    fireEvent.click(screen.getByTestId("plan-undo"));
    expect(s.room3d("f1-cafe")!.x).toBe(before.x);
    expect(guide().getAttribute("data-step")).toBe("2");

    drawRoom();
    expect(guide().getAttribute("data-step")).toBe("3");
    expect(guide().textContent).toContain("第 3 步");
    fireEvent.click(screen.getByTestId("sandbox-guide-show-code"));
    expect(guide().getAttribute("data-step")).toBe("done");
    expect(guide().textContent).toContain("太棒啦");
    expect([pip(1), pip(2), pip(3)]).toEqual(["true", "true", "true"]);
    expect(screen.getByTestId("code-panel").getAttribute("data-flash")).toBe("true");

    fireEvent.click(screen.getByTestId("sandbox-guide-collapse"));
    expect(screen.queryByTestId("sandbox-guide")).toBeNull();
    expect(screen.getByTestId("sandbox-guide-reopen").textContent).toBe("✦ 新手引导");
    fireEvent.click(screen.getByTestId("sandbox-guide-reopen"));
    expect(guide().getAttribute("data-step")).toBe("done"); // progress kept
    expect(screen.queryByTestId("sandbox-guide-reopen")).toBeNull();
    // Only the language choice may be stored, and only because ?lang= was not a click: nothing at all here.
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });

  it("adding a window counts as step 2, and pressing Copy counts as step 3", async () => {
    const s = await openSandbox();
    moveCafe(s);
    expect(guide().getAttribute("data-step")).toBe("2");
    fireEvent.click(screen.getByTestId("plan-undo"));
    const lobby = s.room3d("f1-lobby")!;
    const openingsBefore = lobby.openings.length;
    tool("window");
    const edge: [number, number] = [lobby.x + lobby.width / 2 + 0.6, lobby.y];
    drag(edge, edge);
    expect(s.room3d("f1-lobby")!.openings.length).toBe(openingsBefore + 1);
    expect(guide().getAttribute("data-step")).toBe("3");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => {}) } });
    fireEvent.click(screen.getByTestId("code-copy"));
    expect(guide().getAttribute("data-step")).toBe("done");
    await waitFor(() => expect(screen.getByTestId("code-copy-status").textContent).not.toBe(""));
  });

  it("phone 320 x 680: 'Show me the code' opens the code drawer; opening the Code tab by hand counts too", async () => {
    setWidth(320, 680);
    const s = await openSandbox("zh-CN");
    expect(app().getAttribute("data-sheet")).toBe("closed");
    expect(guide().querySelector(".guide-short")!.textContent).toBe(MESSAGES["zh-CN"].guideStep1Short);
    moveCafe(s);
    drawRoom();
    expect(guide().getAttribute("data-step")).toBe("3");
    fireEvent.click(screen.getByTestId("sandbox-guide-show-code"));
    expect(app().getAttribute("data-sheet")).toBe("open");
    expect(document.querySelector(".panel")!.getAttribute("data-tab")).toBe("code");
    expect(guide().getAttribute("data-step")).toBe("done");
    cleanup();

    await openSandbox("zh-CN");
    expect(pip(3)).toBe("false");
    const codeTab = Array.from(document.querySelectorAll(".tabs button:not(.sheet-toggle)")).find((b) => b.textContent === "代码") as HTMLButtonElement;
    fireEvent.click(codeTab);
    expect(pip(3)).toBe("true");
    expect(guide().getAttribute("data-step")).toBe("1"); // still asks for the first step
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it("the guide speaks all four languages", async () => {
    for (const locale of LOCALES) {
      await openSandbox(locale);
      const t = MESSAGES[locale];
      expect(guide().getAttribute("aria-label")).toBe(t.guideAria);
      expect(guide().querySelector(".guide-long")!.textContent).toBe(t.guideStep1);
      expect(screen.getByTestId("sandbox-guide-collapse").getAttribute("aria-label")).toBe(t.guideCollapse);
      expect(screen.getByTestId("code-intro").textContent).toBe(t.codeIntro);
      fireEvent.click(screen.getByTestId("sandbox-guide-collapse"));
      expect(screen.getByTestId("sandbox-guide-reopen").textContent).toBe(t.guideReopen);
      cleanup();
    }
    const texts = LOCALES.map((l) => MESSAGES[l].guideStep1);
    expect(new Set(texts).size).toBe(LOCALES.length);
  });

  it("red line: Watch Demo and Live never show the guide, its reopen button or the More tools", async () => {
    await openApp("zh-CN");
    expect(screen.queryByTestId("sandbox-guide")).toBeNull();
    expect(screen.queryByTestId("sandbox-guide-reopen")).toBeNull();
    expect(screen.queryByTestId("plan-more-toggle")).toBeNull();
    expect(screen.queryByTestId("code-intro")).toBeNull();
    // Into free build and back: gone again.
    fireEvent.click(screen.getByTestId("mode-btn-sandbox"));
    expect(screen.getByTestId("sandbox-guide")).toBeTruthy();
    fireEvent.click(screen.getByTestId("sandbox-guide-collapse"));
    fireEvent.click(screen.getByTestId("mode-btn-replay"));
    expect(screen.queryByTestId("sandbox-guide")).toBeNull();
    expect(screen.queryByTestId("sandbox-guide-reopen")).toBeNull();
    cleanup();

    const session = sampleSession();
    const sockets: SocketLike[] = [];
    const deps: LiveDeps = {
      pageUrl: "http://127.0.0.1:4747/",
      fetch: async () => ({ status: 200, ok: true, json: async () => JSON.parse(JSON.stringify(session.exportTrace())) }),
      openSocket: () => { const so = { onopen: null, onmessage: null, onclose: null, onerror: null, close() {} } as SocketLike; sockets.push(so); return so; },
      setTimeout: () => 0, clearTimeout: () => {},
    };
    const v = fakeView();
    render(<App mode="live" liveDeps={deps} createView={v.createView} />);
    await waitFor(() => expect(sockets).toHaveLength(1));
    act(() => { sockets[0]!.onopen?.({}); sockets[0]!.onmessage?.({ data: JSON.stringify({ type: "hello", stepCount: session.trace.length }) }); });
    await waitFor(() => expect(v.models.at(-1)?.rooms.length ?? 0).toBeGreaterThan(0));
    expect(screen.queryByTestId("sandbox-guide")).toBeNull();
    expect(screen.queryByTestId("sandbox-guide-reopen")).toBeNull();
    expect(screen.queryByTestId("plan-more-toggle")).toBeNull();
    expect(screen.queryByTestId("floorplan-2d")).toBeNull();
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });
});

describe("Phase 2.5: slimmer 2D toolbar and plain-language hints", () => {
  it("the main bar keeps the everyday tools; the rest sits in More, which closes on Escape and on a press outside", async () => {
    await openSandbox("zh-CN");
    const bar = document.querySelector(".plan-toolbar") as HTMLElement;
    for (const id of ["plan-tool-select", "plan-tool-draw", "plan-tool-door", "plan-tool-window", "plan-undo", "plan-redo", "plan-more-toggle"]) {
      expect(bar.querySelector(`[data-testid="${id}"]`), id).toBeTruthy();
    }
    // Phase 2.7: rotate, delete and the floor moved to the always-visible row right under the bar.
    const sub = screen.getByTestId("plan-subbar");
    for (const id of ["plan-rotate-cw", "plan-delete", "plan-floor"]) {
      expect(sub.querySelector(`[data-testid="${id}"]`), id).toBeTruthy();
    }
    expect(["select", "draw", "door", "window"].map((n) => screen.getByTestId(`plan-tool-${n}`).textContent)).toEqual(["移动", "画房间", "加门", "加窗"]);
    expect(screen.getByTestId("plan-rotate-cw").textContent).toContain("旋转 90°");
    const toggle = screen.getByTestId("plan-more-toggle");
    expect(toggle.textContent).toContain("更多");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    for (const id of ["plan-more-menu", "plan-rotate-ccw", "plan-snap", "plan-zoom-out", "plan-zoom-in", "plan-fit", "plan-add-floor"]) {
      expect(screen.queryByTestId(id), id).toBeNull();
    }

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByTestId("plan-more-menu");
    expect(bar.contains(menu)).toBe(false);
    for (const id of ["plan-rotate-ccw", "plan-snap", "plan-zoom-out", "plan-zoom-in", "plan-fit", "plan-add-floor"]) {
      expect(menu.querySelector(`[data-testid="${id}"]`), id).toBeTruthy();
    }
    expect(menu.textContent).toContain("逆时针 90°");
    expect(menu.textContent).toContain("自动对齐"); // Phase 2.7: "网格吸附" renamed in plain words
    expect(menu.textContent).toContain("新建楼层");

    // Using a tool inside keeps it open.
    fireEvent.pointerDown(screen.getByTestId("plan-zoom-in"));
    fireEvent.click(screen.getByTestId("plan-zoom-in"));
    expect(screen.getByTestId("plan-more-menu")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("plan-more-menu")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // The zoom chosen inside it is still there when it opens again.
    fireEvent.click(toggle);
    expect((screen.getByTestId("plan-zoom-out") as HTMLButtonElement).disabled).toBe(false);
    // A press on the plan does not close it mid-gesture (the row sits above the canvas); the click that follows does.
    fireEvent.pointerDown(svg(), at(15.5, 11.5));
    expect(screen.getByTestId("plan-more-menu")).toBeTruthy();
    fireEvent.pointerUp(svg(), at(15.5, 11.5));
    fireEvent.click(svg());
    expect(screen.queryByTestId("plan-more-menu")).toBeNull();
    // The toggle itself closes it too.
    fireEvent.click(toggle);
    fireEvent.pointerDown(toggle);
    fireEvent.click(toggle);
    expect(screen.queryByTestId("plan-more-menu")).toBeNull();
  });

  it("Escape with More open only closes More: the selected room stays selected, and focus returns to the toggle", async () => {
    const s = await openSandbox();
    act(() => { s.cb().onPick(s.room3d("f1-cafe")!.key); });
    expect(screen.getByTestId("plan-room-f1-cafe").getAttribute("data-selected")).toBe("true");
    const toggle = screen.getByTestId("plan-more-toggle");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-controls")).toBe(screen.getByTestId("plan-more-menu").id);
    const ccw = screen.getByTestId("plan-rotate-ccw") as HTMLButtonElement;
    expect(ccw.disabled).toBe(false);
    ccw.focus();
    fireEvent.keyDown(ccw, { key: "Escape" });
    expect(screen.queryByTestId("plan-more-menu")).toBeNull();
    expect(toggle.hasAttribute("aria-controls")).toBe(false);
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByTestId("plan-room-f1-cafe").getAttribute("data-selected")).toBe("true");
    // The next Escape is the plan's own again.
    fireEvent.keyDown(toggle, { key: "Escape" });
    expect(screen.getByTestId("plan-room-f1-cafe").getAttribute("data-selected")).toBe("false");
  });

  it("the 3D drag switch has a plain name and shows its one-line hint only while it is on", async () => {
    const s = await openSandbox("zh-CN");
    act(() => { s.cb().onPick(s.room3d("f1-cafe")!.key); });
    const toggle = screen.getByTestId("edit3d-drag-toggle");
    expect(toggle.textContent).toBe("3D 拖房间");
    expect(screen.queryByTestId("edit3d-hint")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByTestId("edit3d-hint").textContent).toBe("拖屋顶蓝菱形挪位置，拖圆点调大小");
    fireEvent.click(toggle);
    expect(screen.queryByTestId("edit3d-hint")).toBeNull();
  });
});
