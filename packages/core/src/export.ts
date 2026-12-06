/**
 * Exports: building JSON and a minimal self-contained glTF 2.0 (JSON .gltf, geometry
 * embedded as a base64 data URI, no binary side files and no heavy dependencies).
 *
 * glTF is Y-up, so plan coordinates are mapped as: gltf.x = X (east), gltf.y = elevation,
 * gltf.z = -Y (north points to -Z). Every room is one box node; all boxes share a single
 * unit-cube geometry and differ only by node translation/scale and material.
 */
import { ROOM_TYPES, type Building, type RoomType } from "./schema.js";

export function exportBuildingJson(building: Building): string {
  return JSON.stringify(building, null, 2);
}

/**
 * Elevation (m) of the bottom of each floor. Level 0 always sits at 0; floors above stack
 * upward and basements downward, each using its own height (levels that are missing
 * between two floors count as one default storey).
 */
export function floorElevations(building: Building): Map<number, number> {
  const heights = new Map<number, number>();
  for (const f of building.floors) if (!heights.has(f.level)) heights.set(f.level, f.height ?? building.floorHeight);
  const h = (level: number) => heights.get(level) ?? building.floorHeight;
  const out = new Map<number, number>();
  for (const level of [...heights.keys()].sort((x, y) => x - y)) {
    let z = 0;
    if (level >= 0) for (let l = 0; l < level; l++) z += h(l);
    else for (let l = level; l < 0; l++) z -= h(l);
    out.set(level, Math.round(z * 1e6) / 1e6);
  }
  return out;
}

/** Low-saturation white-model colours per room type (linear RGB). */
export const ROOM_COLORS: Record<RoomType, [number, number, number]> = {
  lobby: [0.93, 0.9, 0.84], office: [0.88, 0.9, 0.93], meeting: [0.86, 0.91, 0.88],
  corridor: [0.92, 0.92, 0.92], atrium: [0.95, 0.93, 0.87], studio: [0.9, 0.87, 0.92],
  restroom: [0.85, 0.9, 0.92], utility: [0.84, 0.84, 0.84], courtyard: [0.86, 0.92, 0.84],
  other: [0.9, 0.9, 0.9],
};

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** Base64 without Buffer/btoa so this file runs unchanged in browsers, Node and Bun. */
export function base64Encode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] as number, b = bytes[i + 1], c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!
      + (b === undefined ? "=" : B64[(n >> 6) & 63]!) + (c === undefined ? "=" : B64[n & 63]!);
  }
  return out;
}

/** Unit cube centred on the origin: 24 vertices (4 per face, flat normals), 36 indices. */
function unitCube(): { positions: number[]; normals: number[]; indices: number[] } {
  const faces: { n: [number, number, number]; u: [number, number, number]; v: [number, number, number] }[] = [
    { n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] }, { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
    { n: [0, 1, 0], u: [0, 0, 1], v: [1, 0, 0] }, { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
    { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] }, { n: [0, 0, -1], u: [0, 1, 0], v: [1, 0, 0] },
  ];
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  faces.forEach((f, k) => {
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      for (let i = 0; i < 3; i++) positions.push(0.5 * ((f.n[i] as number) + su * (f.u[i] as number) + sv * (f.v[i] as number)));
      normals.push(...f.n);
    }
    const o = k * 4;
    indices.push(o, o + 1, o + 2, o, o + 2, o + 3); // counter-clockwise seen from outside (u x v = n)
  });
  return { positions, normals, indices };
}

export interface GltfDocument {
  asset: { version: "2.0"; generator: string };
  scene: number;
  scenes: { name: string; nodes: number[] }[];
  nodes: Record<string, unknown>[];
  meshes: Record<string, unknown>[];
  materials: Record<string, unknown>[];
  accessors: Record<string, unknown>[];
  bufferViews: Record<string, unknown>[];
  buffers: { byteLength: number; uri: string }[];
  extras?: Record<string, unknown>;
}

/** Build the glTF document. Rooms with a non-positive size cannot be drawn and are listed in extras.skippedRoomIds. */
export function buildGltf(building: Building): GltfDocument {
  const cube = unitCube();
  const posBytes = cube.positions.length * 4, norBytes = cube.normals.length * 4, idxBytes = cube.indices.length * 2;
  const bytes = new Uint8Array(posBytes + norBytes + idxBytes);
  const view = new DataView(bytes.buffer);
  cube.positions.forEach((v, i) => view.setFloat32(i * 4, v, true));
  cube.normals.forEach((v, i) => view.setFloat32(posBytes + i * 4, v, true));
  cube.indices.forEach((v, i) => view.setUint16(posBytes + norBytes + i * 2, v, true));

  const materials = ROOM_TYPES.map((t) => ({
    name: `room-${t}`,
    pbrMetallicRoughness: { baseColorFactor: [...ROOM_COLORS[t], 1], metallicFactor: 0, roughnessFactor: 0.9 },
  }));
  const meshes = ROOM_TYPES.map((t, i) => ({
    name: `box-${t}`,
    primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: i, mode: 4 }],
  }));

  const nodes: Record<string, unknown>[] = [{ name: building.name, children: [] as number[] }];
  const rootChildren = (nodes[0] as { children: number[] }).children;
  const elev = floorElevations(building);
  const skipped: string[] = [];
  for (const f of [...building.floors].sort((a, b) => a.level - b.level)) {
    const h = f.height ?? building.floorHeight;
    const base = elev.get(f.level) ?? 0;
    const floorNode = { name: `floor-${f.level}`, children: [] as number[], extras: { level: f.level, name: f.name, elevation: base, height: h } };
    rootChildren.push(nodes.length);
    nodes.push(floorNode);
    for (const rm of f.rooms) {
      if (!(rm.width > 0 && rm.depth > 0)) { skipped.push(rm.id); continue; }
      floorNode.children.push(nodes.length);
      nodes.push({
        name: rm.id,
        mesh: ROOM_TYPES.indexOf(rm.type),
        translation: [rm.x + rm.width / 2, base + h / 2, -(rm.y + rm.depth / 2)],
        scale: [rm.width, h, rm.depth],
        extras: { roomId: rm.id, roomName: rm.name, type: rm.type, floorLevel: f.level, x: rm.x, y: rm.y, width: rm.width, depth: rm.depth },
      });
    }
    if (!floorNode.children.length) delete (floorNode as { children?: number[] }).children;
  }
  if (!rootChildren.length) delete (nodes[0] as { children?: number[] }).children;

  return {
    asset: { version: "2.0", generator: "arch-agent-studio core" },
    scene: 0,
    scenes: [{ name: building.name, nodes: [0] }],
    nodes, meshes, materials,
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: "VEC3", min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5126, count: 24, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: 36, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes, byteLength: norBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes + norBytes, byteLength: idxBytes, target: 34963 },
    ],
    buffers: [{ byteLength: bytes.length, uri: `data:application/octet-stream;base64,${base64Encode(bytes)}` }],
    extras: {
      buildingId: building.id, units: "metres",
      axes: "x = plan X (east), y = up, z = -plan Y (north is -z)",
      ...(skipped.length ? { skippedRoomIds: skipped } : {}),
    },
  };
}

export function exportGltf(building: Building): string {
  return JSON.stringify(buildGltf(building), null, 2);
}
