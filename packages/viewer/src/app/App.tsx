import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ValidationIssue } from "@arch-agent-studio/core";
import { I18nProvider, useI18n } from "../i18n/context.js";
import { LOCALES, localizeReplayError } from "../i18n/messages.js";
import { buildSceneModel, focusForIssue, type FloorFilter } from "../model/sceneModel.js";
import { frameAt } from "../model/steps.js";
import type { LiveDeps } from "../model/liveClient.js";
import { Viewport, type ViewFactory, type ViewHandle } from "../components/Viewport.js";
import { ConnectionBadge, FloorControls, IssueList, ReplayBar, RoomDetails, StepList, TokenDialog, ValidationBadge } from "../components/panels.js";
import type { RenderStyle } from "../three/SceneView.js";
import { useLive, useReplay, type ReplayLoader } from "./sources.js";

export type Mode = "live" | "replay";
type Tab = "floors" | "issues" | "steps" | "room";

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
  return (
    <div className="lang-switch" role="group" aria-label={t.languageSwitcher} data-testid="lang-switch">
      {LOCALES.map((loc) => (
        <button
          key={loc}
          type="button"
          aria-pressed={locale === loc}
          title={t.langName[loc]}
          onClick={() => setLocale(loc)}
        >
          {t.langShort[loc]}
        </button>
      ))}
    </div>
  );
}

function AppInner({ mode, liveDeps, replayLoader, createView }: AppProps) {
  const { locale, t } = useI18n();
  const live = useLive(mode === "live" ? liveDeps ?? null : null);
  const replay = useReplay(mode === "replay" ? replayLoader ?? null : null);

  // Live: follow the newest step unless the user picked an older one.
  const [pinned, setPinned] = useState<number | null>(null);
  const liveSteps = live.state.steps;
  useEffect(() => { if (pinned !== null && pinned >= liveSteps.length) setPinned(null); }, [pinned, liveSteps.length]);

  const steps = mode === "live" ? liveSteps : replay.steps;
  const index = mode === "live" ? (pinned !== null && pinned < liveSteps.length ? pinned : liveSteps.length - 1) : replay.index;
  const frame = useMemo(() => frameAt(steps, index), [steps, index]);

  const [floorFilter, setFloorFilter] = useState<FloorFilter>("all");
  const [explode, setExplode] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [activeIssue, setActiveIssue] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>("issues");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [styleMode, setStyleMode] = useState<RenderStyle>("studio");
  const view = useRef<ViewHandle>(null);

  // A filter pointing at a floor that no longer exists falls back to "all".
  const levels = frame.scene?.floors.map((f) => f.level) ?? [];
  const filter: FloorFilter = floorFilter !== "all" && !levels.includes(floorFilter) ? "all" : floorFilter;
  const options = useMemo(() => ({ floorFilter: filter, explode: filter === "all" ? explode : 0 }), [filter, explode]);
  const model = useMemo(() => buildSceneModel(frame.scene, frame.validation, options), [frame, options]);

  const selected = model?.rooms.find((r) => r.key === selectedKey) ?? null;
  useEffect(() => { setActiveIssue(null); }, [frame.step]);

  const pick = useCallback((key: string | null) => {
    setSelectedKey(key);
    if (key) { setTab("room"); setSheetOpen(true); }
  }, []);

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
    if (mode === "replay") replay.seek(i);
    else setPinned(i >= liveSteps.length - 1 ? null : i);
  }, [mode, replay, liveSteps.length]);

  const roomIssues = selected ? frame.validation.issues.filter((i) => i.roomIds.includes(selected.roomId) && (i.floorLevel === null || i.floorLevel === selected.floorLevel)) : [];
  const localizedCase = replay.currentId ? t.replayTitle(replay.currentId, "") : "";
  const title = locale !== "en" && mode === "replay" && localizedCase
    ? localizedCase
    : frame.scene?.name ?? (mode === "replay" ? replay.meta?.title ?? t.replayPickerLabel : t.appTitle);

  const emptyHint = mode === "replay"
    ? (localizeReplayError(replay.error, t) ?? (replay.loading ? t.loadingReplay : t.emptyStepNoBuilding))
    : live.state.status === "live" ? t.waitingCreateBuilding
    : live.state.status === "need-token" ? t.enterTokenToSeeModel
    : t.connectingPreviewServer;

  const openTab = (nextTab: Tab) => { if (sheetOpen && tab === nextTab) setSheetOpen(false); else { setTab(nextTab); setSheetOpen(true); } };

  const tabLabel: Record<Tab, string> = {
    floors: t.tabFloors,
    issues: t.tabIssues,
    steps: t.tabSteps,
    room: t.tabRoom,
  };

  return (
    <div className="app" data-mode={mode} data-sheet={sheetOpen ? "open" : "closed"}>
      <header className="topbar">
        <h1 title={title}>{title}</h1>
        <div className="topbar-badges">
          <ConnectionBadge mode={mode} status={live.state.status} />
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
          {...(createView ? { createView } : {})}
        />
      </main>

      <aside className="panel" data-tab={tab} aria-label={t.modelDetailsAria}>
        {mode === "replay" && <ReplayBar replay={replay} step={frame.step} />}
        <nav className="tabs" aria-label={t.sectionsAria}>
          {(["floors", "issues", "steps", "room"] as const).map((nextTab) => (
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
        <div className="panel-body">
          <FloorControls floors={model?.floors ?? []} floorFilter={filter} explode={explode} onFilter={setFloorFilter} onExplode={setExplode} />
          <RoomDetails room={selected} issues={roomIssues} onClear={() => setSelectedKey(null)} />
          <IssueList validation={frame.validation} hasModel={!!frame.scene} activeIndex={activeIssue} onSelect={selectIssue} />
          <StepList steps={steps} index={index} onSelect={selectStep}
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
