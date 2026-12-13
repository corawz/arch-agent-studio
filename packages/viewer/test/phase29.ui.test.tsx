// @vitest-environment happy-dom
// Phase 2.9: the sunlight slider on the 3D view (off by default) and the blueprint SVG export buttons.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { App } from "../src/app/App.js";
import type { ReplayEntry, ReplayLoader } from "../src/app/sources.js";
import type { ViewFactory, ViewLike } from "../src/components/Viewport.js";
import { LOCALES, MESSAGES, type Messages } from "../src/i18n/messages.js";
import { escapeXml } from "../src/model/blueprintExport.js";
import { createTemplateSession } from "../src/model/sandbox.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHIPPED = path.join(HERE, "../replay-public/replays");
const shipped: ReplayLoader = {
  catalog: async () => (JSON.parse(readFileSync(path.join(SHIPPED, "index.json"), "utf8")) as { replays: ReplayEntry[] }).replays,
  load: async (e) => JSON.parse(readFileSync(path.join(SHIPPED, e.file), "utf8")),
};

async function openApp(opts: { lang?: string; sandbox?: boolean; withSun?: boolean } = {}) {
  if (opts.lang) window.history.replaceState(null, "", `/?lang=${opts.lang}`);
  const sunCalls: (number | null)[] = [];
  const createView: ViewFactory = () => {
    const v: ViewLike = {
      setModel: () => {}, setSelected: () => {}, setStyle: () => {}, setAriaLabel: () => {}, resetCamera: () => {}, focus: () => {}, dispose: () => {}, setEditMode: () => {},
      ...(opts.withSun === false ? {} : { setSunHour: (h: number | null) => { sunCalls.push(h); } }),
    };
    return v;
  };
  render(<App mode="replay" replayLoader={shipped} createView={createView} />);
  await waitFor(() => expect(screen.getByTestId("step-counter").textContent).toBe("9 / 9"), { timeout: 5000 });
  // The watch demo opens with its intro film: the sunlight button is hidden until the film is over.
  // Wait for the film to start before looking: it begins a moment after the model arrives.
  await waitFor(() => expect(screen.getByTestId("cutscene-skip")).toBeTruthy(), { timeout: 5000 });
  const duringIntro = { layer: !!screen.queryByTestId("cutscene-layer"), toggle: !!screen.queryByTestId("sun-toggle") };
  if (opts.sandbox) fireEvent.click(screen.getByTestId("mode-btn-sandbox"));
  else fireEvent.click(screen.getByTestId("cutscene-skip"));
  await waitFor(() => expect(screen.getByTestId("sun-toggle")).toBeTruthy(), { timeout: 5000 });
  return { sunCalls, duringIntro };
}

const slide = (hour: number) => fireEvent.change(screen.getByTestId("sun-slider"), { target: { value: String(hour) } });

function captureDownloads() {
  const blobs: Blob[] = [];
  const names: string[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((b) => { blobs.push(b as Blob); return "blob:test"; });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
  return { blobs, names };
}

describe("sunlight slider", () => {
  it("is collapsed by default and leaves the lighting alone", async () => {
    const { sunCalls, duringIntro } = await openApp();
    expect(duringIntro).toEqual({ layer: true, toggle: false }); // hidden while the intro film plays
    const toggle = screen.getByTestId("sun-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("data-sun")).toBe("default");
    expect(screen.queryByTestId("sun-panel")).toBeNull();
    // Nothing but "default" ever reaches the 3D view until the panel is opened.
    expect(sunCalls.every((h) => h === null)).toBe(true);
  });

  it("opens at 10:30, follows the slider and resets to the default lighting (watch demo)", async () => {
    const { sunCalls } = await openApp();
    fireEvent.click(screen.getByTestId("sun-toggle"));
    expect(screen.getByTestId("sun-panel")).toBeTruthy();
    expect(screen.getByTestId("sun-toggle").getAttribute("aria-pressed")).toBe("true");
    const slider = screen.getByTestId("sun-slider") as HTMLInputElement;
    expect([slider.type, slider.min, slider.max, slider.step, slider.value]).toEqual(["range", "7", "18", "0.5", "10.5"]);
    expect(screen.getByTestId("sun-time").textContent).toBe("10:30");
    expect(sunCalls.at(-1)).toBe(10.5);

    slide(16.5);
    expect(screen.getByTestId("sun-time").textContent).toBe("16:30");
    expect(sunCalls.at(-1)).toBe(16.5);
    slide(7);
    expect(screen.getByTestId("sun-time").textContent).toBe("07:00");
    expect(sunCalls.at(-1)).toBe(7);

    const reset = screen.getByTestId("sun-reset") as HTMLButtonElement;
    expect(reset.disabled).toBe(false);
    fireEvent.click(reset);
    expect(sunCalls.at(-1)).toBeNull();
    expect(screen.getByTestId("sun-time").textContent).toBe(MESSAGES.en.sunDefault);
    expect((screen.getByTestId("sun-reset") as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("sun-slider")); // focus stays in the panel
    expect(screen.getByTestId("sun-toggle").getAttribute("data-sun")).toBe("default");
    // The slider still works after a reset.
    slide(12);
    expect(sunCalls.at(-1)).toBe(12);
    expect(screen.getByTestId("sun-time").textContent).toBe("12:00");
  });

  it("closing the panel keeps the chosen hour; reopening does not move it", async () => {
    const { sunCalls } = await openApp();
    fireEvent.click(screen.getByTestId("sun-toggle"));
    slide(15);
    fireEvent.click(screen.getByTestId("sun-toggle"));
    expect(screen.queryByTestId("sun-panel")).toBeNull();
    expect(sunCalls.at(-1)).toBe(15);
    expect(screen.getByTestId("sun-toggle").getAttribute("data-sun")).toBe("15:00");
    expect(screen.getByTestId("sun-toggle").className).toContain("is-sun-on");
    fireEvent.click(screen.getByTestId("sun-toggle"));
    expect(screen.getByTestId("sun-time").textContent).toBe("15:00");
    expect(sunCalls.at(-1)).toBe(15);
  });

  it("works in free build too, and the hour survives edits and the switch between modes", async () => {
    const { sunCalls } = await openApp({ sandbox: true });
    fireEvent.click(screen.getByTestId("sun-toggle"));
    slide(8.5);
    expect(sunCalls.at(-1)).toBe(8.5);
    expect(screen.getByTestId("sun-time").textContent).toBe("08:30");
    fireEvent.click(screen.getByTestId("xray-toggle"));
    expect(screen.getByTestId("sun-time").textContent).toBe("08:30");
    fireEvent.click(screen.getByTestId("mode-btn-replay"));
    expect(screen.getByTestId("sun-time").textContent).toBe("08:30");
    expect(sunCalls.at(-1)).toBe(8.5);
  });

  it("a view without sunlight support is simply left alone", async () => {
    await openApp({ withSun: false });
    fireEvent.click(screen.getByTestId("sun-toggle"));
    slide(9);
    expect(screen.getByTestId("sun-time").textContent).toBe("09:00");
  });

  it.each(LOCALES)("%s: the panel is labelled in that language", async (locale) => {
    await openApp({ lang: locale });
    const t = MESSAGES[locale];
    fireEvent.click(screen.getByTestId("sun-toggle"));
    expect(screen.getByTestId("sun-toggle").textContent).toContain(t.sunLabel);
    expect(screen.getByTestId("sun-toggle").getAttribute("title")).toBe(t.sunToggleTitle);
    expect(screen.getByTestId("sun-toggle").getAttribute("aria-label")).toBe(`${t.sunToggleTitle} (10:30)`);
    expect(screen.getByTestId("sun-panel").getAttribute("aria-label")).toBe(t.sunPanelAria);
    expect(screen.getByTestId("sun-slider").getAttribute("aria-label")).toBe(t.sunSliderAria);
    expect(screen.getByTestId("sun-reset").textContent).toBe(t.sunReset);
  });
});

describe("blueprint SVG export", () => {
  it("the 2D More panel downloads the floor on screen", async () => {
    await openApp({ sandbox: true });
    const { blobs, names } = captureDownloads();
    fireEvent.click(screen.getByTestId("plan-more-toggle"));
    fireEvent.click(screen.getByTestId("plan-export-svg"));
    expect(names).toEqual(["corner-caf-sandbox-f1-blueprint.svg"]);
    expect(blobs[0]!.type).toBe("image/svg+xml;charset=utf-8");
    const svg = await blobs[0]!.text();
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg.trimEnd().endsWith("</svg>")).toBe(true);
    const cafe = createTemplateSession("cafe").building!;
    for (const r of cafe.floors[0]!.rooms) expect(svg).toContain(`>${escapeXml(r.name)}<`);
    for (const r of cafe.floors[1]!.rooms) if (!cafe.floors[0]!.rooms.some((x) => x.name === r.name)) expect(svg).not.toContain(`>${escapeXml(r.name)}<`);
    expect(screen.queryByTestId("plan-more-menu")).toBeNull(); // the panel closes after the download
  });

  it("the Build panel downloads the same sheet, and follows the floor on the plan", async () => {
    await openApp({ sandbox: true });
    const { blobs, names } = captureDownloads();
    fireEvent.click(screen.getByTestId("sandbox-export-svg"));
    fireEvent.click(screen.getByTestId("plan-more-toggle"));
    fireEvent.click(screen.getByTestId("plan-export-svg"));
    expect(names).toHaveLength(2);
    expect(await blobs[0]!.text()).toBe(await blobs[1]!.text());

    const cafe = createTemplateSession("cafe").building!;
    fireEvent.change(screen.getByTestId("plan-floor"), { target: { value: String(cafe.floors[1]!.level) } });
    fireEvent.click(screen.getByTestId("sandbox-export-svg"));
    expect(names[2]).toBe("corner-caf-sandbox-f2-blueprint.svg");
    const svg = await blobs[2]!.text();
    for (const r of cafe.floors[1]!.rooms) expect(svg).toContain(`>${escapeXml(r.name)}<`);
  });

  it("the sheet is in the language on screen", async () => {
    await openApp({ sandbox: true, lang: "zh-CN" });
    const { blobs } = captureDownloads();
    fireEvent.click(screen.getByTestId("sandbox-export-svg"));
    const svg = await blobs[0]!.text();
    const t = MESSAGES["zh-CN"];
    expect(svg).toContain(t.blueprint.sheetTitle);
    expect(svg).toContain(t.modelNames.buildings["Corner Café Sandbox"]!);
    for (const r of createTemplateSession("cafe").building!.floors[0]!.rooms) expect(svg).toContain(`>${escapeXml(t.modelNames.rooms[r.name] ?? r.name)}<`);
  });

  it("the blank template exports a valid empty sheet", async () => {
    await openApp({ sandbox: true });
    const { blobs } = captureDownloads();
    fireEvent.change(screen.getByTestId("sandbox-template-select"), { target: { value: "blank" } });
    fireEvent.click(screen.getByTestId("sandbox-export-svg"));
    const svg = await blobs[0]!.text();
    expect(svg).toContain("Rooms: 0");
    expect(svg.trimEnd().endsWith("</svg>")).toBe(true);
  });
});

describe("strings and red lines", () => {
  const KEYS = ["exportSvgBtn", "exportSvgTitle", "planExportSvg", "sunLabel", "sunToggleTitle", "sunPanelAria", "sunPanelTitle", "sunSliderAria", "sunDefault", "sunReset", "sunResetTitle", "sunEast", "sunWest"] as const satisfies readonly (keyof Messages)[];
  it("every new string exists in all four languages", () => {
    for (const locale of LOCALES) {
      for (const k of KEYS) expect(MESSAGES[locale][k].length, `${locale}.${k}`).toBeGreaterThan(0);
      for (const v of Object.values(MESSAGES[locale].blueprint)) expect(v.length).toBeGreaterThan(0);
    }
    for (const k of ["exportSvgBtn", "sunReset", "sunDefault", "sunPanelTitle"] as const) {
      expect(new Set(LOCALES.map((l) => MESSAGES[l][k])).size, k).toBe(4);
    }
  });

  it("the new code never touches localStorage or sessionStorage", () => {
    for (const f of ["src/model/sunlight.ts", "src/model/blueprintExport.ts", "src/components/Viewport.tsx", "src/components/FloorPlan2D.tsx", "src/components/SandboxPanel.tsx", "src/three/SceneView.ts", "src/i18n/localizeModel.ts"]) {
      expect(readFileSync(path.join(HERE, "..", f), "utf8"), f).not.toMatch(/localStorage|sessionStorage/);
    }
  });

  it("using both features writes nothing to storage", async () => {
    await openApp({ sandbox: true });
    captureDownloads();
    const before = JSON.stringify({ ...window.localStorage });
    fireEvent.click(screen.getByTestId("sun-toggle"));
    slide(17);
    fireEvent.click(screen.getByTestId("sandbox-export-svg"));
    expect(JSON.stringify({ ...window.localStorage })).toBe(before);
    expect(window.sessionStorage.length).toBe(0);
  });
});
