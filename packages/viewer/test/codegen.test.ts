import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import ts from "typescript";
import { BuildingSchema, ModelingSession, parseBuilding, validateBuilding, type Building } from "@arch-agent-studio/core";
import {
  CodegenReplayError, MAX_ROOMS_PER_BATCH, buildingToMcpCalls, generateModelingCode, inlineJson, lastMutatingStep,
  needsExplicitBuildingId, replayMcpCalls, stepToMcpCall, stepsToMcpCalls, type CodeLineRange, type McpToolCall,
} from "../src/model/codegen.js";
import { createPresetSession } from "../src/model/sandbox.js";
import { parseReplay } from "../src/model/steps.js";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../replay-public/replays");
const RECORDING_IDS = ["sydney-corner-cafe", "urban-courtyard-house", "arch-studio-gallery", "community-library-hub"];

/** The building at the end of a real recording, exactly as recorded. */
function recordedBuilding(id: string): Building {
  const doc = parseReplay(JSON.parse(readFileSync(path.join(DIR, `${id}.json`), "utf8")));
  const last = doc.steps[doc.steps.length - 1]!.buildingSnapshot;
  if (!last) throw new Error(`${id}: no final building`);
  return last;
}

const LS = String.fromCharCode(0x2028);
const TRICKY_NAME = `He said "hi" \\ back\nsecond line\t'quoted' \${not} \`tick\` </script> ${LS} 中文 é`;

/** Basement, a gap in the levels, an empty floor, custom heights, a lift, awkward strings, a custom id. */
function edgeBuilding(): Building {
  return parseBuilding({
    id: "custom-id-01",
    name: 'Edge "Case" Tower\\',
    description: "Line one\nLine two with \"quotes\" and a backslash \\",
    footprint: { width: 30.5, depth: 18.25 },
    floorHeight: 4.5,
    floors: [
      { level: -1, name: "B1 Parking", height: 2.8, rooms: [
        { id: "b1-stair", name: "Stair", type: "stair", x: 0, y: 0, width: 3, depth: 5, hasLift: true },
      ] },
      { level: 0, name: "1F", rooms: [
        { id: "g-stair", name: "Stair", type: "stair", x: 0, y: 0, width: 3, depth: 5, hasLift: false, openings: [] },
        { id: "g-hall", name: TRICKY_NAME, type: "lobby", x: 3, y: 0, width: 10.75, depth: 8, openings: [
          { id: "d1", kind: "door", wall: "south", offset: 1, width: 1.2, height: 2.1 },
          { id: "w1", kind: "window", wall: "north", offset: 0.5, width: 2 },
          { id: "w2", kind: "window", wall: "east", offset: 3, width: 1.5, height: 1.4 },
        ] },
      ] },
      { level: 1, name: "Mezzanine", rooms: [] },
      { level: 3, name: "4F", height: 6, rooms: [
        { id: "top", name: "Out of bounds on purpose", type: "studio", x: 25, y: 10, width: 12, depth: 12 },
      ] },
    ],
  });
}

function roundTrip(b: Building, opts?: Parameters<typeof buildingToMcpCalls>[1]): Building | null {
  return replayMcpCalls(buildingToMcpCalls(b, opts)).building;
}

describe("codegen: whole-building round trip", () => {
  it.each(RECORDING_IDS)("real recording %s rebuilds to exactly the recorded building", (id) => {
    const b = recordedBuilding(id);
    expect(BuildingSchema.safeParse(b).success).toBe(true);
    expect(roundTrip(b)).toEqual(b);
    expect(roundTrip(b, { batch: false })).toEqual(b);
    // These ids are the ones derived from the names, so the calls are valid for the real MCP server too.
    expect(needsExplicitBuildingId(b)).toBe(false);
    expect(buildingToMcpCalls(b)[0]!.args).not.toHaveProperty("id");
  });

  it("the sandbox preset building round-trips", () => {
    const b = createPresetSession().building!;
    expect(roundTrip(b)).toEqual(b);
    expect(roundTrip(b, { batch: false, validate: false })).toEqual(b);
  });

  it("the edge building round-trips: basement, level gap, empty floor, custom heights, hasLift, awkward strings, custom id", () => {
    const b = edgeBuilding();
    const out = roundTrip(b);
    expect(out).toEqual(b);
    expect(out!.floors.map((f) => f.level)).toEqual([-1, 0, 1, 3]);
    expect(out!.floors[0]!.rooms[0]!.hasLift).toBe(true);
    expect(out!.floors[1]!.rooms[0]).toHaveProperty("openings", []);
    expect(out!.floors[1]!.rooms[1]!.name).toBe(TRICKY_NAME);
    expect(roundTrip(b, { batch: false })).toEqual(b);
  });

  it("a building with no floors, and one whose only floors are not level 0, round-trip", () => {
    const none = parseBuilding({ id: "empty", name: "Empty", footprint: { width: 5, depth: 5 }, floorHeight: 3.2, floors: [] });
    expect(roundTrip(none)).toEqual(none);
    const high = parseBuilding({ id: "high", name: "High", footprint: { width: 5, depth: 5 }, floorHeight: 3.2, floors: [
      { level: -2, name: "B2", rooms: [] }, { level: 2, name: "3F", rooms: [] },
    ] });
    expect(roundTrip(high)).toEqual(high);
    expect(buildingToMcpCalls(high)[0]!.args.floorsCount).toBe(0);
  });

  it("a floor with more rooms than one batch allows is split and still round-trips", () => {
    const rooms = Array.from({ length: MAX_ROOMS_PER_BATCH + 5 }, (_, i) => ({
      id: `r${i}`, name: `Room ${i}`, type: "office" as const, x: i * 2, y: 0, width: 2, depth: 2,
    }));
    const b = parseBuilding({ id: "big", name: "Big", footprint: { width: 500, depth: 5 }, floorHeight: 3.2, floors: [{ level: 0, name: "1F", rooms }] });
    const calls = buildingToMcpCalls(b);
    expect(calls.filter((c) => c.tool === "add_rooms_batch").map((c) => (c.args.rooms as unknown[]).length)).toEqual([MAX_ROOMS_PER_BATCH, 5]);
    expect(replayMcpCalls(calls).building).toEqual(b);
  });
});

describe("codegen: the rebuild is minimal and ordered", () => {
  it("emits create_building, then upsert_floor only where needed, then rooms by level, then validate_layout", () => {
    const calls = buildingToMcpCalls(edgeBuilding());
    expect(calls.map((c) => c.tool)).toEqual([
      "create_building", "upsert_floor", "upsert_floor", "upsert_floor",
      "add_rooms_batch", "add_rooms_batch", "add_rooms_batch", "validate_layout",
    ]);
    // Levels 0 and 1 exist, so two default floors are created; level 0 keeps its default name and needs no upsert.
    expect(calls[0]!.args).toMatchObject({ id: "custom-id-01", floorsCount: 2, floorHeight: 4.5 });
    expect(calls.slice(1, 4).map((c) => c.args)).toEqual([
      { level: -1, name: "B1 Parking", height: 2.8 },
      { level: 1, name: "Mezzanine" },
      { level: 3, name: "4F", height: 6 },
    ]);
    expect(calls.slice(4, 7).map((c) => c.args.floorLevel)).toEqual([-1, 0, 3]);
  });

  it("leaves out defaults: a one-floor building at the default height is a single short create_building", () => {
    const b = parseBuilding({ id: "tiny-house", name: "Tiny House", footprint: { width: 6, depth: 4 }, floorHeight: 3.2, floors: [{ level: 0, name: "1F", rooms: [] }] });
    expect(buildingToMcpCalls(b)).toEqual([
      { tool: "create_building", args: { name: "Tiny House", width: 6, depth: 4 } },
      { tool: "validate_layout", args: {} },
    ]);
    expect(buildingToMcpCalls(b, { validate: false })).toHaveLength(1);
  });

  it("does not mutate the building and does not share objects with it", () => {
    const b = edgeBuilding();
    const copy = JSON.parse(JSON.stringify(b)) as Building;
    const calls = buildingToMcpCalls(b);
    const firstRoom = (calls.find((c) => c.tool === "add_rooms_batch")!.args.rooms as { x: number }[])[0]!;
    firstRoom.x = 123;
    expect(b).toEqual(copy);
  });
});

describe("codegen: replayMcpCalls reports failures", () => {
  it("throws with the index of an unknown tool", () => {
    const calls: McpToolCall[] = [{ tool: "create_building", args: { name: "A", width: 5, depth: 5 } }, { tool: "paint_walls", args: {} }];
    expect(() => replayMcpCalls(calls)).toThrow(CodegenReplayError);
    try { replayMcpCalls(calls); } catch (e) { expect(e).toMatchObject({ callIndex: 1, tool: "paint_walls" }); }
  });

  it("throws when a call is refused by the core (missing floor, duplicate id, no building) or malformed", () => {
    const create: McpToolCall = { tool: "create_building", args: { name: "A", width: 5, depth: 5 } };
    const room = { id: "r", name: "R", type: "office", x: 0, y: 0, width: 2, depth: 2 };
    expect(() => replayMcpCalls([create, { tool: "add_room", args: { floorLevel: 7, ...room } }])).toThrow(/#1 \(add_room\) was refused/);
    expect(() => replayMcpCalls([create, { tool: "add_room", args: { floorLevel: 0, ...room } }, { tool: "add_room", args: { floorLevel: 0, ...room } }])).toThrow(/#2/);
    expect(() => replayMcpCalls([{ tool: "validate_layout", args: {} }])).toThrow(/#0 \(validate_layout\) was refused/);
    expect(() => replayMcpCalls([create, { tool: "add_rooms_batch", args: { floorLevel: 0 } }])).toThrow(/"rooms" array/);
    expect(() => replayMcpCalls([create, { tool: "delete_room", args: { floorLevel: "0", id: "r" } }])).toThrow(/numeric "floorLevel"/);
  });

  it("runs every modeling tool and lets read-only tools through", () => {
    const s = replayMcpCalls([
      { tool: "create_building", args: { name: "A", width: 10, depth: 10 } },
      { tool: "upsert_floor", args: { level: 1, name: "Up" } },
      { tool: "add_room", args: { floorLevel: 0, id: "a", name: "A", type: "office", x: 0, y: 0, width: 3, depth: 3 } },
      { tool: "add_rooms_batch", args: { floorLevel: 1, rooms: [{ id: "b", name: "B", type: "office", x: 0, y: 0, width: 3, depth: 3 }] } },
      { tool: "modify_room", args: { floorLevel: 0, id: "a", patch: { width: 4 } } },
      { tool: "delete_room", args: { floorLevel: 1, id: "b" } },
      { tool: "get_scene_state", args: {} },
      { tool: "validate_layout", args: {} },
    ]);
    expect(s.building!.floors.map((f) => f.rooms.map((r) => [r.id, r.width]))).toEqual([[["a", 4]], []]);
    expect(s.trace).toHaveLength(8);
  });
});

describe("codegen: steps to calls", () => {
  function editedSession(): ModelingSession {
    const s = new ModelingSession();
    s.createBuilding({ name: "Steps", width: 12, depth: 8 });
    s.addRoom(0, { id: "a", name: "A", type: "office", x: 0, y: 0, width: 4, depth: 4 });
    s.validateLayout();
    s.addRoom(0, { id: "a", name: "Duplicate", type: "office", x: 5, y: 0, width: 4, depth: 4 }); // refused
    s.modifyRoom(0, "a", { x: 2, openings: [{ id: "d", kind: "door", wall: "south", offset: 1, width: 1 }] });
    s.recordRead("get_scene_state", {}, "read");
    return s;
  }

  it("keeps only the steps that changed the building", () => {
    const s = editedSession();
    expect(s.trace.map((t) => [t.ok, t.mutated])).toEqual([[true, true], [true, true], [true, false], [false, false], [true, true], [true, false]]);
    expect(stepToMcpCall(s.trace[2]!)).toBeNull();
    expect(stepToMcpCall(s.trace[3]!)).toBeNull();
    const calls = stepsToMcpCalls(s.trace);
    expect(calls.map((c) => c.tool)).toEqual(["create_building", "add_room", "modify_room"]);
    expect(calls[2]).toEqual({ tool: "modify_room", args: { floorLevel: 0, id: "a", patch: { x: 2, openings: [{ id: "d", kind: "door", wall: "south", offset: 1, width: 1 }] } } });
    expect(lastMutatingStep(s.trace)!.stepIndex).toBe(4);
    expect(lastMutatingStep([])).toBeUndefined();
  });

  it("replaying the extracted calls gives the session's building, and the calls are copies", () => {
    const s = editedSession();
    const calls = stepsToMcpCalls(s.trace);
    expect(replayMcpCalls(calls).building).toEqual(s.building);
    (calls[2]!.args.patch as { x: number }).x = 99;
    expect((s.trace[4]!.args.patch as { x: number }).x).toBe(2);
  });

  it.each(RECORDING_IDS)("the mutating steps of real recording %s replay to its final building", (id) => {
    const doc = parseReplay(JSON.parse(readFileSync(path.join(DIR, `${id}.json`), "utf8")));
    expect(replayMcpCalls(stepsToMcpCalls(doc.steps)).building).toEqual(recordedBuilding(id));
  });
});

/** Compile generated TypeScript (syntax errors fail the test) and run it against the real core. */
function runGenerated(code: string, exportName: "buildModel" | "applyLastEdit"): (...a: unknown[]) => unknown {
  const out = ts.transpileModule(code, {
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: true },
  });
  expect(out.diagnostics ?? []).toEqual([]);
  const exports: Record<string, unknown> = {};
  const requireCore = (name: string) => {
    if (name !== "@arch-agent-studio/core") throw new Error(`unexpected import ${name}`);
    return { ModelingSession };
  };
  new Function("exports", "require", out.outputText)(exports, requireCore);
  return exports[exportName] as (...a: unknown[]) => unknown;
}

function linesOf(code: string, r: CodeLineRange): string[] {
  return code.split("\n").slice(r.startLine - 1, r.endLine);
}

describe("codegen: mcp-json", () => {
  it("parses back to exactly the calls, for full and incremental", () => {
    const b = edgeBuilding();
    const full = generateModelingCode({ building: b, format: "mcp-json" });
    expect(full.mode).toBe("full");
    expect(JSON.parse(full.code)).toEqual(full.calls);
    expect(full.calls).toEqual(buildingToMcpCalls(b));
    expect(replayMcpCalls(JSON.parse(full.code) as McpToolCall[]).building).toEqual(b);
    expect(full.code.endsWith("]\n")).toBe(true);

    const perRoom = generateModelingCode({ building: b, format: "mcp-json", batch: false });
    expect(perRoom.calls.some((c) => c.tool === "add_room")).toBe(true);
    expect(JSON.parse(perRoom.code)).toEqual(perRoom.calls);
  });

  it("is deterministic and every line range points at its own call or room", () => {
    const b = recordedBuilding("sydney-corner-cafe");
    const a = generateModelingCode({ building: b, format: "mcp-json" });
    expect(generateModelingCode({ building: b, format: "mcp-json" }).code).toBe(a.code);

    const callRanges = a.lineRanges.filter((r) => r.kind === "call");
    expect(callRanges.map((r) => r.callIndex)).toEqual(a.calls.map((_, i) => i));
    for (const r of callRanges) {
      expect(linesOf(a.code, r)[0]).toContain(`"tool": "${r.tool}"`);
      expect(r.endLine).toBeGreaterThanOrEqual(r.startLine);
    }
    const roomRanges = a.lineRanges.filter((r) => r.kind === "room");
    expect(roomRanges.map((r) => r.roomId)).toEqual(b.floors.flatMap((f) => f.rooms.map((rm) => rm.id)));
    for (const r of roomRanges) {
      expect(r.startLine).toBe(r.endLine);
      const room = JSON.parse(linesOf(a.code, r)[0]!.replace(/,$/, "")) as { id: string };
      expect(room.id).toBe(r.roomId);
      const floor = b.floors.find((f) => f.level === r.floorLevel)!;
      expect(floor.rooms.some((rm) => rm.id === r.roomId)).toBe(true);
      const owner = callRanges[r.callIndex]!;
      expect(r.startLine).toBeGreaterThan(owner.startLine);
      expect(r.endLine).toBeLessThan(owner.endLine);
    }
  });

  it("incremental with no edit yet is an empty array with a note", () => {
    const g = generateModelingCode({ building: edgeBuilding(), format: "mcp-json", mode: "incremental" });
    expect(JSON.parse(g.code)).toEqual([]);
    expect(g.calls).toEqual([]);
    expect(g.lineRanges).toEqual([]);
    expect(g.notes.join(" ")).toMatch(/No edit/);
  });
});

describe("codegen: typescript", () => {
  it.each([...RECORDING_IDS, "preset", "edge"])("the full script for %s compiles, runs and rebuilds the building", (id) => {
    const b = id === "preset" ? createPresetSession().building! : id === "edge" ? edgeBuilding() : recordedBuilding(id);
    const g = generateModelingCode({ building: b, format: "typescript" });
    expect(g.code).toContain('import { ModelingSession } from "@arch-agent-studio/core";');
    const session = runGenerated(g.code, "buildModel")() as ModelingSession;
    expect(session.building).toEqual(b);
    expect(session.trace.every((s) => s.ok)).toBe(true);
  });

  it("awkward strings cannot break out of the generated code", () => {
    const b = parseBuilding({
      id: "x", name: '"); throw new Error("injected"); ("', description: "*/ `${process.exit(1)}` //\n\\",
      footprint: { width: 9, depth: 9 }, floorHeight: 3.2,
      floors: [{ level: 0, name: "1F", rooms: [{ id: "r", name: TRICKY_NAME, type: "office", x: 0, y: 0, width: 3, depth: 3 }] }],
    });
    const g = generateModelingCode({ building: b, format: "typescript" });
    // The comment line that quotes the building name stays one line, and no raw line separator is left anywhere.
    expect(g.code.split("\n")[1]!.startsWith("// Rebuilds ")).toBe(true);
    expect(g.code.includes(LS)).toBe(false);
    const session = runGenerated(g.code, "buildModel")() as ModelingSession;
    expect(session.building).toEqual(b);
    expect(inlineJson(`a${LS}b`)).toBe('"a\\u2028b"');
    expect(JSON.parse(inlineJson(TRICKY_NAME))).toBe(TRICKY_NAME);
    expect(inlineJson({ a: -0, b: undefined, c: [], d: {}, e: null })).toBe('{ "a": 0, "c": [], "d": {}, "e": null }');
  });

  it("line ranges are exact: each call's lines start with its session method and each room line holds that room", () => {
    const b = edgeBuilding();
    const g = generateModelingCode({ building: b, format: "typescript" });
    const method: Record<string, string> = {
      create_building: "session.createBuilding(", upsert_floor: "session.upsertFloor(", add_rooms_batch: "session.addRoomsBatch(", validate_layout: "session.validateLayout(",
    };
    const callRanges = g.lineRanges.filter((r) => r.kind === "call");
    expect(callRanges).toHaveLength(g.calls.length);
    for (const r of callRanges) expect(linesOf(g.code, r)[0]!.trim().startsWith(method[r.tool]!)).toBe(true);
    // Call ranges tile the function body with no gap and no overlap.
    for (let i = 1; i < callRanges.length; i++) expect(callRanges[i]!.startLine).toBe(callRanges[i - 1]!.endLine + 1);

    const roomRanges = g.lineRanges.filter((r) => r.kind === "room");
    expect(roomRanges.map((r) => [r.floorLevel, r.roomId])).toEqual(b.floors.flatMap((f) => f.rooms.map((rm) => [f.level, rm.id])));
    for (const r of roomRanges) {
      const room = JSON.parse(linesOf(g.code, r).join("").trim().replace(/,$/, "")) as { id: string };
      expect(room.id).toBe(r.roomId);
    }

    const perRoom = generateModelingCode({ building: b, format: "typescript", batch: false });
    const one = perRoom.lineRanges.find((r) => r.kind === "room" && r.roomId === "g-hall")!;
    expect(linesOf(perRoom.code, one)).toHaveLength(1);
    expect(linesOf(perRoom.code, one)[0]).toContain('session.addRoom(0, { "id": "g-hall"');
    expect((runGenerated(perRoom.code, "buildModel")() as ModelingSession).building).toEqual(b);
  });

  it("incremental: applyLastEdit holds only the latest edit and applying it to the previous model gives the current one", () => {
    const session = createPresetSession();
    const before = session.building!;
    const room = before.floors[0]!.rooms[0]!;
    session.modifyRoom(0, room.id, { x: room.x + 0.25, name: 'Moved "room"' });
    session.validateLayout();

    const g = generateModelingCode({ building: session.building!, format: "typescript", mode: "incremental", steps: session.trace });
    expect(g.calls).toEqual([{ tool: "modify_room", args: { floorLevel: 0, id: room.id, patch: { x: room.x + 0.25, name: 'Moved "room"' } } }]);
    expect(g.code).toContain('import type { ModelingSession } from "@arch-agent-studio/core";');
    expect(g.lineRanges).toEqual([
      expect.objectContaining({ kind: "call", callIndex: 0, tool: "modify_room", floorLevel: 0 }),
      expect.objectContaining({ kind: "room", callIndex: 0, roomId: room.id, floorLevel: 0 }),
    ]);
    expect(linesOf(g.code, g.lineRanges[1]!)[0]).toContain("session.modifyRoom(0,");

    const previous = replayMcpCalls(buildingToMcpCalls(before));
    runGenerated(g.code, "applyLastEdit")(previous);
    expect(previous.building).toEqual(session.building);

    for (const [edit, text] of [
      [() => session.deleteRoom(0, room.id), "session.deleteRoom(0,"],
      [() => session.addRoom(0, { id: "new-room", name: "New", type: "office", x: 0, y: 0, width: 2, depth: 2 }), "session.addRoom(0,"],
      [() => session.upsertFloor({ level: 5, name: "Roof" }), "session.upsertFloor("],
    ] as const) {
      const prior = replayMcpCalls(buildingToMcpCalls(session.building!));
      edit();
      const inc = generateModelingCode({ building: session.building!, format: "typescript", mode: "incremental", steps: session.trace });
      expect(inc.code).toContain(text);
      runGenerated(inc.code, "applyLastEdit")(prior);
      expect(prior.building).toEqual(session.building);
    }
  });

  it("incremental with no edit compiles to an empty function", () => {
    const g = generateModelingCode({ building: edgeBuilding(), format: "typescript", mode: "incremental", steps: [] });
    expect(g.code).toContain("// No edit yet.");
    expect(runGenerated(g.code, "applyLastEdit")(new ModelingSession())).toBeUndefined();
  });
});

describe("codegen: ai-handoff", () => {
  function brokenSession(): ModelingSession {
    const s = new ModelingSession();
    s.createBuilding({ name: "Handoff House", width: 10, depth: 8 });
    s.addRoomsBatch(0, [
      { id: "a", name: "A", type: "office", x: 0, y: 0, width: 5, depth: 4 },
      { id: "b", name: "B", type: "office", x: 5, y: 0, width: 5, depth: 4 },
    ]);
    s.modifyRoom(0, "b", { x: 3 }); // now overlaps a
    return s;
  }

  it("full: has the summary, every validation issue, the latest edit and rebuild calls that work", () => {
    const s = brokenSession();
    const b = s.building!;
    const report = validateBuilding(b);
    expect(report.valid).toBe(false);
    const g = generateModelingCode({ building: b, format: "ai-handoff", steps: s.trace });

    expect(g.code).toContain('- name: "Handoff House" (id "handoff-house")');
    expect(g.code).toContain("- footprint: 10 x 8 m");
    expect(g.code).toContain(`FAILED: ${report.errorCount} error(s), ${report.warningCount} warning(s).`);
    for (const issue of report.issues) expect(g.code).toContain(`[${issue.severity}] ${issue.code}`);
    expect(g.code).toContain("ROOM_OVERLAP");
    expect(g.code).toContain("## Latest edit\nStep 2: Modified room \"b\"");
    expect(g.code).toContain('{ "tool": "modify_room", "args": { "floorLevel": 0, "id": "b", "patch": { "x": 3 } } }');

    const blocks = [...g.code.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => m[1]!);
    expect(blocks).toHaveLength(2);
    expect(JSON.parse(blocks[0]!)).toEqual({ tool: "modify_room", args: { floorLevel: 0, id: "b", patch: { x: 3 } } });
    expect(JSON.parse(blocks[1]!)).toEqual(g.calls);
    expect(replayMcpCalls(JSON.parse(blocks[1]!) as McpToolCall[]).building).toEqual(b);

    for (const r of g.lineRanges.filter((x) => x.kind === "call")) expect(linesOf(g.code, r)[0]).toContain(`"tool": "${r.tool}"`);
    expect(g.lineRanges.filter((x) => x.kind === "room").map((x) => x.roomId)).toEqual(["a", "b"]);
  });

  it("incremental: only the latest edit, no rebuild block; a clean model says it passed", () => {
    const s = brokenSession();
    s.modifyRoom(0, "b", { x: 5 });
    const g = generateModelingCode({ building: s.building!, format: "ai-handoff", mode: "incremental", steps: s.trace });
    expect(g.code).not.toContain("## Rebuild from nothing");
    expect(g.calls).toEqual([{ tool: "modify_room", args: { floorLevel: 0, id: "b", patch: { x: 5 } } }]);
    expect(g.code).not.toContain("FAILED");
    expect(g.lineRanges).toHaveLength(2);
    expect(linesOf(g.code, g.lineRanges[0]!)[0]).toContain('"patch": { "x": 5 }');

    const none = generateModelingCode({ building: s.building!, format: "ai-handoff" });
    expect(none.code).toContain("## Latest edit\nNone recorded.");
  });

  it("uses the validation report it is given", () => {
    const b = createPresetSession().building!;
    const g = generateModelingCode({ building: b, format: "ai-handoff", validation: { valid: true, errorCount: 0, warningCount: 0, issues: [] } });
    expect(g.code).toContain("Passed: no errors, no warnings.");
  });
});

describe("codegen: custom building id", () => {
  it("is carried only when it differs from the name's slug, with a note that the MCP server refuses it", () => {
    const b = edgeBuilding();
    expect(needsExplicitBuildingId(b)).toBe(true);
    for (const format of ["mcp-json", "typescript", "ai-handoff"] as const) {
      expect(generateModelingCode({ building: b, format }).notes.join(" ")).toMatch(/custom "id"/);
    }
    const plain = recordedBuilding("urban-courtyard-house");
    expect(generateModelingCode({ building: plain, format: "mcp-json" }).notes).toEqual([]);
  });
});

describe("codegen: review regressions", () => {
  function sessionWithRoom(): ModelingSession {
    const s = new ModelingSession();
    s.createBuilding({ name: "T", width: 20, depth: 10 });
    s.addRoomsBatch(0, [{ id: "r1", name: "Room", type: "office", x: 0, y: 0, width: 4, depth: 4 }]);
    return s;
  }

  it("a hostile tool name in the trace cannot break out of the generated comment", () => {
    const s = sessionWithRoom();
    const last = s.trace[s.trace.length - 1]!;
    const hostile = `x\nthrow new Error("pwned") // ${LS} */`;
    const g = generateModelingCode({
      building: s.building!, format: "typescript", mode: "incremental",
      steps: [...s.trace, { ...last, stepIndex: last.stepIndex + 1, toolName: hostile }],
    });
    for (const line of g.code.split("\n")) {
      if (line.includes("pwned")) expect(line.trimStart().startsWith("//")).toBe(true);
    }
    expect(g.code.includes(LS)).toBe(false);
    expect(() => runGenerated(g.code, "applyLastEdit")(new ModelingSession())).not.toThrow();
  });

  it("says so when the latest edit carries a text the session trace cut at 500 characters", () => {
    // The only text the core lets grow past 500 characters is the building description (up to 2000).
    const long = "n".repeat(600);
    const s = new ModelingSession();
    expect(s.createBuilding({ name: "T", width: 20, depth: 10, description: long }).ok).toBe(true);
    const inc = generateModelingCode({ building: s.building!, format: "mcp-json", mode: "incremental", steps: s.trace });
    expect(inc.notes.some((n) => n.includes("500 characters"))).toBe(true);
    expect(inc.code.includes(long)).toBe(false);
    // The full-building code is not affected: it carries the whole text and no such note.
    const full = generateModelingCode({ building: s.building!, format: "mcp-json", steps: s.trace });
    expect(full.notes.some((n) => n.includes("500 characters"))).toBe(false);
    expect(full.code.includes(long)).toBe(true);
    // An ordinary edit gets no note.
    expect(s.addRoomsBatch(0, [{ id: "r1", name: "Room", type: "office", x: 0, y: 0, width: 4, depth: 4 }]).ok).toBe(true);
    const plain = generateModelingCode({ building: s.building!, format: "mcp-json", mode: "incremental", steps: s.trace });
    expect(plain.notes).toEqual([]);
  });
});
