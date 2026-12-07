/**
 * Restricted modeling operations. Every function is pure: it returns a new Building
 * and never mutates its input. No dynamic code is ever evaluated here.
 */
import { ArchError } from "./errors.js";
import {
  BuildingSchema, DEFAULT_FLOOR_HEIGHT, RoomPatchSchema, RoomSchema, formatZodError,
  type Building, type Floor, type Room, type RoomPatch,
} from "./schema.js";
import { z } from "zod";

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const res = schema.safeParse(value);
  if (!res.success) {
    throw new ArchError("INVALID_INPUT", `Invalid ${what}: ${formatZodError(res.error)}`,
      "Fix the listed fields and call the tool again. Lengths are numbers in metres.");
  }
  return res.data;
}

export function slugify(s: string): string {
  const slug = s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return slug || "building";
}

export interface CreateBuildingInput {
  name: string;
  width: number;
  depth: number;
  floorsCount?: number;
  floorHeight?: number;
  description?: string;
  id?: string;
}

const CreateBuildingInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  width: z.number().finite().positive().max(10000),
  depth: z.number().finite().positive().max(10000),
  floorsCount: z.number().int().min(0).max(200).optional(),
  floorHeight: z.number().finite().positive().max(100).optional(),
  description: z.string().max(2000).optional(),
  id: z.string().trim().min(1).max(64).optional(),
}).strict();

export function createBuilding(input: CreateBuildingInput): Building {
  const p = parse(CreateBuildingInputSchema, input, "building parameters");
  const floors: Floor[] = [];
  for (let level = 0; level < (p.floorsCount ?? 1); level++) {
    floors.push({ level, name: `${level + 1}F`, rooms: [] });
  }
  const b: Building = {
    id: p.id ?? slugify(p.name),
    name: p.name,
    ...(p.description !== undefined ? { description: p.description } : {}),
    footprint: { width: p.width, depth: p.depth },
    floorHeight: p.floorHeight ?? DEFAULT_FLOOR_HEIGHT,
    floors,
  };
  return parse(BuildingSchema, b, "building");
}

const UpsertFloorInputSchema = z.object({
  level: z.number().int().min(-20).max(200),
  name: z.string().trim().min(1).max(120),
  height: z.number().finite().positive().max(100).optional(),
}).strict();

export function upsertFloor(b: Building, input: { level: number; name: string; height?: number }): Building {
  const p = parse(UpsertFloorInputSchema, input, "floor parameters");
  const existing = b.floors.find((f) => f.level === p.level);
  const next: Floor = {
    level: p.level,
    name: p.name,
    ...(p.height !== undefined ? { height: p.height } : existing?.height !== undefined ? { height: existing.height } : {}),
    rooms: existing ? existing.rooms : [],
  };
  const floors = existing
    ? b.floors.map((f) => (f === existing ? next : f))
    : [...b.floors, next].sort((x, y) => x.level - y.level);
  return { ...b, floors };
}

function floorOrThrow(b: Building, level: number): Floor {
  const f = b.floors.find((x) => x.level === level);
  if (!f) {
    const have = b.floors.map((x) => x.level).join(", ") || "none";
    throw new ArchError("FLOOR_NOT_FOUND", `Floor level ${level} does not exist (existing levels: ${have}).`,
      "Call upsert_floor first to create it. Levels are integers: 0 = ground floor, 1 = the floor above.");
  }
  return f;
}

function allRoomIds(b: Building): Set<string> {
  const ids = new Set<string>();
  for (const f of b.floors) for (const rm of f.rooms) ids.add(rm.id);
  return ids;
}

export function addRoomsBatch(b: Building, floorLevel: number, rooms: unknown[]): Building {
  const floor = floorOrThrow(b, floorLevel);
  if (!Array.isArray(rooms) || rooms.length === 0) {
    throw new ArchError("INVALID_INPUT", "rooms must be a non-empty array.", "Pass at least one room.");
  }
  const parsed = rooms.map((raw, i) => parse(RoomSchema, raw, `room #${i + 1}`));
  const ids = allRoomIds(b);
  for (const rm of parsed) {
    if (ids.has(rm.id)) {
      throw new ArchError("DUPLICATE_ROOM_ID", `Room id "${rm.id}" already exists (or is repeated in this batch). Nothing was added.`,
        "Room ids must be unique in the whole building. Pick a new id, or use modify_room to change the existing room.");
    }
    ids.add(rm.id);
  }
  const next: Floor = { ...floor, rooms: [...floor.rooms, ...parsed] };
  return { ...b, floors: b.floors.map((f) => (f === floor ? next : f)) };
}

export function addRoom(b: Building, floorLevel: number, room: unknown): Building {
  return addRoomsBatch(b, floorLevel, [room]);
}

function roomOrThrow(b: Building, floor: Floor, rawId: string): Room {
  const id = String(rawId).trim(); // ids are stored trimmed
  const rm = floor.rooms.find((x) => x.id === id);
  if (!rm) {
    const elsewhere = b.floors.find((f) => f.rooms.some((x) => x.id === id));
    throw new ArchError("ROOM_NOT_FOUND",
      `Room "${id}" is not on floor ${floor.level}` + (elsewhere ? ` (it is on floor ${elsewhere.level}).` : "."),
      elsewhere ? `Use floorLevel ${elsewhere.level}.` : "Call get_scene_state to list existing room ids.");
  }
  return rm;
}

export function modifyRoom(b: Building, floorLevel: number, id: string, patch: unknown): Building {
  const floor = floorOrThrow(b, floorLevel);
  const rm = roomOrThrow(b, floor, id);
  const p: RoomPatch = parse(RoomPatchSchema, patch, "room patch");
  if (Object.keys(p).length === 0) {
    throw new ArchError("INVALID_INPUT", "patch is empty.",
      "Provide at least one of: name, type, x, y, width, depth, openings, hasLift. The id cannot be changed.");
  }
  const merged = parse(RoomSchema, { ...rm, ...p }, "room");
  const next: Floor = { ...floor, rooms: floor.rooms.map((x) => (x === rm ? merged : x)) };
  return { ...b, floors: b.floors.map((f) => (f === floor ? next : f)) };
}

export function deleteRoom(b: Building, floorLevel: number, id: string): Building {
  const floor = floorOrThrow(b, floorLevel);
  const rm = roomOrThrow(b, floor, id);
  const next: Floor = { ...floor, rooms: floor.rooms.filter((x) => x !== rm) };
  return { ...b, floors: b.floors.map((f) => (f === floor ? next : f)) };
}

export interface BuildingSummary {
  id: string;
  name: string;
  footprint: { width: number; depth: number };
  floorCount: number;
  roomCount: number;
  totalRoomArea: number;
  floors: { level: number; name: string; roomCount: number; roomArea: number }[];
}

export function summarizeBuilding(b: Building): BuildingSummary {
  const round = (n: number) => Math.round(n * 100) / 100;
  const floors = [...b.floors].sort((x, y) => x.level - y.level).map((f) => ({
    level: f.level,
    name: f.name,
    roomCount: f.rooms.length,
    roomArea: round(f.rooms.reduce((s, rm) => s + Math.max(0, rm.width) * Math.max(0, rm.depth), 0)),
  }));
  return {
    id: b.id, name: b.name, footprint: { ...b.footprint },
    floorCount: floors.length,
    roomCount: floors.reduce((s, f) => s + f.roomCount, 0),
    totalRoomArea: round(floors.reduce((s, f) => s + f.roomArea, 0)),
    floors,
  };
}

/** Parse untrusted JSON into a Building (structure only; run validateBuilding for geometry). */
export function parseBuilding(value: unknown): Building {
  return parse(BuildingSchema, value, "building");
}
