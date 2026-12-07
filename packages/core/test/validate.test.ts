import { describe, expect, it } from "vitest";
import { validateBuilding, overlapRegion, roomsAdjacent, addRoomsBatch, type Building, type Room } from "../src/index.js";
import { building, codes, room } from "./helpers.js";

const only = (b: Building, code: string) => validateBuilding(b).issues.filter((i) => i.code === code);

describe("validateBuilding: clean layouts", () => {
  it("an empty building is valid", () => {
    expect(validateBuilding(building())).toEqual({ valid: true, errorCount: 0, warningCount: 0, issues: [] });
  });
  it("rooms that share walls and fill the footprint exactly are valid", () => {
    const v = validateBuilding(building([room("a", 0, 0, 10, 10), room("b", 10, 0, 10, 5), room("c", 10, 5, 10, 5)]));
    expect(v.issues).toEqual([]);
    expect(v.valid).toBe(true);
  });
  it("is deterministic", () => {
    const b = building([room("a", 0, 0, 12, 6), room("b", 10, 0, 12, 6), room("c", 0, 8, 1, 1)]);
    expect(validateBuilding(b)).toEqual(validateBuilding(b));
  });
});

describe("OUT_OF_BOUNDS", () => {
  it("reports each exceeded side with the exact excess", () => {
    const [i] = only(building([room("a", 15, 6, 6, 5)]), "OUT_OF_BOUNDS");
    expect(i).toMatchObject({ severity: "error", floorLevel: 0, roomIds: ["a"] });
    expect(i!.details).toMatchObject({ exceeds: { east: 1, north: 1 } });
    expect(i!.message).toContain("east by 1 m");
    expect(i!.suggestion).toContain("x + width <= 20");
  });
  it("catches negative coordinates", () => {
    const [i] = only(building([room("a", -0.5, -2, 4, 4)]), "OUT_OF_BOUNDS");
    expect(i!.details).toMatchObject({ exceeds: { west: 0.5, south: 2 } });
  });
  it("tolerates floating point noise at the boundary", () => {
    expect(only(building([room("a", 0.1 + 0.2, 0, 20 - 0.3, 10)]), "OUT_OF_BOUNDS")).toEqual([]);
    expect(only(building([room("a", 0, 0, 20 + 1e-5, 10)]), "OUT_OF_BOUNDS")).toHaveLength(1);
  });
});

describe("ROOM_OVERLAP", () => {
  it("reports both room ids and the overlap interval and area", () => {
    const [i] = only(building([room("a", 0, 0, 6, 5), room("b", 4, 3, 6, 5)]), "ROOM_OVERLAP");
    expect(i).toMatchObject({ severity: "error", floorLevel: 0, roomIds: ["a", "b"] });
    expect(i!.details).toEqual({ overlap: { x1: 4, y1: 3, x2: 6, y2: 5, area: 4, minShift: 2 } });
    expect(i!.message).toContain("x 4..6, y 3..5");
  });
  it("allows shared walls and corner contact", () => {
    expect(only(building([room("a", 0, 0, 5, 5), room("b", 5, 0, 5, 5), room("c", 10, 5, 5, 5)]), "ROOM_OVERLAP")).toEqual([]);
  });
  it("uses a 1e-6 tolerance: touching within noise is fine, a real sliver is not", () => {
    expect(overlapRegion(room("a", 0, 0, 0.1 + 0.2, 5), room("b", 0.3, 0, 5, 5))).toBeNull();
    expect(overlapRegion(room("a", 0, 0, 3 + 5e-7, 5), room("b", 3, 0, 5, 5))).toBeNull();
    expect(overlapRegion(room("a", 0, 0, 3.001, 5), room("b", 3, 0, 5, 5))).not.toBeNull();
  });
  it("reports containment and every overlapping pair", () => {
    const v = only(building([room("a", 0, 0, 10, 10), room("b", 2, 2, 3, 3), room("c", 4, 4, 3, 3)]), "ROOM_OVERLAP");
    expect(v.map((i) => i.roomIds)).toEqual([["a", "b"], ["a", "c"], ["b", "c"]]);
  });
  it("does not compare rooms on different floors", () => {
    let b = building([room("a", 0, 0, 6, 5)], 2);
    b = { ...b, floors: b.floors.map((f) => (f.level === 1 ? { ...f, rooms: [room("b", 0, 0, 6, 5)] } : f)) };
    expect(only(b, "ROOM_OVERLAP")).toEqual([]);
  });
});

describe("MIN_DIMENSION", () => {
  it("rooms need 1.5 m, corridors 1.2 m", () => {
    const b = building([
      room("r-ok", 0, 0, 1.5, 1.5), room("r-bad", 2, 0, 1.4, 3),
      room("c-ok", 4, 0, 1.2, 6, { type: "corridor" }), room("c-bad", 6, 0, 1.1, 6, { type: "corridor" }),
    ]);
    const v = only(b, "MIN_DIMENSION");
    expect(v.map((i) => i.roomIds[0])).toEqual(["r-bad", "c-bad"]);
    expect(v[0]!.details).toMatchObject({ minimum: 1.5, width: 1.4 });
    expect(v[1]!.details).toMatchObject({ minimum: 1.2 });
  });
  it("flags zero and negative sizes as non-positive", () => {
    const v = only(building([room("z", 0, 0, 0, 3), room("n", 5, 0, 3, -2)]), "MIN_DIMENSION");
    expect(v).toHaveLength(2);
    expect(v[0]!.message).toContain("must be positive");
    expect(v[1]!.message).toContain("must be positive");
  });
});

describe("DUPLICATE_ID", () => {
  it("flags repeated floor levels", () => {
    const b = building();
    const dup = { ...b, floors: [...b.floors, { level: 0, name: "again", rooms: [] }] };
    const [i] = only(dup, "DUPLICATE_ID");
    expect(i).toMatchObject({ floorLevel: 0, details: { kind: "floor", count: 2 } });
  });
  it("flags a room id repeated on one floor and across floors", () => {
    const base = building([], 2);
    const same = { ...base, floors: [{ ...base.floors[0]!, rooms: [room("a", 0, 0, 3, 3), room("a", 5, 0, 3, 3)] }, base.floors[1]!] };
    expect(only(same, "DUPLICATE_ID")[0]).toMatchObject({ floorLevel: 0, roomIds: ["a"] });
    const cross = { ...base, floors: [{ ...base.floors[0]!, rooms: [room("a", 0, 0, 3, 3)] }, { ...base.floors[1]!, rooms: [room("a", 0, 0, 3, 3)] }] };
    expect(only(cross, "DUPLICATE_ID")[0]).toMatchObject({ floorLevel: null, roomIds: ["a"], details: { floorLevels: [0, 1] } });
  });
  it("flags duplicate opening ids inside a room", () => {
    const b = building([room("a", 0, 0, 6, 5, { openings: [
      { id: "o", kind: "door", wall: "south", offset: 0, width: 1 }, { id: "o", kind: "window", wall: "north", offset: 0, width: 1 },
    ] })]);
    expect(only(b, "DUPLICATE_ID")[0]).toMatchObject({ roomIds: ["a"], details: { kind: "opening", openingIds: ["o"] } });
  });
});

describe("OPENING_OUT_OF_WALL", () => {
  const withOpenings = (openings: NonNullable<ReturnType<typeof room>["openings"]>) =>
    only(building([room("a", 0, 0, 6, 4, { openings })]), "OPENING_OUT_OF_WALL");

  it("uses room width for north/south walls and depth for east/west walls", () => {
    expect(withOpenings([{ id: "s", kind: "door", wall: "south", offset: 4.5, width: 1.5 }])).toEqual([]);
    const [i] = withOpenings([{ id: "e", kind: "window", wall: "east", offset: 3, width: 1.5 }]);
    expect(i).toMatchObject({ severity: "error", roomIds: ["a"], details: { openingIds: ["e"], wall: "east", wallLength: 4 } });
    expect(i!.message).toContain("4.5 m exceeds the wall length");
  });
  it("flags negative offsets and non-positive widths", () => {
    expect(withOpenings([{ id: "n", kind: "door", wall: "north", offset: -0.2, width: 1 }])[0]!.message).toContain("negative");
    expect(withOpenings([{ id: "w", kind: "door", wall: "west", offset: 1, width: 0 }])[0]!.message).toContain("not positive");
  });
  it("flags openings overlapping on the same wall, but not on different walls or when touching", () => {
    const [i] = withOpenings([
      { id: "d1", kind: "door", wall: "south", offset: 1, width: 1.2 }, { id: "w1", kind: "window", wall: "south", offset: 2, width: 1 },
    ]);
    expect(i!.details).toMatchObject({ openingIds: ["d1", "w1"], overlap: { from: 2, to: 2.2 } });
    expect(withOpenings([
      { id: "d1", kind: "door", wall: "south", offset: 1, width: 1 }, { id: "w1", kind: "window", wall: "south", offset: 2, width: 1 },
      { id: "w2", kind: "window", wall: "north", offset: 1, width: 1 },
    ])).toEqual([]);
  });
});

describe("DISCONNECTED_FLOOR_HINT", () => {
  it("is a warning that does not make the building invalid", () => {
    const v = validateBuilding(building([room("a", 0, 0, 5, 5), room("b", 5, 0, 5, 5), room("far", 15, 5, 4, 4)]));
    expect(codes(v.issues)).toEqual(["DISCONNECTED_FLOOR_HINT"]);
    expect(v).toMatchObject({ valid: true, errorCount: 0, warningCount: 1 });
    expect(v.issues[0]).toMatchObject({ severity: "warning", roomIds: ["far"], floorLevel: 0 });
  });
  it("rooms touching only at a corner are not connected; a shared wall is", () => {
    expect(roomsAdjacent(room("a", 0, 0, 5, 5), room("b", 5, 5, 5, 5))).toBe(false);
    expect(roomsAdjacent(room("a", 0, 0, 5, 5), room("b", 5, 2, 5, 5))).toBe(true);
    expect(only(building([room("a", 0, 0, 5, 5)]), "DISCONNECTED_FLOOR_HINT")).toEqual([]);
  });
});

describe("combined", () => {
  it("counts errors and warnings and reports several rules at once", () => {
    const v = validateBuilding(building([room("a", 0, 0, 6, 5), room("b", 4, 0, 6, 5), room("c", 18, 8, 4, 1)]));
    expect(new Set(codes(v.issues))).toEqual(new Set(["ROOM_OVERLAP", "OUT_OF_BOUNDS", "MIN_DIMENSION", "DISCONNECTED_FLOOR_HINT"]));
    expect(v.valid).toBe(false);
    expect(v.errorCount).toBe(3);
    expect(v.warningCount).toBe(1);
    for (const i of v.issues) { expect(i.message.length).toBeGreaterThan(10); expect(i.suggestion.length).toBeGreaterThan(10); }
  });
});

describe("review regressions", () => {
  it("a sliver overlap still yields a usable repair distance, never '0 m'", () => {
    const rep = validateBuilding(building([room("a", 0, 0, 5, 5), room("b", 4.99999, 0, 5, 5)]));
    const i = rep.issues.find((x) => x.code === "ROOM_OVERLAP")!;
    expect(i.details).toMatchObject({ overlap: { x1: 4.99999, x2: 5, minShift: 0.00001 } });
    expect(i.suggestion).toContain("0.00001 m");
    expect(i.suggestion).not.toMatch(/least 0 m/);
  });

  it("non-finite numbers handed straight to the validator are reported, not waved through", () => {
    const b = building([room("ok", 0, 0, 5, 5)]);
    const broken = { ...b, floors: [{ ...b.floors[0]!, rooms: [...b.floors[0]!.rooms, room("nan", Number.NaN, 0, 5, 5), room("inf", 6, 0, Number.POSITIVE_INFINITY, 5)] }] };
    const rep = validateBuilding(broken);
    expect(rep.valid).toBe(false);
    const bad = rep.issues.filter((x) => x.code === "MIN_DIMENSION");
    expect(bad.map((x) => x.roomIds[0]).sort()).toEqual(["inf", "nan"]);
    expect(bad.find((x) => x.roomIds[0] === "nan")!.details).toMatchObject({ nonFinite: ["x"] });
    expect(JSON.stringify(rep)).not.toContain("null,");
  });
});

describe("stairs and door paths", () => {
  const stair = (id: string, x: number, y: number, extra: Partial<Room> = {}) => room(id, x, y, 4, 5, { type: "stair", ...extra });
  const twoFloors = (lower: Room[], upper: Room[]) => addRoomsBatch(addRoomsBatch(building([], 2), 0, lower), 1, upper);

  it("a single-storey building needs no stair", () => {
    expect(validateBuilding(building([room("a", 0, 0, 10, 10)])).issues).toEqual([]);
  });
  it("STAIR_MISSING on each occupied storey without a stair", () => {
    const v = validateBuilding(twoFloors([room("a", 0, 0, 10, 10)], [room("b", 0, 0, 10, 10)]));
    expect(v.issues.filter((i) => i.code === "STAIR_MISSING").map((i) => i.floorLevel)).toEqual([0, 1]);
    expect(v.valid).toBe(true);
  });
  it("stacked stairs pass, shifted stairs are STAIR_MISALIGNED", () => {
    expect(codes(validateBuilding(twoFloors([stair("s0", 0, 0), room("a", 4, 0, 6, 5)], [stair("s1", 0, 0), room("b", 4, 0, 6, 5)])).issues)).toEqual([]);
    const [i] = only(twoFloors([stair("s0", 0, 0)], [stair("s1", 10, 5)]), "STAIR_MISALIGNED");
    expect(i).toMatchObject({ severity: "warning", floorLevel: 1, roomIds: ["s0", "s1"] });
  });
  it("SINGLE_STAIR_LARGE_FLOOR only above 200 m2 per storey, cleared by a second stair", () => {
    // 20 x 10 footprint: 4 x 5 stair + 16 x 10 room = 180 m2, under the threshold
    expect(only(twoFloors([stair("s0", 0, 0), room("a", 4, 0, 16, 10)], [stair("s1", 0, 0), room("b", 4, 0, 16, 10)]), "SINGLE_STAIR_LARGE_FLOOR")).toEqual([]);
    const wide = (second: "office" | "stair") => {
      const b = { ...building([], 2), footprint: { width: 22, depth: 10 } };
      const fl = (n: number) => [stair(`s${n}`, 0, 0), room(`c${n}`, 0, 5, 4, 5, { type: second }), room(`a${n}`, 4, 0, 18, 10)];
      return addRoomsBatch(addRoomsBatch(b, 0, fl(0)), 1, fl(1));
    };
    // 20 + 20 + 180 = 220 m2 with one stair
    expect(only(wide("office"), "SINGLE_STAIR_LARGE_FLOOR").map((i) => [i.floorLevel, i.details?.floorArea])).toEqual([[0, 220], [1, 220]]);
    expect(only(wide("stair"), "SINGLE_STAIR_LARGE_FLOOR")).toEqual([]);
  });
  it("SINGLE_STAIR_LARGE_FLOOR for any single stair above 3 storeys", () => {
    let b = building([], 4);
    for (let l = 0; l < 4; l++) b = addRoomsBatch(b, l, [stair(`s${l}`, 0, 0), room(`a${l}`, 4, 0, 6, 5)]);
    expect(only(b, "SINGLE_STAIR_LARGE_FLOOR")).toHaveLength(4);
  });
  it("NO_DOOR_PATH skips floors without doors and lists rooms the doors do not reach", () => {
    const door = (id: string, wall: "north" | "south" | "east" | "west", offset: number) => ({ id, kind: "door" as const, wall, offset, width: 1 });
    expect(only(building([room("a", 0, 0, 10, 10), room("b", 10, 0, 10, 10)]), "NO_DOOR_PATH")).toEqual([]);
    const b = building([
      room("lobby", 0, 0, 10, 5, { openings: [door("in", "south", 2), door("to-hall", "north", 2)] }),
      room("hall", 0, 5, 10, 5),
      room("store", 10, 0, 10, 10),
    ]);
    expect(only(b, "NO_DOOR_PATH").map((i) => i.roomIds)).toEqual([["store"]]);
    const shut = building([room("lobby", 0, 0, 10, 5, { openings: [door("to-hall", "north", 2)] }), room("hall", 0, 5, 10, 5)]);
    expect(only(shut, "NO_DOOR_PATH")[0]).toMatchObject({ details: { entrances: [] } });
  });
  it("NO_DOOR_PATH: on the entry floor a stair is not an entrance, only outside doors are", () => {
    const door = (id: string, wall: "north" | "south" | "east" | "west", offset: number) => ({ id, kind: "door" as const, wall, offset, width: 1 });
    // stair + lobby, lobby's only door leads into the stair: no way in from outside
    const noWayIn = addRoomsBatch(building([], 1), 0, [stair("s0", 0, 0), room("lobby", 4, 0, 6, 5, { openings: [door("to-stair", "west", 2)] })]);
    const a = only(noWayIn, "NO_DOOR_PATH");
    expect(a).toHaveLength(1);
    expect(a[0]!.message).toContain("cannot be entered");
    // the lobby opens outside, but the stair has no door to it: the stair is cut off
    const cutStair = addRoomsBatch(building([], 1), 0, [stair("s0", 0, 0), room("lobby", 4, 0, 6, 5, { openings: [door("in", "south", 2)] })]);
    expect(only(cutStair, "NO_DOOR_PATH").map((i) => [i.roomIds, i.details?.entrances])).toEqual([[["s0"], ["lobby"]]]);
  });
});
