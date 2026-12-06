import { describe, expect, it } from "vitest";
import { buildGltf, upsertFloor } from "@arch-agent-studio/core";
import { STOREY_GAP, boundsOf, buildSceneModel, describeSize, explodeStep, focusForIssue } from "../src/model/sceneModel.js";
import { room, sampleSteps } from "./helpers.js";

const ALL = { floorFilter: "all" as const, explode: 0 };

describe("sceneModel", () => {
  const steps = sampleSteps();
  const bad = steps[1]!, fixed = steps[3]!;

  it("returns null without a building", () => {
    expect(buildSceneModel(null, null, ALL)).toBeNull();
  });

  it("places boxes with the core convention (x east, y up, z = -north), matching the glTF export", () => {
    const m = buildSceneModel(fixed.buildingSnapshot, fixed.validation, ALL)!;
    const gltf = buildGltf(fixed.buildingSnapshot!);
    for (const box of m.rooms) {
      const node = gltf.nodes.find((n) => n.name === box.roomId) as { translation: number[]; scale: number[] };
      expect(box.center[0]).toBeCloseTo(node.translation[0]!);
      expect(box.center[2]).toBeCloseTo(node.translation[2]!);
      expect([box.size[0], box.size[2]]).toEqual([node.scale[0], node.scale[2]]);
      expect(box.size[1]).toBeCloseTo(node.scale[1]! - STOREY_GAP);
      expect(box.center[1] - box.size[1] / 2).toBeCloseTo(0); // sits on its floor plate
    }
    expect(m.rooms.find((r) => r.roomId === "a")).toMatchObject({ area: 30, floorLevel: 0, floorName: expect.any(String) });
    expect(describeSize(m.rooms[0]!)).toBe("6 × 5 m · 30 m²");
  });

  it("marks exactly the rooms named by error issues, and clears them once fixed", () => {
    const before = buildSceneModel(bad.buildingSnapshot, bad.validation, ALL)!;
    expect(before.rooms.filter((r) => r.error).map((r) => r.roomId).sort()).toEqual(["a", "b", "c"]);
    expect(before.floors.map((f) => [f.level, f.errorCount])).toEqual([[0, 3], [1, 0]]);
    const after = buildSceneModel(fixed.buildingSnapshot, fixed.validation, ALL)!;
    expect(fixed.validation.valid).toBe(true);
    expect(after.rooms.some((r) => r.error)).toBe(false);
  });

  it("warnings do not paint a room red", () => {
    const s = steps[0]!.buildingSnapshot!;
    const lonely = { ...s, floors: [{ ...s.floors[0]!, rooms: [room("a", 0), room("far", 14)] }, s.floors[1]!] };
    const report = { valid: true, errorCount: 0, warningCount: 1, issues: [{ code: "DISCONNECTED_FLOOR_HINT" as const, severity: "warning" as const, floorLevel: 0, roomIds: ["far"], message: "", suggestion: "" }] };
    const m = buildSceneModel(lonely, report, ALL)!;
    expect(m.rooms.find((r) => r.roomId === "far")).toMatchObject({ error: false, warning: true });
  });

  it("an issue on one floor does not mark a same-named room on another floor", () => {
    const s = fixed.buildingSnapshot!;
    const two = { ...s, floors: [s.floors[0]!, { ...s.floors[1]!, rooms: [room("a", 0)] }] };
    const report = { valid: false, errorCount: 1, warningCount: 0, issues: [{ code: "MIN_DIMENSION" as const, severity: "error" as const, floorLevel: 1, roomIds: ["a"], message: "", suggestion: "" }] };
    const m = buildSceneModel(two, report, ALL)!;
    expect(m.rooms.filter((r) => r.error).map((r) => r.key)).toEqual(["1/a"]);
    // a cross-floor issue (floorLevel null) marks both
    const both = buildSceneModel(two, { ...report, issues: [{ ...report.issues[0]!, code: "DUPLICATE_ID", floorLevel: null }] }, ALL)!;
    expect(both.rooms.filter((r) => r.error).map((r) => r.key)).toEqual(["0/a", "1/a"]);
  });

  it("floor filter hides other floors; explode lifts each storey by one more step", () => {
    let b = fixed.buildingSnapshot!;
    b = upsertFloor(b, { level: -1, name: "B1", height: 4 });
    const only = buildSceneModel(b, fixed.validation, { floorFilter: 1, explode: 0 })!;
    expect(only.rooms).toEqual([]);
    expect(only.floors.map((f) => [f.level, f.visible])).toEqual([[-1, false], [0, false], [1, true]]);
    const flat = buildSceneModel(b, fixed.validation, ALL)!;
    expect(flat.floors.map((f) => f.elevation)).toEqual([-4, 0, 3.2]);
    const step = explodeStep(b);
    const apart = buildSceneModel(b, fixed.validation, { floorFilter: "all", explode: 1 })!;
    expect(apart.floors.map((f) => f.elevation)).toEqual([-4, step, 3.2 + 2 * step]);
    const half = buildSceneModel(b, fixed.validation, { floorFilter: "all", explode: 7 })!; // clamped to 1
    expect(half.floors.map((f) => f.elevation)).toEqual(apart.floors.map((f) => f.elevation));
    expect(apart.radius).toBeGreaterThan(flat.radius);
  });

  it("degenerate and duplicate rooms are still drawn (and findable) rather than dropped", () => {
    const s = fixed.buildingSnapshot!;
    const broken = { ...s, floors: [{ ...s.floors[0]!, rooms: [room("z", 2, 2, 0, 5), room("z", 2, 2, 3, 3), room("n", Number.NaN, 0, 3, 3)] }] };
    const m = buildSceneModel(broken, null, ALL)!;
    expect(m.rooms.map((r) => r.key)).toEqual(["0/z", "0/z#1", "0/n"]);
    expect(m.rooms[0]).toMatchObject({ degenerate: true, area: 0 });
    expect(m.rooms.every((r) => r.center.every(Number.isFinite) && r.size.every((v) => v > 0))).toBe(true);
    expect(Number.isFinite(m.radius)).toBe(true);
  });

  it("openings sit on the named wall; ones named by OPENING_OUT_OF_WALL are flagged", () => {
    const s = fixed.buildingSnapshot!;
    const withDoors = { ...s, floors: [{ ...s.floors[0]!, rooms: [room("a", 2, 1, 6, 4, { openings: [
      { id: "d", kind: "door", wall: "south", offset: 1, width: 1 },
      { id: "w", kind: "window", wall: "east", offset: 3, width: 2 },
      { id: "n", kind: "window", wall: "north", offset: 0, width: 1.5 },
    ] })] }] };
    const report = { valid: false, errorCount: 1, warningCount: 0, issues: [{ code: "OPENING_OUT_OF_WALL" as const, severity: "error" as const, floorLevel: 0, roomIds: ["a"], message: "", suggestion: "", details: { openingIds: ["w"] } }] };
    const [d, w, n] = buildSceneModel(withDoors as never, report, ALL)!.rooms[0]!.openings;
    expect(d).toMatchObject({ invalid: false, center: [3.5, 1.05, -1] });       // south wall: plan y = 1
    expect(w).toMatchObject({ invalid: true, center: [8, expect.any(Number), -5] }); // east wall: plan x = 8, along y 1+3+1
    expect(n!.center[2]).toBe(-5);                                              // north wall: plan y = 1+4
    expect(d!.size[0]).toBe(1);
    expect(w!.size[2]).toBe(2);
    expect(w!.center[1]).toBeGreaterThan(d!.center[1]); // window has a sill
  });

  it("focusForIssue frames the issue's rooms and names its floor, even if another floor is filtered in", () => {
    const issue = bad.validation.issues.find((i) => i.code === "ROOM_OVERLAP")!;
    const f = focusForIssue(bad.buildingSnapshot, bad.validation, issue, { floorFilter: 1, explode: 0 })!;
    expect(f.floorLevel).toBe(0);
    expect(f.roomKeys).toEqual(["0/a", "0/b"]);
    expect(f.center[0]).toBeCloseTo(5.5);
    expect(f.radius).toBeGreaterThan(1);
    expect(focusForIssue(bad.buildingSnapshot, bad.validation, { ...issue, roomIds: ["gone"] }, ALL)).toBeNull();
    expect(boundsOf([{ center: [0, 0, 0], size: [2, 2, 2] }]).radius).toBeCloseTo(Math.sqrt(3));
  });
});
