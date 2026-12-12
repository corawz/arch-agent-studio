import { describe, expect, it } from "vitest";
import {
  beginEdit3d, describeEditSize, edit3dPatch, editPlaneY, handleScenePositions, metresPerPixels, outlineScenePoints,
  planToScene, previewEdit3d, rayToPlan, sceneToPlan, snapOptionsFor,
} from "../src/model/edit3d.js";
import { buildSceneModel } from "../src/model/sceneModel.js";
import { createPresetSession } from "../src/model/sandbox.js";
import { moveRoomRect, resizeRoomRect } from "../src/model/floorplan2d.js";
import { validateBuilding } from "@arch-agent-studio/core";

function presetModel() {
  const b = createPresetSession().building!;
  return buildSceneModel(b, validateBuilding(b), { floorFilter: "all", explode: 0 })!;
}

describe("edit3d: plan and scene coordinates", () => {
  it("maps plan (x east, y north) to scene (x, up, -y) and back", () => {
    expect(planToScene({ x: 3, y: 4 }, 2.5)).toEqual([3, 2.5, -4]);
    expect(sceneToPlan([3, 9, -4])).toEqual({ x: 3, y: 4 });
    expect(Object.is(sceneToPlan([0, 0, 0]).y, 0)).toBe(true); // no -0
  });

  it("finds where a camera ray meets the edit plane", () => {
    // Straight down from 10 m above plan point (2, 5).
    expect(rayToPlan({ origin: [2, 10, -5], direction: [0, -1, 0] }, 3)).toEqual({ x: 2, y: 5 });
    // 45 degrees, heading east and north: 7 m down to the plane, so 7 m east and... z decreases by 7.
    const p = rayToPlan({ origin: [0, 10, 0], direction: [1, -1, -1] }, 3)!;
    expect(p.x).toBeCloseTo(7, 9);
    expect(p.y).toBeCloseTo(7, 9);
    // The direction does not have to be a unit vector.
    expect(rayToPlan({ origin: [0, 10, 0], direction: [5, -5, -5] }, 3)).toEqual(p);
  });

  it("gives no point for a ray that misses the plane: parallel, grazing, pointing away, degenerate", () => {
    expect(rayToPlan({ origin: [0, 10, 0], direction: [1, 0, 0] }, 3)).toBeNull();
    expect(rayToPlan({ origin: [0, 10, 0], direction: [1, -0.001, 0] }, 3)).toBeNull();
    expect(rayToPlan({ origin: [0, 10, 0], direction: [0, 1, 0] }, 3)).toBeNull();
    expect(rayToPlan({ origin: [0, 1, 0], direction: [0, -1, 0] }, 3)).toBeNull(); // camera below the plane, looking down
    expect(rayToPlan({ origin: [0, 10, 0], direction: [0, 0, 0] }, 3)).toBeNull();
    expect(rayToPlan({ origin: [0, 10, 0], direction: [NaN, -1, 0] }, 3)).toBeNull(); // garbage in gives no point, not NaN
  });

  it("converts a pixel pick radius to metres at the camera distance", () => {
    // 90 degree field of view: the view is 2 * distance tall.
    expect(metresPerPixels(10, 90, 500, 25)).toBeCloseTo(1, 9);
    expect(metresPerPixels(10, 90, 0, 25)).toBe(0);
  });
});

describe("edit3d: handles and outline of a room from the scene model", () => {
  const model = presetModel();
  const lobby = model.rooms.find((r) => r.roomId === "f1-lobby")!; // 0,0 5 x 6 on floor 0

  it("puts the edit plane on top of the room's box", () => {
    expect(editPlaneY(lobby)).toBeCloseTo(lobby.center[1] + lobby.size[1] / 2, 9);
    expect(editPlaneY(lobby)).toBeGreaterThan(0);
  });

  it("places 8 handles on the corners and edge midpoints, and a 4-corner outline", () => {
    const hs = handleScenePositions(lobby, 3);
    expect(hs.map((h) => h.handle).sort()).toEqual(["e", "n", "ne", "nw", "s", "se", "sw", "w"]);
    const pos = Object.fromEntries(hs.map((h) => [h.handle, h.position]));
    expect(pos.sw).toEqual([0, 3, -0]);
    expect(pos.ne).toEqual([5, 3, -6]);
    expect(pos.e).toEqual([5, 3, -3]);
    expect(pos.n).toEqual([2.5, 3, -6]);
    expect(outlineScenePoints(lobby, 3)).toEqual([[0, 3, -0], [5, 3, -0], [5, 3, -6], [0, 3, -6]]);
  });

  it("snaps to the same things as the 2D plan: grid, site outline, other rooms on that floor only", () => {
    const snap = snapOptionsFor(model, lobby);
    expect(snap.enabled).toBe(true);
    expect(snap.grid).toBe(0.25);
    expect(snap.footprint).toEqual({ width: 16, depth: 12 });
    const ids = (snap.rooms as unknown as { id: string }[]).map((r) => r.id).sort();
    expect(ids).toEqual(["f1-cafe", "f1-corridor", "f1-kitchen", "f1-wc"]); // not itself, not floor 2
    expect(snapOptionsFor(model, lobby, 0.5).grid).toBe(0.5);
    const off = snapOptionsFor(model, lobby, 0);
    expect(off.enabled).toBe(false);
    expect("grid" in off).toBe(false);
  });
});

describe("edit3d: a drag from press to release", () => {
  const rect = { x: 2, y: 2, width: 4, depth: 3 };

  it("a press on a handle resizes, on the room moves, elsewhere is left to the camera", () => {
    expect(beginEdit3d(rect, { x: 6.1, y: 3.5 }, 0.3, false)).toEqual({ kind: "resize", origin: rect, handle: "e" });
    expect(beginEdit3d(rect, { x: 2.1, y: 5.1 }, 0.3, false)).toEqual({ kind: "resize", origin: rect, handle: "nw" });
    expect(beginEdit3d(rect, { x: 4, y: 3 }, 0.3, true)).toEqual({ kind: "move", origin: rect, start: { x: 4, y: 3 } });
    // Inside the rectangle on the plane, but the caller saw another room in front: not an edit.
    expect(beginEdit3d(rect, { x: 4, y: 3 }, 0.3, false)).toBeNull();
    expect(beginEdit3d(rect, { x: 10, y: 10 }, 0.3, false)).toBeNull();
    // Over the room's box in the 3D view although the plane point is outside the rectangle (seen from the side).
    expect(beginEdit3d(rect, { x: 7, y: 3 }, 0.3, true)?.kind).toBe("move");
    expect(beginEdit3d(rect, null, 0.3, true)).toBeNull(); // the ray never reached the plane
  });

  it("the origin is a copy: later changes to the room do not move the drag's starting point", () => {
    const live = { ...rect };
    const drag = beginEdit3d(live, { x: 4, y: 3 }, 0.3, true)!;
    live.x = 99;
    expect(drag.origin.x).toBe(2);
  });

  it("previews with the 2D plan's own move and resize maths", () => {
    const snap = { enabled: true, grid: 0.25, footprint: { width: 16, depth: 12 } };
    const move = beginEdit3d(rect, { x: 4, y: 3 }, 0.3, true)!;
    expect(previewEdit3d(move, { x: 5.1, y: 3.9 }, snap)).toEqual(moveRoomRect(rect, { dx: 1.1, dy: 0.9 }, snap));
    const moved = previewEdit3d(move, { x: 5.1, y: 3.9 }, snap);
    expect([moved.x, moved.y, moved.width, moved.depth]).toEqual([3, 3, 4, 3]);
    const resize = beginEdit3d(rect, { x: 6, y: 3.5 }, 0.3, false)!;
    expect(previewEdit3d(resize, { x: 8.1, y: 9 }, snap)).toEqual(resizeRoomRect(rect, "e", { x: 8.1, y: 9 }, snap));
    const grown = previewEdit3d(resize, { x: 8.1, y: 9 }, snap);
    expect([grown.x, grown.y, grown.width, grown.depth]).toEqual([2, 2, 6, 3]);
  });

  it("commits one patch on release: x and y for a move, the whole rectangle for a resize, nothing for no change", () => {
    const move = beginEdit3d(rect, { x: 4, y: 3 }, 0.3, true)!;
    expect(edit3dPatch(move, { x: 3, y: 3, width: 4, depth: 3 })).toEqual({ x: 3, y: 3 });
    expect(edit3dPatch(move, { ...rect })).toBeNull();
    expect(edit3dPatch(move, null)).toBeNull(); // pressed and released without moving
    const resize = beginEdit3d(rect, { x: 6, y: 3.5 }, 0.3, false)!;
    expect(edit3dPatch(resize, { x: 2, y: 2, width: 6, depth: 3 })).toEqual({ x: 2, y: 2, width: 6, depth: 3 });
    expect(edit3dPatch(resize, { ...rect })).toBeNull();
  });

  it("formats the live size readout", () => {
    expect(describeEditSize({ x: 0, y: 0, width: 5, depth: 3 })).toBe("5 × 3 m");
    expect(describeEditSize({ x: 0, y: 0, width: 2.25, depth: 3.5 })).toBe("2.25 × 3.5 m");
  });
});
