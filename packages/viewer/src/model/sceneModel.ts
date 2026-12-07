/**
 * Building + validation report -> the plain data the 3D view draws.
 * No DOM, no WebGL: everything here is unit-testable.
 *
 * Coordinates follow the core convention (see decisions.md D-005): plan X east, plan Y north,
 * level 0 at elevation 0; in the 3D scene x = X, y = up, z = -Y.
 */
import { ROOM_COLORS, floorElevations, type Building, type Opening, type Room, type RoomType, type ValidationReport, type ValidationIssue } from "@arch-agent-studio/core";

export type Vec3 = [number, number, number];
export type FloorFilter = "all" | number;

export interface ViewOptions {
  /** Show every floor, or only the one with this level. */
  floorFilter: FloorFilter;
  /** 0 = floors stacked as built, 1 = fully pulled apart. */
  explode: number;
}

export interface OpeningMark {
  id: string;
  kind: Opening["kind"];
  wall: Opening["wall"];
  center: Vec3;
  size: Vec3;
  /** Named by an OPENING_OUT_OF_WALL error. */
  invalid: boolean;
}

export interface RoomBox {
  /** Unique draw key (room ids can be duplicated in a broken model). */
  key: string;
  roomId: string;
  name: string;
  type: RoomType;
  floorLevel: number;
  floorName: string;
  /** Plan rectangle in metres, as stored. */
  x: number; y: number; width: number; depth: number;
  area: number;
  center: Vec3;
  size: Vec3;
  color: Vec3;
  /** At least one error-severity issue names this room. */
  error: boolean;
  warning: boolean;
  /** Drawn at a nominal size because the stored size is not positive. */
  degenerate: boolean;
  /** Stair rooms only: a lift shaft shares the stair core. */
  hasLift?: boolean;
  openings: OpeningMark[];
}

export interface FloorSlab {
  level: number;
  name: string;
  /** Scene y of the floor plate, explode offset included. */
  elevation: number;
  height: number;
  roomCount: number;
  errorCount: number;
  visible: boolean;
}

/** Size (m) of one ground-grid cell for a footprint: 1 m, 5 m or 10 m. */
export function gridCellFor(footprint: { width: number; depth: number }): number {
  const span = Math.max(footprint.width, footprint.depth);
  return span > 120 ? 10 : span > 40 ? 5 : 1;
}

export interface SceneModel {
  buildingName: string;
  footprint: { width: number; depth: number };
  floors: FloorSlab[];
  rooms: RoomBox[];
  /** Plan rects (scene x / z) of every courtyard on every floor, visible or not, so a single-storey view can
   *  still tell where the open notch is (terraces, round 10). */
  courtyards?: { floorLevel: number; x0: number; x1: number; z0: number; z1: number }[];
  /** Bounding sphere of everything visible, for framing the camera. */
  center: Vec3;
  radius: number;
}

/** Gap left under each ceiling so stacked storeys read as separate slabs. */
export const STOREY_GAP = 0.18;
const MIN_DRAW_SIZE = 0.3;
const WALL_MARK_THICKNESS = 0.14;

export function clamp01(n: number): number { return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0; }

function issueRoomIds(validation: ValidationReport | null, severity: ValidationIssue["severity"], floorLevel: number): Set<string> {
  const out = new Set<string>();
  for (const i of validation?.issues ?? []) {
    if (i.severity !== severity) continue;
    if (i.floorLevel !== null && i.floorLevel !== floorLevel) continue;
    for (const id of i.roomIds) out.add(id);
  }
  return out;
}

function invalidOpeningIds(validation: ValidationReport | null, floorLevel: number, roomId: string): Set<string> {
  const out = new Set<string>();
  for (const i of validation?.issues ?? []) {
    if (i.code !== "OPENING_OUT_OF_WALL" || i.floorLevel !== floorLevel || !i.roomIds.includes(roomId)) continue;
    const ids = i.details?.openingIds;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") out.add(id);
  }
  return out;
}

function openingMark(room: Room, o: Opening, base: number, storey: number, invalid: boolean): OpeningMark {
  const isDoor = o.kind === "door";
  const height = Math.min(o.height ?? (isDoor ? 2.1 : 1.2), Math.max(storey - 0.2, 0.3));
  const sill = isDoor ? 0 : Math.min(0.9, Math.max(storey - height - 0.1, 0));
  const along = o.offset + o.width / 2;
  const w = Math.max(Math.abs(o.width), 0.1);
  const y = base + sill + height / 2;
  let planX: number, planY: number, size: Vec3;
  if (o.wall === "north" || o.wall === "south") {
    planX = room.x + along;
    planY = o.wall === "north" ? room.y + room.depth : room.y;
    size = [w, height, WALL_MARK_THICKNESS];
  } else {
    planX = o.wall === "east" ? room.x + room.width : room.x;
    planY = room.y + along;
    size = [WALL_MARK_THICKNESS, height, w];
  }
  return { id: o.id, kind: o.kind, wall: o.wall, center: [planX, y, -planY], size, invalid };
}

/** Vertical distance one storey step is pulled apart at explode = 1. */
export function explodeStep(building: Building): number {
  return Math.max(building.floorHeight * 1.5, 4);
}

export function buildSceneModel(building: Building | null, validation: ValidationReport | null, options: ViewOptions): SceneModel | null {
  if (!building) return null;
  const explode = clamp01(options.explode);
  const elevations = floorElevations(building);
  const step = explodeStep(building);
  const floors: FloorSlab[] = [];
  const rooms: RoomBox[] = [];
  const courtyards: NonNullable<SceneModel["courtyards"]> = [];
  const seenKeys = new Map<string, number>();
  const sorted = [...building.floors].sort((a, b) => a.level - b.level);
  const lowest = sorted[0]?.level ?? 0;

  for (const f of sorted) {
    const height = f.height ?? building.floorHeight;
    // The lowest floor stays put; each one above it rises by one more step.
    const base = (elevations.get(f.level) ?? 0) + (f.level - lowest) * step * explode;
    const visible = options.floorFilter === "all" || options.floorFilter === f.level;
    const errors = issueRoomIds(validation, "error", f.level);
    const warnings = issueRoomIds(validation, "warning", f.level);
    floors.push({ level: f.level, name: f.name, elevation: base, height, roomCount: f.rooms.length, errorCount: f.rooms.filter((r) => errors.has(r.id)).length, visible });
    for (const r of f.rooms) {
      if (r.type === "courtyard" && [r.x, r.y, r.width, r.depth].every(Number.isFinite) && r.width > 0 && r.depth > 0) {
        courtyards.push({ floorLevel: f.level, x0: r.x, x1: r.x + r.width, z0: -(r.y + r.depth), z1: -r.y });
      }
    }
    if (!visible) continue;
    const boxHeight = Math.max(height - STOREY_GAP, 0.3);
    for (const r of f.rooms) {
      const finite = [r.x, r.y, r.width, r.depth].every(Number.isFinite);
      const degenerate = !finite || !(r.width > 0 && r.depth > 0);
      const x = Number.isFinite(r.x) ? r.x : 0, y = Number.isFinite(r.y) ? r.y : 0;
      const w = Number.isFinite(r.width) && r.width > 0 ? r.width : MIN_DRAW_SIZE;
      const d = Number.isFinite(r.depth) && r.depth > 0 ? r.depth : MIN_DRAW_SIZE;
      const n = seenKeys.get(`${f.level}/${r.id}`) ?? 0;
      seenKeys.set(`${f.level}/${r.id}`, n + 1);
      const bad = invalidOpeningIds(validation, f.level, r.id);
      rooms.push({
        key: `${f.level}/${r.id}${n ? `#${n}` : ""}`,
        roomId: r.id, name: r.name, type: r.type, floorLevel: f.level, floorName: f.name,
        x: r.x, y: r.y, width: r.width, depth: r.depth,
        area: degenerate ? 0 : Math.round(r.width * r.depth * 100) / 100,
        center: [x + w / 2, base + boxHeight / 2, -(y + d / 2)],
        size: [w, boxHeight, d],
        color: ROOM_COLORS[r.type] ?? ROOM_COLORS.other,
        error: errors.has(r.id), warning: warnings.has(r.id), degenerate,
        ...(r.type === "stair" && r.hasLift ? { hasLift: true } : {}),
        openings: degenerate ? [] : (r.openings ?? []).map((o) => openingMark(r, o, base, boxHeight, bad.has(o.id))),
      });
    }
  }

  // Frame the footprint on every visible storey plus any room that pokes outside it.
  const shown = floors.filter((f) => f.visible);
  let minX = 0, maxX = building.footprint.width, minZ = -building.footprint.depth, maxZ = 0;
  let minY = shown.length ? Math.min(...shown.map((f) => f.elevation)) : 0;
  let maxY = shown.length ? Math.max(...shown.map((f) => f.elevation + f.height)) : building.floorHeight;
  for (const b of rooms) {
    minX = Math.min(minX, b.center[0] - b.size[0] / 2); maxX = Math.max(maxX, b.center[0] + b.size[0] / 2);
    minY = Math.min(minY, b.center[1] - b.size[1] / 2); maxY = Math.max(maxY, b.center[1] + b.size[1] / 2);
    minZ = Math.min(minZ, b.center[2] - b.size[2] / 2); maxZ = Math.max(maxZ, b.center[2] + b.size[2] / 2);
  }
  const center: Vec3 = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  const radius = Math.max(Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2, 1);
  return { buildingName: building.name, footprint: { ...building.footprint }, floors, rooms, courtyards, center, radius };
}

export interface FocusTarget { center: Vec3; radius: number; floorLevel: number | null; roomKeys: string[]; }

/** Where the camera should look for one validation issue; null if none of its rooms is in the model. */
export function focusForIssue(building: Building | null, validation: ValidationReport | null, issue: ValidationIssue, options: ViewOptions): FocusTarget | null {
  // Show the issue's own floor (keep "all" if it spans floors), whatever filter is active now.
  const floorFilter: FloorFilter = options.floorFilter === "all" || issue.floorLevel === null ? "all" : issue.floorLevel;
  const model = buildSceneModel(building, validation, { ...options, floorFilter });
  if (!model) return null;
  const hit = model.rooms.filter((r) => issue.roomIds.includes(r.roomId) && (issue.floorLevel === null || r.floorLevel === issue.floorLevel));
  if (!hit.length) return null;
  return { ...boundsOf(hit), floorLevel: issue.floorLevel, roomKeys: hit.map((r) => r.key) };
}

export function boundsOf(boxes: Pick<RoomBox, "center" | "size">[]): { center: Vec3; radius: number } {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes) for (let i = 0; i < 3; i++) {
    min[i] = Math.min(min[i]!, b.center[i]! - b.size[i]! / 2);
    max[i] = Math.max(max[i]!, b.center[i]! + b.size[i]! / 2);
  }
  return {
    center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    radius: Math.max(Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2, 1),
  };
}

/** "8 × 6 m · 48 m²" */
export function describeSize(r: Pick<RoomBox, "width" | "depth" | "area">): string {
  const n = (v: number) => (Number.isFinite(v) ? String(Math.round(v * 100) / 100) : "?");
  return `${n(r.width)} × ${n(r.depth)} m · ${n(r.area)} m²`;
}
