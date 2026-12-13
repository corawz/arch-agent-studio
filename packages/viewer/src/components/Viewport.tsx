import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useI18n } from "../i18n/context.js";
import { localizeFloorName, localizeRoomName } from "../i18n/localizeModel.js";
import { describeSize, gridCellFor, type RoomBox, type SceneModel, type Vec3 } from "../model/sceneModel.js";
import type { EditModeOptions, RenderStyle, SceneViewCallbacks } from "../three/SceneView.js";
import { describeEditSize, type RoomGeometryPatch } from "../model/edit3d.js";
import type { PlanRect, RotateDirection } from "../model/floorplan2d.js";
import type { GoldRevealMode } from "../three/goldReveal.js";
import { getShowcaseCutscene } from "../three/cutscenes.js";
import { DEFAULT_SUN_SLIDER_HOUR, SUN_HOUR_MAX, SUN_HOUR_MIN, SUN_HOUR_STEP, formatSunHour } from "../model/sunlight.js";

export interface ViewHandle {
  resetCamera(): void;
  focus(center: Vec3, radius: number): void;
}
/** What the viewport needs from a 3D view; tests can supply a stand-in. */
export interface ViewLike extends ViewHandle {
  setModel(model: SceneModel | null, selectedKey: string | null): void;
  setSelected(selectedKey: string | null): void;
  setStyle?(style: RenderStyle): void;
  setAriaLabel?(label: string): void;
  setInteractionLocked?(locked: boolean): void;
  setCutsceneActive?(active: boolean, fallbackToLive?: boolean): void;
  replayGoldReveal?(mode?: GoldRevealMode): void;
  /** Optional: direct editing of the selected room. Views without it are simply read-only. */
  setEditMode?(options: EditModeOptions): void;
  /** Optional: see-through walls with the roof off, so the rooms inside stay visible (free build). */
  setTransparentWalls?(enabled: boolean): void;
  /** Optional: sunlight study. An hour (7..18) moves the sun; null restores the default lighting. */
  setSunHour?(hour: number | null): void;
  dispose(): void;
}

/** Hooks for editing the selected room from the 3D view. Passed only where editing is allowed (free build). */
export interface ViewportEdit {
  /** A 3D drag was released: write the change to the one shared model. */
  onCommitRoomPatch(floorLevel: number, roomId: string, patch: RoomGeometryPatch): void;
  onRotateRoom(floorLevel: number, roomId: string, direction: RotateDirection): void;
  /** Grid step for 3D drags in metres. Default 0.25. */
  grid?: number;
  /** The screen shows an earlier step: dragging is held back until the current model is shown again. */
  stale?: boolean;
  /** Return to the current model (used when the drag switch is pressed while an earlier step is on screen). */
  onShowLatest?(): void;
}
export type ViewFactory = (container: HTMLElement, callbacks: SceneViewCallbacks) => ViewLike | Promise<ViewLike>;

/** The real view is loaded on demand so the page shell paints before Three.js arrives. */
export const defaultViewFactory: ViewFactory = async (container, callbacks) => {
  const { SceneView } = await import("../three/SceneView.js");
  return new SceneView(container, callbacks);
};

const CUTSCENE_FADE_MS = 350;
const CUTSCENE_SAFETY_MS = 6000;

interface Props {
  model: SceneModel | null;
  selectedKey: string | null;
  styleMode: RenderStyle;
  onStyleMode(style: RenderStyle): void;
  onPick(roomKey: string | null): void;
  createView?: ViewFactory;
  emptyHint: string;
  /** Active showcase replay case ID (null in live/sandbox mode). */
  activeCaseId?: string | null;
  /** Present only in free build; absent means the view is read-only. */
  edit?: ViewportEdit;
  /** See-through walls. Always false outside free build. */
  transparentWalls?: boolean;
  /** Present only in free build: shows the x-ray toggle next to the style switch. */
  onTransparentWalls?(enabled: boolean): void;
}

const fmtM = (n: number): string => String(Math.round(n * 100) / 100);

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export const Viewport = forwardRef<ViewHandle, Props>(function Viewport(
  { model, selectedKey, styleMode, onStyleMode, onPick, createView = defaultViewFactory, emptyHint, activeCaseId = null, edit, transparentWalls = false, onTransparentWalls },
  ref,
) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<ViewLike | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const [failed, setFailed] = useState(false);
  const [tip, setTip] = useState<{ room: RoomBox; x: number; y: number } | null>(null);
  // 3D drag editing is a deliberate switch, off by default: an orbiting drag can never move a room by accident.
  const [dragEdit, setDragEdit] = useState(false);
  const [editPreview, setEditPreview] = useState<PlanRect | null>(null);
  // Sunlight study: off (null) until the panel is opened, in memory only. Closing the panel keeps the hour.
  const [sunOpen, setSunOpen] = useState(false);
  const [sunHour, setSunHour] = useState<number | null>(null);
  const sunSliderRef = useRef<HTMLInputElement>(null);

  // Genshin-style pre-rendered cutscene state
  const cutscene = getShowcaseCutscene(activeCaseId);
  const [cutscenePhase, setCutscenePhase] = useState<"idle" | "playing" | "fading">("idle");
  const [cutsceneRunId, setCutsceneRunId] = useState(0);
  const [videoReady, setVideoReady] = useState(false);
  const [sceneReady, setSceneReady] = useState(false);
  const sceneReadyRef = useRef(false);
  const videoEndedWaitingRef = useRef(false);
  const playingCaseIdRef = useRef<string | null>(null);
  const autoPlayedCases = useRef<Set<string>>(new Set());
  const fadeTimer = useRef<number | null>(null);
  const safetyTimer = useRef<number | null>(null);
  const cutsceneActive = cutscenePhase !== "idle";

  const editRoom = edit && model ? model.rooms.find((r) => r.key === selectedKey && !r.degenerate) ?? null : null;
  const editOn = !!edit && dragEdit && !edit.stale;
  const editGrid = edit?.grid;
  const latest = useRef({ model, selectedKey, styleMode, canvasAria: t.canvasAria, onPick, cutsceneActive, edit, editOn, editGrid, transparentWalls, sunHour });
  latest.current = { model, selectedKey, styleMode, canvasAria: t.canvasAria, onPick, cutsceneActive, edit, editOn, editGrid, transparentWalls, sunHour };

  const clearCutsceneTimers = useCallback(() => {
    if (fadeTimer.current !== null) {
      window.clearTimeout(fadeTimer.current);
      fadeTimer.current = null;
    }
    if (safetyTimer.current !== null) {
      window.clearTimeout(safetyTimer.current);
      safetyTimer.current = null;
    }
  }, []);

  const finishCutscene = useCallback(
    (immediate = false, fallbackToLive = false) => {
      clearCutsceneTimers();
      videoEndedWaitingRef.current = false;
      playingCaseIdRef.current = null;
      if (immediate) {
        setCutscenePhase("idle");
        setVideoReady(false);
        view.current?.setInteractionLocked?.(false);
        view.current?.setCutsceneActive?.(false, fallbackToLive);
        return;
      }
      setCutscenePhase((prev) => {
        if (prev === "idle") return prev;
        return "fading";
      });
      fadeTimer.current = window.setTimeout(() => {
        fadeTimer.current = null;
        setCutscenePhase("idle");
        setVideoReady(false);
        view.current?.setInteractionLocked?.(false);
        view.current?.setCutsceneActive?.(false, false);
      }, CUTSCENE_FADE_MS);
    },
    [clearCutsceneTimers],
  );

  const startCutscene = useCallback(
    (caseId: string, resetCam = false) => {
      clearCutsceneTimers();
      videoEndedWaitingRef.current = false;
      playingCaseIdRef.current = caseId;
      setTip(null);
      setVideoReady(false);
      setCutscenePhase("playing");
      setCutsceneRunId((n) => n + 1);
      if (resetCam) view.current?.resetCamera();
      view.current?.setCutsceneActive?.(true);
      view.current?.setInteractionLocked?.(true);
      safetyTimer.current = window.setTimeout(() => {
        safetyTimer.current = null;
        finishCutscene(false);
      }, CUTSCENE_SAFETY_MS);
    },
    [clearCutsceneTimers, finishCutscene],
  );

  useEffect(() => clearCutsceneTimers, [clearCutsceneTimers]);

  // If the cutscene video ended early on a slow network, fade out as soon as 3D reports ready.
  useEffect(() => {
    sceneReadyRef.current = sceneReady;
    if (sceneReady && videoEndedWaitingRef.current && cutscenePhase === "playing") {
      finishCutscene(false);
    }
  }, [sceneReady, cutscenePhase, finishCutscene]);

  // Auto-play pre-rendered showcase cutscene once per case in studio mode when motion is allowed.
  useEffect(() => {
    if (!cutscene || styleMode !== "studio" || failed) {
      if (cutscenePhase !== "idle") finishCutscene(true);
      return;
    }
    if (cutscenePhase !== "idle" && playingCaseIdRef.current && playingCaseIdRef.current !== cutscene.caseId) {
      finishCutscene(true);
    }
    if (!model || prefersReducedMotion()) return;
    if (autoPlayedCases.current.has(cutscene.caseId)) return;
    autoPlayedCases.current.add(cutscene.caseId);
    startCutscene(cutscene.caseId, false);
  }, [cutscene, model, styleMode, failed, cutscenePhase, startCutscene, finishCutscene]);

  // Kick off muted autoplay safely; if blocked by browser policy, fall back cleanly to live shader/3D.
  useEffect(() => {
    if (cutscenePhase !== "playing") return;
    const vid = videoRef.current;
    if (!vid) return;
    try {
      vid.currentTime = 0;
    } catch {
      /* stream not seekable yet */
    }
    const playPromise = vid.play?.();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => {
        finishCutscene(true, !sceneReadyRef.current);
      });
    }
  }, [cutscenePhase, cutsceneRunId, finishCutscene]);

  useEffect(() => {
    let cancelled = false;
    const el = host.current;
    if (!el) return;
    Promise.resolve()
      .then(() =>
        createView(el, {
          onPick: (key) => latest.current.onPick(key),
          onHover: (key, x, y) => {
            const room = key ? latest.current.model?.rooms.find((r) => r.key === key) : undefined;
            const box = el.getBoundingClientRect();
            setTip(room ? { room, x: x - box.left, y: y - box.top } : null);
          },
          onSceneReady: (ready) => {
            if (!cancelled) setSceneReady(ready);
          },
          onCommitRoomPatch: (floorLevel, roomId, patch) => {
            const e = latest.current.edit;
            if (e && latest.current.editOn) e.onCommitRoomPatch(floorLevel, roomId, patch);
          },
          onEditPreview: (rect) => {
            if (!cancelled) setEditPreview(rect);
          },
        }),
      )
      .then((v) => {
        if (cancelled) {
          v.dispose();
          return;
        }
        view.current = v;
        if (latest.current.cutsceneActive) {
          v.setCutsceneActive?.(true);
          v.setInteractionLocked?.(true);
        }
        v.setStyle?.(latest.current.styleMode);
        if (latest.current.transparentWalls) v.setTransparentWalls?.(true);
        if (latest.current.sunHour !== null) v.setSunHour?.(latest.current.sunHour);
        v.setAriaLabel?.(latest.current.canvasAria);
        v.setModel(latest.current.model, latest.current.selectedKey);
        if (latest.current.editOn) v.setEditMode?.({ enabled: true, ...(latest.current.editGrid !== undefined ? { grid: latest.current.editGrid } : {}) });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      }); // no WebGL: the lists still work
    return () => {
      cancelled = true;
      view.current?.dispose();
      view.current = null;
    };
  }, [createView]);

  useEffect(() => { view.current?.setModel(model, latest.current.selectedKey); }, [model]);
  useEffect(() => { view.current?.setSelected(selectedKey); }, [selectedKey]);
  useEffect(() => { view.current?.setStyle?.(styleMode); }, [styleMode]);
  useEffect(() => { view.current?.setTransparentWalls?.(transparentWalls); }, [transparentWalls]);
  useEffect(() => { view.current?.setAriaLabel?.(t.canvasAria); }, [t.canvasAria]);
  useEffect(() => { view.current?.setSunHour?.(sunHour); }, [sunHour]);
  useEffect(() => {
    view.current?.setEditMode?.({ enabled: editOn, ...(editGrid !== undefined ? { grid: editGrid } : {}) });
    if (!editOn) setEditPreview(null);
  }, [editOn, editGrid]);
  // Leaving free build switches the drag toggle back off, so the next visit starts read-safe again.
  const editable = !!edit;
  useEffect(() => { if (!editable) setDragEdit(false); }, [editable]);

  const triggerCutsceneReplay = useCallback(() => {
    if (!cutscene) return;
    startCutscene(cutscene.caseId, true);
  }, [cutscene, startCutscene]);

  // Keyboard shortcut: Shift+C replays the showcase cutscene when available
  useEffect(() => {
    if (failed || styleMode !== "studio" || !model || !cutscene) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      if (e.key.toLowerCase() === "c") {
        e.preventDefault();
        triggerCutsceneReplay();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [failed, styleMode, model, cutscene, triggerCutsceneReplay]);

  useImperativeHandle(
    ref,
    () => ({
      resetCamera: () => view.current?.resetCamera(),
      focus: (center, radius) => view.current?.focus(center, radius),
    }),
    [],
  );

  const showCutsceneReplay = !failed && styleMode === "studio" && !!model && !!cutscene;

  return (
    <div className="viewport" data-testid="viewport">
      <div className="viewport-canvas" ref={host} />

      {!failed && cutscene && cutscenePhase !== "idle" && (
        <div
          className={`cutscene-layer${cutscenePhase === "fading" ? " is-fading" : ""}`}
          data-testid="cutscene-layer"
          data-phase={cutscenePhase}
        >
          <video
            key={`${cutscene.caseId}-${cutsceneRunId}`}
            ref={videoRef}
            className={`cutscene-video${videoReady ? " is-ready" : ""}`}
            src={cutscene.videoUrl}
            muted
            playsInline
            autoPlay
            preload="auto"
            onLoadedData={() => setVideoReady(true)}
            onCanPlay={() => setVideoReady(true)}
            onPlaying={() => setVideoReady(true)}
            onEnded={() => {
              if (sceneReadyRef.current) {
                finishCutscene(false);
              } else {
                videoEndedWaitingRef.current = true;
              }
            }}
            onError={() => finishCutscene(true, !sceneReadyRef.current)}
          />
          <button
            type="button"
            className="cutscene-skip"
            data-testid="cutscene-skip"
            onClick={() => finishCutscene(false)}
          >
            {t.cutsceneSkip}
          </button>
        </div>
      )}

      {failed && <p className="viewport-note" role="status">{t.noWebglNote}</p>}
      {!failed && !model && <p className="viewport-note" role="status">{emptyHint}</p>}
      {!failed && model && <span className="grid-scale" data-testid="grid-scale">{t.gridScale(gridCellFor(model.footprint))}</span>}

      {!failed && edit && editRoom && !cutsceneActive && (
        <div className="edit3d-bar" role="group" aria-label={t.edit3dBarAria} data-testid="edit3d-bar">
          <button type="button" onClick={() => edit.onRotateRoom(editRoom.floorLevel, editRoom.roomId, "ccw")} aria-label={t.planRotateCcw} title={t.planRotateCcw} data-testid="edit3d-rotate-ccw">↺ 90°</button>
          <button type="button" onClick={() => edit.onRotateRoom(editRoom.floorLevel, editRoom.roomId, "cw")} aria-label={t.planRotateCw} title={t.planRotateCw} data-testid="edit3d-rotate-cw">↻ 90°</button>
          <button type="button" className="edit3d-toggle" aria-pressed={editOn} onClick={() => { if (edit.stale) { edit.onShowLatest?.(); setDragEdit(true); } else setDragEdit((v) => !v); }} title={t.edit3dDragTitle} data-testid="edit3d-drag-toggle">{t.edit3dDrag}</button>
          {editOn && (
            <span className="edit3d-size" data-testid="edit3d-size" aria-live="off">
              {describeEditSize(editPreview ?? editRoom)}{editPreview ? ` · x ${fmtM(editPreview.x)}, y ${fmtM(editPreview.y)}` : ""}
            </span>
          )}
          {editOn && <span className="edit3d-hint" data-testid="edit3d-hint">{t.edit3dDragHint}</span>}
        </div>
      )}

      {!failed && model && sunOpen && !cutsceneActive && (
        <div className="sun-panel" role="group" aria-label={t.sunPanelAria} data-testid="sun-panel">
          <div className="sun-panel-head">
            <span className="sun-panel-title">{t.sunPanelTitle}</span>
            <output className="sun-time" aria-live="off" data-testid="sun-time">{sunHour === null ? t.sunDefault : formatSunHour(sunHour)}</output>
          </div>
          <input
            ref={sunSliderRef}
            type="range"
            className="sun-slider"
            min={SUN_HOUR_MIN}
            max={SUN_HOUR_MAX}
            step={SUN_HOUR_STEP}
            value={sunHour ?? DEFAULT_SUN_SLIDER_HOUR}
            onChange={(e) => { const h = Number(e.target.value); if (Number.isFinite(h)) setSunHour(h); }}
            aria-label={t.sunSliderAria}
            aria-valuetext={sunHour === null ? t.sunDefault : formatSunHour(sunHour)}
            data-testid="sun-slider"
          />
          <div className="sun-panel-foot">
            <span className="sun-scale" aria-hidden="true">{t.sunEast} · {formatSunHour(SUN_HOUR_MIN)} – {formatSunHour(SUN_HOUR_MAX)} · {t.sunWest}</span>
            <button type="button" className="sun-reset" onClick={() => { setSunHour(null); sunSliderRef.current?.focus(); /* the button disables itself: keep keyboard focus in the panel */ }} disabled={sunHour === null} title={t.sunResetTitle} data-testid="sun-reset">{t.sunReset}</button>
          </div>
        </div>
      )}

      {!failed && (
        <div className="viewport-controls">
          {showCutsceneReplay && (
            <button
              type="button"
              className="cutscene-replay-btn"
              data-testid="cutscene-replay-btn"
              aria-label={t.replayCutscene}
              title={t.replayCutscene}
              onClick={triggerCutsceneReplay}
            >
              <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                <path
                  d="M3.2 7.8a4.8 4.8 0 1 1 1.4 3.4M3.2 4.2v3.6h3.6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>{t.replayCutscene}</span>
            </button>
          )}
          <div className="style-switch" role="group" aria-label={t.styleGroupAria} data-testid="style-switch">
            <button type="button" aria-pressed={styleMode === "studio"} onClick={() => onStyleMode("studio")}>{t.styleStudio}</button>
            <button type="button" aria-pressed={styleMode === "blocks"} onClick={() => onStyleMode("blocks")}>{t.styleBlocks}</button>
          </div>
          {model && !cutsceneActive && (
            <div className="style-switch sun-switch">
              <button
                type="button"
                aria-pressed={sunOpen}
                className={sunHour !== null ? "is-sun-on" : undefined}
                onClick={() => {
                  // Opening the panel starts the study at mid-morning; an hour already chosen is kept.
                  if (!sunOpen && sunHour === null) setSunHour(DEFAULT_SUN_SLIDER_HOUR);
                  setSunOpen((o) => !o);
                }}
                aria-label={sunHour === null ? t.sunToggleTitle : `${t.sunToggleTitle} (${formatSunHour(sunHour)})`}
                title={t.sunToggleTitle}
                data-testid="sun-toggle"
                data-sun={sunHour === null ? "default" : formatSunHour(sunHour)}
              >
                <span aria-hidden="true">☀</span><span className="sun-word"> {t.sunLabel}</span>
              </button>
            </div>
          )}
          {onTransparentWalls && (
            <div className="style-switch xray-switch" role="group" aria-label={t.xrayTitle}>
              <button type="button" aria-pressed={transparentWalls} onClick={() => onTransparentWalls(!transparentWalls)} title={t.xrayTitle} data-testid="xray-toggle">{t.xrayLabel}</button>
            </div>
          )}
        </div>
      )}

      {tip && !cutsceneActive && (
        <div className="tooltip" style={{ left: Math.max(8, tip.x + 14), top: Math.max(8, tip.y + 14) }} role="tooltip">
          <strong>{localizeRoomName(tip.room, t)}</strong>
          <span>{t.roomType(tip.room.type)} · {localizeFloorName({ name: tip.room.floorName }, t)}</span>
          <span>{describeSize(tip.room)}</span>
        </div>
      )}
    </div>
  );
});
