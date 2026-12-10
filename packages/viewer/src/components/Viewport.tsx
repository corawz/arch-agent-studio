import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useI18n } from "../i18n/context.js";
import { describeSize, gridCellFor, type RoomBox, type SceneModel, type Vec3 } from "../model/sceneModel.js";
import type { RenderStyle, SceneViewCallbacks } from "../three/SceneView.js";
import type { GoldRevealMode } from "../three/goldReveal.js";
import { getShowcaseCutscene } from "../three/cutscenes.js";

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
  dispose(): void;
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
}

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
  { model, selectedKey, styleMode, onStyleMode, onPick, createView = defaultViewFactory, emptyHint, activeCaseId = null },
  ref,
) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<ViewLike | null>(null);
  const menuWrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const [failed, setFailed] = useState(false);
  const [tip, setTip] = useState<{ room: RoomBox; x: number; y: number } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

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

  const latest = useRef({ model, selectedKey, styleMode, canvasAria: t.canvasAria, onPick, cutsceneActive });
  latest.current = { model, selectedKey, styleMode, canvasAria: t.canvasAria, onPick, cutsceneActive };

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
        v.setAriaLabel?.(latest.current.canvasAria);
        v.setModel(latest.current.model, latest.current.selectedKey);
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
  useEffect(() => { view.current?.setAriaLabel?.(t.canvasAria); }, [t.canvasAria]);

  // Close replay menu when switching out of studio or losing model
  useEffect(() => {
    if (styleMode !== "studio" || !model || failed) setMenuOpen(false);
  }, [styleMode, model, failed]);

  // Outside click & Escape closes replay popover menu
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const triggerShaderReveal = useCallback(
    (mode: GoldRevealMode) => {
      setMenuOpen(false);
      finishCutscene(true);
      view.current?.replayGoldReveal?.(mode);
    },
    [finishCutscene],
  );

  const triggerCutsceneReplay = useCallback(() => {
    setMenuOpen(false);
    if (!cutscene) return;
    startCutscene(cutscene.caseId, true);
  }, [cutscene, startCutscene]);

  // Keyboard shortcuts: Shift+R (normal), Shift+S (slow demo), Shift+F (fast glint), Shift+C (cutscene)
  useEffect(() => {
    if (failed || styleMode !== "studio" || !model) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "r") {
        e.preventDefault();
        triggerShaderReveal("normal");
      } else if (k === "s") {
        e.preventDefault();
        triggerShaderReveal("slow");
      } else if (k === "f") {
        e.preventDefault();
        triggerShaderReveal("fast");
      } else if (k === "c" && cutscene) {
        e.preventDefault();
        triggerCutsceneReplay();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [failed, styleMode, model, cutscene, triggerShaderReveal, triggerCutsceneReplay]);

  useImperativeHandle(
    ref,
    () => ({
      resetCamera: () => view.current?.resetCamera(),
      focus: (center, radius) => view.current?.focus(center, radius),
    }),
    [],
  );

  const showRevealControl = !failed && styleMode === "studio" && !!model;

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
          {!videoReady && (
            <div className="cutscene-loading" role="status" data-testid="cutscene-loading">
              <span className="cutscene-drop" aria-hidden="true" />
              <span className="cutscene-loading-text">{t.cutsceneLoading}</span>
            </div>
          )}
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

      {!failed && (
        <div className="viewport-controls">
          {showRevealControl && (
            <div className="reveal-wrap" ref={menuWrapRef}>
              <button
                type="button"
                className="reveal-trigger"
                data-testid="reveal-menu-btn"
                aria-label={t.revealMenuAria}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                title={t.revealMenuAria}
                onClick={() => setMenuOpen((o) => !o)}
              >
                <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                  <path
                    d="M8 1.4C8 1.4 3.4 6.5 3.4 9.7a4.6 4.6 0 1 0 9.2 0C12.6 6.5 8 1.4 8 1.4Z"
                    fill="currentColor"
                  />
                  <path
                    d="M6.4 9.2c0 1.05.62 1.85 1.55 2.05"
                    fill="none"
                    stroke="#fff9e8"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
              {menuOpen && (
                <div className="reveal-menu" role="menu" data-testid="reveal-menu">
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="reveal-opt-normal"
                    onClick={() => triggerShaderReveal("normal")}
                  >
                    <span>{t.revealNormal}</span>
                    <kbd>⇧R</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="reveal-opt-slow"
                    onClick={() => triggerShaderReveal("slow")}
                  >
                    <span>{t.revealSlow}</span>
                    <kbd>⇧S</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="reveal-opt-fast"
                    onClick={() => triggerShaderReveal("fast")}
                  >
                    <span>{t.revealFast}</span>
                    <kbd>⇧F</kbd>
                  </button>
                  {cutscene && (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="reveal-opt-cutscene"
                      onClick={triggerCutsceneReplay}
                    >
                      <span>{t.revealCutscene}</span>
                      <kbd>⇧C</kbd>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          <div className="style-switch" role="group" aria-label={t.styleGroupAria} data-testid="style-switch">
            <button type="button" aria-pressed={styleMode === "studio"} onClick={() => onStyleMode("studio")}>{t.styleStudio}</button>
            <button type="button" aria-pressed={styleMode === "blocks"} onClick={() => onStyleMode("blocks")}>{t.styleBlocks}</button>
          </div>
        </div>
      )}

      {tip && !cutsceneActive && (
        <div className="tooltip" style={{ left: Math.max(8, tip.x + 14), top: Math.max(8, tip.y + 14) }} role="tooltip">
          <strong>{tip.room.name}</strong>
          <span>{t.roomType(tip.room.type)} · {tip.room.floorName}</span>
          <span>{describeSize(tip.room)}</span>
        </div>
      )}
    </div>
  );
});
