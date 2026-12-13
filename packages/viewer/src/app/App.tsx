import { useCallback, useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type TouchEvent as ReactTouchEvent } from "react";
import { ModelingSession, type Building, type RoomPatch, type StepResult, type ValidationIssue } from "@arch-agent-studio/core";
import { I18nProvider, useI18n } from "../i18n/context.js";
import { LOCALES, localizeReplayError } from "../i18n/messages.js";
import { localizeBuildingName } from "../i18n/localizeModel.js";
import { buildSceneModel, focusForIssue, type FloorFilter } from "../model/sceneModel.js";
import { frameAt, type TraceStep } from "../model/steps.js";
import type { LiveDeps } from "../model/liveClient.js";
import {
  addSandboxRoom,
  autoRepairLayout,
  DEFAULT_TEMPLATE_ID,
  createPresetSession,
  createSessionFromBuilding,
  createTemplateSession,
  templateIdOf,
  type SandboxTemplateId,
  deleteSandboxRoom,
  triggerViolation,
  updateSandboxRoom,
  type AutoRepairResult,
  type SandboxRoomInput,
  type ViolationKind,
} from "../model/sandbox.js";
import { Viewport, type ViewFactory, type ViewHandle, type ViewportEdit } from "../components/Viewport.js";
import { rotateRoom90 } from "../model/floorplan2d.js";
import { DEFAULT_EDIT3D_GRID } from "../model/edit3d.js";
import {
  ConnectionBadge,
  FloorControls,
  IssueList,
  ReplayBar,
  RoomDetails,
  StepList,
  TokenDialog,
  ValidationBadge,
  type WorkspaceMode,
} from "../components/panels.js";
import { SandboxPanel } from "../components/SandboxPanel.js";
import { FloorPlan2D } from "../components/FloorPlan2D.js";
import { CodePanel } from "../components/CodePanel.js";
import { SandboxGuide } from "../components/SandboxGuide.js";
import { beginSheetGesture, isSheetExemptTarget, resolveSheetGesture, type SheetGesture } from "../model/sheetGesture.js";
import { EMPTY_GUIDE_PROGRESS, guideProgressFromSteps, mergeGuideProgress, type GuideProgress } from "../model/sandboxGuide.js";
import {
  canRedo, canUndo, createHistory, pushHistory, redoHistory, restoreSessionToBuilding, undoHistory,
  type EditHistory,
} from "../model/history.js";
import type { RenderStyle } from "../three/SceneView.js";
import { useLive, useReplay, type ReplayLoader } from "./sources.js";

export type Mode = "live" | "replay";
type Tab = "studio" | "code" | "floors" | "issues" | "steps" | "room";
/** Sandbox stage layout: the 2D plan, the 3D model, or both side by side (wide screens only). */
export type StageView = "2d" | "split" | "3d";

const DESKTOP_QUERY = "(min-width: 768px)";
function isDesktopNow(): boolean {
  if (typeof window === "undefined") return true;
  if (typeof window.matchMedia === "function") return window.matchMedia(DESKTOP_QUERY).matches;
  return window.innerWidth >= 768;
}
/** True on screens wide enough for the side panel and the split 2D/3D stage. */
function useIsDesktop(): boolean {
  const [desktop, setDesktop] = useState(isDesktopNow);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(DESKTOP_QUERY);
    const onChange = () => setDesktop(mq.matches);
    onChange();
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);
  return desktop;
}

/** Keyboard shortcuts must not fire while the user is typing in a form control. */
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable === true;
}

export interface AppProps {
  mode: Mode;
  /** Live mode transport (omit in replay mode). */
  liveDeps?: LiveDeps;
  /** Replay mode file access (omit in live mode). */
  replayLoader?: ReplayLoader;
  createView?: ViewFactory;
}

function LanguageSwitcher() {
  const { locale, setLocale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: Event) => {
      const target = e.target as Node | null;
      if (target && containerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("click", onOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("click", onOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="lang-switch" ref={containerRef} data-testid="lang-switch">
      <button
        ref={triggerRef}
        type="button"
        className="lang-trigger"
        aria-label={t.languageSwitcher}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        title={t.langName[locale]}
        data-testid="lang-trigger"
        onClick={() => setOpen((v) => !v)}
      >
        <svg className="lang-globe" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.35" />
          <ellipse cx="8" cy="8" rx="3" ry="6.25" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <path d="M2.2 6h11.6M2.2 10h11.6" fill="none" stroke="currentColor" strokeWidth="1.15" />
        </svg>
        <span className="lang-code">{t.langShort[locale]}</span>
        <svg className="lang-chevron" viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
          <path d="M2.75 4.5 6 7.75 9.25 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div id={menuId} className="lang-menu" role="menu" aria-label={t.languageSwitcher} data-testid="lang-menu">
          {LOCALES.map((loc) => {
            const active = locale === loc;
            return (
              <button
                key={loc}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`lang-option${active ? " is-active" : ""}`}
                data-locale={loc}
                onClick={() => {
                  setLocale(loc);
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                <span className="lang-option-name">{t.langName[loc]}</span>
                <span className="lang-option-check" aria-hidden="true">{active ? "✓" : ""}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function AppInner({ mode, liveDeps, replayLoader, createView }: AppProps) {
  const { locale, t } = useI18n();
  const live = useLive(mode === "live" ? liveDeps ?? null : null);
  const replay = useReplay(mode === "replay" ? replayLoader ?? null : null);

  // Two-mode workspace switch (replay / sandbox) is ONLY active in static replay mode.
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>("replay");
  const effectiveWorkspace: WorkspaceMode = mode === "replay" ? workspaceMode : "replay";

  // Sandbox session state (lazy-initialized on first entry to "sandbox")
  const sandboxSessionRef = useRef<ModelingSession | null>(null);
  const [sandboxSteps, setSandboxSteps] = useState<TraceStep[]>([]);
  const [sandboxIndex, setSandboxIndex] = useState<number>(-1);
  const [lastRepair, setLastRepair] = useState<AutoRepairResult | null>(null);
  const [lastActionError, setLastActionError] = useState<string | null>(null);

  // Live: follow the newest step unless the user picked an older one.
  const [pinned, setPinned] = useState<number | null>(null);
  const liveSteps = live.state.steps;
  useEffect(() => { if (pinned !== null && pinned >= liveSteps.length) setPinned(null); }, [pinned, liveSteps.length]);

  // One undo/redo history for every sandbox edit, whether it came from the 2D plan or the side panel.
  // The ref is the value handlers read (several can run before a re-render); the state drives the buttons.
  const historyRef = useRef<EditHistory<Building> | null>(null);
  const [history, setHistoryState] = useState<EditHistory<Building> | null>(null);
  const setHistory = useCallback((h: EditHistory<Building> | null) => { historyRef.current = h; setHistoryState(h); }, []);
  /**
   * D-012 (2): after undo/redo the session is rebuilt from a snapshot, so the first `rebuildSteps`
   * steps of its trace are the rebuild, not edits the user made. 0 when the trace is the user's own.
   */
  const [rebuildSteps, setRebuildSteps] = useState(0);
  /**
   * How many leading steps of the sandbox trace the user did not make: the preset or imported model
   * it started from, or the rebuild after undo/redo. The code panel only treats steps after this as
   * "the latest edit".
   */
  const [codeBaseline, setCodeBaseline] = useState(0);

  const showSandboxTrace = useCallback((session: ModelingSession) => {
    const nextSteps = [...session.trace];
    setSandboxSteps(nextSteps);
    setSandboxIndex(nextSteps.length - 1);
  }, []);

  /** After an edit: show the new trace and record the building in the history (a no-op edit adds nothing). */
  const syncSandbox = useCallback((session: ModelingSession) => {
    showSandboxTrace(session);
    const b = session.building;
    if (!b) return;
    setHistory(historyRef.current ? pushHistory(historyRef.current, b) : createHistory(b));
  }, [showSandboxTrace, setHistory]);

  /** A new starting point (preset, imported replay): the old history no longer applies. */
  const startSandbox = useCallback((session: ModelingSession) => {
    sandboxSessionRef.current = session;
    showSandboxTrace(session);
    setHistory(session.building ? createHistory(session.building) : null);
    setRebuildSteps(0);
    setCodeBaseline(session.trace.length);
  }, [showSandboxTrace, setHistory]);

  const ensureSandboxSession = useCallback((): ModelingSession => {
    if (!sandboxSessionRef.current) startSandbox(createPresetSession());
    return sandboxSessionRef.current!;
  }, [startSandbox]);

  /** Move to another history state and write it back into a fresh session (the single source of truth). */
  const travelHistory = useCallback((direction: "undo" | "redo") => {
    const current = historyRef.current;
    if (!current) return;
    const next = direction === "undo" ? undoHistory(current) : redoHistory(current);
    if (next === current) return;
    const snapshot = next.present.snapshot;
    let session: ModelingSession;
    try {
      session = restoreSessionToBuilding(snapshot);
    } catch {
      // Only a building the core could not have produced gets here; rebuild it the lenient way.
      session = createSessionFromBuilding(snapshot);
    }
    sandboxSessionRef.current = session;
    // Across a template switch the room ids mean other rooms ("living" exists in two templates).
    if (snapshot.id !== current.present.snapshot.id) { setSelectedKey(null); setFloorFilter("all"); setEditFloorPref(null); }
    setHistory(next);
    setRebuildSteps(session.trace.length);
    setCodeBaseline(session.trace.length);
    setLastRepair(null);
    setLastActionError(null);
    showSandboxTrace(session);
  }, [setHistory, showSandboxTrace]);
  const handleUndo = useCallback(() => travelHistory("undo"), [travelHistory]);
  const handleRedo = useCallback(() => travelHistory("redo"), [travelHistory]);

  const steps =
    mode === "live"
      ? liveSteps
      : effectiveWorkspace === "sandbox"
        ? sandboxSteps
        : replay.steps;

  const index =
    mode === "live"
      ? (pinned !== null && pinned < liveSteps.length ? pinned : liveSteps.length - 1)
      : effectiveWorkspace === "sandbox"
        ? sandboxIndex
        : replay.index;

  const frame = useMemo(() => frameAt(steps, index), [steps, index]);

  const [floorFilter, setFloorFilter] = useState<FloorFilter>("all");
  const [explode, setExplode] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [activeIssue, setActiveIssue] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>("issues");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [styleMode, setStyleMode] = useState<RenderStyle>("studio");
  // Free build starts with see-through walls so every edit inside the building shows in 3D. Watch Demo never uses it.
  const [sandboxTransparent, setSandboxTransparent] = useState(true);
  const view = useRef<ViewHandle>(null);
  const panelBodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (panelBodyRef.current) panelBodyRef.current.scrollTop = 0;
  }, [effectiveWorkspace]);

  // A filter pointing at a floor that no longer exists falls back to "all".
  const levels = frame.scene?.floors.map((f) => f.level) ?? [];
  const filter: FloorFilter = floorFilter !== "all" && !levels.includes(floorFilter) ? "all" : floorFilter;
  const options = useMemo(() => ({ floorFilter: filter, explode: filter === "all" ? explode : 0 }), [filter, explode]);
  const model = useMemo(() => buildSceneModel(frame.scene, frame.validation, options), [frame, options]);

  const selected = model?.rooms.find((r) => r.key === selectedKey) ?? null;
  useEffect(() => { setActiveIssue(null); }, [frame.step]);

  const isDesktop = useIsDesktop();

  const switchWorkspace = useCallback((next: WorkspaceMode) => {
    setWorkspaceMode(next);
    setSelectedKey(null);
    setActiveIssue(null);
    setFloorFilter("all");
    if (next === "sandbox") {
      ensureSandboxSession();
      setTab("studio");
      // On a phone the sheet stays down so the 2D plan gets the whole stage; the tab bar opens the forms.
      setSheetOpen(isDesktop);
    } else {
      setTab((cur) => (cur === "studio" || cur === "code" ? "issues" : cur));
    }
  }, [ensureSandboxSession, isDesktop]);

  const replayFinalBuilding = useMemo(() => {
    for (let i = replay.steps.length - 1; i >= 0; i--) {
      const b = replay.steps[i]?.buildingSnapshot;
      if (b) return b;
    }
    return null;
  }, [replay.steps]);

  const handleImportReplay = useCallback(() => {
    if (!replayFinalBuilding) return;
    setLastRepair(null);
    setLastActionError(null);
    setSelectedKey(null);
    setFloorFilter("all");
    startSandbox(createSessionFromBuilding(replayFinalBuilding));
  }, [replayFinalBuilding, startSandbox]);

  /** Start the current template over (the café when the building is not a template). A new starting point: no undo. */
  const handleResetPreset = useCallback(() => {
    const current = templateIdOf(sandboxSessionRef.current?.building) ?? DEFAULT_TEMPLATE_ID;
    setLastRepair(null);
    setLastActionError(null);
    setSelectedKey(null);
    setFloorFilter("all");
    setEditFloorPref(null);
    startSandbox(createTemplateSession(current));
  }, [startSandbox]);

  /**
   * Replace the building with a starter template. Unlike a reset this is one more entry in the history,
   * so Undo brings the previous building back. The new session's trace is the template being built,
   * not edits of the user (D-012): it is marked as rebuild steps and as the code panel's baseline.
   */
  const handleSelectTemplate = useCallback((id: SandboxTemplateId) => {
    const session = createTemplateSession(id);
    const b = session.building;
    if (!b) return;
    sandboxSessionRef.current = session;
    setHistory(historyRef.current ? pushHistory(historyRef.current, b) : createHistory(b));
    setRebuildSteps(session.trace.length);
    setCodeBaseline(session.trace.length);
    setLastRepair(null);
    setLastActionError(null);
    setSelectedKey(null);
    setFloorFilter("all");
    setEditFloorPref(null);
    showSandboxTrace(session);
  }, [setHistory, showSandboxTrace]);

  const handleAddRoom = useCallback((input: SandboxRoomInput): StepResult => {
    const s = ensureSandboxSession();
    const res = addSandboxRoom(s, input);
    setLastRepair(null);
    setLastActionError(res.ok ? null : res.error?.message ?? res.summary);
    syncSandbox(s);
    return res;
  }, [ensureSandboxSession, syncSandbox]);

  const handleUpdateRoom = useCallback((floorLevel: number, id: string, patch: RoomPatch) => {
    const s = ensureSandboxSession();
    const res = updateSandboxRoom(s, floorLevel, id, patch);
    setLastRepair(null);
    setLastActionError(res.ok ? null : res.error?.message ?? res.summary);
    syncSandbox(s);
  }, [ensureSandboxSession, syncSandbox]);

  const handleDeleteRoom = useCallback((floorLevel: number, id: string) => {
    const s = ensureSandboxSession();
    const res = deleteSandboxRoom(s, floorLevel, id);
    setLastRepair(null);
    setLastActionError(res.ok ? null : res.error?.message ?? res.summary);
    if (res.ok) setSelectedKey(null);
    syncSandbox(s);
  }, [ensureSandboxSession, syncSandbox]);

  const handleTriggerViolation = useCallback((kind: ViolationKind) => {
    const s = ensureSandboxSession();
    const res = triggerViolation(s, kind);
    setLastRepair(null);
    setLastActionError(res && !res.ok ? res.error?.message ?? res.summary : null);
    syncSandbox(s);
  }, [ensureSandboxSession, syncSandbox]);

  const handleAutoRepair = useCallback(() => {
    const s = ensureSandboxSession();
    const result = autoRepairLayout(s);
    setLastRepair(result);
    setLastActionError(null);
    syncSandbox(s);
  }, [ensureSandboxSession, syncSandbox]);

  const pick = useCallback((key: string | null) => {
    setSelectedKey(key);
    if (key) {
      setTab(effectiveWorkspace === "sandbox" ? "studio" : "room");
      setSheetOpen(true);
      // The 2D plan follows the room picked in 3D to its floor.
      const level = model?.rooms.find((r) => r.key === key)?.floorLevel;
      if (level !== undefined) setEditFloorPref(level);
    }
  }, [effectiveWorkspace, model]);

  // ---- sandbox stage: 2D plan / split / 3D
  const [stageViewPref, setStageViewPref] = useState<StageView | null>(null);
  const sandboxActive = mode === "replay" && effectiveWorkspace === "sandbox";
  // 3D editing writes through the same handler as the 2D plan and the side form: one model, one history.
  const sandboxStale = index < steps.length - 1;
  // The code panel always describes the current model, also while an earlier step is on screen.
  const sandboxLatest = useMemo(() => (sandboxActive ? frameAt(sandboxSteps, sandboxSteps.length - 1) : null), [sandboxActive, sandboxSteps]);
  // Told by the building's name, so it follows undo and redo across a template switch.
  const sandboxTemplateId = templateIdOf(sandboxLatest?.scene);
  const codeUserSteps = useMemo(() => sandboxSteps.slice(codeBaseline), [sandboxSteps, codeBaseline]);

  // Beginner guide (Phase 2.5): in memory only, so a reload starts it again and nothing is stored.
  const [guideOpen, setGuideOpen] = useState(true);
  const [guideProgress, setGuideProgress] = useState<GuideProgress>(EMPTY_GUIDE_PROGRESS);
  const [codeAttention, setCodeAttention] = useState(0);
  const markGuide = useCallback((next: Partial<GuideProgress>) => setGuideProgress((prev) => mergeGuideProgress(prev, next)), []);
  useEffect(() => {
    if (sandboxActive) markGuide(guideProgressFromSteps(sandboxSteps, codeBaseline));
  }, [sandboxActive, sandboxSteps, codeBaseline, markGuide]);
  // On a phone, opening the Code tab is "looking at the code".
  useEffect(() => {
    if (sandboxActive && !isDesktop && sheetOpen && tab === "code") markGuide({ code: true });
  }, [sandboxActive, isDesktop, sheetOpen, tab, markGuide]);
  const handleGuideShowCode = useCallback(() => {
    setTab("code");
    setSheetOpen(true);
    setCodeAttention((n) => n + 1);
    markGuide({ code: true });
  }, [markGuide]);
  const handleCodeCopied = useCallback(() => markGuide({ code: true }), [markGuide]);
  // Bring the code panel into view inside the side panel (never scrolls the page).
  useEffect(() => {
    if (codeAttention === 0) return;
    const body = panelBodyRef.current;
    const panel = body?.querySelector<HTMLElement>('[data-testid="code-panel"]');
    if (body && panel) body.scrollTop = Math.max(0, panel.offsetTop - body.offsetTop - 8);
  }, [codeAttention]);
  const codeSelectedRoom = useMemo(
    () => (selected ? { floorLevel: selected.floorLevel, roomId: selected.roomId } : null),
    [selected?.floorLevel, selected?.roomId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const sandboxScene = frame.scene;
  const viewportEdit = useMemo<ViewportEdit | undefined>(() => {
    if (!sandboxActive) return undefined;
    return {
      grid: DEFAULT_EDIT3D_GRID,
      stale: sandboxStale,
      onShowLatest: () => setSandboxIndex(steps.length - 1),
      onCommitRoomPatch: (floorLevel, roomId, patch) => handleUpdateRoom(floorLevel, roomId, patch),
      onRotateRoom: (floorLevel, roomId, direction) => {
        // An earlier step is on screen: the first press only returns to the current model (same rule as the 2D plan).
        if (sandboxStale) { setSandboxIndex(steps.length - 1); return; }
        const room = sandboxScene?.floors.find((f) => f.level === floorLevel)?.rooms.find((r) => r.id === roomId);
        if (!room) return;
        const r = rotateRoom90(room, direction, { grid: DEFAULT_EDIT3D_GRID });
        handleUpdateRoom(floorLevel, roomId, {
          x: r.x, y: r.y, width: r.width, depth: r.depth,
          ...(r.openings !== undefined ? { openings: r.openings } : {}),
        });
      },
    };
  }, [sandboxActive, sandboxStale, sandboxScene, steps.length, handleUpdateRoom]);
  // Wide screens open side by side; a phone shows one view at a time and never the split.
  const wantedView: StageView = stageViewPref ?? (isDesktop ? "split" : "2d");
  const stageView: StageView = !sandboxActive ? "3d" : !isDesktop && wantedView === "split" ? "2d" : wantedView;

  // The floor the 2D plan edits. A single floor shown in 3D is the one being edited; with all
  // floors shown it is the last one chosen (the ground floor to begin with).
  const [editFloorPref, setEditFloorPref] = useState<number | null>(null);
  useEffect(() => { if (filter !== "all") setEditFloorPref(filter); }, [filter]);
  const editFloor: number =
    filter !== "all" ? filter
    : editFloorPref !== null && levels.includes(editFloorPref) ? editFloorPref
    : levels.includes(0) ? 0 : levels[0] ?? 0;

  const handlePlanSelectRoom = useCallback((roomId: string | null) => {
    const key = roomId === null ? null : model?.rooms.find((r) => r.floorLevel === editFloor && r.roomId === roomId)?.key ?? null;
    setSelectedKey(key);
  }, [model, editFloor]);

  const handlePlanAddRoom = useCallback((input: SandboxRoomInput & { id: string }) => {
    const res = handleAddRoom(input);
    // Same key the scene model gives a room whose id is unique on its floor.
    if (res.ok) setSelectedKey(`${input.floorLevel}/${input.id}`);
    return res.ok;
  }, [handleAddRoom]);

  const handleSelectEditFloor = useCallback((level: number) => {
    setEditFloorPref(level);
    setFloorFilter(level); // show that floor on its own in 3D too, so the edit is not hidden under the floors above
    setSelectedKey(null);
  }, []);

  const handleAddFloor = useCallback(() => {
    const s = ensureSandboxSession();
    const existing = s.building?.floors.map((f) => f.level) ?? [];
    const level = existing.length > 0 ? Math.max(...existing) + 1 : 0;
    const res = s.upsertFloor({ level, name: t.planNewFloorName(level) });
    setLastRepair(null);
    setLastActionError(res.ok ? null : res.error?.message ?? res.summary);
    syncSandbox(s);
    if (res.ok) {
      setEditFloorPref(level);
      setFloorFilter(level);
      setSelectedKey(null);
    }
  }, [ensureSandboxSession, syncSandbox, t]);

  // Undo / redo from the keyboard, anywhere in the sandbox except while typing in a form control.
  useEffect(() => {
    if (!sandboxActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || isTypingTarget(e.target)) return;
      const key = e.key.toLowerCase();
      const redo = (key === "z" && e.shiftKey) || (key === "y" && !e.shiftKey && e.ctrlKey);
      const undo = key === "z" && !e.shiftKey;
      if (!undo && !redo) return;
      e.preventDefault();
      if (undo) handleUndo(); else handleRedo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sandboxActive, handleUndo, handleRedo]);

  const selectIssue = useCallback((issue: ValidationIssue, i: number) => {
    setActiveIssue(i);
    // Show the issue's own floor on its own (floors above would hide the room); an issue that
    // spans floors shows them all. Aim at where the room is drawn in that view.
    const nextFilter: FloorFilter = issue.floorLevel === null ? "all" : issue.floorLevel;
    const target = focusForIssue(frame.scene, frame.validation, issue, { floorFilter: nextFilter, explode: nextFilter === "all" ? explode : 0 });
    if (!target) return;
    setFloorFilter(nextFilter);
    setSelectedKey(target.roomKeys[0] ?? null);
    setSheetOpen(false); // on a phone, get the sheet out of the way so the room is visible
    // Wait a frame so a floor switch has been drawn before the camera moves.
    requestAnimationFrame(() => view.current?.focus(target.center, target.radius));
  }, [explode, frame]);

  const selectStep = useCallback((i: number) => {
    if (mode === "live") {
      setPinned(i >= liveSteps.length - 1 ? null : i);
    } else if (effectiveWorkspace === "sandbox") {
      setSandboxIndex(i);
    } else {
      replay.seek(i);
    }
  }, [mode, effectiveWorkspace, replay, liveSteps.length]);

  const roomIssues = selected ? frame.validation.issues.filter((i) => i.roomIds.includes(selected.roomId) && (i.floorLevel === null || i.floorLevel === selected.floorLevel)) : [];
  const localizedCase = replay.currentId ? t.replayTitle(replay.currentId, "") : "";
  const title =
    effectiveWorkspace === "sandbox"
      ? (locale !== "en" && frame.scene?.name === "Corner Café Sandbox"
        ? t.sandboxTitle
        : frame.scene ? localizeBuildingName(frame.scene, t) : t.sandboxTitle)
      : locale !== "en" && mode === "replay" && localizedCase
        ? localizedCase
        : frame.scene?.name ?? (mode === "replay" ? replay.meta?.title ?? t.replayPickerLabel : t.appTitle);

  const emptyHint =
    mode === "replay"
      ? effectiveWorkspace === "sandbox"
        ? t.emptyStepNoBuilding
        : (localizeReplayError(replay.error, t) ?? (replay.loading ? t.loadingReplay : t.emptyStepNoBuilding))
      : live.state.status === "live" ? t.waitingCreateBuilding
      : live.state.status === "need-token" ? t.enterTokenToSeeModel
      : t.connectingPreviewServer;

  // Phone bottom sheet: swipe down to close, swipe up on its header to open (Phase 2.6). Fingers and pens only,
  // never a mouse. Touch and pointer events are tracked separately: a browser may cancel the pointer when it
  // starts a scroll while the touch goes on. Whichever finishes first decides.
  const sheetTouch = useRef<SheetGesture | null>(null);
  const sheetPointer = useRef<SheetGesture | null>(null);
  const sheetPress = (target: EventTarget | null, x: number, y: number): SheetGesture | null => {
    if (isDesktop) return null;
    const body = panelBodyRef.current;
    const inBody = !!body && target instanceof Node && body.contains(target);
    // Anything scrolled under the finger scrolls back first: the body itself or a scroller inside it (the code box).
    let scrollTop = body?.scrollTop ?? 0;
    if (inBody) {
      for (let el = target instanceof Element ? target : (target as Node).parentElement; el && el !== body; el = el.parentElement) {
        scrollTop = Math.max(scrollTop, el.scrollTop);
      }
    }
    return beginSheetGesture({
      zone: inBody ? "body" : "header", sheetOpen, scrollTop,
      exempt: isSheetExemptTarget(target), x, y,
    });
  };
  const sheetRelease = (gesture: SheetGesture | null, x: number, y: number) => {
    const action = resolveSheetGesture(gesture, { x, y });
    if (!action) return;
    sheetTouch.current = null;
    sheetPointer.current = null;
    setSheetOpen(action === "open");
  };
  const sheetHandlers = isDesktop ? {} : {
    onTouchStart: (e: ReactTouchEvent<HTMLElement>) => {
      const p = e.touches.length === 1 ? e.touches[0] : undefined;
      sheetTouch.current = p ? sheetPress(e.target, p.clientX, p.clientY) : null;
    },
    onTouchEnd: (e: ReactTouchEvent<HTMLElement>) => {
      const p = e.changedTouches[0];
      const g = sheetTouch.current;
      sheetTouch.current = null;
      if (p) sheetRelease(g, p.clientX, p.clientY);
    },
    onTouchCancel: () => { sheetTouch.current = null; },
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      sheetPointer.current = e.isPrimary === false || e.pointerType === "mouse" ? null : sheetPress(e.target, e.clientX, e.clientY);
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const g = sheetPointer.current;
      sheetPointer.current = null;
      sheetRelease(g, e.clientX, e.clientY);
    },
    onPointerCancel: () => { sheetPointer.current = null; },
  };

  const openTab = (nextTab: Tab) => { if (sheetOpen && tab === nextTab) setSheetOpen(false); else { setTab(nextTab); setSheetOpen(true); } };

  const visibleTabs: readonly Tab[] =
    effectiveWorkspace === "sandbox"
      ? (["studio", "code", "floors", "issues", "steps", "room"] as const)
      : (["floors", "issues", "steps", "room"] as const);

  const tabLabel: Record<Tab, string> = {
    studio: t.tabStudio,
    code: t.tabCode,
    floors: t.tabFloors,
    issues: t.tabIssues,
    steps: t.tabSteps,
    room: t.tabRoom,
  };

  return (
    <div className="app" data-mode={mode} data-workspace={effectiveWorkspace} data-sheet={sheetOpen ? "open" : "closed"}
      {...(sandboxActive ? { "data-stage-view": stageView, "data-rebuild-steps": rebuildSteps } : {})}>
      <header className="topbar">
        <h1 title={title}>{title}</h1>
        <div className="topbar-badges">
          <ConnectionBadge mode={mode} status={live.state.status} workspaceMode={effectiveWorkspace} />
          <ValidationBadge hasModel={!!frame.scene} validation={frame.validation} />
        </div>
        <div className="topbar-actions">
          <LanguageSwitcher />
          <button type="button" className="reset" onClick={() => view.current?.resetCamera()} aria-label={t.resetCamera} title={t.resetCamera}>
            ⟲<span>{t.resetView}</span>
          </button>
        </div>
      </header>

      {mode === "live" && (live.state.status === "reconnecting" || live.state.status === "disconnected") && (
        <div className="notice" role="status" data-testid="offline-notice">
          {live.state.status === "reconnecting" ? t.offlineReconnecting : t.offlineDisconnected}
          {" "}{t.offlineShowingLast}
          <button type="button" className="link" onClick={live.retryNow}>{t.retryNow}</button>
        </div>
      )}

      <main className="stage">
        {sandboxActive && (
          <div className="stage-switch" role="group" aria-label={t.viewSwitchAria} data-testid="stage-view-switch">
            <button type="button" aria-pressed={stageView === "2d"} onClick={() => setStageViewPref("2d")} data-testid="stage-view-2d">{t.view2d}</button>
            {isDesktop && (
              <button type="button" aria-pressed={stageView === "split"} onClick={() => setStageViewPref("split")} data-testid="stage-view-split">{t.viewSplit}</button>
            )}
            <button type="button" aria-pressed={stageView === "3d"} onClick={() => setStageViewPref("3d")} data-testid="stage-view-3d">{t.view3d}</button>
            {!guideOpen && (
              <button type="button" className="guide-reopen" onClick={() => setGuideOpen(true)} data-testid="sandbox-guide-reopen">{t.guideReopen}</button>
            )}
          </div>
        )}
        {sandboxActive && guideOpen && (
          <SandboxGuide progress={guideProgress} onShowCode={handleGuideShowCode} onCollapse={() => setGuideOpen(false)} />
        )}
        <div className="stage-views" data-view={stageView}>
        {sandboxActive && (
          // Stays mounted while 3D alone is shown, so the tool, snap step and zoom survive a look at the model.
          <div className="stage-pane-2d" hidden={stageView === "3d"}>
          <FloorPlan2D
            templateId={sandboxTemplateId}
            onSelectTemplate={handleSelectTemplate}
            building={frame.scene}
            validation={frame.validation}
            floorLevel={editFloor}
            selectedRoomId={selected && selected.floorLevel === editFloor ? selected.roomId : null}
            canUndo={!!history && canUndo(history)}
            canRedo={!!history && canRedo(history)}
            onSelectRoom={handlePlanSelectRoom}
            onAddRoom={handlePlanAddRoom}
            onUpdateRoom={handleUpdateRoom}
            onDeleteRoom={handleDeleteRoom}
            onSelectFloor={handleSelectEditFloor}
            onAddFloor={handleAddFloor}
            onUndo={handleUndo}
            onRedo={handleRedo}
            actionError={lastActionError}
            stale={index < steps.length - 1}
            onShowLatest={() => setSandboxIndex(steps.length - 1)}
          />
          </div>
        )}
        <div className="stage-pane-3d" hidden={stageView === "2d"}>
        <Viewport
          ref={view}
          model={model}
          selectedKey={selectedKey}
          styleMode={styleMode}
          onStyleMode={setStyleMode}
          onPick={pick}
          emptyHint={emptyHint}
          activeCaseId={mode === "replay" && effectiveWorkspace === "replay" ? replay.currentId : null}
          {...(createView ? { createView } : {})}
          {...(viewportEdit ? { edit: viewportEdit } : {})}
          transparentWalls={sandboxActive && sandboxTransparent}
          {...(sandboxActive ? { onTransparentWalls: setSandboxTransparent } : {})}
        />
        </div>
        </div>
      </main>

      <aside className="panel" data-tab={tab} aria-label={t.modelDetailsAria} {...sheetHandlers}>
        {!isDesktop && (
          <button type="button" className="sheet-handle" onClick={() => setSheetOpen((o) => !o)} aria-expanded={sheetOpen}
            aria-label={sheetOpen ? t.sheetHandleClose : t.sheetHandleOpen} data-testid="sheet-handle">
            <span className="sheet-grabber" aria-hidden="true" />
          </button>
        )}
        {mode === "replay" && (
          <div className="workspace-switch" role="group" aria-label={t.workspaceModeAria} data-testid="workspace-mode-switch">
            <button
              type="button"
              aria-pressed={effectiveWorkspace === "replay"}
              onClick={() => switchWorkspace("replay")}
              data-testid="mode-btn-replay"
            >
              {t.workspaceDemo}
            </button>
            <button
              type="button"
              aria-pressed={effectiveWorkspace === "sandbox"}
              onClick={() => switchWorkspace("sandbox")}
              data-testid="mode-btn-sandbox"
            >
              {t.workspaceBuild}
            </button>
          </div>
        )}
        {mode === "replay" && effectiveWorkspace === "replay" && <ReplayBar replay={replay} step={frame.step} />}
        <nav className="tabs" aria-label={t.sectionsAria}>
          {visibleTabs.map((nextTab) => (
            <button type="button" key={nextTab} aria-pressed={sheetOpen && tab === nextTab} onClick={() => openTab(nextTab)}>
              {tabLabel[nextTab]}
              {nextTab === "issues" && frame.validation.errorCount > 0 && <span className="tab-flag">{frame.validation.errorCount}</span>}
              {nextTab === "steps" && steps.length > 0 && <span className="tab-count">{steps.length}</span>}
            </button>
          ))}
          <button type="button" className="sheet-toggle" onClick={() => setSheetOpen((o) => !o)} aria-expanded={sheetOpen} aria-label={sheetOpen ? t.collapsePanel : t.expandPanel}>
            <svg className="sheet-chevron" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
              {sheetOpen
                ? <path d="M4 4.5l6 5 6-5M4 10.5l6 5 6-5" />
                : <path d="M4 9.5l6-5 6 5M4 15.5l6-5 6 5" />}
            </svg>
          </button>
        </nav>
        <div className="panel-body" ref={panelBodyRef}>
          {mode === "replay" && effectiveWorkspace === "sandbox" && (
            <SandboxPanel
              building={frame.scene}
              floorLevel={editFloor}
              errorCount={frame.validation.errorCount}
              selectedRoom={selected}
              canImportReplay={!!replayFinalBuilding}
              lastRepair={lastRepair}
              lastActionError={lastActionError}
              onImportReplay={handleImportReplay}
              templateId={sandboxTemplateId}
              onSelectTemplate={handleSelectTemplate}
              onResetPreset={handleResetPreset}
              onAddRoom={handleAddRoom}
              onUpdateRoom={handleUpdateRoom}
              onDeleteRoom={handleDeleteRoom}
              onTriggerViolation={handleTriggerViolation}
              onAutoRepair={handleAutoRepair}
            />
          )}
          {sandboxActive && sandboxLatest && (
            <CodePanel
              building={sandboxLatest.scene}
              userSteps={codeUserSteps}
              validation={sandboxLatest.validation}
              selectedRoom={codeSelectedRoom}
              attention={codeAttention}
              onCopied={handleCodeCopied}
            />
          )}
          <FloorControls floors={model?.floors ?? []} floorFilter={filter} explode={explode} onFilter={setFloorFilter} onExplode={setExplode} />
          <RoomDetails room={selected} issues={roomIssues} onClear={() => setSelectedKey(null)} />
          <IssueList validation={frame.validation} hasModel={!!frame.scene} activeIndex={activeIssue} onSelect={selectIssue} />
          <StepList steps={steps} index={index} onSelect={selectStep} autoScroll={effectiveWorkspace === "replay"}
            {...(mode === "live" ? { following: pinned === null, onFollow: () => setPinned(null) } : {})} />
        </div>
      </aside>

      {mode === "live" && live.state.status === "need-token" && <TokenDialog rejected={live.state.tokenRejected} onSubmit={live.setToken} />}
    </div>
  );
}

export function App(props: AppProps) {
  return (
    <I18nProvider>
      <AppInner {...props} />
    </I18nProvider>
  );
}
