import { describe, expect, it } from "vitest";
import { ModelingSession, RoomSchema, validateBuilding, type Opening, type Room } from "@arch-agent-studio/core";
import {
  DEFAULT_OPENING_WIDTH, DuplicateOpeningIdError, OpeningNotFoundError, RESIZE_HANDLES, addRoomOpening, clampOpeningOffset, createPlanViewport,
  deleteRoomOpening, findFreeOffset, findOverlappingOpenings, generateOpeningId, handlePositions, hitTestHandle,
  hitTestOpening, hitTestPlan, hitTestRoom, metresToPixels, moveRoomOpening, moveRoomRect, openingSegment,
  openingsOverlap, pixelToPlan, pixelsToMetres, placeOpeningAt, planToPixel, pointInRoom, projectPointToWall,
  rectFromDrag, resizeRoomRect, roomToPixelRect, rotateRoom90, round2, snapPoint, snapRect, snapValue,
  updateRoomOpening, wallLength, resizeRoomOpening, openingWidthLimits, OPENING_MIN_WIDTH,
} from "../src/model/floorplan2d.js";

const FOOTPRINT = { width: 20, depth: 10 };

function room(over: Partial<Room> = {}): Room {
  return { id: "r1", name: "Room", type: "office", x: 2, y: 1, width: 6, depth: 4, ...over };
}

/** A room with openings on all four walls, several on one of them, at awkward decimals. */
function busyRoom(): Room {
  return room({
    x: 1.25, y: 0.5, width: 7.5, depth: 4.2,
    openings: [
      { id: "s1", kind: "door", wall: "south", offset: 0.4, width: 0.9, height: 2.1 },
      { id: "s2", kind: "window", wall: "south", offset: 3.15, width: 1.8 },
      { id: "n1", kind: "window", wall: "north", offset: 5.1, width: 2.05, height: 1.4 },
      { id: "e1", kind: "door", wall: "east", offset: 0.35, width: 1.2 },
      { id: "w1", kind: "window", wall: "west", offset: 2.7, width: 1.1 },
      { id: "w2", kind: "window", wall: "west", offset: 0, width: 0.6 },
    ],
  });
}

describe("floorplan2d: viewport and coordinate transforms", () => {
  it("fits and centres the footprint, with north up", () => {
    const vp = createPlanViewport({ footprint: FOOTPRINT, canvasWidth: 440, canvasHeight: 440, padding: 20 });
    expect(vp.scale).toBe(20); // limited by the width: (440 - 40) / 20
    expect(planToPixel(vp, { x: 0, y: 0 })).toEqual({ px: 20, py: 320 });
    expect(planToPixel(vp, { x: 20, y: 10 })).toEqual({ px: 420, py: 120 });
    expect(planToPixel(vp, { x: 10, y: 5 })).toEqual({ px: 220, py: 220 });
    // North (larger y) is higher on screen (smaller py).
    expect(planToPixel(vp, { x: 0, y: 10 }).py).toBeLessThan(planToPixel(vp, { x: 0, y: 0 }).py);
    expect(roomToPixelRect(vp, { x: 2, y: 1, width: 6, depth: 4 })).toEqual({ left: 60, top: 220, width: 120, height: 80 });
    expect(pixelsToMetres(vp, 10)).toBe(0.5);
    expect(metresToPixels(vp, 0.5)).toBe(10);
  });

  it("a tall canvas is limited by depth; default padding is 24", () => {
    const vp = createPlanViewport({ footprint: { width: 10, depth: 20 }, canvasWidth: 1000, canvasHeight: 248 });
    expect(vp.scale).toBe(10);
    expect(planToPixel(vp, { x: 5, y: 10 })).toEqual({ px: 500, py: 124 });
  });

  it("zoom scales about the canvas centre and pan shifts in pixels", () => {
    const base = { footprint: FOOTPRINT, canvasWidth: 440, canvasHeight: 440, padding: 20 };
    const zoomed = createPlanViewport({ ...base, zoom: 2 });
    expect(zoomed.scale).toBe(40);
    expect(planToPixel(zoomed, { x: 10, y: 5 })).toEqual({ px: 220, py: 220 });
    const panned = createPlanViewport({ ...base, zoom: 2, panX: 30, panY: -15 });
    expect(planToPixel(panned, { x: 10, y: 5 })).toEqual({ px: 250, py: 205 });
  });

  it("pixel -> plan is the exact inverse of plan -> pixel", () => {
    const vp = createPlanViewport({ footprint: { width: 37.3, depth: 12.9 }, canvasWidth: 391, canvasHeight: 677, padding: 13, zoom: 1.7, panX: -41.5, panY: 88.25 });
    for (const p of [{ x: 0, y: 0 }, { x: 37.3, y: 12.9 }, { x: -5.125, y: 40.75 }, { x: 18.333333, y: 0.01 }]) {
      const back = pixelToPlan(vp, planToPixel(vp, p));
      expect(back.x).toBeCloseTo(p.x, 9);
      expect(back.y).toBeCloseTo(p.y, 9);
    }
    const px = { px: 123.5, py: 456.25 };
    const again = planToPixel(vp, pixelToPlan(vp, px));
    expect(again.px).toBeCloseTo(px.px, 9);
    expect(again.py).toBeCloseTo(px.py, 9);
  });

  it("a canvas with no room, or a bad zoom, still gives a finite invertible scale", () => {
    for (const vp of [
      createPlanViewport({ footprint: FOOTPRINT, canvasWidth: 0, canvasHeight: 0 }),
      createPlanViewport({ footprint: FOOTPRINT, canvasWidth: 30, canvasHeight: 30, padding: 40 }),
      createPlanViewport({ footprint: FOOTPRINT, canvasWidth: 440, canvasHeight: 440, zoom: 0 }),
      createPlanViewport({ footprint: FOOTPRINT, canvasWidth: 440, canvasHeight: 440, zoom: Number.NaN }),
    ]) {
      expect(Number.isFinite(vp.scale) && vp.scale > 0).toBe(true);
      const back = pixelToPlan(vp, planToPixel(vp, { x: 3, y: 4 }));
      expect(back.x).toBeCloseTo(3, 9);
      expect(back.y).toBeCloseTo(4, 9);
    }
  });
});

describe("floorplan2d: snapping", () => {
  const others = [room({ id: "a", x: 0, y: 0, width: 5, depth: 4 }), room({ id: "b", x: 12.1, y: 6.3, width: 4, depth: 3 })];

  it("snaps to the grid at 0.25 m and 0.5 m steps", () => {
    expect(snapValue(3.37, "x", { grid: 0.25 }).value).toBe(3.25);
    expect(snapValue(3.38, "x", { grid: 0.25 }).value).toBe(3.5);
    expect(snapValue(3.37, "x", { grid: 0.5 }).value).toBe(3.5);
    expect(snapValue(-0.1, "y", { grid: 0.5 }).value).toBe(0);
    expect(Object.is(snapValue(-0.1, "y", { grid: 0.5 }).value, -0)).toBe(false);
    expect(snapValue(3.37, "x", { grid: 0.25 }).guide).toBeUndefined();
  });

  it("with no grid or snapping off, only rounds to centimetres", () => {
    expect(snapValue(3.37249, "x").value).toBe(3.37);
    expect(snapValue(4.9, "x", { enabled: false, grid: 0.5, footprint: FOOTPRINT, rooms: others })).toEqual({ value: 4.9 });
  });

  it("snaps to the footprint's four edges within the tolerance and reports a guide", () => {
    expect(snapValue(0.2, "x", { footprint: FOOTPRINT, grid: 0.5 })).toEqual({ value: 0, guide: { axis: "x", value: 0, source: "footprint" } });
    expect(snapValue(19.8, "x", { footprint: FOOTPRINT })).toEqual({ value: 20, guide: { axis: "x", value: 20, source: "footprint" } });
    expect(snapValue(9.75, "y", { footprint: FOOTPRINT })).toEqual({ value: 10, guide: { axis: "y", value: 10, source: "footprint" } });
    expect(snapValue(-0.25, "y", { footprint: FOOTPRINT }).value).toBe(0);
    // Outside the tolerance the grid takes over.
    expect(snapValue(0.4, "x", { footprint: FOOTPRINT, grid: 0.5 })).toEqual({ value: 0.5 });
  });

  it("snaps to the wall lines of other rooms, off-grid ones included, and beats the grid", () => {
    expect(snapValue(12.2, "x", { rooms: others, grid: 0.5 })).toEqual({ value: 12.1, guide: { axis: "x", value: 12.1, source: "room", roomId: "b" } });
    expect(snapValue(16.0, "x", { rooms: others })).toEqual({ value: 16.1, guide: { axis: "x", value: 16.1, source: "room", roomId: "b" } });
    expect(snapValue(4.1, "y", { rooms: others })).toEqual({ value: 4, guide: { axis: "y", value: 4, source: "room", roomId: "a" } });
    expect(snapValue(9.2, "y", { rooms: others }).value).toBe(9.3);
  });

  it("the tolerance is configurable, the nearest edge wins, and the edited room is left out", () => {
    expect(snapValue(5.4, "x", { rooms: others }).guide).toBeUndefined();
    expect(snapValue(5.4, "x", { rooms: others, tolerance: 0.5 }).value).toBe(5);
    expect(snapValue(4.9, "x", { rooms: others, tolerance: 0 }).guide).toBeUndefined();
    const near = [room({ id: "p", x: 3, width: 1 }), room({ id: "q", x: 4.2, width: 1 })];
    expect(snapValue(4.15, "x", { rooms: near }).guide).toMatchObject({ value: 4.2, roomId: "q" });
    expect(snapValue(5.1, "x", { rooms: others, excludeRoomId: "a" }).guide).toBeUndefined();
    // A footprint edge and a wall on the same line: the footprint is reported.
    expect(snapValue(0.1, "x", { footprint: FOOTPRINT, rooms: others }).guide).toEqual({ axis: "x", value: 0, source: "footprint" });
  });

  it("snapPoint snaps both axes and collects both guides", () => {
    expect(snapPoint({ x: 5.2, y: 9.9 }, { footprint: FOOTPRINT, rooms: others, grid: 0.5 })).toEqual({
      point: { x: 5, y: 10 },
      guides: [{ axis: "x", value: 5, source: "room", roomId: "a" }, { axis: "y", value: 10, source: "footprint" }],
    });
  });

  it("snapRect keeps the size and aligns whichever edge is nearer to a line", () => {
    // East edge (x+width = 12.0) is 0.1 from room b's west wall at 12.1; west edge is far from everything.
    const east = snapRect({ x: 9, y: 2.1, width: 3, depth: 2 }, { rooms: others, footprint: FOOTPRINT, grid: 0.5 });
    expect(east.rect).toEqual({ x: 9.1, y: 2, width: 3, depth: 2 });
    expect(east.guides).toEqual([
      { axis: "x", value: 12.1, source: "room", roomId: "b" },
      { axis: "y", value: 4, source: "room", roomId: "a" },
    ]);
    // West edge against room a's east wall, south edge on the lot boundary: both guides, plus a's shared lines.
    const west = snapRect({ x: 5.2, y: 0.1, width: 3, depth: 4 }, { rooms: others, footprint: FOOTPRINT });
    expect(west.rect).toEqual({ x: 5, y: 0, width: 3, depth: 4 });
    expect(west.guides).toEqual(expect.arrayContaining([
      { axis: "x", value: 5, source: "room", roomId: "a" },
      { axis: "y", value: 0, source: "footprint" },
      { axis: "y", value: 4, source: "room", roomId: "a" },
    ]));
    // Nothing nearby: the south-west corner goes to the grid.
    expect(snapRect({ x: 7.13, y: 4.4, width: 2.2, depth: 1.1 }, { rooms: others, grid: 0.25 })).toEqual({ rect: { x: 7.25, y: 4.5, width: 2.2, depth: 1.1 }, guides: [] });
    expect(snapRect({ x: 5.204, y: 0.1, width: 3, depth: 4 }, { enabled: false, rooms: others })).toEqual({ rect: { x: 5.2, y: 0.1, width: 3, depth: 4 }, guides: [] });
  });
});

describe("floorplan2d: drawing, moving and resizing rooms", () => {
  it("a drag in any of the four directions gives the same normalised rectangle", () => {
    const want = { x: 2, y: 1, width: 3.5, depth: 2.5 };
    const corners = [[{ x: 2, y: 1 }, { x: 5.5, y: 3.5 }], [{ x: 5.5, y: 3.5 }, { x: 2, y: 1 }], [{ x: 2, y: 3.5 }, { x: 5.5, y: 1 }], [{ x: 5.5, y: 1 }, { x: 2, y: 3.5 }]] as const;
    for (const [a, b] of corners) expect(rectFromDrag(a, b)).toEqual({ ...want, guides: [] });
  });

  it("a drag is snapped, rounded to 2 decimals and never yields -0", () => {
    const r = rectFromDrag({ x: 5.13, y: 3.9 }, { x: -0.004, y: -0.2 }, { grid: 0.5, footprint: FOOTPRINT });
    expect(r).toEqual({ x: 0, y: 0, width: 5, depth: 4, guides: [{ axis: "x", value: 0, source: "footprint" }, { axis: "y", value: 0, source: "footprint" }] });
    expect(Object.is(r.x, -0) || Object.is(r.y, -0)).toBe(false);
    expect(rectFromDrag({ x: 1.23456, y: 2.34567 }, { x: 4.56789, y: 6.78912 })).toMatchObject({ x: 1.23, y: 2.35, width: 3.34, depth: 4.44 });
    expect(Object.is(round2(-0.001), -0)).toBe(false);
    // A click without a drag: zero size, left to the caller.
    expect(rectFromDrag({ x: 3, y: 3 }, { x: 3, y: 3 })).toMatchObject({ width: 0, depth: 0 });
  });

  it("a drawn rectangle is a valid room for the core", () => {
    const r = rectFromDrag({ x: 6.1, y: 7.9 }, { x: 1.9, y: 2.2 }, { grid: 0.5 });
    expect(RoomSchema.safeParse({ id: "new", name: "New", type: "office", x: r.x, y: r.y, width: r.width, depth: r.depth }).success).toBe(true);
    expect(r).toMatchObject({ x: 2, y: 2, width: 4, depth: 6 });
  });

  it("moving shifts the whole room, snaps it and keeps its size", () => {
    const r = room({ x: 6, y: 5, width: 3, depth: 2 });
    expect(moveRoomRect(r, { dx: 1.13, dy: -0.62 }, { grid: 0.25 })).toEqual({ x: 7.25, y: 4.5, width: 3, depth: 2, guides: [] });
    const neighbour = room({ id: "n", x: 0, y: 0, width: 5, depth: 4 });
    const moved = moveRoomRect(r, { dx: -0.8, dy: -0.9 }, { rooms: [neighbour, r], excludeRoomId: "r1", footprint: FOOTPRINT });
    expect(moved).toMatchObject({ x: 5, y: 4, width: 3, depth: 2 });
    expect(moved.guides).toEqual([{ axis: "x", value: 5, source: "room", roomId: "n" }, { axis: "y", value: 4, source: "room", roomId: "n" }]);
    // The room's own walls never attract it.
    expect(moveRoomRect(r, { dx: 0.1, dy: 0.1 }, { rooms: [r], excludeRoomId: "r1" })).toMatchObject({ x: 6.1, y: 5.1 });
    expect(r).toEqual(room({ x: 6, y: 5, width: 3, depth: 2 }));
  });

  it("each of the 8 handles moves only its own edges", () => {
    const r = room(); // x 2..8, y 1..5
    const to = { x: 9.5, y: 6.5 };
    const low = { x: 0.5, y: 0.25 };
    expect(resizeRoomRect(r, "e", to)).toMatchObject({ x: 2, y: 1, width: 7.5, depth: 4 });
    expect(resizeRoomRect(r, "n", to)).toMatchObject({ x: 2, y: 1, width: 6, depth: 5.5 });
    expect(resizeRoomRect(r, "ne", to)).toMatchObject({ x: 2, y: 1, width: 7.5, depth: 5.5 });
    expect(resizeRoomRect(r, "w", low)).toMatchObject({ x: 0.5, y: 1, width: 7.5, depth: 4 });
    expect(resizeRoomRect(r, "s", low)).toMatchObject({ x: 2, y: 0.25, width: 6, depth: 4.75 });
    expect(resizeRoomRect(r, "sw", low)).toMatchObject({ x: 0.5, y: 0.25, width: 7.5, depth: 4.75 });
    expect(resizeRoomRect(r, "nw", { x: 0.5, y: 6.5 })).toMatchObject({ x: 0.5, y: 1, width: 7.5, depth: 5.5 });
    expect(resizeRoomRect(r, "se", { x: 9.5, y: 0.25 })).toMatchObject({ x: 2, y: 0.25, width: 7.5, depth: 4.75 });
  });

  it("dragging a handle past the opposite edge stops at the minimum size instead of flipping", () => {
    const r = room(); // x 2..8, y 1..5
    expect(resizeRoomRect(r, "e", { x: -3, y: 0 })).toMatchObject({ x: 2, width: 0.1, depth: 4 });
    expect(resizeRoomRect(r, "w", { x: 30, y: 0 })).toMatchObject({ x: 7.9, width: 0.1 });
    expect(resizeRoomRect(r, "n", { x: 0, y: -9 })).toMatchObject({ y: 1, depth: 0.1 });
    expect(resizeRoomRect(r, "s", { x: 0, y: 99 })).toMatchObject({ y: 4.9, depth: 0.1 });
    expect(resizeRoomRect(r, "sw", { x: 99, y: 99 }, { minSize: 1.5 })).toMatchObject({ x: 6.5, y: 3.5, width: 1.5, depth: 1.5 });
    for (const h of RESIZE_HANDLES) {
      for (const to of [{ x: -1e6, y: -1e6 }, { x: 1e6, y: 1e6 }, { x: 2, y: 1 }, { x: 8, y: 5 }]) {
        const out = resizeRoomRect(r, h, to, { minSize: 0 });
        expect(out.width).toBeGreaterThan(0);
        expect(out.depth).toBeGreaterThan(0);
      }
    }
  });

  it("resizing snaps the moving edge, may leave the footprint or overlap, and the validator then reports it", () => {
    const r = room();
    const neighbour = room({ id: "n", x: 10.1, y: 0, width: 4, depth: 6 });
    const snapped = resizeRoomRect(r, "ne", { x: 10.25, y: 5.9 }, { rooms: [neighbour], footprint: FOOTPRINT, grid: 0.5 });
    expect(snapped).toMatchObject({ x: 2, y: 1, width: 8.1, depth: 5 });
    expect(snapped.guides).toEqual([{ axis: "x", value: 10.1, source: "room", roomId: "n" }, { axis: "y", value: 6, source: "room", roomId: "n" }]);

    const out = resizeRoomRect(r, "e", { x: 23.2, y: 0 }, { footprint: FOOTPRINT, grid: 0.5 });
    expect(out).toMatchObject({ x: 2, width: 21 });
    const s = new ModelingSession();
    s.createBuilding({ name: "T", width: 20, depth: 10 });
    s.addRoom(0, r);
    s.modifyRoom(0, "r1", { x: out.x, y: out.y, width: out.width, depth: out.depth });
    expect(validateBuilding(s.building!).issues.map((i) => i.code)).toContain("OUT_OF_BOUNDS");
    const tiny = resizeRoomRect(r, "e", { x: 2.5, y: 0 });
    s.modifyRoom(0, "r1", { width: tiny.width });
    expect(validateBuilding(s.building!).issues.map((i) => i.code)).toContain("MIN_DIMENSION");
  });
});

describe("floorplan2d: hit testing", () => {
  const r = room(); // x 2..8, y 1..5

  it("point in room, with and without tolerance", () => {
    expect(pointInRoom(r, { x: 5, y: 3 })).toBe(true);
    expect(pointInRoom(r, { x: 2, y: 1 })).toBe(true);
    expect(pointInRoom(r, { x: 8.1, y: 3 })).toBe(false);
    expect(pointInRoom(r, { x: 8.1, y: 3 }, 0.2)).toBe(true);
    expect(pointInRoom(r, { x: 5, y: 0.7 }, 0.2)).toBe(false);
  });

  it("all 8 handles sit on the corners and edge midpoints and are each hit at their own position", () => {
    expect(handlePositions(r)).toEqual({
      n: { x: 5, y: 5 }, s: { x: 5, y: 1 }, e: { x: 8, y: 3 }, w: { x: 2, y: 3 },
      ne: { x: 8, y: 5 }, nw: { x: 2, y: 5 }, se: { x: 8, y: 1 }, sw: { x: 2, y: 1 },
    });
    const pos = handlePositions(r);
    for (const h of RESIZE_HANDLES) {
      expect(hitTestHandle(r, pos[h], 0.2)).toBe(h);
      expect(hitTestHandle(r, { x: pos[h].x + 0.1, y: pos[h].y - 0.1 }, 0.2)).toBe(h);
    }
    expect(hitTestHandle(r, { x: 5, y: 3 }, 0.2)).toBeNull();
    expect(hitTestHandle(r, { x: 8.3, y: 5 }, 0.2)).toBeNull();
    // Between a corner and a midpoint the nearer one wins.
    expect(hitTestHandle(r, { x: 7, y: 5 }, 5)).toBe("ne");
    expect(hitTestHandle(r, { x: 6, y: 5 }, 5)).toBe("n");
  });

  it("a pick radius given in pixels converts through the viewport", () => {
    const vp = createPlanViewport({ footprint: FOOTPRINT, canvasWidth: 440, canvasHeight: 440, padding: 20 }); // 20 px per metre
    const pointer = pixelToPlan(vp, { px: planToPixel(vp, { x: 8, y: 5 }).px + 7, py: planToPixel(vp, { x: 8, y: 5 }).py });
    expect(hitTestHandle(r, pointer, pixelsToMetres(vp, 8))).toBe("ne");
    expect(hitTestHandle(r, pointer, pixelsToMetres(vp, 6))).toBeNull();
  });

  it("openings are segments on their wall and are picked within the tolerance", () => {
    const b = busyRoom(); // x 1.25..8.75, y 0.5..4.7
    expect(openingSegment(b, b.openings![0]!)).toEqual({ a: { x: 1.65, y: 0.5 }, b: { x: 2.55, y: 0.5 } });
    const n1 = openingSegment(b, b.openings![2]!);
    expect(n1.a).toEqual({ x: 6.35, y: 4.7 });
    expect(n1.b.x).toBeCloseTo(8.4, 9);
    expect(n1.b.y).toBe(4.7);
    expect(openingSegment(b, b.openings![3]!)).toEqual({ a: { x: 8.75, y: 0.85 }, b: { x: 8.75, y: 2.05 } });
    expect(openingSegment(b, b.openings![4]!)).toEqual({ a: { x: 1.25, y: 3.2 }, b: { x: 1.25, y: 4.3 } });

    expect(hitTestOpening(b, { x: 2, y: 0.6 }, 0.15)?.id).toBe("s1");
    expect(hitTestOpening(b, { x: 2, y: 0.8 }, 0.15)).toBeNull();
    expect(hitTestOpening(b, { x: 8.7, y: 1.5 }, 0.15)?.id).toBe("e1");
    expect(hitTestOpening(b, { x: 7, y: 4.75 }, 0.15)?.id).toBe("n1");
    expect(hitTestOpening(b, { x: 1.3, y: 0.9 }, 0.15)?.id).toBe("w2");
    expect(hitTestOpening(b, { x: 3, y: 0.5 }, 0.15)).toBeNull(); // on the wall, between two openings
    expect(hitTestOpening(room(), { x: 5, y: 1 }, 0.5)).toBeNull();
  });

  it("the room drawn last is on top", () => {
    const under = room({ id: "under", x: 0, y: 0, width: 6, depth: 6 });
    const over = room({ id: "over", x: 4, y: 4, width: 6, depth: 6 });
    expect(hitTestRoom([under, over], { x: 5, y: 5 })?.id).toBe("over");
    expect(hitTestRoom([over, under], { x: 5, y: 5 })?.id).toBe("under");
    expect(hitTestRoom([under, over], { x: 1, y: 1 })?.id).toBe("under");
    expect(hitTestRoom([under, over], { x: 15, y: 1 })).toBeNull();
  });

  it("hitTestPlan prefers a handle of the selected room, then an opening, then a room", () => {
    const b = busyRoom();
    const other = room({ id: "other", x: 8.75, y: 0.5, width: 4, depth: 4.2, openings: [{ id: "ow", kind: "door", wall: "west", offset: 1, width: 1 }] });
    const rooms = [b, other];
    // South-west corner: w2 starts right there. Selected -> the handle; not selected -> the opening.
    expect(hitTestPlan(rooms, { x: 1.25, y: 0.5 }, { selectedRoomId: "r1" })).toEqual({ kind: "handle", roomId: "r1", handle: "sw" });
    expect(hitTestPlan(rooms, { x: 1.25, y: 0.55 })).toEqual({ kind: "opening", roomId: "r1", openingId: "w2" });
    // The shared wall has an opening from each room at y 1.5: the selected room's wins, else the top room's.
    expect(hitTestPlan(rooms, { x: 8.75, y: 1.6 }, { selectedRoomId: "r1" })).toEqual({ kind: "opening", roomId: "r1", openingId: "e1" });
    expect(hitTestPlan(rooms, { x: 8.75, y: 1.6 })).toEqual({ kind: "opening", roomId: "other", openingId: "ow" });
    expect(hitTestPlan(rooms, { x: 4, y: 2.5 }, { selectedRoomId: "other" })).toEqual({ kind: "room", roomId: "r1" });
    expect(hitTestPlan(rooms, { x: 4, y: 9 })).toBeNull();
    expect(hitTestPlan(rooms, { x: 2, y: 0.8 }, { tolerance: 0.05 })).toEqual({ kind: "room", roomId: "r1" });
  });
});

describe("floorplan2d: lossless 90 degree rotation", () => {
  it("swaps width and depth and keeps the centre", () => {
    const r = room({ x: 2, y: 1, width: 6, depth: 4 });
    const cw = rotateRoom90(r, "cw");
    expect(cw).toMatchObject({ x: 3, y: 0, width: 4, depth: 6 });
    expect(cw.x + cw.width / 2).toBe(r.x + r.width / 2);
    expect(cw.y + cw.depth / 2).toBe(r.y + r.depth / 2);
    expect(rotateRoom90(r, "ccw")).toMatchObject({ x: 3, y: 0, width: 4, depth: 6 });
    expect(cw.openings).toBeUndefined();
    expect(cw).toMatchObject({ id: "r1", name: "Room", type: "office" });
  });

  it("clockwise maps every wall and offset as specified", () => {
    const W = 7.5;
    const cw = rotateRoom90(busyRoom(), "cw");
    const by = Object.fromEntries(cw.openings!.map((o) => [o.id, [o.wall, o.offset]]));
    expect(by).toEqual({
      s1: ["west", round2(W - 0.4 - 0.9)],   // south -> west, W - offset - ow
      s2: ["west", round2(W - 3.15 - 1.8)],
      n1: ["east", round2(W - 5.1 - 2.05)],  // north -> east, W - offset - ow
      e1: ["south", 0.35],                   // east -> south, same offset
      w1: ["north", 2.7],                    // west -> north, same offset
      w2: ["north", 0],
    });
    // Everything else about an opening is kept, and so is the order.
    expect(cw.openings!.map((o) => o.id)).toEqual(["s1", "s2", "n1", "e1", "w1", "w2"]);
    expect(cw.openings![0]).toMatchObject({ kind: "door", width: 0.9, height: 2.1 });
    expect(cw.openings![1]).not.toHaveProperty("height");
  });

  it("counter-clockwise maps every wall and offset as specified", () => {
    const D = 4.2;
    const ccw = rotateRoom90(busyRoom(), "ccw");
    const by = Object.fromEntries(ccw.openings!.map((o) => [o.id, [o.wall, o.offset]]));
    expect(by).toEqual({
      s1: ["east", 0.4],                     // south -> east, same offset
      s2: ["east", 3.15],
      n1: ["west", 5.1],                     // north -> west, same offset
      e1: ["north", round2(D - 0.35 - 1.2)], // east -> north, D - offset - ow
      w1: ["south", round2(D - 2.7 - 1.1)],  // west -> south, D - offset - ow
      w2: ["south", round2(D - 0 - 0.6)],
    });
  });

  it("the mapping is the real rotation: each opening's end points turn 90 degrees about the centre", () => {
    const r = busyRoom();
    const cx = r.x + r.width / 2, cy = r.y + r.depth / 2;
    for (const direction of ["cw", "ccw"] as const) {
      const turned = rotateRoom90(r, direction);
      // Clockwise seen from above: (dx, dy) -> (dy, -dx). Counter-clockwise: (dx, dy) -> (-dy, dx).
      const turn = (p: { x: number; y: number }) => direction === "cw"
        ? { x: cx + (p.y - cy), y: cy - (p.x - cx) }
        : { x: cx - (p.y - cy), y: cy + (p.x - cx) };
      r.openings!.forEach((o, i) => {
        const before = openingSegment(r, o), after = openingSegment(turned, turned.openings![i]!);
        const want = [turn(before.a), turn(before.b)].sort((p, q) => p.x - q.x || p.y - q.y);
        const got = [after.a, after.b].sort((p, q) => p.x - q.x || p.y - q.y);
        got.forEach((g, k) => { expect(g.x).toBeCloseTo(want[k]!.x, 6); expect(g.y).toBeCloseTo(want[k]!.y, 6); });
      });
    }
  });

  it("four turns the same way give exactly the original room, openings included", () => {
    for (const start of [busyRoom(), room(), room({ x: 0.1, y: 0.2, width: 0.3, depth: 0.7, openings: [{ id: "o", kind: "window", wall: "north", offset: 0.1, width: 0.1 }] }), room({ x: -3.33, y: 7.77, width: 5.55, depth: 1.11, hasLift: true, type: "stair", openings: [] })]) {
      for (const direction of ["cw", "ccw"] as const) {
        let r = start;
        for (let i = 0; i < 4; i++) r = rotateRoom90(r, direction);
        expect(r).toStrictEqual(start);
        expect(JSON.stringify(r)).toBe(JSON.stringify(start));
      }
    }
  });

  it("clockwise then counter-clockwise (and the reverse) gives exactly the original room", () => {
    for (const start of [busyRoom(), room({ x: 0.1, y: 0.2, width: 0.3, depth: 0.7 })]) {
      expect(rotateRoom90(rotateRoom90(start, "cw"), "ccw")).toStrictEqual(start);
      expect(rotateRoom90(rotateRoom90(start, "ccw"), "cw")).toStrictEqual(start);
      // Two turns either way are the same half turn.
      expect(rotateRoom90(rotateRoom90(start, "cw"), "cw")).toStrictEqual(rotateRoom90(rotateRoom90(start, "ccw"), "ccw"));
    }
  });

  it("with a grid a room on the grid stays on it, and the invariants still hold exactly", () => {
    const start = room({ x: 2, y: 1, width: 4, depth: 3.5, openings: [{ id: "d", kind: "door", wall: "south", offset: 1, width: 1 }] });
    const once = rotateRoom90(start, "cw", { grid: 0.5 });
    // Half-difference 0.25 is a tie on a 0.5 grid: rounded away from zero in both directions, so it cancels on the way back.
    expect(once).toMatchObject({ x: 2.5, y: 0.5, width: 3.5, depth: 4 });
    expect(rotateRoom90(once, "ccw", { grid: 0.5 })).toStrictEqual(start);
    let r = start;
    for (let i = 0; i < 4; i++) { r = rotateRoom90(r, "cw", { grid: 0.5 }); expect((r.x * 2) % 1).toBe(0); expect((r.y * 2) % 1).toBe(0); }
    expect(r).toStrictEqual(start);
    r = start;
    for (let i = 0; i < 4; i++) r = rotateRoom90(r, "ccw", { grid: 0.25 });
    expect(r).toStrictEqual(start);
  });

  it("does not change its input and the result is a valid core room", () => {
    const start = busyRoom();
    const copy = JSON.parse(JSON.stringify(start)) as Room;
    const turned = rotateRoom90(start, "cw");
    expect(start).toEqual(copy);
    expect(turned.openings).not.toBe(start.openings);
    expect(RoomSchema.safeParse(turned).success).toBe(true);
    // Openings that fitted their walls still fit after the turn.
    const s = new ModelingSession();
    s.createBuilding({ name: "T", width: 20, depth: 20 });
    s.addRoom(0, { ...turned, x: 5, y: 5 });
    expect(validateBuilding(s.building!).issues.filter((i) => i.code === "OPENING_OUT_OF_WALL")).toEqual([]);
  });
});

describe("floorplan2d: doors and windows on walls", () => {
  const r = room(); // x 2..8, y 1..5; width 6, depth 4

  it("projects a point onto the nearest wall, inside or outside the room", () => {
    expect(projectPointToWall(r, { x: 4, y: 1.2 })).toMatchObject({ wall: "south", along: 2 });
    expect(projectPointToWall(r, { x: 4, y: 4.9 })).toMatchObject({ wall: "north", along: 2 });
    expect(projectPointToWall(r, { x: 2.3, y: 3 })).toMatchObject({ wall: "west", along: 2 });
    expect(projectPointToWall(r, { x: 7.8, y: 2 })).toMatchObject({ wall: "east", along: 1 });
    expect(projectPointToWall(r, { x: 5, y: -3 })).toMatchObject({ wall: "south", along: 3, distance: 4 });
    expect(projectPointToWall(r, { x: 11, y: 4 })).toMatchObject({ wall: "east", along: 3, distance: 3 });
    expect(wallLength(r, "north")).toBe(6);
    expect(wallLength(r, "west")).toBe(4);
  });

  it("clamps an offset into [0, wallLen - width]", () => {
    expect(clampOpeningOffset(6, 1, 2.337)).toBe(2.34);
    expect(clampOpeningOffset(6, 1, -4)).toBe(0);
    expect(clampOpeningOffset(6, 1, 5.5)).toBe(5);
    expect(clampOpeningOffset(6, 8, 3)).toBe(0); // wider than the wall
    expect(Object.is(clampOpeningOffset(6, 1, -0), -0)).toBe(false);
  });

  it("placing at a point centres the opening under the pointer and keeps it on the wall", () => {
    expect(placeOpeningAt(r, { x: 5, y: 1.1 }, 1)).toEqual({ wall: "south", offset: 2.5, overlaps: false });
    expect(placeOpeningAt(r, { x: 2.1, y: 1 }, 1)).toEqual({ wall: "south", offset: 0, overlaps: false });
    expect(placeOpeningAt(r, { x: 7.95, y: 5 }, 1)).toEqual({ wall: "north", offset: 5, overlaps: false });
    expect(placeOpeningAt(r, { x: 8, y: 4.9 }, 1.2)).toEqual({ wall: "east", offset: 2.8, overlaps: false });
    expect(placeOpeningAt(r, { x: 5.13, y: 1 }, 1, { grid: 0.25 })).toEqual({ wall: "south", offset: 2.75, overlaps: false });
    // A forced wall ignores which wall is nearest.
    expect(placeOpeningAt(r, { x: 5, y: 1.1 }, 1, { wall: "west" })).toEqual({ wall: "west", offset: 0, overlaps: false });
  });

  it("detects overlaps on the same wall only, and touching ends are not an overlap", () => {
    const a = { wall: "south" as const, offset: 1, width: 1 };
    expect(openingsOverlap(a, { wall: "south", offset: 1.5, width: 1 })).toBe(true);
    expect(openingsOverlap(a, { wall: "south", offset: 2, width: 1 })).toBe(false);
    expect(openingsOverlap(a, { wall: "south", offset: 0, width: 1 })).toBe(false);
    expect(openingsOverlap(a, { wall: "north", offset: 1, width: 1 })).toBe(false);
    expect(openingsOverlap(a, { wall: "south", offset: 0, width: 5 })).toBe(true);

    const b = busyRoom();
    expect(findOverlappingOpenings(b.openings, { wall: "south", offset: 1, width: 2.5 }).map((o) => o.id)).toEqual(["s1", "s2"]);
    expect(findOverlappingOpenings(b.openings, { wall: "south", offset: 0.5, width: 0.5 }, "s1")).toEqual([]);
    expect(findOverlappingOpenings(undefined, a)).toEqual([]);
  });

  it("placeOpeningAt reports an overlap, or moves to the nearest free spot when asked", () => {
    const b = busyRoom(); // south wall 7.5 long: s1 0.4..1.3, s2 3.15..4.95
    const at = { x: b.x + 3.5, y: b.y };
    expect(placeOpeningAt(b, at, 1)).toEqual({ wall: "south", offset: 3, overlaps: true });
    expect(placeOpeningAt(b, at, 1, { avoidOverlap: true })).toEqual({ wall: "south", offset: 2.15, overlaps: false });
    expect(placeOpeningAt(b, { x: b.x + 4.6, y: b.y }, 1, { avoidOverlap: true })).toEqual({ wall: "south", offset: 4.95, overlaps: false });
    // Dragging s2 itself: it does not collide with its own old place.
    expect(placeOpeningAt(b, at, 1.8, { ignoreId: "s2" })).toEqual({ wall: "south", offset: 2.6, overlaps: false });
    // No gap wide enough: stays where asked and says so.
    expect(placeOpeningAt(b, at, 3, { avoidOverlap: true })).toMatchObject({ wall: "south", overlaps: true });
  });

  it("findFreeOffset picks the nearest gap that fits, or null", () => {
    const b = busyRoom();
    expect(findFreeOffset(b, "south", 1, 3)).toBe(2.15);
    expect(findFreeOffset(b, "south", 0.4, 0.1)).toBe(0);
    expect(findFreeOffset(b, "south", 1.85, 0)).toBe(1.3);
    expect(findFreeOffset(b, "south", 2, 6)).toBe(5.5);
    expect(findFreeOffset(b, "south", 3, 2)).toBeNull();
    expect(findFreeOffset(b, "south", 1.8, 3.2, "s2")).toBe(3.2);
    expect(findFreeOffset(room(), "north", 1, 9)).toBe(5);
    expect(findFreeOffset(room(), "north", 7, 0)).toBeNull();
  });

  it("generates ids that are unique in the room", () => {
    expect(generateOpeningId(undefined, "door")).toBe("door-1");
    expect(generateOpeningId([{ id: "door-1", kind: "door", wall: "south", offset: 0, width: 1 }, { id: "door-3", kind: "door", wall: "south", offset: 2, width: 1 }], "door")).toBe("door-2");
    expect(generateOpeningId([{ id: "door-1", kind: "door", wall: "south", offset: 0, width: 1 }], "window")).toBe("window-1");
  });

  it("add / move / update / delete return new arrays and never touch the room", () => {
    const b = busyRoom();
    const frozen = JSON.parse(JSON.stringify(b)) as Room;
    Object.freeze(b.openings);
    b.openings!.forEach((o) => Object.freeze(o));

    const added = addRoomOpening(b, { kind: "door", wall: "north", offset: 1 });
    expect(added).toHaveLength(7);
    expect(added[6]).toEqual({ id: "door-1", kind: "door", wall: "north", offset: 1, width: DEFAULT_OPENING_WIDTH.door });
    expect(addRoomOpening(b, { kind: "window", wall: "east", offset: 99, width: 1.5, height: 1.2, id: "big" })[6])
      .toEqual({ id: "big", kind: "window", wall: "east", offset: 2.7, width: 1.5, height: 1.2 });
    expect(addRoomOpening(room(), { kind: "window", wall: "south", offset: -1 })).toEqual([{ id: "window-1", kind: "window", wall: "south", offset: 0, width: 1.2 }]);

    const moved = moveRoomOpening(b, "s2", { offset: 99 });
    expect(moved.find((o) => o.id === "s2")).toMatchObject({ wall: "south", offset: 5.7 });
    expect(moveRoomOpening(b, "s2", { wall: "west", offset: 3 }).find((o) => o.id === "s2")).toMatchObject({ wall: "west", offset: 2.4 });
    expect(moved.map((o) => o.id)).toEqual(b.openings!.map((o) => o.id));

    const updated = updateRoomOpening(b, "n1", { width: 6, kind: "door" });
    expect(updated.find((o) => o.id === "n1")).toEqual({ id: "n1", kind: "door", wall: "north", offset: 1.5, width: 6, height: 1.4 });
    expect(updateRoomOpening(b, "n1", { height: null }).find((o) => o.id === "n1")).not.toHaveProperty("height");
    expect(updateRoomOpening(b, "s2", { height: 1.1 }).find((o) => o.id === "s2")).toMatchObject({ height: 1.1, offset: 3.15 });

    const deleted = deleteRoomOpening(b, "e1");
    expect(deleted.map((o) => o.id)).toEqual(["s1", "s2", "n1", "w1", "w2"]);

    expect(b).toEqual(frozen);
    for (const list of [added, moved, updated, deleted]) {
      expect(list).not.toBe(b.openings);
      for (const o of list) expect(b.openings!.includes(o)).toBe(false);
    }
  });

  it("an unknown opening id throws instead of silently doing nothing", () => {
    const b = busyRoom();
    expect(() => moveRoomOpening(b, "nope", { offset: 1 })).toThrow(OpeningNotFoundError);
    expect(() => updateRoomOpening(b, "nope", { width: 1 })).toThrow(/"nope"/);
    expect(() => deleteRoomOpening(room(), "x")).toThrow(OpeningNotFoundError);
  });

  it("the returned arrays go straight into modifyRoom and pass validation", () => {
    const s = new ModelingSession();
    s.createBuilding({ name: "T", width: 20, depth: 10 });
    s.addRoom(0, r);
    const current = () => s.building!.floors[0]!.rooms[0]!;
    const place = placeOpeningAt(current(), { x: 5, y: 1 }, 0.9);
    expect(s.modifyRoom(0, "r1", { openings: addRoomOpening(current(), { kind: "door", ...place }) }).ok).toBe(true);
    expect(s.modifyRoom(0, "r1", { openings: addRoomOpening(current(), { kind: "window", wall: "east", offset: 1 }) }).ok).toBe(true);
    expect(s.modifyRoom(0, "r1", { openings: moveRoomOpening(current(), "window-1", { offset: 50 }) }).ok).toBe(true);
    expect(s.modifyRoom(0, "r1", { openings: updateRoomOpening(current(), "door-1", { width: 1.4 }) }).ok).toBe(true);
    const openings: Opening[] = current().openings!;
    expect(openings).toEqual([
      { id: "door-1", kind: "door", wall: "south", offset: 2.55, width: 1.4 },
      { id: "window-1", kind: "window", wall: "east", offset: 2.8, width: 1.2 },
    ]);
    expect(validateBuilding(s.building!).issues.filter((i) => i.code === "OPENING_OUT_OF_WALL")).toEqual([]);
    expect(s.modifyRoom(0, "r1", { openings: deleteRoomOpening(current(), "door-1") }).ok).toBe(true);
    expect(current().openings!.map((o) => o.id)).toEqual(["window-1"]);
  });
});

describe("floorplan2d: review regressions", () => {
  /** Small deterministic generator, so a failure is reproducible. */
  function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it("rotation is exact for numbers with up to 8 decimals, on and off the grid", () => {
    const next = rng(20261212);
    const num = (max: number, decimals: number) => Number((next() * max).toFixed(decimals));
    for (let i = 0; i < 400; i++) {
      const decimals = i % 9; // 0..8
      const width = num(12, decimals) + 1, depth = num(12, decimals) + 1;
      const ow = Number((0.3 + next() * 0.5).toFixed(decimals));
      const r = room({
        x: num(30, decimals), y: num(30, decimals),
        width: Number(width.toFixed(decimals)), depth: Number(depth.toFixed(decimals)),
        openings: [
          { id: "a", kind: "door", wall: "south", offset: Number((next() * 0.2).toFixed(decimals)), width: ow },
          { id: "b", kind: "window", wall: "east", offset: Number((next() * 0.2).toFixed(decimals)), width: ow },
        ],
      });
      for (const opts of [{}, { grid: 0.25 }, { grid: 0.5 }]) {
        expect(rotateRoom90(rotateRoom90(r, "cw", opts), "ccw", opts)).toEqual(r);
        expect(rotateRoom90(rotateRoom90(r, "ccw", opts), "cw", opts)).toEqual(r);
        let four = r;
        for (let k = 0; k < 4; k++) four = rotateRoom90(four, "cw", opts);
        expect(four).toEqual(r);
      }
    }
  });

  it("an edge does not swallow the grid line one step away from it", () => {
    const opts = { grid: 0.25, footprint: FOOTPRINT };
    expect(snapValue(0.25, "x", opts).value).toBe(0.25);
    expect(snapValue(0.3, "x", opts).value).toBe(0.25);
    expect(snapValue(19.75, "x", opts).value).toBe(19.75);
    expect(snapValue(0.1, "x", opts)).toEqual({ value: 0, guide: { axis: "x", value: 0, source: "footprint" } });
    // Without a grid the full tolerance still applies.
    expect(snapValue(0.25, "x", { footprint: FOOTPRINT }).value).toBe(0);
    // A room can be moved to leave exactly one grid step beside a wall.
    expect(moveRoomRect({ x: 5, y: 5, width: 4, depth: 3 }, { dx: -4.75, dy: 0 }, opts).x).toBe(0.25);
  });

  it("a grid that is not a positive finite number means no grid", () => {
    for (const grid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(snapValue(3.337, "x", { grid }).value).toBe(3.34);
      expect(rotateRoom90(room(), "cw", { grid })).toEqual(rotateRoom90(room(), "cw"));
    }
  });

  it("with snapping off there are no guides, even when the drag lands on an edge", () => {
    const opts = { enabled: false, footprint: FOOTPRINT, rooms: [room()] };
    expect(rectFromDrag({ x: 0, y: 0 }, { x: 2, y: 1 }, opts).guides).toEqual([]);
    expect(moveRoomRect({ x: 3, y: 3, width: 2, depth: 2 }, { dx: -3, dy: -3 }, opts).guides).toEqual([]);
    expect(resizeRoomRect(room(), "e", { x: 20, y: 0 }, opts).guides).toEqual([]);
  });

  it("gives one guide per line, the footprint winning over a wall on the same line", () => {
    const flush = room({ id: "flush", x: 0, y: 0, width: 5, depth: 5 });
    const guides = rectFromDrag({ x: 0.05, y: 6 }, { x: 5.02, y: 8 }, { footprint: FOOTPRINT, rooms: [flush] }).guides;
    const onX = guides.filter((g) => g.axis === "x");
    expect(onX.filter((g) => g.value === 0)).toEqual([{ axis: "x", value: 0, source: "footprint" }]);
    expect(onX.filter((g) => g.value === 5)).toHaveLength(1);
  });

  it("resizing leaves the edges and sizes the handle does not touch exactly as they were", () => {
    const odd = { x: 1.2345, y: 2.3456, width: 3.4567, depth: 4.5678 };
    const e = resizeRoomRect(odd, "e", { x: 9, y: 0 }, { grid: 0.5 });
    expect(e.x).toBe(odd.x);
    expect(e.y).toBe(odd.y);
    expect(e.depth).toBe(odd.depth);
    expect(e.x + e.width).toBeCloseTo(9, 6);
    const n = resizeRoomRect(odd, "n", { x: 0, y: 8 }, { grid: 0.5 });
    expect([n.x, n.y, n.width]).toEqual([odd.x, odd.y, odd.width]);
    expect(n.y + n.depth).toBeCloseTo(8, 6);
    const w = resizeRoomRect(odd, "w", { x: 0.5, y: 0 }, { grid: 0.5 });
    expect(w.x).toBe(0.5);
    expect(w.x + w.width).toBeCloseTo(odd.x + odd.width, 6); // the east edge did not move
    expect([w.y, w.depth]).toEqual([odd.y, odd.depth]);
  });

  it("a minimum size that is not a number falls back to the default", () => {
    const r = resizeRoomRect(room(), "e", { x: -50, y: 0 }, { minSize: Number.NaN });
    expect(r.width).toBe(0.1);
    expect(Number.isFinite(r.x)).toBe(true);
  });

  it("never rounds an opening past the end of a millimetre-sized wall", () => {
    // Wall 3.005, opening 1: the last valid offset is 2.005; rounding to 2.01 would overshoot by 5 mm.
    const at = clampOpeningOffset(3.005, 1, 99);
    expect(at).toBe(2);
    expect(at + 1).toBeLessThanOrEqual(3.005);
    expect(clampOpeningOffset(3, 1, 99)).toBe(2);
    expect(clampOpeningOffset(3.005, 1, 1.004)).toBe(1);
  });

  it("finds the free gap between millimetre-placed openings", () => {
    const r = room({
      width: 6, depth: 4,
      openings: [
        { id: "a", kind: "window", wall: "south", offset: 0, width: 1.005 },
        { id: "b", kind: "window", wall: "south", offset: 2.015, width: 1 },
      ],
    });
    // The gap is 1.005 .. 2.015 (1.01 wide); a 1.00 opening fits only at 1.01.
    const at = findFreeOffset(r, "south", 1, 1.005);
    expect(at).toBe(1.01);
    expect(findOverlappingOpenings(r.openings, { wall: "south", offset: at!, width: 1 })).toEqual([]);
    // A gap with no centimetre position that fits is still refused.
    expect(findFreeOffset({ ...r, openings: [r.openings![0]!, { ...r.openings![1]!, offset: 2.008, width: 3.992 }] }, "south", 1, 1.005)).toBeNull();
  });

  it("refuses to add an opening with an id the room already uses", () => {
    const r = busyRoom();
    expect(() => addRoomOpening(r, { id: "s1", kind: "door", wall: "north", offset: 0 })).toThrow(DuplicateOpeningIdError);
    expect(r.openings).toHaveLength(6); // the input is untouched
    expect(addRoomOpening(r, { id: "fresh", kind: "door", wall: "north", offset: 0 })).toHaveLength(7);
  });

  it("a canvas size that is not a number gives a usable viewport, not NaN", () => {
    const vp = createPlanViewport({ footprint: FOOTPRINT, canvasWidth: Number.NaN, canvasHeight: Number.POSITIVE_INFINITY });
    const p = planToPixel(vp, { x: 1, y: 1 });
    expect(Number.isFinite(vp.scale)).toBe(true);
    expect(Number.isFinite(p.px) && Number.isFinite(p.py)).toBe(true);
  });
});

describe("Phase 2.8: resizeRoomOpening", () => {
  const room = {
    width: 4, depth: 3,
    openings: [
      { id: "d", kind: "door" as const, wall: "south" as const, offset: 1, width: 0.9, height: 2.1 },
      { id: "w", kind: "window" as const, wall: "east" as const, offset: 1.6, width: 1.2 },
    ],
  };
  const get = (list: Opening[], id: string): Opening => list.find((o) => o.id === id)!;

  it("widens and narrows, keeps everything else, and never mutates the room", () => {
    const before = JSON.stringify(room);
    const wider = resizeRoomOpening(room, "d", 1.1);
    expect(get(wider, "d")).toMatchObject({ offset: 1, width: 1.1, height: 2.1 });
    expect(get(wider, "w")).toEqual(room.openings[1]);
    expect(get(resizeRoomOpening(room, "d", 0.7), "d")).toMatchObject({ offset: 1, width: 0.7 });
    expect(JSON.stringify(room)).toBe(before);
    expect(wider).not.toBe(room.openings);
  });

  it("stops at the 0.6 m minimum and at the wall less 0.1 m", () => {
    expect(OPENING_MIN_WIDTH).toBe(0.6);
    expect(get(resizeRoomOpening(room, "d", 0.1), "d").width).toBe(0.6);
    expect(get(resizeRoomOpening(room, "d", -5), "d").width).toBe(0.6);
    const max = get(resizeRoomOpening(room, "d", 99), "d");
    expect(max.width).toBe(3.9);
    expect(max.offset + max.width).toBeLessThanOrEqual(4);
    expect(openingWidthLimits(4)).toEqual({ min: 0.6, max: 3.9 });
  });

  it("slides the opening back when the wider one would run past the end of the wall", () => {
    // East wall is 3 m long; the window sits at 1.6..2.8. At 1.8 m wide it must start at 1.2 or earlier.
    const o = get(resizeRoomOpening(room, "w", 1.8), "w");
    expect(o.width).toBe(1.8);
    expect(o.offset).toBe(1.2);
    for (const width of [0.6, 1, 1.4, 2, 2.6, 2.9, 5]) {
      const r = get(resizeRoomOpening(room, "w", width), "w");
      expect(r.offset).toBeGreaterThanOrEqual(0);
      expect(r.offset + r.width).toBeLessThanOrEqual(3 + 1e-9);
    }
  });

  it("rounds to centimetres and leaves the list alone for an unknown id or a non-number", () => {
    expect(get(resizeRoomOpening(room, "d", 1.23456), "d").width).toBe(1.23);
    expect(resizeRoomOpening(room, "nope", 2)).toEqual(room.openings);
    expect(resizeRoomOpening(room, "nope", 2)).not.toBe(room.openings);
    expect(resizeRoomOpening(room, "d", Number.NaN)).toEqual(room.openings);
    expect(resizeRoomOpening({ width: 4, depth: 3 }, "d", 2)).toEqual([]);
  });

  it("on a wall shorter than the minimum the opening just fits the wall", () => {
    const tiny = { width: 0.5, depth: 3, openings: [{ id: "d", kind: "door" as const, wall: "south" as const, offset: 0.1, width: 0.3 }] };
    const o = get(resizeRoomOpening(tiny, "d", 2), "d");
    expect(o.width).toBe(0.4);
    expect(o.offset + o.width).toBeLessThanOrEqual(0.5 + 1e-9);
  });
});
