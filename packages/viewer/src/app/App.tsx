import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ValidationIssue } from "@arch-agent-studio/core";
import { buildSceneModel, focusForIssue, type FloorFilter } from "../model/sceneModel.js";
import { frameAt } from "../model/steps.js";
import type { LiveDeps } from "../model/liveClient.js";
import { Viewport, type ViewFactory, type ViewHandle } from "../components/Viewport.js";
import { ConnectionBadge, FloorControls, IssueList, ReplayBar, RoomDetails, StepList, TokenDialog, ValidationBadge } from "../components/panels.js";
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

export function App({ mode, liveDeps, replayLoader, createView }: AppProps) {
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
  const title = frame.scene?.name ?? (mode === "replay" ? replay.meta?.title ?? "Replay" : "Arch Agent Studio");
  const emptyHint = mode === "replay"
    ? (replay.error ?? (replay.loading ? "Loading replay…" : "This step has no building yet."))
    : live.state.status === "live" ? "Waiting for the agent to call create_building…"
    : live.state.status === "need-token" ? "Enter the access token to see the model."
    : "Connecting to the preview server…";
  const openTab = (t: Tab) => { if (sheetOpen && tab === t) setSheetOpen(false); else { setTab(t); setSheetOpen(true); } };

  return (
    <div className="app" data-mode={mode} data-sheet={sheetOpen ? "open" : "closed"}>
      <header className="topbar">
        <h1 title={title}>{title}</h1>
        <div className="topbar-badges">
          <ConnectionBadge mode={mode} status={live.state.status} />
          <ValidationBadge hasModel={!!frame.scene} validation={frame.validation} />
        </div>
        <button type="button" className="reset" onClick={() => view.current?.resetCamera()} aria-label="Reset camera" title="Reset camera">⟲<span>Reset view</span></button>
      </header>

      {mode === "live" && (live.state.status === "reconnecting" || live.state.status === "disconnected") && (
        <div className="notice" role="status" data-testid="offline-notice">
          {live.state.status === "reconnecting" ? "Connection lost — reconnecting…" : "Disconnected from the preview server — still retrying."}
          {" "}Showing the last model received.
          <button type="button" className="link" onClick={live.retryNow}>Retry now</button>
        </div>
      )}

      <main className="stage">
        <Viewport ref={view} model={model} selectedKey={selectedKey} onPick={pick} emptyHint={emptyHint} {...(createView ? { createView } : {})} />
      </main>

      <aside className="panel" data-tab={tab} aria-label="Model details">
        {mode === "replay" && <ReplayBar replay={replay} step={frame.step} />}
        <nav className="tabs" aria-label="Sections">
          {(["floors", "issues", "steps", "room"] as const).map((t) => (
            <button type="button" key={t} aria-pressed={sheetOpen && tab === t} onClick={() => openTab(t)}>
              {t === "floors" ? "Floors" : t === "issues" ? "Issues" : t === "steps" ? "Steps" : "Room"}
              {t === "issues" && frame.validation.errorCount > 0 && <span className="tab-flag">{frame.validation.errorCount}</span>}
              {t === "steps" && steps.length > 0 && <span className="tab-count">{steps.length}</span>}
            </button>
          ))}
          <button type="button" className="sheet-toggle" onClick={() => setSheetOpen((o) => !o)} aria-expanded={sheetOpen} aria-label={sheetOpen ? "Collapse panel" : "Expand panel"}>{sheetOpen ? "▾" : "▴"}</button>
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
