/** The step list both modes share, and how a live push is merged into it. */
import type { Building, SessionTrace, TraceStep, ValidationReport } from "@arch-agent-studio/core";

export type { TraceStep };

export const EMPTY_VALIDATION: ValidationReport = { valid: true, errorCount: 0, warningCount: 0, issues: [] };

export interface ReplayMeta {
  /** True for hand-scripted development samples; never a real model run. */
  fixture: boolean;
  label?: string;
  title?: string;
  description?: string;
  /** Real recordings: which harness and model produced the steps, e.g. "Claude Code + Fable 5.2". */
  recordedBy?: string;
  /** Real recordings: the task the model was given (summary). */
  prompt?: string;
  /** Real recordings: ISO time the session started. */
  recordedAt?: string;
}
export interface ReplayDocument extends SessionTrace { meta?: ReplayMeta; }

export class ReplayFormatError extends Error {}

function isReport(v: unknown): v is ValidationReport {
  const r = v as ValidationReport;
  return !!r && typeof r === "object" && typeof r.valid === "boolean" && Array.isArray(r.issues);
}

/** Check a loaded JSON value is a Replay document we can play. Throws ReplayFormatError with a plain reason. */
export function parseReplay(value: unknown): ReplayDocument {
  const doc = value as ReplayDocument;
  if (!doc || typeof doc !== "object") throw new ReplayFormatError("The replay file is not a JSON object.");
  if (doc.format !== "arch-agent-studio.replay") throw new ReplayFormatError("This is not an arch-agent-studio replay file.");
  if (doc.version !== 1) throw new ReplayFormatError(`Replay version ${String(doc.version)} is not supported by this viewer.`);
  if (!Array.isArray(doc.steps)) throw new ReplayFormatError("The replay file has no steps.");
  doc.steps.forEach((s, i) => {
    if (!s || typeof s !== "object" || typeof s.toolName !== "string" || !isReport(s.validation) || !("buildingSnapshot" in s)) {
      throw new ReplayFormatError(`Step ${i} of the replay file is malformed.`);
    }
  });
  if (doc.meta !== undefined) {
    const m = doc.meta as unknown as Record<string, unknown>;
    if (!m || typeof m !== "object" || typeof m.fixture !== "boolean") throw new ReplayFormatError("The replay file's meta block is malformed.");
    for (const k of ["label", "title", "description", "recordedBy", "prompt", "recordedAt"]) {
      if (m[k] !== undefined && typeof m[k] !== "string") throw new ReplayFormatError("The replay file's meta block is malformed.");
    }
  }
  return doc;
}

/** Message pushed by the preview WebSocket for every recorded step. */
export interface UpdateMessage {
  type: "update";
  stepCount?: number;
  scene: Building | null;
  validation: ValidationReport;
  traceStep: Omit<TraceStep, "buildingSnapshot" | "validation">;
}

export function isUpdateMessage(m: unknown): m is UpdateMessage {
  const u = m as UpdateMessage;
  return !!u && typeof u === "object" && u.type === "update" && !!u.traceStep && typeof u.traceStep.stepIndex === "number" && isReport(u.validation);
}

export interface MergeResult { steps: TraceStep[]; /** We missed something: fetch the whole trace again. */ resync: boolean; }

/**
 * Merge one pushed step into the list we hold.
 *  - index == length      -> append (the normal case)
 *  - successful create_building -> the server started a new trace: replace everything
 *  - index < length       -> already have it (push raced the initial fetch): keep ours
 *  - index > length       -> a gap: ask for a resync
 */
export function mergeUpdate(steps: TraceStep[], msg: UpdateMessage): MergeResult {
  const step: TraceStep = { ...msg.traceStep, buildingSnapshot: msg.scene, validation: msg.validation };
  const i = step.stepIndex;
  if (i === 0 && step.toolName === "create_building" && step.ok) return { steps: [step], resync: false };
  if (i === steps.length) return { steps: [...steps, step], resync: false };
  if (i < steps.length) {
    const mine = steps[i]!;
    const same = mine.toolName === step.toolName && mine.timestamp === step.timestamp;
    return { steps, resync: !same };
  }
  return { steps, resync: true };
}

/** Scene and validation to show for a position in the step list (-1 or empty list = nothing yet). */
export function frameAt(steps: TraceStep[], index: number): { step: TraceStep | null; scene: Building | null; validation: ValidationReport } {
  const step = steps[index] ?? null;
  return { step, scene: step?.buildingSnapshot ?? null, validation: step?.validation ?? EMPTY_VALIDATION };
}
