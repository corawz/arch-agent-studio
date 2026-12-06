/**
 * The Three.js side: draws a SceneModel either as a detailed architectural maquette ("studio")
 * or as clean engineering massing blocks ("blocks").
 * Owns the renderer, camera, controls, and procedural textures; read-only by construction.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { gridCellFor, type OpeningMark, type RoomBox, type SceneModel, type Vec3 } from "../model/sceneModel.js";

export type RenderStyle = "studio" | "blocks";

export interface SceneViewCallbacks {
  onPick(roomKey: string | null): void;
  onHover(roomKey: string | null, clientX: number, clientY: number): void;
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
  stoneSill: 0xf4f0e8,
  plinthWood: 0xcfb790,
  slabConcrete: 0xefeae0,
  slabEdge: 0xb6afa3,
  parapetWall: 0xf4f0e8,
  roofDeck: 0xdad5ca,
  frameBronze: 0x3b4046,
  glassTint: 0x6288a7,
  glassEmissive: 0x22384d,
  timberDoor: 0x9c7651,
  brassHandle: 0xd7b56d,
  courtyardStone: 0xdfd8cb,
  courtyardWall: 0xf0ebe2,
  atriumGlass: 0xd4e7f5,
  trunkWood: 0x7c6048,
};

const STUDIO_WASH = new THREE.Color(0xf6f2ea);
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
  jacarandaMats: THREE.MeshStandardMaterial[];
  foliageMats: THREE.MeshStandardMaterial[];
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

  private readonly skyTex: THREE.CanvasTexture | null;
  private readonly plasterTex: THREE.CanvasTexture | null;
  private readonly woodTex: THREE.CanvasTexture | null;

  private readonly raycaster = new THREE.Raycaster();
  private readonly resizeObserver: ResizeObserver | null;
  private readonly reducedMotion: boolean;

  private style: RenderStyle = "studio";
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
  private lastPulse = 0;
  private raf = 0;
  private disposed = false;
  private down: { x: number; y: number; id: number } | null = null;
  private pointers = new Set<number>();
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
    this.applyEnvironment();
    this.rebuild();
  }

  setAriaLabel(label: string): void {
    this.renderer.domElement.setAttribute("aria-label", label);
  }

  setModel(model: SceneModel | null, selectedKey: string | null): void {
    this.model = model;
    this.selectedKey = selectedKey;
    this.rebuild();
    // Re-frame when the overall shape of what is shown changes, not on every edit, so the user keeps their angle.
    const key = model ? [model.footprint.width, model.footprint.depth, model.floors.filter((f) => f.visible).map((f) => `${f.level}@${f.elevation.toFixed(2)}`).join(",")].join("|") : "";
    if (key !== this.frameKey) {
      const first = this.frameKey === "";
      this.frameKey = key;
      if (model) this.flyTo(model.center, model.radius, first);
    }
  }

  setSelected(selectedKey: string | null): void {
    if (selectedKey === this.selectedKey) return;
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
    this.resizeObserver?.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("pointerdown", this.onPointerDown);
    canvas.removeEventListener("pointerup", this.onPointerUp);
    canvas.removeEventListener("pointercancel", this.onPointerCancel);
    canvas.removeEventListener("pointermove", this.onPointerMove);
    canvas.removeEventListener("pointerleave", this.onPointerLeave);
    window.removeEventListener("pointerup", this.onWindowPointerEnd);
    window.removeEventListener("pointercancel", this.onWindowPointerEnd);
    this.controls.dispose();
    this.sun.shadow.dispose();
    this.clearContent();
    this.unitBox.dispose();
    this.unitEdges.dispose();
    this.unitCylinder.dispose();
    this.unitFoliage.dispose();
    this.skyTex?.dispose();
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
      this.hemi.color.setHex(0xf6f9ff);
      this.hemi.groundColor.setHex(0xd8cec0);
      this.hemi.intensity = 0.92;
      this.sun.color.setHex(0xfff4e0);
      this.sun.intensity = 2.05;
      this.fillLight.intensity = 0.55;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.04;
      const r = this.model?.radius ?? 20;
      this.scene.fog = new THREE.Fog(COLORS.studioFog, r * 4.2, r * 14);
    } else {
      this.hemi.color.setHex(0xffffff);
      this.hemi.groundColor.setHex(0xdcd7cd);
      this.hemi.intensity = 1.05;
      this.sun.color.setHex(0xffffff);
      this.sun.intensity = 1.7;
      this.fillLight.intensity = 0;
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.renderer.toneMappingExposure = 1;
      this.scene.fog = null;
    }
  }

  private sharedGeometry(g: THREE.BufferGeometry): boolean {
    return g === this.unitBox || g === this.unitEdges || g === this.unitCylinder || g === this.unitFoliage;
  }

  private clearContent(): void {
    const geoms = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    this.content.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry && !this.sharedGeometry(mesh.geometry)) geoms.add(mesh.geometry);
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => mats.add(m));
      else if (mat) mats.add(mat);
    });
    for (const g of geoms) g.dispose();
    for (const m of mats) m.dispose();
    for (const m of this.transientMats) m.dispose();
    this.transientMats = [];
    this.content.clear();
    this.pickables = [];
    this.pulsing = [];
    this.fills.clear();
  }

  private makeStudioPalette(): StudioPalette {
    const pal: StudioPalette = {
      frameMat: new THREE.MeshStandardMaterial({ color: COLORS.frameBronze, roughness: 0.46, metalness: 0.25 }),
      glassMat: new THREE.MeshStandardMaterial({
        color: COLORS.glassTint, roughness: 0.14, metalness: 0.38,
        emissive: COLORS.glassEmissive, emissiveIntensity: 0.22,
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
        color: COLORS.parapetWall, roughness: 0.82,
        ...(this.plasterTex ? { map: this.plasterTex } : {}),
      }),
      parapetLineMat: new THREE.LineBasicMaterial({ color: COLORS.edgeSoft, transparent: true, opacity: 0.42 }),
      roofDeckMat: new THREE.MeshStandardMaterial({ color: COLORS.roofDeck, roughness: 0.92 }),
      softEdgeMat: new THREE.LineBasicMaterial({ color: COLORS.edgeSoft, transparent: true, opacity: 0.38 }),
      selectedEdgeMat: new THREE.LineBasicMaterial({ color: COLORS.edgeSelected }),
      atriumFrameMat: new THREE.LineBasicMaterial({ color: COLORS.frameBronze, transparent: true, opacity: 0.65 }),
      trunkMat: new THREE.MeshStandardMaterial({ color: COLORS.trunkWood, roughness: 0.88 }),
      jacarandaMats: [0xa18cd1, 0xb29ce0, 0x9178c6].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, metalness: 0 })),
      foliageMats: [0x93aa8d, 0xa5b99f, 0x849c7e].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, metalness: 0 })),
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
      ...pal.jacarandaMats, ...pal.foliageMats, pal.courtyardWallMat, pal.errorOpeningMat, pal.errorEdgeMat,
    ];
    return pal;
  }

  private rebuild(): void {
    this.clearContent();
    this.dirty = true;
    const model = this.model;
    if (!model) return;
    if (this.style === "studio") {
      this.scene.fog = new THREE.Fog(COLORS.studioFog, model.radius * 4.2, model.radius * 14);
    }
    const shown = model.floors.filter((f) => f.visible);
    const lowestElev = shown.length ? Math.min(...shown.map((f) => f.elevation)) : 0;
    const highestLevel = shown.length ? Math.max(...shown.map((f) => f.level)) : 0;

    if (this.style === "studio") {
      const palette = this.makeStudioPalette();
      const plinthTop = lowestElev - 0.165;
      this.addStudioPlinth(model, plinthTop, palette);
      this.addFloorSlabs(model, shown, palette);
      for (const f of shown) this.addFootprint(model, f.elevation + 0.008, 0.45);
      for (const box of model.rooms) this.addRoomStudio(box, model, box.floorLevel === highestLevel, palette);
      this.addContextTrees(model, plinthTop, palette);
    } else {
      const groundY = lowestElev - 0.02;
      this.addGroundBlocks(model, groundY);
      for (const f of shown) this.addFootprint(model, f.elevation + 0.01, 1);
      for (const box of model.rooms) this.addRoomBlocks(box);
    }
    this.placeLights(model);
    this.renderer.shadowMap.needsUpdate = true;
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
    const { width: w, depth: d } = model.footprint;
    const span = Math.max(w, d);
    const pad = Math.min(Math.max(span * 0.24, 3.4), 7.2);
    const deckW = w + pad * 2;
    const deckD = d + pad * 2;
    const cx = w / 2;
    const cz = -d / 2;

    // Stone sidewalk / ground deck
    const deckMat = new THREE.MeshStandardMaterial({ color: COLORS.stoneDeck, roughness: 0.92, metalness: 0 });
    const deck = new THREE.Mesh(this.unitBox, deckMat);
    deck.scale.set(deckW, 0.14, deckD);
    deck.position.set(cx, plinthTop - 0.07, cz);
    deck.receiveShadow = true;
    this.content.add(deck);

    const deckEdge = new THREE.LineSegments(this.unitEdges, pal.slabEdgeMat);
    deckEdge.scale.copy(deck.scale);
    deckEdge.position.copy(deck.position);
    this.content.add(deckEdge);

    // Warm basswood architectural base skirt
    const skirtMat = new THREE.MeshStandardMaterial({
      color: COLORS.plinthWood, roughness: 0.72, metalness: 0.02,
      ...(this.woodTex ? { map: this.woodTex } : {}),
    });
    const skirt = new THREE.Mesh(this.unitBox, skirtMat);
    skirt.scale.set(Math.max(deckW - 0.16, 1), 0.56, Math.max(deckD - 0.16, 1));
    skirt.position.set(cx, plinthTop - 0.14 - 0.28, cz);
    skirt.receiveShadow = true;
    this.content.add(skirt);

    // Subtle ground scale grid on top of stone deck
    const cell = gridCellFor(model.footprint);
    const gridSize = Math.ceil((Math.max(deckW, deckD) * 1.1) / (cell * 2)) * cell * 2;
    const gx = Math.round(cx / cell) * cell;
    const gz = -Math.round((d / 2) / cell) * cell;
    const grid = new THREE.GridHelper(gridSize, gridSize / cell, COLORS.gridMajor, COLORS.grid);
    grid.position.set(gx, plinthTop + 0.002, gz);
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.28;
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
    const mesh = new THREE.Mesh(this.unitBox, fill);
    mesh.position.set(...box.center);
    mesh.scale.set(...box.size);
    mesh.castShadow = !box.error;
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
        const slab = new THREE.Mesh(this.unitBox, pal.slabMat);
        slab.scale.set(w, SLAB_THICK, d);
        slab.position.set((r.x0 + r.x1) / 2, slabY, (r.z0 + r.z1) / 2);
        slab.castShadow = true;
        slab.receiveShadow = true;
        this.content.add(slab);

        const edge = new THREE.LineSegments(this.unitEdges, pal.slabEdgeMat);
        edge.scale.copy(slab.scale);
        edge.position.copy(slab.position);
        this.content.add(edge);
      }

      // Add continuous exterior-only parapet crown + recessed roof deck on top storey
      if (f.level === highestLevel) {
        this.addRoofParapet(
          model.rooms.filter((r) => r.floorLevel === f.level && !r.degenerate && !r.error && r.type !== "courtyard" && r.type !== "atrium"),
          pal,
        );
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

      const line = new THREE.LineSegments(this.unitEdges, pal.parapetLineMat);
      line.scale.copy(parapet.scale);
      line.position.copy(parapet.position);
      this.content.add(line);
    }
  }

  private addRoomStudio(box: RoomBox, model: SceneModel, isTopFloor: boolean, pal: StudioPalette): void {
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

    // Harmonized architectural maquette plaster tone
    const maquetteColor = rawColor.clone().lerp(STUDIO_WASH, 0.38);
    const fill = new THREE.MeshStandardMaterial({
      color: maquetteColor.clone(), roughness: 0.84, metalness: 0.02,
      ...(this.plasterTex ? { map: this.plasterTex } : {}),
    });
    const mesh = new THREE.Mesh(this.unitBox, fill);
    mesh.position.set(...box.center);
    mesh.scale.set(...box.size);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.roomKey = box.key;
    this.content.add(mesh);
    this.pickables.push(mesh);
    this.fills.set(box.key, { material: fill, base: maquetteColor, error: false });
    if (box.key === this.hoveredKey) this.tint(box.key, true);

    const edges = new THREE.LineSegments(this.unitEdges, selected ? pal.selectedEdgeMat : pal.softEdgeMat);
    edges.position.copy(mesh.position);
    edges.scale.copy(mesh.scale);
    edges.renderOrder = 3;
    this.content.add(edges);

    this.maybeAddHighlightHalo(box, selected, fill);
    for (const o of box.openings) this.addOpeningStudio(box, o, model, pal);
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
    for (const [wx, wz, sw, sd] of walls) {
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
    if (w >= 2.2 && d >= 2.2) {
      const tx = cx + w * 0.22;
      const tz = cz - d * 0.22;
      this.addSculptedTree(tx, floorY + 0.14, tz, Math.min(2.6, h * 0.95), false, 0, pal);

      const bench = new THREE.Mesh(this.unitBox, pal.woodDoorMat);
      bench.scale.set(Math.min(1.4, w * 0.35), 0.34, 0.42);
      bench.position.set(cx - w * 0.2, floorY + 0.14 + 0.17, cz + d * 0.2);
      bench.castShadow = true;
      bench.receiveShadow = true;
      this.content.add(bench);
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

    if (isTopFloor && box.size[0] >= 2 && box.size[2] >= 2) {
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

    const frameThick = Math.min(0.055, ow * 0.16, oh * 0.16);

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
            ns ? 0.042 : depth * 0.92,
            Math.max(oh - frameThick * 2, 0.04),
            ns ? depth * 0.92 : 0.042,
            ns ? offsetAlong : 0, 0, ns ? 0 : offsetAlong,
            pal.frameMat,
          );
        }
      }

      if (oh >= 1.7) {
        addPiece(ns ? ow - frameThick * 2 : depth * 0.9, 0.04, ns ? depth * 0.9 : ow - frameThick * 2, 0, oh * 0.16, 0, pal.frameMat);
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
    const onPerimeter =
      (o.wall === "south" && Math.abs(oz) < 0.3) ||
      (o.wall === "north" && Math.abs(oz + model.footprint.depth) < 0.3) ||
      (o.wall === "west" && Math.abs(ox) < 0.3) ||
      (o.wall === "east" && Math.abs(ox - model.footprint.width) < 0.3);
    if (onPerimeter && Math.abs(box.floorLevel === 0 ? oy - oh / 2 - lowestVisible : 99) < 0.35) {
      addPiece(
        ns ? ow + 0.12 : 0.26, 0.06, ns ? 0.26 : ow + 0.12,
        nx * 0.14, -oh / 2 + 0.03, nz * 0.14,
        pal.sillMat,
      );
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

  private addSculptedTree(x: number, baseY: number, z: number, height: number, jacaranda: boolean, seed: number, pal: StudioPalette): void {
    const trunkH = height * 0.48;
    const trunk = new THREE.Mesh(this.unitCylinder, pal.trunkMat);
    trunk.scale.set(0.22, trunkH, 0.22);
    trunk.position.set(x, baseY + trunkH / 2, z);
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    this.content.add(trunk);

    const canopyMats = jacaranda ? pal.jacarandaMats : pal.foliageMats;
    const crownRadius = height * 0.34;
    const crownBaseY = baseY + trunkH + crownRadius * 0.35;

    const puffs: [number, number, number, number][] = [
      [0, crownRadius * 0.32, 0, 1.0],
      [(seed % 2 ? 1 : -1) * crownRadius * 0.45, -crownRadius * 0.05, crownRadius * 0.25, 0.72],
      [(seed % 2 ? -1 : 1) * crownRadius * 0.35, crownRadius * 0.06, -crownRadius * 0.38, 0.68],
    ];
    for (let j = 0; j < puffs.length; j++) {
      const [dx, dy, dz, s] = puffs[j]!;
      const leaf = new THREE.Mesh(this.unitFoliage, canopyMats[(seed + j) % canopyMats.length]!);
      const r = crownRadius * s;
      leaf.scale.set(r * 2, r * 1.65, r * 2);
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

  private placeLights(model: SceneModel): void {
    const c = new THREE.Vector3(...model.center);
    const r = model.radius;
    this.sun.position.copy(c).add(new THREE.Vector3(-0.62, 1.28, 0.78).multiplyScalar(r * 2.1));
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

  private onPointerDown = (e: PointerEvent): void => {
    this.pointers.add(e.pointerId);
    // Only a lone pointer can become a tap; a second finger means a pinch.
    this.down = this.pointers.size === 1 ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
  };
  /** A finger lifted outside the canvas must still be forgotten, or taps would stop working. */
  private onWindowPointerEnd = (e: PointerEvent): void => { this.pointers.delete(e.pointerId); };
  private onPointerUp = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    const d = this.down;
    this.down = null;
    if (!d || d.id !== e.pointerId) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > TAP_SLOP_PX) return; // that was a drag
    this.callbacks.onPick(this.roomAt(e.clientX, e.clientY));
  };
  private onPointerCancel = (e: PointerEvent): void => { this.pointers.delete(e.pointerId); this.down = null; };
  private onPointerMove = (e: PointerEvent): void => {
    if (e.pointerType !== "mouse" || e.buttons !== 0) return;
    const key = this.roomAt(e.clientX, e.clientY);
    this.setHovered(key);
    this.callbacks.onHover(key, e.clientX, e.clientY);
  };
  private onPointerLeave = (e: PointerEvent): void => {
    this.setHovered(null);
    this.callbacks.onHover(null, e.clientX, e.clientY);
  };
}
