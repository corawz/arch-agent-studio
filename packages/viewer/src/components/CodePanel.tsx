import { useEffect, useMemo, useRef, useState } from "react";
import { slugify, type Building, type ValidationReport } from "@arch-agent-studio/core";
import { useI18n } from "../i18n/context.js";
import type { Messages } from "../i18n/messages.js";
import {
  generateModelingCode, lastMutatingStep, stepToMcpCall,
  type CodeFormat, type CodeLineRange, type CodeMode, type GeneratedCode,
} from "../model/codegen.js";
import { triggerBrowserDownload, type ExportPayload } from "../model/sandbox.js";
import type { TraceStep } from "../model/steps.js";

export const CODE_FORMATS: readonly CodeFormat[] = ["mcp-json", "typescript", "ai-handoff"];
export const CODE_MODES: readonly CodeMode[] = ["full", "incremental"];

interface Props {
  /** The current building of the free-build session (never an earlier step). */
  building: Building | null;
  /**
   * Only the steps the user really made: the trace after the rebuild baseline (D-012 (2)).
   * After undo/redo, a preset or an import this is empty until the next edit.
   */
  userSteps: readonly TraceStep[];
  validation?: ValidationReport;
  selectedRoom: { floorLevel: number; roomId: string } | null;
  /** Changes when the app points the user at this panel: the panel flashes briefly. */
  attention?: number;
  /** Called when the user presses Copy (whether or not the clipboard accepted it). */
  onCopied?(): void;
}

export type LineMark = "selected" | "latest";

const FILE_KIND: Record<CodeFormat, { ext: string; mime: string }> = {
  "mcp-json": { ext: ".mcp.json", mime: "application/json" },
  typescript: { ext: ".ts", mime: "text/plain" },
  "ai-handoff": { ext: ".handoff.md", mime: "text/markdown" },
};

/** The file a download of this code produces, e.g. `corner-cafe.mcp.json` or `corner-cafe.latest.ts`. */
export function codeDownloadPayload(building: Building, generated: GeneratedCode): ExportPayload {
  const base = slugify(building.name || building.id || "building") || "building";
  const kind = FILE_KIND[generated.format];
  return {
    filename: `${base}${generated.mode === "incremental" ? ".latest" : ""}${kind.ext}`,
    mimeType: kind.mime,
    content: generated.code,
  };
}

function addLines(marks: Map<number, LineMark>, range: CodeLineRange, mark: LineMark): void {
  for (let n = range.startLine; n <= range.endLine; n++) {
    if (mark === "selected" || !marks.has(n)) marks.set(n, mark);
  }
}

/**
 * Which lines to highlight, from the generator's own line ranges: the selected room's lines, and the
 * lines of the latest edit the user made. With no user step there is no "latest" highlight at all.
 */
export function highlightLines(
  generated: GeneratedCode,
  userSteps: readonly TraceStep[],
  selectedRoom: { floorLevel: number; roomId: string } | null,
): Map<number, LineMark> {
  const marks = new Map<number, LineMark>();
  const latest = lastMutatingStep(userSteps);
  const call = latest ? stepToMcpCall(latest) : null;
  if (call) {
    if (generated.mode === "incremental") {
      for (const r of generated.lineRanges) if (r.kind === "call") addLines(marks, r, "latest");
    } else {
      // Whole-building code: the edited room's lines as it stands now (a deleted room has none).
      const level = call.args.floorLevel;
      const id = call.args.id;
      if (call.tool === "upsert_floor") {
        for (const r of generated.lineRanges) {
          if (r.kind === "call" && r.tool === "upsert_floor" && r.floorLevel === call.args.level) addLines(marks, r, "latest");
        }
      } else if (typeof id === "string") {
        for (const r of generated.lineRanges) {
          if (r.kind === "room" && r.roomId === id && (typeof level !== "number" || r.floorLevel === level)) addLines(marks, r, "latest");
        }
      }
    }
  }
  if (selectedRoom) {
    for (const r of generated.lineRanges) {
      if (r.kind === "room" && r.roomId === selectedRoom.roomId && r.floorLevel === selectedRoom.floorLevel) addLines(marks, r, "selected");
    }
  }
  return marks;
}

/** The generator's notes are English sentences; show the ones we know in the page language. */
function localizeNote(note: string, t: Messages): string {
  if (note.startsWith("create_building carries a custom")) return t.codeNoteCustomId;
  if (note.startsWith("No edit has been recorded")) return t.codeNoteNoEdit;
  if (note.startsWith("A text in this edit is longer")) return t.codeNoteCutText;
  return note;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard API refused (no permission, insecure page): try the old way below.
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    try {
      area.select();
      return typeof document.execCommand === "function" && !!document.execCommand("copy");
    } finally {
      area.remove();
    }
  } catch {
    return false;
  }
}

/** Live code for the free-build model: the same deterministic generator as WP1, three formats, two modes. */
export function CodePanel({ building, userSteps, validation, selectedRoom, attention = 0, onCopied }: Props) {
  const { t } = useI18n();
  const [format, setFormat] = useState<CodeFormat>("mcp-json");
  const [mode, setMode] = useState<CodeMode>("full");
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const copyTimer = useRef<number | null>(null);
  const box = useRef<HTMLPreElement>(null);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (attention === 0) return;
    setFlash(true);
    const id = window.setTimeout(() => setFlash(false), 1600);
    return () => window.clearTimeout(id);
  }, [attention]);

  const generated = useMemo(
    () => (building ? generateModelingCode({ building, format, mode, steps: userSteps, ...(validation ? { validation } : {}) }) : null),
    [building, format, mode, userSteps, validation],
  );
  const lines = useMemo(() => (generated ? generated.code.replace(/\n$/, "").split("\n") : []), [generated]);
  const marks = useMemo(
    () => (generated ? highlightLines(generated, userSteps, selectedRoom) : new Map<number, LineMark>()),
    [generated, userSteps, selectedRoom],
  );

  useEffect(() => () => { if (copyTimer.current !== null) window.clearTimeout(copyTimer.current); }, []);
  // New code: the "copied" tick no longer describes what is on screen.
  useEffect(() => { setCopied(null); }, [generated]);

  // Bring the first highlighted line into view inside the code box (never scrolls the page).
  const firstMark = marks.size > 0 ? Math.min(...marks.keys()) : null;
  useEffect(() => {
    const el = box.current;
    if (!el || firstMark === null) return;
    const line = el.querySelector<HTMLElement>(`[data-line="${firstMark}"]`);
    if (!line) return;
    const top = line.offsetTop;
    if (top < el.scrollTop || top > el.scrollTop + el.clientHeight - 24) el.scrollTop = Math.max(0, top - 24);
  }, [firstMark, generated]);

  const formatLabel: Record<CodeFormat, string> = { "mcp-json": t.codeFormatMcp, typescript: t.codeFormatTs, "ai-handoff": t.codeFormatHandoff };
  const modeLabel: Record<CodeMode, string> = { full: t.codeModeFull, incremental: t.codeModeIncremental };

  const copy = () => {
    if (!generated) return;
    onCopied?.();
    void copyText(generated.code).then((ok) => {
      setCopied(ok ? "ok" : "failed");
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => { copyTimer.current = null; setCopied(null); }, 2000);
    });
  };
  const download = () => {
    if (building && generated) triggerBrowserDownload(codeDownloadPayload(building, generated));
  };

  const hasLatest = [...marks.values()].includes("latest");
  const hasSelected = [...marks.values()].includes("selected");

  return (
    <section className="sec sec-code" aria-label={t.codeTitle} data-testid="code-panel" data-format={format} data-code-mode={mode} {...(flash ? { "data-flash": "true" } : {})}>
      <h2>{t.codeTitle}</h2>
      <p className="code-intro" data-testid="code-intro">{t.codeIntro}</p>
      <div className="code-switches">
        <div className="code-switch" role="group" aria-label={t.codeFormatAria}>
          {CODE_FORMATS.map((f) => (
            <button type="button" key={f} aria-pressed={format === f} onClick={() => setFormat(f)} data-testid={`code-format-${f}`}>{formatLabel[f]}</button>
          ))}
        </div>
        <div className="code-switch" role="group" aria-label={t.codeModeAria}>
          {CODE_MODES.map((m) => (
            <button type="button" key={m} aria-pressed={mode === m} onClick={() => setMode(m)} data-testid={`code-mode-${m}`}>{modeLabel[m]}</button>
          ))}
        </div>
      </div>

      {!generated && <p className="code-empty">{t.codeEmpty}</p>}

      {generated && generated.notes.length > 0 && (
        <ul className="code-notes" data-testid="code-notes">
          {generated.notes.map((n) => <li key={n}>{localizeNote(n, t)}</li>)}
        </ul>
      )}

      {generated && (
        <>
          <pre className="code-box" ref={box} tabIndex={0} aria-label={t.codeAria(formatLabel[format], modeLabel[mode])} data-testid="code-box">
            <code>
              {lines.map((text, i) => {
                const mark = marks.get(i + 1);
                return (
                  <span className="code-line" key={i} data-line={i + 1} {...(mark ? { "data-mark": mark } : {})}>
                    <span className="code-no" aria-hidden="true">{i + 1}</span>
                    <span className="code-text">{text}</span>
                    {"\n"}
                  </span>
                );
              })}
            </code>
          </pre>
          {(hasLatest || hasSelected) && (
            <p className="code-legend">
              {hasSelected && <span data-mark="selected">{t.codeLegendSelected}</span>}
              {hasLatest && <span data-mark="latest">{t.codeLegendLatest}</span>}
            </p>
          )}
          <div className="code-actions">
            <button type="button" onClick={copy} data-testid="code-copy">{t.codeCopy}</button>
            <button type="button" onClick={download} data-testid="code-download">{t.codeDownload}</button>
            <span className="code-copied" role="status" data-testid="code-copy-status">
              {copied === "ok" ? t.codeCopied : copied === "failed" ? t.codeCopyFailed : ""}
            </span>
          </div>
        </>
      )}
    </section>
  );
}
