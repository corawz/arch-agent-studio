/**
 * Sunlight study (Phase 2.9): where the sun stands, how warm and how strong it is, for an hour of the day.
 *
 * Pure numbers, no Three.js: the 3D view turns the result into its directional light.
 * Axes follow the 3D scene: +X east, -X west, +Z south, -Z north, +Y up.
 * This is a presentation aid for a northern-hemisphere site, not an astronomical model: the arc runs
 * east -> south -> west and is kept high enough that shadows never stretch without end.
 */

export const SUN_HOUR_MIN = 7;
export const SUN_HOUR_MAX = 18;
export const SUN_HOUR_STEP = 0.5;
/** Where the slider starts when the sunlight study is switched on. */
export const DEFAULT_SUN_SLIDER_HOUR = 10.5;

export interface SunLightState {
  /** The hour actually used (clamped to the slider range). */
  hour: number;
  /** Unit vector from the building towards the sun. */
  dir: [number, number, number];
  /** Sun colour as 0xRRGGBB. */
  sunColor: number;
  sunIntensity: number;
  hemiIntensity: number;
}

const WARM_GOLD = 0xffc482;
const WARM_WHITE = 0xfff5e4;
const SUN_INTENSITY_LOW = 1.65;
const SUN_INTENSITY_HIGH = 2.25;
const HEMI_INTENSITY_LOW = 0.78;
const HEMI_INTENSITY_HIGH = 1.02;

function clampHour(hour: number): number {
  if (Number.isNaN(hour)) return DEFAULT_SUN_SLIDER_HOUR;
  return Math.min(SUN_HOUR_MAX, Math.max(SUN_HOUR_MIN, hour));
}

const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;

function lerpColor(a: number, b: number, k: number): number {
  const ch = (shift: number) => Math.round(lerp((a >> shift) & 0xff, (b >> shift) & 0xff, k));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** The sun for an hour between 07:00 and 18:00 (values outside are clamped). */
export function computeSunState(hour: number): SunLightState {
  const h = clampHour(hour);
  const t = (h - SUN_HOUR_MIN) / (SUN_HOUR_MAX - SUN_HOUR_MIN); // 0 morning (east) .. 1 evening (west)
  const height = Math.sin(Math.PI * t); // 0 at both ends, 1 at midday
  // East at dawn, west at dusk; always clear of the horizon and always leaning south.
  const x = Math.cos(Math.PI * t);
  const y = 0.42 + 0.9 * height;
  const z = 0.38 + 0.4 * height;
  const len = Math.hypot(x, y, z);
  return {
    hour: h,
    dir: [x / len + 0, y / len, z / len],
    sunColor: lerpColor(WARM_GOLD, WARM_WHITE, height),
    sunIntensity: lerp(SUN_INTENSITY_LOW, SUN_INTENSITY_HIGH, height),
    hemiIntensity: lerp(HEMI_INTENSITY_LOW, HEMI_INTENSITY_HIGH, height),
  };
}

/** `7 -> "07:00"`, `14.5 -> "14:30"`. */
export function formatSunHour(hour: number): string {
  const totalMinutes = Math.round(clampHour(hour) * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}
