/**
 * ModelingSession: holds the current building, applies restricted operations and
 * records every tool call as a TraceStep (with a full building snapshot) so the
 * session can be pushed live to a viewer and replayed later as a static demo.
 */
import { ArchError, type ArchErrorCode } from "./errors.js";
import * as ops from "./operations.js";
import type { Building } from "./schema.js";
import { validateBuilding, type ValidationReport } from "./validate.js";

export interface TraceStep {
  stepIndex: number;
  /** ISO 8601 time the call finished. */
  timestamp: string;
  toolName: string;
  /** Call arguments, sanitised (secret-looking keys redacted, long strings truncated). */
  args: Record<string, unknown>;
  summary: string;
  ok: boolean;
  /** True when this step changed the building. */
  mutated: boolean;
  error?: { code: ArchErrorCode; message: string; suggestion: string };
  /** Complete building state after this step (null before create_building). */
  buildingSnapshot: Building | null;
  validation: ValidationReport;
  durationMs: number;
}

export interface SessionTrace {
  format: "arch-agent-studio.replay";
  version: 1;
  sessionId: string;
  startedAt: string;
  exportedAt: string;
  stepCount: number;
  steps: TraceStep[];
}

export interface StepResult {
  ok: boolean;
  summary: string;
  error?: TraceStep["error"];
  building: Building | null;
  validation: ValidationReport;
  step: TraceStep;
}

export interface SessionOptions {
  sessionId?: string;
  /** Wall clock in epoch ms (inject for deterministic tests). */
  now?: () => number;
  /** Monotonic clock in ms used for durations. */
  clock?: () => number;
}

export type SessionListener = (step: TraceStep) => void;

const EMPTY_REPORT: ValidationReport = { valid: true, errorCount: 0, warningCount: 0, issues: [] };
const SECRET_KEY = /token|secret|password|passwd|api[-_]?key|authorization|cookie/i;

/** JSON-safe copy of tool arguments with secret-looking keys redacted and long strings cut. */
export function sanitizeArgs(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "string") return value.length > 500 ? value.slice(0, 500) + "…" : value;
  if (depth > 8 || typeof value !== "object") return undefined;
  if (Array.isArray(value)) return value.slice(0, 2000).map((v) => sanitizeArgs(v, depth + 1) ?? null);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined) continue;
    out[k] = SECRET_KEY.test(k) ? "[redacted]" : sanitizeArgs(v, depth + 1);
  }
  return out;
}

function validationSummary(v: ValidationReport): string {
  if (v.valid && v.warningCount === 0) return "validation passed";
  if (v.valid) return `validation passed with ${v.warningCount} warning(s)`;
  return `validation found ${v.errorCount} error(s)` + (v.warningCount ? ` and ${v.warningCount} warning(s)` : "");
}

export class ModelingSession {
  readonly sessionId: string;
  readonly startedAt: string;
  private current: Building | null = null;
  private steps: TraceStep[] = [];
  private listeners = new Set<SessionListener>();
  private readonly now: () => number;
  private readonly clock: () => number;

  constructor(options: SessionOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    const perf = (globalThis as { performance?: { now(): number } }).performance;
    this.clock = options.clock ?? (() => (perf ? perf.now() : Date.now()));
    this.startedAt = new Date(this.now()).toISOString();
    this.sessionId = options.sessionId ?? `session-${this.startedAt.replace(/[^0-9]/g, "").slice(0, 14)}`;
  }

  get building(): Building | null { return this.current; }
  get trace(): readonly TraceStep[] { return this.steps; }
  get validation(): ValidationReport { return this.current ? validateBuilding(this.current) : EMPTY_REPORT; }

  /** Subscribe to new trace steps (used by the live preview bridge). Returns an unsubscribe function. */
  onStep(listener: SessionListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private requireBuilding(): Building {
    if (!this.current) {
      throw new ArchError("NO_BUILDING", "There is no building yet.", "Call create_building first.");
    }
    return this.current;
  }

  /**
   * Run one tool call and record it. `fn` returns the next building (or undefined for a
   * read-only call) plus a one-line summary. Structural failures (ArchError) leave the
   * building untouched and are recorded as ok:false steps. Any other exception propagates.
   */
  record(
    toolName: string,
    args: Record<string, unknown>,
    fn: () => { building?: Building; summary: string },
  ): StepResult {
    const t0 = this.clock();
    let ok = true, mutated = false, summary = "";
    let error: TraceStep["error"];
    try {
      const out = fn();
      if (out.building !== undefined && out.building !== this.current) { this.current = out.building; mutated = true; }
      summary = out.summary;
    } catch (e) {
      if (!(e instanceof ArchError)) throw e;
      ok = false;
      error = { code: e.code, message: e.message, suggestion: e.suggestion };
      summary = `${toolName} failed: ${e.message}`;
    }
    const validation = this.validation;
    if (ok && mutated) summary += `; ${validationSummary(validation)}`;
    const step: TraceStep = {
      stepIndex: this.steps.length,
      timestamp: new Date(this.now()).toISOString(),
      toolName,
      args: sanitizeArgs(args) as Record<string, unknown>,
      summary, ok, mutated,
      ...(error ? { error } : {}),
      buildingSnapshot: this.current,
      validation,
      durationMs: Math.max(0, Math.round((this.clock() - t0) * 1000) / 1000),
    };
    this.steps.push(step);
    for (const l of this.listeners) { try { l(step); } catch { /* a broken listener must not break modeling */ } }
    return { ok, summary, ...(error ? { error } : {}), building: this.current, validation, step };
  }

  createBuilding(input: ops.CreateBuildingInput): StepResult {
    return this.record("create_building", { ...input }, () => {
      const b = ops.createBuilding(input);
      // A new building starts a new trace, so one Replay document tells the story of one building.
      this.steps = [];
      return { building: b, summary: `Created building "${b.name}" ${b.footprint.width} x ${b.footprint.depth} m with ${b.floors.length} floor(s)` };
    });
  }

  upsertFloor(input: { level: number; name: string; height?: number }): StepResult {
    return this.record("upsert_floor", { ...input }, () => {
      const before = this.requireBuilding();
      const existed = before.floors.some((f) => f.level === input.level);
      return { building: ops.upsertFloor(before, input), summary: `${existed ? "Updated" : "Added"} floor ${input.level} "${input.name}"` };
    });
  }

  addRoom(floorLevel: number, room: unknown): StepResult {
    return this.record("add_room", { floorLevel, ...(room as object) }, () => {
      const b = ops.addRoom(this.requireBuilding(), floorLevel, room);
      return { building: b, summary: `Added room "${String((room as { id?: unknown }).id).trim()}" to floor ${floorLevel}` };
    });
  }

  addRoomsBatch(floorLevel: number, rooms: unknown[]): StepResult {
    return this.record("add_rooms_batch", { floorLevel, rooms }, () => {
      const b = ops.addRoomsBatch(this.requireBuilding(), floorLevel, rooms);
      return { building: b, summary: `Added ${rooms.length} room(s) to floor ${floorLevel}` };
    });
  }

  modifyRoom(floorLevel: number, id: string, patch: unknown): StepResult {
    return this.record("modify_room", { floorLevel, id, patch }, () => {
      const b = ops.modifyRoom(this.requireBuilding(), floorLevel, id, patch);
      return { building: b, summary: `Modified room "${id.trim()}" on floor ${floorLevel} (${Object.keys(patch as object).join(", ")})` };
    });
  }

  deleteRoom(floorLevel: number, id: string): StepResult {
    return this.record("delete_room", { floorLevel, id }, () => {
      const b = ops.deleteRoom(this.requireBuilding(), floorLevel, id);
      return { building: b, summary: `Deleted room "${id.trim()}" from floor ${floorLevel}` };
    });
  }

  validateLayout(): StepResult {
    return this.record("validate_layout", {}, () => {
      this.requireBuilding();
      return { summary: `Validated layout: ${validationSummary(this.validation)}` };
    });
  }

  /** Record a read-only tool call (get_scene_state, export_scene, get_preview_info). */
  recordRead(toolName: string, args: Record<string, unknown>, summary: string, needsBuilding = false): StepResult {
    return this.record(toolName, args, () => {
      if (needsBuilding) this.requireBuilding();
      return { summary };
    });
  }

  /** Record a call that was refused before it could run (e.g. malformed arguments). */
  recordFailure(toolName: string, args: Record<string, unknown>, error: ArchError): StepResult {
    return this.record(toolName, args, () => { throw error; });
  }

  /** The whole session as a Replay document (plain JSON, ready for the static viewer). */
  exportTrace(): SessionTrace {
    return {
      format: "arch-agent-studio.replay",
      version: 1,
      sessionId: this.sessionId,
      startedAt: this.startedAt,
      exportedAt: new Date(this.now()).toISOString(),
      stepCount: this.steps.length,
      steps: [...this.steps],
    };
  }
}
