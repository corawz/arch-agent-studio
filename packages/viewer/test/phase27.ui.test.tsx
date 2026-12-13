// @vitest-environment happy-dom
// Phase 2.7: two-row toolbar with nothing scrolled out of sight, a visible room type with its colour dot,
// back to "Move" after a room is drawn (with a "repeat" switch), a titled floor picker, plain-language auto-align.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ROOM_COLORS } from "@arch-agent-studio/core";
import { App } from "../src/app/App.js";
import type { ReplayEntry, ReplayLoader } from "../src/app/sources.js";
import type { ViewFactory, ViewLike } from "../src/components/Viewport.js";
import { FloorPlan2D, MIN_DRAW_SIZE, planViewportFor } from "../src/components/FloorPlan2D.js";
import { I18nProvider } from "../src/i18n/context.js";
import type { Building, ValidationReport } from "@arch-agent-studio/core";
import { LOCALES, MESSAGES } from "../src/i18n/messages.js";
import { planToPixel } from "../src/model/floorplan2d.js";
import type { RoomBox, SceneModel } from "../src/model/sceneModel.js";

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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHIPPED = path.join(HERE, "../replay-public/replays");
const shipped: ReplayLoader = {
  catalog: async () => (JSON.parse(readFileSync(path.join(SHIPPED, "index.json"), "utf8")) as { replays: ReplayEntry[] }).replays,
  load: async (e) => JSON.parse(readFileSync(path.join(SHIPPED, e.file), "utf8")),
};

async function openSandbox(lang?: string) {
  if (lang) window.history.replaceState(null, "", `/?lang=${lang}`);
  const models: (SceneModel | null)[] = [];
  const createView: ViewFactory = () => {
    const v: ViewLike = {
      setModel: (m) => { models.push(m); },
      setSelected: () => {}, setStyle: () => {}, setAriaLabel: () => {}, resetCamera: () => {}, focus: () => {}, dispose: () => {}, setEditMode: () => {},
    };
    return v;
  };
  render(<App mode="replay" replayLoader={shipped} createView={createView} />);
  await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9"));
  fireEvent.click(screen.getByTestId("mode-btn-sandbox"));
  const room3d = (id: string): RoomBox | undefined => (models.at(-1)?.rooms ?? []).find((r) => r.roomId === id);
  return { room3d };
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
const currentTool = () => screen.getByTestId("floorplan-2d").getAttribute("data-tool");
const planRoomIds = () => Array.from(document.querySelectorAll("[data-testid^='plan-room-']")).map((el) => el.getAttribute("data-testid")!.slice("plan-room-".length));
const openMore = () => fireEvent.click(screen.getByTestId("plan-more-toggle"));
const handles = () => document.querySelectorAll("[data-testid^='plan-handle-']").length;
const bar = () => document.querySelector(".plan-toolbar") as HTMLElement;
const sub = () => screen.getByTestId("plan-subbar");
/** A new empty floor to draw on. */
function emptyFloor() { openMore(); fireEvent.click(screen.getByTestId("plan-add-floor")); }

describe("Phase 2.7 A: two rows, nothing hidden behind a sideways scroll", () => {
  it("the main row holds exactly the seven everyday tools; floor and context sit in the row below", async () => {
    await openSandbox("zh-CN");
    const ids = Array.from(bar().querySelectorAll("button, select")).map((el) => el.getAttribute("data-testid"));
    expect(ids).toEqual(["plan-tool-select", "plan-tool-draw", "plan-tool-door", "plan-tool-window", "plan-undo", "plan-redo", "plan-more-toggle"]);
    expect(Array.from(sub().querySelectorAll("button, select")).map((el) => el.getAttribute("data-testid"))).toEqual(["plan-floor", "plan-rotate-cw", "plan-delete"]);
    // No room selected: rotate and delete stay in place, disabled.
    expect((screen.getByTestId("plan-rotate-cw") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("plan-delete") as HTMLButtonElement).disabled).toBe(true);
    // The subbar comes right after the main row, before the canvas.
    expect(bar().nextElementSibling).toBe(sub());
  });

  it("the context follows the tool: room type + repeat while drawing, rotate + delete otherwise", async () => {
    await openSandbox("zh-CN");
    for (const name of ["select", "door", "window"] as const) {
      tool(name);
      expect(screen.queryByTestId("plan-draw-context")).toBeNull();
      expect(sub().querySelector("[data-testid='plan-rotate-cw']")).toBeTruthy();
      expect(sub().querySelector("[data-testid='plan-delete']")).toBeTruthy();
      expect(sub().querySelector("[data-testid='plan-floor']")).toBeTruthy();
    }
    tool("draw");
    const ctx = screen.getByTestId("plan-draw-context");
    expect(sub().contains(ctx)).toBe(true);
    expect(ctx.querySelector("[data-testid='plan-draw-type']")).toBeTruthy();
    expect(ctx.querySelector("[data-testid='plan-draw-continuous']")).toBeTruthy();
    expect(screen.queryByTestId("plan-rotate-cw")).toBeNull();
    expect(screen.queryByTestId("plan-delete")).toBeNull();
    expect(sub().querySelector("[data-testid='plan-floor']")).toBeTruthy(); // the floor never leaves
  });

  it("rotate and delete in the row below still act on the selected room", async () => {
    const s = await openSandbox("zh-CN");
    fireEvent.pointerDown(svg(), at(...centre(s.room3d("f1-cafe")!)));
    fireEvent.pointerUp(svg(), at(...centre(s.room3d("f1-cafe")!)));
    expect((screen.getByTestId("plan-delete") as HTMLButtonElement).disabled).toBe(false);
    const before = s.room3d("f1-cafe")!;
    fireEvent.click(screen.getByTestId("plan-rotate-cw"));
    const after = s.room3d("f1-cafe")!;
    expect([after.width, after.depth]).toEqual([before.depth, before.width]);
    fireEvent.click(screen.getByTestId("plan-delete"));
    expect(s.room3d("f1-cafe")).toBeUndefined();
  });

  it("the stylesheet no longer scrolls the bar sideways or pins More over its neighbours", () => {
    const css = readFileSync(path.join(HERE, "../src/styles.css"), "utf8");
    // Every innermost "selector { body }" block, also the ones inside @media.
    const rules = Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g)).filter((m) => /\.plan-toolbar|\.plan-subbar|\.plan-more-toggle|\.plan-group/.test(m[1]!)).map((m) => m[0]);
    expect(rules.length).toBeGreaterThan(12);
    for (const r of rules) {
      expect(r, r).not.toMatch(/overflow-x:\s*(auto|scroll)/);
      expect(r, r).not.toMatch(/position:\s*sticky/);
      expect(r, r).not.toMatch(/flex-wrap:\s*nowrap/);
    }
  });

  it("long tool names get a short word for phones and keep the full name for screen readers", async () => {
    await openSandbox("ca");
    const draw = screen.getByTestId("plan-tool-draw");
    expect(draw.getAttribute("aria-label")).toBe(MESSAGES.ca.planToolDraw);
    expect(draw.querySelector(".plan-wide")!.textContent).toBe(MESSAGES.ca.planToolDraw);
    expect(draw.querySelector(".plan-narrow")!.textContent).toBe(MESSAGES.ca.planToolDrawShort);
    for (const l of LOCALES) {
      const m = MESSAGES[l];
      for (const [full, short] of [[m.planToolDraw, m.planToolDrawShort], [m.planToolDoor, m.planToolDoorShort], [m.planToolWindow, m.planToolWindowShort]] as const) {
        expect(short.length, `${l} ${short}`).toBeGreaterThan(0);
        expect(short.length, `${l} ${short}`).toBeLessThanOrEqual(Math.min(full.length, 8));
      }
    }
  });
});

const centre = (r: RoomBox): [number, number] => [r.x + r.width / 2, r.y + r.depth / 2];
const rgb = (c: readonly number[]) => `rgb(${c.map((v) => Math.round(v * 255)).join(", ")})`;
const norm = (s: string) => s.replace(/\s+/g, "");

describe("Phase 2.7 B: the room type is visible, titled, and wears its colour", () => {
  it("shows the title and a dot in the colour of the chosen type, live", async () => {
    await openSandbox("zh-CN");
    tool("draw");
    const ctx = screen.getByTestId("plan-draw-context");
    expect(ctx.textContent).toContain("房间类型");
    expect(LOCALES.map((l) => MESSAGES[l].planDrawTypeLabel)).toEqual(LOCALES.map((l) => ({ en: "Room type", "zh-CN": "房间类型", "zh-HK": "房間類型", ca: "Tipus" })[l]));
    expect((ctx.querySelector("label > span:not(.plan-type-swatch)") as HTMLElement).textContent).toBe("房间类型");
    const dot = screen.getByTestId("plan-type-swatch");
    const type = screen.getByTestId("plan-draw-type") as HTMLSelectElement;
    expect(norm(dot.style.background)).toBe(norm(rgb(ROOM_COLORS[type.value as keyof typeof ROOM_COLORS])));
    for (const next of ["meeting", "courtyard", "stair"] as const) {
      fireEvent.change(type, { target: { value: next } });
      expect(norm(screen.getByTestId("plan-type-swatch").style.background)).toBe(norm(rgb(ROOM_COLORS[next])));
    }
    expect(rgb(ROOM_COLORS.meeting)).not.toBe(rgb(ROOM_COLORS.stair));
  });

  it("the drawn room takes the chosen type", async () => {
    const s = await openSandbox("zh-CN");
    emptyFloor();
    tool("draw");
    fireEvent.change(screen.getByTestId("plan-draw-type"), { target: { value: "meeting" } });
    drag([1, 1], [5, 4]);
    expect(s.room3d(planRoomIds()[0]!)!.type).toBe("meeting");
  });
});

describe("Phase 2.7 C: a finished room hands the pointer back to Move", () => {
  it("by default: back to Move, the new room selected with its handles, and the next drag moves it instead of drawing on top", async () => {
    const s = await openSandbox("zh-CN");
    emptyFloor();
    tool("draw");
    expect(screen.getByTestId("plan-draw-continuous").getAttribute("aria-pressed")).toBe("false");
    drag([1, 1], [5, 4]);
    expect(planRoomIds()).toHaveLength(1);
    expect(currentTool()).toBe("select");
    expect(screen.getByTestId("plan-tool-select").getAttribute("aria-pressed")).toBe("true");
    expect(handles()).toBe(8);
    expect((screen.getByTestId("plan-delete") as HTMLButtonElement).disabled).toBe(false);
    const id = planRoomIds()[0]!;
    const before = s.room3d(id)!;
    drag(centre(before), [before.x + before.width / 2 + 2, before.y + before.depth / 2 + 1]);
    expect(planRoomIds()).toHaveLength(1); // moved, not a second room on top
    // A plain tap on it, with a finger this time, only keeps it selected.
    const here = s.room3d(id)!;
    const finger = { ...at(...centre(here)), pointerType: "touch" };
    fireEvent.pointerDown(svg(), finger); fireEvent.pointerUp(svg(), finger);
    expect(planRoomIds()).toHaveLength(1);
    expect(handles()).toBe(8);
    const after = s.room3d(id)!;
    expect([after.x, after.y]).toEqual([before.x + 2, before.y + 1]);
    expect([after.width, after.depth]).toEqual([before.width, before.depth]);
  });

  it("with Repeat on, the tool stays on Draw and rooms keep coming; the switch survives leaving and re-entering Draw", async () => {
    await openSandbox("zh-CN");
    emptyFloor();
    tool("draw");
    fireEvent.click(screen.getByTestId("plan-draw-continuous"));
    expect(screen.getByTestId("plan-draw-continuous").getAttribute("aria-pressed")).toBe("true");
    drag([1, 1], [4, 3]);
    expect(currentTool()).toBe("draw");
    drag([6, 1], [9, 3]);
    expect(currentTool()).toBe("draw");
    expect(planRoomIds()).toHaveLength(2);
    tool("select"); tool("draw");
    expect(screen.getByTestId("plan-draw-continuous").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("plan-draw-continuous"));
    drag([11, 1], [14, 3]);
    expect(planRoomIds()).toHaveLength(3);
    expect(currentTool()).toBe("select");
  });

  it("a stray tap that makes no room keeps Draw; doors and windows keep their tool", async () => {
    await openSandbox("zh-CN");
    emptyFloor();
    tool("draw");
    drag([3, 3], [3, 3]);
    drag([3, 3], [3 + MIN_DRAW_SIZE / 4, 3 + MIN_DRAW_SIZE / 4]);
    expect(planRoomIds()).toHaveLength(0);
    expect(currentTool()).toBe("draw");
    drag([1, 1], [5, 4]);
    expect(currentTool()).toBe("select");
    tool("door");
    drag([3, 1.05], [3, 1.05]);
    expect(currentTool()).toBe("door");
    tool("window");
    drag([3, 3.95], [3, 3.95]);
    expect(currentTool()).toBe("window");
  });

  it("nothing of this is written to browser storage", async () => {
    await openSandbox("zh-CN");
    emptyFloor();
    tool("draw");
    fireEvent.click(screen.getByTestId("plan-draw-continuous"));
    drag([1, 1], [4, 3]);
    openMore();
    fireEvent.change(screen.getByTestId("plan-snap"), { target: { value: "1" } });
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
});

describe("Phase 2.7 D: the floor picker has a title and the guide points at it", () => {
  it("shows the title next to the select in all four languages", async () => {
    const want = { en: "Floor", "zh-CN": "楼层", "zh-HK": "樓層", ca: "Planta" } as const;
    for (const l of LOCALES) {
      expect(MESSAGES[l].planFloorLabel).toBe(want[l]);
      await openSandbox(l);
      const field = screen.getByTestId("plan-floor").closest("label")!;
      expect(field.querySelector("span")!.textContent).toBe(want[l]);
      expect(sub().contains(field)).toBe(true);
      cleanup();
    }
  });

  it("switching the floor from the titled picker still works", async () => {
    await openSandbox("zh-CN");
    const floor = screen.getByTestId("plan-floor") as HTMLSelectElement;
    expect(floor.options.length).toBeGreaterThan(1);
    const before = planRoomIds();
    fireEvent.change(floor, { target: { value: floor.options[1]!.value } });
    expect(planRoomIds()).not.toEqual(before);
  });

  it("guide steps 1 and 2 mention the floor picker and the room type, long and short, in every language", async () => {
    const floorWord = { en: /Floor/, "zh-CN": /楼层/, "zh-HK": /樓層/, ca: /Planta/ } as const;
    const typeWord = { en: /type/, "zh-CN": /类型/, "zh-HK": /類型/, ca: /tipus/ } as const;
    for (const l of LOCALES) {
      const m = MESSAGES[l];
      expect(m.guideStep1, l).toMatch(floorWord[l]);
      expect(m.guideStep1Short, l).toMatch(floorWord[l]);
      expect(m.guideStep2, l).toMatch(typeWord[l]);
      expect(m.guideStep2Short, l).toMatch(typeWord[l]);
      // Short lines stay short: the strip is two lines high on a phone.
      expect(m.guideStep1Short.length, l).toBeLessThanOrEqual(l.startsWith("zh") ? 16 : 40);
      expect(m.guideStep2Short.length, l).toBeLessThanOrEqual(l.startsWith("zh") ? 18 : 56);
    }
    expect(MESSAGES["zh-CN"].guideStep2).toBe("第 2 步：点「画房间」先选房间类型再拉框，或点「加门 / 加窗」往墙上戳一下");
    expect(MESSAGES["zh-CN"].guideStep2Short).toBe("点「画房间」选类型拉框，或加门窗");
    await openSandbox("zh-CN");
    const guide = screen.getByTestId("sandbox-guide");
    expect(guide.querySelector(".guide-long")!.textContent).toBe("第 1 步：点一下平面图里的房间拖到旁边，顶部「楼层」可切换几楼，看 3D 房子跟着变");
    expect(guide.querySelector(".guide-short")!.textContent).toBe("拖一下房间（顶部可切楼层）");
    expect(guide.getAttribute("data-step")).toBe("1"); // still three steps, same state machine
    expect(guide.querySelectorAll(".guide-pips li")).toHaveLength(3);
  });
});

describe("Phase 2.7 E: grid snap in plain words", () => {
  it("label, four options with a plain note each, and one line of help, in every language; no old jargon left", async () => {
    const label = { en: "Auto-align", "zh-CN": "自动对齐", "zh-HK": "自動對齊", ca: "Alineació" } as const;
    const options = {
      en: ["0.25 m (fine)", "0.5 m (standard)", "1 m (whole m)", "Off (free drag)"],
      "zh-CN": ["0.25 m（精细）", "0.5 m（标准）", "1 m（整米）", "关闭（自由拖）"],
      "zh-HK": ["0.25 m（精細）", "0.5 m（標準）", "1 m（整米）", "關閉（自由拖）"],
      ca: ["0.25 m (fi)", "0.5 m (estàndard)", "1 m (sencer)", "Desactivat (lliure)"],
    } as const;
    const helpText = {
      en: "Snaps edges like a magnet so walls line up cleanly", "zh-CN": "像磁铁一样自动对齐尺寸，防手抖画歪",
      "zh-HK": "像磁鐵一樣自動對齊尺寸，防手震畫歪", ca: "Alinea les mides com un imant perquè les parets encaixin",
    } as const;
    for (const l of LOCALES) {
      await openSandbox(l);
      openMore();
      const menu = screen.getByTestId("plan-more-menu");
      const snap = within(menu).getByTestId("plan-snap") as HTMLSelectElement;
      expect(snap.getAttribute("aria-label")).toBe(label[l]);
      expect(snap.closest("label")!.querySelector("span")!.textContent).toBe(label[l]);
      expect(Array.from(snap.options).map((o) => o.textContent)).toEqual(options[l]);
      expect(Array.from(snap.options).map((o) => o.value)).toEqual(["0.25", "0.5", "1", "0"]);
      expect(snap.value).toBe("0.25");
      const help = within(menu).getByTestId("plan-snap-help");
      expect(help.textContent).toBe(helpText[l]);
      expect(help.textContent!.length).toBeGreaterThan(8);
      expect(document.body.textContent).not.toMatch(/网格吸附|網格吸附|吸附关|吸附關|Grid snap|Snap to grid|Snap off|quadrícula|Sense ajust/);
      cleanup();
    }
    expect(JSON.stringify(MESSAGES)).not.toMatch(/网格吸附|網格吸附|grid snap|snap to grid|quadrícula/i);
  });

  it("the 1 m step rounds a drawn room to whole metres", async () => {
    const s = await openSandbox("zh-CN");
    emptyFloor();
    tool("draw"); // a click outside More closes it
    openMore();
    fireEvent.change(screen.getByTestId("plan-snap"), { target: { value: "1" } });
    drag([2.3, 2.2], [5.4, 4.8]);
    const r = s.room3d(planRoomIds()[0]!)!;
    expect({ x: r.x, y: r.y, width: r.width, depth: r.depth }).toEqual({ x: 2, y: 2, width: 3, depth: 3 });
  });
});

describe("Phase 2.7: every earlier test id is still there", () => {
  it("in Move and in Draw, with More open", async () => {
    await openSandbox("en");
    openMore();
    const always = ["plan-tool-select", "plan-tool-draw", "plan-tool-door", "plan-tool-window", "plan-undo", "plan-redo", "plan-more-toggle", "plan-floor",
      "plan-more-menu", "plan-rotate-ccw", "plan-snap", "plan-zoom-out", "plan-zoom-in", "plan-fit", "plan-add-floor", "plan-svg", "plan-hint"];
    for (const id of [...always, "plan-rotate-cw", "plan-delete"]) expect(screen.queryByTestId(id), id).toBeTruthy();
    tool("draw");
    openMore();
    for (const id of [...always, "plan-draw-type", "plan-draw-continuous"]) expect(screen.queryByTestId(id), id).toBeTruthy();
    // Watch Demo has no plan tools at all.
    fireEvent.click(screen.getByTestId("mode-btn-replay"));
    expect(screen.queryByTestId("plan-subbar")).toBeNull();
  });
});

describe("Phase 2.7 C: a room the model refuses does not leave Draw", () => {
  it("stays on Draw when onAddRoom reports false, switches when it reports true or nothing", () => {
    const building = { name: "t", footprint: { width: 16, depth: 12 }, floors: [{ level: 1, name: "F1", height: 3, rooms: [] }] } as unknown as Building;
    const validation = { ok: true, issues: [] } as unknown as ValidationReport;
    const noop = () => {};
    for (const [answer, want] of [[false, "draw"], [true, "select"], [undefined, "select"]] as const) {
      const onAddRoom = vi.fn(() => answer);
      render(
        <I18nProvider>
          <FloorPlan2D building={building} validation={validation} floorLevel={1} selectedRoomId={null} canUndo={false} canRedo={false}
            onSelectRoom={noop} onAddRoom={onAddRoom} onUpdateRoom={noop} onDeleteRoom={noop} onSelectFloor={noop} onAddFloor={noop} onUndo={noop} onRedo={noop} />
        </I18nProvider>,
      );
      tool("draw");
      drag([1, 1], [5, 4]);
      expect(onAddRoom).toHaveBeenCalledTimes(1);
      expect(currentTool(), String(answer)).toBe(want);
      cleanup();
    }
  });
});
