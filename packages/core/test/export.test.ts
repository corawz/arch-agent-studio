import { describe, expect, it } from "vitest";
import { addRoom, addRoomsBatch, base64Encode, buildGltf, createBuilding, exportBuildingJson, exportGltf, floorElevations, parseBuilding, stairSteps, upsertFloor, ROOM_TYPES } from "../src/index.js";
import { building, room } from "./helpers.js";

function decode(uri: string): Uint8Array {
  const b64 = uri.slice(uri.indexOf(",") + 1);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

describe("export", () => {
  it("base64 matches the platform encoder for all padding cases", () => {
    for (const n of [0, 1, 2, 3, 4, 5, 255, 256]) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255);
      expect(base64Encode(bytes)).toBe(btoa(String.fromCharCode(...bytes)));
    }
  });

  it("JSON export round-trips through the schema", () => {
    const b = building([room("a", 0, 0, 5, 5, { openings: [{ id: "d", kind: "door", wall: "south", offset: 1, width: 1 }] })]);
    expect(parseBuilding(JSON.parse(exportBuildingJson(b)))).toEqual(b);
  });

  it("stacks floor elevations using per-floor heights", () => {
    let b = building([], 3);
    b = upsertFloor(b, { level: 0, name: "G", height: 5 });
    expect([...floorElevations(b)]).toEqual([[0, 0], [1, 5], [2, 8.2]]);
    // the ground floor stays at 0 whatever the basements are; a gap in levels counts as a default storey
    b = upsertFloor(b, { level: -1, name: "B1", height: 4.5 });
    b = upsertFloor(b, { level: -2, name: "B2" });
    b = upsertFloor(b, { level: 4, name: "Roof" });
    expect([...floorElevations(b)]).toEqual([[-2, -7.7], [-1, -4.5], [0, 0], [1, 5], [2, 8.2], [4, 14.6]]);
  });

  it("glTF is structurally valid: indices in range, buffer sizes consistent, parseable JSON", () => {
    let b = building([room("lobby", 0, 0, 8, 6, { type: "lobby" }), room("zero", 9, 0, 0, 3)], 2);
    b = addRoom(b, 1, room("office", 2, 1, 4, 3));
    const g = JSON.parse(exportGltf(b));
    expect(g.asset.version).toBe("2.0");
    expect(g.scenes[g.scene].nodes).toEqual([0]);
    expect(g.materials).toHaveLength(ROOM_TYPES.length);
    expect(g.meshes).toHaveLength(ROOM_TYPES.length);

    const count = { nodes: g.nodes.length, meshes: g.meshes.length, materials: g.materials.length, accessors: g.accessors.length, views: g.bufferViews.length };
    for (const n of g.nodes) {
      for (const c of n.children ?? []) { expect(c).toBeGreaterThan(0); expect(c).toBeLessThan(count.nodes); }
      if (n.children) expect(n.children.length).toBeGreaterThan(0);
      if (n.mesh !== undefined) expect(n.mesh).toBeLessThan(count.meshes);
      if (n.scale) for (const s of n.scale) expect(s).toBeGreaterThan(0);
    }
    for (const m of g.meshes) for (const p of m.primitives) {
      expect(p.material).toBeLessThan(count.materials);
      for (const a of [p.indices, ...Object.values(p.attributes) as number[]]) expect(a).toBeLessThan(count.accessors);
    }
    const bytes = decode(g.buffers[0].uri);
    expect(bytes.length).toBe(g.buffers[0].byteLength);
    const size: Record<string, number> = { "5126:VEC3": 12, "5123:SCALAR": 2 };
    for (const a of g.accessors) {
      const v = g.bufferViews[a.bufferView];
      expect(v.byteLength).toBe(a.count * size[`${a.componentType}:${a.type}`]!);
      expect(v.byteOffset + v.byteLength).toBeLessThanOrEqual(bytes.length);
      expect(v.byteOffset % 4).toBe(0);
    }
    const idxView = g.bufferViews[2];
    const dv = new DataView(bytes.buffer, idxView.byteOffset, idxView.byteLength);
    for (let i = 0; i < 36; i++) expect(dv.getUint16(i * 2, true)).toBeLessThan(24);
    const pos = new DataView(bytes.buffer, 0, g.bufferViews[0].byteLength);
    for (let i = 0; i < 72; i++) expect(Math.abs(pos.getFloat32(i * 4, true))).toBe(0.5);
  });

  it("places each room box at the right spot (Y-up, north = -Z) and skips undrawable rooms", () => {
    let b = building([room("lobby", 2, 1, 8, 6, { type: "lobby" }), room("zero", 12, 0, 0, 3)], 2);
    b = addRoom(b, 1, room("office", 0, 0, 4, 3));
    const g = buildGltf(b);
    const byName = (n: string) => g.nodes.find((x) => x.name === n) as any;
    expect(byName("lobby")).toMatchObject({ translation: [6, 1.6, -4], scale: [8, 3.2, 6], mesh: ROOM_TYPES.indexOf("lobby") });
    expect(byName("office").translation).toEqual([2, 3.2 + 1.6, -1.5]);
    expect(byName("zero")).toBeUndefined();
    expect(g.extras).toMatchObject({ skippedRoomIds: ["zero"], units: "metres" });
    expect(byName("floor-0").children).toHaveLength(1);
    expect(byName("lobby").extras).toMatchObject({ roomId: "lobby", floorLevel: 0, width: 8 });
  });

  it("an empty building still exports a valid document", () => {
    const g = buildGltf(building());
    expect(g.nodes).toHaveLength(2);
    expect((g.nodes[1] as any).children).toBeUndefined();
  });
});

describe("stair rooms", () => {
  it("stairSteps climbs exactly one storey inside the room, dog-leg when wide enough", () => {
    const rm = { x: 2, y: 3, width: 5, depth: 3 };
    const steps = stairSteps(rm, 3.5);
    expect(Math.max(...steps.map((s) => s.top))).toBeCloseTo(3.5, 6);
    expect(steps.length).toBe(Math.ceil(3.5 / 0.175));
    for (const s of steps) {
      expect(s.x).toBeGreaterThanOrEqual(2 - 1e-6); expect(s.x + s.w).toBeLessThanOrEqual(7 + 1e-6);
      expect(s.y).toBeGreaterThanOrEqual(3 - 1e-6); expect(s.y + s.d).toBeLessThanOrEqual(6 + 1e-6);
    }
    expect(new Set(steps.map((s) => s.y)).size).toBeGreaterThan(1); // two flights side by side
    expect(new Set(stairSteps({ x: 0, y: 0, width: 5, depth: 1.5 }, 3).map((s) => s.y)).size).toBe(1);
  });
  it("leaves a 2 m lift bay at the far end when hasLift", () => {
    const steps = stairSteps({ x: 0, y: 0, width: 6, depth: 3, hasLift: true }, 3);
    expect(Math.max(...steps.map((s) => s.x + s.w))).toBeCloseTo(4, 6);
  });
  it("exports a stair room as a group of step boxes", () => {
    const b = addRoomsBatch(createBuilding({ name: "S", width: 10, depth: 10, floorsCount: 1 }), 0,
      [{ id: "st", name: "Stair", type: "stair", x: 0, y: 0, width: 5, depth: 3 }]);
    const doc = buildGltf(b);
    const node = doc.nodes.find((n) => n.name === "st") as { children: number[]; mesh?: number };
    expect(node.mesh).toBeUndefined();
    expect(node.children.length).toBe(stairSteps({ x: 0, y: 0, width: 5, depth: 3 }, b.floorHeight).length);
  });
});
