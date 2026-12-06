import { describe, expect, it } from "vitest";
import { BuildingSchema, OpeningSchema, RoomPatchSchema, RoomSchema, parseBuilding, ArchError } from "../src/index.js";
import { building, room } from "./helpers.js";

describe("schema", () => {
  it("accepts a well-formed room with openings", () => {
    const r = RoomSchema.parse({
      id: "f1-lobby", name: "Lobby", type: "lobby", x: 0, y: 0, width: 6, depth: 5,
      openings: [{ id: "d1", kind: "door", wall: "south", offset: 1, width: 1.2, height: 2.1 }],
    });
    expect(r.openings?.[0]?.wall).toBe("south");
  });

  it("rejects unknown room types, walls and opening kinds", () => {
    expect(RoomSchema.safeParse({ ...room("a", 0, 0, 3, 3), type: "bedroom" }).success).toBe(false);
    expect(OpeningSchema.safeParse({ id: "o", kind: "door", wall: "up", offset: 0, width: 1 }).success).toBe(false);
    expect(OpeningSchema.safeParse({ id: "o", kind: "hatch", wall: "north", offset: 0, width: 1 }).success).toBe(false);
  });

  it("rejects non-finite numbers, missing fields, empty ids and unknown keys", () => {
    expect(RoomSchema.safeParse({ ...room("a", 0, 0, 3, 3), x: Number.NaN }).success).toBe(false);
    expect(RoomSchema.safeParse({ ...room("a", 0, 0, 3, 3), width: Infinity }).success).toBe(false);
    expect(RoomSchema.safeParse({ id: "a", name: "a", type: "office", x: 0, y: 0, width: 3 }).success).toBe(false);
    expect(RoomSchema.safeParse({ ...room(" ", 0, 0, 3, 3) }).success).toBe(false);
    expect(RoomSchema.safeParse({ ...room("a", 0, 0, 3, 3), script: "alert(1)" }).success).toBe(false);
    expect(RoomSchema.safeParse({ ...room("a", 0, 0, 3, 3), width: "3" }).success).toBe(false);
  });

  it("lets geometrically bad rooms through (the validator reports them)", () => {
    expect(RoomSchema.safeParse(room("neg", -5, 0, -1, 0)).success).toBe(true);
  });

  it("requires a positive footprint and floor height, integer floor levels", () => {
    const b = building();
    expect(BuildingSchema.safeParse(b).success).toBe(true);
    expect(BuildingSchema.safeParse({ ...b, footprint: { width: 0, depth: 10 } }).success).toBe(false);
    expect(BuildingSchema.safeParse({ ...b, floorHeight: -3 }).success).toBe(false);
    expect(BuildingSchema.safeParse({ ...b, floors: [{ level: 0.5, name: "x", rooms: [] }] }).success).toBe(false);
  });

  it("room patch cannot change the id", () => {
    expect(RoomPatchSchema.safeParse({ x: 1 }).success).toBe(true);
    expect(RoomPatchSchema.safeParse({ id: "other" }).success).toBe(false);
  });

  it("parseBuilding throws a readable ArchError naming the bad field", () => {
    try { parseBuilding({ id: "b", name: "b", footprint: { width: 5 }, floorHeight: 3, floors: [] }); expect.unreachable(); }
    catch (e) {
      expect(e).toBeInstanceOf(ArchError);
      expect((e as ArchError).code).toBe("INVALID_INPUT");
      expect((e as ArchError).message).toContain("footprint.depth");
    }
  });
});
