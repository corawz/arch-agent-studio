/**
 * The Three.js side: draws a SceneModel as an architectural white model.
 * It owns the renderer, camera and controls; React hands it plain data and gets pick/hover callbacks.
 * Read-only by construction: nothing here can change the building.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { gridCellFor, type RoomBox, type SceneModel, type Vec3 } from "../model/sceneModel.js";

export interface SceneViewCallbacks {
  onPick(roomKey: string | null): void;
  onHover(roomKey: string | null, clientX: number, clientY: number): void;
}

const COLORS = {
  background: 0xf1efea,
  edge: 0x77736b,
  edgeSelected: 0x1f4f8f,
  error: 0xe5484d,
  errorEdge: 0xb4232a,
  grid: 0xd9d5cc,
  gridMajor: 0xc4bfb4,
  footprint: 0x9a958a,
  door: 0x8c7355,
  window: 0x8fb9d6,
};
const FOV = 38;
const VIEW_DIR = new THREE.Vector3(0.9, 0.75, 1).normalize();
const TAP_SLOP_PX = 6;

export class SceneView {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 5000);
  private readonly controls: OrbitControls;
  private readonly content = new THREE.Group();
  private readonly sun = new THREE.DirectionalLight(0xffffff, 1.7);
  private readonly unitBox = new THREE.BoxGeometry(1, 1, 1);
  private readonly unitEdges = new THREE.EdgesGeometry(this.unitBox);
  private readonly raycaster = new THREE.Raycaster();
  private readonly resizeObserver: ResizeObserver | null;
  private readonly reducedMotion: boolean;

  private pickables: THREE.Mesh[] = [];
  /** Fill material and resting colour per room, so hover can tint one room without rebuilding the scene. */
  private fills = new Map<string, { material: THREE.MeshStandardMaterial; base: THREE.Color; error: boolean }>();
  private pulsing: { fill: THREE.MeshStandardMaterial; halo: THREE.LineBasicMaterial }[] = [];
  private model: SceneModel | null = null;
  private frameKey = "";
  private selectedKey: string | null = null;
  private hoveredKey: string | null = null;
  private dirty = true;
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
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setClearColor(COLORS.background);
    const canvas = this.renderer.domElement;
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.touchAction = "none"; // gestures belong to the 3D view, not to page scrolling
    canvas.setAttribute("aria-label", "3D model of the building. Drag to rotate, pinch or scroll to zoom.");
    canvas.setAttribute("role", "img");
    container.appendChild(canvas);

    this.reducedMotion = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xdcd7cd, 1.05));
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.radius = 5;
    this.scene.add(this.sun, this.sun.target, this.content);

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
    this.resize();
    this.loop();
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
    this.renderer.dispose();
    canvas.remove();
  }

  // ---------------------------------------------------------------- drawing

  private clearContent(): void {
    this.content.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry && mesh.geometry !== this.unitBox && mesh.geometry !== this.unitEdges) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose()); else mat?.dispose();
    });
    this.content.clear();
    this.pickables = [];
    this.pulsing = [];
    this.fills.clear();
  }

  private rebuild(): void {
    this.clearContent();
    this.dirty = true;
    const model = this.model;
    if (!model) return;
    const shown = model.floors.filter((f) => f.visible);
    const groundY = (shown.length ? Math.min(...shown.map((f) => f.elevation)) : 0) - 0.02;
    this.addGround(model, groundY);
    for (const f of shown) this.addFootprint(model, f.elevation + 0.01);
    for (const box of model.rooms) this.addRoom(box);
    this.placeSun(model);
  }

  private addGround(model: SceneModel, y: number): void {
    const span = Math.max(model.footprint.width, model.footprint.depth);
    const cell = gridCellFor(model.footprint);
    const size = Math.ceil((span * 2.2) / (cell * 2)) * cell * 2;
    // Snap the centre to a whole cell so grid lines pass through the plan origin (0, 0).
    const cx = Math.round(model.footprint.width / 2 / cell) * cell, cz = -Math.round(model.footprint.depth / 2 / cell) * cell;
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

  private addFootprint(model: SceneModel, y: number): void {
    const { width: w, depth: d } = model.footprint;
    const pts = [[0, 0], [w, 0], [w, -d], [0, -d]].map(([x, z]) => new THREE.Vector3(x, y, z));
    this.content.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: COLORS.footprint })));
  }

  private addRoom(box: RoomBox): void {
    const selected = box.key === this.selectedKey;
    // core's ROOM_COLORS are linear RGB, the same numbers the glTF export uses as baseColorFactor.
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

    if (box.error || selected) {
      // A second, slightly larger outline: the "breathing" halo on errors, a steady frame on the selection.
      const halo = new THREE.LineBasicMaterial({ color: box.error ? COLORS.error : COLORS.edgeSelected, transparent: true, opacity: 0.9 });
      const outline = new THREE.LineSegments(this.unitEdges, halo);
      outline.position.copy(mesh.position);
      outline.scale.set(box.size[0] + 0.14, box.size[1] + 0.14, box.size[2] + 0.14);
      outline.renderOrder = 4;
      this.content.add(outline);
      if (box.error) this.pulsing.push({ fill, halo });
    }

    for (const o of box.openings) {
      const mat = new THREE.MeshStandardMaterial({ color: o.invalid ? COLORS.error : o.kind === "door" ? COLORS.door : COLORS.window, roughness: 0.6, emissive: o.invalid ? COLORS.error : 0x000000, emissiveIntensity: o.invalid ? 0.4 : 0 });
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

  private placeSun(model: SceneModel): void {
    const c = new THREE.Vector3(...model.center), r = model.radius;
    this.sun.position.copy(c).add(new THREE.Vector3(-0.55, 1.25, 0.75).multiplyScalar(r * 2));
    this.sun.target.position.copy(c);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -r * 1.6;
    cam.right = cam.top = r * 1.6;
    cam.near = 0.1;
    cam.far = r * 8;
    cam.updateProjectionMatrix();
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
    if (this.pulsing.length && !this.reducedMotion) {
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
