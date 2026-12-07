/**
 * Deterministic geometry / basic spatial-logic validator.
 *
 * Scope note: this checks rectangle geometry and simple consistency only. It does NOT
 * claim compliance with fire codes, structural engineering or any building regulation.
 * The stair and door-path rules are warnings built on common rules of thumb, not code checks.
 */
import type { Building, Floor, Opening, Room, Wall } from "./schema.js";

export const EPS = 1e-6;
export const MIN_ROOM_DIMENSION = 1.5;
export const MIN_CORRIDOR_DIMENSION = 1.2;
/**
 * Common threshold for a second stair (a rough heuristic, not a code check): a storey whose rooms
 * add up to more than this many m2, or a building with more than SINGLE_STAIR_MAX_STOREYS storeys,
 * gets a warning when it has only one stair room.
 */
export const SINGLE_STAIR_MAX_FLOOR_AREA = 200;
export const SINGLE_STAIR_MAX_STOREYS = 3;

export type IssueCode =
  | "OUT_OF_BOUNDS"
  | "ROOM_OVERLAP"
  | "MIN_DIMENSION"
  | "DUPLICATE_ID"
  | "OPENING_OUT_OF_WALL"
  | "DISCONNECTED_FLOOR_HINT"
  | "STAIR_MISSING"
  | "STAIR_MISALIGNED"
  | "SINGLE_STAIR_LARGE_FLOOR"
  | "NO_DOOR_PATH";

export interface Interval2D { x1: number; y1: number; x2: number; y2: number; }

export interface ValidationIssue {
  code: IssueCode;
  severity: "error" | "warning";
  /** null when the issue is not tied to one floor (e.g. a room id used on two floors). */
  floorLevel: number | null;
  roomIds: string[];
  message: string;
  suggestion: string;
  /** Machine-readable specifics (overlap region, offending opening ids, limits...). */
  details?: Record<string, unknown>;
}

export interface ValidationReport {
  valid: boolean;
  errorCount: number;
  warningCount: number;
  issues: ValidationIssue[];
}

/** Round for display so messages are stable and readable. */
function r(n: number): number { return Math.round(n * 1e6) / 1e6; }
/** Round up at the 6th decimal, so a suggested move is never smaller than what is needed. */
function ceil6(n: number): number { return Math.ceil(n * 1e6 - 1e-9) / 1e6; }

export function wallLength(room: Pick<Room, "width" | "depth">, wall: Wall): number {
  return wall === "north" || wall === "south" ? room.width : room.depth;
}

function hasPositiveSize(room: Room): boolean {
  return Number.isFinite(room.x) && Number.isFinite(room.y) && room.width > EPS && room.depth > EPS;
}

/** Overlap region of two rooms, or null when they merely touch or are apart. */
export function overlapRegion(a: Room, b: Room): (Interval2D & { area: number; minShift: number }) | null {
  const x1 = Math.max(a.x, b.x), x2 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.max(a.y, b.y), y2 = Math.min(a.y + a.depth, b.y + b.depth);
  if (!(x2 - x1 > EPS && y2 - y1 > EPS)) return null;
  return { x1: r(x1), y1: r(y1), x2: r(x2), y2: r(y2), area: r((x2 - x1) * (y2 - y1)), minShift: ceil6(Math.min(x2 - x1, y2 - y1)) };
}

/** True when two rooms share a wall segment of non-zero length, or overlap. */
export function roomsAdjacent(a: Room, b: Room): boolean {
  const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.depth, b.y + b.depth) - Math.max(a.y, b.y);
  if (ox > EPS && oy > EPS) return true;                      // overlapping
  if (Math.abs(ox) <= EPS && oy > EPS) return true;           // share a vertical wall
  if (Math.abs(oy) <= EPS && ox > EPS) return true;           // share a horizontal wall
  return false;
}

function checkDuplicates(b: Building, issues: ValidationIssue[]): void {
  const levelCount = new Map<number, number>();
  for (const f of b.floors) levelCount.set(f.level, (levelCount.get(f.level) ?? 0) + 1);
  for (const [level, n] of levelCount) {
    if (n > 1) issues.push({
      code: "DUPLICATE_ID", severity: "error", floorLevel: level, roomIds: [],
      message: `Floor level ${level} is defined ${n} times.`,
      suggestion: "Keep one floor per level; merge the rooms into a single floor entry.",
      details: { kind: "floor", level, count: n },
    });
  }
  const where = new Map<string, number[]>();
  for (const f of b.floors) for (const rm of f.rooms) {
    const list = where.get(rm.id) ?? [];
    list.push(f.level);
    where.set(rm.id, list);
  }
  for (const [id, levels] of where) {
    if (levels.length > 1) {
      const sameFloor = levels.every((l) => l === levels[0]);
      issues.push({
        code: "DUPLICATE_ID", severity: "error", floorLevel: sameFloor ? levels[0]! : null, roomIds: [id],
        message: `Room id "${id}" is used ${levels.length} times (floor levels ${levels.join(", ")}).`,
        suggestion: "Room ids must be unique across the whole building; delete or recreate the extra room with a new id.",
        details: { kind: "room", id, floorLevels: levels },
      });
    }
  }
  for (const f of b.floors) for (const rm of f.rooms) {
    const seen = new Set<string>(), dup = new Set<string>();
    for (const o of rm.openings ?? []) (seen.has(o.id) ? dup : seen).add(o.id);
    if (dup.size) issues.push({
      code: "DUPLICATE_ID", severity: "error", floorLevel: f.level, roomIds: [rm.id],
      message: `Room "${rm.id}" has duplicate opening ids: ${[...dup].join(", ")}.`,
      suggestion: "Give every opening in a room its own id (modify_room with a corrected openings array).",
      details: { kind: "opening", openingIds: [...dup] },
    });
  }
}

function checkRoom(b: Building, f: Floor, rm: Room, issues: ValidationIssue[]): void {
  const fp = b.footprint;
  // Hand-written or imported JSON may carry NaN / missing numbers; nothing below can be trusted for such a room.
  const broken = (["x", "y", "width", "depth"] as const).filter((k) => !Number.isFinite(rm[k]));
  if (broken.length) {
    issues.push({
      code: "MIN_DIMENSION", severity: "error", floorLevel: f.level, roomIds: [rm.id],
      message: `Room "${rm.id}" has no usable number for ${broken.join(", ")}; x, y, width and depth must be finite numbers in metres.`,
      suggestion: `modify_room: set ${broken.join(", ")} of "${rm.id}" to real numbers.`,
      details: { nonFinite: broken },
    });
    return;
  }
  const min = rm.type === "corridor" ? MIN_CORRIDOR_DIMENSION : MIN_ROOM_DIMENSION;
  const small: string[] = [];
  if (rm.width < min - EPS) small.push(`width ${r(rm.width)}`);
  if (rm.depth < min - EPS) small.push(`depth ${r(rm.depth)}`);
  if (small.length) {
    const nonPositive = rm.width <= 0 || rm.depth <= 0;
    issues.push({
      code: "MIN_DIMENSION", severity: "error", floorLevel: f.level, roomIds: [rm.id],
      message: `Room "${rm.id}" (${rm.type}) has ${small.join(" and ")} m; ` +
        (nonPositive ? "dimensions must be positive and " : "") + `the minimum for this type is ${min} m.`,
      suggestion: `modify_room: set width and depth of "${rm.id}" to at least ${min} m.`,
      details: { width: rm.width, depth: rm.depth, minimum: min },
    });
  }

  // raw excess per side; only amounts beyond the tolerance count (never round before comparing)
  const raw = { west: -rm.x, south: -rm.y, east: rm.x + rm.width - fp.width, north: rm.y + rm.depth - fp.depth };
  const sides = (Object.keys(raw) as (keyof typeof raw)[]).filter((k) => raw[k] > EPS);
  const over = Object.fromEntries(sides.map((k) => [k, Math.round(raw[k] * 1e6) / 1e6])) as Record<string, number>;
  if (sides.length) {
    issues.push({
      code: "OUT_OF_BOUNDS", severity: "error", floorLevel: f.level, roomIds: [rm.id],
      message: `Room "${rm.id}" spans x ${r(rm.x)}..${r(rm.x + rm.width)}, y ${r(rm.y)}..${r(rm.y + rm.depth)} ` +
        `but the footprint is x 0..${fp.width}, y 0..${fp.depth} (exceeds ${sides.map((s) => `${s} by ${over[s]} m`).join(", ")}).`,
      suggestion: `modify_room: move or shrink "${rm.id}" so that x >= 0, y >= 0, x + width <= ${fp.width}, y + depth <= ${fp.depth}.`,
      details: { exceeds: over, footprint: { ...fp } },
    });
  }
  checkOpenings(f, rm, issues);
}

function checkOpenings(f: Floor, rm: Room, issues: ValidationIssue[]): void {
  const ops = rm.openings ?? [];
  for (const o of ops) {
    const len = wallLength(rm, o.wall);
    const problems: string[] = [];
    if (o.width <= EPS) problems.push(`width ${r(o.width)} m is not positive`);
    if (o.offset < -EPS) problems.push(`offset ${r(o.offset)} m is negative`);
    if (o.offset + o.width > len + EPS) problems.push(`offset + width = ${r(o.offset + o.width)} m exceeds the wall length`);
    if (problems.length) issues.push({
      code: "OPENING_OUT_OF_WALL", severity: "error", floorLevel: f.level, roomIds: [rm.id],
      message: `Opening "${o.id}" (${o.kind}) on the ${o.wall} wall of room "${rm.id}" does not fit: ${problems.join("; ")} (wall length ${r(len)} m).`,
      suggestion: `modify_room: resend openings for "${rm.id}" with 0 <= offset and offset + width <= ${r(len)} on the ${o.wall} wall.`,
      details: { openingIds: [o.id], wall: o.wall, wallLength: len, offset: o.offset, width: o.width },
    });
  }
  for (let i = 0; i < ops.length; i++) for (let j = i + 1; j < ops.length; j++) {
    const a = ops[i] as Opening, c = ops[j] as Opening;
    if (a.wall !== c.wall || a.width <= EPS || c.width <= EPS) continue;
    const s = Math.max(a.offset, c.offset), e = Math.min(a.offset + a.width, c.offset + c.width);
    if (e - s > EPS) issues.push({
      code: "OPENING_OUT_OF_WALL", severity: "error", floorLevel: f.level, roomIds: [rm.id],
      message: `Openings "${a.id}" and "${c.id}" overlap on the ${a.wall} wall of room "${rm.id}" (offsets ${r(s)}..${r(e)} m).`,
      suggestion: `modify_room: resend openings for "${rm.id}" so the two do not share any stretch of the ${a.wall} wall.`,
      details: { openingIds: [a.id, c.id], wall: a.wall, overlap: { from: r(s), to: r(e) } },
    });
  }
}

function checkOverlaps(f: Floor, issues: ValidationIssue[]): void {
  const rooms = f.rooms.filter(hasPositiveSize);
  for (let i = 0; i < rooms.length; i++) for (let j = i + 1; j < rooms.length; j++) {
    const a = rooms[i] as Room, c = rooms[j] as Room;
    const o = overlapRegion(a, c);
    if (!o) continue;
    issues.push({
      code: "ROOM_OVERLAP", severity: "error", floorLevel: f.level, roomIds: [a.id, c.id],
      message: `Rooms "${a.id}" and "${c.id}" overlap on floor ${f.level}: x ${o.x1}..${o.x2}, y ${o.y1}..${o.y2} (${o.area} m2).`,
      suggestion: `modify_room: move or shrink one of them by at least ${o.minShift} m so they only share a wall.`,
      details: { overlap: o },
    });
  }
}

function checkConnectivity(f: Floor, issues: ValidationIssue[]): void {
  const rooms = f.rooms.filter(hasPositiveSize);
  if (rooms.length < 2) return;
  const comp = new Array<number>(rooms.length).fill(-1);
  let n = 0;
  for (let i = 0; i < rooms.length; i++) {
    if (comp[i] !== -1) continue;
    const stack = [i];
    comp[i] = n;
    while (stack.length) {
      const k = stack.pop() as number;
      for (let m = 0; m < rooms.length; m++) {
        if (comp[m] === -1 && roomsAdjacent(rooms[k] as Room, rooms[m] as Room)) { comp[m] = n; stack.push(m); }
      }
    }
    n++;
  }
  if (n < 2) return;
  const sizes = new Array<number>(n).fill(0);
  for (const c of comp) sizes[c] = (sizes[c] ?? 0) + 1;
  let main = 0;
  for (let c = 1; c < n; c++) if ((sizes[c] ?? 0) > (sizes[main] ?? 0)) main = c;
  const isolated = rooms.filter((_, i) => comp[i] !== main).map((x) => x.id);
  issues.push({
    code: "DISCONNECTED_FLOOR_HINT", severity: "warning", floorLevel: f.level, roomIds: isolated,
    message: `Floor ${f.level} has ${n} separate groups of rooms; ${isolated.map((i) => `"${i}"`).join(", ")} do not share a wall with the main group.`,
    suggestion: "Hint only (does not block): add a corridor or move the rooms so every room touches another one, if they are meant to be reachable.",
    details: { groups: n },
  });
}

/** Floors that hold at least one drawable room, lowest first. */
function occupiedFloors(b: Building): Floor[] {
  return [...b.floors].sort((a, c) => a.level - c.level).filter((f) => f.rooms.some(hasPositiveSize));
}
const stairsOf = (f: Floor) => f.rooms.filter((rm) => rm.type === "stair" && hasPositiveSize(rm));
const roomArea = (rm: Room) => rm.width * rm.depth;

function checkStairs(b: Building, issues: ValidationIssue[]): void {
  const floors = occupiedFloors(b);
  if (floors.length < 2) return;
  for (const f of floors) {
    if (stairsOf(f).length) continue;
    issues.push({
      code: "STAIR_MISSING", severity: "warning", floorLevel: f.level, roomIds: [],
      message: `Floor ${f.level} has rooms but no stair room (type "stair"), so it cannot be reached from the other ${floors.length - 1} storey(s).`,
      suggestion: `add_room: put a room of type "stair" on floor ${f.level}, stacked over the stair of the floor below or above.`,
      details: { storeys: floors.length },
    });
  }
  for (let i = 0; i + 1 < floors.length; i++) {
    const lo = floors[i] as Floor, hi = floors[i + 1] as Floor;
    const a = stairsOf(lo), c = stairsOf(hi);
    if (!a.length || !c.length) continue;
    if (a.some((s) => c.some((t) => overlapRegion(s, t)))) continue;
    issues.push({
      code: "STAIR_MISALIGNED", severity: "warning", floorLevel: hi.level, roomIds: [...a, ...c].map((s) => s.id),
      message: `No stair on floor ${hi.level} sits over a stair on floor ${lo.level}; a stair has to land inside the stair below it.`,
      suggestion: `modify_room: move a stair on floor ${hi.level} so its rectangle overlaps one on floor ${lo.level} (same x/y is simplest).`,
      details: { lowerLevel: lo.level, upperLevel: hi.level },
    });
  }
  const tall = floors.length > SINGLE_STAIR_MAX_STOREYS;
  for (const f of floors) {
    const stairs = stairsOf(f);
    if (stairs.length !== 1) continue;
    const area = r(f.rooms.filter((rm) => hasPositiveSize(rm) && rm.type !== "courtyard").reduce((s, rm) => s + roomArea(rm), 0));
    if (!tall && area <= SINGLE_STAIR_MAX_FLOOR_AREA + EPS) continue;
    issues.push({
      code: "SINGLE_STAIR_LARGE_FLOOR", severity: "warning", floorLevel: f.level, roomIds: [(stairs[0] as Room).id],
      message: tall
        ? `Floor ${f.level} has only one stair in a ${floors.length}-storey building; buildings over ${SINGLE_STAIR_MAX_STOREYS} storeys usually need two escape stairs.`
        : `Floor ${f.level} has ${area} m2 of rooms and only one stair; above about ${SINGLE_STAIR_MAX_FLOOR_AREA} m2 a storey usually needs two escape stairs.`,
      suggestion: "Hint only (not a code check): add a second stair room, ideally far from the first, on every storey, or confirm with the local fire code.",
      details: { floorArea: area, storeys: floors.length, threshold: SINGLE_STAIR_MAX_FLOOR_AREA },
    });
  }
}

/** The rooms (other than `rm`) whose wall touches the span of opening `o`. */
function roomsBehind(rooms: Room[], rm: Room, o: Opening): Room[] {
  const horiz = o.wall === "north" || o.wall === "south";
  const line = o.wall === "south" ? rm.y : o.wall === "north" ? rm.y + rm.depth : o.wall === "west" ? rm.x : rm.x + rm.width;
  const s = (horiz ? rm.x : rm.y) + o.offset, e = s + o.width;
  return rooms.filter((q) => {
    if (q === rm) return false;
    const edges = horiz ? [q.y, q.y + q.depth] : [q.x, q.x + q.width];
    if (!edges.some((v) => Math.abs(v - line) <= EPS)) return false;
    const lo = horiz ? q.x : q.y, hi = lo + (horiz ? q.width : q.depth);
    return Math.min(e, hi) - Math.max(s, lo) > EPS;
  });
}

/**
 * Walk from the entrances through doors. On the entry floor (level 0, or the lowest floor when there
 * is no level 0) the entrances are the doors on a wall with no room behind it; on other floors, the stairs.
 * Floors without a single door are left alone: they are massing studies, not plans.
 */
function checkDoorPaths(b: Building, issues: ValidationIssue[]): void {
  const floors = occupiedFloors(b);
  const entry = floors.find((f) => f.level === 0) ?? floors[0];
  for (const f of floors) {
    const rooms = f.rooms.filter(hasPositiveSize);
    const doors = rooms.flatMap((rm) => (rm.openings ?? []).filter((o) => o.kind === "door" && o.width > EPS).map((o) => [rm, o] as const));
    if (!doors.length) continue;
    const links = new Map<Room, Set<Room>>(rooms.map((rm) => [rm, new Set<Room>()]));
    // Entry floor: only outside doors (you walk in the front door, not out of the stair). Upper floors: the stairs.
    const starts = new Set<Room>(f === entry ? [] : stairsOf(f));
    for (const [rm, o] of doors) {
      const behind = roomsBehind(rooms, rm, o);
      if (!behind.length && f === entry) starts.add(rm);
      for (const q of behind) { links.get(rm)!.add(q); links.get(q)!.add(rm); }
    }
    if (!starts.size) {
      if (f !== entry) continue; // an upper floor with no stair is already STAIR_MISSING
      issues.push({
        code: "NO_DOOR_PATH", severity: "warning", floorLevel: f.level, roomIds: rooms.map((rm) => rm.id),
        message: `Floor ${f.level} is the entry floor but no door opens to the outside, so the building cannot be entered.`,
        suggestion: "modify_room: add a door on an outer wall (one with no room behind it) of a lobby or entrance room.",
        details: { entrances: [] },
      });
      continue;
    }
    const seen = new Set<Room>(starts);
    const stack = [...starts];
    while (stack.length) for (const q of links.get(stack.pop() as Room)!) if (!seen.has(q)) { seen.add(q); stack.push(q); }
    const cut = rooms.filter((rm) => !seen.has(rm) && rm.type !== "courtyard");
    if (!cut.length) continue;
    issues.push({
      code: "NO_DOOR_PATH", severity: "warning", floorLevel: f.level, roomIds: cut.map((rm) => rm.id),
      message: `On floor ${f.level}, ${cut.map((rm) => `"${rm.id}"`).join(", ")} cannot be reached through doors from ${f === entry ? "an outside door" : "a stair"}.`,
      suggestion: "modify_room: add a door between each of these rooms and a reachable room or corridor (a door on either side of the shared wall is enough).",
      details: { entrances: [...starts].map((rm) => rm.id) },
    });
  }
}

/** Run every rule. Deterministic: same building in, same ordered issues out. */
export function validateBuilding(building: Building): ValidationReport {
  const issues: ValidationIssue[] = [];
  checkDuplicates(building, issues);
  const floors = [...building.floors].sort((a, b) => a.level - b.level);
  for (const f of floors) {
    for (const rm of f.rooms) checkRoom(building, f, rm, issues);
    checkOverlaps(f, issues);
    checkConnectivity(f, issues);
  }
  checkStairs(building, issues);
  checkDoorPaths(building, issues);
  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = issues.length - errorCount;
  return { valid: errorCount === 0, errorCount, warningCount, issues };
}
