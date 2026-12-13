// @vitest-environment happy-dom
// Phase 2.8: four starter templates (switching is one undoable step), and a selected door or window gets
// its own block in the second toolbar row: width, narrower / wider, delete just that door or window.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { validateBuilding } from "@arch-agent-studio/core";
import { App } from "../src/app/App.js";
import type { ReplayEntry, ReplayLoader } from "../src/app/sources.js";
import type { ViewFactory, ViewLike } from "../src/components/Viewport.js";
import { planViewportFor } from "../src/components/FloorPlan2D.js";
import { LOCALES, MESSAGES } from "../src/i18n/messages.js";
import { localizeBuildingName, localizeFloorName, localizeRoomName } from "../src/i18n/localizeModel.js";
import { buildingToMcpCalls, generateModelingCode, replayMcpCalls, type McpToolCall } from "../src/model/codegen.js";
import { planToPixel } from "../src/model/floorplan2d.js";
import { SANDBOX_TEMPLATES, createPresetSession, createTemplateSession, templateIdOf } from "../src/model/sandbox.js";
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


let VP = planViewportFor({ width: 16, depth: 12 });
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
const tap = (x: number, y: number) => drag([x, y], [x, y]);
const tool = (name: "select" | "draw" | "door" | "window") => fireEvent.click(screen.getByTestId(`plan-tool-${name}`));
const planRoomIds = () => Array.from(document.querySelectorAll("[data-testid^='plan-room-']")).map((el) => el.getAttribute("data-testid")!.slice("plan-room-".length));
const openMore = () => { if (!screen.queryByTestId("plan-more-menu")) fireEvent.click(screen.getByTestId("plan-more-toggle")); };
const sub = () => screen.getByTestId("plan-subbar");
const app = () => document.querySelector(".app") as HTMLElement;
const CAFE_F1 = ["f1-lobby", "f1-cafe", "f1-corridor", "f1-kitchen", "f1-wc"];
/** Pick a template in the 2D "More" panel. */
function pickTemplate(id: string) {
  openMore();
  fireEvent.change(screen.getByTestId("plan-template-select"), { target: { value: id } });
  const t = SANDBOX_TEMPLATES.find((x) => x.id === id)!;
  const b = createTemplateSession(t.id).building!;
  VP = planViewportFor(b.footprint);
}
const planTemplate = () => { openMore(); return (screen.getByTestId("plan-template-select") as HTMLSelectElement).value; };
const sideTemplate = () => (screen.getByTestId("sandbox-template-select") as HTMLSelectElement).value;
const opening = (id: string) => screen.getByTestId(`plan-opening-${id}`);
const num = (el: Element, attr: string) => Number(el.getAttribute(attr));
const label = () => screen.getByTestId("plan-opening-label").textContent;
const codeText = () => Array.from(document.querySelectorAll<HTMLElement>("[data-testid='code-box'] .code-line")).map((el) => el.querySelector(".code-text")!.textContent ?? "").join("\n") + "\n";
const btn = (id: string) => screen.getByTestId(id) as HTMLButtonElement;

afterEach(() => { VP = planViewportFor({ width: 16, depth: 12 }); });

describe("Phase 2.8: the four starter templates (model)", () => {
  it("lists café, blank, studio, two-bedroom; the default preset is still the café", () => {
    expect(SANDBOX_TEMPLATES.map((x) => x.id)).toEqual(["cafe", "blank", "studio", "two_bedroom"]);
    expect(createPresetSession().building).toEqual(createTemplateSession("cafe").building);
    expect(createPresetSession().building!.floors.map((f) => f.rooms.length)).toEqual([5, 3]);
  });

  it("each has the promised plot, passes the checks with 0 errors and 0 warnings, and knows which template it is", () => {
    const plots: Record<string, [number, number, number]> = { cafe: [16, 12, 2], blank: [14, 10, 1], studio: [10, 8, 1], two_bedroom: [14, 10, 1] };
    for (const { id, buildingName } of SANDBOX_TEMPLATES) {
      const b = createTemplateSession(id).building!;
      expect([b.footprint.width, b.footprint.depth, b.floors.length], id).toEqual(plots[id]);
      expect(b.name).toBe(buildingName);
      expect(templateIdOf(b)).toBe(id);
      const report = validateBuilding(b);
      expect(report.issues, id).toEqual([]);
      expect(report.errorCount).toBe(0);
    }
    expect(createTemplateSession("blank").building!.floors[0]!.rooms).toEqual([]);
    expect(createTemplateSession("studio").building!.floors[0]!.rooms.length).toBe(5);
    expect(createTemplateSession("two_bedroom").building!.floors[0]!.rooms.length).toBe(6);
    expect(templateIdOf({ name: "Sydney Corner Cafe" })).toBeNull();
    expect(templateIdOf(null)).toBeNull();
  });

  it("the homes fill their plot, and every room but the hallway has a window", () => {
    for (const id of ["studio", "two_bedroom"] as const) {
      const rooms = createTemplateSession(id).building!.floors[0]!.rooms;
      const area = rooms.reduce((s, r) => s + r.width * r.depth, 0);
      const b = createTemplateSession(id).building!;
      expect(area, id).toBeCloseTo(b.footprint.width * b.footprint.depth); // the plot is filled, no leftover gap
      for (const r of rooms) {
        if (r.type !== "corridor") expect((r.openings ?? []).some((o) => o.kind === "window"), `${id}/${r.id} window`).toBe(true);
      }
    }
  });

  it("the generated code rebuilds each template exactly, in every format", () => {
    for (const { id } of SANDBOX_TEMPLATES) {
      const b = createTemplateSession(id).building!;
      expect(replayMcpCalls(buildingToMcpCalls(b)).building, id).toEqual(b);
      for (const format of ["mcp-json", "typescript", "ai-handoff"] as const) {
        const code = generateModelingCode({ building: b, format, mode: "full" });
        expect(code.code.length, `${id}/${format}`).toBeGreaterThan(20);
        expect(replayMcpCalls(code.calls).building, `${id}/${format}`).toEqual(b);
      }
    }
  });

  it("every template name is translated in zh-CN, zh-HK and ca", () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale];
      for (const { id } of SANDBOX_TEMPLATES) {
        expect(t.templateNames[id].length, `${locale}/${id}`).toBeGreaterThan(0);
        const b = createTemplateSession(id).building!;
        const shown = [localizeBuildingName(b, t), ...b.floors.flatMap((f) => [localizeFloorName(f, t), ...f.rooms.map((r) => localizeRoomName(r, t))])];
        const names = [b.name, ...b.floors.flatMap((f) => [f.name, ...f.rooms.map((r) => r.name)])];
        shown.forEach((s, i) => {
          if (locale === "en") expect(s).toBe(names[i]);
          else expect(s, `${locale}: ${names[i]}`).not.toBe(names[i]);
          if (locale.startsWith("zh")) expect(/[A-Za-z]{2,}/.test(s), `${locale}: ${s}`).toBe(false);
        });
      }
    }
  });

  it("the new words exist in all four languages and differ from English where they should", () => {
    const keys = ["planTemplateLabel", "planTemplateAria", "templateCustom", "sandboxTemplateLabel", "planOpeningContextAria", "planOpeningDoor", "planOpeningWindow",
      "planOpeningNarrow", "planOpeningWiden", "planDeleteDoor", "planDeleteWindow", "planDeleteDoorAria", "planDeleteWindowAria", "planOpeningDone", "sandboxResetPreset"] as const;
    for (const locale of LOCALES) for (const k of keys) {
      expect(MESSAGES[locale][k].length, `${locale}.${k}`).toBeGreaterThan(0);
      if (locale !== "en" && k !== "planTemplateLabel") expect(MESSAGES[locale][k], `${locale}.${k}`).not.toBe(MESSAGES.en[k]);
    }
    expect([MESSAGES["zh-CN"].planDeleteDoor, MESSAGES["zh-CN"].planDeleteWindow, MESSAGES.en.planDeleteDoor, MESSAGES.en.planDeleteWindow]).toEqual(["删门", "删窗", "Del door", "Del win"]);
    expect(LOCALES.map((l) => MESSAGES[l].planOpeningDoor)).toEqual(["Door", "门", "門", "Porta"]);
  });
});

describe("Phase 2.8: switching templates in the app", () => {
  it("both pickers list the four templates by name and start on the café", async () => {
    await openSandbox("zh-CN");
    openMore();
    for (const id of ["plan-template-select", "sandbox-template-select"]) {
      const sel = screen.getByTestId(id) as HTMLSelectElement;
      expect(Array.from(sel.options).map((o) => [o.value, o.textContent]), id).toEqual([
        ["cafe", "街角咖啡馆"], ["blank", "白纸从零画"], ["studio", "温馨单身公寓"], ["two_bedroom", "两室一厅小宅"],
      ]);
      expect(sel.value).toBe("cafe");
    }
    // The picker has a visible title and lives in "More", not in the two toolbar rows.
    expect(within(screen.getByTestId("plan-more-menu")).getByText("模板")).toBeTruthy();
    expect(document.querySelector(".plan-toolbar [data-testid='plan-template-select'], .plan-subbar [data-testid='plan-template-select']")).toBeNull();
    expect(screen.getByTestId("sandbox-template-select").closest(".studio-top-btns")?.querySelector("[data-testid='sandbox-reset-btn']")).toBeTruthy();
  });

  it("blank: no rooms, and a room can be drawn straight away; Undo twice brings the café back", async () => {
    const { room3d } = await openSandbox("zh-CN");
    expect(planRoomIds()).toEqual(CAFE_F1);
    pickTemplate("blank");
    expect(planRoomIds()).toEqual([]);
    expect(screen.queryByTestId("plan-more-menu")).toBeNull(); // the panel gets out of the way
    expect((screen.getByTestId("plan-floor") as HTMLSelectElement).selectedOptions[0]!.textContent).toBe("1层");
    expect(screen.getByTestId("validation-badge").textContent).toBe("✓ 校验通过");
    tool("draw");
    drag([2, 2], [7, 6]);
    expect(planRoomIds().length).toBe(1);
    expect(room3d(planRoomIds()[0]!)).toMatchObject({ x: 2, y: 2, width: 5, depth: 4 });
    fireEvent.click(screen.getByTestId("plan-undo")); // the room
    expect(planRoomIds()).toEqual([]);
    expect(planTemplate()).toBe("blank");
    fireEvent.click(screen.getByTestId("plan-undo")); // the template switch
    expect(planRoomIds()).toEqual(CAFE_F1);
    expect(planTemplate()).toBe("cafe");
    expect(sideTemplate()).toBe("cafe");
    expect(btn("plan-undo").disabled).toBe(true);
    fireEvent.click(screen.getByTestId("plan-redo"));
    expect(planRoomIds()).toEqual([]);
    expect(sideTemplate()).toBe("blank");
  });

  it("studio flat and two-bedroom home: rooms and Chinese names appear; an edit made before the switch survives Undo", async () => {
    const { room3d } = await openSandbox("zh-CN");
    // Leave a mark on the café first: delete the restroom.
    tap(14, 9.5);
    fireEvent.click(screen.getByTestId("plan-delete"));
    expect(planRoomIds()).not.toContain("f1-wc");

    pickTemplate("studio");
    expect(planRoomIds()).toEqual(["entry", "living", "kitchen", "dining", "bath"]);
    for (const name of ["玄关", "起居卧室", "厨房", "餐区", "卫生间"]) expect(svg().textContent, name).toContain(name);
    expect((screen.getByTestId("plan-floor") as HTMLSelectElement).selectedOptions[0]!.textContent).toBe("1层");
    expect(room3d("living")).toMatchObject({ x: 3, y: 0, width: 7, depth: 5 });

    pickTemplate("two_bedroom");
    expect(planRoomIds()).toEqual(["living", "kitchen", "hall", "bed-1", "bed-2", "bath"]);
    expect(document.querySelector(".topbar h1")?.textContent).toBe("两室一厅小宅");
    for (const name of ["客餐厅", "厨房", "过道", "主卧", "次卧", "卫生间"]) expect(svg().textContent, name).toContain(name);
    expect(svg().textContent).not.toMatch(/Bedroom|Hallway|Kitchen|Living/);
    expect(screen.getByTestId("validation-badge").textContent).toBe("✓ 校验通过");

    fireEvent.click(screen.getByTestId("plan-undo"));
    expect(planRoomIds()).toEqual(["entry", "living", "kitchen", "dining", "bath"]);
    fireEvent.click(screen.getByTestId("plan-undo"));
    expect(planRoomIds()).toEqual(CAFE_F1.filter((id) => id !== "f1-wc")); // the café as the user left it
    fireEvent.click(screen.getByTestId("plan-undo"));
    expect(planRoomIds()).toEqual(CAFE_F1);
  });

  it("a switch clears the selection, goes to the first floor, fits the plan, and counts as a rebuild, not as the user's edit", async () => {
    await openSandbox("zh-CN");
    fireEvent.change(screen.getByTestId("plan-floor"), { target: { value: "1" } });
    tap(3, 3);
    expect(document.querySelector("[data-testid^='plan-room-'][data-selected='true']")).toBeTruthy();
    openMore();
    fireEvent.click(screen.getByTestId("plan-zoom-in"));
    expect(document.querySelector(".plan-canvas")!.getAttribute("data-zoom")).not.toBe("1");
    expect(app().getAttribute("data-rebuild-steps")).toBe("0");

    pickTemplate("studio");
    expect((screen.getByTestId("plan-floor") as HTMLSelectElement).value).toBe("0");
    expect(document.querySelector("[data-testid^='plan-room-'][data-selected='true']")).toBeNull();
    expect(document.querySelector(".plan-canvas")!.getAttribute("data-zoom")).toBe("1");
    expect(btn("plan-rotate-cw").disabled).toBe(true);
    expect(Number(app().getAttribute("data-rebuild-steps"))).toBeGreaterThan(0);
    expect(document.querySelectorAll("ol.steps li").length).toBe(Number(app().getAttribute("data-rebuild-steps")));
  });

  it("Undo across a switch drops a selection that would point at another template's room of the same id", async () => {
    await openSandbox("zh-CN");
    pickTemplate("studio");
    pickTemplate("two_bedroom");
    tap(4, 2.5); // "living" of the two-bedroom home; the studio has a "living" too
    expect(screen.getByTestId("plan-room-living").getAttribute("data-selected")).toBe("true");
    fireEvent.click(screen.getByTestId("plan-undo"));
    VP = planViewportFor({ width: 10, depth: 8 });
    expect(planRoomIds()).toEqual(["entry", "living", "kitchen", "dining", "bath"]);
    expect(document.querySelector("[data-testid^='plan-room-'][data-selected='true']")).toBeNull();
  });

  it("the side panel picker does the same, and Reset starts the current template over", async () => {
    const { room3d } = await openSandbox("zh-CN");
    fireEvent.change(screen.getByTestId("sandbox-template-select"), { target: { value: "two_bedroom" } });
    VP = planViewportFor({ width: 14, depth: 10 });
    expect(planRoomIds()).toEqual(["living", "kitchen", "hall", "bed-1", "bed-2", "bath"]);
    expect(planTemplate()).toBe("two_bedroom");
    expect(btn("plan-undo").disabled).toBe(false);

    tap(12.5, 8);
    fireEvent.click(screen.getByTestId("plan-delete"));
    expect(room3d("bath")).toBeUndefined();
    expect(screen.getByTestId("sandbox-reset-btn").textContent).toBe("重置当前模板");
    fireEvent.click(screen.getByTestId("sandbox-reset-btn"));
    expect(planRoomIds()).toEqual(["living", "kitchen", "hall", "bed-1", "bed-2", "bath"]); // the same template, fresh
    expect(sideTemplate()).toBe("two_bedroom");
    expect(btn("plan-undo").disabled).toBe(true); // a reset is a new start
  });

  it("an imported replay is nobody's template: the picker says so, and picking one is still undoable", async () => {
    await openSandbox("en");
    fireEvent.click(screen.getByTestId("sandbox-import-btn"));
    const imported = planRoomIds();
    expect(sideTemplate()).toBe("");
    expect((screen.getByTestId("sandbox-template-select") as HTMLSelectElement).selectedOptions[0]!.textContent).toBe("Your own building");
    expect(planTemplate()).toBe("");
    pickTemplate("blank");
    expect(planRoomIds()).toEqual([]);
    expect((screen.getByTestId("sandbox-template-select") as HTMLSelectElement).options.length).toBe(4);
    fireEvent.click(screen.getByTestId("plan-undo"));
    expect(planRoomIds()).toEqual(imported);
    expect(sideTemplate()).toBe("");
  });

  it("switching templates writes nothing to browser storage", async () => {
    const set = vi.spyOn(Storage.prototype, "setItem");
    await openSandbox("zh-CN");
    set.mockClear();
    for (const id of ["blank", "studio", "two_bedroom", "cafe"]) pickTemplate(id);
    expect(set).not.toHaveBeenCalled();
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });
});

describe("Phase 2.8: a selected door or window can be made wider, narrower, or deleted", () => {
  /** A fresh door on the kitchen's 7 m north wall; it comes out selected. */
  async function withDoor(lang = "zh-CN") {
    const ctx = await openSandbox(lang);
    tool("door");
    tap(8.5, 11.9);
    return ctx;
  }
  const DOOR = "f1-kitchen-door-1";

  it("the block replaces rotate/delete, shows kind and width, and keeps the floor picker", async () => {
    await withDoor();
    const block = screen.getByTestId("plan-opening-context");
    expect(sub().contains(block)).toBe(true);
    expect(block.getAttribute("data-opening-kind")).toBe("door");
    expect(label()).toBe("门 0.9m");
    expect(Array.from(sub().querySelectorAll("button, select")).map((el) => el.getAttribute("data-testid")))
      .toEqual(["plan-floor", "plan-opening-narrow", "plan-opening-widen", "plan-delete-opening", "plan-opening-done"]);
    expect(btn("plan-delete-opening").textContent).toBe("删门");
    expect(btn("plan-delete-opening").getAttribute("aria-label")).toBe("删掉这扇门（房间保留）");
    for (const id of ["plan-opening-narrow", "plan-opening-widen", "plan-opening-done"]) expect(btn(id).getAttribute("aria-label")!.length, id).toBeGreaterThan(1);
  });

  it("+ and − change the width by 0.2 m in the model; − stops at 0.6 m", async () => {
    await withDoor();
    // Read from the generated code, which is rendered from the model, not from the plan.
    const modelWidth = () => {
      const b = replayMcpCalls(JSON.parse(codeText()) as McpToolCall[]).building!;
      return b.floors[0]!.rooms.find((r) => r.id === "f1-kitchen")!.openings!.find((o) => o.id === "door-1")!.width;
    };
    fireEvent.click(btn("plan-opening-widen"));
    expect(label()).toBe("门 1.1m");
    expect(num(opening(DOOR), "data-width")).toBe(1.1);
    expect(modelWidth()).toBe(1.1);
    expect(num(opening(DOOR), "data-offset")).toBe(3); // widening in free wall does not move it
    fireEvent.click(btn("plan-opening-narrow"));
    fireEvent.click(btn("plan-opening-narrow"));
    expect(label()).toBe("门 0.7m");
    expect(btn("plan-opening-narrow").disabled).toBe(false);
    fireEvent.click(btn("plan-opening-narrow"));
    expect(label()).toBe("门 0.6m");
    expect(modelWidth()).toBe(0.6);
    expect(btn("plan-opening-narrow").disabled).toBe(true);
    // Each press is one undo step.
    fireEvent.click(screen.getByTestId("plan-undo"));
    expect(num(opening(DOOR), "data-width")).toBe(0.7);
  });

  it("+ stops at the wall: the door slides back instead of leaving it, and the building stays valid", async () => {
    await withDoor();
    for (let i = 0; i < 60 && !btn("plan-opening-widen").disabled; i++) fireEvent.click(btn("plan-opening-widen"));
    expect(btn("plan-opening-widen").disabled).toBe(true);
    const o = opening(DOOR);
    expect(num(o, "data-width")).toBe(6.9); // the 7 m wall less 0.1 m
    expect(num(o, "data-offset") + num(o, "data-width")).toBeLessThanOrEqual(7);
    expect(label()).toBe("门 6.9m");
    expect(screen.getByTestId("validation-badge").textContent).toBe("✓ 校验通过");
    expect(screen.getByTestId("plan-room-f1-kitchen").getAttribute("data-error")).toBe("false");
  });

  it("a door does not grow into its neighbour on the same wall", async () => {
    await withDoor();
    tap(8.5, 11.9); // a second door, moved to free wall; it is the selected one now
    const first = opening(DOOR), second = opening("f1-kitchen-door-2");
    for (let i = 0; i < 60 && !btn("plan-opening-widen").disabled; i++) fireEvent.click(btn("plan-opening-widen"));
    const a = [num(first, "data-offset"), num(first, "data-offset") + num(first, "data-width")];
    const b = [num(second, "data-offset"), num(second, "data-offset") + num(second, "data-width")];
    expect(Math.min(a[1]!, b[1]!) - Math.max(a[0]!, b[0]!)).toBeLessThanOrEqual(1e-9); // no shared stretch of wall
    expect(num(second, "data-width")).toBeGreaterThan(0.9);
    expect([num(first, "data-offset"), num(first, "data-width")]).toEqual([3, 0.9]); // the neighbour was not touched
    // With the neighbour in the way on one side it grew towards the other: both ends of the wall got used.
    expect(a[0]! + a[1]! - a[0]! + num(second, "data-width")).toBeGreaterThan(6.5);
  });

  it("a door already wider than the buttons allow cannot be 'widened' smaller, and one under 0.6 m cannot be 'narrowed' bigger", async () => {
    await openSandbox("zh-CN");
    pickTemplate("blank");
    tool("draw");
    drag([2, 2], [3, 6]); // a 1 m wide room: its south wall is 1 m
    const id = planRoomIds()[0]!;
    tool("door");
    tap(2.5, 2.02); // the door tool clips the 0.9 m door to what fits
    const o = () => opening(`${id}-door-1`);
    const w0 = num(o(), "data-width");
    for (let i = 0; i < 10 && !btn("plan-opening-widen").disabled; i++) fireEvent.click(btn("plan-opening-widen"));
    expect(num(o(), "data-width")).toBeGreaterThanOrEqual(w0); // "+" never made it narrower
    expect(num(o(), "data-width")).toBeLessThanOrEqual(0.9 + 1e-9);
    for (let i = 0; i < 10 && !btn("plan-opening-narrow").disabled; i++) fireEvent.click(btn("plan-opening-narrow"));
    expect(num(o(), "data-width")).toBe(0.6);
  });

  it("an existing template door can be resized, and the block belongs to one room: the same door id in another room is not picked up", async () => {
    await openSandbox("zh-CN");
    pickTemplate("studio");
    tap(1.5, 1.5); // Entry
    tap(1.5, 0.02); // its south door (s-door, 1.0 m)
    expect(label()).toBe("门 1.0m");
    fireEvent.click(btn("plan-opening-widen"));
    expect(num(opening("entry-s-door"), "data-width")).toBe(1.2);
    tap(8.5, 6.5); // the Bathroom, which also has an "s-door"
    expect(screen.getByTestId("plan-room-bath").getAttribute("data-selected")).toBe("true");
    expect(screen.queryByTestId("plan-opening-context")).toBeNull();
    expect(num(opening("bath-s-door"), "data-width")).toBe(0.8);
  });

  it("Delete on the keyboard removes the selected door, not the room", async () => {
    await withDoor();
    fireEvent.keyDown(document.querySelector(".plan-canvas")!, { key: "Delete" });
    expect(screen.queryByTestId(`plan-opening-${DOOR}`)).toBeNull();
    expect(planRoomIds()).toContain("f1-kitchen");
  });

  it("the delete button removes only that door; the room stays and the usual rotate/delete come back", async () => {
    const { room3d } = await withDoor();
    fireEvent.click(btn("plan-delete-opening"));
    expect(screen.queryByTestId(`plan-opening-${DOOR}`)).toBeNull();
    expect(room3d("f1-kitchen")).toBeTruthy();
    expect([...planRoomIds()].sort()).toEqual([...CAFE_F1].sort());
    expect(screen.queryByTestId("plan-opening-context")).toBeNull();
    expect(btn("plan-delete").disabled).toBe(false); // the room is still selected
    expect(btn("plan-rotate-cw").disabled).toBe(false);
  });

  it("× goes back to the room without changing anything; tapping the door again brings the block back", async () => {
    await withDoor();
    fireEvent.click(btn("plan-opening-done"));
    expect(screen.queryByTestId("plan-opening-context")).toBeNull();
    expect(opening(DOOR)).toBeTruthy();
    expect(btn("plan-delete").disabled).toBe(false);
    tool("select");
    tap(8.45, 12);
    expect(screen.getByTestId("plan-opening-context")).toBeTruthy();
    expect(label()).toBe("门 0.9m");
  });

  it("a window says window, in every language; draw mode shows the room type instead", async () => {
    for (const [lang, text, del] of [["en", "Window 1.2m", "Del win"], ["zh-CN", "窗 1.2m", "删窗"], ["zh-HK", "窗 1.2m", "刪窗"], ["ca", "Finestra 1.2m", "Treu finestra"]] as const) {
      await openSandbox(lang);
      tool("window");
      tap(15.9, 9.5);
      expect(label(), lang).toBe(text);
      expect(btn("plan-delete-opening").textContent, lang).toBe(del);
      expect(screen.getByTestId("plan-opening-context").getAttribute("data-opening-kind")).toBe("window");
      tool("draw");
      expect(screen.queryByTestId("plan-opening-context")).toBeNull();
      expect(screen.getByTestId("plan-draw-context")).toBeTruthy();
      cleanup();
    }
  });

  it("no door or window selected: the second row is exactly as in Phase 2.7", async () => {
    await openSandbox("zh-CN");
    expect(screen.queryByTestId("plan-opening-context")).toBeNull();
    expect(Array.from(sub().querySelectorAll("button, select")).map((el) => el.getAttribute("data-testid"))).toEqual(["plan-floor", "plan-rotate-cw", "plan-delete"]);
    tap(8.5, 9.5); // a room, not a door
    expect(screen.queryByTestId("plan-opening-context")).toBeNull();
    expect(btn("plan-delete").disabled).toBe(false);
  });
});

describe("Phase 2.8: the toolbar rows still never scroll sideways", () => {
  const css = readFileSync(path.join(HERE, "../src/styles.css"), "utf8");
  it("the door/window block wraps instead of overflowing, and no plan row scrolls horizontally", () => {
    const rule = /\.plan-opening-context\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/flex-wrap:\s*wrap/);
    for (const m of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      if (!/\.plan-(toolbar|subbar|context|opening-context)\b/.test(m[1]!)) continue;
      expect(m[2], m[1]).not.toMatch(/overflow-x:\s*(auto|scroll)/);
      expect(m[2], m[1]).not.toMatch(/white-space:\s*nowrap[^;]*;[^}]*overflow:\s*(auto|scroll)/);
    }
  });
});
