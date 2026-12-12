// @vitest-environment happy-dom
// Phase 2.6: touch loupe on the 2D plan, swipe-down bottom sheet, bolder beginner guide, x-ray walls in free build.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { App } from "../src/app/App.js";
import type { ReplayEntry, ReplayLoader } from "../src/app/sources.js";
import type { ViewFactory, ViewLike } from "../src/components/Viewport.js";
import { planViewportFor } from "../src/components/FloorPlan2D.js";
import { LOCALES, MESSAGES } from "../src/i18n/messages.js";
import { planToPixel } from "../src/model/floorplan2d.js";
import type { RoomBox, SceneModel } from "../src/model/sceneModel.js";
import type { SceneViewCallbacks } from "../src/three/SceneView.js";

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

function fakeView(withXray = true) {
  const models: (SceneModel | null)[] = [];
  const xray: boolean[] = [];
  let callbacks: SceneViewCallbacks | null = null;
  const createView: ViewFactory = (_el, cb) => {
    callbacks = cb;
    const v: ViewLike = {
      setModel: (m) => { models.push(m); },
      setSelected: () => {}, setStyle: () => {}, setAriaLabel: () => {}, resetCamera: () => {}, focus: () => {}, dispose: () => {},
      setEditMode: () => {},
      ...(withXray ? { setTransparentWalls: (on: boolean) => { xray.push(on); } } : {}),
    };
    return v;
  };
  return { models, xray, createView, cb: () => callbacks! };
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHIPPED = path.join(HERE, "../replay-public/replays");
const shipped: ReplayLoader = {
  catalog: async () => (JSON.parse(readFileSync(path.join(SHIPPED, "index.json"), "utf8")) as { replays: ReplayEntry[] }).replays,
  load: async (e) => JSON.parse(readFileSync(path.join(SHIPPED, e.file), "utf8")),
};

async function openApp(lang?: string, withXray = true) {
  if (lang) window.history.replaceState(null, "", `/?lang=${lang}`);
  const v = fakeView(withXray);
  render(<App mode="replay" replayLoader={shipped} createView={v.createView} />);
  await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9"));
  const rooms3d = (): RoomBox[] => v.models.at(-1)?.rooms ?? [];
  const room3d = (id: string) => rooms3d().find((r) => r.roomId === id);
  return { ...v, rooms3d, room3d };
}
async function openSandbox(lang?: string, withXray = true) {
  const s = await openApp(lang, withXray);
  fireEvent.click(screen.getByTestId("mode-btn-sandbox"));
  return s;
}

const VP = planViewportFor({ width: 16, depth: 12 });
type Kind = "mouse" | "touch" | "pen";
const at = (x: number, y: number, pointerType: Kind = "touch") => {
  const p = planToPixel(VP, { x, y });
  return { clientX: p.px, clientY: p.py, pointerId: 1, button: 0, pointerType };
};
const svg = () => screen.getByTestId("plan-svg");
const down = (x: number, y: number, k: Kind = "touch") => fireEvent.pointerDown(svg(), at(x, y, k));
const move = (x: number, y: number, k: Kind = "touch") => fireEvent.pointerMove(svg(), at(x, y, k));
const up = (x: number, y: number, k: Kind = "touch") => fireEvent.pointerUp(svg(), at(x, y, k));
const tool = (name: "select" | "draw" | "door" | "window") => fireEvent.click(screen.getByTestId(`plan-tool-${name}`));
const openMore = () => { if (!screen.queryByTestId("plan-more-menu")) fireEvent.click(screen.getByTestId("plan-more-toggle")); };
const loupe = () => screen.queryByTestId("plan-loupe");
const readout = () => screen.getByTestId("plan-loupe-readout").textContent;
const app = () => document.querySelector(".app") as HTMLElement;
const sheet = () => app().getAttribute("data-sheet");
const panel = () => document.querySelector("aside.panel") as HTMLElement;
const guide = () => screen.getByTestId("sandbox-guide");
const planRoomIds = () => Array.from(document.querySelectorAll("[data-testid^='plan-room-']")).map((el) => el.getAttribute("data-testid"));

function newFloor() {
  openMore();
  fireEvent.click(screen.getByTestId("plan-add-floor"));
}

describe("Phase 2.6 A: touch loupe on the 2D plan", () => {
  it("drawing a room with a finger opens the loupe with live metres and closes it on release", async () => {
    const s = await openSandbox("zh-CN");
    newFloor();
    tool("draw");
    expect(loupe()).toBeNull();
    down(1, 1);
    expect(loupe()).not.toBeNull(); // aiming starts with the press
    expect(loupe()!.getAttribute("data-kind")).toBe("draw");
    move(3, 2);
    move(5, 4);
    expect(readout()).toBe("4 × 3 m");
    // The copy inside the loupe never doubles the plan's test ids.
    const ids = planRoomIds();
    expect(new Set(ids).size).toBe(ids.length);
    expect(loupe()!.querySelector("[data-testid^='plan-room-'], [data-testid^='plan-opening-'], [data-testid='plan-guide'], [data-testid='plan-draw-preview']")).toBeNull();
    expect(loupe()!.querySelector(".plan-draw-preview")).not.toBeNull();
    expect(loupe()!.querySelector(".plan-loupe-cross")).not.toBeNull();
    expect(loupe()!.getAttribute("aria-hidden")).toBe("true");
    const before = s.rooms3d().length;
    up(5, 4);
    expect(loupe()).toBeNull();
    expect(s.rooms3d().length).toBe(before + 1);
  });

  it("a mouse never gets a loupe: draw, move, resize, place", async () => {
    const s = await openSandbox();
    const r = s.room3d("f1-cafe")!;
    const c: [number, number] = [r.x + r.width / 2, r.y + r.depth / 2];
    down(...c, "mouse"); up(...c, "mouse");
    down(...c, "mouse"); move(c[0] + 0.5, c[1] + 0.5, "mouse");
    expect(loupe()).toBeNull();
    up(c[0] + 0.5, c[1] + 0.5, "mouse");
    const moved = s.room3d("f1-cafe")!;
    down(moved.x + moved.width, moved.y + moved.depth, "mouse"); move(moved.x + moved.width - 1, moved.y + moved.depth - 1, "mouse");
    expect(loupe()).toBeNull();
    up(moved.x + moved.width - 1, moved.y + moved.depth - 1, "mouse");
    expect(s.room3d("f1-cafe")!.width).toBe(moved.width - 1);
    tool("door");
    down(8.5, 11.9, "mouse"); move(8, 11.9, "mouse");
    expect(loupe()).toBeNull();
    expect(screen.getByTestId("plan-place-preview")).toBeTruthy(); // the aim preview is for every pointer
    up(8, 11.9, "mouse");
    expect(screen.queryByTestId("plan-place-preview")).toBeNull();
    newFloor();
    tool("draw");
    down(1, 1, "mouse"); move(4, 4, "mouse");
    expect(loupe()).toBeNull();
    up(4, 4, "mouse");
  });

  it("moving a room: no loupe for a tap, loupe with the room position once it moves", async () => {
    const s = await openSandbox();
    const r = s.room3d("f1-cafe")!;
    const c: [number, number] = [r.x + r.width / 2, r.y + r.depth / 2];
    down(...c);
    expect(loupe()).toBeNull();
    up(...c);
    expect(screen.getByTestId("plan-room-f1-cafe").getAttribute("data-selected")).toBe("true");
    down(...c);
    move(c[0] + 1, c[1] + 0.5);
    expect(loupe()!.getAttribute("data-kind")).toBe("move");
    expect(readout()).toBe(`(${r.x + 1}, ${r.y + 0.5}) m`);
    up(c[0] + 1, c[1] + 0.5);
    expect(loupe()).toBeNull();
    expect(s.room3d("f1-cafe")!.x).toBe(r.x + 1);
  });

  it("resizing with a finger (and with a pen) shows width × depth; Escape and a cancelled pointer drop the loupe without an edit", async () => {
    const s = await openSandbox();
    const r = s.room3d("f1-cafe")!;
    const c: [number, number] = [r.x + r.width / 2, r.y + r.depth / 2];
    down(...c); up(...c);
    const corner: [number, number] = [r.x + r.width, r.y + r.depth];
    const steps = () => app().getAttribute("data-rebuild-steps");
    const count = s.models.length;
    down(...corner, "pen");
    expect(loupe()!.getAttribute("data-kind")).toBe("resize");
    expect(readout()).toBe(`${r.width} × ${r.depth} m`);
    move(corner[0] - 1, corner[1] - 1, "pen");
    expect(readout()).toBe(`${r.width - 1} × ${r.depth - 1} m`);
    fireEvent.keyDown(document.querySelector(".plan-canvas")!, { key: "Escape" });
    expect(loupe()).toBeNull();
    up(corner[0] - 1, corner[1] - 1, "pen");
    expect(s.room3d("f1-cafe")!.width).toBe(r.width);

    down(...corner);
    move(corner[0] - 1, corner[1] - 1);
    expect(loupe()).not.toBeNull();
    fireEvent.pointerCancel(svg(), at(corner[0] - 1, corner[1] - 1));
    expect(loupe()).toBeNull();
    expect(s.room3d("f1-cafe")!.width).toBe(r.width);
    expect(s.models.length).toBe(count);
    expect(steps()).toBe(app().getAttribute("data-rebuild-steps"));
  });

  it("placing a door: press and drag aims with a live preview, release commits there; a quick tap still places directly", async () => {
    const s = await openSandbox();
    const openings = () => s.room3d("f1-kitchen")!.openings.map((o) => o.id);
    tool("door");
    down(8.5, 11.9);
    expect(loupe()!.getAttribute("data-kind")).toBe("place");
    expect(readout()).toMatch(/^[\d.]+ m$/); // the landing spot is known from the press on
    move(7, 11.9);
    expect(screen.getByTestId("plan-place-preview")).toBeTruthy();
    expect(readout()).toMatch(/^[\d.]+ m$/);
    expect(openings()).toEqual(["s-pass"]); // nothing written while aiming
    move(9.5, 11.9);
    const aimed = readout();
    up(9.5, 11.9);
    expect(loupe()).toBeNull();
    expect(screen.queryByTestId("plan-place-preview")).toBeNull();
    expect(openings()).toEqual(["s-pass", "door-1"]);
    expect(`${screen.getByTestId("plan-opening-f1-kitchen-door-1").getAttribute("data-offset")} m`).toBe(aimed);

    // Tap (down + up, no move), mouse: exactly the old behaviour.
    tool("window");
    down(6, 11.9, "mouse"); up(6, 11.9, "mouse");
    expect(openings()).toEqual(["s-pass", "door-1", "window-1"]);

    // No wall anywhere near (an empty floor): the loupe stays, with no preview and nothing to read.
    newFloor();
    tool("window");
    down(8.5, 9.5);
    move(8, 9);
    expect(screen.queryByTestId("plan-place-preview")).toBeNull();
    expect(readout()).toBe("—");
    fireEvent.pointerCancel(svg(), at(8, 9));
    expect(loupe()).toBeNull();
  });

  it("sliding an existing door shows its offset; an edit from elsewhere drops the loupe", async () => {
    const s = await openSandbox();
    tool("door");
    down(8.5, 11.9, "mouse"); up(8.5, 11.9, "mouse"); // door-1 at offset 3 on the kitchen's north wall, selected
    tool("select");
    down(8.5, 12);
    expect(loupe()).toBeNull(); // a tap only selects
    move(9.5, 12);
    expect(loupe()!.getAttribute("data-kind")).toBe("opening");
    expect(readout()).toMatch(/^[\d.]+ m$/);
    // The model changes under the drag (undo): the drag and its loupe are gone at once.
    fireEvent.click(screen.getByTestId("plan-undo"));
    expect(loupe()).toBeNull();
    expect(s.room3d("f1-kitchen")!.openings.map((o) => o.id)).toEqual(["s-pass"]);
  });

  it("panning the empty canvas shows no loupe", async () => {
    await openSandbox();
    newFloor();
    down(2, 2); move(4, 4);
    expect(loupe()).toBeNull();
    up(4, 4);
  });
});

const touchPoint = (x: number, y: number) => ({ clientX: x, clientY: y, identifier: 1 });
function touchSwipe(el: Element, from: [number, number], to: [number, number]) {
  fireEvent.touchStart(el, { touches: [touchPoint(...from)], changedTouches: [touchPoint(...from)] });
  fireEvent.touchMove(el, { touches: [touchPoint(...to)], changedTouches: [touchPoint(...to)] });
  fireEvent.touchEnd(el, { touches: [], changedTouches: [touchPoint(...to)] });
}
function pointerSwipe(el: Element, from: [number, number], to: [number, number]) {
  const o = { pointerId: 7, pointerType: "touch", isPrimary: true, button: 0 };
  fireEvent.pointerDown(el, { ...o, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(el, { ...o, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(el, { ...o, clientX: to[0], clientY: to[1] });
}

describe("Phase 2.6 B: phone bottom sheet", () => {
  for (const [name, swipe] of [["touch events", touchSwipe], ["pointer events", pointerSwipe]] as const) {
    it(`Watch Demo, ${name}: handle and header swipes close and open, the body closes only from the top, the slider is exempt`, async () => {
      setWidth(390);
      await openApp("zh-CN");
      const handle = screen.getByTestId("sheet-handle");
      expect(sheet()).toBe("closed");
      expect(handle.getAttribute("aria-expanded")).toBe("false");
      expect(handle.getAttribute("aria-label")).toBe(MESSAGES["zh-CN"].sheetHandleOpen);
      fireEvent.click(handle);
      expect(sheet()).toBe("open");
      expect(handle.getAttribute("aria-expanded")).toBe("true");
      expect(handle.getAttribute("aria-label")).toBe(MESSAGES["zh-CN"].sheetHandleClose);
      fireEvent.click(handle);
      expect(sheet()).toBe("closed");

      // Header: up opens, small or sideways moves do nothing, down closes.
      const tabs = document.querySelector("nav.tabs")!;
      swipe(tabs, [100, 600], [102, 540]);
      expect(sheet()).toBe("open");
      swipe(tabs, [100, 500], [103, 520]);
      expect(sheet()).toBe("open");
      swipe(tabs, [100, 500], [200, 545]);
      expect(sheet()).toBe("open");
      swipe(handle, [190, 500], [195, 560]);
      expect(sheet()).toBe("closed");

      // The replay slider owns its own drags.
      fireEvent.click(handle);
      expect(sheet()).toBe("open");
      const slider = panel().querySelector("input[type='range']")!;
      expect(slider).toBeTruthy();
      swipe(slider, [100, 500], [100, 600]);
      expect(sheet()).toBe("open");

      // Body: scrolled content scrolls; at the top a swipe down closes.
      const body = document.querySelector(".panel-body") as HTMLElement;
      const inner = body.firstElementChild!;
      body.scrollTop = 40;
      swipe(inner, [100, 600], [100, 700]);
      expect(sheet()).toBe("open");
      body.scrollTop = 0;
      swipe(inner, [100, 600], [100, 580]);
      expect(sheet()).toBe("open");
      swipe(inner, [100, 600], [104, 660]);
      expect(sheet()).toBe("closed");
      // A closed sheet does not open from a swipe up that begins in its (hidden) body.
      swipe(inner, [100, 700], [100, 600]);
      expect(sheet()).toBe("closed");
    });
  }

  it("Free Build: the code drawer closes with a swipe down; tapping tabs still works after small wobbles", async () => {
    setWidth(320, 680);
    await openSandbox("zh-CN");
    expect(sheet()).toBe("closed");
    const codeTab = Array.from(document.querySelectorAll("nav.tabs button")).find((b) => b.textContent === MESSAGES["zh-CN"].tabCode) as HTMLElement;
    expect(codeTab).toBeTruthy();
    pointerSwipe(codeTab, [200, 600], [201, 603]); // a wobbling tap is not a swipe
    fireEvent.click(codeTab);
    expect(sheet()).toBe("open");
    expect(panel().getAttribute("data-tab")).toBe("code");
    touchSwipe(screen.getByTestId("code-panel"), [100, 560], [100, 640]);
    expect(sheet()).toBe("closed");
    // A tap right after the swipe is a tap: nothing is swallowed.
    fireEvent.click(codeTab);
    expect(sheet()).toBe("open");
    // Code scrolled inside its own box scrolls back first; only from its top does the swipe close the sheet.
    const box = screen.getByTestId("code-box");
    box.scrollTop = 60;
    touchSwipe(box.querySelector(".code-text")!, [100, 560], [100, 660]);
    expect(sheet()).toBe("open");
    box.scrollTop = 0;
    // A mouse drag (a narrow desktop window, selecting text) never moves the sheet.
    const m = { pointerId: 3, pointerType: "mouse", isPrimary: true, button: 0 };
    fireEvent.pointerDown(box, { ...m, clientX: 100, clientY: 560 });
    fireEvent.pointerUp(box, { ...m, clientX: 100, clientY: 660 });
    expect(sheet()).toBe("open");
    // A select is exempt.
    const select = panel().querySelector("select")!;
    expect(select).toBeTruthy();
    touchSwipe(select, [100, 560], [100, 660]);
    expect(sheet()).toBe("open");
    // The toggle keeps its label and state.
    const toggle = document.querySelector(".sheet-toggle")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.querySelector("svg")).not.toBeNull();
    fireEvent.click(toggle);
    expect(sheet()).toBe("closed");
  });

  it("desktop: no handle, and swipes never touch the side panel", async () => {
    setWidth(1280, 800);
    await openSandbox();
    expect(screen.queryByTestId("sheet-handle")).toBeNull();
    const before = sheet();
    pointerSwipe(panel(), [1000, 200], [1000, 400]);
    touchSwipe(panel(), [1000, 200], [1000, 400]);
    expect(sheet()).toBe(before);
  });

  it("the handle is labelled in all four languages", () => {
    for (const l of LOCALES) {
      expect(MESSAGES[l].sheetHandleOpen.length).toBeGreaterThan(0);
      expect(MESSAGES[l].sheetHandleClose).not.toBe(MESSAGES[l].sheetHandleOpen);
    }
  });
});

describe("Phase 2.6 C: the beginner guide stands out", () => {
  it("names itself in the chip in four languages", () => {
    expect(MESSAGES["zh-CN"].guideProgress(1, 3)).toBe("✦ 新手 1/3");
    expect(MESSAGES.en.guideProgress(1, 3)).toBe("✦ Guide 1/3");
    expect(MESSAGES["zh-HK"].guideProgress(2, 3)).toBe("✦ 新手 2/3");
    expect(MESSAGES.ca.guideProgress(3, 3)).toBe("✦ Guia 3/3");
  });

  it("three steps, then the done state; attributes follow", async () => {
    const s = await openSandbox("en");
    expect(guide().getAttribute("data-step")).toBe("1");
    expect(guide().getAttribute("data-done")).toBe("false");
    expect(screen.getByTestId("sandbox-guide-progress").textContent).toBe("✦ Guide 1/3");
    expect(screen.getByTestId("sandbox-guide-progress").querySelector(".guide-dot")).not.toBeNull();
    expect(screen.getByTestId("sandbox-guide-step-1").getAttribute("data-current")).toBe("true");

    const r = s.room3d("f1-cafe")!;
    const c: [number, number] = [r.x + r.width / 2, r.y + r.depth / 2];
    down(...c, "mouse"); up(...c, "mouse");
    down(...c, "mouse"); move(c[0] + 0.5, c[1] + 0.5, "mouse"); up(c[0] + 0.5, c[1] + 0.5, "mouse");
    expect(guide().getAttribute("data-step")).toBe("2");
    expect(screen.getByTestId("sandbox-guide-progress").textContent).toBe("✦ Guide 2/3");
    expect(screen.getByTestId("sandbox-guide-step-1").getAttribute("data-done")).toBe("true");

    newFloor();
    tool("draw");
    down(1, 1); move(5, 4); up(5, 4); // drawn with a finger
    expect(guide().getAttribute("data-step")).toBe("3");
    fireEvent.click(screen.getByTestId("sandbox-guide-show-code"));
    expect(guide().getAttribute("data-step")).toBe("done");
    expect(guide().getAttribute("data-done")).toBe("true");
    expect(screen.getByTestId("sandbox-guide-progress").textContent).toBe("✦ Guide 3/3");
    for (const n of [1, 2, 3]) expect(screen.getByTestId(`sandbox-guide-step-${n}`).getAttribute("data-done")).toBe("true");

    fireEvent.click(screen.getByTestId("sandbox-guide-collapse"));
    expect(screen.getByTestId("sandbox-guide-reopen").textContent).toBe("✦ Guide");
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it("Watch Demo has no guide", async () => {
    await openApp();
    expect(screen.queryByTestId("sandbox-guide")).toBeNull();
    expect(screen.queryByTestId("sandbox-guide-reopen")).toBeNull();
  });
});

describe("Phase 2.6 D: x-ray walls", () => {
  it("off in Watch Demo, on by default in Free Build, toggles, and goes off again back in Watch Demo", async () => {
    const s = await openApp("zh-CN");
    expect(screen.queryByTestId("xray-toggle")).toBeNull();
    expect(s.xray.includes(true)).toBe(false); // the view was never asked for x-ray in Watch Demo

    fireEvent.click(screen.getByTestId("mode-btn-sandbox"));
    const toggle = () => screen.getByTestId("xray-toggle");
    expect(toggle().textContent).toBe("透视");
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(s.xray.at(-1)).toBe(true);

    fireEvent.click(toggle());
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    expect(s.xray.at(-1)).toBe(false);
    fireEvent.click(toggle());
    expect(s.xray.at(-1)).toBe(true);

    fireEvent.click(screen.getByTestId("mode-btn-replay"));
    expect(screen.queryByTestId("xray-toggle")).toBeNull();
    expect(s.xray.at(-1)).toBe(false);

    // Coming back, the user's last choice is still on.
    fireEvent.click(screen.getByTestId("mode-btn-sandbox"));
    expect(s.xray.at(-1)).toBe(true);
  });

  it("the button is labelled in four languages and a view without the method is simply left alone", async () => {
    expect(LOCALES.map((l) => MESSAGES[l].xrayLabel)).toEqual(["X-Ray", "透视", "透視", "Raigs X"]);
    await openSandbox("ca", false);
    const toggle = screen.getByTestId("xray-toggle");
    expect(toggle.textContent).toBe("Raigs X");
    act(() => { fireEvent.click(toggle); });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    // The style switch is still there next to it.
    expect(screen.getByTestId("style-switch")).toBeTruthy();
  });
});

describe("Phase 2.6: the guide chip keeps its text when split for narrow phones", () => {
  it("label + count read exactly as the message", async () => {
    await openSandbox("ca");
    const chip = screen.getByTestId("sandbox-guide-progress");
    expect(chip.textContent).toBe("✦ Guia 1/3");
    expect(chip.querySelector(".guide-chip-label")!.textContent).toBe("✦ Guia ");
  });
});
