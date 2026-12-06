import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ValidationIssue, ValidationReport } from "@arch-agent-studio/core";
import { describeSize, type FloorFilter, type FloorSlab, type RoomBox } from "../model/sceneModel.js";
import type { TraceStep } from "../model/steps.js";
import type { LiveStatus } from "../model/liveClient.js";
import type { ReplaySource } from "../app/sources.js";

export const FIXTURE_LABEL = "Dev Fixture — 非真实模型实验";

const LIVE_LABEL: Record<LiveStatus, string> = {
  connecting: "Connecting…", live: "Live", reconnecting: "Reconnecting…", disconnected: "Disconnected", "need-token": "Token needed",
};

export function ConnectionBadge({ mode, status }: { mode: "live" | "replay"; status: LiveStatus }) {
  if (mode === "replay") return <span className="badge badge-replay" data-testid="mode-badge">Static Replay Demo</span>;
  return <span className={`badge badge-${status}`} data-testid="mode-badge" role="status"><i className="dot" aria-hidden="true" />{LIVE_LABEL[status]}</span>;
}

export function ValidationBadge({ hasModel, validation }: { hasModel: boolean; validation: ValidationReport }) {
  if (!hasModel) return <span className="badge badge-idle" data-testid="validation-badge">No model yet</span>;
  if (validation.errorCount > 0) {
    return <span className="badge badge-error" data-testid="validation-badge" role="status">✕ {validation.errorCount} {validation.errorCount === 1 ? "error" : "errors"}</span>;
  }
  return <span className="badge badge-ok" data-testid="validation-badge" role="status">✓ Valid{validation.warningCount ? ` · ${validation.warningCount} hint${validation.warningCount === 1 ? "" : "s"}` : ""}</span>;
}

export function FloorControls(p: { floors: FloorSlab[]; floorFilter: FloorFilter; explode: number; onFilter(f: FloorFilter): void; onExplode(v: number): void }) {
  const ordered = [...p.floors].sort((a, b) => b.level - a.level); // top floor first, like a section drawing
  return (
    <section className="sec sec-floors" aria-label="Floors">
      <h2>Floors</h2>
      <div className="chips" role="group" aria-label="Floor filter">
        <button type="button" className="chip" aria-pressed={p.floorFilter === "all"} onClick={() => p.onFilter("all")}>All floors</button>
        {ordered.map((f) => (
          <button type="button" key={f.level} className="chip" aria-pressed={p.floorFilter === f.level} onClick={() => p.onFilter(f.level)} title={`${f.roomCount} rooms`}>
            {f.name}{f.errorCount > 0 && <span className="chip-flag" aria-label={`${f.errorCount} rooms with errors`}>{f.errorCount}</span>}
          </button>
        ))}
      </div>
      <label className="slider">
        <span>Exploded view</span>
        <input type="range" min={0} max={1} step={0.05} value={p.explode} disabled={p.floors.length < 2 || p.floorFilter !== "all"}
          onChange={(e) => p.onExplode(Number(e.target.value))} aria-label="Exploded view: how far the floors are pulled apart" />
      </label>
      {p.floors.length === 0 && <p className="muted">No floors yet.</p>}
    </section>
  );
}

export function IssueList(p: { validation: ValidationReport; hasModel: boolean; activeIndex: number | null; onSelect(issue: ValidationIssue, index: number): void }) {
  const { issues } = p.validation;
  return (
    <section className="sec sec-issues" aria-label="Validation">
      <h2>Validation</h2>
      {!p.hasModel ? <p className="muted">Nothing to check yet.</p>
        : issues.length === 0 ? <p className="pass" data-testid="all-clear">✓ All geometry checks pass.</p>
        : (
          <ul className="issues">
            {issues.map((issue, i) => (
              <li key={i}>
                <button type="button" className={`issue issue-${issue.severity}`} aria-current={p.activeIndex === i} onClick={() => p.onSelect(issue, i)}>
                  <span className="issue-head">
                    <span className="issue-code">{issue.code}</span>
                    <span className="issue-where">{issue.floorLevel === null ? "several floors" : `floor ${issue.floorLevel}`} · {issue.roomIds.join(", ") || "—"}</span>
                  </span>
                  <span className="issue-msg">{issue.message}</span>
                  <span className="issue-fix">{issue.suggestion}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      <p className="muted small">Geometry checks only — not a building-code review.</p>
    </section>
  );
}

export function RoomDetails({ room, issues, onClear }: { room: RoomBox | null; issues: ValidationIssue[]; onClear(): void }) {
  return (
    <section className="sec sec-room" aria-label="Room">
      <h2>Room</h2>
      {!room ? <p className="muted">Tap a room in the model to see its details.</p> : (
        <div className="room" data-testid="room-details">
          <div className="room-title"><strong>{room.name}</strong><button type="button" className="link" onClick={onClear}>Clear</button></div>
          <dl>
            <dt>Id</dt><dd>{room.roomId}</dd>
            <dt>Type</dt><dd>{room.type}</dd>
            <dt>Floor</dt><dd>{room.floorName} (level {room.floorLevel})</dd>
            <dt>Size</dt><dd>{describeSize(room)}</dd>
            <dt>Corner</dt><dd>x {room.x} m, y {room.y} m (south-west)</dd>
            <dt>Openings</dt><dd>{room.openings.length ? room.openings.map((o) => `${o.kind} on ${o.wall}`).join(", ") : "none"}</dd>
          </dl>
          {issues.length > 0 && <ul className="room-issues">{issues.map((i, k) => <li key={k} className={`issue-${i.severity}`}>{i.message}</li>)}</ul>}
        </div>
      )}
    </section>
  );
}

export function StepList(p: { steps: TraceStep[]; index: number; onSelect(i: number): void; following?: boolean; onFollow?: () => void }) {
  const current = useRef<HTMLLIElement>(null);
  useEffect(() => { current.current?.scrollIntoView?.({ block: "nearest" }); }, [p.index]);
  return (
    <section className="sec sec-steps" aria-label="Steps">
      <h2>Steps{p.steps.length > 0 && <span className="count">{p.index + 1} / {p.steps.length}</span>}</h2>
      {p.onFollow && p.following === false && <button type="button" className="link" onClick={p.onFollow}>Jump to latest and follow</button>}
      {p.steps.length === 0 ? <p className="muted">No tool calls yet.</p> : (
        <ol className="steps">
          {p.steps.map((s, i) => (
            <li key={i} ref={i === p.index ? current : undefined}>
              <button type="button" className="step" aria-current={i === p.index ? "step" : undefined} onClick={() => p.onSelect(i)}>
                <span className="step-n">{i + 1}</span>
                <span className="step-body">
                  <span className="step-tool">{s.toolName}{!s.ok && <em> · refused</em>}</span>
                  <span className="step-sum">{s.ok ? s.summary : s.error?.message ?? s.summary}</span>
                </span>
                <span className={`pill ${s.validation.errorCount ? "pill-error" : s.buildingSnapshot ? "pill-ok" : "pill-idle"}`}>
                  {s.validation.errorCount ? `${s.validation.errorCount} ✕` : s.buildingSnapshot ? "✓" : "–"}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Replay transport: case picker, previous / play / next, timeline, and what the current step did. */
export function ReplayBar({ replay, step }: { replay: ReplaySource; step: TraceStep | null }) {
  const n = replay.steps.length;
  return (
    <div className="replaybar" data-testid="replaybar">
      <div className="replaybar-row">
        <label className="case">
          <span className="sr-only">Replay</span>
          <select value={replay.currentId ?? ""} onChange={(e) => replay.select(e.target.value)} disabled={replay.entries.length < 2} aria-label="Choose a replay">
            {replay.entries.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
          </select>
        </label>
        {replay.meta?.fixture && <span className="fixture" data-testid="fixture-label">{replay.meta.label ?? FIXTURE_LABEL}</span>}
        {replay.meta && !replay.meta.fixture && replay.meta.recordedBy && (
          <span className="recorded" data-testid="recorded-label" title={replay.meta.prompt}>Recorded with {replay.meta.recordedBy}{replay.meta.recordedAt ? ` · ${replay.meta.recordedAt.slice(0, 10)}` : ""}</span>
        )}
      </div>
      <div className="replaybar-row transport">
        <button type="button" onClick={replay.prev} disabled={replay.index <= 0} aria-label="Previous step">◀</button>
        <button type="button" className="play" onClick={replay.toggle} disabled={n < 2} aria-label={replay.playing ? "Pause" : "Play"}>{replay.playing ? "❚❚" : "▶"}</button>
        <button type="button" onClick={replay.next} disabled={replay.index >= n - 1} aria-label="Next step">▶▏</button>
        <input type="range" min={0} max={Math.max(n - 1, 0)} step={1} value={Math.max(replay.index, 0)} disabled={n < 2}
          onChange={(e) => replay.seek(Number(e.target.value))} aria-label="Timeline" aria-valuetext={n ? `Step ${replay.index + 1} of ${n}` : "No steps"} />
        <span className="count" data-testid="step-counter">{n ? `${replay.index + 1} / ${n}` : "0 / 0"}</span>
      </div>
      <p className="replaybar-note" data-testid="step-note" aria-live="polite">
        {replay.error ? replay.error : replay.loading ? "Loading replay…" : step ? (
          <>
            <strong>{step.toolName}</strong> — {step.ok ? step.summary : `refused: ${step.error?.message ?? step.summary}`}
            {" · "}{!step.buildingSnapshot ? "no model yet" : step.validation.errorCount ? `${step.validation.errorCount} error${step.validation.errorCount === 1 ? "" : "s"}` : "all checks pass"}
          </>
        ) : "No steps."}
      </p>
    </div>
  );
}

/** Asks for the preview access token. The value is handed straight to the caller and never stored by this component. */
export function TokenDialog({ rejected, onSubmit }: { rejected: boolean; onSubmit(token: string): void }) {
  const [value, setValue] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const token = value.trim();
    if (!token) return;
    setValue(""); // do not keep it in component state either
    onSubmit(token);
  };
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="token-title">
      <form className="modal-card" onSubmit={submit} autoComplete="off">
        <h2 id="token-title">Access token required</h2>
        <p>This preview is protected. Enter the access token set on the server (<code>ARCH_PREVIEW_TOKEN</code>).</p>
        {rejected && <p className="warn" role="alert">That token was not accepted.</p>}
        {/* Not type="password": browsers offer to save those. Masked with CSS instead (.secret). */}
        <input type="text" className="secret" name="preview-access" value={value} onChange={(e) => setValue(e.target.value)} autoFocus
          autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} inputMode="text" data-lpignore="true" data-1p-ignore="true" aria-label="Access token" data-testid="token-input" />
        <button type="submit" className="primary" disabled={!value.trim()}>Connect</button>
        <p className="muted small">Kept in this tab's memory only: not saved, not put in the address bar. Reloading the page asks again.</p>
      </form>
    </div>
  );
}
