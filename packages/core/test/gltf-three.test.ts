import { describe, expect, it } from "vitest";
import { Box3, Mesh, type Group } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { exportGltf, upsertFloor } from "../src/index.js";
import { building, room } from "./helpers.js";

// Three's FileLoader reports download progress with this browser-only class; outside a browser we supply a stand-in.
const g = globalThis as Record<string, unknown>;
if (typeof g.ProgressEvent === "undefined") {
  g.ProgressEvent = class ProgressEvent extends Event {
    constructor(type: string, public init: Record<string, unknown> = {}) { super(type); }
  };
}

/** The acceptance bar for the white model: the real Three.js loader must accept it. */
describe("glTF export loads in Three.js GLTFLoader", () => {
  it("parses into one mesh per room, placed Y-up in metres", async () => {
    let b = building([room("lobby", 0, 0, 8, 6, { type: "lobby" }), room("office", 8, 0, 6, 5)], 2);
    b = upsertFloor(b, { level: 0, name: "G", height: 4 });
    const scene = await new Promise<Group>((resolve, reject) =>
      new GLTFLoader().parse(exportGltf(b), "", (g) => resolve(g.scene), (e) => reject(e)));
    const meshes: Mesh[] = [];
    scene.traverse((o) => { if ((o as Mesh).isMesh) meshes.push(o as Mesh); });
    expect(meshes).toHaveLength(2);
    scene.updateMatrixWorld(true);
    const box = new Box3().setFromObject(scene);
    const r = (n: number) => Math.round(n * 1e4) / 1e4;
    // X = plan X (0..14), Y = up (0..4, the ground storey), Z = -plan Y (-6..0)
    expect([r(box.min.x), r(box.min.y), r(box.min.z)]).toEqual([0, 0, -6]);
    expect([r(box.max.x), r(box.max.y), r(box.max.z)]).toEqual([14, 4, 0]);
  });
});
