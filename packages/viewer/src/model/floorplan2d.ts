/**
 * 2D floor plan geometry and editing maths (Phase 2, WP1).
 *
 * Pure functions only: no React, no Three.js, no DOM, no storage. Nothing here keeps a model of its
 * own; every function takes core `Room` / `Opening` / `Footprint` values and returns plain numbers,
 * a new Room, or a new `Opening[]` ready for `session.modifyRoom(level, id, { ... })`.
 *
 * Plan coordinates are the core's (packages/core/src/schema.ts), in metres: X grows east, Y grows
 * north, a room is [x, x+width] x [y, y+depth]; south = the y edge, north = y+depth, west = x,
 * east = x+width. An opening's offset runs from the west end (north/south walls) or the south end
 * (east/west walls). Canvas pixels have Y pointing down, so north is up on screen.
 */
import type { Footprint, Opening, OpeningKind, Room, Wall } from "@arch-agent-studio/core";

export interface PlanPoint { x: number; y: number }
export interface PixelPoint { px: number; py: number }
export interface PlanRect { x: number; y: number; width: number; depth: number }

const EPS = 1e-9;

/** Round to 2 decimals (centimetres), never returning -0. */
export function round2(v: number): number { return Math.round(v * 100) / 100 + 0; }
/** Round to 6 decimals: removes floating-point noise from sums of centimetre values. */
function round6(v: number): number { return Math.round(v * 1e6) / 1e6 + 0; }
/** Round to 9 decimals (nanometres). Used by rotation, see rotateRoom90. */
function round9(v: number): number { return Math.round(v * 1e9) / 1e9 + 0; }
/** A usable grid step, or undefined for "no grid" (0, negative, NaN and Infinity all mean no grid). */
function gridStep(grid: number | undefined): number | undefined {
  return grid !== undefined && Number.isFinite(grid) && grid > 0 ? grid : undefined;
}
function clamp(v: number, lo: number, hi: number): number { return Math.min(Math.max(v, lo), hi); }
/** Centimetre rounding towards the given side, tolerant of floating-point noise. */
function floor2(v: number): number { return Math.floor(v * 100 + 1e-6) / 100 + 0; }
function ceil2(v: number): number { return Math.ceil(v * 100 - 1e-6) / 100 + 0; }

// ---------------------------------------------------------------- viewport

export interface PlanViewportInput {
  footprint: Footprint;
  canvasWidth: number;
  canvasHeight: number;
  /** Free space kept around the footprint at zoom 1, in pixels (default 24). */
  padding?: number;
  /** 1 = the footprint fits the canvas (default). */
  zoom?: number;
  /** Extra shift of the drawing in pixels (right / down positive). */
  panX?: number;
  panY?: number;
}

export interface PlanViewport {
  /** Pixels per metre. */
  scale: number;
  /** Pixel position of the plan origin (0, 0), the footprint's south-west corner. */
  originPx: number;
  originPy: number;
  canvasWidth: number;
  canvasHeight: number;
}

/** A viewport that centres the footprint in the canvas and fits it inside the padding at zoom 1. */
export function createPlanViewport(input: PlanViewportInput): PlanViewport {
  const { footprint } = input;
  const canvasWidth = Number.isFinite(input.canvasWidth) ? input.canvasWidth : 0;
  const canvasHeight = Number.isFinite(input.canvasHeight) ? input.canvasHeight : 0;
  const padding = Math.max(0, input.padding ?? 24);
  const zoom = input.zoom !== undefined && Number.isFinite(input.zoom) && input.zoom > 0 ? input.zoom : 1;
  const fit = Math.min((canvasWidth - 2 * padding) / footprint.width, (canvasHeight - 2 * padding) / footprint.depth);
  // A canvas smaller than its padding (or not laid out yet) must still give a usable, invertible scale.
  const scale = (Number.isFinite(fit) && fit > 0 ? fit : 1) * zoom;
  return {
    scale,
    originPx: canvasWidth / 2 + (input.panX ?? 0) - (footprint.width / 2) * scale,
    originPy: canvasHeight / 2 + (input.panY ?? 0) + (footprint.depth / 2) * scale,
    canvasWidth, canvasHeight,
  };
}

export function planToPixel(vp: PlanViewport, p: PlanPoint): PixelPoint {
  return { px: vp.originPx + p.x * vp.scale, py: vp.originPy - p.y * vp.scale };
}
export function pixelToPlan(vp: PlanViewport, p: PixelPoint): PlanPoint {
  return { x: (p.px - vp.originPx) / vp.scale + 0, y: (vp.originPy - p.py) / vp.scale + 0 };
}
/** A length in pixels as metres, e.g. to turn a 10 px pick radius into a plan tolerance. */
export function pixelsToMetres(vp: PlanViewport, pixels: number): number { return pixels / vp.scale; }
export function metresToPixels(vp: PlanViewport, metres: number): number { return metres * vp.scale; }

/** The room's rectangle in pixels (left/top is its north-west corner). */
export function roomToPixelRect(vp: PlanViewport, room: PlanRect): { left: number; top: number; width: number; height: number } {
  const nw = planToPixel(vp, { x: room.x, y: room.y + room.depth });
  return { left: nw.px, top: nw.py, width: room.width * vp.scale, height: room.depth * vp.scale };
}

// ---------------------------------------------------------------- snapping

export interface SnapOptions {
  /** false turns all snapping off (values are still rounded to centimetres). Default true. */
  enabled?: boolean;
  /** Grid step in metres, e.g. 0.25 or 0.5. 0 or undefined: no grid. */
  grid?: number;
  /** Snap to the footprint's four edges (x = 0 / width, y = 0 / depth). */
  footprint?: Footprint;
  /** Other rooms on the same floor whose wall lines attract. */
  rooms?: readonly PlanRect[] | readonly Room[];
  /** Id of the room being edited, left out of `rooms`. */
  excludeRoomId?: string;
  /** How close (metres) a value must be to an edge to snap to it. Default 0.3; with a grid, never more than half a grid step. */
  tolerance?: number;
}

/** A line the edited shape was aligned with, for the 2D canvas to draw as a dashed guide. */
export interface SnapGuide {
  /** "x": a vertical line at x = value. "y": a horizontal line at y = value. */
  axis: "x" | "y";
  value: number;
  source: "footprint" | "room";
  /** For source "room": the room whose wall this is. */
  roomId?: string;
}

export const DEFAULT_SNAP_TOLERANCE = 0.3;

interface EdgeCandidate { value: number; source: "footprint" | "room"; roomId?: string }

function edgeCandidates(axis: "x" | "y", opts: SnapOptions): EdgeCandidate[] {
  const out: EdgeCandidate[] = [];
  if (opts.footprint) {
    out.push({ value: 0, source: "footprint" }, { value: axis === "x" ? opts.footprint.width : opts.footprint.depth, source: "footprint" });
  }
  for (const r of opts.rooms ?? []) {
    const id = (r as Partial<Room>).id;
    if (id !== undefined && id === opts.excludeRoomId) continue;
    const lo = axis === "x" ? r.x : r.y;
    const hi = lo + (axis === "x" ? r.width : r.depth);
    out.push({ value: lo, source: "room", ...(id !== undefined ? { roomId: id } : {}) }, { value: hi, source: "room", ...(id !== undefined ? { roomId: id } : {}) });
  }
  return out;
}

function toGuide(axis: "x" | "y", c: EdgeCandidate): SnapGuide {
  return { axis, value: round2(c.value), source: c.source, ...(c.roomId !== undefined ? { roomId: c.roomId } : {}) };
}

function nearestEdge(value: number, candidates: readonly EdgeCandidate[], tolerance: number): EdgeCandidate | null {
  let best: EdgeCandidate | null = null;
  let bestDist = Infinity;
  for (const c of candidates) {
    const d = Math.abs(c.value - value);
    // Footprint edges come first in the list and win ties, so the lot boundary beats a wall on the same line.
    if (d <= tolerance + EPS && d < bestDist - EPS) { best = c; bestDist = d; }
  }
  return best;
}

function snapToGrid(value: number, grid: number | undefined): number {
  const step = gridStep(grid);
  return step !== undefined ? Math.round(value / step) * step : value;
}

/**
 * How close a value must be to an edge to snap to it. With a grid the reach is capped at half a
 * grid step, so an edge never swallows the grid line next to it (with a 0.25 m grid you can still
 * leave a 0.25 m gap beside a wall).
 */
function edgeReach(opts: SnapOptions): number {
  const t = opts.tolerance ?? DEFAULT_SNAP_TOLERANCE;
  const tolerance = Number.isFinite(t) && t >= 0 ? t : DEFAULT_SNAP_TOLERANCE;
  const step = gridStep(opts.grid);
  return step !== undefined ? Math.min(tolerance, step / 2) : tolerance;
}

/**
 * Snap one coordinate. An edge (footprint or another room's wall) within reach wins over the grid;
 * otherwise the value goes to the nearest grid line. The result is rounded to centimetres.
 */
export function snapValue(value: number, axis: "x" | "y", opts: SnapOptions = {}): { value: number; guide?: SnapGuide } {
  if (opts.enabled === false) return { value: round2(value) };
  const edge = nearestEdge(value, edgeCandidates(axis, opts), edgeReach(opts));
  if (edge) return { value: round2(edge.value), guide: toGuide(axis, edge) };
  return { value: round2(snapToGrid(value, opts.grid)) };
}

export function snapPoint(p: PlanPoint, opts: SnapOptions = {}): { point: PlanPoint; guides: SnapGuide[] } {
  const sx = snapValue(p.x, "x", opts), sy = snapValue(p.y, "y", opts);
  return { point: { x: sx.value, y: sy.value }, guides: [...(sx.guide ? [sx.guide] : []), ...(sy.guide ? [sy.guide] : [])] };
}

/** The candidate lines that the given coordinates lie on (after snapping), one guide per line. */
function guidesOnLines(axis: "x" | "y", coords: readonly number[], opts: SnapOptions): SnapGuide[] {
  if (opts.enabled === false) return [];
  const out: SnapGuide[] = [];
  for (const c of edgeCandidates(axis, opts)) {
    if (!coords.some((v) => Math.abs(v - c.value) < 1e-6)) continue;
    const g = toGuide(axis, c);
    // One guide per line. Footprint edges come first in the candidates, so they win over a wall on the same line.
    if (!out.some((o) => o.value === g.value)) out.push(g);
  }
  return out;
}

/** Shift along one axis that brings either end of [lo, lo+size] onto the nearest edge, else onto the grid. */
function snapSpan(lo: number, size: number, axis: "x" | "y", opts: SnapOptions): number {
  const candidates = edgeCandidates(axis, opts);
  const tolerance = edgeReach(opts);
  const a = nearestEdge(lo, candidates, tolerance);
  const b = nearestEdge(lo + size, candidates, tolerance);
  const da = a ? a.value - lo : Infinity, db = b ? b.value - (lo + size) : Infinity;
  if (a || b) return lo + (Math.abs(da) <= Math.abs(db) ? da : db);
  return snapToGrid(lo, opts.grid);
}

/**
 * Snap a rectangle that is being moved: its size never changes. On each axis the nearer of its two
 * edges is pulled onto a footprint/room edge within the tolerance; with no edge nearby its
 * west/south edge goes to the grid. `guides` lists every line an edge ended up on.
 */
export function snapRect(rect: PlanRect, opts: SnapOptions = {}): { rect: PlanRect; guides: SnapGuide[] } {
  if (opts.enabled === false) return { rect: { ...rect, x: round2(rect.x), y: round2(rect.y) }, guides: [] };
  const x = round2(snapSpan(rect.x, rect.width, "x", opts));
  const y = round2(snapSpan(rect.y, rect.depth, "y", opts));
  return {
    rect: { x, y, width: rect.width, depth: rect.depth },
    guides: [...guidesOnLines("x", [x, x + rect.width], opts), ...guidesOnLines("y", [y, y + rect.depth], opts)],
  };
}

// ---------------------------------------------------------------- drawing, moving, resizing

export interface EditResult extends PlanRect { guides: SnapGuide[] }

/**
 * The rectangle dragged out between two plan points, in any direction: both corners are snapped,
 * then normalised to a positive width/depth and rounded to centimetres. A click without a drag
 * gives width or depth 0; the caller decides whether that is worth a room.
 */
export function rectFromDrag(start: PlanPoint, end: PlanPoint, opts: SnapOptions = {}): EditResult {
  const a = snapPoint(start, opts), b = snapPoint(end, opts);
  const x = Math.min(a.point.x, b.point.x), y = Math.min(a.point.y, b.point.y);
  const width = round2(Math.abs(b.point.x - a.point.x)), depth = round2(Math.abs(b.point.y - a.point.y));
  return {
    x: round2(x), y: round2(y), width, depth,
    guides: [...guidesOnLines("x", [x, x + width], opts), ...guidesOnLines("y", [y, y + depth], opts)],
  };
}

/** The room's rectangle after dragging it by (dx, dy) metres, snapped. The size is untouched. */
export function moveRoomRect(room: PlanRect, delta: { dx: number; dy: number }, opts: SnapOptions = {}): EditResult {
  const { rect, guides } = snapRect({ x: room.x + delta.dx, y: room.y + delta.dy, width: room.width, depth: room.depth }, opts);
  return { ...rect, guides };
}

export const RESIZE_HANDLES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const;
export type ResizeHandle = (typeof RESIZE_HANDLES)[number];

/** Smallest width/depth a resize drag can produce. Below the validator's minimum on purpose, so too-small rooms show up red instead of being silently refused. */
export const DEFAULT_MIN_RESIZE = 0.1;

export interface ResizeOptions extends SnapOptions {
  /** Smallest width/depth in metres (default 0.1). */
  minSize?: number;
}

/**
 * The room's rectangle while the given handle is dragged to plan point `to`. Only the edges the
 * handle owns move (snapped); the opposite edges stay put. A drag past the opposite edge stops
 * `minSize` short of it, so the rectangle never flips or collapses. Nothing stops the rectangle
 * from leaving the footprint or overlapping a neighbour: the validator reports that.
 * Openings are not touched; refit them with the sandbox's sanitizeOpeningsForSize if needed.
 */
export function resizeRoomRect(room: PlanRect, handle: ResizeHandle, to: PlanPoint, opts: ResizeOptions = {}): EditResult {
  const wanted = opts.minSize ?? DEFAULT_MIN_RESIZE;
  const min = Math.max(0.01, Number.isFinite(wanted) ? wanted : DEFAULT_MIN_RESIZE);
  let west = room.x, east = room.x + room.width, south = room.y, north = room.y + room.depth;
  const moved: { x: number[]; y: number[] } = { x: [], y: [] };
  if (handle.includes("e")) { east = Math.max(snapValue(to.x, "x", opts).value, west + min); moved.x.push(east); }
  if (handle.includes("w")) { west = Math.min(snapValue(to.x, "x", opts).value, east - min); moved.x.push(west); }
  if (handle.includes("n")) { north = Math.max(snapValue(to.y, "y", opts).value, south + min); moved.y.push(north); }
  if (handle.includes("s")) { south = Math.min(snapValue(to.y, "y", opts).value, north - min); moved.y.push(south); }
  // Only what the handle moved is recomputed: an axis the handle does not touch keeps the room's exact x/width (or y/depth).
  return {
    x: moved.x.length ? round6(west) : room.x,
    y: moved.y.length ? round6(south) : room.y,
    width: moved.x.length ? round6(east - west) : room.width,
    depth: moved.y.length ? round6(north - south) : room.depth,
    guides: [...guidesOnLines("x", moved.x, opts), ...guidesOnLines("y", moved.y, opts)],
  };
}

// ---------------------------------------------------------------- hit testing

export function pointInRoom(room: PlanRect, p: PlanPoint, tolerance = 0): boolean {
  return p.x >= room.x - tolerance && p.x <= room.x + room.width + tolerance
    && p.y >= room.y - tolerance && p.y <= room.y + room.depth + tolerance;
}

/** Plan position of each of the 8 resize handles (corners and edge midpoints). */
export function handlePositions(room: PlanRect): Record<ResizeHandle, PlanPoint> {
  const w = room.x, e = room.x + room.width, s = room.y, n = room.y + room.depth;
  const cx = room.x + room.width / 2, cy = room.y + room.depth / 2;
  return {
    n: { x: cx, y: n }, s: { x: cx, y: s }, e: { x: e, y: cy }, w: { x: w, y: cy },
    ne: { x: e, y: n }, nw: { x: w, y: n }, se: { x: e, y: s }, sw: { x: w, y: s },
  };
}

/** The handle whose centre is within `tolerance` metres of the point (the nearest one), or null. */
export function hitTestHandle(room: PlanRect, p: PlanPoint, tolerance: number): ResizeHandle | null {
  const positions = handlePositions(room);
  let best: ResizeHandle | null = null;
  let bestDist = Infinity;
  for (const h of RESIZE_HANDLES) {
    const d = Math.hypot(positions[h].x - p.x, positions[h].y - p.y);
    if (d <= tolerance + EPS && d < bestDist) { best = h; bestDist = d; }
  }
  return best;
}

export function wallLength(room: { width: number; depth: number }, wall: Wall): number {
  return wall === "north" || wall === "south" ? room.width : room.depth;
}

/** The opening as a line segment on its wall, in plan coordinates (from its west/south end to its east/north end). */
export function openingSegment(room: PlanRect, o: Pick<Opening, "wall" | "offset" | "width">): { a: PlanPoint; b: PlanPoint } {
  const horizontal = o.wall === "south" || o.wall === "north";
  // Coordinates are kept to 6 decimals so sums like 0.5 + 2.7 + 1.1 do not carry floating-point noise.
  const from = round6((horizontal ? room.x : room.y) + o.offset), to = round6((horizontal ? room.x : room.y) + o.offset + o.width);
  if (horizontal) {
    const y = o.wall === "south" ? room.y : round6(room.y + room.depth);
    return { a: { x: from, y }, b: { x: to, y } };
  }
  const x = o.wall === "west" ? room.x : round6(room.x + room.width);
  return { a: { x, y: from }, b: { x, y: to } };
}

function distanceToSegment(p: PlanPoint, a: PlanPoint, b: PlanPoint): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** The room's opening within `tolerance` metres of the point (the nearest one), or null. */
export function hitTestOpening(room: Pick<Room, "x" | "y" | "width" | "depth" | "openings">, p: PlanPoint, tolerance: number): Opening | null {
  let best: Opening | null = null;
  let bestDist = Infinity;
  for (const o of room.openings ?? []) {
    const seg = openingSegment(room, o);
    const d = distanceToSegment(p, seg.a, seg.b);
    if (d <= tolerance + EPS && d < bestDist) { best = o; bestDist = d; }
  }
  return best;
}

/** The room under the point. Rooms later in the list are drawn on top, so the last match wins. */
export function hitTestRoom<R extends PlanRect>(rooms: readonly R[], p: PlanPoint): R | null {
  for (let i = rooms.length - 1; i >= 0; i--) {
    const r = rooms[i];
    if (r && pointInRoom(r, p)) return r;
  }
  return null;
}

export type PlanHit =
  | { kind: "handle"; roomId: string; handle: ResizeHandle }
  | { kind: "opening"; roomId: string; openingId: string }
  | { kind: "room"; roomId: string };

/**
 * What a pointer at `p` would grab on one floor, in the order a user expects: a resize handle of
 * the selected room, then a door/window (the selected room's first), then a room body.
 * `tolerance` is the pick radius in metres (use pixelsToMetres for a radius in pixels).
 */
export function hitTestPlan(rooms: readonly Room[], p: PlanPoint, opts: { selectedRoomId?: string; tolerance?: number } = {}): PlanHit | null {
  const tolerance = opts.tolerance ?? 0.2;
  const selected = opts.selectedRoomId !== undefined ? rooms.find((r) => r.id === opts.selectedRoomId) : undefined;
  if (selected) {
    const handle = hitTestHandle(selected, p, tolerance);
    if (handle) return { kind: "handle", roomId: selected.id, handle };
  }
  const ordered = selected ? [selected, ...[...rooms].reverse().filter((r) => r !== selected)] : [...rooms].reverse();
  for (const r of ordered) {
    const o = hitTestOpening(r, p, tolerance);
    if (o) return { kind: "opening", roomId: r.id, openingId: o.id };
  }
  const room = hitTestRoom(rooms, p);
  return room ? { kind: "room", roomId: room.id } : null;
}

// ---------------------------------------------------------------- 90 degree rotation

export type RotateDirection = "cw" | "ccw";

const CW_WALL: Record<Wall, Wall> = { south: "west", west: "north", north: "east", east: "south" };
const CCW_WALL: Record<Wall, Wall> = { south: "east", east: "north", north: "west", west: "south" };

/**
 * Rotate a room by 90 degrees about its centre, seen from above (north up): width and depth swap
 * and every opening moves to the wall its old wall turns into, keeping its place on that wall.
 * Returns a new room; the input is not changed.
 *
 * Without `grid` the centre stays exactly where it was. With `grid` the room's corner moves by a
 * whole number of grid steps (the exact half-difference of the sides, rounded away from zero), so a
 * room that sits on the grid stays on it; the centre may then shift by up to half a step.
 *
 * Either way rotating back undoes it exactly, and four turns the same way give the original room,
 * openings included. "Exactly" holds for every room whose numbers have at most 8 decimals, which
 * covers anything drawn or typed (the editor works in centimetres): results are kept to 9 decimals
 * so floating-point noise cancels. A room built from raw binary fractions such as 10/3 comes back
 * within 1e-9 m rather than bit-identical; no stateless rotation can do better, because
 * (x + h) - h is not always x in floating point.
 */
export function rotateRoom90<R extends Room>(room: R, direction: RotateDirection, opts: { grid?: number } = {}): R {
  const W = room.width, D = room.depth;
  const half = (W - D) / 2;
  const grid = gridStep(opts.grid);
  const shift = grid !== undefined ? Math.sign(half) * Math.round(Math.abs(half) / grid) * grid : half;
  const openings = room.openings?.map((o): Opening => {
    const flipped = (len: number) => round9(len - o.offset - o.width);
    let offset: number;
    if (direction === "cw") offset = o.wall === "south" || o.wall === "north" ? flipped(W) : o.offset;
    else offset = o.wall === "east" || o.wall === "west" ? flipped(D) : o.offset;
    return { ...o, wall: (direction === "cw" ? CW_WALL : CCW_WALL)[o.wall], offset };
  });
  return {
    ...room,
    x: round9(room.x + shift),
    y: round9(room.y - shift),
    width: D,
    depth: W,
    ...(openings !== undefined ? { openings } : {}),
  };
}

// ---------------------------------------------------------------- doors and windows on walls

export const DEFAULT_OPENING_WIDTH: Record<OpeningKind, number> = { door: 0.9, window: 1.2 };

/** The wall nearest to a plan point and how far along it the point is (metres from the wall's west/south end, not clamped). */
export function projectPointToWall(room: PlanRect, p: PlanPoint): { wall: Wall; along: number; distance: number } {
  const x = clamp(p.x, room.x, room.x + room.width), y = clamp(p.y, room.y, room.y + room.depth);
  const candidates: { wall: Wall; along: number; distance: number }[] = [
    { wall: "south", along: p.x - room.x, distance: Math.hypot(p.x - x, p.y - room.y) },
    { wall: "north", along: p.x - room.x, distance: Math.hypot(p.x - x, p.y - (room.y + room.depth)) },
    { wall: "west", along: p.y - room.y, distance: Math.hypot(p.x - room.x, p.y - y) },
    { wall: "east", along: p.y - room.y, distance: Math.hypot(p.x - (room.x + room.width), p.y - y) },
  ];
  let best = candidates[0]!;
  for (const c of candidates) if (c.distance < best.distance - EPS) best = c;
  return best;
}

/** Keep an opening inside its wall: offset in [0, wallLen - width], rounded to centimetres. An opening wider than the wall sits at 0. */
export function clampOpeningOffset(wallLen: number, width: number, offset: number): number {
  const max = Math.max(0, wallLen - width);
  const at = round2(clamp(offset, 0, max));
  // Rounding up to the next centimetre must not push the opening past the end of the wall.
  return at > max + EPS ? floor2(max) : at;
}

type OpeningSpan = Pick<Opening, "wall" | "offset" | "width">;

/** True when two openings are on the same wall and their spans share more than a point. */
export function openingsOverlap(a: OpeningSpan, b: OpeningSpan): boolean {
  return a.wall === b.wall && a.offset < b.offset + b.width - EPS && b.offset < a.offset + a.width - EPS;
}

/** The room's openings that `candidate` would overlap (leaving out the opening with id `ignoreId`, e.g. the one being moved). */
export function findOverlappingOpenings(openings: readonly Opening[] | undefined, candidate: OpeningSpan, ignoreId?: string): Opening[] {
  return (openings ?? []).filter((o) => o.id !== ignoreId && openingsOverlap(o, candidate));
}

/**
 * The offset nearest to `desired` at which an opening of `width` fits on `wall` without leaving the
 * wall or overlapping another opening, or null when no gap is wide enough.
 */
export function findFreeOffset(
  room: Pick<Room, "width" | "depth" | "openings">, wall: Wall, width: number, desired: number, ignoreId?: string,
): number | null {
  const len = wallLength(room, wall);
  const taken = (room.openings ?? [])
    .filter((o) => o.wall === wall && o.id !== ignoreId)
    .map((o) => ({ from: o.offset, to: o.offset + o.width }))
    .sort((a, b) => a.from - b.from);
  let best: number | null = null;
  let cursor = 0;
  const tryGap = (from: number, to: number) => {
    if (to - from < width - EPS) return;
    let at = round2(clamp(desired, from, Math.max(from, to - width)));
    // Centimetre rounding can push it just out of the gap: round towards the inside instead.
    if (at < from - EPS) at = ceil2(from);
    else if (at + width > to + EPS) at = floor2(to - width);
    if (at < from - EPS || at + width > to + EPS) return; // the gap has no centimetre position that fits
    if (best === null || Math.abs(at - desired) < Math.abs(best - desired) - EPS) best = at;
  };
  for (const t of taken) {
    tryGap(cursor, Math.min(t.from, len));
    cursor = Math.max(cursor, t.to);
  }
  tryGap(cursor, len);
  return best;
}

export interface PlaceOpeningOptions {
  /** Put it on this wall instead of the one nearest to the point. */
  wall?: Wall;
  /** Snap the offset to this step (metres) before clamping. */
  grid?: number;
  /** Move to the nearest free spot on the wall when the wanted one overlaps another opening. */
  avoidOverlap?: boolean;
  /** The opening being dragged, so it does not collide with itself. */
  ignoreId?: string;
}

/**
 * Where an opening of `width` lands when a pointer at plan point `p` places or drags it on a room:
 * on the nearest wall, centred under the pointer, kept inside the wall. `overlaps` says whether it
 * still collides with another opening on that wall (always false when avoidOverlap found a gap).
 */
export function placeOpeningAt(
  room: Pick<Room, "x" | "y" | "width" | "depth" | "openings">, p: PlanPoint, width: number, opts: PlaceOpeningOptions = {},
): { wall: Wall; offset: number; overlaps: boolean } {
  const nearest = projectPointToWall(room, p);
  const wall = opts.wall ?? nearest.wall;
  const along = wall === "north" || wall === "south" ? p.x - room.x : p.y - room.y;
  let offset = clampOpeningOffset(wallLength(room, wall), width, snapToGrid(along - width / 2, opts.grid));
  if (opts.avoidOverlap && findOverlappingOpenings(room.openings, { wall, offset, width }, opts.ignoreId).length > 0) {
    offset = findFreeOffset(room, wall, width, offset, opts.ignoreId) ?? offset;
  }
  return { wall, offset, overlaps: findOverlappingOpenings(room.openings, { wall, offset, width }, opts.ignoreId).length > 0 };
}

/** An opening id not yet used in the room: "door-1", "door-2", "window-1", ... */
export function generateOpeningId(openings: readonly Opening[] | undefined, kind: OpeningKind): string {
  const used = new Set((openings ?? []).map((o) => o.id));
  let n = 1;
  while (used.has(`${kind}-${n}`)) n++;
  return `${kind}-${n}`;
}

export class OpeningNotFoundError extends Error {
  constructor(readonly openingId: string) {
    super(`Opening "${openingId}" is not in this room.`);
    this.name = "OpeningNotFoundError";
  }
}

export class DuplicateOpeningIdError extends Error {
  constructor(readonly openingId: string) {
    super(`Opening id "${openingId}" is already used in this room.`);
    this.name = "DuplicateOpeningIdError";
  }
}

type OpeningRoom = Pick<Room, "width" | "depth" | "openings">;

function copyOpenings(room: OpeningRoom): Opening[] { return (room.openings ?? []).map((o) => ({ ...o })); }

function indexOrThrow(list: readonly Opening[], id: string): number {
  const i = list.findIndex((o) => o.id === id);
  if (i < 0) throw new OpeningNotFoundError(id);
  return i;
}

export interface NewOpening {
  kind: OpeningKind;
  wall: Wall;
  offset: number;
  /** Defaults to 0.9 m for a door, 1.2 m for a window. */
  width?: number;
  height?: number;
  /** Defaults to a generated id that is unique in the room. */
  id?: string;
}

/**
 * The four functions below return a NEW openings array for `session.modifyRoom(level, id, { openings })`.
 * They never change the room or its openings. Offsets are kept inside the wall; overlaps with other
 * openings are allowed here (check with findOverlappingOpenings, or place with placeOpeningAt).
 * Moving, updating or deleting an id that is not in the room throws OpeningNotFoundError; adding
 * with an explicit id the room already uses throws DuplicateOpeningIdError.
 */
export function addRoomOpening(room: OpeningRoom, input: NewOpening): Opening[] {
  const list = copyOpenings(room);
  const width = input.width ?? DEFAULT_OPENING_WIDTH[input.kind];
  if (input.id !== undefined && list.some((o) => o.id === input.id)) throw new DuplicateOpeningIdError(input.id);
  list.push({
    id: input.id ?? generateOpeningId(list, input.kind),
    kind: input.kind,
    wall: input.wall,
    offset: clampOpeningOffset(wallLength(room, input.wall), width, input.offset),
    width,
    ...(input.height !== undefined ? { height: input.height } : {}),
  });
  return list;
}

/** Move an opening along its wall, or to another wall. */
export function moveRoomOpening(room: OpeningRoom, openingId: string, to: { wall?: Wall; offset: number }): Opening[] {
  const list = copyOpenings(room);
  const i = indexOrThrow(list, openingId);
  const o = list[i]!;
  const wall = to.wall ?? o.wall;
  list[i] = { ...o, wall, offset: clampOpeningOffset(wallLength(room, wall), o.width, to.offset) };
  return list;
}

/** Change any of kind, wall, offset, width, height (pass `height: null` to remove the height). The offset is re-clamped to the wall. */
export function updateRoomOpening(
  room: OpeningRoom, openingId: string,
  patch: { kind?: OpeningKind; wall?: Wall; offset?: number; width?: number; height?: number | null },
): Opening[] {
  const list = copyOpenings(room);
  const i = indexOrThrow(list, openingId);
  const { height: _oldHeight, ...rest } = list[i]!;
  const old = list[i]!;
  const wall = patch.wall ?? old.wall;
  const width = patch.width ?? old.width;
  const height = patch.height === null ? undefined : patch.height ?? old.height;
  list[i] = {
    ...rest,
    kind: patch.kind ?? old.kind,
    wall,
    offset: clampOpeningOffset(wallLength(room, wall), width, patch.offset ?? old.offset),
    width,
    ...(height !== undefined ? { height } : {}),
  };
  return list;
}

export function deleteRoomOpening(room: OpeningRoom, openingId: string): Opening[] {
  const list = copyOpenings(room);
  list.splice(indexOrThrow(list, openingId), 1);
  return list;
}

/** The narrowest a door or window can be made with the width buttons. */
export const OPENING_MIN_WIDTH = 0.6;
/** How much one press of the narrower / wider button changes the width. */
export const OPENING_WIDTH_STEP = 0.2;
/** A resized opening leaves at least this much wall beside it. */
export const OPENING_WALL_MARGIN = 0.1;

/**
 * The widths the width buttons allow for an opening on a wall of this length: from OPENING_MIN_WIDTH
 * up to the wall less a small margin. On a wall too short for that, the only width allowed is what fits.
 */
export function openingWidthLimits(wallLen: number): { min: number; max: number } {
  const max = Math.max(0.1, floor2(wallLen - OPENING_WALL_MARGIN));
  return { min: Math.min(OPENING_MIN_WIDTH, max), max };
}

/**
 * Set the width of a door or window (Phase 2.8). The width is kept within `openingWidthLimits`, and
 * when the wider opening would run past the end of its wall, it slides back along the wall so it never
 * leaves it. An unknown id changes nothing. Always returns a new list.
 */
export function resizeRoomOpening(room: OpeningRoom, openingId: string, newWidth: number): Opening[] {
  const list = copyOpenings(room);
  const i = list.findIndex((o) => o.id === openingId);
  if (i < 0 || !Number.isFinite(newWidth)) return list;
  const o = list[i]!;
  const wallLen = wallLength(room, o.wall);
  const { min, max } = openingWidthLimits(wallLen);
  const width = round2(clamp(newWidth, min, max));
  list[i] = { ...o, width, offset: clampOpeningOffset(wallLen, width, o.offset) };
  return list;
}
