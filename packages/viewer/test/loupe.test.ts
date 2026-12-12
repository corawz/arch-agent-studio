import { describe, expect, it } from "vitest";
import {
  LOUPE_MARGIN, LOUPE_OFFSET_Y, LOUPE_RADIUS, LOUPE_RADIUS_NARROW, LOUPE_SIDE_CLEARANCE, LOUPE_ZOOM,
  computeLoupeLayout, computeLoupeViewBox, loupeRadiusFor,
} from "../src/model/loupe.js";

const canvas = { width: 390, height: 500 };
const inside = (l: { cx: number; cy: number; radius: number }, c = canvas, m = LOUPE_MARGIN) => {
  expect(l.cx).toBeGreaterThanOrEqual(l.radius + m);
  expect(l.cx).toBeLessThanOrEqual(c.width - l.radius - m);
  expect(l.cy).toBeGreaterThanOrEqual(l.radius + m);
  expect(l.cy).toBeLessThanOrEqual(c.height - l.radius - m);
};

describe("loupe layout", () => {
  it("uses a smaller loupe on a narrow canvas", () => {
    expect(loupeRadiusFor(390)).toBe(LOUPE_RADIUS);
    expect(loupeRadiusFor(360)).toBe(LOUPE_RADIUS);
    expect(loupeRadiusFor(320)).toBe(LOUPE_RADIUS_NARROW);
    expect(LOUPE_ZOOM).toBe(2.2);
  });

  it("sits straight above the finger when there is room", () => {
    const l = computeLoupeLayout({ canvas, finger: { px: 200, py: 300 } });
    expect(l).toEqual({ cx: 200, cy: 300 - LOUPE_RADIUS - LOUPE_OFFSET_Y, radius: LOUPE_RADIUS, placement: "above" });
    inside(l);
  });

  it("above, but pulled in from the side edges", () => {
    const left = computeLoupeLayout({ canvas, finger: { px: 5, py: 300 } });
    expect(left.placement).toBe("above");
    expect(left.cx).toBe(LOUPE_RADIUS + LOUPE_MARGIN);
    const right = computeLoupeLayout({ canvas, finger: { px: 388, py: 300 } });
    expect(right.cx).toBe(canvas.width - LOUPE_RADIUS - LOUPE_MARGIN);
    inside(left); inside(right);
  });

  it("near the top edge it moves beside the finger, to the side with more room, clear of the fingertip", () => {
    const a = computeLoupeLayout({ canvas, finger: { px: 100, py: 30 } });
    expect(a.placement).toBe("right");
    const b = computeLoupeLayout({ canvas, finger: { px: 300, py: 30 } });
    expect(b.placement).toBe("left");
    for (const [l, f] of [[a, { px: 100, py: 30 }], [b, { px: 300, py: 30 }]] as const) {
      inside(l);
      expect(Math.hypot(l.cx - f.px, l.cy - f.py)).toBeGreaterThanOrEqual(LOUPE_RADIUS + LOUPE_SIDE_CLEARANCE - 1e-6);
    }
  });

  it("takes the only side that fits", () => {
    const l = computeLoupeLayout({ canvas: { width: 320, height: 400 }, finger: { px: 250, py: 20 } });
    expect(l.placement).toBe("left");
    inside(l, { width: 320, height: 400 });
  });

  it("falls back below the finger when neither side fits, still inside the canvas", () => {
    const tiny = { width: 130, height: 400 };
    const l = computeLoupeLayout({ canvas: tiny, finger: { px: 65, py: 20 } });
    expect(l.placement).toBe("below");
    expect(l.cy).toBe(20 + l.radius + LOUPE_OFFSET_Y);
    inside(l, tiny);
  });

  it("never leaves the canvas, wherever the finger is", () => {
    for (const c of [{ width: 320, height: 300 }, { width: 390, height: 520 }, { width: 640, height: 480 }]) {
      for (let x = -20; x <= c.width + 20; x += 23) for (let y = -20; y <= c.height + 20; y += 19) {
        const l = computeLoupeLayout({ canvas: c, finger: { px: x, py: y } });
        inside(l, c);
      }
    }
  });

  it("honours explicit radius, offset and margin", () => {
    const l = computeLoupeLayout({ canvas, finger: { px: 200, py: 300 }, radius: 40, offsetY: 10, margin: 0 });
    expect(l).toEqual({ cx: 200, cy: 250, radius: 40, placement: "above" });
  });
});

describe("loupe view box", () => {
  it("is centred on the focus and shows size / zoom pixels", () => {
    const b = computeLoupeViewBox({ px: 100, py: 60 }, 110, 2.2);
    expect(b.width).toBeCloseTo(50);
    expect(b.height).toBeCloseTo(50);
    expect(b.x).toBeCloseTo(75);
    expect(b.y).toBeCloseTo(35);
  });
  it("defaults to the loupe zoom and survives a bad zoom", () => {
    expect(computeLoupeViewBox({ px: 0, py: 0 }, 108).width).toBeCloseTo(108 / LOUPE_ZOOM);
    expect(computeLoupeViewBox({ px: 10, py: 10 }, 100, 0)).toEqual({ x: -40, y: -40, width: 100, height: 100 });
  });
});
