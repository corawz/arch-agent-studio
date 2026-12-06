import { createBuilding, addRoomsBatch, type Building, type Room } from "../src/index.js";

export function room(id: string, x: number, y: number, width: number, depth: number, extra: Partial<Room> = {}): Room {
  return { id, name: id, type: "office", x, y, width, depth, ...extra };
}

/** 20 x 10 m, one floor (level 0), optionally pre-filled with rooms. */
export function building(rooms: Room[] = [], floorsCount = 1): Building {
  const b = createBuilding({ name: "Test Block", width: 20, depth: 10, floorsCount });
  return rooms.length ? addRoomsBatch(b, 0, rooms) : b;
}

export function codes(issues: { code: string }[]): string[] { return issues.map((i) => i.code); }
