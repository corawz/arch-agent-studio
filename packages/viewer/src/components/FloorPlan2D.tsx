/**
 * Interactive 2D floor plan for the sandbox (Phase 2, WP2).
 *
 * One floor of the building drawn as an SVG, edited with the pointer (mouse and touch alike).
 * All geometry and snapping comes from model/floorplan2d.ts. While a drag is in progress the
 * component only draws a local preview; the model is asked to change once, on pointer-up, through
 * the callbacks. The component never touches the session itself.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ROOM_COLORS, ROOM_TYPES, type Building, type Opening, type Room, type RoomPatch, type RoomType, type ValidationReport } from "@arch-agent-studio/core";
import { useI18n } from "../i18n/context.js";
import { blueprintLabels, fitLabel, localizeFloorName, localizeRoomName } from "../i18n/localizeModel.js";
import { buildBlueprintPayload } from "../model/blueprintExport.js";
import { buildSceneModel, type RoomBox } from "../model/sceneModel.js";
import { SANDBOX_TEMPLATES, generateUniqueRoomId, isSandboxTemplateId, triggerBrowserDownload, type SandboxRoomInput, type SandboxTemplateId } from "../model/sandbox.js";
import { LOUPE_ZOOM, computeLoupeLayout, computeLoupeViewBox } from "../model/loupe.js";
import {
  DEFAULT_OPENING_WIDTH, OPENING_WIDTH_STEP, RESIZE_HANDLES, addRoomOpening, createPlanViewport, deleteRoomOpening, handlePositions,
  findOverlappingOpenings, hitTestPlan, moveRoomOpening, moveRoomRect, openingSegment, pixelToPlan, pixelsToMetres, placeOpeningAt, planToPixel,
  pointInRoom, projectPointToWall, rectFromDrag, resizeRoomOpening, resizeRoomRect, rotateRoom90, round2, wallLength,
  type EditResult, type PlanPoint, type PlanRect, type PlanViewport, type ResizeHandle, type RotateDirection,
  type SnapGuide, type SnapOptions,
} from "../model/floorplan2d.js";

export type PlanTool = "select" | "draw" | "door" | "window";
/** Grid step in metres; 0 turns all snapping off. */
export type PlanSnap = 0.25 | 0.5 | 1 | 0;

/** Canvas size used until the element has been measured (and in tests, where layout does not exist). */
export const PLAN_FALLBACK_SIZE = { width: 640, height: 480 } as const;
/** Free space around the footprint at zoom 1: room for the rulers. */
export const PLAN_PADDING = 34;
/** A drag shorter than this (pixels) is a tap, not a move. */
const TAP_SLOP_PX = 4;
/** Pick radius for handles and openings, in pixels (finger-sized). */
const PICK_RADIUS_PX = 12;
/** A drawn rectangle smaller than this (metres) on either side is an accidental tap. */
export const MIN_DRAW_SIZE = 0.2;
const MAX_ZOOM = 8;

export interface FloorPlan2DProps {
  building: Building | null;
  validation: ValidationReport;
  /** The floor being edited. */
  floorLevel: number;
  /** Selected room on that floor, if any. */
  selectedRoomId: string | null;
  canUndo: boolean;
  canRedo: boolean;
  onSelectRoom(roomId: string | null): void;
  /** The input carries the id the new room will get, so the caller can select it. Returns false when the model refused the room. */
  onAddRoom(input: SandboxRoomInput & { id: string }): boolean | void;
  onUpdateRoom(floorLevel: number, roomId: string, patch: RoomPatch): void;
  onDeleteRoom(floorLevel: number, roomId: string): void;
  onSelectFloor(level: number): void;
  onAddFloor(): void;
  onUndo(): void;
  onRedo(): void;
  /** The last edit the model refused (shown under the canvas), or null. */
  actionError?: string | null;
  /** True while an earlier step of the trace is on screen instead of the current model. */
  stale?: boolean;
  /** Go back to the current model (called before an edit when `stale`). */
  onShowLatest?(): void;
  /** The starter template the building began as, or null (an imported replay). */
  templateId?: SandboxTemplateId | null;
  /** Replace the building with a starter template. Without it the template picker is not shown. */
  onSelectTemplate?(id: SandboxTemplateId): void;
}

type Drag =
  | { kind: "move"; pointerId: number; roomId: string; start: PlanPoint; origin: PlanRect; preview: EditResult | null }
  | { kind: "resize"; pointerId: number; roomId: string; handle: ResizeHandle; origin: PlanRect; preview: EditResult | null }
  | { kind: "draw"; pointerId: number; start: PlanPoint; preview: EditResult | null }
  | { kind: "opening"; pointerId: number; roomId: string; openingId: string; downX: number; downY: number; preview: Opening[] | null }
  | { kind: "place"; pointerId: number; openingKind: "door" | "window"; preview: PlacePreview | null }
  | { kind: "pan"; pointerId: number; startPx: number; startPy: number; panX: number; panY: number };

/** Where a door/window being aimed would land: shown while the pointer is held down with the door/window tool. */
interface PlacePreview { roomId: string; wall: Opening["wall"]; offset: number; width: number }

/** A finger (or pen) on the canvas, in canvas pixels. Mouse drags never have one, so they never get a loupe. */
interface Finger { px: number; py: number; downPx: number; downPy: number; moved: boolean }

const css = (c: readonly number[]) => `rgb(${c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255)).join(" ")})`;
const fmt = (n: number) => String(round2(n));
/** A door/window width for the toolbar: one decimal ("2.0"), or two when the width needs them ("1.25"). */
const fmtWidth = (n: number) => (Math.abs(n * 10 - Math.round(n * 10)) < 1e-6 ? n.toFixed(1) : fmt(n));

/** The viewport the plan is drawn with; exported so tests can turn plan metres into pointer pixels. */
export function planViewportFor(
  footprint: { width: number; depth: number },
  size: { width: number; height: number } = PLAN_FALLBACK_SIZE,
  view: { zoom: number; panX: number; panY: number } = { zoom: 1, panX: 0, panY: 0 },
): PlanViewport {
  return createPlanViewport({
    footprint, canvasWidth: size.width, canvasHeight: size.height, padding: PLAN_PADDING,
    zoom: view.zoom, panX: view.panX, panY: view.panY,
  });
}

/** Grid lines to draw: every metre, or every 5 m when a metre would be only a few pixels. */
function gridLines(length: number, scale: number): number[] {
  const step = scale >= 9 ? 1 : scale >= 2.5 ? 5 : 20;
  const out: number[] = [];
  for (let v = 0; v <= length + 1e-9 && out.length < 400; v += step) out.push(v);
  return out;
}

/** Where the metre rulers carry a tick and a number: as dense as stays readable at this scale. */
function rulerMarks(length: number, scale: number): number[] {
  const step = [1, 2, 5, 10, 20, 50, 100].find((s) => s * scale >= 28) ?? 200;
  const out: number[] = [];
  for (let v = 0; v <= length + 1e-9 && out.length < 200; v += step) out.push(v);
  return out;
}

export function FloorPlan2D(p: FloorPlan2DProps) {
  const { t } = useI18n();
  const { building, floorLevel } = p;
  const floor = building?.floors.find((f) => f.level === floorLevel) ?? null;
  const rooms: readonly Room[] = floor?.rooms ?? [];
  const footprint = building?.footprint ?? { width: 10, depth: 10 };

  const [tool, setTool] = useState<PlanTool>("select");
  const [drawType, setDrawType] = useState<RoomType>("office");
  const [snap, setSnap] = useState<PlanSnap>(0.25);
  // Off by default: a finished room switches back to "Move" with the new room selected, so the next tap on it
  // moves or resizes it and never draws a second room on top. In memory only.
  const [continuousDraw, setContinuousDraw] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreId = useId();
  const moreToggleRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  // "More": the rarely used tools. Closes on a click outside it and on Escape. It closes on the click, not on the
  // press: the row sits above the canvas, so closing it mid-gesture would shift the plan under the pointer.
  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: Event) => {
      const target = e.target as Node | null;
      if (target && (moreMenuRef.current?.contains(target) || moreToggleRef.current?.contains(target))) return;
      setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Keep the keyboard where it was: a focused tool inside the row is about to disappear.
      if (moreMenuRef.current?.contains(document.activeElement)) moreToggleRef.current?.focus();
      setMoreOpen(false);
    };
    document.addEventListener("click", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("click", onDown, true); document.removeEventListener("keydown", onKey); };
  }, [moreOpen]);
  const [view, setView] = useState({ zoom: 1, panX: 0, panY: 0 });
  const [size, setSize] = useState<{ width: number; height: number }>(PLAN_FALLBACK_SIZE);
  // Opening ids repeat from room to room ("s-door"), so the selected door/window is remembered together with its room.
  const [openingSel, setOpeningSel] = useState<{ roomId: string; id: string } | null>(null);
  const setSelectedOpening = useCallback((id: string | null, roomId?: string) => setOpeningSel(id === null || roomId === undefined ? null : { roomId, id }), []);
  const selectedOpening = openingSel && openingSel.roomId === p.selectedRoomId ? openingSel.id : null;
  // Another room got selected (in 3D, in the side panel, by a reset): its door of the same id is not the one that was picked.
  useEffect(() => { setOpeningSel((s) => (s && s.roomId !== p.selectedRoomId ? null : s)); }, [p.selectedRoomId]);
  const [notice, setNotice] = useState<string | null>(null);
  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const setDrag = useCallback((d: Drag | null) => { dragRef.current = d; setDragState(d); }, []);
  // Only set while a touch/pen drag is in progress; it positions the loupe.
  const [finger, setFinger] = useState<Finger | null>(null);

  const canvasRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  // Follow the size of the canvas element. Without layout (tests) the fallback size stays.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth, height = el.clientHeight;
      if (width > 0 && height > 0) setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const selectedRoom = rooms.find((r) => r.id === p.selectedRoomId) ?? null;
  // A selected door/window only makes sense while its room is selected and still has it.
  const openingId = selectedRoom?.openings?.some((o) => o.id === selectedOpening) ? selectedOpening : null;
  const activeOpening = openingId ? selectedRoom?.openings?.find((o) => o.id === openingId) ?? null : null;
  useEffect(() => { setDrag(null); }, [floorLevel, building?.id, setDrag]);
  // Another building (a template switch, or undoing one): fit it to the canvas and forget the selected door/window.
  useEffect(() => { setView({ zoom: 1, panX: 0, panY: 0 }); setSelectedOpening(null); }, [building?.id, setSelectedOpening]);
  // The model changed under a drag in progress (undo by keyboard, an edit in the side panel): drop the drag.
  useEffect(() => { if (dragRef.current) setDrag(null); }, [building, setDrag]);
  // A new refusal from the model replaces whatever the hint line was saying.
  useEffect(() => { if (p.actionError) setNotice(null); }, [p.actionError]);

  /** Edits always apply to the current model: when an earlier step is on screen, show the current one first. */
  const staleGuard = (): boolean => {
    if (!p.stale) return false;
    p.onShowLatest?.();
    setNotice(t.planShowingLatest);
    return true;
  };

  const vp = useMemo(() => planViewportFor(footprint, size, view), [footprint.width, footprint.depth, size, view]); // eslint-disable-line react-hooks/exhaustive-deps

  // Colours and error flags come from the same scene model the 3D view draws, so both always agree.
  const boxes = useMemo(() => {
    const model = buildSceneModel(building, p.validation, { floorFilter: floorLevel, explode: 0 });
    const map = new Map<string, RoomBox>();
    for (const b of model?.rooms ?? []) if (b.floorLevel === floorLevel && !map.has(b.roomId)) map.set(b.roomId, b);
    return map;
  }, [building, p.validation, floorLevel]);

  const snapOptions = useCallback((excludeRoomId?: string): SnapOptions => ({
    enabled: snap !== 0,
    ...(snap !== 0 ? { grid: snap } : {}),
    footprint,
    rooms,
    ...(excludeRoomId !== undefined ? { excludeRoomId } : {}),
  }), [snap, footprint, rooms]);

  const toCanvas = (e: { clientX: number; clientY: number }): { px: number; py: number } => {
    const rect = svgRef.current?.getBoundingClientRect();
    return { px: e.clientX - (rect?.left ?? 0), py: e.clientY - (rect?.top ?? 0) };
  };
  const toPlan = (e: { clientX: number; clientY: number }): PlanPoint => pixelToPlan(vp, toCanvas(e));

  // ---------------------------------------------------------------- commands

  const deleteSelection = () => {
    if (!selectedRoom || staleGuard()) return;
    if (openingId) {
      p.onUpdateRoom(floorLevel, selectedRoom.id, { openings: deleteRoomOpening(selectedRoom, openingId) });
      setSelectedOpening(null);
    } else {
      p.onDeleteRoom(floorLevel, selectedRoom.id);
    }
  };

  /** The selected door/window made `delta` metres wider, or null when that changes nothing or there is no free wall left for it. */
  const resizedOpenings = (delta: number): Opening[] | null => {
    if (!selectedRoom || !activeOpening) return null;
    const list = resizeRoomOpening(selectedRoom, activeOpening.id, round2(activeOpening.width + delta));
    const next = list.find((o) => o.id === activeOpening.id);
    // The limits can move the width the other way (a door as wide as its wall, or one narrower than the minimum): then the button does nothing.
    if (!next || (next.width - activeOpening.width) * delta < 1e-9) return null;
    if (delta < 0 || findOverlappingOpenings(list, next, next.id).length === 0) return list;
    // A neighbour is in the way on that side: grow towards the other side instead, if the wall is free there.
    const shifted = moveRoomOpening({ ...selectedRoom, openings: list }, next.id, { offset: next.offset - (next.width - activeOpening.width) });
    const moved = shifted.find((o) => o.id === next.id);
    return moved && findOverlappingOpenings(shifted, moved, moved.id).length === 0 ? shifted : null;
  };
  const narrowerOpenings = resizedOpenings(-OPENING_WIDTH_STEP);
  const widerOpenings = resizedOpenings(OPENING_WIDTH_STEP);
  const applyOpenings = (openings: Opening[] | null) => {
    if (!selectedRoom || !openings || staleGuard()) return;
    p.onUpdateRoom(floorLevel, selectedRoom.id, { openings });
  };

  const rotate = (direction: RotateDirection) => {
    if (!selectedRoom || staleGuard()) return;
    const r = rotateRoom90(selectedRoom, direction, snap !== 0 ? { grid: snap } : {});
    p.onUpdateRoom(floorLevel, selectedRoom.id, {
      x: r.x, y: r.y, width: r.width, depth: r.depth,
      ...(r.openings !== undefined ? { openings: r.openings } : {}),
    });
  };

  /** Download the floor on screen as an SVG drawing sheet, in the language on screen. */
  const exportBlueprint = () => {
    if (!building || !floor) return;
    triggerBrowserDownload(buildBlueprintPayload(building, floor.level, blueprintLabels(t)));
    setMoreOpen(false);
    moreToggleRef.current?.focus();
  };

  const zoomBy = (factor: number) => setView((v) => {
    const zoom = Math.min(MAX_ZOOM, Math.max(1, v.zoom * factor));
    // Back at 1 the plan is fitted again; keep the pan in proportion otherwise.
    return zoom === 1 ? { zoom: 1, panX: 0, panY: 0 } : { zoom, panX: v.panX * (zoom / v.zoom), panY: v.panY * (zoom / v.zoom) };
  });

  /** The wall spot a door/window dropped at this point would take, or why there is none. */
  const findPlacement = (kind: "door" | "window", at: PlanPoint): { target: Room; wall: Opening["wall"]; offset: number; width: number } | { error: string } => {
    const reach = pixelsToMetres(vp, PICK_RADIUS_PX * 2);
    let target: Room | null = null;
    let best = Infinity;
    for (const r of rooms) {
      if (!pointInRoom(r, at, reach)) continue;
      const d = projectPointToWall(r, at).distance;
      if (d < best) { best = d; target = r; }
    }
    if (!target) return { error: t.planNoWall };
    const wall = projectPointToWall(target, at).wall;
    const width = Math.min(DEFAULT_OPENING_WIDTH[kind], wallLength(target, wall));
    const spot = placeOpeningAt(target, at, width, { avoidOverlap: true, ...(snap !== 0 ? { grid: snap } : {}) });
    if (spot.overlaps || width <= 0) return { error: t.planNoFreeSpot };
    return { target, wall: spot.wall, offset: spot.offset, width };
  };

  const placeOpening = (kind: "door" | "window", at: PlanPoint) => {
    const spot = findPlacement(kind, at);
    if ("error" in spot) { setNotice(spot.error); return; }
    const { target, width } = spot;
    const openings = addRoomOpening(target, { kind, wall: spot.wall, offset: spot.offset, width });
    p.onUpdateRoom(floorLevel, target.id, { openings });
    p.onSelectRoom(target.id);
    setSelectedOpening(openings[openings.length - 1]?.id ?? null, target.id);
  };

  // ---------------------------------------------------------------- pointer

  /** The selected room's opening at this point, ignoring the resize handles drawn over it. */
  const openingUnder = (at: PlanPoint): { openingId: string } | null => {
    if (!selectedRoom) return null;
    const hit = hitTestPlan([selectedRoom], at, { tolerance: pixelsToMetres(vp, PICK_RADIUS_PX) });
    return hit?.kind === "opening" ? { openingId: hit.openingId } : null;
  };

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!floor || dragRef.current || (e.pointerType === "mouse" && e.button !== 0)) return;
    if (staleGuard()) return;
    setNotice(null);
    const at = toPlan(e);
    const pointerId = e.pointerId;
    if (e.pointerType === "touch" || e.pointerType === "pen") {
      const c = toCanvas(e);
      setFinger({ px: c.px, py: c.py, downPx: c.px, downPy: c.py, moved: false });
    } else {
      setFinger(null);
    }
    try { e.currentTarget.setPointerCapture?.(pointerId); } catch { /* not capturable (synthetic event): the drag still works inside the canvas */ }

    if (tool === "draw") { setDrag({ kind: "draw", pointerId, start: at, preview: null }); return; }
    if (tool === "door" || tool === "window") {
      // The landing spot is known from the press on, so the loupe never opens empty over a wall.
      const spot = findPlacement(tool, at);
      setDrag({ kind: "place", pointerId, openingKind: tool, preview: "error" in spot ? null : { roomId: spot.target.id, wall: spot.wall, offset: spot.offset, width: spot.width } });
      return;
    }

    const hit = hitTestPlan(rooms, at, { ...(selectedRoom ? { selectedRoomId: selectedRoom.id } : {}), tolerance: pixelsToMetres(vp, PICK_RADIUS_PX) });
    const room = hit ? rooms.find((r) => r.id === hit.roomId) : undefined;
    if (!hit || !room) {
      p.onSelectRoom(null);
      setSelectedOpening(null);
      setDrag({ kind: "pan", pointerId, startPx: e.clientX, startPy: e.clientY, panX: view.panX, panY: view.panY });
      return;
    }
    const origin: PlanRect = { x: room.x, y: room.y, width: room.width, depth: room.depth };
    // A door in the middle of a wall sits under that wall's resize handle. The handle wins, except for
    // the opening that is already selected (tap the handle once to select the opening under it).
    if (hit.kind === "handle" && openingId && openingUnder(at)?.openingId === openingId) {
      setDrag({ kind: "opening", pointerId, roomId: room.id, openingId, downX: e.clientX, downY: e.clientY, preview: null });
    } else if (hit.kind === "handle") {
      setDrag({ kind: "resize", pointerId, roomId: room.id, handle: hit.handle, origin, preview: null });
    } else if (hit.kind === "opening") {
      if (room.id !== p.selectedRoomId) p.onSelectRoom(room.id);
      setSelectedOpening(hit.openingId, room.id);
      setDrag({ kind: "opening", pointerId, roomId: room.id, openingId: hit.openingId, downX: e.clientX, downY: e.clientY, preview: null });
    } else {
      if (room.id !== p.selectedRoomId) p.onSelectRoom(room.id);
      setSelectedOpening(null);
      setDrag({ kind: "move", pointerId, roomId: room.id, start: at, origin, preview: null });
    }
  };

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const at = toPlan(e);
    if (e.pointerType === "touch" || e.pointerType === "pen") {
      const c = toCanvas(e);
      setFinger((f) => (f ? { ...f, px: c.px, py: c.py, moved: f.moved || Math.hypot(c.px - f.downPx, c.py - f.downPy) >= TAP_SLOP_PX } : f));
    }
    switch (d.kind) {
      case "move": {
        const dx = at.x - d.start.x, dy = at.y - d.start.y;
        if (!d.preview && Math.hypot(dx, dy) * vp.scale < TAP_SLOP_PX) return;
        setDrag({ ...d, preview: moveRoomRect(d.origin, { dx, dy }, snapOptions(d.roomId)) });
        return;
      }
      case "resize":
        setDrag({ ...d, preview: resizeRoomRect(d.origin, d.handle, at, snapOptions(d.roomId)) });
        return;
      case "draw":
        setDrag({ ...d, preview: rectFromDrag(d.start, at, snapOptions()) });
        return;
      case "opening": {
        const room = rooms.find((r) => r.id === d.roomId);
        const o = room?.openings?.find((x) => x.id === d.openingId);
        if (!room || !o) return;
        // A tap only selects. Measured on the screen, not on the canvas: selecting a door can add a toolbar
        // row and shift the canvas under a finger that has not moved.
        if (!d.preview && Math.hypot(e.clientX - d.downX, e.clientY - d.downY) < TAP_SLOP_PX) return;
        // Stays on its own wall: the pointer only slides it along.
        const spot = placeOpeningAt(room, at, o.width, { wall: o.wall, avoidOverlap: true, ignoreId: o.id, ...(snap !== 0 ? { grid: snap } : {}) });
        if (spot.overlaps) return;
        setDrag({ ...d, preview: moveRoomOpening(room, o.id, { offset: spot.offset }) });
        return;
      }
      case "pan":
        if (view.zoom > 1) setView((v) => ({ ...v, panX: d.panX + e.clientX - d.startPx, panY: d.panY + e.clientY - d.startPy }));
        return;
      case "place": {
        // Held down and dragged: show where the door/window would land. Nothing is written before release.
        const spot = findPlacement(d.openingKind, at);
        setDrag({ ...d, preview: "error" in spot ? null : { roomId: spot.target.id, wall: spot.wall, offset: spot.offset, width: spot.width } });
        return;
      }
    }
  };

  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    setDrag(null);
    try { e.currentTarget.releasePointerCapture?.(e.pointerId); } catch { /* was not captured */ }
    switch (d.kind) {
      case "move": {
        const r = d.preview;
        if (r && (r.x !== d.origin.x || r.y !== d.origin.y)) p.onUpdateRoom(floorLevel, d.roomId, { x: r.x, y: r.y });
        return;
      }
      case "resize": {
        const r = d.preview;
        if (r && (r.x !== d.origin.x || r.y !== d.origin.y || r.width !== d.origin.width || r.depth !== d.origin.depth)) {
          p.onUpdateRoom(floorLevel, d.roomId, { x: r.x, y: r.y, width: r.width, depth: r.depth });
        } else {
          // A tap on a handle that changed nothing: select the opening under it, if there is one.
          const under = openingUnder(toPlan(e));
          if (under) setSelectedOpening(under.openingId, d.roomId);
        }
        return;
      }
      case "draw": {
        const r = d.preview;
        if (!r || !building || r.width < MIN_DRAW_SIZE || r.depth < MIN_DRAW_SIZE) return;
        const id = generateUniqueRoomId(building, floorLevel, drawType);
        const added = p.onAddRoom({ floorLevel, id, name: t.planNewRoomName(drawType), type: drawType, x: r.x, y: r.y, width: r.width, depth: r.depth });
        // The parent selects the new room, so its handles show at once. A refused room leaves the tool on "Draw".
        if (added !== false && !continuousDraw) setTool("select");
        return;
      }
      case "opening": {
        const room = rooms.find((r) => r.id === d.roomId);
        const before = room?.openings?.find((o) => o.id === d.openingId);
        const after = d.preview?.find((o) => o.id === d.openingId);
        if (d.preview && before && after && after.offset !== before.offset) p.onUpdateRoom(floorLevel, d.roomId, { openings: d.preview });
        return;
      }
      case "place":
        placeOpening(d.openingKind, toPlan(e));
        return;
      case "pan":
        return;
    }
  };

  const onPointerCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) setDrag(null);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Keys pressed in a toolbar control (the type, snap and floor selects) belong to that control.
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return;
    if (e.key === "Escape") {
      if (moreOpen) return; // this Escape only closes the More row; the selection stays
      if (dragRef.current) setDrag(null);
      else if (openingId) setSelectedOpening(null);
      else p.onSelectRoom(null);
    } else if ((e.key === "Delete" || e.key === "Backspace") && selectedRoom) {
      e.preventDefault();
      deleteSelection();
    }
  };

  // ---------------------------------------------------------------- drawing

  const preview = drag && (drag.kind === "move" || drag.kind === "resize" || drag.kind === "draw") ? drag.preview : null;
  const previewRoomId = drag && (drag.kind === "move" || drag.kind === "resize") && drag.preview ? drag.roomId : null;
  const openingPreview = drag?.kind === "opening" && drag.preview ? { roomId: drag.roomId, openings: drag.preview } : null;

  /** The room as it should be drawn right now: with the drag preview applied. */
  const shown = (r: Room): Room => {
    if (preview && previewRoomId === r.id) return { ...r, x: preview.x, y: preview.y, width: preview.width, depth: preview.depth };
    if (openingPreview?.roomId === r.id) return { ...r, openings: openingPreview.openings };
    return r;
  };

  const px = (pt: PlanPoint) => planToPixel(vp, pt);
  const sw = px({ x: 0, y: 0 }), ne = px({ x: footprint.width, y: footprint.depth });
  const guides: SnapGuide[] = preview?.guides ?? [];
  const selectedShown = selectedRoom ? shown(selectedRoom) : null;

  // `bare` is the copy inside the loupe: same shapes, no test ids and no labels.
  const renderOpening = (r: Room, o: Opening, invalid: boolean, bare = false) => {
    const seg = openingSegment(r, o);
    const a = px(seg.a), b = px(seg.b);
    const horizontal = o.wall === "south" || o.wall === "north";
    // Unit vector pointing into the room, in pixels (screen y grows downwards).
    const inX = o.wall === "west" ? 1 : o.wall === "east" ? -1 : 0;
    const inY = o.wall === "south" ? -1 : o.wall === "north" ? 1 : 0;
    const len = Math.hypot(b.px - a.px, b.py - a.py);
    const active = selectedRoom?.id === r.id && openingId === o.id;
    const cls = `plan-opening plan-${o.kind}${invalid ? " is-error" : ""}${active ? " is-selected" : ""}`;
    return (
      <g key={o.id} className={cls} {...(bare ? {} : { "data-testid": `plan-opening-${r.id}-${o.id}`, "data-kind": o.kind, "data-wall": o.wall, "data-offset": o.offset, "data-width": o.width })}>
        <line className="plan-opening-gap" x1={a.px} y1={a.py} x2={b.px} y2={b.py} />
        {o.kind === "door" ? (
          <>
            <line className="plan-opening-mark" x1={a.px} y1={a.py} x2={a.px + inX * len} y2={a.py + inY * len} />
            <path className="plan-opening-swing" d={`M ${a.px + inX * len} ${a.py + inY * len} Q ${b.px + inX * len} ${b.py + inY * len} ${b.px} ${b.py}`} />
          </>
        ) : (
          <>
            <line className="plan-opening-mark" x1={a.px + (horizontal ? 0 : -2)} y1={a.py + (horizontal ? -2 : 0)} x2={b.px + (horizontal ? 0 : -2)} y2={b.py + (horizontal ? -2 : 0)} />
            <line className="plan-opening-mark" x1={a.px + (horizontal ? 0 : 2)} y1={a.py + (horizontal ? 2 : 0)} x2={b.px + (horizontal ? 0 : 2)} y2={b.py + (horizontal ? 2 : 0)} />
          </>
        )}
      </g>
    );
  };

  const renderRoom = (room: Room, bare = false) => {
    const r = shown(room);
    const box = boxes.get(room.id);
    const nw = px({ x: r.x, y: r.y + r.depth });
    const w = Math.max(0, r.width * vp.scale), h = Math.max(0, r.depth * vp.scale);
    const isSelected = room.id === p.selectedRoomId;
    const error = box?.error ?? false;
    const invalidOpenings = new Set((box?.openings ?? []).filter((o) => o.invalid).map((o) => o.id));
    const cx = nw.px + w / 2, cy = nw.py + h / 2;
    const roomy = w >= 74 && h >= 46;
    if (bare) {
      return (
        <g key={room.id} className={`plan-room${error ? " is-error" : ""}${isSelected ? " is-selected" : ""}`}>
          <rect className="plan-room-fill" x={nw.px} y={nw.py} width={w} height={h} fill={box ? css(box.color) : "#d9d5cb"} />
          {(r.openings ?? []).map((o) => renderOpening(r, o, invalidOpenings.has(o.id), true))}
        </g>
      );
    }
    return (
      <g key={room.id} className={`plan-room${error ? " is-error" : ""}${isSelected ? " is-selected" : ""}`}
        data-testid={`plan-room-${room.id}`} data-error={error ? "true" : "false"} data-selected={isSelected ? "true" : "false"}>
        <rect className="plan-room-fill" x={nw.px} y={nw.py} width={w} height={h} fill={box ? css(box.color) : "#d9d5cb"} />
        {w >= 30 && h >= 16 && (
          <text className="plan-room-name" x={cx} y={roomy ? cy - 7 : cy} textAnchor="middle" dominantBaseline="middle">
            {fitLabel(localizeRoomName(r, t), w / 7)}
          </text>
        )}
        {roomy && (
          <text className="plan-room-size" x={cx} y={cy + 9} textAnchor="middle" dominantBaseline="middle">
            {`${fmt(r.width)}×${fmt(r.depth)} m · ${fmt(r.width * r.depth)} m²`}
          </text>
        )}
        {(r.openings ?? []).map((o) => renderOpening(r, o, invalidOpenings.has(o.id)))}
      </g>
    );
  };

  // The door/window being aimed (pointer held down with the door/window tool).
  const placeSeg = (() => {
    if (drag?.kind !== "place" || !drag.preview) return null;
    const room = rooms.find((r) => r.id === drag.preview!.roomId);
    if (!room) return null;
    const seg = openingSegment(room, drag.preview);
    return { a: px(seg.a), b: px(seg.b), kind: drag.openingKind };
  })();

  // ---------------------------------------------------------------- touch loupe
  // A finger covers the spot it aims at: while one drags, a magnifier floats beside it. Never for a mouse.
  const loupe = (() => {
    if (!drag || !finger || drag.kind === "pan") return null;
    const at = { px: finger.px, py: finger.py };
    let focus = at;
    let readout = "";
    const size2 = (r: PlanRect) => `${fmt(r.width)} × ${fmt(r.depth)} m`;
    switch (drag.kind) {
      case "draw": {
        const r = drag.preview;
        if (r) {
          // The corner being dragged: the one away from where the drag began.
          const cx = Math.abs(r.x - drag.start.x) > Math.abs(r.x + r.width - drag.start.x) ? r.x : r.x + r.width;
          const cy = Math.abs(r.y - drag.start.y) > Math.abs(r.y + r.depth - drag.start.y) ? r.y : r.y + r.depth;
          focus = px({ x: cx, y: cy });
          readout = size2(r);
        } else {
          readout = `(${fmt(drag.start.x)}, ${fmt(drag.start.y)}) m`;
        }
        break;
      }
      case "resize": {
        const r = drag.preview ?? drag.origin;
        focus = px(handlePositions(r)[drag.handle]);
        readout = size2(r);
        break;
      }
      case "move": {
        if (!drag.preview) return null; // still a tap
        readout = `(${fmt(drag.preview.x)}, ${fmt(drag.preview.y)}) m`;
        break;
      }
      case "opening": {
        if (!finger.moved) return null; // a tap only selects the door/window
        const room = rooms.find((r) => r.id === drag.roomId);
        const o = (drag.preview ?? room?.openings)?.find((x) => x.id === drag.openingId);
        if (!room || !o) return null;
        const seg = openingSegment(room, o);
        focus = px({ x: (seg.a.x + seg.b.x) / 2, y: (seg.a.y + seg.b.y) / 2 });
        readout = `${fmt(o.offset)} m`;
        break;
      }
      case "place": {
        if (placeSeg && drag.preview) {
          focus = { px: (placeSeg.a.px + placeSeg.b.px) / 2, py: (placeSeg.a.py + placeSeg.b.py) / 2 };
          readout = `${fmt(drag.preview.offset)} m`;
        } else {
          readout = "—";
        }
        break;
      }
    }
    const layout = computeLoupeLayout({ canvas: size, finger: at });
    return { layout, focus, readout, box: computeLoupeViewBox(focus, layout.radius * 2, LOUPE_ZOOM) };
  })();

  const hint = tool === "select" ? t.planHintSelect : tool === "draw" ? t.planHintDraw : tool === "door" ? t.planHintDoor : t.planHintWindow;
  const tools: readonly { id: PlanTool; label: string; short: string }[] = [
    { id: "select", label: t.planToolSelect, short: t.planToolSelect }, { id: "draw", label: t.planToolDraw, short: t.planToolDrawShort },
    { id: "door", label: t.planToolDoor, short: t.planToolDoorShort }, { id: "window", label: t.planToolWindow, short: t.planToolWindowShort },
  ];
  const typeColor = ROOM_COLORS[drawType] ?? ROOM_COLORS.other;
  const typeSwatch = `rgb(${typeColor.map((c) => Math.round(c * 255)).join(", ")})`;

  return (
    <section className="plan2d" aria-label={t.planAria} data-testid="floorplan-2d" data-tool={tool} onKeyDown={onKeyDown}>
      <div className="plan-toolbar" role="toolbar" aria-label={t.planToolsAria}>
        <div className="plan-group">
          {tools.map((x) => (
            <button type="button" key={x.id} aria-pressed={tool === x.id} onClick={() => { setTool(x.id); setNotice(null); }} {...(x.short !== x.label ? { "aria-label": x.label, title: x.label } : {})} data-testid={`plan-tool-${x.id}`}>
              {/* A phone gets the short word where the full label would not fit beside undo, redo and More. */}
              {x.short === x.label ? x.label : <><span className="plan-wide">{x.label}</span><span className="plan-narrow">{x.short}</span></>}
            </button>
          ))}
        </div>
        <div className="plan-group plan-group-end">
          <button type="button" onClick={p.onUndo} disabled={!p.canUndo} aria-label={t.planUndo} title={t.planUndo} data-testid="plan-undo">↶<span>{t.planUndo}</span></button>
          <button type="button" onClick={p.onRedo} disabled={!p.canRedo} aria-label={t.planRedo} title={t.planRedo} data-testid="plan-redo">↷<span>{t.planRedo}</span></button>
          <button type="button" className="plan-more-toggle" ref={moreToggleRef} onClick={() => setMoreOpen((o) => !o)} aria-expanded={moreOpen} {...(moreOpen ? { "aria-controls": moreId } : {})} aria-label={t.planMoreAria} title={t.planMoreAria} data-testid="plan-more-toggle">
            <span className="plan-more-word">{t.planMore}</span> {moreOpen ? "▴" : "▾"}
          </button>
        </div>
      </div>

      {/* Second row: the floor on the left, always; on the right whatever the current tool needs. */}
      <div className="plan-subbar" data-testid="plan-subbar">
        <label className="plan-field plan-floor-field">
          <span>{t.planFloorLabel}</span>
          <select aria-label={t.planFloorAria} value={floor ? String(floor.level) : ""} onChange={(e) => p.onSelectFloor(Number(e.target.value))} disabled={!building || building.floors.length === 0} data-testid="plan-floor">
            {(building?.floors ?? []).map((f) => <option key={f.level} value={f.level}>{localizeFloorName(f, t)}</option>)}
          </select>
        </label>
        {tool === "draw" ? (
          <div className="plan-context plan-draw-context" data-testid="plan-draw-context">
            <label className="plan-field">
              <span className="plan-type-swatch" aria-hidden="true" style={{ background: typeSwatch }} data-testid="plan-type-swatch" />
              <span>{t.planDrawTypeLabel}</span>
              <select aria-label={t.planDrawTypeAria} value={drawType} onChange={(e) => setDrawType(e.target.value as RoomType)} data-testid="plan-draw-type">
                {ROOM_TYPES.map((rt) => <option key={rt} value={rt}>{t.roomType(rt)}</option>)}
              </select>
            </label>
            <button type="button" className="plan-continuous" aria-pressed={continuousDraw} onClick={() => setContinuousDraw((c) => !c)} title={t.planDrawContinuousTitle} data-testid="plan-draw-continuous">{t.planDrawContinuous}</button>
          </div>
        ) : activeOpening ? (
          <div className="plan-context plan-opening-context" role="group" aria-label={t.planOpeningContextAria} data-testid="plan-opening-context" data-opening-kind={activeOpening.kind}>
            <span className="plan-opening-label" data-testid="plan-opening-label">{activeOpening.kind === "door" ? t.planOpeningDoor : t.planOpeningWindow} {fmtWidth(activeOpening.width)}m</span>
            <button type="button" className="plan-step" onClick={() => applyOpenings(narrowerOpenings)} disabled={!narrowerOpenings} aria-label={t.planOpeningNarrow} title={t.planOpeningNarrow} data-testid="plan-opening-narrow">−</button>
            <button type="button" className="plan-step" onClick={() => applyOpenings(widerOpenings)} disabled={!widerOpenings} aria-label={t.planOpeningWiden} title={t.planOpeningWiden} data-testid="plan-opening-widen">+</button>
            <button type="button" className="plan-danger" onClick={deleteSelection} aria-label={activeOpening.kind === "door" ? t.planDeleteDoorAria : t.planDeleteWindowAria} title={activeOpening.kind === "door" ? t.planDeleteDoorAria : t.planDeleteWindowAria} data-testid="plan-delete-opening">{activeOpening.kind === "door" ? t.planDeleteDoor : t.planDeleteWindow}</button>
            <button type="button" className="plan-step" onClick={() => setSelectedOpening(null)} aria-label={t.planOpeningDone} title={t.planOpeningDone} data-testid="plan-opening-done">×</button>
          </div>
        ) : (
          <div className="plan-context">
            <button type="button" onClick={() => rotate("cw")} disabled={!selectedRoom} aria-label={t.planRotateCw} title={t.planRotateCw} data-testid="plan-rotate-cw">↻<span className="plan-wide">{t.planRotateShort}</span><span className="plan-narrow">90°</span></button>
            <button type="button" className="plan-danger" onClick={deleteSelection} disabled={!selectedRoom} aria-label={t.planDeleteAria} title={t.planDeleteAria} data-testid="plan-delete">{t.planDelete}</button>
          </div>
        )}
      </div>

      {moreOpen && (
        <div className="plan-more" id={moreId} ref={moreMenuRef} role="group" aria-label={t.planMoreAria} data-testid="plan-more-menu">
          {p.onSelectTemplate && (
            <label className="plan-more-field plan-template-field">
              <span>{t.planTemplateLabel}</span>
              <select aria-label={t.planTemplateAria} title={t.planTemplateAria} value={p.templateId ?? ""} data-testid="plan-template-select"
                onChange={(e) => { if (isSandboxTemplateId(e.target.value)) { p.onSelectTemplate?.(e.target.value); setMoreOpen(false); moreToggleRef.current?.focus(); } }}>
                {!p.templateId && <option value="" disabled>{t.templateCustom}</option>}
                {SANDBOX_TEMPLATES.map((x) => <option key={x.id} value={x.id}>{t.templateNames[x.id]}</option>)}
              </select>
            </label>
          )}
          <button type="button" onClick={() => rotate("ccw")} disabled={!selectedRoom} aria-label={t.planRotateCcw} title={t.planRotateCcw} data-testid="plan-rotate-ccw">↺ {t.planRotateCcwShort}</button>
          <label className="plan-more-field">
            <span>{t.planSnapLabel}</span>
            <select aria-label={t.planSnapAria} value={String(snap)} onChange={(e) => setSnap(Number(e.target.value) as PlanSnap)} data-testid="plan-snap">
              <option value="0.25">{t.planSnapFine}</option>
              <option value="0.5">{t.planSnapStandard}</option>
              <option value="1">{t.planSnapWhole}</option>
              <option value="0">{t.planSnapOff}</option>
            </select>
          </label>
          <button type="button" onClick={() => zoomBy(1 / 1.25)} disabled={view.zoom <= 1} aria-label={t.planZoomOut} title={t.planZoomOut} data-testid="plan-zoom-out">{t.planZoomOutLabel}</button>
          <button type="button" onClick={() => zoomBy(1.25)} disabled={view.zoom >= MAX_ZOOM} aria-label={t.planZoomIn} title={t.planZoomIn} data-testid="plan-zoom-in">{t.planZoomInLabel}</button>
          <button type="button" onClick={() => setView({ zoom: 1, panX: 0, panY: 0 })} data-testid="plan-fit">{t.planFit}</button>
          <button type="button" onClick={p.onAddFloor} disabled={!building} data-testid="plan-add-floor">{t.planAddFloor}</button>
          <button type="button" onClick={exportBlueprint} disabled={!building || !floor} title={t.exportSvgTitle} data-testid="plan-export-svg">{t.planExportSvg}</button>
          <p className="plan-snap-help" data-testid="plan-snap-help">{t.planSnapHelp}</p>
        </div>
      )}

      <div className="plan-canvas" ref={canvasRef} tabIndex={0} data-zoom={view.zoom}>
        {!floor ? (
          <p className="plan-empty muted">{t.planEmpty}</p>
        ) : (
          <svg
            ref={svgRef}
            className="plan-svg"
            width={size.width}
            height={size.height}
            viewBox={`0 0 ${size.width} ${size.height}`}
            role="img"
            aria-label={`${t.planAria}: ${localizeFloorName(floor, t)}`}
            data-testid="plan-svg"
            data-floor={floor.level}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
          >
            <g className="plan-grid" aria-hidden="true">
              {gridLines(footprint.width, vp.scale).map((v) => { const a = px({ x: v, y: 0 }); return <line key={`x${v}`} x1={a.px} y1={sw.py} x2={a.px} y2={ne.py} />; })}
              {gridLines(footprint.depth, vp.scale).map((v) => { const a = px({ x: 0, y: v }); return <line key={`y${v}`} x1={sw.px} y1={a.py} x2={ne.px} y2={a.py} />; })}
            </g>
            <rect className="plan-footprint" x={sw.px} y={ne.py} width={Math.max(0, ne.px - sw.px)} height={Math.max(0, sw.py - ne.py)} />
            <g className="plan-ticks" aria-hidden="true" data-testid="plan-ruler-ticks">
              {rulerMarks(footprint.width, vp.scale).map((v) => { const a = px({ x: v, y: footprint.depth }); return <g key={`tx${v}`}><line x1={a.px} y1={a.py} x2={a.px} y2={a.py - 5} /><text x={a.px} y={a.py - 8} textAnchor="middle">{fmt(v)}</text></g>; })}
              {rulerMarks(footprint.depth, vp.scale).map((v) => { const a = px({ x: footprint.width, y: v }); return <g key={`ty${v}`}><line x1={a.px} y1={a.py} x2={a.px + 5} y2={a.py} /><text x={a.px + 8} y={a.py + 4} textAnchor="start">{fmt(v)}</text></g>; })}
            </g>
            <text className="plan-ruler" x={(sw.px + ne.px) / 2} y={sw.py + 16} textAnchor="middle" data-testid="plan-ruler-width">{`${fmt(footprint.width)} m`}</text>
            <text className="plan-ruler" x={sw.px - 10} y={(sw.py + ne.py) / 2} textAnchor="middle" transform={`rotate(-90 ${sw.px - 10} ${(sw.py + ne.py) / 2})`} data-testid="plan-ruler-depth">{`${fmt(footprint.depth)} m`}</text>

            {rooms.filter((r) => r.id !== p.selectedRoomId).map((r) => renderRoom(r))}
            {selectedRoom && renderRoom(selectedRoom)}

            {drag?.kind === "draw" && preview && (() => {
              const nw = px({ x: preview.x, y: preview.y + preview.depth });
              return <rect className="plan-draw-preview" data-testid="plan-draw-preview" x={nw.px} y={nw.py} width={preview.width * vp.scale} height={preview.depth * vp.scale} />;
            })()}

            {placeSeg && (
              <line className={`plan-place-preview plan-place-${placeSeg.kind}`} data-testid="plan-place-preview" x1={placeSeg.a.px} y1={placeSeg.a.py} x2={placeSeg.b.px} y2={placeSeg.b.py} />
            )}

            {selectedShown && (() => {
              const nw = px({ x: selectedShown.x, y: selectedShown.y + selectedShown.depth });
              const pos = handlePositions(selectedShown);
              return (
                <g className="plan-selection">
                  <rect className="plan-selection-outline" x={nw.px} y={nw.py} width={Math.max(0, selectedShown.width * vp.scale)} height={Math.max(0, selectedShown.depth * vp.scale)} />
                  {tool === "select" && RESIZE_HANDLES.map((h) => {
                    const c = px(pos[h]);
                    return <rect key={h} className="plan-handle" data-testid={`plan-handle-${h}`} data-handle={h} x={c.px - 5} y={c.py - 5} width={10} height={10} />;
                  })}
                </g>
              );
            })()}

            <g className="plan-guides" aria-hidden="true">
              {guides.map((g, i) => g.axis === "x"
                ? <line key={i} data-testid="plan-guide" x1={px({ x: g.value, y: 0 }).px} y1={0} x2={px({ x: g.value, y: 0 }).px} y2={size.height} />
                : <line key={i} data-testid="plan-guide" x1={0} y1={px({ x: 0, y: g.value }).py} x2={size.width} y2={px({ x: 0, y: g.value }).py} />)}
            </g>

            {preview && (() => {
              const top = px({ x: preview.x + preview.width / 2, y: preview.y + preview.depth });
              const label = `${fmt(preview.width)} × ${fmt(preview.depth)} m`;
              const y = Math.max(14, top.py - 10);
              return (
                <g className="plan-tip" data-testid="plan-size-tip">
                  <rect x={top.px - label.length * 3.6 - 6} y={y - 11} width={label.length * 7.2 + 12} height={18} rx={5} />
                  <text x={top.px} y={y + 2} textAnchor="middle">{label}</text>
                </g>
              );
            })()}
          </svg>
        )}
        {floor && loupe && (
          <div className="plan-loupe" aria-hidden="true" data-testid="plan-loupe" data-kind={drag?.kind} data-placement={loupe.layout.placement}
            style={{ left: loupe.layout.cx - loupe.layout.radius, top: loupe.layout.cy - loupe.layout.radius, width: loupe.layout.radius * 2, height: loupe.layout.radius * 2 }}>
            <svg className="plan-loupe-svg" width={loupe.layout.radius * 2} height={loupe.layout.radius * 2}
              viewBox={`${loupe.box.x} ${loupe.box.y} ${loupe.box.width} ${loupe.box.height}`}>
              <rect className="plan-loupe-bg" x={loupe.box.x} y={loupe.box.y} width={loupe.box.width} height={loupe.box.height} />
              <g className="plan-grid">
                {gridLines(footprint.width, vp.scale * LOUPE_ZOOM).map((v) => { const a = px({ x: v, y: 0 }); return <line key={`x${v}`} x1={a.px} y1={sw.py} x2={a.px} y2={ne.py} />; })}
                {gridLines(footprint.depth, vp.scale * LOUPE_ZOOM).map((v) => { const a = px({ x: 0, y: v }); return <line key={`y${v}`} x1={sw.px} y1={a.py} x2={ne.px} y2={a.py} />; })}
              </g>
              <rect className="plan-footprint" x={sw.px} y={ne.py} width={Math.max(0, ne.px - sw.px)} height={Math.max(0, sw.py - ne.py)} />
              {rooms.filter((r) => r.id !== p.selectedRoomId).map((r) => renderRoom(r, true))}
              {selectedRoom && renderRoom(selectedRoom, true)}
              {drag?.kind === "draw" && preview && (() => {
                const nw = px({ x: preview.x, y: preview.y + preview.depth });
                return <rect className="plan-draw-preview" x={nw.px} y={nw.py} width={preview.width * vp.scale} height={preview.depth * vp.scale} />;
              })()}
              {placeSeg && <line className={`plan-place-preview plan-place-${placeSeg.kind}`} x1={placeSeg.a.px} y1={placeSeg.a.py} x2={placeSeg.b.px} y2={placeSeg.b.py} />}
              {selectedShown && (() => {
                const nw = px({ x: selectedShown.x, y: selectedShown.y + selectedShown.depth });
                return <rect className="plan-selection-outline" x={nw.px} y={nw.py} width={Math.max(0, selectedShown.width * vp.scale)} height={Math.max(0, selectedShown.depth * vp.scale)} />;
              })()}
              <g className="plan-guides">
                {guides.map((g, i) => g.axis === "x"
                  ? <line key={i} x1={px({ x: g.value, y: 0 }).px} y1={loupe.box.y} x2={px({ x: g.value, y: 0 }).px} y2={loupe.box.y + loupe.box.height} />
                  : <line key={i} x1={loupe.box.x} y1={px({ x: 0, y: g.value }).py} x2={loupe.box.x + loupe.box.width} y2={px({ x: 0, y: g.value }).py} />)}
              </g>
              <g className="plan-loupe-cross">
                <line x1={loupe.focus.px - 7} y1={loupe.focus.py} x2={loupe.focus.px + 7} y2={loupe.focus.py} />
                <line x1={loupe.focus.px} y1={loupe.focus.py - 7} x2={loupe.focus.px} y2={loupe.focus.py + 7} />
              </g>
            </svg>
            <span className="plan-loupe-readout" data-testid="plan-loupe-readout">{loupe.readout}</span>
          </div>
        )}
      </div>

      <p className={`plan-hint${notice ?? p.actionError ? " is-notice" : ""}`} role="status" data-testid="plan-hint">{notice ?? p.actionError ?? hint}</p>
    </section>
  );
}
