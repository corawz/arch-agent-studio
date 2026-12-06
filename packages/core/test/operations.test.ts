import { describe, expect, it } from "vitest";
import {
  ArchError, addRoom, addRoomsBatch, createBuilding, deleteRoom, modifyRoom, summarizeBuilding, upsertFloor,
} from "../src/index.js";
import { building, room } from "./helpers.js";

function fails(fn: () => unknown, code: string): ArchError {
  try { fn(); } catch (e) { expect(e).toBeInstanceOf(ArchError); expect((e as ArchError).code).toBe(code); return e as ArchError; }
  throw new Error("expected ArchError " + code);
}

describe("createBuilding", () => {
  it("creates floors 0..n-1 with defaults", () => {
    const b = createBuilding({ name: "HKU Studio Block", width: 30, depth: 18, floorsCount: 3 });
    expect(b).toMatchObject({ id: "hku-studio-block", floorHeight: 3.2, footprint: { width: 30, depth: 18 } });
    expect(b.floors.map((f) => [f.level, f.name])).toEqual([[0, "1F"], [1, "2F"], [2, "3F"]]);
    expect(createBuilding({ name: "x", width: 5, depth: 5 }).floors).toHaveLength(1);
    expect(createBuilding({ name: "空间站", width: 5, depth: 5 }).id).toBe("building");
  });
  it("rejects bad parameters", () => {
    fails(() => createBuilding({ name: "x", width: 0, depth: 5 }), "INVALID_INPUT");
    fails(() => createBuilding({ name: "x", width: 5, depth: 5, floorsCount: 1.5 }), "INVALID_INPUT");
    fails(() => createBuilding({ name: "", width: 5, depth: 5 }), "INVALID_INPUT");
  });
});

describe("upsertFloor", () => {
  it("adds floors in level order and updates in place keeping rooms", () => {
    let b = building([room("a", 0, 0, 5, 5)]);
    b = upsertFloor(b, { level: 2, name: "3F" });
    b = upsertFloor(b, { level: 1, name: "2F", height: 4 });
    expect(b.floors.map((f) => f.level)).toEqual([0, 1, 2]);
    b = upsertFloor(b, { level: 0, name: "Ground", height: 5 });
    expect(b.floors[0]).toMatchObject({ name: "Ground", height: 5 });
    expect(b.floors[0]!.rooms.map((r) => r.id)).toEqual(["a"]);
    b = upsertFloor(b, { level: 0, name: "Ground again" });
    expect(b.floors[0]!.height).toBe(5);
  });
});

describe("rooms", () => {
  it("operations are pure", () => {
    const b = building();
    const b2 = addRoom(b, 0, room("a", 0, 0, 5, 5));
    expect(b.floors[0]!.rooms).toHaveLength(0);
    expect(b2.floors[0]!.rooms).toHaveLength(1);
  });
  it("adding to a missing floor tells the caller to upsert it", () => {
    const e = fails(() => addRoom(building(), 3, room("a", 0, 0, 5, 5)), "FLOOR_NOT_FOUND");
    expect(e.message).toContain("existing levels: 0");
    expect(e.suggestion).toContain("upsert_floor");
  });
  it("rejects duplicate ids anywhere in the building and inside a batch, atomically", () => {
    const b = building([room("a", 0, 0, 5, 5)], 2);
    fails(() => addRoom(b, 1, room("a", 0, 0, 5, 5)), "DUPLICATE_ROOM_ID");
    fails(() => addRoomsBatch(b, 0, [room("x", 5, 0, 5, 5), room("x", 10, 0, 5, 5)]), "DUPLICATE_ROOM_ID");
    fails(() => addRoomsBatch(b, 0, [room("ok", 5, 0, 5, 5), { id: "bad" }]), "INVALID_INPUT");
    fails(() => addRoomsBatch(b, 0, []), "INVALID_INPUT");
    expect(b.floors[0]!.rooms).toHaveLength(1);
  });
  it("accepts geometrically wrong rooms (they are reported by the validator, not refused)", () => {
    expect(addRoom(building(), 0, room("out", 18, 0, 6, 5)).floors[0]!.rooms).toHaveLength(1);
  });
  it("modifyRoom merges a patch, cannot change the id, rejects empty and unknown fields", () => {
    const b = building([room("a", 0, 0, 5, 5)]);
    const m = modifyRoom(b, 0, "a", { x: 2, name: "Renamed", type: "meeting" });
    expect(m.floors[0]!.rooms[0]).toMatchObject({ id: "a", x: 2, y: 0, name: "Renamed", type: "meeting" });
    fails(() => modifyRoom(b, 0, "a", {}), "INVALID_INPUT");
    fails(() => modifyRoom(b, 0, "a", { id: "b" }), "INVALID_INPUT");
    fails(() => modifyRoom(b, 0, "a", { height: 9 }), "INVALID_INPUT");
    fails(() => modifyRoom(b, 0, "nope", { x: 1 }), "ROOM_NOT_FOUND");
  });
  it("points to the right floor when the room lives elsewhere", () => {
    let b = building([room("a", 0, 0, 5, 5)], 2);
    b = addRoom(b, 1, room("up", 0, 0, 5, 5));
    expect(fails(() => deleteRoom(b, 0, "up"), "ROOM_NOT_FOUND").suggestion).toContain("floorLevel 1");
    expect(deleteRoom(b, 1, "up").floors[1]!.rooms).toHaveLength(0);
  });
  it("summarises floors, counts and areas", () => {
    const s = summarizeBuilding(building([room("a", 0, 0, 5, 4), room("b", 5, 0, 2.5, 4)], 2));
    expect(s).toMatchObject({ floorCount: 2, roomCount: 2, totalRoomArea: 30 });
    expect(s.floors[0]).toMatchObject({ level: 0, roomCount: 2, roomArea: 30 });
  });
});
