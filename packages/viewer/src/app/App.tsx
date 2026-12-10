import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ModelingSession, type RoomPatch, type ValidationIssue } from "@arch-agent-studio/core";
import { I18nProvider, useI18n } from "../i18n/context.js";
import { LOCALES, localizeReplayError } from "../i18n/messages.js";
import { buildSceneModel, focusForIssue, type FloorFilter } from "../model/sceneModel.js";
import { frameAt, type TraceStep } from "../model/steps.js";
import type { LiveDeps } from "../model/liveClient.js";
import {
  addSandboxRoom,
  autoRepairLayout,
  createPresetSession,
  createSessionFromBuilding,
  deleteSandboxRoom,
  triggerViolation,
  updateSandboxRoom,
  type AutoRepairResult,
  type SandboxRoomInput,
  type ViolationKind,
} from "../model/sandbox.js";
import { Viewport, type ViewFactory, type ViewHandle } from "../components/Viewport.js";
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
import type { RenderStyle } from "../three/SceneView.js";
import { useLive, useReplay, type ReplayLoader } from "./sources.js";

export type Mode = "live" | "replay";
type Tab = "studio" | "floors" | "issues" | "steps" | "room";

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

  const syncSandbox = useCallback((session: ModelingSession) => {
    const nextSteps = [...session.trace];
    setSandboxSteps(nextSteps);
    setSandboxIndex(nextSteps.length - 1);
  }, []);

  const ensureSandboxSession = useCallback((): ModelingSession => {
    if (!sandboxSessionRef.current) {
      const s = createPresetSession();
      sandboxSessionRef.current = s;
      syncSandbox(s);
    }
    return sandboxSessionRef.current;
  }, [syncSandbox]);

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

  const switchWorkspace = useCallback((next: WorkspaceMode) => {
    setWorkspaceMode(next);
    setSelectedKey(null);
    setActiveIssue(null);
    setFloorFilter("all");
    if (next === "sandbox") {
      ensureSandboxSession();
      setTab("studio");
      setSheetOpen(true);
    } else {
      setTab((cur) => (cur === "studio" ? "issues" : cur));
    }
  }, [ensureSandboxSession]);

  const replayFinalBuilding = useMemo(() => {
    for (let i = replay.steps.length - 1; i >= 0; i--) {
      const b = replay.steps[i]?.buildingSnapshot;
      if (b) return b;
    }
    return null;
  }, [replay.steps]);

  const handleImportReplay = useCallback(() => {
    if (!replayFinalBuilding) return;
    const s = createSessionFromBuilding(replayFinalBuilding);
    sandboxSessionRef.current = s;
    setLastRepair(null);
    setLastActionError(null);
    setSelectedKey(null);
    setFloorFilter("all");
    syncSandbox(s);
  }, [replayFinalBuilding, syncSandbox]);

  const handleResetPreset = useCallback(() => {
    const s = createPresetSession();
    sandboxSessionRef.current = s;
    setLastRepair(null);
    setLastActionError(null);
    setSelectedKey(null);
    setFloorFilter("all");
    syncSandbox(s);
  }, [syncSandbox]);

  const handleAddRoom = useCallback((input: SandboxRoomInput) => {
    const s = ensureSandboxSession();
    const res = addSandboxRoom(s, input);
    setLastRepair(null);
    setLastActionError(res.ok ? null : res.error?.message ?? res.summary);
    syncSandbox(s);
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
    }
  }, [effectiveWorkspace]);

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
      ? (locale !== "en" && frame.scene?.name === "Corner Café Sandbox" ? t.sandboxTitle : frame.scene?.name ?? t.sandboxTitle)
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

  const openTab = (nextTab: Tab) => { if (sheetOpen && tab === nextTab) setSheetOpen(false); else { setTab(nextTab); setSheetOpen(true); } };

  const visibleTabs: readonly Tab[] =
    effectiveWorkspace === "sandbox"
      ? (["studio", "floors", "issues", "steps", "room"] as const)
      : (["floors", "issues", "steps", "room"] as const);

  const tabLabel: Record<Tab, string> = {
    studio: t.tabStudio,
    floors: t.tabFloors,
    issues: t.tabIssues,
    steps: t.tabSteps,
    room: t.tabRoom,
  };

  return (
    <div className="app" data-mode={mode} data-workspace={effectiveWorkspace} data-sheet={sheetOpen ? "open" : "closed"}>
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
        />
      </main>

      <aside className="panel" data-tab={tab} aria-label={t.modelDetailsAria}>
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
            {sheetOpen ? "▾" : "▴"}
          </button>
        </nav>
        <div className="panel-body" ref={panelBodyRef}>
          {mode === "replay" && effectiveWorkspace === "sandbox" && (
            <SandboxPanel
              building={frame.scene}
              errorCount={frame.validation.errorCount}
              selectedRoom={selected}
              canImportReplay={!!replayFinalBuilding}
              lastRepair={lastRepair}
              lastActionError={lastActionError}
              onImportReplay={handleImportReplay}
              onResetPreset={handleResetPreset}
              onAddRoom={handleAddRoom}
              onUpdateRoom={handleUpdateRoom}
              onDeleteRoom={handleDeleteRoom}
              onTriggerViolation={handleTriggerViolation}
              onAutoRepair={handleAutoRepair}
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
