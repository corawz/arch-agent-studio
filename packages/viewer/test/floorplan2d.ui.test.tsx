// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { App } from "../src/app/App.js";
import type { ReplayEntry, ReplayLoader } from "../src/app/sources.js";
import type { ViewFactory, ViewLike } from "../src/components/Viewport.js";
import { planViewportFor } from "../src/components/FloorPlan2D.js";
import type { LiveDeps, SocketLike } from "../src/model/liveClient.js";
import { planToPixel } from "../src/model/floorplan2d.js";
import type { RoomBox, SceneModel } from "../src/model/sceneModel.js";
import { sampleSession } from "./helpers.js";

/** Phase 2.5: the rarely used plan tools live in the "More" row; open it before using one of them. */
function openMore(): void {
  if (!screen.queryByTestId("plan-more-menu")) fireEvent.click(screen.getByTestId("plan-more-toggle"));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  setWidth(1024);
});

/** Stand-in for the WebGL view: keeps the scene models the app asked the 3D view to draw. */
function fakeView() {
  const models: (SceneModel | null)[] = [];
  const createView: ViewFactory = () => {
    const v: ViewLike = {
      setModel: (m) => { models.push(m); },
      setSelected: () => {}, setStyle: () => {}, setAriaLabel: () => {}, resetCamera: () => {}, focus: () => {}, dispose: () => {},
    };
    return v;
  };
  return { models, createView };
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHIPPED = path.join(HERE, "../replay-public/replays");
const shipped: ReplayLoader = {
  catalog: async () => (JSON.parse(readFileSync(path.join(SHIPPED, "index.json"), "utf8")) as { replays: ReplayEntry[] }).replays,
  load: async (e) => JSON.parse(readFileSync(path.join(SHIPPED, e.file), "utf8")),
};

function setWidth(width: number) {
  (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport({ width, height: 844 });
}

/** Open the app in the Free Build sandbox (the preset: 16 x 12 m, two fully tiled floors). */
async function openSandbox() {
  const v = fakeView();
  render(<App mode="replay" replayLoader={shipped} createView={v.createView} />);
  await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9"));
  fireEvent.click(screen.getByTestId("mode-btn-sandbox"));
  /** Rooms of the model the 3D view is showing now. */
  const rooms3d = (): RoomBox[] => v.models.at(-1)?.rooms ?? [];
  const room3d = (id: string) => rooms3d().find((r) => r.roomId === id);
  return { ...v, rooms3d, room3d };
}

// The plan has no layout in happy-dom, so it draws at its fallback size; the same viewport maps metres to pointer pixels.
const VP = planViewportFor({ width: 16, depth: 12 });
const at = (x: number, y: number) => {
  const p = planToPixel(VP, { x, y });
  return { clientX: p.px, clientY: p.py, pointerId: 1, button: 0, pointerType: "mouse" };
};
const svg = () => screen.getByTestId("plan-svg");
function drag(from: [number, number], to: [number, number], midway?: () => void) {
  fireEvent.pointerDown(svg(), at(...from));
  fireEvent.pointerMove(svg(), at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2));
  fireEvent.pointerMove(svg(), at(...to));
  midway?.();
  fireEvent.pointerUp(svg(), at(...to));
}
const tap = (x: number, y: number) => drag([x, y], [x, y]);
const tool = (name: "select" | "draw" | "door" | "window") => fireEvent.click(screen.getByTestId(`plan-tool-${name}`));
const traceSteps = () => document.querySelectorAll("ol.steps li").length;
const pane2d = () => document.querySelector(".stage-pane-2d") as HTMLElement;
const app = () => document.querySelector(".app") as HTMLElement;
const planRoomIds = () => Array.from(document.querySelectorAll("[data-testid^='plan-room-']")).map((el) => el.getAttribute("data-testid")!.slice("plan-room-".length));
const geometry = (r: RoomBox | undefined) => r && { x: r.x, y: r.y, width: r.width, depth: r.depth };

/** A new empty floor to draw on (level 2), with one room drawn at (1, 1) 4 x 3 m. */
async function openWithDrawnRoom() {
  const s = await openSandbox();
  openMore();
  fireEvent.click(screen.getByTestId("plan-add-floor"));
  tool("draw");
  drag([1, 1], [5, 4]);
  const id = planRoomIds()[0]!;
  tool("select");
  return { ...s, id };
}

describe("WP2: 2D floor plan in the sandbox", () => {
  it("1. draws the plan: rooms, doors and windows, rulers, and errors in red exactly where 3D shows them", async () => {
    const { rooms3d } = await openSandbox();
    expect(screen.getByTestId("floorplan-2d")).toBeTruthy();
    expect(svg().getAttribute("data-floor")).toBe("0");
    expect(planRoomIds().sort()).toEqual(["f1-cafe", "f1-corridor", "f1-kitchen", "f1-lobby", "f1-wc"]);
    expect(screen.getByTestId("plan-room-f1-cafe").textContent).toContain("11×7 m · 77 m²");
    expect(screen.getByTestId("plan-opening-f1-lobby-s-door").getAttribute("data-kind")).toBe("door");
    expect(screen.getByTestId("plan-opening-f1-cafe-e-win").getAttribute("data-kind")).toBe("window");
    expect(screen.getByTestId("plan-ruler-width").textContent).toBe("16 m");
    expect(screen.getByTestId("plan-ruler-depth").textContent).toBe("12 m");
    expect(document.querySelectorAll(".plan-room.is-error")).toHaveLength(0);

    fireEvent.click(screen.getByTestId("trigger-overlap"));
    const red2d = Array.from(document.querySelectorAll("[data-testid^='plan-room-'][data-error='true']")).map((el) => el.getAttribute("data-testid")!.slice("plan-room-".length)).sort();
    const red3d = rooms3d().filter((r) => r.error && r.floorLevel === 0).map((r) => r.roomId).sort();
    expect(red2d.length).toBeGreaterThan(0);
    expect(red2d).toEqual(red3d);

    fireEvent.click(screen.getByTestId("trigger-opening"));
    expect(document.querySelectorAll(".plan-opening.is-error").length).toBeGreaterThan(0);
  });

  it("2. dragging a box draws a room: it is in the session, selected, and in the 3D model at once", async () => {
    const { rooms3d, room3d } = await openSandbox();
    openMore();
    fireEvent.click(screen.getByTestId("plan-add-floor"));
    expect(planRoomIds()).toEqual([]);
    tool("draw");
    fireEvent.change(screen.getByTestId("plan-draw-type"), { target: { value: "meeting" } });

    // An accidental tap (under 0.2 m) draws nothing.
    drag([8, 8], [8.1, 8.1]);
    expect(planRoomIds()).toEqual([]);
    const stepsBefore = traceSteps();

    drag([0.1, 0.9], [5.05, 4.1], () => {
      // Still dragging: a preview with its size and the alignment guide, and nothing committed yet.
      expect(screen.getByTestId("plan-draw-preview")).toBeTruthy();
      expect(screen.getByTestId("plan-size-tip").textContent).toBe("5 × 3 m");
      expect(screen.getAllByTestId("plan-guide").length).toBeGreaterThan(0); // snapped to the west edge of the site
      expect(planRoomIds()).toEqual([]);
    });
    expect(planRoomIds()).toHaveLength(1);
    const id = planRoomIds()[0]!;
    const made = room3d(id)!;
    expect(made.floorLevel).toBe(2);
    expect(made.type).toBe("meeting");
    expect(geometry(made)).toEqual({ x: 0, y: 1, width: 5, depth: 3 }); // snapped to the 0.25 m grid and the site edge
    expect(screen.getByTestId(`plan-room-${id}`).getAttribute("data-selected")).toBe("true");
    expect(rooms3d().some((r) => r.roomId === id)).toBe(true);
    expect(screen.queryByTestId("plan-draw-preview")).toBeNull();
    // One drag is one step in the trace, not one per pointer move.
    expect(traceSteps()).toBe(stepsBefore + 1);
  });

  it("3. select, move, resize, rotate and delete all write to the same model", async () => {
    const { room3d, id } = await openWithDrawnRoom();
    expect(geometry(room3d(id))).toEqual({ x: 1, y: 1, width: 4, depth: 3 });

    // Tapping empty space clears the selection; tapping the room selects it and shows 8 handles.
    tap(12, 10);
    expect(screen.getByTestId(`plan-room-${id}`).getAttribute("data-selected")).toBe("false");
    expect((screen.getByTestId("plan-rotate-cw") as HTMLButtonElement).disabled).toBe(true);
    tap(3, 2.5);
    expect(screen.getByTestId(`plan-room-${id}`).getAttribute("data-selected")).toBe("true");
    expect(document.querySelectorAll(".plan-handle")).toHaveLength(8);

    drag([3, 2.5], [5, 3.5]); // move by (+2, +1)
    expect(geometry(room3d(id))).toEqual({ x: 3, y: 2, width: 4, depth: 3 });

    drag([7, 3.5], [9, 3.5]); // the east handle, 2 m to the east
    expect(geometry(room3d(id))).toEqual({ x: 3, y: 2, width: 6, depth: 3 });
    drag([3, 5], [2, 6]); // the north-west handle
    expect(geometry(room3d(id))).toEqual({ x: 2, y: 2, width: 7, depth: 4 });

    fireEvent.click(screen.getByTestId("plan-rotate-cw"));
    const turned = geometry(room3d(id))!;
    expect([turned.width, turned.depth]).toEqual([4, 7]);
    openMore();
    fireEvent.click(screen.getByTestId("plan-rotate-ccw"));
    expect(geometry(room3d(id))).toEqual({ x: 2, y: 2, width: 7, depth: 4 });

    fireEvent.click(screen.getByTestId("plan-delete"));
    expect(planRoomIds()).toEqual([]);
    expect(room3d(id)).toBeUndefined();
  });

  it("4. doors and windows: place by tapping a wall, slide along the wall, delete", async () => {
    const { room3d } = await openSandbox();
    const kitchenOpenings = () => room3d("f1-kitchen")!.openings.map((o) => o.id);
    expect(kitchenOpenings()).toEqual(["s-pass"]);

    tool("door");
    tap(8.5, 11.9); // just inside the kitchen's north wall (kitchen: x 5..12, y 7..12)
    expect(kitchenOpenings()).toEqual(["s-pass", "door-1"]);
    const door = screen.getByTestId("plan-opening-f1-kitchen-door-1");
    expect([door.getAttribute("data-kind"), door.getAttribute("data-wall"), door.getAttribute("data-offset")]).toEqual(["door", "north", "3"]);
    expect(screen.getByTestId("plan-room-f1-kitchen").getAttribute("data-selected")).toBe("true");

    // A second door on the same spot is moved to free wall instead of overlapping.
    tap(8.5, 11.9);
    const second = screen.getByTestId("plan-opening-f1-kitchen-door-2");
    const o1 = Number(door.getAttribute("data-offset")), o2 = Number(second.getAttribute("data-offset"));
    expect(Math.abs(o2 - o1)).toBeGreaterThan(0.89); // a door is 0.9 m wide: the two do not overlap

    tool("window");
    tap(15.9, 9.5); // the WC's east wall (WC: x 12..16, y 7..12)
    const win = screen.getByTestId("plan-opening-f1-wc-window-1");
    expect([win.getAttribute("data-kind"), win.getAttribute("data-wall")]).toEqual(["window", "east"]);

    // The window just placed is selected: its own delete button removes it and keeps the room (Phase 2.8).
    fireEvent.click(screen.getByTestId("plan-delete-opening"));
    expect(screen.queryByTestId("plan-opening-f1-wc-window-1")).toBeNull();
    expect(room3d("f1-wc")).toBeTruthy();

    // Slide the first door along its wall with the select tool.
    tool("select");
    tap(8.5, 9.5);
    // The door sits under the north resize handle of the selected room: a drag there resizes nothing
    // (no movement), a tap selects the door, and then a drag slides the door.
    tap(8.45, 12);
    expect(document.querySelector(".plan-opening.is-selected")?.getAttribute("data-testid")).toBe("plan-opening-f1-kitchen-door-1");
    const far = o2 > o1 ? 6.2 : 10.8; // away from the second door
    drag([8.45, 12], [far, 12]);
    expect(screen.getByTestId("plan-opening-f1-kitchen-door-1").getAttribute("data-wall")).toBe("north");
    const slid = Number(screen.getByTestId("plan-opening-f1-kitchen-door-1").getAttribute("data-offset"));
    expect(o2 > o1 ? slid < 3 : slid > 3).toBe(true);
    expect(geometry(room3d("f1-kitchen"))).toEqual({ x: 5, y: 7, width: 7, depth: 5 }); // the room itself did not change
    expect(kitchenOpenings()).toContain("door-1");
    expect(screen.getByTestId("validation-badge").textContent).toContain("Valid");
  });

  it("4b. tapping where there is no wall places nothing and says why", async () => {
    await openSandbox();
    openMore();
    fireEvent.click(screen.getByTestId("plan-add-floor")); // an empty floor
    const steps = traceSteps();
    tool("door");
    tap(8, 6);
    expect(screen.getByTestId("plan-hint").textContent).toBe("Tap on or right next to a room wall.");
    expect(traceSteps()).toBe(steps);
  });

  it("5. undo and redo restore the building, share one history with the side panel, and answer to the keyboard", async () => {
    const { room3d, rooms3d, id } = await openWithDrawnRoom();
    const undo = () => screen.getByTestId("plan-undo") as HTMLButtonElement;
    const redo = () => screen.getByTestId("plan-redo") as HTMLButtonElement;
    const snapshot = () => JSON.stringify(rooms3d().map((r) => [r.floorLevel, r.roomId, r.x, r.y, r.width, r.depth, r.openings.map((o) => o.id)]));
    expect(redo().disabled).toBe(true);
    expect(app().getAttribute("data-rebuild-steps")).toBe("0");

    tap(3, 2.5);
    const drawn = snapshot();
    drag([3, 2.5], [5, 3.5]);
    const moved = snapshot();
    expect(moved).not.toBe(drawn);

    fireEvent.click(undo());
    expect(snapshot()).toBe(drawn);
    expect(geometry(room3d(id))).toEqual({ x: 1, y: 1, width: 4, depth: 3 });
    // D-012 (2): the session was rebuilt from a snapshot, and the app says how much of the trace is that rebuild.
    expect(Number(app().getAttribute("data-rebuild-steps"))).toBeGreaterThan(0);
    fireEvent.click(redo());
    expect(snapshot()).toBe(moved);
    expect(redo().disabled).toBe(true);

    // Undo past the drawing and the new floor, back to the preset; then nothing more to undo.
    fireEvent.click(undo());
    fireEvent.click(undo());
    expect(room3d(id)).toBeUndefined();
    fireEvent.click(undo());
    expect(undo().disabled).toBe(true);
    expect((screen.getByTestId("plan-floor") as HTMLSelectElement).options).toHaveLength(2);

    // An edit made in the side panel goes into the same history.
    fireEvent.click(screen.getByTestId("trigger-overlap"));
    expect(redo().disabled).toBe(true); // a new edit drops the redo branch
    expect(screen.getByTestId("validation-badge").textContent).toMatch(/✕ \d+ error/);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(screen.getByTestId("validation-badge").textContent).toContain("Valid");
    fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    expect(screen.getByTestId("validation-badge").textContent).toMatch(/✕ \d+ error/);
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    expect(screen.getByTestId("validation-badge").textContent).toContain("Valid");
    fireEvent.keyDown(window, { key: "Z", metaKey: true, shiftKey: true });
    expect(screen.getByTestId("validation-badge").textContent).toMatch(/✕ \d+ error/);

    // While typing in a form control the shortcut is left to the control.
    const input = screen.getByTestId("add-room-form").querySelector("input")!;
    fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    expect(screen.getByTestId("validation-badge").textContent).toMatch(/✕ \d+ error/);

    // The rule-engine repair is one more undoable edit.
    fireEvent.click(screen.getByTestId("auto-repair-btn"));
    expect(screen.getByTestId("validation-badge").textContent).toContain("Valid");
    fireEvent.click(undo());
    expect(screen.getByTestId("validation-badge").textContent).toMatch(/✕ \d+ error/);

    // Resetting to the preset (or importing a replay) starts a fresh history.
    fireEvent.click(screen.getByTestId("sandbox-reset-btn"));
    expect(undo().disabled).toBe(true);
    expect(redo().disabled).toBe(true);
    expect(app().getAttribute("data-rebuild-steps")).toBe("0");
    fireEvent.click(screen.getByTestId("trigger-overlap"));
    fireEvent.click(screen.getByTestId("sandbox-import-btn"));
    expect(undo().disabled).toBe(true);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sydney Corner Café & Bookshop");
  });

  it("6. adds a floor on top and switches the floor being edited, with 3D following", async () => {
    const { rooms3d } = await openSandbox();
    const floorSelect = () => screen.getByTestId("plan-floor") as HTMLSelectElement;
    expect(Array.from(floorSelect().options).map((o) => o.textContent)).toEqual(["1F Café", "2F Studio"]);
    expect(floorSelect().value).toBe("0");
    expect(new Set(rooms3d().map((r) => r.floorLevel))).toEqual(new Set([0, 1])); // all floors in 3D to begin with

    openMore();
    fireEvent.click(screen.getByTestId("plan-add-floor"));
    expect(Array.from(floorSelect().options).map((o) => o.textContent)).toEqual(["1F Café", "2F Studio", "Floor 3"]);
    expect(floorSelect().value).toBe("2");
    expect(svg().getAttribute("data-floor")).toBe("2");
    expect(planRoomIds()).toEqual([]);

    fireEvent.change(floorSelect(), { target: { value: "1" } });
    expect(svg().getAttribute("data-floor")).toBe("1");
    expect(planRoomIds().sort()).toEqual(["f2-corridor", "f2-lounge", "f2-studio"]);
    expect(new Set(rooms3d().map((r) => r.floorLevel))).toEqual(new Set([1])); // 3D shows the floor being edited

    // An edit on that floor lands on that floor.
    tool("select");
    tap(3, 3);
    fireEvent.click(screen.getByTestId("plan-delete"));
    expect(planRoomIds().sort()).toEqual(["f2-corridor", "f2-studio"]);
    fireEvent.change(floorSelect(), { target: { value: "0" } });
    expect(planRoomIds()).toHaveLength(5);
  });

  it("7. the view switch: split by default on a wide screen, 2D or 3D alone, and no split on a phone", async () => {
    await openSandbox();
    const pane3d = () => document.querySelector(".stage-pane-3d") as HTMLElement;
    expect(app().getAttribute("data-stage-view")).toBe("split");
    expect(screen.getByTestId("stage-view-split").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("floorplan-2d")).toBeTruthy();
    expect(pane3d().hidden).toBe(false);

    fireEvent.click(screen.getByTestId("stage-view-3d"));
    expect(pane2d().hidden).toBe(true); // hidden, not unmounted
    expect(pane3d().hidden).toBe(false);

    fireEvent.click(screen.getByTestId("stage-view-2d"));
    expect(screen.getByTestId("floorplan-2d")).toBeTruthy();
    expect(pane3d().hidden).toBe(true);
    expect(screen.getByTestId("viewport")).toBeTruthy(); // the 3D view stays mounted, only hidden

    // Back in the demo workspace there is no editor and the 3D view is shown again.
    fireEvent.click(screen.getByTestId("mode-btn-replay"));
    expect(screen.queryByTestId("stage-view-switch")).toBeNull();
    expect(screen.queryByTestId("floorplan-2d")).toBeNull();
    expect(pane3d().hidden).toBe(false);
  });

  it("7b. on a phone-width screen: one view at a time, 2D first, no split button", async () => {
    setWidth(390);
    await openSandbox();
    expect(screen.queryByTestId("stage-view-split")).toBeNull();
    expect(app().getAttribute("data-stage-view")).toBe("2d");
    expect(screen.getByTestId("floorplan-2d")).toBeTruthy();
    fireEvent.click(screen.getByTestId("stage-view-3d"));
    expect(pane2d().hidden).toBe(true); // hidden, not unmounted
    expect((document.querySelector(".stage-pane-3d") as HTMLElement).hidden).toBe(false);
  });

  it("8. red lines: nothing is stored while editing, and the plan speaks the chosen language", async () => {
    window.history.replaceState(null, "", "/?lang=zh-HK");
    await openSandbox();
    openMore();
    fireEvent.click(screen.getByTestId("plan-add-floor"));
    tool("draw");
    drag([1, 1], [5, 4]);
    fireEvent.click(screen.getByTestId("plan-undo"));
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
    expect(screen.getByTestId("stage-view-split").textContent).toBe("分屏 2D/3D");
    expect(screen.getByTestId("plan-tool-draw").textContent).toBe("畫房間");
    expect(screen.getByTestId("plan-undo").getAttribute("aria-label")).toBe("撤銷");
  });
});

describe("WP2 red line: live mode stays read-only", () => {
  it("renders no 2D editor, no view switch and no edit controls, and stores nothing", async () => {
    const session = sampleSession();
    const sockets: SocketLike[] = [];
    const deps: LiveDeps = {
      pageUrl: "http://127.0.0.1:4747/",
      fetch: async () => ({ status: 200, ok: true, json: async () => JSON.parse(JSON.stringify(session.exportTrace())) }),
      openSocket: () => { const s = { onopen: null, onmessage: null, onclose: null, onerror: null, close() {} } as SocketLike; sockets.push(s); return s; },
      setTimeout: () => 0, clearTimeout: () => {},
    };
    const v = fakeView();
    render(<App mode="live" liveDeps={deps} createView={v.createView} />);
    await waitFor(() => expect(sockets).toHaveLength(1));
    act(() => { sockets[0]!.onopen?.({}); sockets[0]!.onmessage?.({ data: JSON.stringify({ type: "hello", stepCount: session.trace.length }) }); });
    await waitFor(() => expect(v.models.at(-1)?.rooms.length ?? 0).toBeGreaterThan(0));

    expect(screen.queryByTestId("floorplan-2d")).toBeNull();
    expect(screen.queryByTestId("stage-view-switch")).toBeNull();
    expect(screen.queryByTestId("sandbox-panel")).toBeNull();
    expect(screen.queryByTestId("plan-undo")).toBeNull();
    expect(app().hasAttribute("data-stage-view")).toBe(false);
    expect((document.querySelector(".stage-pane-3d") as HTMLElement).hidden).toBe(false);
    // The undo shortcut does nothing here.
    const shown = v.models.length;
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(v.models.length).toBe(shown);
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });
});

describe("WP2: review regressions", () => {
  it("rotating a room with a door writes position, size and openings, and turning back restores it exactly", async () => {
    const { room3d } = await openSandbox();
    const lobby = () => { const r = room3d("f1-lobby")!; return { ...geometry(r), openings: r.openings.map((o) => [o.id, o.wall, o.center, o.size]) }; };
    const before = lobby();
    expect(before.openings.find((o) => o[0] === "s-door")?.[1]).toBe("south");
    tap(2.5, 3);
    fireEvent.click(screen.getByTestId("plan-rotate-cw"));
    const turned = lobby();
    expect([turned.x, turned.y, turned.width, turned.depth]).toEqual([-0.5, 0.5, 6, 5]); // same centre, sides swapped
    expect(turned.openings.find((o) => o[0] === "s-door")?.[1]).toBe("west"); // the door turns with its wall
    expect(screen.getByTestId("plan-opening-f1-lobby-s-door").getAttribute("data-wall")).toBe("west");
    openMore();
    fireEvent.click(screen.getByTestId("plan-rotate-ccw"));
    expect(lobby()).toEqual(before);
  });

  it("Ctrl+Shift+Z redoes; Delete removes the selected room, but not while a toolbar select has the keys", async () => {
    const { room3d } = await openSandbox();
    tap(14, 9.5); // the WC
    expect(screen.getByTestId("plan-room-f1-wc").getAttribute("data-selected")).toBe("true");
    openMore();
    fireEvent.keyDown(screen.getByTestId("plan-snap"), { key: "Backspace" });
    fireEvent.keyDown(screen.getByTestId("plan-floor"), { key: "Delete" });
    expect(room3d("f1-wc")).toBeTruthy();
    fireEvent.keyDown(svg(), { key: "Delete" });
    expect(room3d("f1-wc")).toBeUndefined();
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(room3d("f1-wc")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Z", ctrlKey: true, shiftKey: true });
    expect(room3d("f1-wc")).toBeUndefined();
  });

  it("the tool, snap step and zoom survive a look at the 3D view", async () => {
    await openSandbox();
    tool("window");
    openMore();
    fireEvent.change(screen.getByTestId("plan-snap"), { target: { value: "0.5" } });
    openMore();
    fireEvent.click(screen.getByTestId("plan-zoom-in"));
    fireEvent.click(screen.getByTestId("stage-view-3d"));
    fireEvent.click(screen.getByTestId("stage-view-2d"));
    expect(screen.getByTestId("floorplan-2d").getAttribute("data-tool")).toBe("window");
    openMore();
    expect((screen.getByTestId("plan-snap") as HTMLSelectElement).value).toBe("0.5");
    openMore();
    expect((screen.getByTestId("plan-zoom-out") as HTMLButtonElement).disabled).toBe(false);
    openMore();
    fireEvent.click(screen.getByTestId("plan-fit"));
    openMore();
    expect((screen.getByTestId("plan-zoom-out") as HTMLButtonElement).disabled).toBe(true);
  });

  it("snap step: 0.5 m rounds a drawn room to half metres, off keeps the raw size", async () => {
    const { room3d } = await openSandbox();
    openMore();
    fireEvent.click(screen.getByTestId("plan-add-floor"));
    tool("draw");
    openMore();
    fireEvent.change(screen.getByTestId("plan-snap"), { target: { value: "0.5" } });
    drag([2.1, 2.2], [5.2, 4.9]);
    expect(geometry(room3d(planRoomIds()[0]!))).toEqual({ x: 2, y: 2, width: 3, depth: 3 });
    openMore();
    fireEvent.change(screen.getByTestId("plan-snap"), { target: { value: "0" } });
    tool("draw"); // Phase 2.7: a finished room switches back to "Move"
    drag([8, 2], [10.3, 3.1]);
    const free = room3d(planRoomIds().find((id) => room3d(id)!.x > 7)!)!;
    expect(free.width).not.toBe(Math.round(free.width * 2) / 2);
    expect(free.width).toBeCloseTo(2.3, 1);
  });

  it("with an earlier step on screen, the first press goes back to the current model instead of editing the old one", async () => {
    const { room3d } = await openSandbox();
    tool("door");
    tap(8.5, 11.9); // a new door on the kitchen's north wall
    tool("select");
    const stepButtons = document.querySelectorAll<HTMLButtonElement>("ol.steps li button");
    fireEvent.click(stepButtons[stepButtons.length - 2]!); // one step back: the plan shows the kitchen before the door
    expect(screen.queryByTestId("plan-opening-f1-kitchen-door-1")).toBeNull();
    const steps = traceSteps();
    drag([8.5, 9.5], [8.5, 9]); // would move the kitchen
    expect(traceSteps()).toBe(steps); // nothing was edited
    expect(screen.getByTestId("plan-opening-f1-kitchen-door-1")).toBeTruthy(); // the current model is back on screen
    expect(screen.getByTestId("plan-hint").textContent).toContain("Back to the current model");
    expect(room3d("f1-kitchen")!.openings.map((o) => o.id)).toContain("door-1");
  });

  it("on a phone, entering Free Build keeps the bottom sheet closed so the plan has the stage; on a wide screen the side panel is open", async () => {
    setWidth(320);
    await openSandbox();
    expect(app().getAttribute("data-sheet")).toBe("closed");
    expect(screen.getByTestId("floorplan-2d")).toBeTruthy();
    // The sheet toggle still opens the forms.
    fireEvent.click(document.querySelector(".sheet-toggle") as HTMLElement);
    expect(app().getAttribute("data-sheet")).toBe("open");
    expect(screen.getByTestId("sandbox-panel")).toBeTruthy();
    cleanup();
    setWidth(1024);
    await openSandbox();
    expect(app().getAttribute("data-sheet")).toBe("open");
  });

  it("the rulers carry metre ticks along the site edges", async () => {
    await openSandbox();
    const labels = Array.from(screen.getByTestId("plan-ruler-ticks").querySelectorAll("text")).map((el) => el.textContent);
    expect(labels).toContain("0");
    expect(labels).toContain("16");
    expect(labels).toContain("12");
  });
});
