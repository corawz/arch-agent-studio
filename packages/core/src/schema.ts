/**
 * Building parameter model. All lengths are metres.
 *
 * Coordinate convention (plan view, right-handed):
 *   X grows to the east  (building width),
 *   Y grows to the north (building depth),
 *   the footprint spans [0, 0] .. [footprint.width, footprint.depth].
 * A room is the axis-aligned rectangle [x, x+width] x [y, y+depth].
 * Walls: south = the y edge, north = the y+depth edge, west = the x edge, east = the x+width edge.
 * An opening's `offset` is measured along its wall from the west end (north/south walls)
 * or from the south end (east/west walls).
 *
 * The schemas here only check structure (types, finite numbers, known enums).
 * Geometry problems (out of bounds, overlap, too small...) are deliberately NOT
 * rejected here: they are reported by validateBuilding() so an agent can see and fix them.
 */
import { z } from "zod";

export const ROOM_TYPES = [
  "lobby", "office", "meeting", "corridor", "stair", "atrium",
  "studio", "restroom", "utility", "courtyard", "other",
] as const;
export const WALLS = ["north", "south", "east", "west"] as const;
export const OPENING_KINDS = ["door", "window"] as const;

/** Coordinates and sizes are capped so arithmetic on them can never overflow to Infinity. */
export const MAX_COORDINATE = 100000;
const finite = z.number().finite().min(-MAX_COORDINATE).max(MAX_COORDINATE);
const positive = finite.positive();
const idString = z.string().trim().min(1).max(64);

export const RoomTypeSchema = z.enum(ROOM_TYPES);
export const WallSchema = z.enum(WALLS);
export const OpeningKindSchema = z.enum(OPENING_KINDS);

export const OpeningSchema = z.object({
  id: idString,
  kind: OpeningKindSchema,
  wall: WallSchema,
  offset: finite,
  width: finite,
  height: positive.optional(),
}).strict();

export const RoomSchema = z.object({
  id: idString,
  name: z.string().trim().min(1).max(120),
  type: RoomTypeSchema,
  x: finite,
  y: finite,
  width: finite,
  depth: finite,
  openings: z.array(OpeningSchema).max(64).optional(),
  /** Stair rooms only: the stair core also holds a lift shaft. Ignored for other room types. */
  hasLift: z.boolean().optional(),
}).strict();

export const FloorSchema = z.object({
  level: z.number().int().min(-20).max(200),
  name: z.string().trim().min(1).max(120),
  height: positive.max(100).optional(),
  rooms: z.array(RoomSchema).max(2000),
}).strict();

export const FootprintSchema = z.object({
  width: positive.max(10000),
  depth: positive.max(10000),
}).strict();

export const BuildingSchema = z.object({
  id: idString,
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).optional(),
  footprint: FootprintSchema,
  floorHeight: positive.max(100),
  floors: z.array(FloorSchema).max(221),
}).strict();

/** Fields of a room that modify_room may change. The id is the handle and cannot be patched. */
export const RoomPatchSchema = RoomSchema.omit({ id: true }).partial().strict();

export type RoomType = z.infer<typeof RoomTypeSchema>;
export type Wall = z.infer<typeof WallSchema>;
export type OpeningKind = z.infer<typeof OpeningKindSchema>;
export type Opening = z.infer<typeof OpeningSchema>;
export type Room = z.infer<typeof RoomSchema>;
export type Floor = z.infer<typeof FloorSchema>;
export type Footprint = z.infer<typeof FootprintSchema>;
export type Building = z.infer<typeof BuildingSchema>;
export type RoomPatch = z.infer<typeof RoomPatchSchema>;

export const DEFAULT_FLOOR_HEIGHT = 3.2;

/** Turn a ZodError into one short human/agent readable line. */
export function formatZodError(err: z.ZodError): string {
  return err.issues
    .slice(0, 8)
    .map((i) => `${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`)
    .join("; ");
}
