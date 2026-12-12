import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { ValidationIssue, ValidationReport } from "@arch-agent-studio/core";
import { useI18n } from "../i18n/context.js";
import { localizeIssueMessage, localizeIssueSuggestion, localizeStepDisplay } from "../i18n/localizeCore.js";
import { localizeReplayError } from "../i18n/messages.js";
import { localizeFloorName, localizeRoomName } from "../i18n/localizeModel.js";
import { findErrorRepairPair } from "../model/compare.js";
import { describeSize, type FloorFilter, type FloorSlab, type RoomBox } from "../model/sceneModel.js";
import type { TraceStep } from "../model/steps.js";
import type { LiveStatus } from "../model/liveClient.js";
import type { ReplaySource } from "../app/sources.js";

export const FIXTURE_LABEL = "Dev Fixture — 非真实模型实验";
export type WorkspaceMode = "replay" | "sandbox";

export function ConnectionBadge({ mode, status, workspaceMode = "replay" }: { mode: "live" | "replay"; status: LiveStatus; workspaceMode?: WorkspaceMode }) {
  const { t } = useI18n();
  if (mode === "replay") {
    if (workspaceMode === "sandbox") {
      return <span className="badge badge-sandbox" data-testid="mode-badge">{t.sandboxModeBadge}</span>;
    }
    return <span className="badge badge-replay" data-testid="mode-badge">{t.staticReplayDemo}</span>;
  }
  return <span className={`badge badge-${status}`} data-testid="mode-badge" role="status"><i className="dot" aria-hidden="true" />{t.liveStatusLabel[status]}</span>;
}

export function ValidationBadge({ hasModel, validation }: { hasModel: boolean; validation: ValidationReport }) {
  const { t } = useI18n();
  if (!hasModel) return <span className="badge badge-idle" data-testid="validation-badge">{t.noModelYetBadge}</span>;
  if (validation.errorCount > 0) {
    return <span className="badge badge-error" data-testid="validation-badge" role="status">{t.validationErrorsBadge(validation.errorCount)}</span>;
  }
  return <span className="badge badge-ok" data-testid="validation-badge" role="status">{t.validationValidBadge(validation.warningCount)}</span>;
}

export function FloorControls(p: { floors: FloorSlab[]; floorFilter: FloorFilter; explode: number; onFilter(f: FloorFilter): void; onExplode(v: number): void }) {
  const { t } = useI18n();
  const ordered = [...p.floors].sort((a, b) => b.level - a.level); // top floor first, like a section drawing
  return (
    <section className="sec sec-floors" aria-label={t.floorsTitle}>
      <h2>{t.floorsTitle}</h2>
      <div className="chips" role="group" aria-label={t.floorFilterAria}>
        <button type="button" className="chip" aria-pressed={p.floorFilter === "all"} onClick={() => p.onFilter("all")}>{t.allFloors}</button>
        {ordered.map((f) => (
          <button type="button" key={f.level} className="chip" aria-pressed={p.floorFilter === f.level} onClick={() => p.onFilter(f.level)} title={t.roomsTooltip(f.roomCount)}>
            {localizeFloorName(f, t)}{f.errorCount > 0 && <span className="chip-flag" aria-label={t.floorErrorsAria(f.errorCount)}>{f.errorCount}</span>}
          </button>
        ))}
      </div>
      <label className="slider">
        <span>{t.explodedView}</span>
        <input type="range" min={0} max={1} step={0.05} value={p.explode} disabled={p.floors.length < 2 || p.floorFilter !== "all"}
          onChange={(e) => p.onExplode(Number(e.target.value))} aria-label={t.explodedViewAria} />
      </label>
      {p.floors.length === 0 && <p className="muted">{t.noFloorsYet}</p>}
    </section>
  );
}

export function IssueList(p: { validation: ValidationReport; hasModel: boolean; activeIndex: number | null; onSelect(issue: ValidationIssue, index: number): void }) {
  const { locale, t } = useI18n();
  const { issues } = p.validation;
  return (
    <section className="sec sec-issues" aria-label={t.validationTitle}>
      <h2>{t.validationTitle}</h2>
      {!p.hasModel ? <p className="muted">{t.nothingToCheckYet}</p>
        : issues.length === 0 ? <p className="pass" data-testid="all-clear">{t.allGeometryChecksPass}</p>
        : (
          <ul className="issues">
            {issues.map((issue, i) => {
              const codeTag = t.issueCodeTag(issue.code);
              return (
                <li key={i}>
                  <button type="button" className={`issue issue-${issue.severity}`} aria-current={p.activeIndex === i} onClick={() => p.onSelect(issue, i)}>
                    <span className="issue-head">
                      <span className="issue-code">{issue.code}</span>
                      {codeTag && <span className="issue-code-tag">{codeTag}</span>}
                      <span className="issue-where">{issue.floorLevel === null ? t.severalFloors : t.floorNumber(issue.floorLevel)} · {issue.roomIds.join(", ") || "—"}</span>
                    </span>
                    <span className="issue-msg">{localizeIssueMessage(issue, locale)}</span>
                    <span className="issue-fix">{localizeIssueSuggestion(issue, locale)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      <p className="muted small">{t.geometryChecksDisclaimer}</p>
    </section>
  );
}

export function RoomDetails({ room, issues, onClear }: { room: RoomBox | null; issues: ValidationIssue[]; onClear(): void }) {
  const { locale, t } = useI18n();
  return (
    <section className="sec sec-room" aria-label={t.roomTitle}>
      <h2>{t.roomTitle}</h2>
      {!room ? <p className="muted">{t.tapRoomHint}</p> : (
        <div className="room" data-testid="room-details">
          <div className="room-title"><strong>{localizeRoomName(room, t)}</strong><button type="button" className="link" onClick={onClear}>{t.clear}</button></div>
          <dl>
            <dt>{t.fieldId}</dt><dd>{room.roomId}</dd>
            <dt>{t.fieldType}</dt><dd>{t.roomType(room.type)}</dd>
            <dt>{t.fieldFloor}</dt><dd>{t.floorLine(localizeFloorName({ name: room.floorName }, t), room.floorLevel)}</dd>
            <dt>{t.fieldSize}</dt><dd>{describeSize(room)}</dd>
            <dt>{t.fieldCorner}</dt><dd>{t.cornerCoords(room.x, room.y)}</dd>
            <dt>{t.fieldOpenings}</dt><dd>{room.openings.length ? room.openings.map((o) => t.openingItem(o.kind, o.wall)).join(", ") : t.noneText}</dd>
          </dl>
          {issues.length > 0 && <ul className="room-issues">{issues.map((i, k) => <li key={k} className={`issue-${i.severity}`}>{localizeIssueMessage(i, locale)}</li>)}</ul>}
        </div>
      )}
    </section>
  );
}

export function StepList(p: { steps: TraceStep[]; index: number; onSelect(i: number): void; following?: boolean; onFollow?: () => void; autoScroll?: boolean }) {
  const { locale, t } = useI18n();
  const current = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (p.autoScroll !== false) current.current?.scrollIntoView?.({ block: "nearest" });
  }, [p.index, p.autoScroll]);
  return (
    <section className="sec sec-steps" aria-label={t.stepsTitle}>
      <h2>{t.stepsTitle}{p.steps.length > 0 && <span className="count">{p.index + 1} / {p.steps.length}</span>}</h2>
      {p.onFollow && p.following === false && <button type="button" className="link" onClick={p.onFollow}>{t.jumpToLatest}</button>}
      {p.steps.length === 0 ? <p className="muted">{t.noToolCallsYet}</p> : (
        <ol className="steps">
          {p.steps.map((s, i) => (
            <li key={i} ref={i === p.index ? current : undefined}>
              <button type="button" className="step" aria-current={i === p.index ? "step" : undefined} onClick={() => p.onSelect(i)}>
                <span className="step-n">{i + 1}</span>
                <span className="step-body">
                  <span className="step-tool">{s.toolName}{!s.ok && <em> · {t.refusedTag}</em>}</span>
                  <span className="step-sum">{localizeStepDisplay(s, locale)}</span>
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

/** Replay transport: case picker, previous / play / next, timeline, error->repair compare bar, and current step summary. */
export function ReplayBar({ replay, step }: { replay: ReplaySource; step: TraceStep | null }) {
  const { locale, t } = useI18n();
  const n = replay.steps.length;
  const localizedError = localizeReplayError(replay.error, t);
  const pair = useMemo(() => findErrorRepairPair(replay.steps), [replay.steps]);
  const localizedCodes = pair
    ? pair.errorCodes.map((c) => {
        const tag = t.issueCodeTag(c);
        return tag ? `${c}${tag}` : c;
      }).join(" + ")
    : "";

  return (
    <div className="replaybar" data-testid="replaybar">
      <div className="replaybar-row">
        <label className="case">
          <span className="sr-only">{t.replayPickerLabel}</span>
          <select value={replay.currentId ?? ""} onChange={(e) => replay.select(e.target.value)} disabled={replay.entries.length < 2} aria-label={t.chooseReplayAria}>
            {replay.entries.map((e) => <option key={e.id} value={e.id}>{t.replayTitle(e.id, e.title)}</option>)}
          </select>
        </label>
        {replay.meta?.fixture && <span className="fixture" data-testid="fixture-label">{replay.meta.label ?? FIXTURE_LABEL}</span>}
        {replay.meta && !replay.meta.fixture && replay.meta.recordedBy && (
          <span className="recorded" data-testid="recorded-label" title={replay.meta.prompt}>
            {t.recordedWith(replay.meta.recordedBy, replay.meta.recordedAt ? replay.meta.recordedAt.slice(0, 10) : undefined)}
          </span>
        )}
      </div>
      <div className="replaybar-row transport">
        <button type="button" onClick={replay.prev} disabled={replay.index <= 0} aria-label={t.previousStep}>◀</button>
        <button type="button" className="play" onClick={replay.toggle} disabled={n < 2} aria-label={replay.playing ? t.pause : t.play}>{replay.playing ? "❚❚" : "▶"}</button>
        <button type="button" onClick={replay.next} disabled={replay.index >= n - 1} aria-label={t.nextStep}>▶▏</button>
        <input type="range" min={0} max={Math.max(n - 1, 0)} step={1} value={Math.max(replay.index, 0)} disabled={n < 2}
          onChange={(e) => replay.seek(Number(e.target.value))} aria-label={t.timelineAria} aria-valuetext={n ? t.stepOfValueText(replay.index + 1, n) : t.noStepsText} />
        <span className="count" data-testid="step-counter">{n ? `${replay.index + 1} / ${n}` : "0 / 0"}</span>
      </div>
      {pair && !replay.loading && !localizedError && (
        <div className="compare-bar" data-testid="compare-bar">
          <div className="compare-head">
            <span className="compare-title">{t.compareHeading}</span>
            <div className="compare-actions" role="group" aria-label={t.compareHeading}>
              <button
                type="button"
                className="compare-btn compare-err"
                data-testid="compare-error-btn"
                aria-pressed={replay.index === pair.errorStepIndex}
                onClick={() => replay.seek(pair.errorStepIndex)}
              >
                {t.compareErrorBtn(pair.errorStepIndex + 1, pair.errorCountBefore)}
              </button>
              <button
                type="button"
                className="compare-btn compare-ok"
                data-testid="compare-repair-btn"
                aria-pressed={replay.index === pair.repairStepIndex}
                onClick={() => replay.seek(pair.repairStepIndex)}
              >
                {t.compareRepairBtn(pair.repairStepIndex + 1, pair.fullyRepaired, pair.errorCountAfter)}
              </button>
            </div>
          </div>
          <p className="compare-detail" data-testid="compare-detail">
            {`${localizedCodes} → ${pair.repairToolName}${pair.repairArgsSummary ? ` · ${pair.repairArgsSummary}` : ""}`}
          </p>
        </div>
      )}
      <p className="replaybar-note" data-testid="step-note" aria-live="polite">
        {localizedError ? localizedError : replay.loading ? t.loadingReplay : step ? (
          <>
            <strong>{step.toolName}</strong> — {step.ok ? localizeStepDisplay(step, locale) : `${t.refusedPrefix}: ${localizeStepDisplay(step, locale)}`}
            {" · "}{!step.buildingSnapshot ? t.noModelStatus : step.validation.errorCount ? t.errorCountShort(step.validation.errorCount) : t.allChecksPassShort}
          </>
        ) : t.noStepsText}
      </p>
    </div>
  );
}

/** Asks for the preview access token. The value is handed straight to the caller and never stored by this component. */
export function TokenDialog({ rejected, onSubmit }: { rejected: boolean; onSubmit(token: string): void }) {
  const { t } = useI18n();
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
        <h2 id="token-title">{t.tokenTitle}</h2>
        <p>{t.tokenPromptBeforeCode}<code>ARCH_PREVIEW_TOKEN</code>{t.tokenPromptAfterCode}</p>
        {rejected && <p className="warn" role="alert">{t.tokenRejected}</p>}
        {/* Not type="password": browsers offer to save those. Masked with CSS instead (.secret). */}
        <input type="text" className="secret" name="preview-access" value={value} onChange={(e) => setValue(e.target.value)} autoFocus
          autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} inputMode="text" data-lpignore="true" data-1p-ignore="true" aria-label={t.accessTokenAria} data-testid="token-input" />
        <button type="submit" className="primary" disabled={!value.trim()}>{t.connectBtn}</button>
        <p className="muted small">{t.tokenMemoryOnlyNote}</p>
      </form>
    </div>
  );
}
