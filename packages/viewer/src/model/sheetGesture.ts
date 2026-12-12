/**
 * Swipe gestures of the phone bottom sheet (Phase 2.6): pure decisions, no DOM.
 *
 * The sheet's header (handle, mode switch, transport, tabs) closes the sheet on a swipe down and opens
 * it on a swipe up. The sheet's scrolling body closes it on a swipe down only when its content was at
 * the very top when the finger landed; otherwise the finger scrolls the content, as always.
 */

/** A swipe shorter than this (pixels, vertical) is a tap or a wobble. */
export const SHEET_SWIPE_MIN = 36;
/** The swipe must be this many times more vertical than horizontal. */
export const SHEET_SWIPE_SLOPE = 1.25;
/** The body counts as "at the top" up to this scroll offset. */
export const SHEET_SCROLL_TOP_SLACK = 1;

export type SheetZone = "header" | "body";

export interface SheetGestureStart {
  zone: SheetZone;
  sheetOpen: boolean;
  /** scrollTop of the sheet body when the finger landed. */
  scrollTop: number;
  /** The finger landed in a control that owns its own drags (a slider, a select, a text field). */
  exempt: boolean;
  x: number;
  y: number;
}

export interface SheetGesture { zone: SheetZone; sheetOpen: boolean; x: number; y: number }

export type SheetAction = "close" | "open" | null;

/** Controls whose own drag/scroll must never move the sheet. */
export function isSheetExemptTarget(target: unknown): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null;
  return !!el && typeof el.closest === "function" && !!el.closest("input, select, textarea");
}

/** Start tracking a press, or null when this press can never become a sheet gesture. */
export function beginSheetGesture(start: SheetGestureStart): SheetGesture | null {
  if (start.exempt) return null;
  if (start.zone === "body") {
    // A closed sheet has no visible body; an already scrolled body scrolls.
    if (!start.sheetOpen || start.scrollTop > SHEET_SCROLL_TOP_SLACK) return null;
  }
  return { zone: start.zone, sheetOpen: start.sheetOpen, x: start.x, y: start.y };
}

/** What the finished press means for the sheet. Below the threshold it means nothing (a click stays a click). */
export function resolveSheetGesture(gesture: SheetGesture | null, end: { x: number; y: number }): SheetAction {
  if (!gesture) return null;
  const dx = end.x - gesture.x, dy = end.y - gesture.y;
  const steep = Math.abs(dy) > Math.abs(dx) * SHEET_SWIPE_SLOPE;
  if (gesture.sheetOpen && dy >= SHEET_SWIPE_MIN && steep) return "close";
  if (!gesture.sheetOpen && gesture.zone === "header" && dy <= -SHEET_SWIPE_MIN && steep) return "open";
  return null;
}
