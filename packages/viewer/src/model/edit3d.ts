/**
 * Editing a room directly in the 3D view (Phase 2, WP3): the geometry, free of Three.js and the DOM.
 *
 * The 3D view only turns a pointer into a ray and draws what this module returns. Everything that
 * decides where a room ends up (hit-testing, snapping, the patch that is committed) is here and
 * reuses the 2D plan maths in floorplan2d.ts, so a drag in 3D and a drag in 2D give the same result.
 *
 * Coordinates (see sceneModel.ts): scene x = plan X (east), scene y = up, scene z = -plan Y (north).
 */
import type { RoomBox, SceneModel, Vec3 } from "./sceneModel.js";
import {
  handlePositions, hitTestHandle, moveRoomRect, resizeRoomRect, RESIZE_HANDLES,
  type EditResult, type PlanPoint, type PlanRect, type ResizeHandle, type SnapOptions,
} from "./floorplan2d.js";

export interface Ray3 { origin: Vec3; direction: Vec3 }

/** Grid step used when the caller does not say (the 2D plan's default). */
export const DEFAULT_EDIT3D_GRID = 0.25;

/** Scene point for a plan point at height y. */
export function planToScene(p: PlanPoint, y: number): Vec3 { return [p.x, y, -p.y]; }
/** Plan point under a scene point (height dropped). */
export function sceneToPlan(v: Vec3): PlanPoint { return { x: v[0], y: -v[2] + 0 }; }

/**
 * Where a ray meets the horizontal plane at height `planeY`, as a plan point. Null when the ray is
 * parallel to the plane (within a grazing angle that would make the point useless) or the plane is
 * behind the ray's origin.
 */
export function rayToPlan(ray: Ray3, planeY: number): PlanPoint | null {
  const [ox, oy, oz] = ray.origin, [dx, dy, dz] = ray.direction;
  const len = Math.hypot(dx, dy, dz);
  if (!(len > 0) || Math.abs(dy) / len < 0.02) return null;
  const t = (planeY - oy) / dy;
  if (!(t > 0) || !Number.isFinite(t)) return null;
  return sceneToPlan([ox + dx * t, planeY, oz + dz * t]);
}

/** Metres covered by `pixels` on screen at `distance` from a perspective camera. */
export function metresPerPixels(distance: number, fovDegrees: number, viewportHeightPx: number, pixels: number): number {
  if (!(viewportHeightPx > 0)) return 0;
  return (2 * distance * Math.tan((fovDegrees * Math.PI) / 360) / viewportHeightPx) * pixels;
}

/** Height of the plane the handles sit on and the drag is measured in: the top of the room's box. */
export function editPlaneY(box: Pick<RoomBox, "center" | "size">): number { return box.center[1] + box.size[1] / 2; }

export function rectOf(box: PlanRect): PlanRect { return { x: box.x, y: box.y, width: box.width, depth: box.depth }; }

/** The 8 resize handles of a room, as scene points on its edit plane. */
export function handleScenePositions(rect: PlanRect, planeY: number): { handle: ResizeHandle; position: Vec3 }[] {
  const at = handlePositions(rect);
  return RESIZE_HANDLES.map((handle) => ({ handle, position: planToScene(at[handle], planeY) }));
}

/** The corners of a rectangle on the edit plane, counter-clockwise from the south-west, for an outline. */
export function outlineScenePoints(rect: PlanRect, planeY: number): Vec3[] {
  const { x, y, width: w, depth: d } = rect;
  return [planToScene({ x, y }, planeY), planToScene({ x: x + w, y }, planeY), planToScene({ x: x + w, y: y + d }, planeY), planToScene({ x, y: y + d }, planeY)];
}

export type Edit3dDrag =
  | { kind: "move"; origin: PlanRect; start: PlanPoint }
  | { kind: "resize"; origin: PlanRect; handle: ResizeHandle };

/**
 * What a press starts. A handle within `tolerance` wins; otherwise a press on the room itself
 * (`onBody`: the caller saw the pointer on the room, not on something in front of it) moves it;
 * anything else is not an edit and the camera keeps the gesture.
 */
export function beginEdit3d(rect: PlanRect, at: PlanPoint | null, tolerance: number, onBody: boolean): Edit3dDrag | null {
  if (!at) return null;
  const origin = rectOf(rect);
  const handle = hitTestHandle(origin, at, tolerance);
  if (handle) return { kind: "resize", origin, handle };
  if (onBody) return { kind: "move", origin, start: at };
  return null;
}

/** The room rectangle while the pointer is at `at` (snapped; nothing is committed). */
export function previewEdit3d(drag: Edit3dDrag, at: PlanPoint, snap: SnapOptions = {}): EditResult {
  return drag.kind === "move"
    ? moveRoomRect(drag.origin, { dx: at.x - drag.start.x, dy: at.y - drag.start.y }, snap)
    : resizeRoomRect(drag.origin, drag.handle, at, snap);
}

export type RoomGeometryPatch = Partial<PlanRect>;

/** What to write back on release, or null when the drag changed nothing. A move only writes x and y. */
export function edit3dPatch(drag: Edit3dDrag, preview: PlanRect | null): RoomGeometryPatch | null {
  if (!preview) return null;
  const o = drag.origin;
  if (drag.kind === "move") return preview.x !== o.x || preview.y !== o.y ? { x: preview.x, y: preview.y } : null;
  if (preview.x === o.x && preview.y === o.y && preview.width === o.width && preview.depth === o.depth) return null;
  return { x: preview.x, y: preview.y, width: preview.width, depth: preview.depth };
}

/**
 * Snapping for a room of the scene model: the grid, the site outline and the other rooms on the same
 * floor, exactly what the 2D plan snaps to. `grid` 0 turns snapping off.
 */
export function snapOptionsFor(model: Pick<SceneModel, "footprint" | "rooms">, box: Pick<RoomBox, "key" | "floorLevel">, grid: number = DEFAULT_EDIT3D_GRID): SnapOptions {
  const on = grid > 0;
  return {
    enabled: on,
    ...(on ? { grid } : {}),
    footprint: model.footprint,
    rooms: model.rooms.filter((r) => r.floorLevel === box.floorLevel && r.key !== box.key && !r.degenerate).map((r) => ({ id: r.roomId, ...rectOf(r) })),
  };
}

/** "5 × 3 m" for the live size readout. */
export function describeEditSize(rect: PlanRect): string {
  const f = (v: number) => String(Math.round(v * 100) / 100);
  return `${f(rect.width)} × ${f(rect.depth)} m`;
}
