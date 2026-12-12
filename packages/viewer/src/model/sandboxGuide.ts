import type { TraceStep } from "./steps.js";

/** What the beginner guide (Phase 2.5) has seen the user do. Sticky: once true it stays true. */
export interface GuideProgress {
  /** Step 1: a room was moved, resized or rotated. */
  moved: boolean;
  /** Step 2: a room was drawn/added, or a door or window was added to a wall. */
  added: boolean;
  /** Step 3: the user looked at or copied the generated code. */
  code: boolean;
}

export const EMPTY_GUIDE_PROGRESS: GuideProgress = { moved: false, added: false, code: false };

const GEOMETRY_KEYS = ["x", "y", "width", "depth"] as const;

/**
 * Read steps 1 and 2 off the user's own edits (the trace after the rebuild baseline, so a preset, an
 * import and undo/redo rebuilds never count). Only successful steps that changed the building count.
 *  - `modify_room` whose patch carries x / y / width / depth: the room was moved, resized or rotated;
 *  - `add_room` / `add_rooms_batch`, or a `modify_room` that leaves the room with more doors and windows
 *    than it had before the step: something new. Sliding or deleting a door is not.
 *
 * `steps` is the whole trace and `from` the first step that is the user's own, so the step before an
 * edit is there to compare with.
 */
export function guideProgressFromSteps(steps: readonly TraceStep[], from = 0): Pick<GuideProgress, "moved" | "added"> {
  let moved = false, added = false;
  for (let i = Math.max(0, from); i < steps.length; i++) {
    const s = steps[i]!;
    if (!s.ok || !s.mutated) continue;
    if (s.toolName === "add_room" || s.toolName === "add_rooms_batch") { added = true; continue; }
    if (s.toolName !== "modify_room") continue;
    const patch = (s.args as { patch?: unknown } | null | undefined)?.patch;
    if (typeof patch !== "object" || patch === null) continue;
    if (GEOMETRY_KEYS.some((k) => k in patch)) { moved = true; continue; }
    const openings = (patch as { openings?: unknown }).openings;
    if (!Array.isArray(openings)) continue;
    const args = s.args as { floorLevel?: unknown; id?: unknown };
    const before = i > 0 ? openingCount(steps[i - 1]!, args.floorLevel, args.id) : 0;
    if (openings.length > before) added = true;
  }
  return { moved, added };
}

function openingCount(step: TraceStep, floorLevel: unknown, id: unknown): number {
  const floor = step.buildingSnapshot?.floors.find((f) => f.level === floorLevel);
  return floor?.rooms.find((r) => r.id === id)?.openings?.length ?? 0;
}

/** Merge newly seen progress into what is already known. Returns the same object when nothing changed. */
export function mergeGuideProgress(prev: GuideProgress, next: Partial<GuideProgress>): GuideProgress {
  const merged = { moved: prev.moved || !!next.moved, added: prev.added || !!next.added, code: prev.code || !!next.code };
  return merged.moved === prev.moved && merged.added === prev.added && merged.code === prev.code ? prev : merged;
}

/** The step the guide is asking for now: the first one not done yet, or "done". */
export function currentGuideStep(p: GuideProgress): 1 | 2 | 3 | "done" {
  return !p.moved ? 1 : !p.added ? 2 : !p.code ? 3 : "done";
}
