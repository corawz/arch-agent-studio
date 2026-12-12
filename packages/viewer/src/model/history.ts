/**
 * Undo/redo history for the sandbox editor (Phase 2, WP1).
 *
 * A pure, immutable state machine: every function returns a new EditHistory (or the same one when
 * nothing changes) and never mutates its arguments. Snapshots are deep-copied and frozen on the way
 * in, so a later edit can never change an entry that is already in the history.
 *
 * The history does not own the model. The single source of truth stays the sandbox ModelingSession:
 * after an undo/redo, write `state.present` back with restoreSessionToBuilding().
 */
import type { Building, ModelingSession } from "@arch-agent-studio/core";
import { buildingToMcpCalls, replayMcpCalls } from "./codegen.js";

export const DEFAULT_MAX_HISTORY = 50;

export interface HistoryEntry<T> {
  readonly snapshot: T;
  /** What the edit that produced this snapshot was, e.g. "Move room". Undefined for the initial state. */
  readonly label?: string;
}

export interface EditHistory<T = Building> {
  /** Older states, oldest first. `past[past.length - 1]` is what undo goes back to. */
  readonly past: readonly HistoryEntry<T>[];
  readonly present: HistoryEntry<T>;
  /** Undone states, nearest first. `future[0]` is what redo goes forward to. */
  readonly future: readonly HistoryEntry<T>[];
  /** Maximum number of states kept, the present one included (so at most maxEntries - 1 undo steps). */
  readonly maxEntries: number;
}

/**
 * Structural equality for JSON-like snapshots. Object key order does not matter and a key holding
 * `undefined` equals a missing key, so two buildings that serialise to the same JSON are equal.
 */
export function snapshotsEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const aArr = Array.isArray(a), bArr = Array.isArray(b);
  if (aArr !== bArr) return false;
  if (aArr && bArr) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!snapshotsEqual(a[i], b[i])) return false;
    return true;
  }
  const ra = a as Record<string, unknown>, rb = b as Record<string, unknown>;
  const keys = (r: Record<string, unknown>) => Object.keys(r).filter((k) => r[k] !== undefined);
  const ka = keys(ra);
  if (ka.length !== keys(rb).length) return false;
  for (const k of ka) {
    if (rb[k] === undefined || !snapshotsEqual(ra[k], rb[k])) return false;
  }
  return true;
}

/** Deep copy of a JSON-like snapshot, frozen all the way down. Keys holding `undefined` are dropped. */
export function cloneSnapshot<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return Object.freeze(value.map((v) => cloneSnapshot(v as unknown))) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) out[k] = cloneSnapshot(v);
  }
  return Object.freeze(out) as T;
}

function normaliseMax(maxEntries: number): number {
  return Number.isFinite(maxEntries) ? Math.max(1, Math.floor(maxEntries)) : DEFAULT_MAX_HISTORY;
}

function entry<T>(snapshot: T, label: string | undefined): HistoryEntry<T> {
  return label === undefined ? { snapshot: cloneSnapshot(snapshot) } : { snapshot: cloneSnapshot(snapshot), label };
}

export function createHistory<T = Building>(initial: T, maxEntries: number = DEFAULT_MAX_HISTORY): EditHistory<T> {
  return { past: [], present: entry(initial, undefined), future: [], maxEntries: normaliseMax(maxEntries) };
}

/**
 * Record a new state. Returns the same history when `next` equals the present snapshot (no entry is
 * added and the redo branch is kept). Otherwise the redo branch is dropped and, past the limit, the
 * oldest states are discarded.
 */
export function pushHistory<T>(state: EditHistory<T>, next: T, label?: string): EditHistory<T> {
  if (snapshotsEqual(state.present.snapshot, next)) return state;
  const past = [...state.past, state.present];
  const overflow = past.length + 1 - state.maxEntries;
  return {
    past: overflow > 0 ? past.slice(overflow) : past,
    present: entry(next, label),
    future: [],
    maxEntries: state.maxEntries,
  };
}

export function canUndo<T>(state: EditHistory<T>): boolean { return state.past.length > 0; }
export function canRedo<T>(state: EditHistory<T>): boolean { return state.future.length > 0; }

/** Step back one state. Returns the same history when there is nothing to undo. */
export function undoHistory<T>(state: EditHistory<T>): EditHistory<T> {
  const previous = state.past[state.past.length - 1];
  if (previous === undefined) return state;
  return { past: state.past.slice(0, -1), present: previous, future: [state.present, ...state.future], maxEntries: state.maxEntries };
}

/** Step forward one state. Returns the same history when there is nothing to redo. */
export function redoHistory<T>(state: EditHistory<T>): EditHistory<T> {
  const next = state.future[0];
  if (next === undefined) return state;
  return { past: [...state.past, state.present], present: next, future: state.future.slice(1), maxEntries: state.maxEntries };
}

/** Forget everything and start again from `initial`, keeping the same size limit. */
export function clearHistory<T>(state: EditHistory<T>, initial: T): EditHistory<T> {
  return createHistory(initial, state.maxEntries);
}

/** Label of the edit undo would revert / redo would re-apply (for button tooltips). */
export function undoLabel<T>(state: EditHistory<T>): string | undefined {
  return canUndo(state) ? state.present.label : undefined;
}
export function redoLabel<T>(state: EditHistory<T>): string | undefined {
  return state.future[0]?.label;
}

/**
 * Write a history snapshot back into the single source of truth: a fresh ModelingSession whose
 * building deep-equals `building`. Use the result as the new sandbox session after undo/redo.
 *
 * This goes through the codegen round trip rather than sandbox.ts createSessionFromBuilding(),
 * because that helper drops an empty `openings: []`, so its result would not deep-equal the
 * snapshot and the next pushHistory() would see a change that is not there.
 *
 * The new session's trace is the rebuild (create_building, upsert_floor, add_rooms_batch), not the
 * user's edits. Do not show its last step as "the latest edit": see generateModelingCode.
 * Throws CodegenReplayError for a building the core operations could not have produced
 * (e.g. the same room id on two floors).
 */
export function restoreSessionToBuilding(building: Building): ModelingSession {
  return replayMcpCalls(buildingToMcpCalls(building, { validate: false }));
}
