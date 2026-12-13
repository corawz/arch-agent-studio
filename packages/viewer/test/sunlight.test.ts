// Phase 2.9: the sun for an hour of the day (pure numbers behind the 3D sunlight slider).
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SUN_SLIDER_HOUR, SUN_HOUR_MAX, SUN_HOUR_MIN, SUN_HOUR_STEP, computeSunState, formatSunHour,
} from "../src/model/sunlight.js";

const hours: number[] = [];
for (let h = SUN_HOUR_MIN; h <= SUN_HOUR_MAX + 1e-9; h += SUN_HOUR_STEP) hours.push(h);

describe("computeSunState", () => {
  it("keeps the documented slider range", () => {
    expect([SUN_HOUR_MIN, SUN_HOUR_MAX, SUN_HOUR_STEP, DEFAULT_SUN_SLIDER_HOUR]).toEqual([7, 18, 0.5, 10.5]);
    expect(hours).toHaveLength(23);
  });

  it("07:00 is low in the east and warm gold", () => {
    const s = computeSunState(7);
    expect(s.dir[0]).toBeGreaterThan(0.8);
    expect(s.sunColor).toBe(0xffc482);
    expect(s.sunIntensity).toBeCloseTo(1.65, 6);
    expect(s.hemiIntensity).toBeCloseTo(0.78, 6);
  });

  it("12:30 is the highest point, due south and warm white", () => {
    const s = computeSunState(12.5);
    expect(Math.abs(s.dir[0])).toBeLessThan(1e-9);
    expect(s.sunColor).toBe(0xfff5e4);
    expect(s.sunIntensity).toBeCloseTo(2.25, 6);
    expect(s.hemiIntensity).toBeCloseTo(1.02, 6);
    for (const h of hours) expect(computeSunState(h).dir[1]).toBeLessThanOrEqual(s.dir[1] + 1e-12);
  });

  it("18:00 is low in the west and warm gold again", () => {
    const s = computeSunState(18);
    expect(s.dir[0]).toBeLessThan(-0.8);
    expect(s.sunColor).toBe(0xffc482);
    expect(s.sunIntensity).toBeCloseTo(1.65, 6);
  });

  it("every step is a unit vector, clear of the horizon, leaning south, inside the light ranges", () => {
    let prevX = Infinity;
    for (const h of hours) {
      const s = computeSunState(h);
      expect(Math.hypot(...s.dir), `|dir| at ${h}`).toBeCloseTo(1, 9);
      expect(s.dir[1], `dy at ${h}`).toBeGreaterThanOrEqual(0.3);
      expect(s.dir[2], `dz at ${h}`).toBeGreaterThan(0.25);
      expect(s.dir[0], `east to west at ${h}`).toBeLessThan(prevX); // the sun only ever moves west
      prevX = s.dir[0];
      expect(s.sunIntensity).toBeGreaterThanOrEqual(1.65 - 1e-9);
      expect(s.sunIntensity).toBeLessThanOrEqual(2.25 + 1e-9);
      expect(s.hemiIntensity).toBeGreaterThanOrEqual(0.78 - 1e-9);
      expect(s.hemiIntensity).toBeLessThanOrEqual(1.02 + 1e-9);
      expect(s.sunColor).toBeGreaterThanOrEqual(0xffc482);
      expect(s.sunColor).toBeLessThanOrEqual(0xfff5e4);
    }
  });

  it("morning and afternoon mirror each other", () => {
    const am = computeSunState(9), pm = computeSunState(16);
    expect(am.dir[0]).toBeCloseTo(-pm.dir[0], 9);
    expect(am.dir[1]).toBeCloseTo(pm.dir[1], 9);
    expect(am.sunColor).toBe(pm.sunColor);
  });

  it("clamps hours outside the range and survives a non-number", () => {
    expect(computeSunState(3)).toEqual(computeSunState(7));
    expect(computeSunState(23)).toEqual(computeSunState(18));
    expect(computeSunState(3).hour).toBe(7);
    expect(computeSunState(Number.NaN).hour).toBe(DEFAULT_SUN_SLIDER_HOUR);
    expect(computeSunState(Infinity).hour).toBe(18);
    expect(computeSunState(-Infinity).hour).toBe(7);
  });
});

describe("formatSunHour", () => {
  it("formats whole and half hours", () => {
    expect(formatSunHour(7)).toBe("07:00");
    expect(formatSunHour(14.5)).toBe("14:30");
    expect(formatSunHour(10.5)).toBe("10:30");
    expect(formatSunHour(18)).toBe("18:00");
  });
  it("clamps like the slider", () => {
    expect(formatSunHour(2)).toBe("07:00");
    expect(formatSunHour(99)).toBe("18:00");
  });
});
