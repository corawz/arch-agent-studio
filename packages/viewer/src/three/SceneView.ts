/**
 * The Three.js side: draws a SceneModel either as a detailed architectural maquette ("studio")
 * or as clean engineering massing blocks ("blocks").
 * Owns the renderer, camera, controls, and procedural textures. Read-only unless the opt-in edit mode
 * is switched on (setEditMode): then the selected room can be dragged and resized, and the result is
 * handed back through a callback. The view itself never changes the model.
 */
import * as THREE from "three";
import { stairSteps } from "@arch-agent-studio/core";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { FurnitureName, SurfaceName, TerraceName } from "./furnitureAssets.js";
import { gridCellFor, type OpeningMark, type RoomBox, type SceneModel, type Vec3 } from "../model/sceneModel.js";
import {
  beginEdit3d, DEFAULT_EDIT3D_GRID, edit3dPatch, editPlaneY, handleScenePositions, metresPerPixels, outlineScenePoints,
  previewEdit3d, rayToPlan, rectOf, snapOptionsFor, type Edit3dDrag, type RoomGeometryPatch,
} from "../model/edit3d.js";
import type { PlanPoint, PlanRect as EditRect } from "../model/floorplan2d.js";
import { computeSunState } from "../model/sunlight.js";
import {
  applySeedsToUniforms,
  computeRevealSeeds,
  createGoldRevealState,
  createGoldRevealUniforms,
  DEFAULT_GOLD_REVEAL_CONFIG,
  stepGoldRevealState,
  syncGoldRevealUniforms,
  withGoldReveal,
  type GoldRevealBounds,
  type GoldRevealConfig,
  type GoldRevealMode,
  type GoldRevealPhase,
  type GoldRevealSeed,
  type GoldRevealState,
  type GoldRevealUniforms,
} from "./goldReveal.js";

export type RenderStyle = "studio" | "blocks";

export interface SceneViewCallbacks {
  onPick(roomKey: string | null): void;
  onHover(roomKey: string | null, clientX: number, clientY: number): void;
  onRevealStateChange?(phase: GoldRevealPhase): void;
  onSceneReady?(ready: boolean): void;
  /** Edit mode only: a drag on the selected room was released and changed it. Called once per drag. */
  onCommitRoomPatch?(floorLevel: number, roomId: string, patch: RoomGeometryPatch): void;
  /** Edit mode only: the rectangle the room would get if released now; null when no drag is in progress. */
  onEditPreview?(rect: EditRect | null): void;
}

/** Opt-in direct editing of the selected room in the 3D view. Off by default. */
export interface EditModeOptions {
  enabled: boolean;
  /** Grid step in metres; 0 turns snapping off. Default 0.25. */
  grid?: number;
}

/** Pick radius of an edit handle on screen, in pixels (finger-sized). */
const EDIT_PICK_PX = 16;
const EDIT_COLOR = 0x1f4f8f;

export interface ArchGoldRevealDebugHandle {
  config: GoldRevealConfig;
  replay(mode?: GoldRevealMode): void;
  exportBlenderScene?(): Promise<unknown>;
}

declare global {
  interface Window {
    __archGoldReveal?: ArchGoldRevealDebugHandle;
  }
}

const COLORS = {
  background: 0xf1efea,
  studioFog: 0xebe5db,
  edge: 0x77736b,
  edgeSoft: 0x9b958b,
  edgeSelected: 0x1f4f8f,
  error: 0xe5484d,
  errorEdge: 0xb4232a,
  grid: 0xd9d5cc,
  gridMajor: 0xc4bfb4,
  footprint: 0x9a958a,
  door: 0x8c7355,
  window: 0x8fb9d6,
  // Studio maquette palette
  stoneDeck: 0xece7de,
  stoneSill: 0xddd2bf, // warm limestone: a shade below the cream plaster so sills / lintels read (round 9)
  plinthWood: 0xcfb790,
  slabConcrete: 0xefeae0,
  slabEdge: 0xb6afa3,
  parapetWall: 0xf4f0e8,
  roofDeck: 0xdad5ca,
  frameBronze: 0x3d3833, // dark warm umber: slim dark frames read crisply against cream plaster (round 7)
  glassTint: 0x6288a7,
  glassEmissive: 0x22384d,
  timberDoor: 0x9c7651,
  brassHandle: 0xd7b56d,
  courtyardStone: 0xdfd8cb,
  courtyardWall: 0xf0ebe2,
  atriumGlass: 0xd4e7f5,
  trunkWood: 0x7c6048,
  // M4 architectural-office maquette palette
  ivoryWash: 0xf5f1e8,
  wallLine: 0x8a847a,
  sectionCut: 0x4b4743,
  glassClear: 0xd3e2e8,
  interiorFloor: 0xf1e6d2,
  interiorGlow: 0xffe4b8,
  limewoodDeck: 0xe9dcc4,
  walnutBase: 0x6a4a33,
  walnutLip: 0x7d5a3f,
  furnitureWood: 0xd6bf98,
  furnitureIvory: 0xe9e3d8,
  rug: 0xc9b89c,
  furnitureGrey: 0xb9b2a6,
};

/** Warm cream plaster for the diorama look (round 7): sunlit wall colour of the reference houses. */
const CREAM = new THREE.Color(0xfbf2e0);
/** Hollow-shell wall thickness in studio mode (metres). */
const WALL_T = 0.12;
/** Cobbled entrance forecourt: width along the façade × depth out from it (metres). */
const PLAZA_W = 4.2;
const PLAZA_D = 2.4;
const FOV = 38;
const VIEW_DIR = new THREE.Vector3(0.9, 0.75, 1).normalize();
const TAP_SLOP_PX = 6;

interface PlanRect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

interface BoundaryEdge {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

interface RectUnion {
  rects: PlanRect[];
  edges: BoundaryEdge[];
}

interface StudioPalette {
  frameMat: THREE.MeshStandardMaterial;
  glassMat: THREE.MeshStandardMaterial;
  sillMat: THREE.MeshStandardMaterial;
  woodDoorMat: THREE.MeshStandardMaterial;
  brassMat: THREE.MeshStandardMaterial;
  slabMat: THREE.MeshStandardMaterial;
  slabEdgeMat: THREE.LineBasicMaterial;
  parapetMat: THREE.MeshStandardMaterial;
  parapetLineMat: THREE.LineBasicMaterial;
  roofDeckMat: THREE.MeshStandardMaterial;
  softEdgeMat: THREE.LineBasicMaterial;
  selectedEdgeMat: THREE.LineBasicMaterial;
  atriumFrameMat: THREE.LineBasicMaterial;
  trunkMat: THREE.MeshStandardMaterial;
  blossomMats: THREE.MeshStandardMaterial[];
  foliageMats: THREE.MeshStandardMaterial[];
  pickMat: THREE.MeshBasicMaterial;
  sectionCutMat: THREE.MeshStandardMaterial;
  interiorFloorMat: THREE.MeshStandardMaterial;
  /** Real parquet / tiled floors once the Poly Haven textures are in; null until then. */
  parquetFloorMat: THREE.MeshStandardMaterial | null;
  stoneFloorMat: THREE.MeshStandardMaterial | null;
  smallTileFloorMat: THREE.MeshStandardMaterial | null;
  /** Exterior: stone base course on the ground-floor façade, lawn on the deck, cobbled entrance plaza (null until loaded). */
  stoneBaseMat: THREE.MeshStandardMaterial | null;
  lawnMat: THREE.MeshStandardMaterial | null;
  plazaMat: THREE.MeshStandardMaterial | null;
  /** Round 11: gravel drip strip along the ground-floor façade, stone quoins on the outside corners (null until loaded). */
  gravelMat: THREE.MeshStandardMaterial | null;
  quoinMat: THREE.MeshStandardMaterial | null;
  /** Dark stone coping capping the roof parapet. */
  copingMat: THREE.MeshStandardMaterial;
  /** Pitched-roof skins (terracotta / slate blue / charcoal) and their darker eave trims, same order. */
  roofMats: THREE.MeshStandardMaterial[];
  roofTrimMats: THREE.MeshStandardMaterial[];
  soffitMat: THREE.MeshStandardMaterial;
  shrubMats: THREE.MeshStandardMaterial[];
  /** Flower heads for the bed clumps along the façade (round 7). */
  flowerMats: THREE.MeshStandardMaterial[];
  furnWoodMat: THREE.MeshStandardMaterial;
  furnIvoryMat: THREE.MeshStandardMaterial;
  furnGreyMat: THREE.MeshStandardMaterial;
  deckMat: THREE.MeshStandardMaterial;
  walnutMat: THREE.MeshStandardMaterial;
  walnutLipMat: THREE.MeshStandardMaterial;
  contactShadowMat: THREE.MeshBasicMaterial;
  rugMat: THREE.MeshStandardMaterial;
  edgeShadowMat: THREE.MeshBasicMaterial;
  courtyardWallMat: THREE.MeshStandardMaterial;
  errorOpeningMat: THREE.MeshStandardMaterial;
  errorEdgeMat: THREE.LineBasicMaterial;
}

/** Generate subtle deterministic pseudo-random grain without external textures. */
function makeGrainTexture(size: number, draw: (ctx: CanvasRenderingContext2D, s: number) => void): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSkyTexture(): THREE.CanvasTexture | null {
  return makeGrainTexture(256, (ctx, s) => {
    const grad = ctx.createLinearGradient(0, 0, 0, s);
    grad.addColorStop(0, "#dde6f0");
    grad.addColorStop(0.48, "#efeae1");
    grad.addColorStop(1, "#e7dfd2");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, s, s);
  });
}

function createPlasterTexture(): THREE.CanvasTexture | null {
  const tex = makeGrainTexture(128, (ctx, s) => {
    ctx.fillStyle = "#faf9f6";
    ctx.fillRect(0, 0, s, s);
    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 1400; i++) {
      const x = Math.floor(rand() * s);
      const y = Math.floor(rand() * s);
      const v = Math.floor(236 + rand() * 18);
      ctx.fillStyle = `rgb(${v},${v - 1},${v - 3})`;
      ctx.fillRect(x, y, rand() > 0.7 ? 2 : 1, 1);
    }
  });
  if (tex) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  }
  return tex;
}

/** Map `mat.map` in world space instead of the (scaled) unit-box UVs: each face takes the two world axes it
 *  spans, so a 0.5 m wall and a 12 m wall show the same texture density. `map.repeat` = tiles per metre.
 *  Works for plain meshes and InstancedMesh (instanceMatrix folded in). */
function useWorldUv(mat: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace("#include <project_vertex>", `#include <project_vertex>
#ifdef USE_MAP
#ifdef USE_INSTANCING
  vec3 wpWorldUv = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
  vec3 anWorldUv = abs(normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal));
#else
  vec3 wpWorldUv = (modelMatrix * vec4(transformed, 1.0)).xyz;
  vec3 anWorldUv = abs(normalize(mat3(modelMatrix) * objectNormal));
#endif
  vec2 uvWorld = anWorldUv.y > max(anWorldUv.x, anWorldUv.z) ? wpWorldUv.xz
    : (anWorldUv.x > anWorldUv.z ? wpWorldUv.zy : wpWorldUv.xy);
  vMapUv = (mapTransform * vec3(uvWorld, 1.0)).xy;
#ifdef USE_NORMALMAP
  vNormalMapUv = (normalMapTransform * vec3(uvWorld, 1.0)).xy;
#endif
#endif`);
  };
  mat.userData.worldUv = true;
  mat.customProgramCacheKey = () => "world-uv";
  return mat;
}

function createWoodTexture(): THREE.CanvasTexture | null {
  const tex = makeGrainTexture(128, (ctx, s) => {
    ctx.fillStyle = "#f2eadc";
    ctx.fillRect(0, 0, s, s);
    let seed = 4242;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let x = 0; x < s; x += 2) {
      const v = Math.floor(228 + rand() * 20);
      ctx.fillStyle = `rgba(${v}, ${v - 8}, ${v - 20}, 0.55)`;
      ctx.fillRect(x, 0, 1 + Math.floor(rand() * 2), s);
    }
  });
  if (tex) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  }
  return tex;
}

/** Soft radial contact shadow painted under the display base (no external texture). */
function createContactShadowTexture(): THREE.CanvasTexture | null {
  return makeGrainTexture(128, (ctx, s) => {
    const g = ctx.createRadialGradient(s / 2, s / 2, s * 0.18, s / 2, s / 2, s / 2);
    g.addColorStop(0, "rgba(60,48,36,0.42)");
    g.addColorStop(0.55, "rgba(60,48,36,0.18)");
    g.addColorStop(1, "rgba(60,48,36,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
  });
}

/** Linear "ambient occlusion" falloff painted on a strip: dark along the canvas top edge (local -Z of unitFlat),
 *  clear at the bottom. Laid along walls on the floor it fakes the soft darkening in room corners without any
 *  post-processing, so it costs the same on phones as on desktops. */
function createEdgeShadowTexture(): THREE.CanvasTexture | null {
  return makeGrainTexture(64, (ctx, s) => {
    const g = ctx.createLinearGradient(0, 0, 0, s);
    g.addColorStop(0, "rgba(52,42,32,0.34)");
    g.addColorStop(0.3, "rgba(52,42,32,0.13)");
    g.addColorStop(0.7, "rgba(52,42,32,0.03)");
    g.addColorStop(1, "rgba(52,42,32,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
  });
}

/**
 * Cover the union of `inputs` with a few large (possibly overlapping) rectangles, so each can carry
 * its own hip roof. Equal-pitch hip roofs that overlap intersect into proper valleys, so the union of
 * their solids reads as one roof over L/T/U shapes.
 */
function coverPlanRects(inputs: PlanRect[]): PlanRect[] {
  const xs = Array.from(new Set(inputs.flatMap((r) => [r.x0, r.x1]))).sort((a, b) => a - b);
  const zs = Array.from(new Set(inputs.flatMap((r) => [r.z0, r.z1]))).sort((a, b) => a - b);
  const nx = xs.length - 1;
  const nz = zs.length - 1;
  if (nx <= 0 || nz <= 0) return [];
  const occ = (ix: number, iz: number) => {
    const mx = (xs[ix]! + xs[ix + 1]!) / 2;
    const mz = (zs[iz]! + zs[iz + 1]!) / 2;
    return inputs.some((r) => mx >= r.x0 && mx <= r.x1 && mz >= r.z0 && mz <= r.z1);
  };
  const filled: boolean[][] = Array.from({ length: nx }, (_, ix) => Array.from({ length: nz }, (_, iz) => occ(ix, iz)));
  const covered: boolean[][] = Array.from({ length: nx }, () => Array(nz).fill(false) as boolean[]);
  const full = (i0: number, i1: number, j0: number, j1: number) => {
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) if (!filled[i]![j]) return false;
    return true;
  };
  const out: PlanRect[] = [];
  for (let sx = 0; sx < nx; sx++) {
    for (let sz = 0; sz < nz; sz++) {
      if (!filled[sx]![sz] || covered[sx]![sz]) continue;
      let best = { i0: sx, i1: sx, j0: sz, j1: sz, a: -1 };
      for (let i0 = sx; i0 >= 0 && filled[i0]![sz]; i0--) {
        for (let i1 = sx; i1 < nx && filled[i1]![sz]; i1++) {
          let j0 = sz;
          while (j0 > 0 && full(i0, i1, j0 - 1, j0 - 1)) j0--;
          let j1 = sz;
          while (j1 < nz - 1 && full(i0, i1, j1 + 1, j1 + 1)) j1++;
          if (!full(i0, i1, j0, j1)) continue;
          const a = (xs[i1 + 1]! - xs[i0]!) * (zs[j1 + 1]! - zs[j0]!);
          if (a > best.a) best = { i0, i1, j0, j1, a };
        }
      }
      for (let i = best.i0; i <= best.i1; i++) for (let j = best.j0; j <= best.j1; j++) covered[i]![j] = true;
      out.push({ x0: xs[best.i0]!, x1: xs[best.i1 + 1]!, z0: zs[best.j0]!, z1: zs[best.j1 + 1]! });
    }
  }
  return out;
}

/** Hip roof surface over a W x D rectangle centred at the origin, eaves at y=0, faces pointing up. */
function hipRoofGeometry(W: number, D: number, h: number): THREE.BufferGeometry {
  const swap = D > W;
  const L = swap ? D : W;
  const S = swap ? W : D;
  const r = (L - S) / 2;
  const P = (x: number, y: number, z: number): [number, number, number] => (swap ? [z, y, x] : [x, y, z]);
  const A = P(-L / 2, 0, -S / 2), B = P(L / 2, 0, -S / 2), C = P(L / 2, 0, S / 2), E = P(-L / 2, 0, S / 2);
  const R1 = P(-r, h, 0), R2 = P(r, h, 0);
  const pos: number[] = [];
  const tri = (a: number[], b: number[], c: number[]) => {
    const ux = b[0]! - a[0]!, uz = b[2]! - a[2]!, vx = c[0]! - a[0]!, vz = c[2]! - a[2]!;
    const ny = uz * vx - ux * vz; // y of (b-a) x (c-a)
    if (ny >= 0) pos.push(...a, ...b, ...c);
    else pos.push(...a, ...c, ...b);
  };
  tri(A, B, R2); tri(A, R2, R1);
  tri(C, E, R1); tri(C, R1, R2);
  tri(B, C, R2);
  tri(E, A, R1);
  // Per-face UVs in metres: u runs along the eave, v runs down the slope (true slope length), so tile rows
  // follow each face's fall line whatever its orientation.
  const uv: number[] = [];
  for (let i = 0; i < pos.length; i += 9) {
    const a = new THREE.Vector3(pos[i]!, pos[i + 1]!, pos[i + 2]!);
    const n = new THREE.Vector3(pos[i + 3]!, pos[i + 4]!, pos[i + 5]!).sub(a)
      .cross(new THREE.Vector3(pos[i + 6]!, pos[i + 7]!, pos[i + 8]!).sub(a)).normalize();
    const dx = n.x, dz = n.z;
    const hl = Math.hypot(dx, dz) || 1;
    const slope = 1 / Math.max(Math.abs(n.y), 0.2);
    for (let k = 0; k < 3; k++) {
      const x = pos[i + k * 3]!, z = pos[i + k * 3 + 2]!;
      uv.push((-dz * x + dx * z) / hl, ((dx * x + dz * z) / hl) * slope);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

/**
 * Compute disjoint XZ rectangles and exterior boundary edges from a list of input rectangles.
 * Disjoint decomposition prevents coplanar z-fighting between floor slabs / roof parapets
 * while keeping courtyards open to the sky.
 */
function unionPlanRects(inputs: PlanRect[]): RectUnion {
  if (!inputs.length) return { rects: [], edges: [] };
  const xs = Array.from(new Set(inputs.flatMap((r) => [r.x0, r.x1]))).sort((a, b) => a - b);
  const zs = Array.from(new Set(inputs.flatMap((r) => [r.z0, r.z1]))).sort((a, b) => a - b);
  const nx = xs.length - 1;
  const nz = zs.length - 1;
  if (nx <= 0 || nz <= 0) return { rects: [], edges: [] };

  const occ: boolean[][] = Array.from({ length: nx }, () => Array(nz).fill(false) as boolean[]);
  for (let ix = 0; ix < nx; ix++) {
    const mx = (xs[ix]! + xs[ix + 1]!) / 2;
    for (let iz = 0; iz < nz; iz++) {
      const mz = (zs[iz]! + zs[iz + 1]!) / 2;
      for (const r of inputs) {
        if (mx >= r.x0 && mx <= r.x1 && mz >= r.z0 && mz <= r.z1) {
          occ[ix]![iz] = true;
          break;
        }
      }
    }
  }

  // Merge adjacent occupied cells greedily into disjoint rectangles.
  const visited: boolean[][] = Array.from({ length: nx }, () => Array(nz).fill(false) as boolean[]);
  const rects: PlanRect[] = [];
  for (let ix = 0; ix < nx; ix++) {
    for (let iz = 0; iz < nz; iz++) {
      if (!occ[ix]![iz] || visited[ix]![iz]) continue;
      let endZ = iz;
      while (endZ + 1 < nz && occ[ix]![endZ + 1] && !visited[ix]![endZ + 1]) endZ++;
      let endX = ix;
      outer: while (endX + 1 < nx) {
        for (let k = iz; k <= endZ; k++) {
          if (!occ[endX + 1]![k] || visited[endX + 1]![k]) break outer;
        }
        endX++;
      }
      for (let rx = ix; rx <= endX; rx++) {
        for (let rz = iz; rz <= endZ; rz++) visited[rx]![rz] = true;
      }
      rects.push({ x0: xs[ix]!, x1: xs[endX + 1]!, z0: zs[iz]!, z1: zs[endZ + 1]! });
    }
  }

  // Exterior boundary edges (between occupied cell and empty/outside cell).
  const edges: BoundaryEdge[] = [];
  for (let ix = 0; ix < nx; ix++) {
    for (let iz = 0; iz < nz; iz++) {
      if (!occ[ix]![iz]) continue;
      const x0 = xs[ix]!, x1 = xs[ix + 1]!, z0 = zs[iz]!, z1 = zs[iz + 1]!;
      if (ix === 0 || !occ[ix - 1]![iz]) edges.push({ x0, x1: x0, z0, z1 });
      if (ix === nx - 1 || !occ[ix + 1]![iz]) edges.push({ x0: x1, x1, z0, z1 });
      if (iz === 0 || !occ[ix]![iz - 1]) edges.push({ x0, x1, z0, z1: z0 });
      if (iz === nz - 1 || !occ[ix]![iz + 1]) edges.push({ x0, x1, z0: z1, z1 });
    }
  }
  return { rects, edges };
}

type ModelAsset = { parts: { geo: THREE.BufferGeometry; mat: THREE.Material }[]; size: [number, number, number] };

export class SceneView {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 5000);
  private readonly controls: OrbitControls;
  private readonly content = new THREE.Group();
  private readonly hemi = new THREE.HemisphereLight(0xf6f9ff, 0xd8cec0, 0.95);
  private readonly sun = new THREE.DirectionalLight(0xfff4e0, 2.05);
  private readonly fillLight = new THREE.DirectionalLight(0xd9e8ff, 0.55);

  private readonly unitBox = new THREE.BoxGeometry(1, 1, 1);
  private readonly unitEdges = new THREE.EdgesGeometry(this.unitBox);
  private readonly unitCylinder = new THREE.CylinderGeometry(0.45, 0.62, 1, 10);
  private readonly unitFoliage = new THREE.IcosahedronGeometry(0.5, 1);
  private readonly unitDisc = new THREE.CylinderGeometry(0.5, 0.5, 1, 20);
  /** Horizontal 1×1 quad (already lying in XZ, UV v=1 at -Z); used for painted floor shadows. */
  private readonly unitFlat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

  private readonly skyTex: THREE.CanvasTexture | null;
  private readonly plasterTex: THREE.CanvasTexture | null;
  private readonly woodTex: THREE.CanvasTexture | null;
  private readonly contactTex: THREE.CanvasTexture | null;
  private readonly edgeTex: THREE.CanvasTexture | null;

  private readonly raycaster = new THREE.Raycaster();
  private readonly resizeObserver: ResizeObserver | null;
  private readonly reducedMotion: boolean;

  private style: RenderStyle = "studio";
  /** X-ray (free build): see-through walls and upper slabs, roof off. False = the normal rendering, untouched. */
  private transparentWalls = false;
  private xrayEdgeMat: THREE.LineBasicMaterial | null = null;
  private xraySlabMat: THREE.MeshStandardMaterial | null = null;
  /** Real procedural trees (ez-tree), generated once on first studio render and cloned per placement. */
  private treeProtos: THREE.Object3D[] | null = null;
  /** Ground-floor exterior doors found while building openings; used to lay paths and place scale figures. */
  private entrances: { x: number; z: number; nx: number; nz: number }[] = [];
  /** Studio roof look: hip roofs (default) or the flat parapet roof. Visual only. */
  roofStyle: "pitched" | "flat" = "pitched";
  /** Every ground-level door (perimeter or courtyard), so the stone base course leaves a gap for it. */
  private groundDoors: { x: number; z: number; half: number; alongX: boolean }[] = [];
  private treeLoad: Promise<void> | null = null;
  private treeProtosReady = false;
  /** Real furniture shapes (Poly Haven, CC0, geometry only), lazy-loaded once; each normalised to the unit
   *  box (-0.5..0.5) with its native size in metres kept in `userData.size`. Empty until loaded. */
  /** Loaded CC0 models: per-material parts normalised together to a unit box; `size` = native size in metres. */
  private furn: Partial<Record<FurnitureName, ModelAsset>> = {};
  private figures: ModelAsset[] = [];
  /** Kenney Nature Kit flowers / bushes for the façade beds (round 9); empty until loaded. */
  private flowers: ModelAsset[] = [];
  private bushes: ModelAsset[] = [];
  /** Poly Haven outdoor table+chairs set and planter box for courtyard decks / balconies (round 10). */
  private terrace: Partial<Record<TerraceName, ModelAsset>> = {};
  private furnLoad: Promise<void> | null = null;
  /** Wall plaster + floor textures (Poly Haven, CC0), loaded with the furniture. */
  private surfTex: Partial<Record<SurfaceName, THREE.Texture>> = {};
  private pickables: THREE.Mesh[] = [];
  /** Fill material and resting colour per room, so hover can tint one room without rebuilding the scene. */
  private fills = new Map<string, { material: THREE.MeshStandardMaterial; base: THREE.Color; error: boolean }>();
  private pulsing: { fill: THREE.MeshStandardMaterial; halo: THREE.LineBasicMaterial }[] = [];
  private transientMats: THREE.Material[] = [];
  private model: SceneModel | null = null;
  private frameKey = "";
  private selectedKey: string | null = null;
  private hoveredKey: string | null = null;
  private dirty = true;
  /** Sunlight study hour, or null for the default lighting. */
  private sunHour: number | null = null;
  private lastPulse = 0;
  private raf = 0;
  private disposed = false;
  private down: { x: number; y: number; id: number } | null = null;
  private pointers = new Set<number>();
  /** Shared gold-dewdrop reveal configuration, uniforms, and pure state machine. */
  private readonly revealConfig: GoldRevealConfig = { ...DEFAULT_GOLD_REVEAL_CONFIG };
  private readonly revealUniforms: GoldRevealUniforms = createGoldRevealUniforms(this.revealConfig);
  private revealState: GoldRevealState | null = null;
  private revealPhaseNotified: GoldRevealPhase = "idle";
  private revealSeeds: GoldRevealSeed[] = [
    [0, 0, 0, 0],
    [1e4, 1e4, 1e4, 9],
    [1e4, 1e4, 1e4, 9],
    [1e4, 1e4, 1e4, 9],
    [1e4, 1e4, 1e4, 9],
  ];
  private revealPlayed = false;
  private revealPendingStart = false;
  private cutsceneActive = false;
  private interactionLocked = false;

  // ---- opt-in edit mode: nothing below exists in the scene, and no listener is attached, while it is off
  private editEnabled = false;
  private editGrid = DEFAULT_EDIT3D_GRID;
  /** Handles, outline and drag preview of the selected room. Not part of `content`: it has its own lifetime. */
  private editLayer: THREE.Group | null = null;
  private editHandleGeo: THREE.SphereGeometry | null = null;
  private editDrag: { drag: Edit3dDrag; pointerId: number; box: RoomBox; planeY: number; preview: EditRect | null; downX: number; downY: number; moved: boolean } | null = null;
  /** Exact roof ridge peak & plinth bottom captured during studio rebuild (never skewed by tall trees). */
  private lastRoofPeakY: number | null = null;
  private lastPlinthMinY: number | null = null;
  /** Deferred ez-tree trigger so 3.9MB procedural tree generation never stalls reveal/cutscene frames. */
  private treesDeferred = false;
  /** Two-phase lazy asset loading status and progress (Stage 1: 13 textures; Stage 2: 27 GLBs). */
  private texturesReady = false;
  private furnReady = false;
  private furnLoadProgress = 0;
  private furnSafetyTimer: number | null = null;
  /** Lightweight golden dewdrop mesh + impact ripple ring mounted on scene (survives content rebuilds). */
  private readonly dewdropGroup = new THREE.Group();
  private readonly dewdropGeo: THREE.BufferGeometry;
  private readonly dewdropMat: THREE.MeshStandardMaterial;
  private readonly dewdropMesh: THREE.Mesh;
  private readonly rippleGeo: THREE.BufferGeometry;
  private readonly rippleMat: THREE.MeshBasicMaterial;
  private readonly rippleMesh: THREE.Mesh;
  private readonly debugHandle: ArchGoldRevealDebugHandle;
  private flight: { from: { pos: THREE.Vector3; target: THREE.Vector3 }; to: { pos: THREE.Vector3; target: THREE.Vector3 }; start: number; ms: number } | null = null;

  /** Throws if WebGL is not available; the caller shows a fallback. */
  constructor(private readonly container: HTMLElement, private readonly callbacks: SceneViewCallbacks) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.setClearColor(COLORS.background);

    this.skyTex = createSkyTexture();
    this.plasterTex = createPlasterTexture();
    this.woodTex = createWoodTexture();
    this.contactTex = createContactShadowTexture();
    this.edgeTex = createEdgeShadowTexture();

    const canvas = this.renderer.domElement;
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.touchAction = "none"; // gestures belong to the 3D view, not to page scrolling
    canvas.setAttribute("aria-label", "3D model of the building. Drag to rotate, pinch or scroll to zoom.");
    canvas.setAttribute("role", "img");
    container.appendChild(canvas);

    this.reducedMotion = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0003;
    this.sun.shadow.normalBias = 0.03;
    this.sun.shadow.radius = 4;
    this.scene.add(this.hemi, this.sun, this.sun.target, this.fillLight, this.fillLight.target, this.content);

    // Sculpted champagne-gold teardrop & subtle roof-impact ripple ring (no post-processing, zero idle cost)
    const dropPts: THREE.Vector2[] = [];
    const dropSegs = 12;
    for (let i = 0; i <= dropSegs; i++) {
      const t = i / dropSegs;
      const r = 0.30 * Math.sin(t * Math.PI) * Math.pow(1 - t * 0.62, 0.72);
      const y = (t - 0.35) * 0.68;
      dropPts.push(new THREE.Vector2(Math.max(0.001, r), y));
    }
    this.dewdropGeo = new THREE.LatheGeometry(dropPts, 18);
    this.dewdropMat = new THREE.MeshStandardMaterial({
      color: 0xffe999,
      metalness: 0.12,
      roughness: 0.1,
      emissive: 0xffe47a,
      emissiveIntensity: 0.92,
    });
    this.dewdropMesh = new THREE.Mesh(this.dewdropGeo, this.dewdropMat);
    this.dewdropMesh.castShadow = false;
    this.dewdropMesh.visible = false;

    this.rippleGeo = new THREE.RingGeometry(0.16, 0.25, 32);
    this.rippleGeo.rotateX(-Math.PI / 2);
    this.rippleMat = new THREE.MeshBasicMaterial({
      color: 0xfff7d6,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.rippleMesh = new THREE.Mesh(this.rippleGeo, this.rippleMat);
    this.rippleMesh.visible = false;
    this.dewdropGroup.add(this.dewdropMesh, this.rippleMesh);
    this.scene.add(this.dewdropGroup);

    this.debugHandle = {
      config: this.revealConfig,
      replay: (mode: GoldRevealMode = "normal") => this.replayGoldReveal(mode),
      exportBlenderScene: async () => {
        const { exportSceneForBlender } = await import("./exportSceneForBlender.js");
        const bounds = this.computeBuildingRevealBounds();
        const seeds = this.model ? computeRevealSeeds(this.model, bounds, this.revealConfig) : [];
        return exportSceneForBlender(this.content, {
          camera: {
            position: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
            target: [this.controls.target.x, this.controls.target.y, this.controls.target.z],
            fov: this.camera.fov,
            aspect: this.camera.aspect,
            near: this.camera.near,
            far: this.camera.far,
          },
          sun: {
            position: [this.sun.position.x, this.sun.position.y, this.sun.position.z],
            target: [this.sun.target.position.x, this.sun.target.position.y, this.sun.target.position.z],
            intensity: this.sun.intensity,
          },
          buildingBounds: bounds,
          seeds,
          viewport: {
            width: this.renderer.domElement.width,
            height: this.renderer.domElement.height,
          },
        });
      },
    };
    if (typeof window !== "undefined") {
      window.__archGoldReveal = this.debugHandle;
    }

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = !this.reducedMotion;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI * 0.495; // stay above the ground plane
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.controls.addEventListener("change", () => { this.dirty = true; });
    this.controls.addEventListener("start", () => { this.flight = null; });

    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerCancel);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    window.addEventListener("pointerup", this.onWindowPointerEnd);
    window.addEventListener("pointercancel", this.onWindowPointerEnd);

    this.resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => this.resize()) : null;
    this.resizeObserver?.observe(container);
    this.applyEnvironment();
    this.resize();
    this.loop();
  }

  setStyle(style: RenderStyle): void {
    if (style === this.style) return;
    this.style = style;
    if (style === "blocks") this.stopRevealVisuals();
    this.applyEnvironment();
    this.rebuild();
    this.maybeStartDeferredTrees();
  }

  /** Lock or unlock orbit/pan/zoom/picking (used during Genshin-style cutscene playback). */
  setInteractionLocked(locked: boolean): void {
    if (this.interactionLocked === locked) return;
    this.interactionLocked = locked;
    this.controls.enabled = !locked;
    if (locked) {
      this.endEditDrag(false);
      this.down = null;
      this.pointers.clear();
      this.setHovered(null);
      this.callbacks.onHover(null, 0, 0);
    } else {
      this.maybeStartDeferredTrees();
    }
    this.refreshEditLayer();
  }

  /** Inform the 3D engine whether a pre-rendered cutscene overlay is currently playing over the canvas. */
  setCutsceneActive(active: boolean, fallbackToLive = false): void {
    const changed = this.cutsceneActive !== active;
    this.cutsceneActive = active;
    if (active) {
      this.revealPlayed = true;
      this.stopRevealVisuals();
      return;
    }
    if (fallbackToLive && !this.furnReady && !this.reducedMotion && this.style === "studio" && this.model?.rooms.length) {
      this.revealPlayed = false;
      this.startAutoGoldReveal();
      return;
    }
    if (changed) {
      this.maybeStartDeferredTrees();
    }
  }

  /** Replay the golden dewdrop reveal on demand (normal / slow network demo / fast cache glint). */
  replayGoldReveal(mode: GoldRevealMode = "normal"): void {
    if (this.disposed || this.style !== "studio" || !this.model) return;
    const bounds = this.computeBuildingRevealBounds();
    this.revealSeeds = computeRevealSeeds(this.model, bounds, this.revealConfig);
    applySeedsToUniforms(this.revealUniforms, this.revealSeeds, bounds);
    this.revealPlayed = true;
    this.revealPendingStart = true;
    this.revealState = createGoldRevealState({
      mode,
      startTimeMs: performance.now(),
      config: this.revealConfig,
      reducedMotion: false,
      forceFullFlow: mode !== "fast",
    });
    this.updateRevealVisuals(this.revealState);
    this.notifyRevealPhase(this.revealState.phase);
    this.dirty = true;
  }

  /**
   * Switch direct editing of the selected room on or off. While on, the selected room shows resize
   * handles; dragging a handle or the room itself previews the change and, on release, reports it
   * once through `onCommitRoomPatch`. Dragging anywhere else still moves the camera.
   */
  setEditMode(options: EditModeOptions): void {
    if (this.disposed) return;
    const grid = options.grid ?? DEFAULT_EDIT3D_GRID;
    if (options.enabled === this.editEnabled && grid === this.editGrid) return;
    this.editGrid = grid;
    if (options.enabled !== this.editEnabled) {
      this.editEnabled = options.enabled;
      // Capture phase on the container: decides before OrbitControls (on the canvas) sees the press.
      const canvas = this.renderer.domElement;
      if (options.enabled) {
        this.container.addEventListener("pointerdown", this.onEditPointerDown, true);
        canvas.addEventListener("lostpointercapture", this.onEditPointerLost);
        window.addEventListener("blur", this.onEditBlur);
      } else {
        this.removeEditListeners();
        this.endEditDrag(false);
      }
    }
    this.refreshEditLayer();
    if (!this.editEnabled) {
      this.editHandleGeo?.dispose();
      this.editHandleGeo = null;
    }
  }

  setAriaLabel(label: string): void {
    this.renderer.domElement.setAttribute("aria-label", label);
  }

  setModel(model: SceneModel | null, selectedKey: string | null): void {
    const key = model ? [model.footprint.width, model.footprint.depth, model.floors.filter((f) => f.visible).map((f) => `${f.level}@${f.elevation.toFixed(2)}`).join(",")].join("|") : "";
    const shapeChanged = key !== this.frameKey;
    this.endEditDrag(false); // the model changed under the drag
    this.model = model;
    this.selectedKey = selectedKey;
    if (!model) {
      this.stopRevealVisuals();
    }
    this.rebuild();
    if (model && shapeChanged && this.isRevealActive()) {
      const bounds = this.computeBuildingRevealBounds();
      this.revealSeeds = computeRevealSeeds(model, bounds, this.revealConfig);
      applySeedsToUniforms(this.revealUniforms, this.revealSeeds, bounds);
    }
    // Re-frame when the overall shape of what is shown changes, not on every edit, so the user keeps their angle.
    if (shapeChanged) {
      const first = this.frameKey === "";
      this.frameKey = key;
      if (model) this.flyTo(model.center, model.radius, first);
    }
  }

  setSelected(selectedKey: string | null): void {
    if (selectedKey === this.selectedKey) return;
    this.endEditDrag(false);
    this.selectedKey = selectedKey;
    this.rebuild();
  }

  resetCamera(): void {
    if (this.model) this.flyTo(this.model.center, this.model.radius, false, true);
  }

  /** Move the camera to look at a region, keeping the current viewing direction. */
  focus(center: Vec3, radius: number): void {
    this.flyTo(center, Math.max(radius * 1.6, 4), false);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    if (this.furnSafetyTimer !== null) {
      window.clearTimeout(this.furnSafetyTimer);
      this.furnSafetyTimer = null;
    }
    if (typeof window !== "undefined" && window.__archGoldReveal === this.debugHandle) {
      delete window.__archGoldReveal;
    }
    this.resizeObserver?.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("pointerdown", this.onPointerDown);
    canvas.removeEventListener("pointerup", this.onPointerUp);
    canvas.removeEventListener("pointercancel", this.onPointerCancel);
    canvas.removeEventListener("pointermove", this.onPointerMove);
    canvas.removeEventListener("pointerleave", this.onPointerLeave);
    window.removeEventListener("pointerup", this.onWindowPointerEnd);
    window.removeEventListener("pointercancel", this.onWindowPointerEnd);
    this.removeEditListeners();
    this.editDrag = null;
    this.editEnabled = false;
    this.clearEditLayer();
    this.editHandleGeo?.dispose();
    this.editHandleGeo = null;
    this.controls.dispose();
    for (const a of [...Object.values(this.furn), ...Object.values(this.terrace), ...this.figures, ...this.flowers, ...this.bushes]) {
      a?.parts.forEach(({ geo, mat }) => { geo.dispose(); (mat as THREE.MeshStandardMaterial).map?.dispose(); mat.dispose(); });
    }
    Object.values(this.surfTex).forEach((t) => t?.dispose());
    this.treeProtos?.forEach((t) => t.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      if (m.material) (m.material as THREE.Material).dispose();
    }));
    this.sun.shadow.dispose();
    this.clearContent();
    this.dewdropGeo.dispose();
    this.dewdropMat.dispose();
    this.rippleGeo.dispose();
    this.rippleMat.dispose();
    this.unitBox.dispose();
    this.unitEdges.dispose();
    this.unitCylinder.dispose();
    this.unitFoliage.dispose();
    this.unitDisc.dispose();
    this.unitFlat.dispose();
    this.skyTex?.dispose();
    this.edgeTex?.dispose();
    this.contactTex?.dispose();
    this.plasterTex?.dispose();
    this.woodTex?.dispose();
    this.renderer.dispose();
    canvas.remove();
  }

  // ---------------------------------------------------------------- environment

  private applyEnvironment(): void {
    const studio = this.style === "studio";
    this.scene.background = studio && this.skyTex ? this.skyTex : new THREE.Color(COLORS.background);
    if (studio) {
      // Diorama light (round 7): warm late-afternoon sun, more sky bounce and a warm fill so shadows
      // stay soft and honey-toned instead of grey.
      this.hemi.color.setHex(0xfff4e4);
      this.hemi.groundColor.setHex(0xe3cfae);
      this.hemi.intensity = 1.18;
      this.sun.color.setHex(0xffe3bd);
      this.sun.intensity = 1.8;
      this.fillLight.color.setHex(0xffeedc);
      this.fillLight.intensity = 0.5;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.08;
      const r = this.model?.radius ?? 20;
      this.scene.fog = new THREE.Fog(COLORS.studioFog, r * 4.2, r * 14);
    } else {
      this.hemi.color.setHex(0xffffff);
      this.hemi.groundColor.setHex(0xdcd7cd);
      this.hemi.intensity = 1.05;
      this.sun.color.setHex(0xffffff);
      this.sun.intensity = 1.7;
      this.fillLight.color.setHex(0xd9e8ff);
      this.fillLight.intensity = 0;
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.renderer.toneMappingExposure = 1;
      this.scene.fog = null;
    }
    // A chosen sunlight hour outlives a style switch: put its colour and strength back on top.
    if (this.sunHour !== null && this.model) this.applySunLighting(this.model);
  }

  private sharedGeometry(g: THREE.BufferGeometry): boolean {
    return g === this.unitBox || g === this.unitEdges || g === this.unitCylinder || g === this.unitFoliage || g === this.unitDisc || g === this.unitFlat
      || g.userData.modelAsset === true;
  }

  private clearContent(): void {
    const geoms = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    this.content.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.userData.sharedTree) return;
      if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
      if (mesh.geometry && !this.sharedGeometry(mesh.geometry)) geoms.add(mesh.geometry);
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => mats.add(m));
      else if (mat) mats.add(mat);
    });
    for (const g of geoms) g.dispose();
    for (const m of mats) if (!m.userData.persistent) m.dispose(); // model-asset materials outlive rebuilds
    for (const m of this.transientMats) m.dispose();
    this.transientMats = [];
    this.content.clear();
    this.pickables = [];
    this.pulsing = [];
    this.fills.clear();
  }

  private makeStudioPalette(): StudioPalette {
    const pal: StudioPalette = {
      frameMat: new THREE.MeshStandardMaterial({ color: COLORS.frameBronze, roughness: 0.55, metalness: 0.15 }),
      // Real see-through glazing: pale, low-opacity, faint sheen; the warm interior shows through.
      glassMat: new THREE.MeshStandardMaterial({
        color: COLORS.glassClear, roughness: 0.06, metalness: 0.1,
        // Warm lamplight in the panes (diorama look): a soft amber glow, still see-through.
        emissive: 0xffc98a, emissiveIntensity: 0.6,
        transparent: true, opacity: 0.3, depthWrite: false,
      }),
      sillMat: new THREE.MeshStandardMaterial({ color: COLORS.stoneSill, roughness: 0.8 }),
      woodDoorMat: new THREE.MeshStandardMaterial({
        color: COLORS.timberDoor, roughness: 0.62, metalness: 0.04,
        ...(this.woodTex ? { map: this.woodTex } : {}),
      }),
      brassMat: new THREE.MeshStandardMaterial({ color: COLORS.brassHandle, roughness: 0.28, metalness: 0.65 }),
      slabMat: new THREE.MeshStandardMaterial({ color: COLORS.slabConcrete, roughness: 0.86, metalness: 0.01 }),
      slabEdgeMat: new THREE.LineBasicMaterial({ color: COLORS.slabEdge, transparent: true, opacity: 0.45 }),
      parapetMat: new THREE.MeshStandardMaterial({
        color: COLORS.ivoryWash, roughness: 0.94,
        ...(this.plasterTex ? { map: this.plasterTex } : {}),
      }),
      parapetLineMat: new THREE.LineBasicMaterial({ color: COLORS.edgeSoft, transparent: true, opacity: 0.42 }),
      roofDeckMat: new THREE.MeshStandardMaterial({ color: COLORS.roofDeck, roughness: 0.92 }),
      softEdgeMat: new THREE.LineBasicMaterial({ color: COLORS.wallLine, transparent: true, opacity: 0.55 }),
      selectedEdgeMat: new THREE.LineBasicMaterial({ color: COLORS.edgeSelected }),
      atriumFrameMat: new THREE.LineBasicMaterial({ color: COLORS.frameBronze, transparent: true, opacity: 0.65 }),
      trunkMat: new THREE.MeshStandardMaterial({ color: COLORS.trunkWood, roughness: 0.88 }),
      // Muted model-railway foliage: olive, grey-green, pale moss; blossom is only a whisper of pink-grey.
      blossomMats: [0xd2c6ca, 0xc9bfc6].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95, metalness: 0 })),
      // Clipped hedging along the façade: a deeper, fresher green than the muted tree canopies.
      shrubMats: [0x5f7d4a, 0x6b8a52, 0x56723f, 0x749258].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, metalness: 0 })),
      // Soft cottage-garden flowers: blush pink, cream white, lavender, butter yellow, coral.
      flowerMats: [0xf2a9b8, 0xfaf5ea, 0xb7a0da, 0xf4d67c, 0xee8f72].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.85, metalness: 0 })),
      foliageMats: [0x8f9c7c, 0xa3ad97, 0xb3bca4, 0x7f8d72].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95, metalness: 0 })),
      pickMat: new THREE.MeshBasicMaterial({ visible: false }),
      sectionCutMat: new THREE.MeshStandardMaterial({ color: COLORS.sectionCut, roughness: 0.9 }),
      interiorFloorMat: new THREE.MeshStandardMaterial({
        color: COLORS.interiorFloor, roughness: 0.9,
        emissive: COLORS.interiorGlow, emissiveIntensity: 0.16,
      }),
      parquetFloorMat: this.surfTex.parquet
        ? useWorldUv(new THREE.MeshStandardMaterial({ color: 0xfff6ea, roughness: 0.62, map: this.surfTex.parquet }))
        : null,
      // Square stone tiles (~0.6 m, laid diagonally) and small ~0.2 m wet-room tiles: the grout grid reads at
      // maquette distance and doubles as a scale cue (plain terrazzo looked like a bare slab from afar).
      stoneFloorMat: this.surfTex.stoneTiles
        ? useWorldUv(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, map: this.surfTex.stoneTiles }))
        : null,
      smallTileFloorMat: this.surfTex.smallTiles
        ? useWorldUv(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, map: this.surfTex.smallTiles }))
        : null,
      stoneBaseMat: this.surfTex.stoneBase
        ? useWorldUv(new THREE.MeshStandardMaterial({ color: 0xd9cdb8, roughness: 0.85, map: this.surfTex.stoneBase }))
        : null,
      gravelMat: this.surfTex.gravel
        ? useWorldUv(new THREE.MeshStandardMaterial({ color: 0xf2eee8, roughness: 1, map: this.surfTex.gravel }))
        : null,
      quoinMat: this.surfTex.quoin
        ? useWorldUv(new THREE.MeshStandardMaterial({ color: 0xe9e1d3, roughness: 0.88, map: this.surfTex.quoin }))
        : null,
      lawnMat: this.surfTex.lawn
        ? useWorldUv(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, map: this.surfTex.lawn }))
        : null,
      plazaMat: this.surfTex.plaza
        ? useWorldUv(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, map: this.surfTex.plaza }))
        : null,
      copingMat: new THREE.MeshStandardMaterial({ color: 0x6f6961, roughness: 0.7, metalness: 0.02 }),
      // Clay barrel tiles (greyscale diffuse + normal map) tinted per colourway; UVs come from hipRoofGeometry.
      roofMats: [0xe0826a, 0x71839e, 0x5f6269].map((c) => new THREE.MeshStandardMaterial({
        color: c, roughness: 0.78, flatShading: true,
        ...(this.surfTex.roofTiles ? { map: this.surfTex.roofTiles } : {}),
        ...(this.surfTex.roofNormal ? { normalMap: this.surfTex.roofNormal, normalScale: new THREE.Vector2(1.4, 1.4) } : {}),
      })),
      roofTrimMats: [0xa9513d, 0x414e61, 0x35373c].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7 })),
      soffitMat: new THREE.MeshStandardMaterial({ color: 0xc99d6c, roughness: 0.8 }),
      furnWoodMat: new THREE.MeshStandardMaterial({
        color: COLORS.furnitureWood, roughness: 0.7,
        ...(this.woodTex ? { map: this.woodTex } : {}),
      }),
      furnIvoryMat: new THREE.MeshStandardMaterial({ color: COLORS.furnitureIvory, roughness: 0.9 }),
      furnGreyMat: new THREE.MeshStandardMaterial({ color: COLORS.furnitureGrey, roughness: 0.9 }),
      deckMat: new THREE.MeshStandardMaterial({
        color: COLORS.limewoodDeck, roughness: 0.82,
        ...(this.woodTex ? { map: this.woodTex } : {}),
      }),
      walnutMat: new THREE.MeshStandardMaterial({
        color: COLORS.walnutBase, roughness: 0.6, metalness: 0.02,
        ...(this.woodTex ? { map: this.woodTex } : {}),
      }),
      walnutLipMat: new THREE.MeshStandardMaterial({
        color: COLORS.walnutLip, roughness: 0.55, metalness: 0.02,
        ...(this.woodTex ? { map: this.woodTex } : {}),
      }),
      rugMat: new THREE.MeshStandardMaterial({ color: COLORS.rug, roughness: 1, metalness: 0 }),
      contactShadowMat: new THREE.MeshBasicMaterial({
        transparent: true, depthWrite: false,
        ...(this.contactTex ? { map: this.contactTex } : { color: 0x3c3024, opacity: 0.15 }),
      }),
      edgeShadowMat: new THREE.MeshBasicMaterial({
        transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        ...(this.edgeTex ? { map: this.edgeTex } : { color: 0x342a20, opacity: 0.08 }),
      }),
      courtyardWallMat: new THREE.MeshStandardMaterial({ color: COLORS.courtyardWall, roughness: 0.85 }),
      errorOpeningMat: new THREE.MeshStandardMaterial({
        color: COLORS.error, roughness: 0.6,
        emissive: COLORS.error, emissiveIntensity: 0.4,
      }),
      errorEdgeMat: new THREE.LineBasicMaterial({ color: COLORS.errorEdge }),
    };
    this.transientMats = [
      pal.frameMat, pal.glassMat, pal.sillMat, pal.woodDoorMat, pal.brassMat,
      pal.slabMat, pal.slabEdgeMat, pal.parapetMat, pal.parapetLineMat, pal.roofDeckMat,
      pal.softEdgeMat, pal.selectedEdgeMat, pal.atriumFrameMat, pal.trunkMat,
      ...pal.blossomMats, ...pal.foliageMats, pal.courtyardWallMat, pal.errorOpeningMat, pal.errorEdgeMat,
      pal.pickMat, pal.sectionCutMat, pal.interiorFloorMat, pal.furnWoodMat, pal.furnIvoryMat, pal.furnGreyMat,
      pal.deckMat, pal.walnutMat, pal.walnutLipMat, pal.contactShadowMat, pal.edgeShadowMat, pal.rugMat,
      ...(pal.parquetFloorMat ? [pal.parquetFloorMat] : []), ...(pal.stoneFloorMat ? [pal.stoneFloorMat] : []), ...(pal.smallTileFloorMat ? [pal.smallTileFloorMat] : []),
      ...[pal.stoneBaseMat, pal.lawnMat, pal.plazaMat, pal.gravelMat, pal.quoinMat].filter((m): m is THREE.MeshStandardMaterial => !!m), pal.copingMat, ...pal.shrubMats, ...pal.flowerMats, ...pal.roofMats, ...pal.roofTrimMats, pal.soffitMat,
    ];
    return pal;
  }

  /** See-through walls with the roof off, so edits inside the building stay visible. Rebuilds only on a change. */
  setTransparentWalls(enabled: boolean): void {
    if (enabled === this.transparentWalls) return;
    this.transparentWalls = enabled;
    if (this.model) this.rebuild();
  }

  /** Crisp room outline for x-ray mode (the usual soft wall line is too faint against see-through walls). */
  private xrayEdge(): THREE.LineBasicMaterial {
    if (!this.xrayEdgeMat) {
      this.xrayEdgeMat = new THREE.LineBasicMaterial({ color: 0x4a463f });
      this.transientMats.push(this.xrayEdgeMat);
    }
    return this.xrayEdgeMat;
  }

  private rebuild(): void {
    this.clearContent();
    this.xrayEdgeMat = null;
    this.xraySlabMat = null;
    this.dirty = true;
    this.refreshEditLayer();
    const model = this.model;
    if (!model) return;
    if (this.style === "studio") {
      this.scene.fog = new THREE.Fog(COLORS.studioFog, model.radius * 4.2, model.radius * 14);
    }
    const shown = model.floors.filter((f) => f.visible);
    const lowestElev = shown.length ? Math.min(...shown.map((f) => f.elevation)) : 0;
    const highestLevel = shown.length ? Math.max(...shown.map((f) => f.level)) : 0;

    if (this.style === "studio") {
      this.lastRoofPeakY = null;
      this.lastPlinthMinY = null;
      const palette = this.makeStudioPalette();
      const plinthTop = lowestElev - 0.165;
      this.entrances = [];
      this.groundDoors = [];
      this.addStudioPlinth(model, plinthTop, palette);
      this.addFloorSlabs(model, shown, palette);
      for (const f of shown) this.addFootprint(model, f.elevation + 0.008, 0.45);
      for (const box of model.rooms) this.addRoomStudio(box, model, box.floorLevel === highestLevel, palette, shown);
      this.addFacadeLandscape(model, shown, plinthTop, palette);
      this.addTerraces(model, shown, palette);
      if (!this.transparentWalls) this.addQuoins(model, shown, palette); // corner stones would float on see-through walls
      this.addContextTrees(model, plinthTop, palette);
      this.addEntourage(model, plinthTop, palette);
      if (model.rooms.length > 0) this.ensureFurniture();
    } else {
      const groundY = lowestElev - 0.02;
      this.addGroundBlocks(model, groundY);
      for (const f of shown) this.addFootprint(model, f.elevation + 0.01, 1);
      for (const box of model.rooms) this.addRoomBlocks(box);
    }
    this.placeLights(model);
    this.applyGoldReveal();
    // Kick off the live golden-dewdrop reveal on initial studio load (unless reduced motion,
    // blocks style, or a pre-rendered cutscene video is actively covering the canvas).
    if (
      !this.revealPlayed &&
      !this.cutsceneActive &&
      !this.reducedMotion &&
      this.style === "studio" &&
      model.rooms.length > 0
    ) {
      this.startAutoGoldReveal();
    } else if (!this.revealState) {
      this.revealUniforms.uRevealProgress.value = -1;
      this.revealUniforms.uGoldFade.value = 0;
    }
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** Give every standard material now in the scene the reveal pass. Called at the end of each rebuild, because
   *  `clearContent` disposes the per-rebuild materials; model-asset materials keep theirs. */
  private applyGoldReveal(): void {
    this.content.traverse((o) => {
      const mats = (o as THREE.Mesh).material;
      if (!mats) return;
      for (const m of Array.isArray(mats) ? mats : [mats]) {
        const lit = m as Partial<THREE.MeshStandardMaterial & THREE.MeshPhongMaterial & THREE.MeshLambertMaterial>;
        if (lit.isMeshStandardMaterial || lit.isMeshPhongMaterial || lit.isMeshLambertMaterial) {
          withGoldReveal(m, this.revealUniforms);
        }
      }
    });
  }

  private computeBuildingRevealBounds(): GoldRevealBounds {
    const model = this.model;
    if (!model) return { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 };
    const { width: w, depth: d } = model.footprint;
    const span = Math.max(w, d, 4);
    const pad = Math.min(Math.max(span * 0.24, 3.4), 7.2);
    let minX = -pad;
    let maxX = w + pad;
    let minZ = -d - pad;
    let maxZ = pad;
    let minY = this.lastPlinthMinY ?? -0.95;
    let maxY = this.lastRoofPeakY ?? -Infinity;
    for (const r of model.rooms) {
      if (r.degenerate) continue;
      minX = Math.min(minX, r.center[0] - r.size[0] / 2);
      maxX = Math.max(maxX, r.center[0] + r.size[0] / 2);
      minZ = Math.min(minZ, r.center[2] - r.size[2] / 2);
      maxZ = Math.max(maxZ, r.center[2] + r.size[2] / 2);
      minY = Math.min(minY, r.center[1] - r.size[1] / 2);
      maxY = Math.max(maxY, r.center[1] + r.size[1] / 2);
    }
    if (!Number.isFinite(maxY)) maxY = minY + 4;
    return { minX, maxX, minY, maxY, minZ, maxZ };
  }

  private isRevealActive(): boolean {
    return this.revealState !== null && this.revealState.phase !== "done" && this.revealState.phase !== "idle";
  }

  private shouldDeferTrees(): boolean {
    if (this.reducedMotion || this.style !== "studio") return false;
    if (this.cutsceneActive || this.interactionLocked) return true;
    if (this.isRevealActive()) return true;
    return !this.revealPlayed && !this.furnReady;
  }

  private maybeStartDeferredTrees(): void {
    if (!this.treesDeferred || this.disposed || this.style !== "studio") return;
    if (this.shouldDeferTrees()) return;
    this.treesDeferred = false;
    this.ensureTrees();
  }

  private notifyRevealPhase(phase: GoldRevealPhase): void {
    if (phase === this.revealPhaseNotified) return;
    this.revealPhaseNotified = phase;
    this.callbacks.onRevealStateChange?.(phase);
  }

  private stopRevealVisuals(): void {
    this.revealState = null;
    this.revealPendingStart = false;
    this.revealUniforms.uRevealProgress.value = -1;
    this.revealUniforms.uGoldFade.value = 0;
    this.dewdropMesh.visible = false;
    this.rippleMesh.visible = false;
    this.notifyRevealPhase("idle");
    this.dirty = true;
  }

  private updateRevealVisuals(state: GoldRevealState): void {
    syncGoldRevealUniforms(this.revealUniforms, state, this.revealConfig);
    const primary = this.revealSeeds[0] ?? [0, 0, 0, 0];

    if (state.dewdropVisible && state.phase === "dewdrop") {
      const fallEase = state.dewdropT * state.dewdropT;
      const dropY = primary[1] + this.revealConfig.dewdropDropHeight * (1 - fallEase) + 0.14;
      this.dewdropMesh.position.set(primary[0], dropY, primary[2]);
      const stretch = 1 + 0.24 * Math.sin(state.dewdropT * Math.PI);
      const squash = state.dewdropT > 0.88 ? 1 - (state.dewdropT - 0.88) * 2.5 : 1;
      const sx = (1 / Math.sqrt(stretch)) * (2 - squash);
      this.dewdropMesh.scale.set(sx, stretch * squash, sx);
      this.dewdropMesh.visible = true;
    } else {
      this.dewdropMesh.visible = false;
    }

    if (state.rippleT >= 0 && state.rippleT < 1) {
      const e = 1 - Math.pow(1 - state.rippleT, 2);
      const s = 0.35 + e * 3.2;
      this.rippleMesh.position.set(primary[0], primary[1] + 0.04, primary[2]);
      this.rippleMesh.scale.set(s, 1, s);
      this.rippleMat.opacity = 0.84 * (1 - state.rippleT);
      this.rippleMesh.visible = true;
    } else {
      this.rippleMesh.visible = false;
    }
  }

  /** Automatically start the first-load golden dewdrop reveal as soon as studio geometry is ready. */
  private startAutoGoldReveal(): void {
    if (this.revealPlayed || this.reducedMotion || this.style !== "studio" || !this.model) return;
    this.revealPlayed = true;
    this.revealPendingStart = true;
    const bounds = this.computeBuildingRevealBounds();
    this.revealSeeds = computeRevealSeeds(this.model, bounds, this.revealConfig);
    applySeedsToUniforms(this.revealUniforms, this.revealSeeds, bounds);
    this.revealState = createGoldRevealState({
      mode: this.furnReady ? "fast" : "normal",
      startTimeMs: performance.now(),
      config: this.revealConfig,
      reducedMotion: this.reducedMotion,
      forceFullFlow: false,
    });
    this.updateRevealVisuals(this.revealState);
    this.notifyRevealPhase(this.revealState.phase);
    this.dirty = true;
  }

  // ---------------------------------------------------------------- ground & plinth

  private addGroundBlocks(model: SceneModel, y: number): void {
    const span = Math.max(model.footprint.width, model.footprint.depth);
    const cell = gridCellFor(model.footprint);
    const size = Math.ceil((span * 2.2) / (cell * 2)) * cell * 2;
    const cx = Math.round(model.footprint.width / 2 / cell) * cell;
    const cz = -Math.round(model.footprint.depth / 2 / cell) * cell;
    const grid = new THREE.GridHelper(size, size / cell, COLORS.gridMajor, COLORS.grid);
    grid.position.set(cx, y, cz);
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.75;
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.ShadowMaterial({ opacity: 0.16 }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(cx, y - 0.005, cz);
    shadow.receiveShadow = true;
    this.content.add(grid, shadow);
  }

  private addStudioPlinth(model: SceneModel, plinthTop: number, pal: StudioPalette): void {
    this.lastPlinthMinY = plinthTop - 0.82;
    const { width: w, depth: d } = model.footprint;
    const span = Math.max(w, d);
    const pad = Math.min(Math.max(span * 0.24, 3.4), 7.2);
    const deckW = w + pad * 2;
    const deckD = d + pad * 2;
    const cx = w / 2;
    const cz = -d / 2;

    // Limewood (basswood) display deck the building stands on
    const deck = new THREE.Mesh(this.unitBox, pal.deckMat);
    deck.scale.set(deckW, 0.14, deckD);
    deck.position.set(cx, plinthTop - 0.07, cz);
    deck.receiveShadow = true;
    this.content.add(deck);

    const deckEdge = new THREE.LineSegments(this.unitEdges, pal.slabEdgeMat);
    deckEdge.scale.copy(deck.scale);
    deckEdge.position.copy(deck.position);
    this.content.add(deckEdge);

    // Walnut inlay lip + stepped (chamfer-like) walnut base under the deck
    const lip = new THREE.Mesh(this.unitBox, pal.walnutLipMat);
    lip.scale.set(deckW + 0.16, 0.1, deckD + 0.16);
    lip.position.set(cx, plinthTop - 0.14 - 0.05, cz);
    lip.receiveShadow = true;
    this.content.add(lip);

    // Walnut base with a real 45° chamfer on its top and bottom edges (a single bevelled extrusion), so the edge
    // catches a thin highlight line the way a routed display base does.
    const bevel = 0.07;
    const bw = deckW + 0.04 - bevel * 2;
    const bd = deckD + 0.04 - bevel * 2;
    const shape = new THREE.Shape();
    shape.moveTo(-bw / 2, -bd / 2);
    shape.lineTo(bw / 2, -bd / 2);
    shape.lineTo(bw / 2, bd / 2);
    shape.lineTo(-bw / 2, bd / 2);
    shape.closePath();
    const baseGeo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.5 - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1, curveSegments: 1,
    });
    baseGeo.rotateX(-Math.PI / 2);
    baseGeo.translate(0, -(0.5 - bevel * 2) / 2, 0);
    baseGeo.computeVertexNormals();
    const base = new THREE.Mesh(baseGeo, pal.walnutMat);
    base.position.set(cx, plinthTop - 0.24 - 0.25, cz);
    base.receiveShadow = true;
    base.castShadow = true;
    this.content.add(base);

    const foot = new THREE.Mesh(this.unitBox, pal.walnutLipMat);
    foot.scale.set(deckW - 0.2, 0.08, deckD - 0.2);
    foot.position.set(cx, plinthTop - 0.74 - 0.04, cz);
    this.content.add(foot);

    // Soft contact shadow where the base meets the "table"
    const contact = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), pal.contactShadowMat);
    contact.rotation.x = -Math.PI / 2;
    contact.scale.set(deckW * 1.45, deckD * 1.45, 1);
    contact.position.set(cx, plinthTop - 0.83, cz);
    contact.renderOrder = -1;
    this.content.add(contact);

    // Lawn over the deck, inset so a band of limewood still frames it like a model base.
    if (pal.lawnMat) {
      const inset = 0.28;
      const lawn = new THREE.Mesh(this.unitBox, pal.lawnMat);
      lawn.scale.set(deckW - inset * 2, 0.012, deckD - inset * 2);
      lawn.position.set(cx, plinthTop + 0.004, cz);
      lawn.receiveShadow = true;
      this.content.add(lawn);
    }

    // Subtle ground scale grid on top of stone deck
    const cell = gridCellFor(model.footprint);
    const gridSize = Math.ceil((Math.max(deckW, deckD) * 1.1) / (cell * 2)) * cell * 2;
    const gx = Math.round(cx / cell) * cell;
    const gz = -Math.round((d / 2) / cell) * cell;
    const grid = new THREE.GridHelper(gridSize, gridSize / cell, 0xb9a98e, 0xcdbfa6);
    // Over the lawn the grid stays (the "Grid: N m" scale note refers to it) but fainter, like a survey grid.
    grid.position.set(gx, plinthTop + (pal.lawnMat ? 0.016 : 0.002), gz);
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = pal.lawnMat ? 0.12 : 0.22;
    this.content.add(grid);
  }

  private addFootprint(model: SceneModel, y: number, opacity: number): void {
    const { width: w, depth: d } = model.footprint;
    const pts = [[0, 0], [w, 0], [w, -d], [0, -d]].map(([x, z]) => new THREE.Vector3(x, y, z));
    const mat = new THREE.LineBasicMaterial({ color: COLORS.footprint, transparent: opacity < 1, opacity });
    this.content.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), mat));
  }

  // ---------------------------------------------------------------- blocks style

  private addRoomBlocks(box: RoomBox): void {
    const selected = box.key === this.selectedKey;
    const base = new THREE.Color().setRGB(box.color[0], box.color[1], box.color[2]);
    const fill = new THREE.MeshStandardMaterial({
      color: box.error ? COLORS.error : base.clone(), roughness: 0.92, metalness: 0,
      transparent: box.error, opacity: box.error ? 0.6 : 1, depthWrite: !box.error,
      emissive: box.error ? COLORS.error : 0x000000, emissiveIntensity: box.error ? 0.25 : 0,
    });
    const xray = this.transparentWalls && !box.error;
    if (xray) { fill.transparent = true; fill.opacity = 0.34; fill.depthWrite = false; }
    const mesh = new THREE.Mesh(this.unitBox, fill);
    mesh.position.set(...box.center);
    mesh.scale.set(...box.size);
    mesh.castShadow = !box.error && !xray;
    mesh.receiveShadow = true;
    mesh.renderOrder = box.error ? 2 : 0;
    mesh.userData.roomKey = box.key;
    this.content.add(mesh);
    this.pickables.push(mesh);
    this.fills.set(box.key, { material: fill, base, error: box.error });
    if (box.key === this.hoveredKey) this.tint(box.key, true);

    const edgeColor = selected ? COLORS.edgeSelected : box.error ? COLORS.errorEdge : COLORS.edge;
    const edges = new THREE.LineSegments(this.unitEdges, new THREE.LineBasicMaterial({ color: edgeColor }));
    edges.position.copy(mesh.position);
    edges.scale.copy(mesh.scale);
    edges.renderOrder = 3;
    this.content.add(edges);

    this.maybeAddHighlightHalo(box, selected, fill);

    for (const o of box.openings) {
      const mat = new THREE.MeshStandardMaterial({
        color: o.invalid ? COLORS.error : o.kind === "door" ? COLORS.door : COLORS.window,
        roughness: 0.6,
        emissive: o.invalid ? COLORS.error : 0x000000,
        emissiveIntensity: o.invalid ? 0.4 : 0,
      });
      const mark = new THREE.Mesh(this.unitBox, mat);
      mark.position.set(...o.center);
      mark.scale.set(...o.size);
      mark.renderOrder = 5;
      const frame = new THREE.LineSegments(this.unitEdges, new THREE.LineBasicMaterial({ color: o.invalid ? COLORS.errorEdge : COLORS.edge }));
      frame.position.copy(mark.position);
      frame.scale.copy(mark.scale);
      frame.renderOrder = 6;
      this.content.add(mark, frame);
    }
  }

  // ---------------------------------------------------------------- studio maquette style

  private addFloorSlabs(model: SceneModel, shown: SceneModel["floors"], pal: StudioPalette): void {
    const SLAB_THICK = 0.15;
    const SLAB_OVERHANG = 0.16;
    const highestLevel = shown.length ? Math.max(...shown.map((f) => f.level)) : 0;
    const realTopLevel = model.floors.length ? Math.max(...model.floors.map((f) => f.level)) : 0;

    for (const f of shown) {
      const floorRooms = model.rooms.filter(
        (r) => r.floorLevel === f.level && !r.degenerate && r.type !== "courtyard",
      );
      if (!floorRooms.length) continue;

      const slabInputs: PlanRect[] = floorRooms.map((r) => ({
        x0: r.center[0] - r.size[0] / 2 - SLAB_OVERHANG,
        x1: r.center[0] + r.size[0] / 2 + SLAB_OVERHANG,
        z0: r.center[2] - r.size[2] / 2 - SLAB_OVERHANG,
        z1: r.center[2] + r.size[2] / 2 + SLAB_OVERHANG,
      }));
      const { rects } = unionPlanRects(slabInputs);
      const slabY = f.elevation - SLAB_THICK / 2 - 0.003;

      for (const r of rects) {
        const w = r.x1 - r.x0;
        const d = r.z1 - r.z0;
        if (w <= 0.05 || d <= 0.05) continue;
        // X-ray: upper slabs turn into faint sheets so the storey below shows through; the ground slab stays solid.
        const xraySlab = this.transparentWalls && f.level > 0;
        if (xraySlab && !this.xraySlabMat) {
          this.xraySlabMat = pal.slabMat.clone();
          this.xraySlabMat.transparent = true;
          this.xraySlabMat.opacity = 0.28;
          this.xraySlabMat.depthWrite = false;
          this.transientMats.push(this.xraySlabMat);
        }
        const slab = new THREE.Mesh(this.unitBox, xraySlab ? this.xraySlabMat! : pal.slabMat);
        slab.scale.set(w, SLAB_THICK, d);
        slab.position.set((r.x0 + r.x1) / 2, slabY, (r.z0 + r.z1) / 2);
        slab.castShadow = !xraySlab;
        slab.receiveShadow = true;
        this.content.add(slab);

        const edge = new THREE.LineSegments(this.unitEdges, xraySlab ? this.xrayEdge() : pal.slabEdgeMat);
        edge.scale.copy(slab.scale);
        edge.position.copy(slab.position);
        this.content.add(edge);
      }

      // Parapet crown + roof deck only on the building's real top storey. A single-floor filter on a lower
      // storey is read as a plan section: its rooms stay open with dark cut caps instead of a fake roof.
      const allShown = shown.length > 1 || shown.length === model.floors.length;
      // Pent eave (yaoyan): a narrow tiled skirt at this storey's floor line, around the storey below.
      if (!this.transparentWalls && this.roofStyle === "pitched" && f.level > 0 && shown.some((s) => s.level === f.level - 1)) {
        const below = model.rooms.filter((r) => r.floorLevel === f.level - 1 && !r.degenerate && r.type !== "courtyard");
        this.addPentEave(below, f.elevation + 0.06, pal, this.roofColourway(model));
      }
      // X-ray: the roof (and its parapet) stays off so every storey can be seen from above.
      if (!this.transparentWalls && f.level === highestLevel && f.level === realTopLevel && allShown) {
        const topRooms = model.rooms.filter((r) => r.floorLevel === f.level && !r.degenerate && !r.error && r.type !== "courtyard" && r.type !== "atrium");
        if (this.roofStyle === "pitched") {
          // Roof colour by building character (display-only guess; there is no building-type field yet):
          // homes and everything public read as warm terracotta, office-led buildings as slate blue.
          this.addPitchedRoof(topRooms, pal, this.roofColourway(model));
        } else if (shown.length > 1) {
          this.addRoofParapet(topRooms, pal);
        }
      }
    }
  }

  /** Roof colourway index into roofMats: 0 terracotta, 1 slate blue (display-only guess from the model). */
  private roofColourway(model: { buildingName: string; rooms: { type: string }[] }): number {
    const homeLike = /house|home|villa|cottage|residen/i.test(model.buildingName) || model.rooms.some((r) => r.type === "courtyard");
    const officeLed = model.rooms.some((r) => r.type === "office");
    return !homeLike && officeLed ? 1 : 0;
  }

  /**
   * Pent eave (yaoyan) round the outline of `rooms` at height `y`: a tiled skirt 0.4 m deep falling outwards,
   * with a row of tile ends on its lip. Same tiles and colourway as the main roof.
   */
  private addPentEave(rooms: RoomBox[], y: number, pal: StudioPalette, colour: number): void {
    if (!rooms.length) return;
    const { rects, edges } = unionPlanRects(rooms.map((r) => ({
      x0: r.center[0] - r.size[0] / 2,
      x1: r.center[0] + r.size[0] / 2,
      z0: r.center[2] - r.size[2] / 2,
      z1: r.center[2] + r.size[2] / 2,
    })));
    const inside = (x: number, z: number) => rects.some((r) => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1);
    const DEPTH = 0.42, THICK = 0.04, TILT = 0.38, STEP = 0.16;
    const skin = pal.roofMats[colour]!;
    const trim = pal.roofTrimMats[colour]!;
    const endGeo = new THREE.CylinderGeometry(0.05, 0.05, 0.06, 8, 1, false, -Math.PI / 2, Math.PI);
    endGeo.rotateX(-Math.PI / 2); // axis along local +z (outwards), curved side up
    const endMats: THREE.Matrix4[] = [];
    const slopeLen = DEPTH / Math.cos(TILT);
    // Merge collinear boundary pieces so each wall run gets one skirt.
    const runs: { a: number; b: number; c: number; alongX: boolean; nx: number; nz: number }[] = [];
    for (const e of edges) {
      const alongX = Math.abs(e.z1 - e.z0) < 1e-6;
      const mx = (e.x0 + e.x1) / 2, mz = (e.z0 + e.z1) / 2;
      const [nx, nz] = alongX ? [0, inside(mx, mz + 0.05) ? -1 : 1] : [inside(mx + 0.05, mz) ? -1 : 1, 0];
      const a = alongX ? Math.min(e.x0, e.x1) : Math.min(e.z0, e.z1);
      const b = alongX ? Math.max(e.x0, e.x1) : Math.max(e.z0, e.z1);
      const c = alongX ? e.z0 : e.x0;
      const prev = runs.find((r) => r.alongX === alongX && r.nx === nx && r.nz === nz && Math.abs(r.c - c) < 1e-6 && (Math.abs(r.b - a) < 1e-6 || Math.abs(r.a - b) < 1e-6));
      if (prev) { prev.a = Math.min(prev.a, a); prev.b = Math.max(prev.b, b); } else runs.push({ a, b, c, alongX, nx, nz });
    }
    for (const r of runs) {
      // Run on past a convex corner so neighbouring skirts meet; stop dead at a concave one (would poke into walls).
      const outside = (t: number) => r.alongX ? !inside(t, r.c + r.nz * 0.05) : !inside(r.c + r.nx * 0.05, t);
      const extA = outside(r.a - 0.05) ? DEPTH : 0;
      const extB = outside(r.b + 0.05) ? DEPTH : 0;
      const L = r.b - r.a + extA + extB;
      const geo = new THREE.BoxGeometry(L, THICK, slopeLen);
      geo.translate(0, 0, slopeLen / 2);
      const uv = geo.getAttribute("uv") as THREE.BufferAttribute;
      // v runs down the skirt (outwards), matching hipRoofGeometry
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * L, (1 - uv.getY(i)) * slopeLen);
      const outer = new THREE.Group();
      const mid = (r.a - extA + r.b + extB) / 2;
      outer.position.set(r.alongX ? mid : r.c, y, r.alongX ? r.c : mid);
      outer.rotation.y = Math.atan2(r.nx, r.nz);
      const tilt = new THREE.Group();
      tilt.rotation.x = TILT;
      const skirt = new THREE.Mesh(geo, skin);
      skirt.castShadow = true;
      skirt.receiveShadow = true;
      tilt.add(skirt);
      outer.add(tilt);
      outer.updateMatrixWorld(true);
      const n = Math.max(1, Math.floor((L - 0.1) / STEP));
      for (let i = 0; i < n; i++) {
        const t = -L / 2 + (L - (n - 1) * STEP) / 2 + i * STEP;
        const world = new THREE.Vector3(t, THICK / 2, slopeLen).applyMatrix4(tilt.matrixWorld);
        if (inside(world.x, world.z)) continue;
        endMats.push(new THREE.Matrix4().compose(world, new THREE.Quaternion().setFromEuler(new THREE.Euler(TILT, outer.rotation.y, 0, "YXZ")), new THREE.Vector3(1, 1, 1)));
      }
      this.content.add(outer);
    }
    if (endMats.length) {
      const inst = new THREE.InstancedMesh(endGeo, trim, endMats.length);
      endMats.forEach((m, i) => inst.setMatrixAt(i, m));
      inst.castShadow = true;
      this.content.add(inst);
    } else endGeo.dispose();
  }

  /**
   * Hip roofs over the top storey (visual only; the building data has no roof). Each covering rectangle
   * gets its own hip at one shared pitch and eave height, so overlaps meet in clean valleys.
   */
  private addPitchedRoof(topRooms: RoomBox[], pal: StudioPalette, colour: number): void {
    if (!topRooms.length) return;
    const inputs: PlanRect[] = topRooms.map((r) => ({
      x0: r.center[0] - r.size[0] / 2,
      x1: r.center[0] + r.size[0] / 2,
      z0: r.center[2] - r.size[2] / 2,
      z1: r.center[2] + r.size[2] / 2,
    }));
    const raw = coverPlanRects(inputs).filter((r) => r.x1 - r.x0 > 0.4 && r.z1 - r.z0 > 0.4);
    if (!raw.length) return;
    // L / T plans: the cover set holds overlapping rectangles that run side by side, so their hips would
    // give two parallel ridges. Keep the largest cover as the main block; a cover that sticks out of it on
    // one side becomes a wing whose rectangle runs from its outer end back to the main block's centre line,
    // so its ridge runs along the wing and dives into the main roof (a cross, not two parallel ridges).
    const area = (r: PlanRect) => (r.x1 - r.x0) * (r.z1 - r.z0);
    const main = raw.reduce((a, b) => (area(b) > area(a) ? b : a));
    const EPS = 0.05;
    const span = (r: PlanRect) => Math.min(r.x1 - r.x0, r.z1 - r.z0);
    // Only reshape when the wing stays no wider than the main block, so its ridge sits below the main ridge.
    const wing = (c: PlanRect, w: PlanRect): PlanRect => (span(w) <= span(main) + EPS ? w : c);
    const covers = raw.map((c): PlanRect => {
      if (c === main) return c;
      const inX = c.x0 >= main.x0 - EPS && c.x1 <= main.x1 + EPS;
      const inZ = c.z0 >= main.z0 - EPS && c.z1 <= main.z1 + EPS;
      const overlapX = c.x0 < main.x1 - EPS && c.x1 > main.x0 + EPS;
      const overlapZ = c.z0 < main.z1 - EPS && c.z1 > main.z0 + EPS;
      if (!overlapX || !overlapZ) return c;
      const midX = (main.x0 + main.x1) / 2, midZ = (main.z0 + main.z1) / 2;
      if (inX && !inZ) {
        if (c.z1 > main.z1 + EPS && c.z0 >= main.z0 - EPS) return wing(c, { ...c, z0: Math.min(c.z0, midZ) });
        if (c.z0 < main.z0 - EPS && c.z1 <= main.z1 + EPS) return wing(c, { ...c, z1: Math.max(c.z1, midZ) });
      }
      if (inZ && !inX) {
        if (c.x1 > main.x1 + EPS && c.x0 >= main.x0 - EPS) return wing(c, { ...c, x0: Math.min(c.x0, midX) });
        if (c.x0 < main.x0 - EPS && c.x1 <= main.x1 + EPS) return wing(c, { ...c, x1: Math.max(c.x1, midX) });
      }
      return c;
    });
    const wallTop = Math.max(...topRooms.map((r) => r.center[1] + r.size[1] / 2));
    const OVER = 0.5; // eave overhang
    const FASCIA = 0.09;
    // One pitch for every cover (rise per run, about 27 degrees), lowered just enough that the widest cover
    // stays under 3.2 m; a per-cover cap would break the shared pitch and leave untidy valleys.
    const maxHalf = Math.max(...covers.map((c) => Math.min(c.x1 - c.x0, c.z1 - c.z0) / 2 + OVER), 0.01);
    const PITCH = Math.min(0.5, 3.2 / maxHalf);
    const eaveY = wallTop + FASCIA;
    const skin = pal.roofMats[colour]!;
    const trim = pal.roofTrimMats[colour]!;
    const add = (m: THREE.Mesh) => {
      m.castShadow = true;
      m.receiveShadow = true;
      this.content.add(m);
    };
    for (const r of covers) {
      const W = r.x1 - r.x0 + OVER * 2;
      const D = r.z1 - r.z0 + OVER * 2;
      const cx = (r.x0 + r.x1) / 2;
      const cz = (r.z0 + r.z1) / 2;
      const h = (Math.min(W, D) / 2) * PITCH;
      this.lastRoofPeakY = Math.max(this.lastRoofPeakY ?? -Infinity, eaveY + h + 0.06);
      const roof = new THREE.Mesh(hipRoofGeometry(W, D, h), skin);
      roof.position.set(cx, eaveY, cz);
      add(roof);
      // Warm timber soffit under the overhang, then a thin dark fascia band so the roof reads as a slab.
      const soffit = new THREE.Mesh(this.unitBox, pal.soffitMat);
      soffit.scale.set(W - 0.02, 0.03, D - 0.02);
      soffit.position.set(cx, eaveY - FASCIA + 0.015, cz);
      add(soffit);
      for (const [fx, fz, sx, sz] of [
        [cx, cz - D / 2, W, 0.05], [cx, cz + D / 2, W, 0.05], [cx - W / 2, cz, 0.05, D], [cx + W / 2, cz, 0.05, D],
      ] as const) {
        const fascia = new THREE.Mesh(this.unitBox, trim);
        fascia.scale.set(sx + (sx === 0.05 ? 0 : 0.05), FASCIA, sz + (sz === 0.05 ? 0 : 0.05));
        fascia.position.set(fx, eaveY - FASCIA / 2, fz);
        add(fascia);
      }
      // Row of barrel-tile ends along the four eaves; skipped where another roof covers the spot.
      const others = covers.filter((o) => o !== r);
      const hidden = (x: number, z: number) =>
        others.some((o) => x > o.x0 - OVER + 0.02 && x < o.x1 + OVER - 0.02 && z > o.z0 - OVER + 0.02 && z < o.z1 + OVER - 0.02);
      const ends: THREE.Matrix4[] = [];
      const STEP = 0.16;
      const q = new THREE.Quaternion();
      const one = new THREE.Vector3(1, 1, 1);
      for (const [nx, nz] of [[0, -1], [0, 1], [-1, 0], [1, 0]] as const) {
        const len = nx === 0 ? W : D;
        const n = Math.max(1, Math.floor((len - 0.1) / STEP));
        // half-cylinder axis turned to point out of the eave, curved side up
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(nx, nz));
        for (let i = 0; i < n; i++) {
          const t = -len / 2 + (len - (n - 1) * STEP) / 2 + i * STEP;
          const x = nx === 0 ? cx + t : cx + (nx * W) / 2;
          const z = nx === 0 ? cz + (nz * D) / 2 : cz + t;
          if (hidden(x, z)) continue;
          ends.push(new THREE.Matrix4().compose(new THREE.Vector3(x, eaveY + 0.01, z), q, one));
        }
      }
      if (ends.length) {
        // half-cylinder, 0.13 m across, poking 0.04 m past the eave
        const g = new THREE.CylinderGeometry(0.065, 0.065, 0.08, 8, 1, false, -Math.PI / 2, Math.PI);
        g.rotateX(-Math.PI / 2);
        const inst = new THREE.InstancedMesh(g, trim, ends.length);
        ends.forEach((m, i) => inst.setMatrixAt(i, m));
        inst.castShadow = true;
        this.content.add(inst);
      }
      // Ridge cap along the long axis.
      const ridgeLen = Math.abs(W - D);
      if (ridgeLen > 0.05) {
        const ridge = new THREE.Mesh(this.unitBox, trim);
        ridge.scale.set(W > D ? ridgeLen + 0.1 : 0.12, 0.08, W > D ? 0.12 : ridgeLen + 0.1);
        ridge.position.set(cx, eaveY + h + 0.02, cz);
        add(ridge);
      }
    }
  }

  private addRoofParapet(topRooms: RoomBox[], pal: StudioPalette): void {
    if (!topRooms.length) return;
    const inputs: PlanRect[] = topRooms.map((r) => ({
      x0: r.center[0] - r.size[0] / 2,
      x1: r.center[0] + r.size[0] / 2,
      z0: r.center[2] - r.size[2] / 2,
      z1: r.center[2] + r.size[2] / 2,
    }));
    const { rects, edges } = unionPlanRects(inputs);
    const roofY = Math.max(...topRooms.map((r) => r.center[1] + r.size[1] / 2));

    for (const r of rects) {
      const rw = r.x1 - r.x0;
      const rd = r.z1 - r.z0;
      if (rw <= 0.4 || rd <= 0.4) continue;
      const deck = new THREE.Mesh(this.unitBox, pal.roofDeckMat);
      deck.scale.set(rw, 0.045, rd);
      deck.position.set((r.x0 + r.x1) / 2, roofY + 0.025, (r.z0 + r.z1) / 2);
      deck.receiveShadow = true;
      this.content.add(deck);
    }

    const PARAPET_H = 0.24;
    const PARAPET_T = 0.14;
    this.lastRoofPeakY = Math.max(this.lastRoofPeakY ?? -Infinity, roofY + PARAPET_H + 0.052);
    for (const e of edges) {
      const alongX = Math.abs(e.z1 - e.z0) < 0.001;
      const len = alongX ? Math.abs(e.x1 - e.x0) : Math.abs(e.z1 - e.z0);
      if (len < 0.05) continue;
      const parapet = new THREE.Mesh(this.unitBox, pal.parapetMat);
      parapet.scale.set(alongX ? len + PARAPET_T : PARAPET_T, PARAPET_H, alongX ? PARAPET_T : len + PARAPET_T);
      parapet.position.set((e.x0 + e.x1) / 2, roofY + PARAPET_H / 2 + 0.002, (e.z0 + e.z1) / 2);
      parapet.castShadow = true;
      parapet.receiveShadow = true;
      this.content.add(parapet);

      // Dark stone coping: a slightly wider cap that gives the roof edge a crisp line.
      const COPING_H = 0.05;
      const cap = new THREE.Mesh(this.unitBox, pal.copingMat);
      cap.scale.set(alongX ? len + PARAPET_T + 0.06 : PARAPET_T + 0.06, COPING_H, alongX ? PARAPET_T + 0.06 : len + PARAPET_T + 0.06);
      cap.position.set(parapet.position.x, roofY + PARAPET_H + COPING_H / 2 + 0.002, parapet.position.z);
      cap.castShadow = true;
      cap.receiveShadow = true;
      this.content.add(cap);

      const line = new THREE.LineSegments(this.unitEdges, pal.parapetLineMat);
      line.scale.copy(parapet.scale);
      line.position.copy(parapet.position);
      this.content.add(line);
    }
  }

  private addRoomStudio(box: RoomBox, model: SceneModel, isTopFloor: boolean, pal: StudioPalette, shown: SceneModel["floors"]): void {
    const selected = box.key === this.selectedKey;
    const rawColor = new THREE.Color().setRGB(box.color[0], box.color[1], box.color[2]);

    if (box.error) {
      // Unmistakable high-contrast red alert state stays bold in Studio mode too
      const fill = new THREE.MeshStandardMaterial({
        color: COLORS.error, roughness: 0.72, metalness: 0,
        transparent: true, opacity: 0.58, depthWrite: false,
        emissive: COLORS.error, emissiveIntensity: 0.26,
      });
      const mesh = new THREE.Mesh(this.unitBox, fill);
      mesh.position.set(...box.center);
      mesh.scale.set(...box.size);
      mesh.receiveShadow = true;
      mesh.renderOrder = 2;
      mesh.userData.roomKey = box.key;
      this.content.add(mesh);
      this.pickables.push(mesh);
      this.fills.set(box.key, { material: fill, base: rawColor, error: true });
      const edges = new THREE.LineSegments(this.unitEdges, pal.errorEdgeMat);
      edges.position.copy(mesh.position);
      edges.scale.copy(mesh.scale);
      edges.renderOrder = 3;
      this.content.add(edges);
      this.maybeAddHighlightHalo(box, selected, fill);
      for (const o of box.openings) this.addOpeningStudio(box, o, model, pal);
      return;
    }

    if (box.type === "courtyard" && !box.degenerate) {
      this.addCourtyardStudio(box, selected, pal);
      for (const o of box.openings) this.addOpeningStudio(box, o, model, pal);
      return;
    }

    if (box.type === "atrium" && !box.degenerate) {
      this.addAtriumStudio(box, selected, rawColor, isTopFloor, pal);
      for (const o of box.openings) this.addOpeningStudio(box, o, model, pal);
      return;
    }

    if (!box.degenerate && box.size[0] >= WALL_T * 2 + 0.6 && box.size[2] >= WALL_T * 2 + 0.6) {
      this.addHollowRoomStudio(box, model, selected, rawColor, pal, shown);
      for (const o of box.openings) this.addOpeningStudio(box, o, model, pal);
      return;
    }

    // Harmonized architectural maquette plaster tone
    const maquetteColor = rawColor.clone().lerp(CREAM, 0.9);
    const fill = new THREE.MeshStandardMaterial({
      color: maquetteColor.clone(), roughness: 0.84, metalness: 0.02,
      ...(this.plasterTex ? { map: this.plasterTex } : {}),
    });
    const xray = this.transparentWalls;
    if (xray) { fill.transparent = true; fill.opacity = 0.26; fill.depthWrite = false; }
    const mesh = new THREE.Mesh(this.unitBox, fill);
    mesh.position.set(...box.center);
    mesh.scale.set(...box.size);
    mesh.castShadow = !xray;
    mesh.receiveShadow = true;
    mesh.userData.roomKey = box.key;
    this.content.add(mesh);
    this.pickables.push(mesh);
    this.fills.set(box.key, { material: fill, base: maquetteColor, error: false });
    if (box.key === this.hoveredKey) this.tint(box.key, true);

    const edges = new THREE.LineSegments(this.unitEdges, selected ? pal.selectedEdgeMat : xray ? this.xrayEdge() : pal.softEdgeMat);
    edges.position.copy(mesh.position);
    edges.scale.copy(mesh.scale);
    edges.renderOrder = 3;
    this.content.add(edges);

    this.maybeAddHighlightHalo(box, selected, fill);
    for (const o of box.openings) this.addOpeningStudio(box, o, model, pal);
  }

  /**
   * Ivory card-model shell: four walls with real holes where the windows and doors are, a warm interior
   * floor, an optional ceiling, and decorative miniature furniture. An invisible box stays the pick target.
   */
  private addHollowRoomStudio(box: RoomBox, model: SceneModel, selected: boolean, rawColor: THREE.Color, pal: StudioPalette, shown: SceneModel["floors"]): void {
    const [cx, cy, cz] = box.center;
    const [w, h, d] = box.size;
    const yb = cy - h / 2;
    const yt = cy + h / 2;
    const T = WALL_T;

    // Matte ivory card / plaster: only a faint hint of the program colour survives.
    const wallColor = rawColor.clone().lerp(CREAM, 0.9);
    const fill = this.surfTex.plaster
      ? useWorldUv(new THREE.MeshStandardMaterial({
        color: wallColor.clone(), roughness: 0.95, metalness: 0, map: this.surfTex.plaster,
        // Round 9: the photo plaster's own relief (Poly Haven painted_plaster_wall normal map) so the walls catch light like render.
        ...(this.surfTex.plasterNormal ? { normalMap: this.surfTex.plasterNormal, normalScale: new THREE.Vector2(0.8, 0.8) } : {}),
      }))
      : new THREE.MeshStandardMaterial({
        color: wallColor.clone(), roughness: 0.95, metalness: 0,
        ...(this.plasterTex ? { map: this.plasterTex } : {}),
      });
    // X-ray: the walls become faint glass (and cast no shadow) so the rooms behind and below stay readable.
    const xray = this.transparentWalls;
    if (xray) { fill.transparent = true; fill.opacity = 0.26; fill.depthWrite = false; }
    this.fills.set(box.key, { material: fill, base: wallColor, error: false });

    const pick = new THREE.Mesh(this.unitBox, pal.pickMat);
    pick.position.set(cx, cy, cz);
    pick.scale.set(w, h, d);
    pick.userData.roomKey = box.key;
    this.content.add(pick);
    this.pickables.push(pick);

    const piece = (px: number, py: number, pz: number, sx: number, sy: number, sz: number, mat: THREE.Material, shadow = true): THREE.Mesh => {
      const m = new THREE.Mesh(this.unitBox, mat);
      m.scale.set(sx, sy, sz);
      m.position.set(px, py, pz);
      m.castShadow = shadow && !(xray && mat === fill);
      m.receiveShadow = true;
      m.userData.roomKey = box.key;
      this.content.add(m);
      return m;
    };

    // Holes per wall, in (along, y) coordinates, from the room's own openings that sit on that wall plane.
    type Hole = { a0: number; a1: number; y0: number; y1: number };
    const holes: Record<"north" | "south" | "east" | "west", Hole[]> = { north: [], south: [], east: [], west: [] };
    const planes = { north: cz - d / 2, south: cz + d / 2, west: cx - w / 2, east: cx + w / 2 };
    // An opening is listed on one room only, so a door owned by the neighbour must also cut this room's
    // shared wall; otherwise every internal door looks bricked up from the other side.
    const sameFloor = model.rooms.filter((r) => r.floorLevel === box.floorLevel);
    for (const r of sameFloor) {
      for (const o of r.openings) {
        if (o.invalid) continue;
        const ns = o.wall === "north" || o.wall === "south";
        const planeCoord = ns ? o.center[2] : o.center[0];
        const sides = (ns ? ["north", "south"] : ["east", "west"]) as ("north" | "south" | "east" | "west")[];
        for (const side of sides) {
          if (Math.abs(planeCoord - planes[side]) > 0.35) continue;
          const along = ns ? o.center[0] : o.center[2];
          const ow = ns ? o.size[0] : o.size[2];
          holes[side].push({ a0: along - ow / 2, a1: along + ow / 2, y0: o.center[1] - o.size[1] / 2, y1: o.center[1] + o.size[1] / 2 });
        }
      }
    }

    const wallRun = (side: "north" | "south" | "east" | "west", from: number, to: number, fixed: number) => {
      const alongX = side === "north" || side === "south";
      const hs = holes[side]
        .map((hh) => ({ a0: Math.max(from, hh.a0), a1: Math.min(to, hh.a1), y0: Math.max(yb, hh.y0), y1: Math.min(yt, hh.y1) }))
        .filter((hh) => hh.a1 - hh.a0 > 0.05 && hh.y1 - hh.y0 > 0.05);
      const cuts = Array.from(new Set([from, to, ...hs.flatMap((hh) => [hh.a0, hh.a1])])).sort((a, b) => a - b);
      for (let i = 0; i + 1 < cuts.length; i++) {
        const p0 = cuts[i]!, p1 = cuts[i + 1]!;
        const len = p1 - p0;
        if (len < 0.01) continue;
        const mid = (p0 + p1) / 2;
        const spans = hs.filter((hh) => mid > hh.a0 && mid < hh.a1).map((hh) => [hh.y0, hh.y1] as [number, number]).sort((a, b) => a[0] - b[0]);
        let y = yb;
        const emit = (ya: number, yb2: number) => {
          if (yb2 - ya < 0.01) return;
          const pa = (p0 + p1) / 2;
          if (alongX) piece(pa, (ya + yb2) / 2, fixed, len, yb2 - ya, T, fill);
          else piece(fixed, (ya + yb2) / 2, pa, T, yb2 - ya, len, fill);
        };
        for (const [s0, s1] of spans) {
          if (s0 > y) emit(y, s0);
          y = Math.max(y, s1);
        }
        emit(y, yt);
      }
    };
    wallRun("north", cx - w / 2, cx + w / 2, cz - d / 2 + T / 2);
    wallRun("south", cx - w / 2, cx + w / 2, cz + d / 2 - T / 2);
    wallRun("west", cz - d / 2 + T, cz + d / 2 - T, cx - w / 2 + T / 2);
    wallRun("east", cz - d / 2 + T, cz + d / 2 - T, cx + w / 2 - T / 2);

    // Warm interior floor that glows faintly through the glazing
    const stone = box.type === "lobby" || box.type === "corridor" || box.type === "stair" || box.type === "utility";
    const floorMat = (box.type === "restroom" ? pal.smallTileFloorMat : stone ? pal.stoneFloorMat : pal.parquetFloorMat)
      ?? pal.interiorFloorMat;
    piece(cx, yb + 0.01, cz, w - T * 2, 0.02, d - T * 2, floorMat, false);
    // Painted corner shadow: four strips hugging the walls, overlapping (so darker) in the corners. One draw call.
    {
      const fw = w - T * 2, fd = d - T * 2;
      const sw = Math.min(0.55, fw * 0.3, fd * 0.3);
      if (sw > 0.08) {
        const strips = new THREE.InstancedMesh(this.unitFlat, pal.edgeShadowMat, 4);
        const o = new THREE.Object3D();
        const y = yb + 0.021;
        const put = (i: number, px: number, pz: number, len: number, ry: number) => {
          o.position.set(px, y, pz);
          o.rotation.set(0, ry, 0);
          o.scale.set(len, 1, sw);
          o.updateMatrix();
          strips.setMatrixAt(i, o.matrix);
        };
        put(0, cx, cz - fd / 2 + sw / 2, fw, 0); // north: dark edge (-Z) on the wall
        put(1, cx, cz + fd / 2 - sw / 2, fw, Math.PI);
        put(2, cx + fw / 2 - sw / 2, cz, fd, -Math.PI / 2);
        put(3, cx - fw / 2 + sw / 2, cz, fd, Math.PI / 2);
        strips.renderOrder = 1;
        strips.userData.roomKey = box.key;
        this.content.add(strips);
      }
    }

    // Section reading: if nothing sits directly on top (single-floor filter or exploded view), leave the
    // room open and cap the cut walls in dark poche; otherwise close it with a ceiling.
    const covered = shown.some((f) => f.level > box.floorLevel && Math.abs(f.elevation - yt) < 0.3);
    const realTop = Math.max(...model.floors.map((f) => f.level));
    // A single-floor filter always reads as a plan section, even on the top storey.
    const exposed = shown.length === 1 || (!covered && box.floorLevel !== realTop);
    if (xray) {
      // Lid off: no ceiling and no cut caps, the outline below marks the walls.
    } else if (exposed) {
      const capH = 0.02;
      const capY = yt + capH / 2;
      piece(cx, capY, cz - d / 2 + T / 2, w, capH, T, pal.sectionCutMat, false);
      piece(cx, capY, cz + d / 2 - T / 2, w, capH, T, pal.sectionCutMat, false);
      piece(cx - w / 2 + T / 2, capY, cz, T, capH, d - T * 2, pal.sectionCutMat, false);
      piece(cx + w / 2 - T / 2, capY, cz, T, capH, d - T * 2, pal.sectionCutMat, false);
    } else {
      piece(cx, yt - 0.03, cz, w - T * 2, 0.06, d - T * 2, fill);
    }

    this.addMiniFurniture(box, pal);

    if (box.key === this.hoveredKey) this.tint(box.key, true);

    const edges = new THREE.LineSegments(this.unitEdges, selected ? pal.selectedEdgeMat : xray ? this.xrayEdge() : pal.softEdgeMat);
    edges.position.set(cx, cy, cz);
    edges.scale.set(w, h, d);
    edges.renderOrder = 3;
    this.content.add(edges);

    this.maybeAddHighlightHalo(box, selected, fill);
  }

  /**
   * Purely decorative model furniture keyed by room type. Studio mode only, inset well clear of the walls,
   * skipped in rooms too small to hold it. It is not part of the building data and is never validated.
   */
  private addMiniFurniture(box: RoomBox, pal: StudioPalette): void {
    if (box.type === "stair") { this.addStairSteps(box, pal); return; }
    this.ensureFurniture();
    const [cx, cy, cz] = box.center;
    const [w, h, d] = box.size;
    const margin = WALL_T + 0.3;
    const iw = w - margin * 2;
    const id = d - margin * 2;
    if (iw < 0.9 || id < 0.9 || h < 1.6) return;
    const floorY = cy - h / 2 + 0.02;
    const x0 = cx - iw / 2, z0 = cz - id / 2;
    const longX = iw >= id;

    const tmp = new THREE.Object3D();
    const buckets = new Map<THREE.BufferGeometry, Map<THREE.Material, THREE.Matrix4[]>>();
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, px: number, py: number, pz: number, sx: number, sy: number, sz: number, rotX = 0, quarterTurns = 0) => {
      // Clamp every piece inside the inset rectangle so nothing can pierce a wall. sx/sz are local (pre-rotation)
      // sizes; a quarter turn swaps which one lies along world X.
      const q = ((quarterTurns % 4) + 4) % 4;
      const swap = q % 2 === 1;
      const wx = swap ? sz : sx, wz = swap ? sx : sz;
      const hx = Math.min(wx / 2, iw / 2), hz = Math.min(wz / 2, id / 2);
      const qx = Math.min(Math.max(px, x0 + hx), x0 + iw - hx);
      const qz = Math.min(Math.max(pz, z0 + hz), z0 + id - hz);
      // Batched: pieces sharing geometry+material become one InstancedMesh per room (see flush below), which
      // keeps draw calls low on large buildings / phones.
      tmp.position.set(qx, floorY + py, qz);
      tmp.rotation.set(rotX, (q * Math.PI) / 2, 0);
      tmp.scale.set(swap ? hz * 2 : hx * 2, sy, swap ? hx * 2 : hz * 2);
      tmp.updateMatrix();
      let bucket = buckets.get(geo)?.get(mat);
      if (!bucket) {
        bucket = [];
        if (!buckets.has(geo)) buckets.set(geo, new Map());
        buckets.get(geo)!.set(mat, bucket);
      }
      bucket.push(tmp.matrix.clone());
    };
    const boxP = (mat: THREE.Material, px: number, py: number, pz: number, sx: number, sy: number, sz: number, rotX = 0) =>
      add(this.unitBox, mat, px, py, pz, sx, sy, sz, rotX);
    const table = (px: number, pz: number, sx: number, sz: number, topH = 0.74, kind: FurnitureName = "table") => {
      // Tables stretch to the requested top size (legs stay at the corners); a deep-than-wide request is a
      // quarter turn so the model's long axis follows it.
      const asset = this.furn[kind];
      if (asset) {
        const nh = asset.size[1];
        // Desks keep facing their chair (long side along X) even in a narrow room.
        const turned = sz > sx && kind !== "desk";
        for (const { geo, mat } of asset.parts) {
          if (turned) add(geo, mat, px, nh / 2, pz, sz, nh, sx, 0, 1);
          else add(geo, mat, px, nh / 2, pz, sx, nh, sz);
        }
        add(this.unitFlat, pal.contactShadowMat, px, 0.018, pz, (turned ? sz : sx) * 1.15, 1, (turned ? sx : sz) * 1.15, 0, turned ? 1 : 0);
        return;
      }
      boxP(pal.furnWoodMat, px, topH - 0.025, pz, sx, 0.05, sz);
      const legX = sx / 2 - 0.06;
      boxP(pal.furnGreyMat, px - legX, (topH - 0.05) / 2, pz, 0.05, topH - 0.05, sz * 0.8);
      boxP(pal.furnGreyMat, px + legX, (topH - 0.05) / 2, pz, 0.05, topH - 0.05, sz * 0.8);
    };
    /** Place a loaded CC0 model with its own textures, scaled uniformly by `k` (or, when k is omitted, so its
     *  footprint fits maxW × maxD, never enlarged). `turns` = quarter turns about Y; the models face +Z at 0.
     *  Returns false if not loaded (callers fall back to blocks). */
    const model = (name: FurnitureName, px: number, pz: number, maxW: number, maxD: number, turns = 0, fixedK?: number): boolean => {
      const asset = this.furn[name];
      if (!asset) return false;
      const [nw, nh, nd] = asset.size;
      const swap = turns % 2 !== 0;
      const k = Math.min(fixedK ?? Math.min(1, maxW / nw, maxD / nd), iw / (swap ? nd : nw), id / (swap ? nw : nd));
      for (const { geo, mat } of asset.parts) add(geo, mat, px, (nh * k) / 2, pz, nw * k, nh * k, nd * k, 0, turns);
      // Soft painted contact shadow under the piece so it sits on the floor instead of floating.
      add(this.unitFlat, pal.contactShadowMat, px, 0.018, pz, nw * k * 1.25, 1, nd * k * 1.25, 0, turns);
      return true;
    };
    /** Push a piece with an explicit transform (no inset clamp): wall-hung pictures sit on the wall face itself. */
    const addRaw = (geo: THREE.BufferGeometry, mat: THREE.Material, m: THREE.Matrix4) => {
      let bucket = buckets.get(geo)?.get(mat);
      if (!bucket) {
        bucket = [];
        if (!buckets.has(geo)) buckets.set(geo, new Map());
        buckets.get(geo)!.set(mat, bucket);
      }
      bucket.push(m);
    };
    /** A framed picture on the north (south = true: south) inner wall face, centred on x = px, about eye height. */
    const picture = (px: number, south = false) => {
      const asset = this.furn.frame;
      if (!asset || h < 2.4) return;
      const [fw, fh, fd] = asset.size;
      const wallZ = south ? cz + d / 2 - WALL_T : cz - d / 2 + WALL_T;
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(px, floorY + Math.min(1.75, h - 0.7), wallZ + (south ? -1 : 1) * (fd / 2 + 0.004)),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), south ? Math.PI : 0),
        new THREE.Vector3(fw, fh, fd),
      );
      for (const { geo, mat } of asset.parts) addRaw(geo, mat, m);
    };
    /** A low woven rug (inset-clamped like everything else) under a seating group. */
    const rug = (px: number, pz: number, sx: number, sz: number) => boxP(pal.rugMat, px, 0.006, pz, sx, 0.012, sz);
    const chair = (px: number, pz: number, turns = 2) => {
      if (!model("chair", px, pz, 0.6, 0.7, turns)) boxP(pal.furnIvoryMat, px, 0.23, pz, 0.42, 0.46, 0.42);
    };
    const planter = (px: number, pz: number, r = 0.28) => {
      // Real potted plant, scaled up to roughly 3.2 r tall; the disc + foliage blob only while it loads.
      const plant = this.furn.plant;
      if (plant && model("plant", px, pz, 1, 1, Math.round(px * 3 + pz) & 3, (r * 3.2) / plant.size[1])) return;
      add(this.unitDisc, pal.furnIvoryMat, px, 0.2, pz, r * 2, 0.4, r * 2);
      add(this.unitFoliage, pal.foliageMats[(Math.round(px * 7 + pz * 3) & 3)]!, px, 0.4 + r * 1.1, pz, r * 2.6, r * 2.4, r * 2.6);
    };
    const shelfH = Math.min(1.8, h - 0.45); // always clears the ceiling / section caps
    const shelf = (alongBack: boolean) => {
      // Open bookcase: thin back panel, two sides, five boards, and a few muted "book" blocks per shelf.
      const len = Math.min((alongBack ? iw : id) * 0.6, 2.4);
      const dep = 0.32, t = 0.03;
      // (u = along the wall, v = out from the wall) → world
      const put = (mat: THREE.Material, u: number, y: number, v: number, su: number, sy: number, sv: number) =>
        alongBack ? boxP(mat, cx + u, y, z0 + v, su, sy, sv) : boxP(mat, x0 + v, y, cz + u, sv, sy, su);
      put(pal.furnWoodMat, 0, shelfH / 2, 0.02 + t / 2, len, shelfH, t);
      put(pal.furnWoodMat, -len / 2 + t / 2, shelfH / 2, dep / 2 + 0.02, t, shelfH, dep);
      put(pal.furnWoodMat, len / 2 - t / 2, shelfH / 2, dep / 2 + 0.02, t, shelfH, dep);
      const boards = 5;
      for (let i = 0; i < boards; i++) {
        const y = 0.04 + (i * (shelfH - 0.06)) / (boards - 1);
        put(pal.furnWoodMat, 0, y, dep / 2 + 0.02, len - t * 2, t, dep);
        if (i === boards - 1) continue;
        const gap = (shelfH - 0.06) / (boards - 1);
        const bookMats = [pal.furnIvoryMat, pal.furnGreyMat];
        let u = -len / 2 + t + 0.04;
        let k = i;
        for (;;) {
          const bw = 0.16 + ((k * 7) % 5) * 0.05;
          if (u + bw > len / 2 - t - 0.02) break;
          const bh = gap * (0.55 + ((k * 3) % 4) * 0.08);
          put(bookMats[k % 2]!, u + bw / 2, y + t / 2 + bh / 2, dep * 0.55, bw, bh, dep * 0.7);
          u += bw + 0.03 + ((k * 5) % 3) * 0.12;
          k++;
        }
      }
    };

    switch (box.type) {
      case "office": {
        const nx = Math.max(1, Math.min(4, Math.floor(iw / 1.9)));
        const nz = Math.max(1, Math.min(3, Math.floor(id / 1.8)));
        for (let i = 0; i < nx; i++) {
          for (let k = 0; k < nz; k++) {
            const px = x0 + (iw * (i + 0.5)) / nx;
            const pz = z0 + (id * (k + 0.5)) / nz;
            table(px, pz - 0.15, Math.min(1.4, iw / nx - 0.3), 0.7, 0.74, "desk");
            chair(px, pz + 0.45);
          }
        }
        break;
      }
      case "meeting": {
        const len = Math.min((longX ? iw : id) * 0.7, 4.2);
        const wid = Math.min((longX ? id : iw) * 0.42, 1.2);
        if (longX) table(cx, cz, len, wid); else table(cx, cz, wid, len);
        if (iw > 2) picture(cx);
        const seats = (longX ? id : iw) >= wid + 1.3 ? Math.max(1, Math.floor(len / 0.8)) : 0;
        for (let i = 0; i < seats; i++) {
          const t = -len / 2 + (len * (i + 0.5)) / seats;
          if (longX) { chair(cx + t, cz - wid / 2 - 0.3, 0); chair(cx + t, cz + wid / 2 + 0.3, 2); }
          else { chair(cx - wid / 2 - 0.3, cz + t, 1); chair(cx + wid / 2 + 0.3, cz + t, 3); }
        }
        break;
      }
      case "studio": {
        const n = Math.max(1, Math.min(4, Math.floor((longX ? iw : id) / 1.7)));
        for (let i = 0; i < n; i++) {
          const t = -0.5 + (i + 0.5) / n;
          const px = longX ? cx + t * iw : cx;
          const pz = longX ? cz : cz + t * id;
          // Drafting table: tilted board on a slim stand
          boxP(pal.furnGreyMat, px, 0.42, pz, 0.08, 0.84, 0.5);
          boxP(pal.furnWoodMat, px, 0.9, pz, 1.2, 0.04, 0.8, -0.28);
          chair(px, pz + 0.75);
        }
        if (id > 2.2) shelf(true);
        break;
      }
      case "lobby": {
        // Reception desk against the back, a low round table and a pair of ivory lounge blocks
        boxP(pal.furnWoodMat, cx, 0.53, z0 + 0.45, Math.min(iw * 0.6, 2.6), 1.06, 0.55);
        picture(cx);
        if (id > 2.4 && iw > 2.6) {
          const lz = cz + id * 0.18;
          rug(cx, lz, 2.4, 1.7);
          if (!model("coffee", cx, lz, 0.8, 0.8)) add(this.unitDisc, pal.furnWoodMat, cx, 0.2, lz, 0.8, 0.4, 0.8);
          // Two sofas facing each other across the low table
          if (!model("sofa", cx - 0.85, lz, 1.6, 0.7, 1)) boxP(pal.furnIvoryMat, cx - 0.85, 0.22, lz, 0.7, 0.44, 0.7);
          if (!model("sofa", cx + 0.85, lz, 1.6, 0.7, 3)) boxP(pal.furnIvoryMat, cx + 0.85, 0.22, lz, 0.7, 0.44, 0.7);
        }
        if (iw > 2.6 && id > 2.6) planter(x0 + iw - 0.3, z0 + id - 0.3);
        break;
      }
      case "corridor": {
        const long = longX ? iw : id;
        const n = Math.min(3, Math.floor(long / 3));
        for (let i = 0; i < n; i++) {
          const t = -0.5 + (i + 0.5) / n;
          planter(longX ? cx + t * iw : x0 + 0.3, longX ? z0 + 0.3 : cz + t * id, 0.22);
        }
        break;
      }
      case "restroom": {
        boxP(pal.furnIvoryMat, cx, 0.42, z0 + 0.25, Math.min(iw * 0.7, 1.8), 0.84, 0.5);
        break;
      }
      case "utility": {
        shelf(true);
        if (iw > 2) shelf(false);
        break;
      }
      default: {
        // Lounge / library corner: round table with stools and a bookshelf
        const tr = Math.min(1.0, iw * 0.5, id * 0.5);
        // A small dining-height table so the 1 m chairs read right; round disc while models load.
        if (iw > 2.2 && id > 2.2) rug(cx, cz, Math.min(iw * 0.7, 2.6), Math.min(id * 0.6, 1.8));
        if (iw > 2) picture(cx, true);
        if (!model("table", cx, cz, tr * 1.3, tr * 0.8)) add(this.unitDisc, pal.furnWoodMat, cx, 0.36, cz, Math.min(1.0, iw * 0.5), 0.72, Math.min(1.0, id * 0.5));
        if (iw > 2.6 && id > 1.8) {
          chair(cx - tr * 0.65 - 0.35, cz, 1);
          chair(cx + tr * 0.65 + 0.35, cz, 3);
          shelf(true);
        }
        break;
      }
    }
    for (const [geo, byMat] of buckets) {
      for (const [mat, ms] of byMat) {
        const inst = new THREE.InstancedMesh(geo, mat, ms.length);
        ms.forEach((m, n) => inst.setMatrixAt(n, m));
        inst.instanceMatrix.needsUpdate = true;
        inst.computeBoundingSphere();
        inst.receiveShadow = true;
        this.content.add(inst);
      }
    }
  }

  /**
   * Stair rooms: the same step blocks the glTF export writes (core `stairSteps`), climbing the drawn storey
   * inside the walls, plus a glass shaft in the lift bay when the room has one. Decorative like the furniture.
   */
  private addStairSteps(box: RoomBox, pal: StudioPalette): void {
    if (box.degenerate) return;
    const [, cy, cz] = box.center;
    const [w, h, d] = box.size;
    const floorY = cy - h / 2;
    const inner = { x: box.x + WALL_T, y: -cz - d / 2 + WALL_T, width: w - WALL_T * 2, depth: d - WALL_T * 2, hasLift: box.hasLift };
    if (inner.width < 0.6 || inner.depth < 0.6 || h < 1.6) return;
    // The lift bay follows the full room (as in the glTF export), not the inner rect.
    const liftFits = Math.max(w, d) >= 5;
    const steps = stairSteps(inner, h, liftFits);
    const mat = pal.stoneFloorMat ?? pal.furnGreyMat;
    const inst = new THREE.InstancedMesh(this.unitBox, mat, steps.length);
    const o = new THREE.Object3D();
    steps.forEach((st, i) => {
      // plan y runs to scene -z
      o.position.set(st.x + st.w / 2, floorY + st.top / 2, -(st.y + st.d / 2));
      o.scale.set(st.w, st.top, st.d);
      o.updateMatrix();
      inst.setMatrixAt(i, o.matrix);
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.castShadow = true;
    inst.receiveShadow = true;
    this.content.add(inst);
    if (!box.hasLift) return;
    // The bay stairSteps left free at the far end of the long side.
    const alongX = inner.width >= inner.depth;
    const len = alongX ? inner.width : inner.depth;
    if (!liftFits) return;
    const shaft = new THREE.Mesh(this.unitBox, pal.glassMat);
    const bay = 2 - 0.1;
    if (alongX) {
      shaft.position.set(inner.x + len - bay / 2 - 0.05, floorY + h / 2, -(inner.y + inner.depth / 2));
      shaft.scale.set(bay, h, inner.depth - 0.1);
    } else {
      shaft.position.set(inner.x + inner.width / 2, floorY + h / 2, -(inner.y + len - bay / 2 - 0.05));
      shaft.scale.set(inner.width - 0.1, h, bay);
    }
    this.content.add(shaft);
  }

  private addCourtyardStudio(box: RoomBox, selected: boolean, pal: StudioPalette): void {
    const [cx, cy, cz] = box.center;
    const [w, h, d] = box.size;
    const floorY = cy - h / 2;

    // Stone courtyard paving (also serves as the pickable surface)
    const pavingColor = new THREE.Color(COLORS.courtyardStone);
    const pavingMat = new THREE.MeshStandardMaterial({ color: pavingColor.clone(), roughness: 0.9 });
    const paving = new THREE.Mesh(this.unitBox, pavingMat);
    paving.scale.set(w, 0.14, d);
    paving.position.set(cx, floorY + 0.07, cz);
    paving.receiveShadow = true;
    paving.userData.roomKey = box.key;
    this.content.add(paving);
    this.pickables.push(paving);
    this.fills.set(box.key, { material: pavingMat, base: pavingColor, error: false });
    if (box.key === this.hoveredKey) this.tint(box.key, true);

    // Subtle planting strip border / dwarf garden wall along perimeter
    const wallH = Math.min(0.68, h * 0.4);
    const wallT = 0.14;
    const walls: [number, number, number, number][] = [
      [cx, cz - d / 2 + wallT / 2, w, wallT],
      [cx, cz + d / 2 - wallT / 2, w, wallT],
      [cx - w / 2 + wallT / 2, cz, wallT, Math.max(d - wallT * 2, 0.1)],
      [cx + w / 2 - wallT / 2, cz, wallT, Math.max(d - wallT * 2, 0.1)],
    ];
    // Round 12: once the outdoor set is loaded addTerraces decks the whole yard and rails its open edges,
    // so the dwarf garden walls, tree and bench give way to it.
    const decked = !!this.terrace.set && w >= 0.8 && d >= 0.8; // same size gate as addTerraces
    for (const [wx, wz, sw, sd] of decked ? [] : walls) {
      const dwarf = new THREE.Mesh(this.unitBox, pal.courtyardWallMat);
      dwarf.scale.set(sw, wallH, sd);
      dwarf.position.set(wx, floorY + 0.14 + wallH / 2, wz);
      dwarf.castShadow = true;
      dwarf.receiveShadow = true;
      dwarf.userData.roomKey = box.key;
      this.content.add(dwarf);
      this.pickables.push(dwarf);
    }

    // Courtyard miniature architectural tree + timber bench when large enough
    if (!decked && w >= 2.2 && d >= 2.2) {
      const tx = cx + w * 0.22;
      const tz = cz - d * 0.22;
      this.addSculptedTree(tx, floorY + 0.14, tz, Math.min(2.6, h * 0.95), false, 0, pal);

      if (!decked) {
        const bench = new THREE.Mesh(this.unitBox, pal.woodDoorMat);
        bench.scale.set(Math.min(1.4, w * 0.35), 0.34, 0.42);
        bench.position.set(cx - w * 0.2, floorY + 0.14 + 0.17, cz + d * 0.2);
        bench.castShadow = true;
        bench.receiveShadow = true;
        this.content.add(bench);
      }
    }

    if (selected) {
      const sel = new THREE.LineSegments(this.unitEdges, pal.selectedEdgeMat);
      sel.scale.set(w + 0.12, Math.max(wallH + 0.22, 0.9), d + 0.12);
      sel.position.set(cx, floorY + (wallH + 0.14) / 2, cz);
      sel.renderOrder = 4;
      this.content.add(sel);
    }
  }

  private addAtriumStudio(box: RoomBox, selected: boolean, rawColor: THREE.Color, isTopFloor: boolean, pal: StudioPalette): void {
    const atriumTint = rawColor.clone().lerp(new THREE.Color(COLORS.atriumGlass), 0.68);
    const fill = new THREE.MeshStandardMaterial({
      color: atriumTint.clone(), roughness: 0.16, metalness: 0.15,
      transparent: true, opacity: 0.46, depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.unitBox, fill);
    mesh.position.set(...box.center);
    mesh.scale.set(...box.size);
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    mesh.userData.roomKey = box.key;
    this.content.add(mesh);
    this.pickables.push(mesh);
    this.fills.set(box.key, { material: fill, base: atriumTint, error: false });
    if (box.key === this.hoveredKey) this.tint(box.key, true);

    const frame = new THREE.LineSegments(this.unitEdges, selected ? pal.selectedEdgeMat : pal.atriumFrameMat);
    frame.position.copy(mesh.position);
    frame.scale.copy(mesh.scale);
    frame.renderOrder = 3;
    this.content.add(frame);

    if (isTopFloor && !this.transparentWalls && box.size[0] >= 2 && box.size[2] >= 2) { // x-ray: no skylight ribs left floating
      const topY = box.center[1] + box.size[1] / 2 + 0.025;
      const ribs = 3;
      for (let i = 1; i < ribs; i++) {
        const t = -0.5 + i / ribs;
        const rib = new THREE.Mesh(this.unitBox, pal.frameMat);
        rib.scale.set(box.size[0], 0.05, 0.06);
        rib.position.set(box.center[0], topY, box.center[2] + t * box.size[2]);
        this.content.add(rib);
      }
    }

    this.maybeAddHighlightHalo(box, selected, fill);
  }

  private addOpeningStudio(box: RoomBox, o: OpeningMark, model: SceneModel, pal: StudioPalette): void {
    if (o.invalid) {
      const mark = new THREE.Mesh(this.unitBox, pal.errorOpeningMat);
      mark.position.set(...o.center);
      mark.scale.set(...o.size);
      mark.renderOrder = 5;
      const frame = new THREE.LineSegments(this.unitEdges, pal.errorEdgeMat);
      frame.position.copy(mark.position);
      frame.scale.copy(mark.scale);
      frame.renderOrder = 6;
      this.content.add(mark, frame);
      return;
    }

    const ns = o.wall === "north" || o.wall === "south";
    const nx = o.wall === "east" ? 1 : o.wall === "west" ? -1 : 0;
    const nz = o.wall === "south" ? 1 : o.wall === "north" ? -1 : 0;

    const [ox, oy, oz] = o.center;
    const ow = ns ? o.size[0] : o.size[2];
    const oh = o.size[1];
    const depth = 0.16;

    const addPiece = (sx: number, sy: number, sz: number, dx: number, dy: number, dz: number, mat: THREE.Material) => {
      const m = new THREE.Mesh(this.unitBox, mat);
      m.scale.set(Math.max(sx, 0.02), Math.max(sy, 0.02), Math.max(sz, 0.02));
      m.position.set(ox + dx, oy + dy, oz + dz);
      m.castShadow = false;
      m.receiveShadow = true;
      m.renderOrder = 5;
      this.content.add(m);
    };

    const frameThick = Math.min(0.04, ow * 0.12, oh * 0.12);

    if (o.kind === "window") {
      const glassThick = 0.09;
      addPiece(ns ? Math.max(ow - frameThick * 2, 0.04) : glassThick, Math.max(oh - frameThick * 2, 0.04), ns ? glassThick : Math.max(ow - frameThick * 2, 0.04), 0, 0, 0, pal.glassMat);

      addPiece(ns ? ow : depth, frameThick, ns ? depth : ow, 0, oh / 2 - frameThick / 2, 0, pal.frameMat);
      addPiece(ns ? ow : depth, frameThick, ns ? depth : ow, 0, -oh / 2 + frameThick / 2, 0, pal.frameMat);
      const jambOffset = ow / 2 - frameThick / 2;
      addPiece(ns ? frameThick : depth, oh, ns ? depth : frameThick, ns ? -jambOffset : 0, 0, ns ? 0 : -jambOffset, pal.frameMat);
      addPiece(ns ? frameThick : depth, oh, ns ? depth : frameThick, ns ? jambOffset : 0, 0, ns ? 0 : jambOffset, pal.frameMat);

      if (ow >= 1.5) {
        const divs = Math.max(2, Math.min(4, Math.round(ow / 1.1)));
        for (let i = 1; i < divs; i++) {
          const offsetAlong = -ow / 2 + (ow * i) / divs;
          addPiece(
            ns ? 0.03 : depth * 0.92,
            Math.max(oh - frameThick * 2, 0.04),
            ns ? depth * 0.92 : 0.03,
            ns ? offsetAlong : 0, 0, ns ? 0 : offsetAlong,
            pal.frameMat,
          );
        }
      }

      if (oh >= 1.7) {
        addPiece(ns ? ow - frameThick * 2 : depth * 0.9, 0.04, ns ? depth * 0.9 : ow - frameThick * 2, 0, oh * 0.16, 0, pal.frameMat);
      }

      // Round 9: on façade windows a proper stone sill and lintel (wider than the opening, standing proud of the wall)
      // so the openings read as built rather than cut. Exterior = nothing but sky / courtyard just outside the wall.
      const probe = 0.3;
      const [px, pz] = [ox + nx * probe, oz + nz * probe];
      const exterior = !model.rooms.some((r) => r.floorLevel === box.floorLevel && !r.degenerate && r.type !== "courtyard"
        && Math.abs(px - r.center[0]) < r.size[0] / 2 && Math.abs(pz - r.center[2]) < r.size[2] / 2);
      if (exterior) {
        // Perpendicular span [a, b] measured outward from the wall's outer face (o.center sits on the room edge = outer face).
        const stone = (a: number, b: number, h: number, dy: number) => {
          const t = b - a, mid = (a + b) / 2;
          addPiece(ns ? ow + 0.14 : t, h, ns ? t : ow + 0.14, nx * mid, dy, nz * mid, pal.sillMat);
        };
        stone(-0.04, 0.09, 0.06, -oh / 2 - 0.03);
        stone(-0.02, 0.035, 0.09, oh / 2 + 0.045);
        return;
      }
      const sillOverhang = 0.055;
      addPiece(
        ns ? ow + 0.08 : depth + sillOverhang * 2,
        0.055,
        ns ? depth + sillOverhang * 2 : ow + 0.08,
        nx * sillOverhang * 0.5, -oh / 2 - 0.015, nz * sillOverhang * 0.5,
        pal.sillMat,
      );
      return;
    }

    addPiece(ns ? ow : depth, frameThick, ns ? depth : ow, 0, oh / 2 - frameThick / 2, 0, pal.frameMat);
    const doorJamb = ow / 2 - frameThick / 2;
    addPiece(ns ? frameThick : depth, oh, ns ? depth : frameThick, ns ? -doorJamb : 0, 0, ns ? 0 : -doorJamb, pal.frameMat);
    addPiece(ns ? frameThick : depth, oh, ns ? depth : frameThick, ns ? doorJamb : 0, 0, ns ? 0 : doorJamb, pal.frameMat);

    const innerW = Math.max(ow - frameThick * 2, 0.1);
    const innerH = Math.max(oh - frameThick, 0.2);

    if (ow >= 1.45) {
      addPiece(ns ? innerW : 0.09, innerH, ns ? 0.09 : innerW, 0, -frameThick / 2, 0, pal.glassMat);
      addPiece(ns ? 0.055 : depth * 0.88, innerH, ns ? depth * 0.88 : 0.055, 0, -frameThick / 2, 0, pal.frameMat);
      addPiece(ns ? innerW : depth * 0.82, 0.22, ns ? depth * 0.82 : innerW, 0, -oh / 2 + 0.11, 0, pal.frameMat);
    } else {
      addPiece(ns ? innerW : 0.1, innerH, ns ? 0.1 : innerW, 0, -frameThick / 2, 0, pal.woodDoorMat);
      const handleAlong = innerW * 0.28;
      addPiece(
        ns ? 0.032 : 0.14, 0.28, ns ? 0.14 : 0.032,
        ns ? handleAlong : nx * 0.015, -0.05, ns ? nz * 0.015 : handleAlong,
        pal.brassMat,
      );
    }

    const lowestVisible = Math.min(...model.floors.filter((f) => f.visible).map((f) => f.elevation));
    if (o.kind === "door" && Math.abs(oy - oh / 2 - lowestVisible) < 0.35) {
      this.groundDoors.push({ x: ox, z: oz, half: ow / 2 + 0.08, alongX: ns });
    }
    const onPerimeter =
      (o.wall === "south" && Math.abs(oz) < 0.3) ||
      (o.wall === "north" && Math.abs(oz + model.footprint.depth) < 0.3) ||
      (o.wall === "west" && Math.abs(ox) < 0.3) ||
      (o.wall === "east" && Math.abs(ox - model.footprint.width) < 0.3);
    if (onPerimeter && Math.abs(box.floorLevel === 0 ? oy - oh / 2 - lowestVisible : 99) < 0.35) {
      if (o.kind === "door") this.entrances.push({ x: ox, z: oz, nx, nz });
      addPiece(
        ns ? ow + 0.12 : 0.26, 0.06, ns ? 0.26 : ow + 0.12,
        nx * 0.14, -oh / 2 + 0.03, nz * 0.14,
        pal.sillMat,
      );
    }
  }

  /** Exterior dressing of the ground floor: a sandstone base course along every outside wall (gaps at doors) and a
   *  row of low clipped shrubs in front of it, skipping doors and the entrance forecourts. */
  private addFacadeLandscape(model: SceneModel, shown: SceneModel["floors"], plinthTop: number, pal: StudioPalette): void {
    if (!shown.length) return;
    const lowest = Math.min(...shown.map((f) => f.elevation));
    const groundLevel = shown.find((f) => f.elevation === lowest)!.level;
    const inputs: PlanRect[] = model.rooms
      .filter((r) => r.floorLevel === groundLevel && !r.degenerate && !r.error && r.type !== "courtyard")
      .map((r) => ({
        x0: r.center[0] - r.size[0] / 2,
        x1: r.center[0] + r.size[0] / 2,
        z0: r.center[2] - r.size[2] / 2,
        z1: r.center[2] + r.size[2] / 2,
      }));
    if (!inputs.length) return;
    const { edges } = unionPlanRects(inputs);
    const inside = (x: number, z: number) => inputs.some((r) => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1);
    // Courtyard walls face paving and a dwarf wall, so they get neither base course nor shrubs.
    // Also a courtyard from a lower storey: an upper floor viewed alone keeps its notch (and terrace) bed-free.
    const yards = model.courtyards?.filter((c) => c.floorLevel <= groundLevel) ?? model.rooms
      .filter((r) => r.floorLevel === groundLevel && !r.degenerate && r.type === "courtyard")
      .map((r) => ({ x0: r.center[0] - r.size[0] / 2, x1: r.center[0] + r.size[0] / 2, z0: r.center[2] - r.size[2] / 2, z1: r.center[2] + r.size[2] / 2 }));
    const inYard = (x: number, z: number) => yards.some((r) => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1);

    const { width: w, depth: d } = model.footprint;
    const span = Math.max(w, d);
    const pad = Math.min(Math.max(span * 0.24, 3.4), 7.2);
    const onDeck = (x: number, z: number) => x > -pad + 0.6 && x < w + pad - 0.6 && z < pad - 0.6 && z > -d - pad + 0.6;

    const BASE_H = 0.55;
    const BASE_OUT = 0.07;
    const SHRUB_OFF = 0.62;
    const SHRUB_STEP = 1.25;

    for (const e of edges) {
      const alongX = Math.abs(e.z1 - e.z0) < 0.001;
      const a0 = alongX ? Math.min(e.x0, e.x1) : Math.min(e.z0, e.z1);
      const a1 = alongX ? Math.max(e.x0, e.x1) : Math.max(e.z0, e.z1);
      if (a1 - a0 < 0.05) continue;
      const line = alongX ? e.z0 : e.x0; // fixed perpendicular coordinate
      const mid = (a0 + a1) / 2;
      const at = (along: number, perp: number): [number, number] => (alongX ? [along, perp] : [perp, along]);
      const inPlus = inside(...at(mid, line + 0.2));
      const inMinus = inside(...at(mid, line - 0.2));
      if (inPlus === inMinus) continue;
      const out = inPlus ? -1 : 1;
      if (inYard(...at(mid, line + out * 0.2))) continue;

      // Door gaps on this wall line, as [from, to] along the edge.
      const gaps = this.groundDoors
        .filter((g) => g.alongX === alongX && Math.abs((alongX ? g.z : g.x) - line) < 0.35)
        .map((g) => [(alongX ? g.x : g.z) - g.half, (alongX ? g.x : g.z) + g.half] as const);

      if (pal.stoneBaseMat) {
        const pieces: [number, number][] = [[a0, a1]];
        for (const [g0, g1] of gaps) {
          for (let i = pieces.length - 1; i >= 0; i--) {
            const [p0, p1] = pieces[i]!;
            if (g1 <= p0 || g0 >= p1) continue;
            pieces.splice(i, 1, ...([[p0, g0], [g1, p1]] as [number, number][]).filter(([q0, q1]) => q1 - q0 > 0.08));
          }
        }
        for (const [p0, p1] of pieces) {
          const len = p1 - p0;
          // Wrap the corners: extend by the band's own thickness so neighbouring runs meet without a notch.
          const ext = BASE_OUT;
          const band = new THREE.Mesh(this.unitBox, pal.stoneBaseMat);
          band.scale.set(alongX ? len + ext * 2 : BASE_OUT, BASE_H, alongX ? BASE_OUT : len + ext * 2);
          const [bx, bz] = at((p0 + p1) / 2, line + out * BASE_OUT / 2);
          band.position.set(bx, lowest + BASE_H / 2, bz);
          band.castShadow = true;
          band.receiveShadow = true;
          this.content.add(band);
        }
      }

      // Round 11: gravel drip strip between the base course and the planting bed, cut at doors and entrance plazas.
      if (pal.gravelMat) {
        const GW = 0.4, g0w = BASE_OUT, g1w = BASE_OUT + GW;
        const cuts: (readonly [number, number])[] = gaps.map(([c0, c1]) => [c0 - 0.15, c1 + 0.15] as const);
        // Same entrances that get a plaza in addEntourage (deduplicated, at most three).
        const plazaSeen = new Set<string>();
        const plazas = this.entrances.filter((en) => {
          const key = `${en.nx},${en.nz},${Math.round(en.x)},${Math.round(en.z)}`;
          if (plazaSeen.has(key) || plazaSeen.size >= 3) return false;
          plazaSeen.add(key);
          return true;
        });
        for (const en of plazas) {
          if ((en.nz !== 0) !== alongX || Math.abs((alongX ? en.z : en.x) - line) > 0.35) continue;
          const c = alongX ? en.x : en.z;
          cuts.push([c - PLAZA_W / 2, c + PLAZA_W / 2]);
        }
        // Run past the corner by the strip width only where that ground is outside the house (outer corners)
        // and no door or entrance plaza on the meeting wall comes near the corner.
        const free = (along: number) => {
          const [fx, fz] = at(along, line + out * (g0w + g1w) / 2);
          if (inside(fx, fz) || inYard(fx, fz)) return false;
          return !plazas.some((en) => Math.hypot(en.x - fx, en.z - fz) < PLAZA_W / 2 + 0.6)
            && !this.groundDoors.some((g) => Math.hypot(g.x - fx, g.z - fz) < g.half + 0.8);
        };
        const s0 = free(a0 - g1w / 2) ? a0 - g1w : a0;
        const s1 = free(a1 + g1w / 2) ? a1 + g1w : a1;
        let pieces: [number, number][] = [[s0, s1]];
        for (const [c0, c1] of cuts) {
          pieces = pieces.flatMap(([p0, p1]) => (c1 <= p0 || c0 >= p1 ? [[p0, p1]] : ([[p0, c0], [c1, p1]] as [number, number][]).filter(([q0, q1]) => q1 - q0 > 0.15)));
        }
        for (const [p0, p1] of pieces) {
          const len = p1 - p0;
          const strip = new THREE.Mesh(this.unitBox, pal.gravelMat);
          strip.scale.set(alongX ? len : GW, 0.03, alongX ? GW : len);
          const [gx, gz] = at((p0 + p1) / 2, line + out * (g0w + g1w) / 2);
          strip.position.set(gx, plinthTop + 0.006, gz); // 2 cm proud of the lawn
          strip.receiveShadow = true;
          this.content.add(strip);
        }
      }

      // Shrubs, evenly spaced and centred on the run.
      const n = Math.floor((a1 - a0 - 0.6) / SHRUB_STEP) + 1;
      if (n < 1) continue;
      const start = mid - ((n - 1) * SHRUB_STEP) / 2;
      for (let i = 0; i < n; i++) {
        const along = start + i * SHRUB_STEP;
        if (gaps.some(([g0, g1]) => along > g0 - 0.9 && along < g1 + 0.9)) continue;
        const [sx, sz] = at(along, line + out * SHRUB_OFF);
        // Test the shrub's full width too, so it never cuts into a wall at an inside corner.
        const [lx, lz] = at(along - 0.55, line + out * SHRUB_OFF);
        const [rx, rz] = at(along + 0.55, line + out * SHRUB_OFF);
        if (!onDeck(sx, sz) || inside(sx, sz) || inside(lx, lz) || inside(rx, rz)) continue;
        const nearPlaza = this.entrances.some((en) => (en.nz !== 0
          ? Math.abs(sx - en.x) < PLAZA_W / 2 + 0.5 && (sz - en.z) * en.nz > -0.3 && (sz - en.z) * en.nz < PLAZA_D + 0.5
          : Math.abs(sz - en.z) < PLAZA_W / 2 + 0.5 && (sx - en.x) * en.nx > -0.3 && (sx - en.x) * en.nx < PLAZA_D + 0.5));
        if (nearPlaza) continue;
        if (this.bushes.length && this.flowers.length) {
          // Round 9: ready-made Kenney Nature Kit plants (CC0) in their own colours: one bush per bed spot with
          // three or four flowers in front and beside it. Deterministic pick / rotation from the spot position.
          const seed = Math.abs(Math.round(sx * 7 + sz * 3));
          const bush = this.bushes[seed % this.bushes.length]!;
          this.placeKit(bush, sx, sz, plinthTop, 0.55 + 0.1 * (seed % 3), seed * 1.3);
          const nFl = 3 + (seed & 1);
          for (let k = 0; k < nFl; k++) {
            const da = (k - (nFl - 1) / 2) * 0.34 + 0.05 * (((seed + k) % 3) - 1);
            const dd = 0.32 + 0.08 * ((seed + k * 5) % 3);
            const [fx, fz] = at(along + da, line + out * (SHRUB_OFF + dd));
            if (!onDeck(fx, fz) || inside(fx, fz)) continue;
            const fl = this.flowers[(seed + k * 4) % this.flowers.length]!;
            this.placeKit(fl, fx, fz, plinthTop, 0.3 + 0.1 * ((seed + k) % 3), seed * 0.7 + k * 2.399);
          }
          continue;
        }
        // Flower clump (round 7): a low leafy mound with flower heads on top, in three deterministic kinds so
        // the bed reads as planted rather than a row of identical balls: 0 low mound, 1 tall spikes, 2 mixed.
        const seed = Math.abs(Math.round(sx * 7 + sz * 3));
        const kind = seed % 3;
        const leafH = kind === 1 ? 0.42 : 0.3 + (seed & 3) * 0.04;
        const mound = new THREE.Mesh(this.unitFoliage, pal.shrubMats[seed & 3]!);
        mound.scale.set(0.9, leafH, 0.9);
        mound.position.set(sx, plinthTop + leafH * 0.4, sz);
        mound.castShadow = true;
        mound.receiveShadow = true;
        this.content.add(mound);
        const heads = 6 + (seed % 3);
        const nf = pal.flowerMats.length;
        for (let k = 0; k < heads; k++) {
          const ang = seed * 1.7 + k * 2.399;
          const rr = k === 0 ? 0 : 0.16 + 0.14 * ((k * 37 + seed) % 3) / 2;
          const mat = pal.flowerMats[(kind === 2 ? seed + k : seed) % nf]!;
          const head = new THREE.Mesh(this.unitFoliage, mat);
          if (kind === 1) {
            const sh = 0.4 + 0.12 * ((k + seed) % 3);
            head.scale.set(0.13, sh, 0.13);
            head.position.set(sx + Math.cos(ang) * rr, plinthTop + leafH * 0.55 + sh * 0.5, sz + Math.sin(ang) * rr);
          } else {
            const fs = 0.22 + 0.05 * ((k + seed) & 1);
            head.scale.set(fs, fs * 0.75, fs);
            head.position.set(sx + Math.cos(ang) * rr, plinthTop + leafH * (0.92 - rr) + 0.05 * (k & 1), sz + Math.sin(ang) * rr);
          }
          head.castShadow = false;
          head.receiveShadow = true;
          this.content.add(head);
        }
      }
    }
  }

  /**
   * Round 11: stone quoins on every outside corner of each shown storey. Courses 0.32 m high alternate a long
   * (0.45 m) and a short (0.26 m) face, standing 2.5 cm proud of the plaster with a thin joint between courses;
   * on the ground floor they start above the stone base course. One InstancedMesh of unit boxes.
   */
  private addQuoins(model: SceneModel, shown: SceneModel["floors"], pal: StudioPalette): void {
    if (!pal.quoinMat || !shown.length) return;
    const lowest = Math.min(...shown.map((f) => f.elevation));
    const BASE_H = 0.55, COURSE = 0.32, JOINT = 0.018, D = 0.025, LONG = 0.45, SHORT = 0.26;
    const mats: THREE.Matrix4[] = [];
    const q = new THREE.Quaternion();
    const add = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) =>
      mats.push(new THREE.Matrix4().compose(new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), q,
        new THREE.Vector3(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0))));
    for (const f of shown) {
      const boxes = model.rooms.filter((r) => r.floorLevel === f.level && !r.degenerate && !r.error && r.type !== "courtyard");
      const rects: PlanRect[] = boxes.map((r) => ({
        x0: r.center[0] - r.size[0] / 2, x1: r.center[0] + r.size[0] / 2,
        z0: r.center[2] - r.size[2] / 2, z1: r.center[2] + r.size[2] / 2,
      }));
      if (!rects.length) continue;
      const inside = (x: number, z: number) => rects.findIndex((r) => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1);
      const seen = new Set<string>();
      for (const e of unionPlanRects(rects).edges) {
        for (const [px, pz] of [[e.x0, e.z0], [e.x1, e.z1]] as const) {
          const key = `${px.toFixed(3)},${pz.toFixed(3)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          // Outside corner: exactly one of the four diagonal quadrants is inside the storey.
          const E = 0.05;
          const quads = ([[1, 1], [1, -1], [-1, 1], [-1, -1]] as const).map(([sx, sz]) => ({ sx, sz, i: inside(px + sx * E, pz + sz * E) }));
          const ins = quads.filter((k) => k.i >= 0);
          if (ins.length !== 1) continue;
          const { sx, sz, i } = ins[0]!;
          const room = boxes[i]!;
          const y0 = f.elevation === lowest ? f.elevation + BASE_H + 0.02 : f.elevation + 0.02;
          const top = room.center[1] + room.size[1] / 2;
          const n = Math.floor((top - y0) / COURSE);
          for (let k = 0; k < n; k++) {
            const yb = y0 + k * COURSE, yt = yb + COURSE - JOINT;
            const lx = k % 2 ? SHORT : LONG, lz = k % 2 ? LONG : SHORT;
            // Face along x (outward normal -sz), wrapping the corner by D; face along z (outward normal -sx).
            add(px - sx * D, px + sx * lx, yb, yt, pz, pz - sz * D);
            add(px, px - sx * D, yb, yt, pz, pz + sz * lz);
          }
        }
      }
    }
    if (!mats.length) return;
    const inst = new THREE.InstancedMesh(this.unitBox, pal.quoinMat, mats.length);
    mats.forEach((m, i) => inst.setMatrixAt(i, m));
    inst.castShadow = true;
    inst.receiveShadow = true;
    this.content.add(inst);
  }

  /** Round 12 terraces: every courtyard notch is decked over whole on every storey, so each floor plan reads as a
   *  complete square and all terraces are identical (same deck, same glass balustrade on the open edges, same table
   *  set and planter in the same spot). Ground floor: timber deck on the courtyard paving; upper storeys: a slab
   *  filling the notch. Display only, nothing in the plan changes. Waits for the Poly Haven set so a half-furnished
   *  terrace never shows. */
  private addTerraces(model: SceneModel, shown: SceneModel["floors"], pal: StudioPalette): void {
    const set = this.terrace.set;
    if (!set || !shown.length) return;
    const rectOf = (r: RoomBox): PlanRect => ({
      x0: r.center[0] - r.size[0] / 2, x1: r.center[0] + r.size[0] / 2,
      z0: r.center[2] - r.size[2] / 2, z1: r.center[2] + r.size[2] / 2,
    });
    const yards = model.courtyards ?? [];
    if (!yards.length) return;
    let deckMat: THREE.MeshStandardMaterial | null = null;
    let railGlass: THREE.MeshStandardMaterial | null = null;
    let steelMat: THREE.MeshStandardMaterial | null = null;
    let roofGlass: THREE.MeshStandardMaterial | null = null;
    const steel = () => {
      if (!steelMat) {
        steelMat = new THREE.MeshStandardMaterial({ color: 0x3b3f43, roughness: 0.45, metalness: 0.5 });
        this.transientMats.push(steelMat);
      }
      return steelMat;
    };
    const deck = () => {
      if (!deckMat) {
        deckMat = this.surfTex.deck
          ? useWorldUv(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, map: this.surfTex.deck }))
          : new THREE.MeshStandardMaterial({ color: COLORS.timberDoor, roughness: 0.75 });
        this.transientMats.push(deckMat);
      }
      return deckMat;
    };
    const box = (mat: THREE.Material, sx: number, sy: number, sz: number, x: number, y: number, z: number) => {
      const m = new THREE.Mesh(this.unitBox, mat);
      m.scale.set(sx, sy, sz);
      m.position.set(x, y, z);
      m.castShadow = true;
      m.receiveShadow = true;
      this.content.add(m);
      return m;
    };
    const roomsOn = (level: number) =>
      model.rooms.filter((r) => r.floorLevel === level && !r.degenerate && r.type !== "courtyard").map(rectOf);
    for (const yard of yards) {
      const Y: PlanRect = yard;
      const yw = Y.x1 - Y.x0, yd = Y.z1 - Y.z0;
      if (yw < 0.8 || yd < 0.8) continue;
      const overlaps = (r: PlanRect) => Math.min(r.x1, Y.x1) - Math.max(r.x0, Y.x0) > 0.05 && Math.min(r.z1, Y.z1) - Math.max(r.z0, Y.z0) > 0.05;
      // One layout per yard, worked out from the yard's own storey and reused on every storey above.
      // Sides: x0 / x1 / z0 / z1 edge of the yard; a side is "open" (gets a rail) unless rooms front at least half of it.
      const baseRooms = roomsOn(yard.floorLevel);
      const frontage = (alongX: boolean, at: number, inward: 1 | -1) => {
        let len = 0;
        for (const r of baseRooms) {
          const face = alongX ? (inward === 1 ? r.z1 : r.z0) : (inward === 1 ? r.x1 : r.x0);
          if (Math.abs(face - at) > 0.06) continue;
          len += Math.max(0, Math.min(alongX ? r.x1 : r.z1, alongX ? Y.x1 : Y.z1) - Math.max(alongX ? r.x0 : r.z0, alongX ? Y.x0 : Y.z0));
        }
        return len;
      };
      const openX0 = frontage(false, Y.x0, 1) < yd * 0.5, openX1 = frontage(false, Y.x1, -1) < yd * 0.5;
      const openZ0 = frontage(true, Y.z0, 1) < yw * 0.5, openZ1 = frontage(true, Y.z1, -1) < yw * 0.5;
      const cx = (Y.x0 + Y.x1) / 2, cz = (Y.z0 + Y.z1) / 2;
      const RAIL_H = 1.0, IN = 0.06; // rail sits just inside the yard edge
      // Planter in the outer corner (both adjoining sides open), else none.
      const px = openX1 ? Y.x1 - 0.65 : openX0 ? Y.x0 + 0.65 : null;
      const pz = openZ1 ? Y.z1 - 0.65 : openZ0 ? Y.z0 + 0.65 : null;
      const longX = yw >= yd;
      const setLong = Math.max(set.size[0], set.size[2]);
      const furnish = Math.min(yw, yd) >= 1.6 && Math.max(yw, yd) >= 2.0;
      // Steel posts (round 13): at the outer corner(s) where two open sides meet; else at the ends of the open sides.
      const corners: [number, number][] = [];
      for (const [x, ox] of [[Y.x0, openX0], [Y.x1, openX1]] as [number, boolean][])
        for (const [z, oz] of [[Y.z0, openZ0], [Y.z1, openZ1]] as [number, boolean][]) if (ox && oz) corners.push([x, z]);
      if (!corners.length) {
        for (const [x, ox] of [[Y.x0, openX0], [Y.x1, openX1]] as [number, boolean][]) if (ox) corners.push([x, Y.z0], [x, Y.z1]);
        for (const [z, oz] of [[Y.z0, openZ0], [Y.z1, openZ1]] as [number, boolean][]) if (oz) corners.push([Y.x0, z], [Y.x1, z]);
      }
      const POST = 0.12;
      const postAt = ([x, z]: [number, number]): [number, number] =>
        [x === Y.x0 ? x + POST / 2 : x - POST / 2, z === Y.z0 ? z + POST / 2 : z - POST / 2];
      let topFloor: { f: SceneModel["floors"][number]; top: number } | null = null;
      for (const f of shown) {
        if (f.level < yard.floorLevel) continue;
        const ground = f.level === yard.floorLevel;
        if (!ground) {
          if (!roomsOn(f.level).length) continue;
          // The storey (or one in between) builds over the notch, or that storey has its own yard there: no terrace.
          if (model.rooms.some((r) => r.floorLevel > yard.floorLevel && r.floorLevel <= f.level && !r.degenerate && r.type !== "courtyard" && overlaps(rectOf(r)))) continue;
          if (yards.some((o) => o !== yard && o.floorLevel > yard.floorLevel && o.floorLevel <= f.level && overlaps(o))) continue;
        }
        let top: number;
        if (ground) {
          top = f.elevation + 0.14 + 0.06; // timber deck on the courtyard paving (addCourtyardStudio)
          box(deck(), yw, 0.06, yd, cx, top - 0.03, cz);
        } else {
          const SLAB = 0.15;
          top = f.elevation;
          // 4 mm thinner and 6 mm lower than the floor slab so the faces it shares with the slab overhang don't z-fight.
          box(pal.slabMat, yw, SLAB - 0.004, yd, cx, top - 0.006 - (SLAB - 0.004) / 2, cz);
          box(deck(), yw - 0.04, 0.03, yd - 0.04, cx, top + 0.012, cz);
        }
        if (!railGlass) {
          railGlass = new THREE.MeshStandardMaterial({ color: 0xeef3f4, roughness: 0.55, metalness: 0, transparent: true, opacity: 0.62, depthWrite: false });
          this.transientMats.push(railGlass);
        }
        // Frosted glass panels (~1.2 m) between slim steel posts, dark steel handrail, on the open edges only
        // (the sides against rooms stay open to the house). Round 13, after Cora's reference photo.
        const rail = (x0: number, x1: number, z0: number, z1: number) => {
          const alongX = x1 - x0 >= z1 - z0, len = Math.max(x1 - x0, z1 - z0);
          const n = Math.max(1, Math.round(len / 1.2)), seg = len / n, P = 0.045, GAP = 0.03;
          const at = (t: number): [number, number] => (alongX ? [x0 + t, z0] : [x0, z0 + t]);
          for (let i = 0; i <= n; i++) {
            const [px2, pz2] = at(Math.min(Math.max(i * seg, P / 2), len - P / 2));
            box(steel(), P, RAIL_H - 0.04, P, px2, top + (RAIL_H - 0.04) / 2, pz2);
          }
          for (let i = 0; i < n; i++) {
            const pl = seg - P - GAP * 2, [gx, gz] = at((i + 0.5) * seg), ph = RAIL_H - 0.2;
            box(railGlass!, alongX ? pl : 0.02, ph, alongX ? 0.02 : pl, gx, top + 0.08 + ph / 2, gz).castShadow = false;
          }
          const [hx, hz] = at(len / 2);
          box(steel(), alongX ? len + 0.02 : 0.06, 0.045, alongX ? 0.06 : len + 0.02, hx, top + RAIL_H - 0.022, hz);
        };
        const zx0 = Y.x0 + (openX0 ? IN : 0), zx1 = Y.x1 - (openX1 ? IN : 0); // corners meet without stubs
        if (openZ0) rail(zx0, zx1, Y.z0 + IN, Y.z0 + IN);
        if (openZ1) rail(zx0, zx1, Y.z1 - IN, Y.z1 - IN);
        if (openX0) rail(Y.x0 + IN, Y.x0 + IN, Y.z0 + (openZ0 ? IN : 0), Y.z1 - (openZ1 ? IN : 0));
        if (openX1) rail(Y.x1 - IN, Y.x1 - IN, Y.z0 + (openZ0 ? IN : 0), Y.z1 - (openZ1 ? IN : 0));
        // Steel posts up to just under the next storey's slab; the top storey's posts are placed by addGlassCanopy.
        if (topFloor) {
          const prev = topFloor, h = prev.f.elevation + prev.f.height - 0.16 - prev.top;
          for (const c of corners) { const [x, z] = postAt(c); box(steel(), POST, h, POST, x, prev.top + h / 2, z); }
        }
        topFloor = { f, top };
        if (!furnish) continue;
        // Table set in the middle, long axis along the yard's longer side; planter in the outer corner when it clears the set.
        this.placeKit(set, cx, cz, top, set.size[1], longX ? Math.PI / 2 : 0, 9);
        const planter = this.terrace.planter;
        if (planter && px !== null && pz !== null && (longX ? yw : yd) >= setLong + 2.5) {
          // Shift along the long side so it sits past the end of the set.
          const ppx = longX ? px : (openX1 ? Y.x1 - 0.45 : Y.x0 + 0.45);
          const ppz = longX ? (openZ1 ? Y.z1 - 0.45 : Y.z0 + 0.45) : pz;
          this.placeKit(planter, ppx, ppz, top, planter.size[1], longX ? 0 : Math.PI / 2, 9);
        }
      }
      if (topFloor && !this.transparentWalls && (openX0 || openX1 || openZ0 || openZ1)) this.addGlassCanopy(Y, topFloor.f, topFloor.top, { openX0, openX1, openZ0, openZ1 }, steel(), () => {
        if (!roofGlass) {
          roofGlass = new THREE.MeshStandardMaterial({ color: 0xd6e8ee, roughness: 0.06, metalness: 0.1, transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide });
          this.transientMats.push(roofGlass);
        }
        return roofGlass;
      }, corners.map(postAt), POST);
    }
  }

  /** Round 13: steel-framed glass canopy over the top terrace of a yard (after Cora's reference photo): perimeter
   *  beams, rafters every ~0.9 m running down the slope, one clear glass sheet, falling ~3° away from the house
   *  towards the open side with the shorter span. Posts from the top terrace run up to meet it. */
  private addGlassCanopy(Y: PlanRect, f: SceneModel["floors"][number], deckTop: number,
    open: { openX0: boolean; openX1: boolean; openZ0: boolean; openZ1: boolean },
    steel: THREE.Material, glass: () => THREE.Material, posts: [number, number][], POST: number): void {
    const yw = Y.x1 - Y.x0, yd = Y.z1 - Y.z0, cx = (Y.x0 + Y.x1) / 2, cz = (Y.z0 + Y.z1) / 2;
    const xOpen = open.openX0 || open.openX1, zOpen = open.openZ0 || open.openZ1;
    // Slope along x or z, falling towards the open side; with both open, run down the shorter span.
    const slopeX = xOpen && (!zOpen || yw <= yd);
    const sign = slopeX ? (open.openX1 ? 1 : -1) : (open.openZ1 ? 1 : -1);
    const span = slopeX ? yw : yd, cross = slopeX ? yd : yw;
    const tilt = (3 * Math.PI) / 180;
    const hiY = f.elevation + f.height - 0.1; // house side tucks just under the eave line
    const g = new THREE.Group();
    g.position.set(cx, hiY - Math.tan(tilt) * span / 2, cz);
    // Rotate about the horizontal axis across the slope so the +sign side goes down.
    g.rotation.set(slopeX ? 0 : sign * tilt, 0, slopeX ? -sign * tilt : 0);
    const add = (mat: THREE.Material, sx: number, sy: number, sz: number, x: number, y: number, z: number, shadow = true) => {
      const m = new THREE.Mesh(this.unitBox, mat);
      m.scale.set(sx, sy, sz);
      m.position.set(x, y, z);
      m.castShadow = shadow;
      m.receiveShadow = true;
      g.add(m);
    };
    const B = 0.1, BH = 0.14; // beam width / depth
    // Local frame: u along the slope (x if slopeX), v across it.
    const put = (mat: THREE.Material, su: number, sy: number, sv: number, u: number, y: number, v: number, shadow = true) =>
      slopeX ? add(mat, su, sy, sv, u, y, v, shadow) : add(mat, sv, sy, su, v, y, u, shadow);
    put(steel, span, BH, B, 0, -BH / 2, -cross / 2 + B / 2);
    put(steel, span, BH, B, 0, -BH / 2, cross / 2 - B / 2);
    put(steel, B, BH, cross, -span / 2 + B / 2, -BH / 2, 0);
    put(steel, B, BH, cross, span / 2 - B / 2, -BH / 2, 0);
    const n = Math.max(1, Math.round(cross / 0.9));
    for (let i = 1; i < n; i++) put(steel, span - B * 2, 0.09, 0.05, 0, -0.045, -cross / 2 + (cross * i) / n);
    put(glass(), span + 0.06, 0.02, cross + 0.06, 0, 0.012, 0, false);
    this.content.add(g);
    // Posts on the top terrace: from the deck up to the beam underside at their spot.
    for (const [x, z] of posts) {
      const t = slopeX ? (x - cx) * sign : (z - cz) * sign; // + towards the low side
      const beamBottom = g.position.y - Math.tan(tilt) * t - BH;
      const from = deckTop;
      if (beamBottom - from > 0.02) {
        const m = new THREE.Mesh(this.unitBox, steel);
        m.scale.set(POST, beamBottom - from, POST);
        m.position.set(x, (from + beamBottom) / 2, z);
        m.castShadow = true;
        this.content.add(m);
      }
    }
  }

  /** Drop a loaded model asset (normalised parts, see loadModel) standing on `y0`, scaled uniformly to `height`. */
  private placeKit(kit: ModelAsset, x: number, z: number, y0: number, height: number, rotY: number, maxW = 0.95): void {
    const [nw, nh, nd] = kit.size;
    // Uniform scale to the target height, capped so wide bushes stay within ~0.95 m of bed (spots are 1.25 m apart).
    const k = Math.min(height / Math.max(nh, 1e-3), maxW / Math.max(nw, nd, 1e-3));
    const g = new THREE.Group();
    const hh = nh * k;
    g.position.set(x, y0 + hh / 2, z);
    g.rotation.y = rotY;
    for (const { geo, mat } of kit.parts) {
      const m = new THREE.Mesh(geo, mat);
      m.scale.set(nw * k, hh, nd * k);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    }
    this.content.add(g);
  }

  /** Architectural-model entourage: matte white 1:1 scale figures (≈1.75 m) and pale paths from each ground-floor
   *  entrance to the deck edge, so the maquette reads at human scale. Deterministic placement (no randomness). */
  private addEntourage(model: SceneModel, plinthTop: number, pal: StudioPalette): void {
    const { width: w, depth: d } = model.footprint;
    const span = Math.max(w, d);
    const pad = Math.min(Math.max(span * 0.24, 3.4), 7.2);
    let pathMat: THREE.MeshStandardMaterial | null = null;
    // Capsule stand-ins only until the Kenney figures load (created lazily so nothing leaks when unused).
    let figMat: THREE.MeshStandardMaterial | null = null;
    let bodyGeo: THREE.CapsuleGeometry | null = null;
    let headGeo: THREE.SphereGeometry | null = null;

    let figN = 0;
    const figure = (x: number, z: number, scale: number, faceX = 0, faceZ = 1) => {
      const kit = this.figures.length ? this.figures[figN++ % this.figures.length]! : null;
      if (kit) {
        // Kenney chibi figure (CC0) in its own colours; native ~0.79 units tall → ~1.45 m (chibi proportions read chunky any taller), faces +Z at 0.
        const k = 1.85 * scale;
        const [nw, nh, nd] = kit.size;
        const g = new THREE.Group();
        g.position.set(x, plinthTop + (nh * k) / 2, z);
        g.rotation.y = Math.atan2(faceX, faceZ);
        for (const { geo, mat } of kit.parts) {
          const m = new THREE.Mesh(geo, mat);
          m.scale.set(nw * k, nh * k, nd * k);
          m.castShadow = true;
          m.receiveShadow = true;
          g.add(m);
        }
        this.content.add(g);
        return;
      }
      figMat ??= new THREE.MeshStandardMaterial({ color: 0xf7f5f0, roughness: 0.75, metalness: 0 });
      bodyGeo ??= new THREE.CapsuleGeometry(0.17, 1.15, 4, 10);
      headGeo ??= new THREE.SphereGeometry(0.115, 12, 10);
      const body = new THREE.Mesh(bodyGeo, figMat);
      body.scale.setScalar(scale);
      body.position.set(x, plinthTop + (0.17 + 0.575) * scale, z);
      const head = new THREE.Mesh(headGeo, figMat);
      head.scale.setScalar(scale);
      head.position.set(x, plinthTop + (0.17 * 2 + 1.15 + 0.1) * scale, z);
      for (const m of [body, head]) { m.castShadow = true; m.receiveShadow = true; this.content.add(m); }
    };

    const seen = new Set<string>();
    let placed = 0;
    for (const e of this.entrances) {
      const key = `${e.nx},${e.nz},${Math.round(e.x)},${Math.round(e.z)}`;
      if (seen.has(key) || placed >= 3) continue;
      seen.add(key);
      // Path: from the façade out to just inside the deck edge.
      const len = pad - (pal.lawnMat ? 0.28 : 0.35);
      const ns = e.nz !== 0;
      if (pal.plazaMat) {
        // Cobbled forecourt at the door, then a cobbled walk out to the deck edge.
        const plazaW = PLAZA_W;
        const plazaD = Math.min(PLAZA_D, len);
        const plaza = new THREE.Mesh(this.unitBox, pal.plazaMat);
        plaza.scale.set(ns ? plazaW : plazaD, 0.02, ns ? plazaD : plazaW);
        plaza.position.set(e.x + e.nx * plazaD / 2, plinthTop + 0.012, e.z + e.nz * plazaD / 2);
        plaza.receiveShadow = true;
        this.content.add(plaza);
        const walk = new THREE.Mesh(this.unitBox, pal.plazaMat);
        walk.scale.set(ns ? 1.6 : len, 0.02, ns ? len : 1.6);
        walk.position.set(e.x + e.nx * len / 2, plinthTop + 0.011, e.z + e.nz * len / 2);
        walk.receiveShadow = true;
        this.content.add(walk);
      } else {
        pathMat ??= new THREE.MeshStandardMaterial({ color: 0xe9e3d8, roughness: 0.9, metalness: 0 });
        const path = new THREE.Mesh(this.unitBox, pathMat);
        path.scale.set(ns ? 1.3 : len, 0.025, ns ? len : 1.3);
        path.position.set(e.x + e.nx * len / 2, plinthTop + 0.013, e.z + e.nz * len / 2);
        path.receiveShadow = true;
        this.content.add(path);
      }
      // Two figures beside the path: one near the door, one further out.
      const sx = ns ? 1 : 0;
      const sz = ns ? 0 : 1;
      // One walking in towards the door, one heading out.
      figure(e.x + e.nx * 1.4 + sx * 0.95, e.z + e.nz * 1.4 + sz * 0.95, 1, -e.nx, -e.nz);
      figure(e.x + e.nx * (len * 0.7) - sx * 1.0, e.z + e.nz * (len * 0.7) - sz * 1.0, 0.97, e.nx, e.nz);
      placed++;
    }
    if (placed === 0) {
      // No exterior door known: a pair standing at the south-west corner still gives the scale cue.
      figure(-pad * 0.35, pad * 0.35, 1, 1, 0);
      figure(-pad * 0.35 + 0.55, pad * 0.35 + 0.2, 0.95, -1, 0);
    }
  }

  private addContextTrees(model: SceneModel, plinthTop: number, pal: StudioPalette): void {
    const { width: w, depth: d } = model.footprint;
    const span = Math.max(w, d);
    const pad = Math.min(Math.max(span * 0.24, 3.4), 7.2);
    const isJacaranda = /sydney|jacaranda/i.test(model.buildingName);

    const candidates: [number, number, number][] = [
      [-pad * 0.52, -d * 0.18, 0.95],
      [-pad * 0.48, -d * 0.82, 1.05],
      [w * 0.18, pad * 0.52, 0.88],
      [w * 0.82, pad * 0.50, 1.0],
      [w + pad * 0.52, -d * 0.24, 1.02],
      [w + pad * 0.48, -d * 0.80, 0.92],
      [w * 0.25, -d - pad * 0.52, 0.9],
      [w * 0.78, -d - pad * 0.48, 1.0],
    ];

    const clearance = 1.45;
    let count = 0;
    for (let i = 0; i < candidates.length && count < 6; i++) {
      const [tx, tz, scale] = candidates[i]!;
      if (tx < -pad + 0.85 || tx > w + pad - 0.85 || tz < -d - pad + 0.85 || tz > pad - 0.85) continue;
      // Keep clear of entrance paths and their cobbled forecourts (laid by addEntourage from the same entrance list).
      const onPath = this.entrances.some((e) => {
        const along = e.nz !== 0 ? Math.abs(tx - e.x) : Math.abs(tz - e.z);
        const out = e.nz !== 0 ? (tz - e.z) * e.nz : (tx - e.x) * e.nx;
        return out > -0.5 && (along < 1.6 || (along < PLAZA_W / 2 + 1.2 && out < PLAZA_D + 1.2));
      });
      if (onPath) continue;
      const hitsRoom = model.rooms.some((r) => {
        const minX = r.center[0] - r.size[0] / 2 - clearance;
        const maxX = r.center[0] + r.size[0] / 2 + clearance;
        const minZ = r.center[2] - r.size[2] / 2 - clearance;
        const maxZ = r.center[2] + r.size[2] / 2 + clearance;
        return tx >= minX && tx <= maxX && tz >= minZ && tz <= maxZ;
      });
      if (hitsRoom) continue;
      const height = Math.min(Math.max(span * 0.21, 3.2), 5.0) * scale;
      this.addSculptedTree(tx, plinthTop, tz, height, isJacaranda, i, pal);
      count++;
    }
  }

  /** Two-phase lazy loader for maquette assets (13 surface textures + 27 GLBs) with per-item progress:
   *  Stage 1 installs the small surface textures as soon as they settle so real plaster/tile/wood materials
   *  are already underneath as the gold streams descend; Stage 2 installs all GLBs, warms shader compilation,
   *  and notifies `onSceneReady`. Any failure keeps procedural fallbacks. */
  private ensureFurniture(): void {
    if (this.furnLoad) return;
    this.furnLoadProgress = 0;
    this.furnLoad = Promise.all([
      import("./furnitureAssets.js"),
      import("three/examples/jsm/loaders/GLTFLoader.js"),
      import("three/examples/jsm/utils/BufferGeometryUtils.js"),
    ])
      .then(async ([{ FURNITURE_URLS, SURFACE_URLS, FIGURE_URLS, FLOWER_URLS, BUSH_URLS, TERRACE_URLS }, { GLTFLoader }, { mergeGeometries }]) => {
        const texEntries = Object.entries(SURFACE_URLS) as [SurfaceName, string][];
        const furnEntries = Object.entries(FURNITURE_URLS) as [FurnitureName, string][];
        const terraceEntries = Object.entries(TERRACE_URLS) as [TerraceName, string][];
        const totalCount =
          texEntries.length +
          furnEntries.length +
          FIGURE_URLS.length +
          FLOWER_URLS.length +
          BUSH_URLS.length +
          terraceEntries.length;
        let loadedCount = 0;
        const track = <T,>(p: Promise<T>): Promise<T> =>
          p.finally(() => {
            if (this.disposed) return;
            loadedCount++;
            this.furnLoadProgress = Math.min(1, loadedCount / Math.max(totalCount, 1));
          });

        const ok = <T,>(rs: PromiseSettledResult<T>[]) =>
          rs.flatMap((r) => {
            if (r.status === "fulfilled") return [r.value];
            console.warn("maquette asset unavailable, keeping fallback", r.reason);
            return [];
          });

        const texLoader = new THREE.TextureLoader();
        // metres covered by one tile of each texture
        const tileM: Record<SurfaceName, number> = { plaster: 2.5, parquet: 2.0, stoneTiles: 1.9, smallTiles: 1.7, lawn: 3.0, plaza: 1.1, stoneBase: 1.6, roofTiles: 4.0, roofNormal: 4.0, plasterNormal: 2.5, deck: 2.0, gravel: 1.2, quoin: 1.0 };
        const texs = Promise.allSettled(
          texEntries.map(([name, url]) =>
            track(
              texLoader.loadAsync(url).then((t) => {
                t.colorSpace = name === "roofNormal" || name === "plasterNormal" ? THREE.NoColorSpace : THREE.SRGBColorSpace;
                t.wrapS = t.wrapT = THREE.RepeatWrapping;
                t.repeat.set(1 / tileM[name], 1 / tileM[name]);
                t.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
                return [name, t] as const;
              }),
            ),
          ),
        );

        // Stage 1: install surface textures as soon as they settle, rebuilding silently under the live reveal uniforms
        const stage1 = texs.then((texResults) => {
          const surfaces = ok(texResults);
          if (this.disposed) {
            surfaces.forEach(([, t]) => t.dispose());
            return;
          }
          for (const [name, t] of surfaces) this.surfTex[name] = t;
          this.texturesReady = true;
          if (this.model && this.style === "studio") this.rebuild();
        });

        const loader = new GLTFLoader();
        const loadModel = async (url: string): Promise<ModelAsset> => {
          const gltf = await loader.loadAsync(url);
          gltf.scene.updateMatrixWorld(true);
          const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
          gltf.scene.traverse((o) => {
            const m = o as THREE.Mesh;
            if (!m.isMesh || Array.isArray(m.material)) return;
            const g = m.geometry.clone();
            for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal" && k !== "uv") g.deleteAttribute(k);
            g.applyMatrix4(m.matrixWorld);
            if (!g.index) g.setIndex([...Array(g.attributes.position!.count).keys()]);
            if (!byMat.has(m.material)) byMat.set(m.material, []);
            byMat.get(m.material)!.push(g);
            m.geometry.dispose();
          });
          const parts: ModelAsset["parts"] = [];
          for (const [mat, gs] of byMat) {
            // A mesh without UVs would make the merge fail for its whole material group: give it zero UVs.
            for (const g of gs) if (!g.attributes.uv) g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position!.count * 2), 2));
            const geo = gs.length === 1 ? gs[0]! : mergeGeometries(gs, false);
            if (gs.length > 1) gs.forEach((g) => g.dispose());
            if (!geo) {
              // Free what this model already built before giving up (the piece falls back to blocks).
              parts.forEach((p) => p.geo.dispose());
              for (const m of byMat.keys()) { (m as THREE.MeshStandardMaterial).map?.dispose(); m.dispose(); }
              throw new Error(`model ${url}: could not merge`);
            }
            const sm = mat as THREE.MeshStandardMaterial;
            sm.metalness = 0;
            sm.roughness = Math.max(sm.roughness, 0.7);
            if (sm.map) sm.map.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
            sm.userData.persistent = true;
            geo.userData.modelAsset = true; // shared across rebuilds; freed only in dispose()
            parts.push({ geo, mat });
          }
          if (!parts.length) throw new Error(`model ${url}: no meshes`);
          // One shared normalisation so the parts stay assembled.
          const bb = new THREE.Box3();
          for (const { geo } of parts) { geo.computeBoundingBox(); bb.union(geo.boundingBox!); }
          const size = bb.getSize(new THREE.Vector3());
          const c = bb.getCenter(new THREE.Vector3());
          for (const { geo } of parts) {
            geo.translate(-c.x, -c.y, -c.z);
            geo.scale(1 / Math.max(size.x, 1e-3), 1 / Math.max(size.y, 1e-3), 1 / Math.max(size.z, 1e-3));
            geo.computeBoundingBox();
            geo.computeBoundingSphere();
          }
          return { parts, size: [size.x, size.y, size.z] };
        };

        // Stage 2: all 27 GLBs load in parallel with per-item progress tracking
        const [loadedR, figR, flR, buR, teR] = await Promise.all([
          Promise.allSettled(furnEntries.map(([name, url]) => track(loadModel(url).then((a) => [name, a] as const)))),
          Promise.allSettled(FIGURE_URLS.map((u) => track(loadModel(u)))),
          Promise.allSettled(FLOWER_URLS.map((u) => track(loadModel(u)))),
          Promise.allSettled(BUSH_URLS.map((u) => track(loadModel(u)))),
          Promise.allSettled(terraceEntries.map(([name, url]) => track(loadModel(url).then((a) => [name, a] as const)))),
        ]);
        await stage1;

        const loaded = ok(loadedR);
        const figs = ok(figR);
        const fls = ok(flR);
        const bus = ok(buR);
        const tes = ok(teR);
        if (this.disposed) {
          for (const a of [...loaded.map(([, a]) => a), ...tes.map(([, a]) => a), ...figs, ...fls, ...bus]) {
            a.parts.forEach(({ geo, mat }) => { geo.dispose(); (mat as THREE.MeshStandardMaterial).map?.dispose(); mat.dispose(); });
          }
          return;
        }
        for (const [name, a] of loaded) this.furn[name] = a;
        this.figures = figs;
        // Kenney's "grass" leaf colour reads mint next to the photo lawn: deepen it to a garden green (flower petals untouched).
        for (const a of [...fls, ...bus]) for (const { mat } of a.parts) if (mat.name === "grass") (mat as THREE.MeshStandardMaterial).color.set(0x4f8a3c);
        this.flowers = fls;
        this.bushes = bus;
        for (const [name, a] of tes) this.terrace[name] = a;
        this.texturesReady = true;
        this.furnReady = true;
        this.furnLoadProgress = 1;
        if (this.furnSafetyTimer !== null) {
          window.clearTimeout(this.furnSafetyTimer);
          this.furnSafetyTimer = null;
        }
        if (this.model && this.style === "studio") {
          this.rebuild();
          try { this.renderer.compile(this.scene, this.camera); } catch { /* headless/mock context */ }
        }
        this.callbacks.onSceneReady?.(true);
        this.maybeStartDeferredTrees();
      })
      .catch((err) => {
        if (this.disposed) return;
        console.warn("maquette furniture unavailable, keeping box furniture", err);
        this.texturesReady = true;
        this.furnReady = true;
        this.furnLoadProgress = 1;
        if (this.furnSafetyTimer !== null) {
          window.clearTimeout(this.furnSafetyTimer);
          this.furnSafetyTimer = null;
        }
        this.callbacks.onSceneReady?.(true);
        this.maybeStartDeferredTrees();
      });

    // Safety cap: if a request hangs forever, release the plaster hold after 8 s and show what we have.
    this.furnSafetyTimer = window.setTimeout(() => {
      this.furnSafetyTimer = null;
      if (this.disposed || this.furnReady) return;
      this.texturesReady = true;
      this.furnReady = true;
      this.furnLoadProgress = 1;
      this.callbacks.onSceneReady?.(true);
      this.maybeStartDeferredTrees();
    }, this.revealConfig.safetyTimeoutMs);
  }

  /** Lazy-load ez-tree (≈4 MB with embedded bark/leaf textures) only when a studio scene first needs trees,
   *  build three variants once, then rebuild so the placeholder puffs are swapped for real trees. Failure keeps
   *  the sculpted fallback. */
  private ensureTrees(): void {
    if (this.treeLoad) return;
    this.treeLoad = import("@dgreenheck/ez-tree")
      .then(({ Tree }) => {
        if (this.disposed) return;
        const presets: [string, number][] = [["Ash Small", 11], ["Oak Small", 23], ["Oak Small", 41]];
        this.treeProtos = presets.map(([name, seed]) => {
          const t = new Tree();
          t.loadPreset(name as never);
          t.options.seed = seed;
          // Fuller diorama crowns (round 7): the stock presets read as bare twigs at maquette scale.
          t.options.leaves.count = Math.round(t.options.leaves.count * 1.8);
          t.options.leaves.size *= 1.35;
          t.generate();
          const box = new THREE.Box3().setFromObject(t);
          t.userData.height = Math.max(box.max.y - box.min.y, 0.01);
          t.traverse((o) => {
            o.userData.sharedTree = true;
            const m = o as THREE.Mesh;
            if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; }
          });
          return t;
        });
        // Bark/leaf textures decode asynchronously from embedded data URLs; swap trees in only once they are
        // ready, otherwise the static (render-on-dirty) scene would show bare black branches.
        const texs: THREE.Texture[] = [];
        for (const t of this.treeProtos) t.traverse((o) => {
          const mat = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
          if (!mat) return;
          for (const k of ["map", "normalMap", "roughnessMap", "aoMap", "alphaMap"] as const) {
            const tex = (mat as unknown as Record<string, THREE.Texture | null>)[k];
            if (tex && !texs.includes(tex)) texs.push(tex);
          }
        });
        const ready = () => texs.every((tex) => {
          const img = tex.image as HTMLImageElement | undefined;
          return !!img && (img.complete === undefined || (img.complete && img.naturalWidth > 0));
        });
        return new Promise<void>((resolve) => {
          const t0 = performance.now();
          const poll = () => {
            if (this.disposed) return resolve();
            if (ready()) return resolve();
            if (performance.now() - t0 > 8000) {
              // Slow decode: keep the sculpted fallback for now; swap trees in as soon as every image lands.
              let left = texs.length;
              const late = () => { if (--left <= 0 && !this.disposed) { this.treeProtosReady = true; if (this.model && this.style === "studio") this.rebuild(); } };
              texs.forEach((tex) => {
                const img = tex.image as HTMLImageElement | undefined;
                if (img && img.complete && img.naturalWidth > 0) late();
                else if (img && img.addEventListener) img.addEventListener("load", late, { once: true });
                else setTimeout(() => { tex.needsUpdate = true; late(); }, 1000);
              });
              return;
            }
            setTimeout(poll, 100);
          };
          poll();
        });
      })
      .then(() => {
        if (this.disposed || !this.treeProtos) return;
        this.treeProtosReady = true;
        if (this.model && this.style === "studio") this.rebuild();
      })
      .catch((err) => {
        console.warn("ez-tree unavailable, keeping sculpted trees", err);
      });
  }

  private addSculptedTree(x: number, baseY: number, z: number, height: number, jacaranda: boolean, seed: number, pal: StudioPalette): void {
    if (this.treeProtos && this.treeProtosReady) {
      const proto = this.treeProtos[seed % this.treeProtos.length]!;
      const tree = new THREE.Group();
      proto.traverse((o) => {
        const pm = o as THREE.Mesh;
        if (!pm.isMesh || !pm.geometry.getAttribute("position")) return;
        const m = new THREE.Mesh(pm.geometry, pm.material);
        m.userData.sharedTree = true;
        m.castShadow = true;
        m.receiveShadow = true;
        tree.add(m);
      });
      const k = height / (proto.userData.height as number);
      tree.scale.setScalar(k);
      tree.rotation.y = seed * 2.399;
      tree.position.set(x, baseY, z);
      this.content.add(tree);
      return;
    }
    if (this.shouldDeferTrees()) {
      this.treesDeferred = true;
    } else {
      this.ensureTrees();
    }
    // Model-maker's tree: a slim dowel trunk and a loose cluster of muted sage puffs. "Jacaranda" stays mostly
    // green with a single dusty pink-grey accent puff, never a saturated purple.
    const trunkH = height * 0.5;
    const trunk = new THREE.Mesh(this.unitCylinder, pal.trunkMat);
    trunk.scale.set(0.12, trunkH, 0.12);
    trunk.position.set(x, baseY + trunkH / 2, z);
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    this.content.add(trunk);

    const crownRadius = height * 0.3;
    const crownBaseY = baseY + trunkH + crownRadius * 0.3;
    const sgn = seed % 2 ? 1 : -1;
    const puffs: [number, number, number, number][] = [
      [0, crownRadius * 0.42, 0, 0.92],
      [sgn * crownRadius * 0.5, 0, crownRadius * 0.22, 0.66],
      [-sgn * crownRadius * 0.4, crownRadius * 0.08, -crownRadius * 0.4, 0.62],
      [-sgn * crownRadius * 0.3, -crownRadius * 0.12, crownRadius * 0.45, 0.55],
      [sgn * crownRadius * 0.2, crownRadius * 0.72, -crownRadius * 0.18, 0.5],
    ];
    const accent = jacaranda ? (seed % puffs.length) : -1;
    for (let j = 0; j < puffs.length; j++) {
      const [dx, dy, dz, s0] = puffs[j]!;
      const mats = j === accent ? pal.blossomMats : pal.foliageMats;
      const leaf = new THREE.Mesh(this.unitFoliage, mats[(seed + j) % mats.length]!);
      const r = crownRadius * s0;
      leaf.scale.set(r * 2, r * 1.6, r * 2);
      leaf.position.set(x + dx, crownBaseY + dy, z + dz);
      leaf.castShadow = true;
      leaf.receiveShadow = true;
      this.content.add(leaf);
    }
  }

  private maybeAddHighlightHalo(box: RoomBox, selected: boolean, fill: THREE.MeshStandardMaterial): void {
    if (!box.error && !selected) return;
    const halo = new THREE.LineBasicMaterial({ color: box.error ? COLORS.error : COLORS.edgeSelected, transparent: true, opacity: 0.9 });
    const outline = new THREE.LineSegments(this.unitEdges, halo);
    outline.position.set(...box.center);
    outline.scale.set(box.size[0] + 0.14, box.size[1] + 0.14, box.size[2] + 0.14);
    outline.renderOrder = 4;
    this.content.add(outline);
    if (box.error) this.pulsing.push({ fill, halo });
  }

  /**
   * Sunlight study (Phase 2.9). `null` (the default) leaves the lighting exactly as the render style set it;
   * an hour moves, tints and dims the sun for that time of day. The choice survives model changes.
   */
  setSunHour(hour: number | null): void {
    const next = hour === null || !Number.isFinite(hour) ? null : hour;
    if (next === this.sunHour) return;
    this.sunHour = next;
    // Back to the style's own colours and strengths first; an hour then overrides them (see applyEnvironment).
    this.applyEnvironment();
    if (this.model) this.applySunLighting(this.model);
    // Shadows are rendered on demand (autoUpdate is off), so a moved sun must ask for a new shadow map.
    this.renderer.shadowMap.needsUpdate = true;
    this.dirty = true;
  }

  /** Put the sun where it belongs for this model: the fixed default direction, or the chosen hour's. */
  private applySunLighting(model: SceneModel): void {
    const c = new THREE.Vector3(...model.center);
    const reach = model.radius * 2.1;
    if (this.sunHour === null) {
      this.sun.position.copy(c).add(new THREE.Vector3(-0.62, 1.28, 0.78).multiplyScalar(reach));
      return;
    }
    const state = computeSunState(this.sunHour);
    this.sun.position.copy(c).add(new THREE.Vector3(...state.dir).multiplyScalar(reach));
    this.sun.color.setHex(state.sunColor);
    this.sun.intensity = state.sunIntensity;
    this.hemi.intensity = state.hemiIntensity;
  }

  private placeLights(model: SceneModel): void {
    const c = new THREE.Vector3(...model.center);
    const r = model.radius;
    this.applySunLighting(model);
    this.sun.target.position.copy(c);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -r * 1.8;
    cam.right = cam.top = r * 1.8;
    cam.near = 0.1;
    cam.far = r * 9;
    cam.updateProjectionMatrix();

    this.fillLight.position.copy(c).add(new THREE.Vector3(0.8, 0.72, -0.65).multiplyScalar(r * 2));
    this.fillLight.target.position.copy(c);
  }

  // ---------------------------------------------------------------- camera

  private distanceFor(radius: number): number {
    const v = THREE.MathUtils.degToRad(FOV) / 2;
    const h = Math.atan(Math.tan(v) * this.camera.aspect); // the narrower of the two decides (portrait phones)
    return (radius / Math.sin(Math.min(v, h))) * 1.08;
  }

  private flyTo(center: Vec3, radius: number, instant: boolean, resetDirection = false): void {
    const target = new THREE.Vector3(...center);
    const dir = resetDirection || this.frameKey === "" || instant
      ? VIEW_DIR.clone()
      : this.camera.position.clone().sub(this.controls.target).normalize();
    if (!Number.isFinite(dir.lengthSq()) || dir.lengthSq() < 0.5) dir.copy(VIEW_DIR);
    const pos = target.clone().add(dir.multiplyScalar(this.distanceFor(radius)));
    this.camera.near = Math.max(radius / 200, 0.05);
    this.camera.far = Math.max(radius * 60, 500);
    this.camera.updateProjectionMatrix();
    this.controls.minDistance = Math.max(radius * 0.15, 1);
    this.controls.maxDistance = Math.max(radius * 12, 60);
    if (instant || this.reducedMotion) {
      this.flight = null;
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
    } else {
      this.flight = { from: { pos: this.camera.position.clone(), target: this.controls.target.clone() }, to: { pos, target }, start: performance.now(), ms: 520 };
    }
    this.dirty = true;
  }

  private resize(): void {
    const w = Math.max(this.container.clientWidth, 1), h = Math.max(this.container.clientHeight, 1);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    if (typeof document !== "undefined" && document.hidden) return;
    const now = performance.now();
    if (this.flight) {
      const t = Math.min((now - this.flight.start) / this.flight.ms, 1);
      const e = 1 - Math.pow(1 - t, 3);
      this.camera.position.lerpVectors(this.flight.from.pos, this.flight.to.pos, e);
      this.controls.target.lerpVectors(this.flight.from.target, this.flight.to.target, e);
      if (t >= 1) this.flight = null;
      this.dirty = true;
    }
    if (this.revealState && this.revealState.phase !== "done" && this.revealState.phase !== "idle") {
      if (this.revealPendingStart) {
        this.revealPendingStart = false;
        this.revealState = {
          ...this.revealState,
          startTimeMs: now,
          lastTimeMs: now,
          fastGlintStartMs: this.revealState.phase === "fast-glint" ? now : this.revealState.fastGlintStartMs,
        };
      }
      const next = stepGoldRevealState(this.revealState, {
        nowMs: now,
        loadProgress: this.furnLoadProgress,
        texturesReady: this.texturesReady,
        assetsReady: this.furnReady,
      });
      this.revealState = next;
      this.updateRevealVisuals(next);
      this.notifyRevealPhase(next.phase);
      if (next.phase === "done") {
        this.revealState = null;
        this.maybeStartDeferredTrees();
      }
      this.dirty = true;
    }
    if (this.pulsing.length && !this.reducedMotion && now - this.lastPulse >= 50) {
      this.lastPulse = now;
      const k = 0.5 + 0.5 * Math.sin(now / 420);
      for (const p of this.pulsing) {
        p.fill.opacity = 0.42 + 0.26 * k;
        p.fill.emissiveIntensity = 0.12 + 0.3 * k;
        p.halo.opacity = 0.35 + 0.65 * k;
      }
      this.dirty = true;
    }
    this.controls.update();
    if (!this.dirty) return;
    this.dirty = false;
    this.renderer.render(this.scene, this.camera);
  };

  // ---------------------------------------------------------------- picking

  private roomAt(clientX: number, clientY: number): string | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = this.raycaster.intersectObjects(this.pickables, false)[0];
    return (hit?.object.userData.roomKey as string | undefined) ?? null;
  }

  /** Darken (or restore) one room's fill for mouse hover; error rooms keep their red. */
  private tint(key: string | null, on: boolean): void {
    const f = key === null ? undefined : this.fills.get(key);
    if (!f || f.error) return;
    f.material.color.copy(f.base);
    if (on) f.material.color.offsetHSL(0, 0, -0.05);
    this.dirty = true;
  }
  private setHovered(key: string | null): void {
    if (key === this.hoveredKey) return;
    this.tint(this.hoveredKey, false);
    this.hoveredKey = key;
    this.tint(key, true);
  }

  // ---------------------------------------------------------------- edit mode (opt-in)

  private removeEditListeners(): void {
    this.container.removeEventListener("pointerdown", this.onEditPointerDown, true);
    this.renderer.domElement.removeEventListener("lostpointercapture", this.onEditPointerLost);
    window.removeEventListener("blur", this.onEditBlur);
  }
  /** The browser took the pointer away (or the window lost focus) before a release: drop the drag, write nothing. */
  private onEditPointerLost = (e: PointerEvent): void => { if (this.editDrag?.pointerId === e.pointerId) this.endEditDrag(false); };
  private onEditBlur = (): void => { this.endEditDrag(false); };

  private selectedBox(): RoomBox | null {
    if (!this.model || this.selectedKey === null) return null;
    return this.model.rooms.find((r) => r.key === this.selectedKey && !r.degenerate) ?? null;
  }

  /** Remove the handles, outline and preview and free everything they allocated. */
  private clearEditLayer(): void {
    const layer = this.editLayer;
    if (!layer) return;
    layer.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry && mesh.geometry !== this.editHandleGeo && !this.sharedGeometry(mesh.geometry)) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | undefined;
      if (mat) mat.dispose();
    });
    this.scene.remove(layer);
    this.editLayer = null;
    this.dirty = true;
  }

  /** Draw the selected room's handles and outline (at the drag preview, when there is one), or nothing when editing is off. */
  private refreshEditLayer(): void {
    this.clearEditLayer();
    if (!this.editEnabled || this.interactionLocked || this.disposed) return;
    const box = this.editDrag?.box ?? this.selectedBox();
    if (!box || !this.model) return;
    const planeY = this.editDrag?.planeY ?? editPlaneY(box);
    const rect = this.editDrag?.preview ?? rectOf(box);
    const layer = new THREE.Group();
    layer.renderOrder = 999;
    const lift = planeY + 0.02;

    const outline = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(outlineScenePoints(rect, lift).map((v) => new THREE.Vector3(v[0], v[1], v[2]))),
      new THREE.LineBasicMaterial({ color: EDIT_COLOR, depthTest: false, transparent: true }),
    );
    outline.renderOrder = 999;
    layer.add(outline);

    if (this.editDrag?.preview) {
      // Ghost of the room at its new place while the drag lasts.
      const ghost = new THREE.Mesh(this.unitFlat, new THREE.MeshBasicMaterial({ color: EDIT_COLOR, transparent: true, opacity: 0.22, depthTest: false, side: THREE.DoubleSide }));
      ghost.scale.set(Math.max(rect.width, 0.01), 1, Math.max(rect.depth, 0.01));
      ghost.position.set(rect.x + rect.width / 2, lift, -(rect.y + rect.depth / 2));
      ghost.renderOrder = 998;
      layer.add(ghost);
    }

    this.editHandleGeo ??= new THREE.SphereGeometry(0.5, 14, 10);
    const size = this.editHandleSize();
    for (const h of handleScenePositions(rect, lift)) {
      const active = this.editDrag?.drag.kind === "resize" && this.editDrag.drag.handle === h.handle;
      const knob = new THREE.Mesh(this.editHandleGeo, new THREE.MeshBasicMaterial({ color: active ? EDIT_COLOR : 0xffffff, depthTest: false, transparent: true }));
      knob.scale.setScalar(size);
      knob.position.set(h.position[0], h.position[1], h.position[2]);
      knob.renderOrder = 1000;
      const ring = new THREE.Mesh(this.editHandleGeo, new THREE.MeshBasicMaterial({ color: EDIT_COLOR, depthTest: false, transparent: true, side: THREE.BackSide }));
      ring.scale.setScalar(size * 1.35);
      ring.position.copy(knob.position);
      ring.renderOrder = 999;
      layer.add(ring, knob);
    }
    // Move handle: a flat square in the middle of the room.
    const mid = new THREE.Mesh(this.unitFlat, new THREE.MeshBasicMaterial({ color: this.editDrag?.drag.kind === "move" ? EDIT_COLOR : 0xffffff, depthTest: false, transparent: true, side: THREE.DoubleSide }));
    mid.scale.set(size * 1.1, 1, size * 1.1);
    mid.position.set(rect.x + rect.width / 2, lift + 0.01, -(rect.y + rect.depth / 2));
    mid.rotation.y = Math.PI / 4;
    mid.renderOrder = 1000;
    const midRing = new THREE.Mesh(this.unitFlat, new THREE.MeshBasicMaterial({ color: EDIT_COLOR, depthTest: false, transparent: true, side: THREE.DoubleSide }));
    midRing.scale.set(size * 1.5, 1, size * 1.5);
    midRing.position.set(mid.position.x, lift, mid.position.z);
    midRing.rotation.y = Math.PI / 4;
    midRing.renderOrder = 999;
    layer.add(midRing, mid);
    this.scene.add(layer);
    this.editLayer = layer;
    this.dirty = true;
  }

  /** Handle diameter in metres: readable on a small room and on a large site. */
  private editHandleSize(): number {
    return Math.min(1.6, Math.max(0.28, (this.model?.radius ?? 10) * 0.03));
  }

  private rayAt(clientX: number, clientY: number): THREE.Ray | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.ray;
  }

  private editPointAt(clientX: number, clientY: number, planeY: number): PlanPoint | null {
    const ray = this.rayAt(clientX, clientY);
    if (!ray) return null;
    return rayToPlan({ origin: [ray.origin.x, ray.origin.y, ray.origin.z], direction: [ray.direction.x, ray.direction.y, ray.direction.z] }, planeY);
  }

  /** Runs before OrbitControls: a press on the selected room or one of its handles becomes an edit, anything else is left alone. */
  private onEditPointerDown = (e: PointerEvent): void => {
    if (!this.editEnabled || this.interactionLocked || this.editDrag || e.target !== this.renderer.domElement) return;
    if (this.pointers.size > 0 || (e.pointerType === "mouse" && e.button !== 0)) return; // a second finger is a pinch
    const box = this.selectedBox();
    if (!box || !this.model) return;
    const planeY = editPlaneY(box);
    const at = this.editPointAt(e.clientX, e.clientY, planeY);
    const height = this.renderer.domElement.clientHeight;
    const distance = this.camera.position.distanceTo(new THREE.Vector3(box.center[0], planeY, box.center[2]));
    const tolerance = Math.max(this.editHandleSize() * 0.7, metresPerPixels(distance, FOV, height, EDIT_PICK_PX));
    // The body counts only when the selected room itself is under the pointer, not a room in front of it.
    // The handles and the move handle are drawn over everything, so they count wherever they show.
    const onMoveHandle = !!at && Math.hypot(at.x - (box.x + box.width / 2), at.y - (box.y + box.depth / 2)) <= tolerance;
    const drag = beginEdit3d(box, at, tolerance, onMoveHandle || this.roomAt(e.clientX, e.clientY) === box.key);
    if (!drag) return;
    this.editDrag = { drag, pointerId: e.pointerId, box, planeY, preview: null, downX: e.clientX, downY: e.clientY, moved: false };
    this.controls.enabled = false; // OrbitControls sees this press next and ignores it
    this.flight = null;
    this.setHovered(null);
    this.callbacks.onHover(null, 0, 0);
    try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    this.refreshEditLayer();
  };

  private moveEditDrag(e: PointerEvent): void {
    const d = this.editDrag;
    if (!d || !this.model) return;
    // A press that barely moves is a tap, not a drag: it must not nudge the room onto the grid.
    if (!d.moved && Math.hypot(e.clientX - d.downX, e.clientY - d.downY) <= TAP_SLOP_PX) return;
    d.moved = true;
    const at = this.editPointAt(e.clientX, e.clientY, d.planeY);
    if (!at) return; // the pointer went above the horizon: keep the last preview
    const next = previewEdit3d(d.drag, at, snapOptionsFor(this.model, d.box, this.editGrid));
    const rect: EditRect = { x: next.x, y: next.y, width: next.width, depth: next.depth };
    const p = d.preview;
    if (p && p.x === rect.x && p.y === rect.y && p.width === rect.width && p.depth === rect.depth) return;
    d.preview = rect;
    this.callbacks.onEditPreview?.(rect);
    this.refreshEditLayer();
  }

  /** End the drag in progress, if any: give the camera back, and with `commit` report the change once. */
  private endEditDrag(commit: boolean): void {
    const d = this.editDrag;
    if (!d) return;
    this.editDrag = null;
    this.controls.enabled = !this.interactionLocked;
    try { this.renderer.domElement.releasePointerCapture(d.pointerId); } catch { /* was not captured */ }
    this.callbacks.onEditPreview?.(null);
    this.refreshEditLayer();
    const patch = commit ? edit3dPatch(d.drag, d.preview) : null;
    if (patch) this.callbacks.onCommitRoomPatch?.(d.box.floorLevel, d.box.roomId, patch);
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (this.interactionLocked) return;
    if (this.editDrag) {
      // A second finger during an edit drag: drop the edit and write nothing. The camera takes over on the next press.
      if (e.pointerId !== this.editDrag.pointerId) this.endEditDrag(false);
      this.pointers.add(e.pointerId);
      this.down = null;
      return;
    }
    this.pointers.add(e.pointerId);
    // Only a lone pointer can become a tap; a second finger means a pinch.
    this.down = this.pointers.size === 1 ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
  };
  /** A finger lifted outside the canvas must still be forgotten, or taps would stop working. */
  private onWindowPointerEnd = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    if (this.editDrag?.pointerId === e.pointerId) this.endEditDrag(e.type === "pointerup");
  };
  private onPointerUp = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    if (this.editDrag?.pointerId === e.pointerId) { this.down = null; this.endEditDrag(true); return; }
    const d = this.down;
    this.down = null;
    if (this.interactionLocked || !d || d.id !== e.pointerId) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > TAP_SLOP_PX) return; // that was a drag
    this.callbacks.onPick(this.roomAt(e.clientX, e.clientY));
  };
  private onPointerCancel = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    this.down = null;
    if (this.editDrag?.pointerId === e.pointerId) this.endEditDrag(false);
  };
  private onPointerMove = (e: PointerEvent): void => {
    if (this.editDrag) { if (e.pointerId === this.editDrag.pointerId) this.moveEditDrag(e); return; }
    if (this.interactionLocked || e.pointerType !== "mouse" || e.buttons !== 0) return;
    const key = this.roomAt(e.clientX, e.clientY);
    this.setHovered(key);
    this.callbacks.onHover(key, e.clientX, e.clientY);
  };
  private onPointerLeave = (e: PointerEvent): void => {
    this.setHovered(null);
    this.callbacks.onHover(null, e.clientX, e.clientY);
  };
}
