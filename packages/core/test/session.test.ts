import { describe, expect, it } from "vitest";
import { ArchError, ModelingSession, sanitizeArgs, type TraceStep } from "../src/index.js";
import { codes, room } from "./helpers.js";

function fixedSession() {
  let t = Date.UTC(2026, 11, 6, 0, 0, 0), c = 0;
  return new ModelingSession({ sessionId: "test", now: () => (t += 1000), clock: () => (c += 2.5) });
}

describe("ModelingSession", () => {
  it("closed loop: bad layout -> precise errors -> modify_room -> all green", () => {
    const s = fixedSession();
    expect(s.createBuilding({ name: "Loop", width: 20, depth: 10 }).ok).toBe(true);

    const added = s.addRoomsBatch(0, [room("lobby", 0, 0, 8, 6, { type: "lobby" }), room("office", 6, 0, 8, 6), room("meeting", 16, 6, 6, 4, { type: "meeting" })]);
    expect(added.ok).toBe(true);
    expect(added.validation.valid).toBe(false);
    const overlap = added.validation.issues.find((i) => i.code === "ROOM_OVERLAP")!;
    expect(overlap.roomIds).toEqual(["lobby", "office"]);
    expect(overlap.details).toEqual({ overlap: { x1: 6, y1: 0, x2: 8, y2: 6, area: 12, minShift: 2 } });
    const oob = added.validation.issues.find((i) => i.code === "OUT_OF_BOUNDS")!;
    expect(oob.roomIds).toEqual(["meeting"]);
    expect(oob.details).toMatchObject({ exceeds: { east: 2 } });

    const fix1 = s.modifyRoom(0, "office", { x: 8 });
    expect(codes(fix1.validation.issues)).not.toContain("ROOM_OVERLAP");
    expect(fix1.validation.valid).toBe(false);
    const fix2 = s.modifyRoom(0, "meeting", { x: 14, y: 6 });
    expect(fix2.validation).toMatchObject({ valid: true, errorCount: 0 });
    expect(s.validateLayout().validation.issues).toEqual([]);

    expect(s.trace.map((t) => [t.stepIndex, t.toolName, t.ok, t.mutated, t.validation.valid])).toEqual([
      [0, "create_building", true, true, true], [1, "add_rooms_batch", true, true, false],
      [2, "modify_room", true, true, false], [3, "modify_room", true, true, true], [4, "validate_layout", true, false, true],
    ]);
  });

  it("each step keeps its own complete snapshot (replay can scrub back)", () => {
    const s = fixedSession();
    s.createBuilding({ name: "Snap", width: 20, depth: 10 });
    s.addRoom(0, room("a", 0, 0, 5, 5));
    s.modifyRoom(0, "a", { x: 3 });
    s.deleteRoom(0, "a");
    const rooms = s.trace.map((t) => t.buildingSnapshot!.floors[0]!.rooms.map((r) => `${r.id}@${r.x}`));
    expect(rooms).toEqual([[], ["a@0"], ["a@3"], []]);
  });

  it("failed calls are recorded, leave the scene unchanged and carry a suggestion", () => {
    const s = fixedSession();
    const early = s.addRoom(0, room("a", 0, 0, 5, 5));
    expect(early).toMatchObject({ ok: false, building: null, error: { code: "NO_BUILDING" } });
    expect(early.error!.suggestion).toContain("create_building");
    s.createBuilding({ name: "F", width: 20, depth: 10 });
    s.addRoom(0, room("a", 0, 0, 5, 5));
    const before = s.building;
    const dup = s.addRoom(0, room("a", 5, 0, 5, 5));
    expect(dup).toMatchObject({ ok: false, error: { code: "DUPLICATE_ROOM_ID" } });
    expect(s.building).toBe(before);
    expect(s.trace[2]).toMatchObject({ ok: false, mutated: false, toolName: "add_room" });
    expect(s.trace[2]!.buildingSnapshot).toBe(before);
    expect(s.upsertFloor({ level: 1.5, name: "x" })).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    const refused = s.recordFailure("add_room", { floorLevel: 0, bogus: 1 }, new ArchError("INVALID_INPUT", "bad", "fix"));
    expect(refused).toMatchObject({ ok: false, error: { code: "INVALID_INPUT", suggestion: "fix" } });
    expect(s.trace.at(-1)).toMatchObject({ ok: false, mutated: false, toolName: "add_room", args: { bogus: 1 } });
    expect(s.building).toBe(before);
  });

  it("create_building resets the scene and starts a new trace at step 0", () => {
    const s = fixedSession();
    s.createBuilding({ name: "One", width: 20, depth: 10 });
    s.addRoom(0, room("a", 0, 0, 5, 5));
    s.createBuilding({ name: "Two", width: 8, depth: 8 });
    expect(s.building).toMatchObject({ name: "Two" });
    expect(s.building!.floors[0]!.rooms).toEqual([]);
    expect(s.trace.map((t) => [t.stepIndex, t.toolName])).toEqual([[0, "create_building"]]);
    // a refused create_building keeps both the scene and the trace
    expect(s.createBuilding({ name: "Bad", width: -1, depth: 8 }).ok).toBe(false);
    expect(s.building).toMatchObject({ name: "Two" });
    expect(s.trace).toHaveLength(2);
  });

  it("records timestamps, durations and notifies listeners; a throwing listener is harmless", () => {
    const s = fixedSession();
    const seen: TraceStep[] = [];
    s.onStep(() => { throw new Error("boom"); });
    const off = s.onStep((st) => seen.push(st));
    s.createBuilding({ name: "T", width: 20, depth: 10 });
    s.recordRead("get_scene_state", {}, "Read scene state");
    off();
    s.validateLayout();
    expect(seen.map((x) => x.toolName)).toEqual(["create_building", "get_scene_state"]);
    expect(seen[0]!.durationMs).toBe(2.5);
    expect(seen[0]!.timestamp).toBe("2026-12-06T00:00:02.000Z");
    expect(seen[1]).toMatchObject({ mutated: false, ok: true });
  });

  it("exports a replay document that survives a JSON round trip", () => {
    const s = fixedSession();
    s.createBuilding({ name: "R", width: 20, depth: 10 });
    s.addRoom(0, room("a", 18, 0, 5, 5));
    const doc = JSON.parse(JSON.stringify(s.exportTrace()));
    expect(doc).toMatchObject({ format: "arch-agent-studio.replay", version: 1, sessionId: "test", stepCount: 2 });
    expect(doc.steps[1].validation.issues[0].code).toBe("OUT_OF_BOUNDS");
    expect(doc.steps[1].buildingSnapshot.floors[0].rooms[0].id).toBe("a");
    expect(doc.steps[1].args).toMatchObject({ floorLevel: 0, id: "a", x: 18 });
  });

  it("sanitizeArgs redacts secret-looking keys and truncates long strings", () => {
    const out = sanitizeArgs({ name: "x".repeat(600), previewToken: "abc", nested: { api_key: "k", n: Number.NaN, list: [1, { password: "p" }] } }) as any;
    expect(out.name).toHaveLength(501);
    expect(out.previewToken).toBe("[redacted]");
    expect(out.nested).toEqual({ api_key: "[redacted]", n: "NaN", list: [1, { password: "[redacted]" }] });
  });
});
