import type { IssueCode } from "@arch-agent-studio/core";
import type { TraceStep } from "./steps.js";

export interface ErrorRepairPair {
  /** 0-based index of the first step with errorCount > 0. */
  errorStepIndex: number;
  /** 0-based index of the subsequent step that cleared errors (or reduced errorCount). */
  repairStepIndex: number;
  errorCountBefore: number;
  errorCountAfter: number;
  fullyRepaired: boolean;
  errorCodes: IssueCode[];
  floorLevel: number | null;
  roomIds: string[];
  repairToolName: string;
  repairArgsSummary: string;
  errorStep: TraceStep;
  repairStep: TraceStep;
}

function summarizePatch(patch: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(patch)) {
    if (typeof val === "number" || typeof val === "string" || typeof val === "boolean") {
      parts.push(`${key}=${val}`);
    } else if (Array.isArray(val)) {
      parts.push(`${key}[${val.length}]`);
    } else if (val && typeof val === "object") {
      parts.push(key);
    }
  }
  return parts.join(", ");
}

/** Produce a compact human-readable summary of a repair step's tool arguments. */
export function formatRepairArgs(step: TraceStep): string {
  const args = step.args ?? {};
  const id = typeof args.id === "string" ? args.id : null;
  const patch = args.patch && typeof args.patch === "object" && !Array.isArray(args.patch)
    ? (args.patch as Record<string, unknown>)
    : null;
  if (id && patch) {
    const patchStr = summarizePatch(patch);
    return patchStr ? `${id} (${patchStr})` : id;
  }
  if (id) return id;
  const keys = Object.keys(args);
  if (keys.length === 0) return "";
  return keys
    .slice(0, 4)
    .map((k) => {
      const v = args[k];
      if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return `${k}=${v}`;
      if (Array.isArray(v)) return `${k}[${v.length}]`;
      return k;
    })
    .join(", ");
}

/**
 * Find the first error -> repair transition in a trace:
 *   - errorStep: the first step with validation.errorCount > 0 (and a building snapshot)
 *   - repairStep: prefer the first later step reaching errorCount === 0;
 *     otherwise fall back to the first later step with a strictly lower errorCount.
 * Returns null if no error occurs or if no later step improves the error count.
 */
export function findErrorRepairPair(steps: readonly TraceStep[]): ErrorRepairPair | null {
  const errorStepIndex = steps.findIndex((s) => s.buildingSnapshot !== null && s.validation.errorCount > 0);
  if (errorStepIndex === -1) return null;

  const errorStep = steps[errorStepIndex]!;
  const beforeCount = errorStep.validation.errorCount;

  let repairStepIndex = -1;
  let firstReducedIndex = -1;
  for (let i = errorStepIndex + 1; i < steps.length; i++) {
    const s = steps[i]!;
    if (!s.buildingSnapshot) continue;
    if (s.validation.errorCount === 0) {
      repairStepIndex = i;
      break;
    }
    if (firstReducedIndex === -1 && s.validation.errorCount < beforeCount) {
      firstReducedIndex = i;
    }
  }
  if (repairStepIndex === -1) repairStepIndex = firstReducedIndex;
  if (repairStepIndex === -1) return null;

  const repairStep = steps[repairStepIndex]!;
  const errorIssues = errorStep.validation.issues.filter((i) => i.severity === "error");
  const errorCodes = [...new Set(errorIssues.map((i) => i.code))];
  const firstIssue = errorIssues[0];

  return {
    errorStepIndex,
    repairStepIndex,
    errorCountBefore: beforeCount,
    errorCountAfter: repairStep.validation.errorCount,
    fullyRepaired: repairStep.validation.errorCount === 0,
    errorCodes,
    floorLevel: firstIssue ? firstIssue.floorLevel : null,
    roomIds: firstIssue ? [...firstIssue.roomIds] : [],
    repairToolName: repairStep.toolName,
    repairArgsSummary: formatRepairArgs(repairStep),
    errorStep,
    repairStep,
  };
}
