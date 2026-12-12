// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { App } from "../src/app/App.js";
import type { ReplayEntry, ReplayLoader } from "../src/app/sources.js";
import type { ViewFactory, ViewLike } from "../src/components/Viewport.js";
import { CODE_FORMATS, CODE_MODES, CodePanel, codeDownloadPayload, highlightLines } from "../src/components/CodePanel.js";
import { I18nProvider } from "../src/i18n/context.js";
import { planViewportFor } from "../src/components/FloorPlan2D.js";
import { generateModelingCode, replayMcpCalls, type McpToolCall } from "../src/model/codegen.js";
import type { LiveDeps, SocketLike } from "../src/model/liveClient.js";
import { planToPixel } from "../src/model/floorplan2d.js";
import { createPresetSession, updateSandboxRoom } from "../src/model/sandbox.js";
import type { RoomBox, SceneModel } from "../src/model/sceneModel.js";
import type { EditModeOptions, SceneViewCallbacks } from "../src/three/SceneView.js";
import { sampleSession } from "./helpers.js";

/** Phase 2.5: the rarely used plan tools live in the "More" row; open it before using one of them. */
function openMore(): void {
  if (!screen.queryByTestId("plan-more-menu")) fireEvent.click(screen.getByTestId("plan-more-toggle"));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  setWidth(1024);
});

/** Stand-in for the WebGL view: keeps the models it was given, the callbacks it may call, and every edit-mode switch. */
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

function setWidth(width: number, height = 844) {
  (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport({ width, height });
}

async function openReplay() {
  const v = fakeView();
  render(<App mode="replay" replayLoader={shipped} createView={v.createView} />);
  await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9"));
  const rooms3d = (): RoomBox[] => v.models.at(-1)?.rooms ?? [];
  const room3d = (id: string) => rooms3d().find((r) => r.roomId === id);
  return { ...v, rooms3d, room3d };
}
/** The app in the Free Build sandbox (the preset: 16 x 12 m, two floors). */
async function openSandbox() {
  const s = await openReplay();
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
  fireEvent.pointerMove(svg(), at(...to));
  fireEvent.pointerUp(svg(), at(...to));
}
const app = () => document.querySelector(".app") as HTMLElement;
const panel = () => screen.getByTestId("code-panel");
const codeLines = () => Array.from(document.querySelectorAll<HTMLElement>("[data-testid='code-box'] .code-line"));
const lineText = (el: HTMLElement) => el.querySelector(".code-text")!.textContent ?? "";
const codeText = () => codeLines().map(lineText).join("\n") + "\n";
const marked = (mark: "latest" | "selected") => codeLines().filter((l) => l.getAttribute("data-mark") === mark);
const notes = () => screen.queryByTestId("code-notes")?.textContent ?? "";
const format = (f: "mcp-json" | "typescript" | "ai-handoff") => fireEvent.click(screen.getByTestId(`code-format-${f}`));
const mode = (m: "full" | "incremental") => fireEvent.click(screen.getByTestId(`code-mode-${m}`));
const geometry = (r: RoomBox | undefined) => r && { x: r.x, y: r.y, width: r.width, depth: r.depth };
/** Select a room the way a click in the 3D view does. */
const pick3d = (s: { cb(): SceneViewCallbacks }, key: string | null) => act(() => { s.cb().onPick(key); });

/** Draw a 4 x 3 m room at (1, 1) on a new empty floor, then press an empty spot so nothing is selected. */
async function openWithDrawnRoom() {
  const s = await openSandbox();
  openMore();
  fireEvent.click(screen.getByTestId("plan-add-floor"));
  fireEvent.click(screen.getByTestId("plan-tool-draw"));
  drag([1, 1], [5, 4]);
  const id = document.querySelector("[data-testid^='plan-room-']")!.getAttribute("data-testid")!.slice("plan-room-".length);
  fireEvent.click(screen.getByTestId("plan-tool-select"));
  return { ...s, id };
}

describe("WP3: live code panel in the sandbox", () => {
  it("shows the whole-building MCP JSON with line numbers, and it rebuilds the very model on screen", async () => {
    const { rooms3d } = await openSandbox();
    expect(panel().getAttribute("data-format")).toBe("mcp-json");
    expect(panel().getAttribute("data-code-mode")).toBe("full");
    const lines = codeLines();
    expect(lines.length).toBeGreaterThan(5);
    expect(lines.map((l) => l.getAttribute("data-line"))).toEqual(lines.map((_, i) => String(i + 1)));
    expect(lines[2]!.querySelector(".code-no")!.textContent).toBe("3");

    const calls = JSON.parse(codeText()) as McpToolCall[];
    expect(calls[0]!.tool).toBe("create_building");
    const rebuilt = replayMcpCalls(calls).building!;
    expect(rebuilt.floors.flatMap((f) => f.rooms.map((r) => r.id)).sort()).toEqual(rooms3d().map((r) => r.roomId).sort());
    // The preset is where the user starts, not something the user did: nothing is marked as "your latest edit".
    expect(marked("latest")).toHaveLength(0);
    expect(notes()).toBe("");
  });

  it("three formats x two modes all come from the generator, with the latest edit's real lines marked", async () => {
    const { id } = await openWithDrawnRoom();
    drag([3, 2.5], [5, 3.5]); // move the drawn room: the latest edit is a modify_room
    drag([12, 10], [12, 10]); // press empty ground: nothing selected
    expect(marked("selected")).toHaveLength(0);

    // mcp-json / full: the moved room's line is marked
    let latest = marked("latest");
    expect(latest.length).toBeGreaterThan(0);
    for (const l of latest) expect(lineText(l)).toContain(`"${id}"`);
    expect(JSON.parse(codeText())).toBeInstanceOf(Array);

    // mcp-json / incremental: just that one call
    mode("incremental");
    const inc = JSON.parse(codeText()) as McpToolCall[];
    expect(inc).toHaveLength(1);
    expect(inc[0]!.tool).toBe("modify_room");
    expect(inc[0]!.args.id).toBe(id);
    latest = marked("latest");
    expect(latest.length).toBeGreaterThan(0);
    expect(latest.map(lineText).join("\n")).toContain("modify_room");

    // typescript
    format("typescript");
    expect(codeText()).toContain("applyLastEdit");
    expect(marked("latest").map(lineText).join("\n")).toContain(id);
    mode("full");
    expect(codeText()).toContain("export function buildModel(): ModelingSession {");
    expect(marked("latest").length).toBeGreaterThan(0);
    for (const l of marked("latest")) expect(lineText(l)).toContain(id);

    // ai-handoff
    format("ai-handoff");
    expect(panel().getAttribute("data-format")).toBe("ai-handoff");
    expect(codeText()).toMatch(/^# /m);
    expect(codeText()).toContain(id);
    mode("incremental");
    expect(panel().getAttribute("data-code-mode")).toBe("incremental");
    expect(codeText()).toContain("modify_room");
  });

  it("marks the selected room's lines, from 2D or 3D selection alike", async () => {
    const s = await openSandbox();
    pick3d(s, "0/f1-cafe");
    const sel = marked("selected");
    expect(sel.length).toBeGreaterThan(0);
    for (const l of sel) expect(lineText(l)).toContain('"f1-cafe"');
    pick3d(s, null);
    expect(marked("selected")).toHaveLength(0);
  });

  it("D-012 (2): after undo and redo nothing is marked as the latest edit, until the user edits again", async () => {
    const { id, room3d } = await openWithDrawnRoom();
    drag([3, 2.5], [5, 3.5]);
    drag([12, 10], [12, 10]);
    expect(marked("latest").length).toBeGreaterThan(0);
    const afterMove = codeText();

    fireEvent.click(screen.getByTestId("plan-undo"));
    expect(Number(app().getAttribute("data-rebuild-steps"))).toBeGreaterThan(0);
    expect(geometry(room3d(id))).toEqual({ x: 1, y: 1, width: 4, depth: 3 });
    expect(codeText()).not.toBe(afterMove);
    expect(codeText()).toContain(`"${id}"`);
    expect(marked("latest")).toHaveLength(0);
    mode("incremental");
    expect(JSON.parse(codeText())).toEqual([]);
    expect(notes()).toContain("No edit of yours has been recorded yet");
    mode("full");

    fireEvent.click(screen.getByTestId("plan-redo"));
    expect(codeText()).toBe(afterMove);
    expect(marked("latest")).toHaveLength(0);

    // A real edit after the rebuild is the latest edit again, and only it.
    drag([5, 3.5], [6, 3.5]);
    drag([12, 10], [12, 10]);
    expect(marked("latest").length).toBeGreaterThan(0);
    mode("incremental");
    const inc = JSON.parse(codeText()) as McpToolCall[];
    expect(inc.map((c) => c.tool)).toEqual(["modify_room"]);
    expect(notes()).toBe("");
  });

  it("copies the code, says so, and falls back when the clipboard API is missing", async () => {
    await openSandbox();
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    fireEvent.click(screen.getByTestId("code-copy"));
    await waitFor(() => expect(screen.getByTestId("code-copy-status").textContent).toBe("Copied"));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]![0]).toBe(codeText());

    // New code on screen: the tick goes away.
    format("typescript");
    expect(screen.getByTestId("code-copy-status").textContent).toBe("");

    // No clipboard API: the old execCommand way.
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    const exec = vi.fn(() => true);
    (document as unknown as { execCommand: unknown }).execCommand = exec;
    fireEvent.click(screen.getByTestId("code-copy"));
    await waitFor(() => expect(screen.getByTestId("code-copy-status").textContent).toBe("Copied"));
    expect(exec).toHaveBeenCalledWith("copy");

    // Neither works: say so instead of pretending.
    format("mcp-json");
    (document as unknown as { execCommand: unknown }).execCommand = () => false;
    fireEvent.click(screen.getByTestId("code-copy"));
    await waitFor(() => expect(screen.getByTestId("code-copy-status").textContent).toContain("Could not copy"));
    delete (document as unknown as { execCommand?: unknown }).execCommand;
  });

  it("downloads the code as .mcp.json / .ts / .handoff.md", async () => {
    await openSandbox();
    const blobs: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((b) => { blobs.push(b as Blob); return "blob:test"; });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });

    fireEvent.click(screen.getByTestId("code-download"));
    format("typescript");
    fireEvent.click(screen.getByTestId("code-download"));
    format("ai-handoff");
    mode("incremental");
    fireEvent.click(screen.getByTestId("code-download"));
    expect(names).toHaveLength(3);
    expect(names[0]).toMatch(/^[a-z0-9-]+\.mcp\.json$/);
    expect(names[1]).toMatch(/^[a-z0-9-]+\.ts$/);
    expect(names[2]).toMatch(/^[a-z0-9-]+\.latest\.handoff\.md$/);
    expect(await blobs[2]!.text()).toBe(codeText());
  });

  it("on a phone the Code tab opens the panel in the bottom sheet; on a wide screen it sits in the side panel", async () => {
    setWidth(320, 680);
    await openSandbox();
    expect(app().getAttribute("data-sheet")).toBe("closed");
    const tabs = Array.from(document.querySelectorAll(".tabs button:not(.sheet-toggle)"));
    const codeTab = tabs.find((b) => b.textContent === "Code") as HTMLButtonElement;
    expect(codeTab).toBeTruthy();
    fireEvent.click(codeTab);
    expect(app().getAttribute("data-sheet")).toBe("open");
    expect(document.querySelector(".panel")!.getAttribute("data-tab")).toBe("code");
    expect(panel().classList.contains("sec-code")).toBe(true);
    // Back in the demo the tab is gone and the sheet does not point at a hidden section.
    fireEvent.click(screen.getByTestId("mode-btn-replay"));
    expect(Array.from(document.querySelectorAll(".tabs button")).some((b) => b.textContent === "Code")).toBe(false);
    expect(document.querySelector(".panel")!.getAttribute("data-tab")).not.toBe("code");
  });

  it("speaks the chosen language and stores nothing", async () => {
    window.history.replaceState(null, "", "/?lang=zh-CN");
    await openSandbox();
    expect(screen.getByTestId("code-mode-full").textContent).toBe("整楼脚本");
    expect(screen.getByTestId("code-mode-incremental").textContent).toBe("最近一步增量");
    expect(screen.getByTestId("code-format-ai-handoff").textContent).toBe("AI 交接包");
    mode("incremental");
    expect(notes()).toContain("还没有记录到你的编辑");
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });
});

describe("WP3: code panel details found in review", () => {
  it("every format x mode shows exactly the generator's text, line for line", () => {
    const session = createPresetSession();
    const baseline = session.trace.length;
    updateSandboxRoom(session, 0, "f1-cafe", { width: 10 });
    const building = session.building!;
    const userSteps = session.trace.slice(baseline);
    render(<I18nProvider><CodePanel building={building} userSteps={userSteps} selectedRoom={null} /></I18nProvider>);
    for (const f of CODE_FORMATS) {
      for (const m of CODE_MODES) {
        format(f);
        mode(m);
        const g = generateModelingCode({ building, format: f, mode: m, steps: userSteps });
        expect(codeText()).toBe(g.code);
        // Marked lines are real line ranges of the generator, never outside it.
        const allowed = new Set(g.lineRanges.flatMap((r) => Array.from({ length: r.endLine - r.startLine + 1 }, (_, i) => r.startLine + i)));
        const latest = marked("latest").map((l) => Number(l.getAttribute("data-line")));
        expect(latest.length).toBeGreaterThan(0);
        for (const n of latest) expect(allowed.has(n)).toBe(true);
      }
    }
  });

  it("a building with a custom id shows the generator's warning, in the page language", () => {
    const building = { ...createPresetSession().building!, id: "my-own-id" };
    render(<I18nProvider><CodePanel building={building} userSteps={[]} selectedRoom={null} /></I18nProvider>);
    expect(generateModelingCode({ building, format: "mcp-json" }).notes).toHaveLength(1);
    expect(notes()).toContain("custom id");
  });

  it("resetting to the preset or importing the replay is a new starting point, not a latest edit; a violation or repair is", async () => {
    await openSandbox();
    fireEvent.click(screen.getByTestId("trigger-oob"));
    expect(marked("latest").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId("auto-repair-btn"));
    mode("incremental");
    expect((JSON.parse(codeText()) as McpToolCall[]).length).toBe(1);

    fireEvent.click(screen.getByTestId("sandbox-reset-btn"));
    expect(JSON.parse(codeText())).toEqual([]);
    mode("full");
    expect(marked("latest")).toHaveLength(0);

    fireEvent.click(screen.getByTestId("sandbox-import-btn"));
    expect(marked("latest")).toHaveLength(0);
    mode("incremental");
    expect(JSON.parse(codeText())).toEqual([]);
    expect(app().getAttribute("data-rebuild-steps")).toBe("0");
  });

  it("adding a floor marks its upsert_floor line in the whole-building code", async () => {
    await openSandbox();
    openMore();
    fireEvent.click(screen.getByTestId("plan-add-floor"));
    const latest = marked("latest");
    expect(latest).toHaveLength(1);
    expect(lineText(latest[0]!)).toContain("upsert_floor");
  });

  it.each([["zh-HK", "整幢腳本", "複製代碼"], ["ca", "Tot l’edifici", "Copia el codi"]])("speaks %s", async (lang, full, copy) => {
    window.history.replaceState(null, "", `/?lang=${lang}`);
    await openSandbox();
    expect(screen.getByTestId("code-mode-full").textContent).toBe(full);
    expect(screen.getByTestId("code-copy").textContent).toBe(copy);
  });
});

describe("WP3: editing from the 3D view goes through the same model and history", () => {
  it("with an earlier step on screen 3D dragging is held back, and the switch first returns to the current model", async () => {
    const s = await openSandbox();
    fireEvent.click(screen.getByTestId("trigger-oob"));
    pick3d(s, "0/f1-cafe");
    fireEvent.click(screen.getByTestId("edit3d-drag-toggle"));
    expect(s.editModes.at(-1)!.enabled).toBe(true);
    // Look at an earlier step.
    const stepButtons = document.querySelectorAll<HTMLElement>("ol.steps li button");
    fireEvent.click(stepButtons[stepButtons.length - 2]!);
    pick3d(s, "0/f1-cafe");
    expect(s.editModes.at(-1)!.enabled).toBe(false);
    const toggle = screen.getByTestId("edit3d-drag-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(s.editModes.at(-1)!.enabled).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  it("the quick bar appears only with a selected room; drag edit is off until switched on", async () => {
    const s = await openSandbox();
    expect(screen.queryByTestId("edit3d-bar")).toBeNull();
    expect(s.editModes.some((m) => m.enabled)).toBe(false);
    pick3d(s, "0/f1-cafe");
    expect(screen.getByTestId("edit3d-bar")).toBeTruthy();
    const toggle = screen.getByTestId("edit3d-drag-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(s.editModes.some((m) => m.enabled)).toBe(false);

    // Off: a commit from the view (there should be none) is not written.
    const before = geometry(s.room3d("f1-cafe"));
    act(() => { s.cb().onCommitRoomPatch?.(0, "f1-cafe", { x: 6, y: 0 }); });
    expect(geometry(s.room3d("f1-cafe"))).toEqual(before);

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(s.editModes.at(-1)).toEqual({ enabled: true, grid: 0.25 });
    expect(screen.getByTestId("edit3d-size").textContent).toBe("11 × 7 m");
    fireEvent.click(toggle);
    expect(s.editModes.at(-1)!.enabled).toBe(false);
  });

  it("a 3D drag commits once on release: model, 2D plan, code panel and undo/redo all follow", async () => {
    const s = await openSandbox();
    pick3d(s, "0/f1-cafe");
    fireEvent.click(screen.getByTestId("edit3d-drag-toggle"));
    const steps = () => document.querySelectorAll("ol.steps li").length;
    const before = steps();

    // While dragging: only a preview, shown in the bar; nothing is written.
    act(() => { s.cb().onEditPreview?.({ x: 5, y: 0, width: 9, depth: 7 }); });
    expect(screen.getByTestId("edit3d-size").textContent).toBe("9 × 7 m · x 5, y 0");
    expect(steps()).toBe(before);
    expect(geometry(s.room3d("f1-cafe"))).toEqual({ x: 5, y: 0, width: 11, depth: 7 });

    act(() => { s.cb().onEditPreview?.(null); s.cb().onCommitRoomPatch?.(0, "f1-cafe", { x: 5, y: 0, width: 9, depth: 7 }); });
    expect(steps()).toBe(before + 1);
    expect(geometry(s.room3d("f1-cafe"))).toEqual({ x: 5, y: 0, width: 9, depth: 7 });
    expect(screen.getByTestId("plan-room-f1-cafe").textContent).toContain("9×7 m");
    mode("incremental");
    const inc = JSON.parse(codeText()) as McpToolCall[];
    expect(inc).toEqual([{ tool: "modify_room", args: { floorLevel: 0, id: "f1-cafe", patch: { x: 5, y: 0, width: 9, depth: 7 } } }]);

    fireEvent.click(screen.getByTestId("plan-undo"));
    expect(geometry(s.room3d("f1-cafe"))).toEqual({ x: 5, y: 0, width: 11, depth: 7 });
    expect(JSON.parse(codeText())).toEqual([]);
    fireEvent.click(screen.getByTestId("plan-redo"));
    expect(geometry(s.room3d("f1-cafe"))).toEqual({ x: 5, y: 0, width: 9, depth: 7 });
    expect(JSON.parse(codeText())).toEqual([]); // a redo is a rebuild, not a new edit
  });

  it("the quick bar rotates the selected room by 90 degrees and back, as one undoable step each", async () => {
    const s = await openSandbox();
    pick3d(s, "0/f1-cafe");
    const start = s.room3d("f1-cafe")!;
    fireEvent.click(screen.getByTestId("edit3d-rotate-cw"));
    const turned = s.room3d("f1-cafe")!;
    expect([turned.width, turned.depth]).toEqual([start.depth, start.width]);
    mode("incremental");
    expect((JSON.parse(codeText()) as McpToolCall[])[0]!.tool).toBe("modify_room");
    fireEvent.click(screen.getByTestId("edit3d-rotate-ccw"));
    expect(geometry(s.room3d("f1-cafe"))).toEqual(geometry(start));
    expect(s.room3d("f1-cafe")!.openings.map((o) => o.id).sort()).toEqual(start.openings.map((o) => o.id).sort());
    fireEvent.click(screen.getByTestId("plan-undo"));
    expect([s.room3d("f1-cafe")!.width, s.room3d("f1-cafe")!.depth]).toEqual([start.depth, start.width]);
  });

  it("leaving Free Build switches 3D editing off, and coming back starts with it off", async () => {
    const s = await openSandbox();
    pick3d(s, "0/f1-cafe");
    fireEvent.click(screen.getByTestId("edit3d-drag-toggle"));
    expect(s.editModes.at(-1)!.enabled).toBe(true);
    fireEvent.click(screen.getByTestId("mode-btn-replay"));
    expect(s.editModes.at(-1)!.enabled).toBe(false);
    expect(screen.queryByTestId("edit3d-bar")).toBeNull();
    expect(screen.queryByTestId("code-panel")).toBeNull();
    fireEvent.click(screen.getByTestId("mode-btn-sandbox"));
    pick3d(s, "0/f1-cafe");
    expect(screen.getByTestId("edit3d-drag-toggle").getAttribute("aria-pressed")).toBe("false");
    expect(s.editModes.at(-1)!.enabled).toBe(false);
  });
});

describe("WP3 red lines: the demo replay and live mode stay read-only", () => {
  it("replay workspace: no code panel, no Code tab, no 3D quick bar, edit mode never on, commits ignored", async () => {
    const s = await openReplay();
    const first = s.rooms3d()[0]!;
    pick3d(s, first.key);
    expect(screen.queryByTestId("code-panel")).toBeNull();
    expect(screen.queryByTestId("edit3d-bar")).toBeNull();
    expect(Array.from(document.querySelectorAll(".tabs button")).some((b) => b.textContent === "Code")).toBe(false);
    expect(s.editModes.some((m) => m.enabled)).toBe(false);
    const shown = s.models.length;
    act(() => { s.cb().onCommitRoomPatch?.(first.floorLevel, first.roomId, { x: first.x + 1, y: first.y }); });
    expect(s.models.length).toBe(shown);
    expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9");
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it("live mode: no code panel, no 3D quick bar, edit mode never on, commits ignored, nothing stored", async () => {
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
    const room = v.models.at(-1)!.rooms[0]!;
    act(() => { v.cb().onPick(room.key); });

    expect(screen.queryByTestId("code-panel")).toBeNull();
    expect(screen.queryByTestId("edit3d-bar")).toBeNull();
    expect(Array.from(document.querySelectorAll(".tabs button")).some((b) => b.textContent === "Code")).toBe(false);
    expect(v.editModes.some((m) => m.enabled)).toBe(false);
    const shown = v.models.length;
    act(() => { v.cb().onCommitRoomPatch?.(room.floorLevel, room.roomId, { x: room.x + 1, y: room.y }); });
    expect(v.models.length).toBe(shown);
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });
});

describe("WP3: code panel helpers", () => {
  const session = createPresetSession();
  const building = session.building!;

  it("names the download after the building, the mode and the format", () => {
    const name = (f: "mcp-json" | "typescript" | "ai-handoff", m: "full" | "incremental") =>
      codeDownloadPayload(building, generateModelingCode({ building, format: f, mode: m })).filename;
    expect(name("mcp-json", "full")).toMatch(/^[a-z0-9-]+\.mcp\.json$/);
    expect(name("typescript", "full")).toMatch(/^[a-z0-9-]+\.ts$/);
    expect(name("ai-handoff", "full")).toMatch(/^[a-z0-9-]+\.handoff\.md$/);
    expect(name("mcp-json", "incremental")).toMatch(/\.latest\.mcp\.json$/);
    const p = codeDownloadPayload(building, generateModelingCode({ building, format: "ai-handoff" }));
    expect(p.mimeType).toBe("text/markdown");
    expect(p.content).toBe(generateModelingCode({ building, format: "ai-handoff" }).code);
  });

  it("highlightLines: no user steps means no latest mark; a selection wins over the latest mark on the same line", () => {
    const s = createPresetSession();
    const baseline = s.trace.length;
    const full = () => generateModelingCode({ building: s.building!, format: "mcp-json", steps: s.trace.slice(baseline) });
    expect(highlightLines(full(), [], null).size).toBe(0);

    updateSandboxRoom(s, 0, "f1-cafe", { width: 10 });
    const user = s.trace.slice(baseline);
    const g = full();
    const latest = highlightLines(g, user, null);
    expect([...latest.values()]).toEqual(["latest"]);
    const line = [...latest.keys()][0]!;
    expect(g.code.split("\n")[line - 1]).toContain('"f1-cafe"');
    expect(highlightLines(g, user, { floorLevel: 0, roomId: "f1-cafe" }).get(line)).toBe("selected");
    const other = highlightLines(g, user, { floorLevel: 0, roomId: "f1-lobby" });
    expect(other.get(line)).toBe("latest");
    expect([...other.values()].filter((m) => m === "selected")).toHaveLength(1);
  });
});
