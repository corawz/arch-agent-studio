import {
  EPS,
  MIN_CORRIDOR_DIMENSION,
  MIN_ROOM_DIMENSION,
  ModelingSession,
  exportBuildingJson,
  exportGltf,
  modifyRoom,
  overlapRegion,
  slugify,
  validateBuilding,
  wallLength,
  type Building,
  type Floor,
  type Opening,
  type Room,
  type RoomPatch,
  type RoomType,
  type StepResult,
  type TraceStep,
  type ValidationReport,
  type Wall,
} from "@arch-agent-studio/core";

export type ViolationKind =
  | "ROOM_OVERLAP"
  | "OUT_OF_BOUNDS"
  | "MIN_DIMENSION"
  | "OPENING_OUT_OF_WALL";

export interface SandboxRoomInput {
  floorLevel: number;
  id?: string;
  name: string;
  type: RoomType;
  x: number;
  y: number;
  width: number;
  depth: number;
}

export interface AutoRepairResult {
  repaired: boolean;
  stepsApplied: number;
  initialErrors: number;
  remainingErrors: number;
  steps: TraceStep[];
}

export interface ExportPayload {
  filename: string;
  mimeType: string;
  content: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(v: number, lo: number, hi: number): number {
  if (hi < lo) return lo;
  return Math.min(hi, Math.max(lo, v));
}

/** Generate a unique room id not used anywhere in the building. */
export function generateUniqueRoomId(building: Building | null, floorLevel: number, prefix = "room"): string {
  const used = new Set<string>();
  if (building) {
    for (const f of building.floors) {
      for (const r of f.rooms) used.add(r.id);
    }
  }
  const base = `f${floorLevel + 1}-${slugify(prefix).slice(0, 18)}`;
  if (!used.has(base)) return base;
  for (let n = 2; n < 9999; n++) {
    const candidate = `${base}-${n}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

/** The starter layouts of the free-build sandbox (Phase 2.8). The café is the default. */
export const SANDBOX_TEMPLATES = [
  { id: "cafe", buildingName: "Corner Café Sandbox" },
  { id: "blank", buildingName: "Blank Canvas" },
  { id: "studio", buildingName: "Cozy Studio Flat" },
  { id: "two_bedroom", buildingName: "Two-Bedroom Home" },
] as const;
export type SandboxTemplateId = (typeof SANDBOX_TEMPLATES)[number]["id"];
export const DEFAULT_TEMPLATE_ID: SandboxTemplateId = "cafe";

export function isSandboxTemplateId(value: string): value is SandboxTemplateId {
  return SANDBOX_TEMPLATES.some((x) => x.id === value);
}

/**
 * Which starter layout a building began as, told by its name (the model keeps the English template
 * name). Null for an imported replay or anything else that is not a template.
 */
export function templateIdOf(building: { name: string } | null | undefined): SandboxTemplateId | null {
  return SANDBOX_TEMPLATES.find((x) => x.buildingName === building?.name)?.id ?? null;
}

/** A fresh, ready-to-edit session holding one of the starter layouts. */
export function createTemplateSession(id: SandboxTemplateId): ModelingSession {
  switch (id) {
    case "cafe": return createCafeSession();
    case "blank": return createBlankSession();
    case "studio": return createStudioSession();
    case "two_bedroom": return createTwoBedroomSession();
  }
}

/** The default starter layout (the corner café). Kept for callers that predate the template list. */
export function createPresetSession(): ModelingSession {
  return createTemplateSession(DEFAULT_TEMPLATE_ID);
}

const door = (id: string, wall: Wall, offset: number, width: number): Opening => ({ id, kind: "door", wall, offset, width, height: 2.1 });
const win = (id: string, wall: Wall, offset: number, width: number): Opening => ({ id, kind: "window", wall, offset, width, height: 1.5 });

/** An empty 14 x 10 m plot with one floor and no rooms: draw everything yourself. */
function createBlankSession(): ModelingSession {
  const session = new ModelingSession();
  session.createBuilding({
    name: "Blank Canvas", width: 14, depth: 10, floorsCount: 1, floorHeight: 3,
    description: "An empty single-storey plot to draw on from scratch.",
  });
  session.upsertFloor({ level: 0, name: "1F" });
  return session;
}

/** A 10 x 8 m single-storey studio flat: entry, living/sleeping room, dining nook, kitchen, bathroom. */
function createStudioSession(): ModelingSession {
  const session = new ModelingSession();
  session.createBuilding({
    name: "Cozy Studio Flat", width: 10, depth: 8, floorsCount: 1, floorHeight: 3,
    description: "A small single-storey studio flat with a combined living and sleeping room.",
  });
  session.upsertFloor({ level: 0, name: "1F" });
  session.addRoomsBatch(0, [
    { id: "entry", name: "Entry", type: "lobby", x: 0, y: 0, width: 3, depth: 3,
      openings: [door("s-door", "south", 1, 1), door("e-door", "east", 1, 0.9), win("w-win", "west", 1, 1)] },
    { id: "living", name: "Living & Bedroom", type: "studio", x: 3, y: 0, width: 7, depth: 5,
      openings: [win("s-win", "south", 1.5, 4), win("e-win", "east", 1, 3)] },
    { id: "kitchen", name: "Kitchen", type: "utility", x: 0, y: 3, width: 3, depth: 5,
      openings: [door("e-door", "east", 0.5, 0.9), win("w-win", "west", 1.5, 2)] },
    { id: "dining", name: "Dining Nook", type: "other", x: 3, y: 5, width: 4, depth: 3,
      openings: [door("s-door", "south", 1.5, 1.2), win("n-win", "north", 1, 2)] },
    { id: "bath", name: "Bathroom", type: "restroom", x: 7, y: 5, width: 3, depth: 3,
      openings: [door("s-door", "south", 1, 0.8), win("e-win", "east", 1.1, 0.8)] },
  ]);
  return session;
}

/** A 14 x 10 m single-storey home: a hallway down the middle, living room and kitchen in front, two bedrooms and a bathroom behind. */
function createTwoBedroomSession(): ModelingSession {
  const session = new ModelingSession();
  session.createBuilding({
    name: "Two-Bedroom Home", width: 14, depth: 10, floorsCount: 1, floorHeight: 3,
    description: "A single-storey two-bedroom home around a central hallway.",
  });
  session.upsertFloor({ level: 0, name: "1F" });
  session.addRoomsBatch(0, [
    { id: "living", name: "Living & Dining", type: "other", x: 0, y: 0, width: 8, depth: 5,
      openings: [win("s-win", "south", 2, 4), win("w-win", "west", 1.2, 2.6), door("n-door", "north", 3, 1.2)] },
    { id: "kitchen", name: "Kitchen", type: "utility", x: 8, y: 0, width: 6, depth: 5,
      openings: [win("s-win", "south", 1.5, 3), door("n-door", "north", 2, 0.9)] },
    { id: "hall", name: "Hallway", type: "corridor", x: 0, y: 5, width: 14, depth: 1.5,
      openings: [door("w-door", "west", 0.25, 1)] },
    { id: "bed-1", name: "Master Bedroom", type: "studio", x: 0, y: 6.5, width: 6, depth: 3.5,
      openings: [door("s-door", "south", 2.5, 0.9), win("n-win", "north", 1.8, 2.4), win("w-win", "west", 1, 1.5)] },
    { id: "bed-2", name: "Second Bedroom", type: "studio", x: 6, y: 6.5, width: 5, depth: 3.5,
      openings: [door("s-door", "south", 2, 0.9), win("n-win", "north", 1.5, 2)] },
    { id: "bath", name: "Bathroom", type: "restroom", x: 11, y: 6.5, width: 3, depth: 3.5,
      openings: [door("s-door", "south", 1, 0.8), win("e-win", "east", 1.3, 0.9)] },
  ]);
  return session;
}

/** A ready-to-edit 2-storey corner café (100% valid geometry). */
function createCafeSession(): ModelingSession {
  const session = new ModelingSession();
  session.createBuilding({
    name: "Corner Café Sandbox",
    width: 16,
    depth: 12,
    floorsCount: 2,
    floorHeight: 3.4,
    description: "Interactive two-storey street-corner café & studio sandbox.",
  });
  session.upsertFloor({ level: 0, name: "1F Café" });
  session.upsertFloor({ level: 1, name: "2F Studio" });
  session.addRoomsBatch(0, [
    {
      id: "f1-lobby",
      name: "Corner Lobby",
      type: "lobby",
      x: 0,
      y: 0,
      width: 5,
      depth: 6,
      openings: [
        { id: "s-door", kind: "door", wall: "south", offset: 1.5, width: 1.8, height: 2.4 },
        { id: "w-win", kind: "window", wall: "west", offset: 1.2, width: 3.2, height: 2.0 },
        { id: "e-door", kind: "door", wall: "east", offset: 2, width: 1.2, height: 2.1 },
      ],
    },
    {
      id: "f1-cafe",
      name: "Café Hall",
      type: "other",
      x: 5,
      y: 0,
      width: 11,
      depth: 7,
      openings: [
        { id: "s-win-1", kind: "window", wall: "south", offset: 1, width: 3.8, height: 2.2 },
        { id: "s-win-2", kind: "window", wall: "south", offset: 6, width: 3.8, height: 2.2 },
        { id: "e-win", kind: "window", wall: "east", offset: 1.5, width: 3.5, height: 2.0 },
      ],
    },
    {
      id: "f1-corridor",
      name: "Stair Corridor",
      type: "stair",
      x: 0,
      y: 6,
      width: 5,
      depth: 6,
      openings: [
        { id: "w-win", kind: "window", wall: "west", offset: 1.5, width: 2.4, height: 1.8 },
        { id: "e-door", kind: "door", wall: "east", offset: 2, width: 1.2, height: 2.1 },
      ],
    },
    {
      id: "f1-kitchen",
      name: "Kitchen & Bar",
      type: "utility",
      x: 5,
      y: 7,
      width: 7,
      depth: 5,
      openings: [
        { id: "s-pass", kind: "door", wall: "south", offset: 1.5, width: 3.5, height: 2.2 },
      ],
    },
    {
      id: "f1-wc",
      name: "Restroom",
      type: "restroom",
      x: 12,
      y: 7,
      width: 4,
      depth: 5,
      openings: [
        { id: "w-door", kind: "door", wall: "west", offset: 1.8, width: 1.0, height: 2.1 },
      ],
    },
  ]);
  session.addRoomsBatch(1, [
    {
      id: "f2-lounge",
      name: "Reading Lounge",
      type: "meeting",
      x: 0,
      y: 0,
      width: 7,
      depth: 6,
      openings: [
        { id: "s-win", kind: "window", wall: "south", offset: 1.2, width: 4.2, height: 1.8 },
        { id: "w-win", kind: "window", wall: "west", offset: 1.2, width: 3.2, height: 1.8 },
        { id: "n-door", kind: "door", wall: "north", offset: 4.5, width: 1.0, height: 2.1 },
      ],
    },
    {
      id: "f2-studio",
      name: "Design Studio",
      type: "studio",
      x: 7,
      y: 0,
      width: 9,
      depth: 12,
      openings: [
        { id: "s-win", kind: "window", wall: "south", offset: 1.5, width: 6, height: 1.9 },
        { id: "e-win", kind: "window", wall: "east", offset: 2, width: 6, height: 1.9 },
      ],
    },
    {
      id: "f2-corridor",
      name: "Upper Landing",
      type: "stair",
      x: 0,
      y: 6,
      width: 7,
      depth: 6,
      openings: [
        { id: "w-win", kind: "window", wall: "west", offset: 1.5, width: 2.8, height: 1.8 },
        { id: "e-door", kind: "door", wall: "east", offset: 2.2, width: 1.2, height: 2.1 },
      ],
    },
  ]);
  return session;
}

/** Import an existing Building (e.g. a replay's final frame) into a fresh editable ModelingSession. */
export function createSessionFromBuilding(building: Building): ModelingSession {
  const session = new ModelingSession();
  const sortedFloors = [...building.floors].sort((a, b) => a.level - b.level);
  session.createBuilding({
    id: building.id,
    name: building.name,
    width: building.footprint.width,
    depth: building.footprint.depth,
    floorsCount: 0,
    floorHeight: building.floorHeight,
    ...(building.description !== undefined ? { description: building.description } : {}),
  });
  for (const floor of sortedFloors) {
    session.upsertFloor({
      level: floor.level,
      name: floor.name,
      ...(floor.height !== undefined ? { height: floor.height } : {}),
    });
    if (floor.rooms.length > 0) {
      const cloned = floor.rooms.map((r) => ({
        id: r.id,
        name: r.name,
        type: r.type,
        x: r.x,
        y: r.y,
        width: r.width,
        depth: r.depth,
        ...(r.hasLift !== undefined ? { hasLift: r.hasLift } : {}),
        ...(r.openings && r.openings.length > 0
          ? { openings: r.openings.map((o) => ({ ...o })) }
          : {}),
      }));
      session.addRoomsBatch(floor.level, cloned);
    }
  }
  return session;
}

/** Add a new room in the sandbox via real ModelingSession.addRoom. */
export function addSandboxRoom(session: ModelingSession, input: SandboxRoomInput): StepResult {
  const building = session.building;
  const id = input.id?.trim() || generateUniqueRoomId(building, input.floorLevel, input.name || input.type);
  return session.addRoom(input.floorLevel, {
    id,
    name: input.name.trim() || id,
    type: input.type,
    x: input.x,
    y: input.y,
    width: input.width,
    depth: input.depth,
  });
}

/** Modify an existing room in the sandbox via real ModelingSession.modifyRoom. */
export function updateSandboxRoom(
  session: ModelingSession,
  floorLevel: number,
  id: string,
  patch: RoomPatch,
): StepResult {
  return session.modifyRoom(floorLevel, id, patch);
}

/** Delete an existing room in the sandbox via real ModelingSession.deleteRoom. */
export function deleteSandboxRoom(session: ModelingSession, floorLevel: number, id: string): StepResult {
  return session.deleteRoom(floorLevel, id);
}

function pickFloorWithRooms(building: Building): Floor | null {
  const sorted = [...building.floors].sort((a, b) => a.level - b.level);
  const f0 = sorted.find((f) => f.level === 0 && f.rooms.length > 0);
  if (f0) return f0;
  return sorted.find((f) => f.rooms.length > 0) ?? sorted[0] ?? null;
}

/**
 * Trigger one of the 4 classic geometric violations using real ModelingSession operations,
 * so the 3D viewport immediately highlights offending rooms in red.
 */
export function triggerViolation(session: ModelingSession, kind: ViolationKind): StepResult | null {
  const building = session.building;
  if (!building || building.floors.length === 0) return null;
  const fp = building.footprint;
  const floor = pickFloorWithRooms(building);
  if (!floor) return null;

  switch (kind) {
    case "ROOM_OVERLAP": {
      // Prefer two non-overlapping rooms on the same floor so expanding one into its neighbour
      // creates a clean, single-step-repairable overlap.
      const candidateFloors = [...building.floors].sort((a, b) => a.level - b.level);
      for (const fl of candidateFloors) {
        if (fl.rooms.length < 2) continue;
        for (let i = 0; i < fl.rooms.length; i++) {
          for (let j = i + 1; j < fl.rooms.length; j++) {
            const a = fl.rooms[i]!;
            const b = fl.rooms[j]!;
            if (overlapRegion(a, b)) continue;
            const yOverlap = Math.min(a.y + a.depth, b.y + b.depth) - Math.max(a.y, b.y);
            if (yOverlap > EPS) {
              const left = a.x <= b.x ? a : b;
              const right = left === a ? b : a;
              const gap = right.x - (left.x + left.width);
              const push = round2(Math.min(2, Math.max(0.8, right.width * 0.45)));
              const targetW = round2(left.width + Math.max(0, gap) + push);
              if (left.x + targetW <= fp.width + EPS) {
                return session.modifyRoom(fl.level, left.id, { width: targetW });
              }
            }
            const xOverlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
            if (xOverlap > EPS) {
              const bottom = a.y <= b.y ? a : b;
              const top = bottom === a ? b : a;
              const gap = top.y - (bottom.y + bottom.depth);
              const push = round2(Math.min(2, Math.max(0.8, top.depth * 0.45)));
              const targetD = round2(bottom.depth + Math.max(0, gap) + push);
              if (bottom.y + targetD <= fp.depth + EPS) {
                return session.modifyRoom(fl.level, bottom.id, { depth: targetD });
              }
            }
          }
        }
      }
      // Fallback: if rooms exist on floor, shift or add an overlapping room inside footprint.
      if (floor.rooms.length >= 1) {
        const target = floor.rooms[0]!;
        const id = generateUniqueRoomId(building, floor.level, "overlap");
        const w = round2(Math.min(3, fp.width));
        const d = round2(Math.min(3, fp.depth));
        const x = round2(clamp(target.x + Math.min(1, target.width * 0.5), 0, Math.max(0, fp.width - w)));
        const y = round2(clamp(target.y, 0, Math.max(0, fp.depth - d)));
        return session.addRoom(floor.level, { id, name: "Overlap Demo", type: "other", x, y, width: w, depth: d });
      }
      // Empty floor: add two overlapping rooms.
      const id1 = generateUniqueRoomId(building, floor.level, "room-a");
      session.addRoom(floor.level, { id: id1, name: "Room A", type: "office", x: 0, y: 0, width: 4, depth: 4 });
      const id2 = generateUniqueRoomId(session.building, floor.level, "room-b");
      return session.addRoom(floor.level, { id: id2, name: "Room B", type: "office", x: 2, y: 0, width: 4, depth: 4 });
    }

    case "OUT_OF_BOUNDS": {
      if (floor.rooms.length === 0) {
        const id = generateUniqueRoomId(building, floor.level, "oob");
        return session.addRoom(floor.level, {
          id,
          name: "Out-of-Bounds Demo",
          type: "other",
          x: round2(Math.max(0, fp.width - 2)),
          y: 0,
          width: 4,
          depth: Math.min(4, fp.depth),
        });
      }
      // Pick the easternmost room so extending its width past fp.width creates a pure OUT_OF_BOUNDS error.
      const room = [...floor.rooms].sort((a, b) => (b.x + b.width) - (a.x + a.width))[0]!;
      const nextWidth = round2(Math.max(room.width + 2, fp.width - room.x + 2));
      return session.modifyRoom(floor.level, room.id, { width: nextWidth });
    }

    case "MIN_DIMENSION": {
      if (floor.rooms.length === 0) {
        const id = generateUniqueRoomId(building, floor.level, "narrow");
        return session.addRoom(floor.level, {
          id,
          name: "Narrow Room Demo",
          type: "office",
          x: 0,
          y: 0,
          width: 0.9,
          depth: Math.min(3, fp.depth),
        });
      }
      // Prefer a room without north/south openings so shrinking width creates a pure MIN_DIMENSION error.
      const noNs = floor.rooms.find(
        (r) => !(r.openings ?? []).some((o) => o.wall === "north" || o.wall === "south"),
      );
      if (noNs) {
        return session.modifyRoom(floor.level, noNs.id, { width: 0.9 });
      }
      const noEw = floor.rooms.find(
        (r) => !(r.openings ?? []).some((o) => o.wall === "east" || o.wall === "west"),
      );
      if (noEw) {
        return session.modifyRoom(floor.level, noEw.id, { depth: 0.9 });
      }
      const fallbackRoom = floor.rooms[floor.rooms.length - 1]!;
      return session.modifyRoom(floor.level, fallbackRoom.id, { width: 0.9 });
    }

    case "OPENING_OUT_OF_WALL": {
      let targetRoom = floor.rooms[0];
      if (!targetRoom) {
        const id = generateUniqueRoomId(building, floor.level, "room");
        session.addRoom(floor.level, {
          id,
          name: "Demo Room",
          type: "office",
          x: 0,
          y: 0,
          width: Math.min(4, fp.width),
          depth: Math.min(4, fp.depth),
        });
        targetRoom = session.building?.floors.find((f) => f.level === floor.level)?.rooms[0];
      }
      if (!targetRoom) return null;
      const existing = targetRoom.openings ?? [];
      const usedIds = new Set(existing.map((o) => o.id));
      let opId = "err-win";
      for (let k = 1; usedIds.has(opId); k++) opId = `err-win-${k}`;
      const badOpening: Opening = {
        id: opId,
        kind: "window",
        wall: "south",
        offset: round2(Math.max(0, targetRoom.width - 0.5)),
        width: 1.8,
        height: 1.6,
      };
      return session.modifyRoom(floor.level, targetRoom.id, {
        openings: [...existing, badOpening],
      });
    }
  }
}

/** Deterministically clamp & de-overlap openings so every opening fits inside its wall. */
export function sanitizeOpeningsForSize(
  openings: Opening[] | undefined,
  width: number,
  depth: number,
): Opening[] | undefined {
  if (!openings) return undefined;
  const byWall = new Map<Wall, Opening[]>();
  for (const o of openings) {
    const list = byWall.get(o.wall) ?? [];
    list.push({ ...o });
    byWall.set(o.wall, list);
  }
  const result: Opening[] = [];
  for (const [wall, list] of byWall) {
    const L = wallLength({ width, depth }, wall);
    if (L < 0.4) continue;
    list.sort((a, b) => a.offset - b.offset);
    let cursor = 0;
    for (const o of list) {
      const remaining = L - cursor;
      if (remaining < 0.35) continue;
      let w = o.width > EPS ? o.width : 0.9;
      w = Math.min(w, Math.max(0.35, L - 0.1));
      if (w > remaining) w = remaining;
      w = round2(w);
      if (w < 0.3) continue;
      let off = clamp(o.offset, cursor, Math.max(cursor, L - w));
      off = round2(off);
      if (off + w > L - EPS) {
        off = round2(Math.max(cursor, L - w));
        if (off + w > L + EPS) {
          w = round2(L - off);
        }
      }
      if (w < 0.3 || off < -EPS || off + w > L + EPS) continue;
      result.push({ ...o, offset: off, width: w });
      cursor = round2(off + w + 0.05);
    }
  }
  return result;
}

function openingsNeedFix(openings: Opening[] | undefined, width: number, depth: number): boolean {
  if (!openings || openings.length === 0) return false;
  for (let i = 0; i < openings.length; i++) {
    const a = openings[i]!;
    const len = wallLength({ width, depth }, a.wall);
    if (a.width <= EPS || a.offset < -EPS || a.offset + a.width > len + EPS) return true;
    for (let j = i + 1; j < openings.length; j++) {
      const b = openings[j]!;
      if (a.wall !== b.wall) continue;
      const s = Math.max(a.offset, b.offset);
      const e = Math.min(a.offset + a.width, b.offset + b.width);
      if (e - s > EPS) return true;
    }
  }
  return false;
}

function buildRoomPatch(
  room: Room,
  next: { x?: number; y?: number; width?: number; depth?: number; openings?: Opening[] },
): RoomPatch | null {
  const patch: RoomPatch = {};
  const w = next.width ?? room.width;
  const d = next.depth ?? room.depth;
  if (next.x !== undefined && Math.abs(next.x - room.x) > EPS) patch.x = round2(next.x);
  if (next.y !== undefined && Math.abs(next.y - room.y) > EPS) patch.y = round2(next.y);
  if (next.width !== undefined && Math.abs(next.width - room.width) > EPS) patch.width = round2(next.width);
  if (next.depth !== undefined && Math.abs(next.depth - room.depth) > EPS) patch.depth = round2(next.depth);
  if (next.openings !== undefined) {
    patch.openings = next.openings;
  } else if (room.openings && openingsNeedFix(room.openings, w, d)) {
    const sanitized = sanitizeOpeningsForSize(room.openings, w, d);
    if (sanitized) patch.openings = sanitized;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

function reportPenalty(report: ValidationReport): number {
  let score = report.errorCount * 10000;
  for (const issue of report.issues) {
    if (issue.severity !== "error") continue;
    if (issue.code === "ROOM_OVERLAP") {
      const ov = issue.details?.overlap as { area?: number } | undefined;
      score += (ov?.area ?? 1) * 10;
    } else if (issue.code === "OUT_OF_BOUNDS") {
      const ex = issue.details?.exceeds as Record<string, number> | undefined;
      const total = ex ? Object.values(ex).reduce((a, b) => a + b, 0) : 1;
      score += total * 50;
    } else if (issue.code === "MIN_DIMENSION") {
      score += 50;
    } else if (issue.code === "OPENING_OUT_OF_WALL") {
      score += 20;
    } else {
      score += 30;
    }
  }
  return score;
}

interface RepairCandidate {
  floorLevel: number;
  roomId: string;
  patch: RoomPatch;
  disturbance: number;
}

function minDimFor(room: Room): number {
  return room.type === "corridor" ? MIN_CORRIDOR_DIMENSION : MIN_ROOM_DIMENSION;
}

function generateCandidates(building: Building, report: ValidationReport): RepairCandidate[] {
  const candidates: RepairCandidate[] = [];
  const fp = building.footprint;

  const pushPatch = (floorLevel: number, room: Room, next: { x?: number; y?: number; width?: number; depth?: number; openings?: Opening[] }) => {
    const patch = buildRoomPatch(room, next);
    if (!patch) return;
    const dx = Math.abs((patch.x ?? room.x) - room.x);
    const dy = Math.abs((patch.y ?? room.y) - room.y);
    const dw = Math.abs((patch.width ?? room.width) - room.width);
    const dd = Math.abs((patch.depth ?? room.depth) - room.depth);
    const disturbance = dx + dy + dw + dd + (patch.openings ? 0.1 : 0);
    candidates.push({ floorLevel, roomId: room.id, patch, disturbance });
  };

  for (const issue of report.issues) {
    if (issue.severity !== "error" || issue.floorLevel === null) continue;
    const floor = building.floors.find((f) => f.level === issue.floorLevel);
    if (!floor) continue;

    if (issue.code === "OUT_OF_BOUNDS") {
      const rm = floor.rooms.find((r) => r.id === issue.roomIds[0]);
      if (!rm) continue;
      const minD = minDimFor(rm);
      // Candidate 1: trim in-place against footprint boundary
      const x1 = clamp(rm.x, 0, Math.max(0, fp.width - minD));
      const y1 = clamp(rm.y, 0, Math.max(0, fp.depth - minD));
      const w1 = clamp(rm.x + rm.width - x1, Math.min(minD, fp.width - x1), fp.width - x1);
      const d1 = clamp(rm.y + rm.depth - y1, Math.min(minD, fp.depth - y1), fp.depth - y1);
      pushPatch(floor.level, rm, { x: x1, y: y1, width: w1, depth: d1 });

      // Candidate 2: preserve size (clamped to footprint) and shift inside
      const w2 = Math.min(Math.max(rm.width, minD), fp.width);
      const d2 = Math.min(Math.max(rm.depth, minD), fp.depth);
      const x2 = clamp(rm.x, 0, Math.max(0, fp.width - w2));
      const y2 = clamp(rm.y, 0, Math.max(0, fp.depth - d2));
      pushPatch(floor.level, rm, { x: x2, y: y2, width: w2, depth: d2 });
    } else if (issue.code === "MIN_DIMENSION") {
      const rm = floor.rooms.find((r) => r.id === issue.roomIds[0]);
      if (!rm) continue;
      const minD = minDimFor(rm);
      const w = Math.min(fp.width, Math.max(Number.isFinite(rm.width) ? rm.width : minD, minD));
      const d = Math.min(fp.depth, Math.max(Number.isFinite(rm.depth) ? rm.depth : minD, minD));
      const x = clamp(Number.isFinite(rm.x) ? rm.x : 0, 0, Math.max(0, fp.width - w));
      const y = clamp(Number.isFinite(rm.y) ? rm.y : 0, 0, Math.max(0, fp.depth - d));
      pushPatch(floor.level, rm, { x, y, width: w, depth: d });
    } else if (issue.code === "OPENING_OUT_OF_WALL") {
      const rm = floor.rooms.find((r) => r.id === issue.roomIds[0]);
      if (!rm) continue;
      const fixed = sanitizeOpeningsForSize(rm.openings ?? [], rm.width, rm.depth) ?? [];
      pushPatch(floor.level, rm, { openings: fixed });
    } else if (issue.code === "ROOM_OVERLAP") {
      const a = floor.rooms.find((r) => r.id === issue.roomIds[0]);
      const b = floor.rooms.find((r) => r.id === issue.roomIds[1]);
      if (!a || !b) continue;
      const pairs: [Room, Room][] = [[a, b], [b, a]];
      for (const [mover, anchor] of pairs) {
        const minD = minDimFor(mover);
        // Shrink mover's east edge to anchor's west edge
        const wEast = anchor.x - mover.x;
        if (wEast >= minD - EPS) pushPatch(floor.level, mover, { width: wEast });
        // Shrink mover's west edge to anchor's east edge
        const xWest = anchor.x + anchor.width;
        const wWest = mover.x + mover.width - xWest;
        if (wWest >= minD - EPS) pushPatch(floor.level, mover, { x: xWest, width: wWest });
        // Shrink mover's north edge to anchor's south edge
        const dNorth = anchor.y - mover.y;
        if (dNorth >= minD - EPS) pushPatch(floor.level, mover, { depth: dNorth });
        // Shrink mover's south edge to anchor's north edge
        const ySouth = anchor.y + anchor.depth;
        const dSouth = mover.y + mover.depth - ySouth;
        if (dSouth >= minD - EPS) pushPatch(floor.level, mover, { y: ySouth, depth: dSouth });

        // Shift mover clear of anchor (while staying inside footprint)
        if (anchor.x - mover.width >= -EPS) pushPatch(floor.level, mover, { x: anchor.x - mover.width });
        if (anchor.x + anchor.width + mover.width <= fp.width + EPS) pushPatch(floor.level, mover, { x: anchor.x + anchor.width });
        if (anchor.y - mover.depth >= -EPS) pushPatch(floor.level, mover, { y: anchor.y - mover.depth });
        if (anchor.y + anchor.depth + mover.depth <= fp.depth + EPS) pushPatch(floor.level, mover, { y: anchor.y + anchor.depth });
      }
    }
  }
  return candidates;
}

/**
 * Deterministic rule-engine auto-repair (NOT AI):
 * Iteratively repairs geometric validation errors (OUT_OF_BOUNDS, ROOM_OVERLAP, MIN_DIMENSION,
 * OPENING_OUT_OF_WALL) via restricted `modify_room` tool calls on ModelingSession.
 * Strictly capped at `maxSteps` (default 8) and stops immediately if no candidate improves the score.
 */
export function autoRepairLayout(session: ModelingSession, maxSteps = 8): AutoRepairResult {
  const initialErrors = session.validation.errorCount;
  const appliedSteps: TraceStep[] = [];

  for (let stepNum = 0; stepNum < maxSteps; stepNum++) {
    const building = session.building;
    const currentReport = session.validation;
    if (!building || currentReport.errorCount === 0) break;

    const currentPenalty = reportPenalty(currentReport);
    const candidates = generateCandidates(building, currentReport);
    let best: { candidate: RepairCandidate; errorCount: number; penalty: number } | null = null;

    for (const c of candidates) {
      let nextBuilding: Building;
      try {
        nextBuilding = modifyRoom(building, c.floorLevel, c.roomId, c.patch);
      } catch {
        continue;
      }
      const nextReport = validateBuilding(nextBuilding);
      const nextPenalty = reportPenalty(nextReport);
      const strictlyBetter =
        nextReport.errorCount < currentReport.errorCount ||
        (nextReport.errorCount === currentReport.errorCount && nextPenalty < currentPenalty - 1e-4);
      if (!strictlyBetter) continue;

      if (
        !best ||
        nextReport.errorCount < best.errorCount ||
        (nextReport.errorCount === best.errorCount && nextPenalty < best.penalty - 1e-4) ||
        (nextReport.errorCount === best.errorCount &&
          Math.abs(nextPenalty - best.penalty) <= 1e-4 &&
          c.disturbance < best.candidate.disturbance)
      ) {
        best = { candidate: c, errorCount: nextReport.errorCount, penalty: nextPenalty };
      }
    }

    if (!best) break;
    const res = session.modifyRoom(best.candidate.floorLevel, best.candidate.roomId, best.candidate.patch);
    if (!res.ok) break;
    appliedSteps.push(res.step);
  }

  const remainingErrors = session.validation.errorCount;
  return {
    repaired: remainingErrors === 0 && (initialErrors === 0 || appliedSteps.length > 0),
    stepsApplied: appliedSteps.length,
    initialErrors,
    remainingErrors,
    steps: appliedSteps,
  };
}

/** Build a glTF 2.0 or Building JSON export payload using @arch-agent-studio/core. */
export function buildExportPayload(building: Building, format: "gltf" | "json"): ExportPayload {
  const base = slugify(building.name || building.id || "building");
  if (format === "gltf") {
    return {
      filename: `${base}.gltf`,
      mimeType: "model/gltf+json",
      content: exportGltf(building),
    };
  }
  return {
    filename: `${base}.json`,
    mimeType: "application/json",
    content: exportBuildingJson(building),
  };
}

/** Trigger a client-side file download in the browser. */
export function triggerBrowserDownload(payload: ExportPayload): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([payload.content], { type: payload.mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = payload.filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
