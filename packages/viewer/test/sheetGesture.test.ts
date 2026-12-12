// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { beginSheetGesture, isSheetExemptTarget, resolveSheetGesture, type SheetGestureStart } from "../src/model/sheetGesture.js";

const start = (o: Partial<SheetGestureStart> = {}): SheetGestureStart => ({ zone: "header", sheetOpen: true, scrollTop: 0, exempt: false, x: 100, y: 400, ...o });
const swipe = (s: SheetGestureStart, dx: number, dy: number) => resolveSheetGesture(beginSheetGesture(s), { x: s.x + dx, y: s.y + dy });

describe("sheet gesture", () => {
  it("header: a swipe down closes an open sheet", () => {
    expect(swipe(start(), 0, 60)).toBe("close");
    expect(swipe(start(), 10, 36)).toBe("close");
  });
  it("header: a swipe up opens a closed sheet, and only then", () => {
    expect(swipe(start({ sheetOpen: false }), 0, -50)).toBe("open");
    expect(swipe(start({ sheetOpen: false }), 0, 50)).toBeNull();
    expect(swipe(start({ sheetOpen: true }), 0, -50)).toBeNull();
  });
  it("short or sideways moves do nothing, so taps and tab scrolling still work", () => {
    expect(swipe(start(), 0, 35)).toBeNull();
    expect(swipe(start(), 2, 3)).toBeNull();
    expect(swipe(start(), 40, 40)).toBeNull(); // not steep enough
    expect(swipe(start(), 120, 37)).toBeNull();
    expect(swipe(start({ sheetOpen: false }), -60, -40)).toBeNull();
  });
  it("body: closes only when the content was at the top", () => {
    expect(swipe(start({ zone: "body", scrollTop: 0 }), 0, 80)).toBe("close");
    expect(swipe(start({ zone: "body", scrollTop: 1 }), 0, 80)).toBe("close");
    expect(swipe(start({ zone: "body", scrollTop: 2 }), 0, 80)).toBeNull();
    expect(swipe(start({ zone: "body", scrollTop: 240 }), 0, 200)).toBeNull();
  });
  it("body: never opens a closed sheet and ignores swipes up", () => {
    expect(beginSheetGesture(start({ zone: "body", sheetOpen: false }))).toBeNull();
    expect(swipe(start({ zone: "body" }), 0, -80)).toBeNull();
  });
  it("sliders, selects and text fields are exempt", () => {
    expect(beginSheetGesture(start({ exempt: true }))).toBeNull();
    expect(swipe(start({ exempt: true }), 0, 90)).toBeNull();
    const input = document.createElement("input"); input.type = "range";
    const label = document.createElement("label"); const span = document.createElement("span"); label.append(span);
    const sel = document.createElement("select"); const opt = document.createElement("option"); sel.append(opt);
    expect(isSheetExemptTarget(input)).toBe(true);
    expect(isSheetExemptTarget(opt)).toBe(true);
    expect(isSheetExemptTarget(document.createElement("textarea"))).toBe(true);
    expect(isSheetExemptTarget(span)).toBe(false);
    expect(isSheetExemptTarget(document.createElement("button"))).toBe(false);
    expect(isSheetExemptTarget(null)).toBe(false);
  });
  it("no gesture, no action", () => {
    expect(resolveSheetGesture(null, { x: 0, y: 500 })).toBeNull();
  });
});
