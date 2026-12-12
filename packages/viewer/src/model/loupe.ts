/**
 * Touch loupe of the 2D plan (Phase 2.6): where the round magnifier sits and what it shows.
 *
 * Pure geometry in canvas pixels, no DOM. A finger hides the very spot it is aiming at, so while a
 * finger drags on the plan a magnifier floats next to it, never under it and never outside the canvas.
 */

/** How much the loupe magnifies the plan. */
export const LOUPE_ZOOM = 2.2;
export const LOUPE_RADIUS = 54;
/** On very narrow canvases the loupe is a little smaller. */
export const LOUPE_RADIUS_NARROW = 48;
export const LOUPE_NARROW_WIDTH = 360;
/** Gap between the fingertip and the rim of the loupe when it sits above (or below) the finger. */
export const LOUPE_OFFSET_Y = 38;
/** The loupe stays this far inside the canvas edge. */
export const LOUPE_MARGIN = 8;
/** When the loupe sits beside the finger, its rim stays at least this far from the fingertip. */
export const LOUPE_SIDE_CLEARANCE = 24;

export interface LoupeLayoutParams {
  canvas: { width: number; height: number };
  /** The fingertip, in canvas pixels. */
  finger: { px: number; py: number };
  radius?: number;
  offsetY?: number;
  margin?: number;
}

export type LoupePlacement = "above" | "left" | "right" | "below";

export interface LoupeLayout {
  /** Centre of the loupe, in canvas pixels. */
  cx: number;
  cy: number;
  radius: number;
  placement: LoupePlacement;
}

export function loupeRadiusFor(canvasWidth: number): number {
  return canvasWidth < LOUPE_NARROW_WIDTH ? LOUPE_RADIUS_NARROW : LOUPE_RADIUS;
}

const clamp = (v: number, lo: number, hi: number) => (hi < lo ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));

/**
 * Where the loupe goes for this fingertip:
 * 1. straight above the finger;
 * 2. no room above: up and to the side that has more canvas left, clear of the finger;
 * 3. no room beside either: below the finger;
 * and in every case clamped into the canvas.
 */
export function computeLoupeLayout(params: LoupeLayoutParams): LoupeLayout {
  const { canvas, finger } = params;
  const radius = params.radius ?? loupeRadiusFor(canvas.width);
  const offsetY = params.offsetY ?? LOUPE_OFFSET_Y;
  const margin = params.margin ?? LOUPE_MARGIN;
  const minX = radius + margin, maxX = canvas.width - radius - margin;
  const minY = radius + margin, maxY = canvas.height - radius - margin;
  const done = (cx: number, cy: number, placement: LoupePlacement): LoupeLayout => ({
    cx: clamp(cx, minX, maxX), cy: clamp(cy, minY, maxY), radius, placement,
  });

  const above = finger.py - radius - offsetY;
  if (above >= minY) return done(finger.px, above, "above");

  // Beside the finger, as high as the canvas allows. The centre must stay a full radius plus the
  // clearance away from the fingertip, or the finger would cover part of the glass.
  const reach = radius + LOUPE_SIDE_CLEARANCE;
  const cy = clamp(above, minY, maxY);
  const dy = Math.abs(finger.py - cy);
  const dx = dy >= reach ? 0 : Math.sqrt(reach * reach - dy * dy);
  const leftCx = finger.px - dx, rightCx = finger.px + dx;
  const leftFits = leftCx >= minX, rightFits = rightCx <= maxX;
  const preferRight = canvas.width - finger.px >= finger.px;
  if (leftFits || rightFits) {
    const right = leftFits && rightFits ? preferRight : rightFits;
    return done(right ? rightCx : leftCx, cy, right ? "right" : "left");
  }

  return done(finger.px, finger.py + radius + offsetY, "below");
}

export interface LoupeViewBox { x: number; y: number; width: number; height: number }

/**
 * The part of the canvas (in canvas pixels) a loupe of `size` pixels across shows when it magnifies
 * `zoomFactor` times around `focus`: an SVG with this viewBox draws the plan enlarged, focus in the centre.
 */
export function computeLoupeViewBox(focus: { px: number; py: number }, size: number, zoomFactor: number = LOUPE_ZOOM): LoupeViewBox {
  const zoom = zoomFactor > 0 ? zoomFactor : 1;
  const span = size / zoom;
  return { x: focus.px - span / 2, y: focus.py - span / 2, width: span, height: span };
}
