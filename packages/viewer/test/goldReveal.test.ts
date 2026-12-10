// @vitest-environment happy-dom
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as THREE from "three";
import { I18nProvider } from "../src/i18n/context.js";
import { Viewport, type ViewFactory, type ViewLike } from "../src/components/Viewport.js";
import type { RoomBox, SceneModel } from "../src/model/sceneModel.js";
import {
  applySeedsToUniforms,
  computeRevealSeeds,
  createGoldRevealState,
  createGoldRevealUniforms,
  DEFAULT_GOLD_REVEAL_CONFIG,
  stepGoldRevealState,
  syncGoldRevealUniforms,
  withGoldReveal,
  type GoldRevealBounds,
  type GoldRevealMode,
} from "../src/three/goldReveal.js";
import { getShowcaseCutscene, SHOWCASE_CUTSCENES } from "../src/three/cutscenes.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function makeRoom(overrides: Partial<RoomBox> & { key: string; center: [number, number, number]; size: [number, number, number] }): RoomBox {
  const { key, center, size, ...rest } = overrides;
  return {
    key,
    roomId: key,
    name: key,
    type: "office",
    floorLevel: 0,
    floorName: "1F",
    x: center[0] - size[0] / 2,
    y: -(center[2] + size[2] / 2),
    width: size[0],
    depth: size[2],
    area: size[0] * size[2],
    center,
    size,
    color: [0.8, 0.8, 0.8],
    error: false,
    warning: false,
    degenerate: false,
    openings: [],
    ...rest,
  };
}

function makeModel(rooms: RoomBox[], width = 12, depth = 10): SceneModel {
  return {
    buildingName: "Test Villa",
    footprint: { width, depth },
    floors: [{ level: 0, name: "1F", elevation: 0, height: 3.2, roomCount: rooms.length, errorCount: 0, visible: true }],
    rooms,
    center: [width / 2, 2.5, -depth / 2],
    radius: Math.hypot(width, depth) / 2,
  };
}

describe("computeRevealSeeds", () => {
  it("extracts 1 primary roof ridge drop (delay 0) + 4 staggered secondary seeds for a single-floor building", () => {
    const model = makeModel([
      makeRoom({ key: "0/main", center: [6, 1.5, -5], size: [12, 3, 10] }),
    ]);
    const box: GoldRevealBounds = { minX: -3, maxX: 15, minY: -0.9, maxY: 5.4, minZ: -13, maxZ: 3 };
    const seeds = computeRevealSeeds(model, box, DEFAULT_GOLD_REVEAL_CONFIG);

    expect(seeds).toHaveLength(5);
    // Primary drop lands squarely on the highest roof ridge center at delay 0
    expect(seeds[0]![0]).toBeCloseTo(6, 3);
    expect(seeds[0]![1]).toBeCloseTo(5.4, 3);
    expect(seeds[0]![2]).toBeCloseTo(-5, 3);
    expect(seeds[0]![3]).toBe(0);

    // Secondary seeds are staggered and spatially spread out from primary
    for (let i = 1; i < 5; i++) {
      expect(seeds[i]![3]).toBeGreaterThan(seeds[i - 1]![3]);
      const dist = Math.hypot(seeds[i]![0] - seeds[0]![0], seeds[i]![2] - seeds[0]![2]);
      expect(dist).toBeGreaterThan(1.5);
    }
  });

  it("places primary seed on solid roof mass (not empty courtyard void) on a multi-floor L-wing building", () => {
    const model = makeModel(
      [
        // Ground floor L-shape + courtyard
        makeRoom({ key: "0/wing-a", floorLevel: 0, center: [3, 1.5, -5], size: [6, 3, 10] }),
        makeRoom({ key: "0/wing-b", floorLevel: 0, center: [10, 1.5, -2], size: [8, 3, 4] }),
        makeRoom({ key: "0/court", floorLevel: 0, type: "courtyard", center: [10, 1.5, -7], size: [8, 3, 6] }),
        // Upper floor L-shape (two wings whose combined bbox centroid falls near the courtyard notch)
        makeRoom({ key: "1/top-a", floorLevel: 1, center: [2, 4.7, -5], size: [4, 3, 10] }),
        makeRoom({ key: "1/top-b", floorLevel: 1, center: [9, 4.7, -1.5], size: [10, 3, 3] }),
      ],
      14,
      10,
    );
    const box: GoldRevealBounds = { minX: -3, maxX: 17, minY: -0.9, maxY: 7.8, minZ: -13, maxZ: 3 };
    const seeds = computeRevealSeeds(model, box);

    expect(seeds).toHaveLength(5);
    const [px, py, pz, delay] = seeds[0]!;
    expect(delay).toBe(0);
    expect(py).toBeCloseTo(7.8, 3);
    // Primary drop must be inside one of the actual top-floor rooms, NOT over the courtyard!
    const inTopA = px >= 0 && px <= 4 && pz >= -10 && pz <= 0;
    const inTopB = px >= 4 && px <= 14 && pz >= -3 && pz <= 0;
    expect(inTopA || inTopB).toBe(true);
    // At least one secondary seed should reach the other wing (x > 6 or lower wing)
    expect(seeds.slice(1).some((s) => s[0] > 6)).toBe(true);
  });

  it("handles flat parapet roofs cleanly (zero pitched rise)", () => {
    const model = makeModel([
      makeRoom({ key: "0/flat", center: [5, 1.6, -4], size: [10, 3.2, 8] }),
    ]);
    const box: GoldRevealBounds = { minX: -2, maxX: 12, minY: -0.9, maxY: 3.2, minZ: -10, maxZ: 2 };
    const seeds = computeRevealSeeds(model, box);

    expect(seeds).toHaveLength(5);
    expect(seeds[0]![1]).toBeCloseTo(3.2, 3);
    for (const s of seeds) {
      expect(s.every(Number.isFinite)).toBe(true);
    }
  });

  it("never throws on empty or non-finite bounds and always returns 5 finite entries", () => {
    const emptyModel = makeModel([], 0, 0);
    const emptyBox: GoldRevealBounds = {
      minX: Infinity,
      maxX: -Infinity,
      minY: Infinity,
      maxY: -Infinity,
      minZ: Infinity,
      maxZ: -Infinity,
    };
    const seeds = computeRevealSeeds(emptyModel, emptyBox);
    expect(seeds).toHaveLength(5);
    for (const s of seeds) {
      expect(s.every(Number.isFinite)).toBe(true);
    }

    // Also respects smaller seedCount by padding inactive slots
    const twoSeeds = computeRevealSeeds(
      makeModel([makeRoom({ key: "0/a", center: [4, 1.5, -4], size: [8, 3, 8] })]),
      { minX: 0, maxX: 8, minY: 0, maxY: 4, minZ: -8, maxZ: 0 },
      { seedCount: 2 },
    );
    expect(twoSeeds).toHaveLength(5);
    expect(twoSeeds[0]![3]).toBe(0);
    expect(twoSeeds[1]![3]).toBeGreaterThan(0);
    expect(twoSeeds[2]![3]).toBeGreaterThanOrEqual(9);
  });
});

describe("Gold reveal pure state machine", () => {
  it("progresses cleanly through dewdrop -> breathing roof pool -> texture arrival -> GLB advance -> smooth finish & fade", () => {
    let s = createGoldRevealState({ mode: "normal", startTimeMs: 1000 });
    expect(s.phase).toBe("dewdrop");
    expect(s.dewdropVisible).toBe(true);
    expect(s.revealProgress).toBe(0);

    // Mid-fall (140ms)
    s = stepGoldRevealState(s, { nowMs: 1140, loadProgress: 0.1, texturesReady: false, assetsReady: false });
    expect(s.phase).toBe("dewdrop");
    expect(s.dewdropVisible).toBe(true);
    expect(s.dewdropT).toBeCloseTo(0.5, 2);

    // Impact (290ms) -> enters flowing + spawns ripple
    s = stepGoldRevealState(s, { nowMs: 1290, loadProgress: 0.2, texturesReady: false, assetsReady: false });
    expect(s.phase).toBe("flowing");
    expect(s.dewdropVisible).toBe(false);
    expect(s.rippleT).toBe(0);

    // Textures still in flight at 600ms -> stays in gentle roof pool (<= 0.25)
    for (let t = 1320; t <= 1650; t += 30) {
      s = stepGoldRevealState(s, { nowMs: t, loadProgress: 0.25, texturesReady: false, assetsReady: false });
    }
    expect(s.phase).toBe("flowing");
    expect(s.revealProgress).toBeGreaterThan(0.05);
    expect(s.revealProgress).toBeLessThanOrEqual(0.25);

    // Stage 1 textures land, GLBs trickle in -> rivulets advance smoothly down facade
    const beforeTex = s.revealProgress;
    for (let t = 1680; t <= 2400; t += 30) {
      const lp = 0.35 + ((t - 1680) / 720) * 0.55;
      s = stepGoldRevealState(s, { nowMs: t, loadProgress: lp, texturesReady: true, assetsReady: false });
    }
    expect(s.phase).toBe("flowing");
    expect(s.revealProgress).toBeGreaterThan(beforeTex + 0.35);
    expect(s.revealProgress).toBeLessThan(1.0);

    // Stage 2 GLBs complete -> smooth tail acceleration & goldFade -> 0 -> done
    let sawFade = false;
    for (let t = 2430; t <= 4200; t += 30) {
      s = stepGoldRevealState(s, { nowMs: t, loadProgress: 1, texturesReady: true, assetsReady: true });
      if (s.phase === "flowing" && s.goldFade < 0.95 && s.goldFade > 0.05) sawFade = true;
      if (s.phase === "done") break;
    }
    expect(sawFade).toBe(true);
    expect(s.phase).toBe("done");
    expect(s.revealProgress).toBe(-1);
    expect(s.goldFade).toBe(0);
  });

  it("switches fast/cached auto-loads (<400ms) into airy fast-glint without forcing a long wait", () => {
    let s = createGoldRevealState({ mode: "normal", startTimeMs: 0, forceFullFlow: false });
    // Assets already settled at 120ms (< fastLoadThresholdMs)
    s = stepGoldRevealState(s, { nowMs: 120, loadProgress: 1, texturesReady: true, assetsReady: true });
    expect(s.phase).toBe("fast-glint");
    expect(s.revealModeUniform).toBe(1);
    expect(s.dewdropVisible).toBe(false);

    // Halfway through fast-glint (~380ms)
    s = stepGoldRevealState(s, { nowMs: 380, loadProgress: 1, texturesReady: true, assetsReady: true });
    expect(s.phase).toBe("fast-glint");
    expect(s.revealProgress).toBeGreaterThan(0.2);

    // Done after fastGlintDurationMs (120 + 520 = 640ms)
    s = stepGoldRevealState(s, { nowMs: 700, loadProgress: 1, texturesReady: true, assetsReady: true });
    expect(s.phase).toBe("done");
    expect(s.revealProgress).toBe(-1);
    expect(s.goldFade).toBe(0);
  });

  it("skips animation completely when reducedMotion is enabled", () => {
    const s = createGoldRevealState({ mode: "normal", startTimeMs: 0, reducedMotion: true });
    expect(s.phase).toBe("done");
    expect(s.revealProgress).toBe(-1);
    expect(s.goldFade).toBe(0);
    expect(s.dewdropVisible).toBe(false);
    // Stepping stays done
    const next = stepGoldRevealState(s, { nowMs: 500, loadProgress: 0, texturesReady: false, assetsReady: false });
    expect(next).toBe(s);
  });

  it("releases plaster hold safely after the 8s timeout even if network assets never settle", () => {
    let s = createGoldRevealState({ mode: "normal", startTimeMs: 0 });
    for (let t = 50; t <= 10200; t += 50) {
      s = stepGoldRevealState(s, { nowMs: t, loadProgress: 0.1, texturesReady: false, assetsReady: false });
      if (s.phase === "done") break;
    }
    expect(s.phase).toBe("done");
    expect(s.revealProgress).toBe(-1);
    expect(s.goldFade).toBe(0);
  });

  it("runs simulated slow-network mode over ~3.6s (textures ~0.7s, GLBs ~2.8s, smooth finish ~3.6s)", () => {
    let s = createGoldRevealState({ mode: "slow", startTimeMs: 0, forceFullFlow: true });
    // Even if real assets are already cached, slow mode simulates slow loading
    let progressAt600 = 0;
    let progressAt1800 = 0;
    let progressAt2700 = 0;
    let doneAt = -1;

    for (let t = 25; t <= 4500; t += 25) {
      s = stepGoldRevealState(s, { nowMs: t, loadProgress: 1, texturesReady: true, assetsReady: true });
      if (t === 600) progressAt600 = s.revealProgress;
      if (t === 1800) progressAt1800 = s.revealProgress;
      if (t === 2700) progressAt2700 = s.revealProgress;
      if (s.phase === "done" && doneAt < 0) {
        doneAt = t;
        break;
      }
    }

    // Still in roof pool before 0.7s
    expect(progressAt600).toBeGreaterThan(0.05);
    expect(progressAt600).toBeLessThanOrEqual(0.25);
    // Mid-stream rivulets by 1.8s and further down by 2.7s
    expect(progressAt1800).toBeGreaterThan(0.4);
    expect(progressAt2700).toBeGreaterThan(progressAt1800);
    // Finishes cleanly around ~3.6s
    expect(doneAt).toBeGreaterThanOrEqual(3400);
    expect(doneAt).toBeLessThanOrEqual(3800);
    expect(s.revealProgress).toBe(-1);
  });
});

describe("withGoldReveal shader pass & uniform helpers", () => {
  it("attaches multi-seed world-normal reveal shader without horizontal scanline or additive neon glow", () => {
    const uniforms = createGoldRevealUniforms();
    const seeds = computeRevealSeeds(
      makeModel([makeRoom({ key: "0/r", center: [5, 1.5, -5], size: [10, 3, 10] })]),
      { minX: 0, maxX: 10, minY: 0, maxY: 5, minZ: -10, maxZ: 0 },
    );
    applySeedsToUniforms(uniforms, seeds, { minX: 0, maxX: 10, minY: 0, maxY: 5, minZ: -10, maxZ: 0 });
    const state = createGoldRevealState({ mode: "fast", startTimeMs: 0 });
    syncGoldRevealUniforms(uniforms, state);
    expect(uniforms.uRevealMode.value).toBe(1);
    expect(uniforms.uRevealSeeds.value).toHaveLength(5);

    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff });
    withGoldReveal(mat, uniforms);
    // Idempotent second call
    withGoldReveal(mat, uniforms);

    const fakeShader = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: "#include <common>\nvoid main() {\n#include <project_vertex>\n}",
      fragmentShader: "#include <common>\nvoid main() {\n#include <dithering_fragment>\n}",
    };
    mat.onBeforeCompile(fakeShader as never, {} as never);

    expect(fakeShader.uniforms.uRevealProgress).toBe(uniforms.uRevealProgress);
    expect(fakeShader.uniforms.uRevealSeeds).toBe(uniforms.uRevealSeeds);
    expect(fakeShader.vertexShader).toContain("vGoldWPos");
    expect(fakeShader.vertexShader).toContain("vGoldWNorm");
    expect(fakeShader.fragmentShader).toContain("uRevealSeeds[5]");
    expect(fakeShader.fragmentShader).toContain("uRevealMode");
    expect(fakeShader.fragmentShader).toContain("uGoldFade");
    // No old horizontal scanline or additive +1.5 neon glow
    expect(fakeShader.fragmentShader).not.toContain("uRevealY");
    expect(fakeShader.fragmentShader).not.toContain("* 1.5");
  });
});

describe("Showcase cutscene manifest", () => {
  it("maps sydney-corner-cafe and safely returns null for unknown / live / prototype keys", () => {
    expect(SHOWCASE_CUTSCENES["sydney-corner-cafe"]).toBeTruthy();
    expect(getShowcaseCutscene("sydney-corner-cafe")).toEqual({
      caseId: "sydney-corner-cafe",
      videoUrl: "./cutscenes/sydney-corner-cafe.webm",
      labelKey: "sydney",
    });
    expect(getShowcaseCutscene(null)).toBeNull();
    expect(getShowcaseCutscene(undefined)).toBeNull();
    expect(getShowcaseCutscene("")).toBeNull();
    expect(getShowcaseCutscene("urban-courtyard-house")).toBeNull();
    expect(getShowcaseCutscene("toString")).toBeNull();
    expect(getShowcaseCutscene("constructor")).toBeNull();
  });
});

describe("Viewport cutscene overlay, replay popover, and keyboard shortcuts", () => {
  function makeStubView() {
    const calls = {
      locked: [] as boolean[],
      cutscene: [] as boolean[],
      replays: [] as (GoldRevealMode | undefined)[],
    };
    const createView: ViewFactory = (_el, _cb) => {
      const v: ViewLike = {
        setModel: () => {},
        setSelected: () => {},
        setStyle: () => {},
        setAriaLabel: () => {},
        setInteractionLocked: (locked) => calls.locked.push(locked),
        setCutsceneActive: (active) => calls.cutscene.push(active),
        replayGoldReveal: (mode) => calls.replays.push(mode),
        resetCamera: () => {},
        focus: () => {},
        dispose: () => {},
      };
      return v;
    };
    return { calls, createView };
  }

  const sampleModel = makeModel([
    makeRoom({ key: "0/cafe", center: [6, 1.5, -5], size: [12, 3, 10] }),
  ]);

  it("mounts cutscene overlay for sydney-corner-cafe, locks controls, shows loading state until ready, and falls back gracefully on video error", async () => {
    // Keep video buffering until we explicitly fire canPlay (happy-dom's default play() fires playing immediately)
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const { calls, createView } = makeStubView();
    render(
      createElement(
        I18nProvider,
        null,
        createElement(Viewport, {
          model: sampleModel,
          selectedKey: null,
          styleMode: "studio",
          onStyleMode: () => {},
          onPick: () => {},
          emptyHint: "empty",
          activeCaseId: "sydney-corner-cafe",
          createView,
        }),
      ),
    );

    await waitFor(() => expect(screen.getByTestId("cutscene-layer")).toBeTruthy());
    expect(screen.getByTestId("cutscene-loading")).toBeTruthy();
    expect(calls.locked.at(-1)).toBe(true);
    expect(calls.cutscene.at(-1)).toBe(true);

    // Once video buffers enough frames, loading indicator hides and video marks ready
    const video = screen.getByTestId("cutscene-layer").querySelector("video")!;
    fireEvent.canPlay(video);
    expect(screen.queryByTestId("cutscene-loading")).toBeNull();
    expect(video.className).toContain("is-ready");

    // Simulate video missing / error -> immediately releases lock and hides cutscene without blocking 3D
    fireEvent.error(video);
    expect(screen.queryByTestId("cutscene-layer")).toBeNull();
    expect(calls.locked.at(-1)).toBe(false);
    expect(calls.cutscene.at(-1)).toBe(false);
  });

  it("skips cutscene cleanly with cross-fade when clicking Skip, and opens replay popover + handles Shift shortcuts", async () => {
    const { calls, createView } = makeStubView();
    render(
      createElement(
        I18nProvider,
        null,
        createElement("div", null,
          createElement("input", { "data-testid": "dummy-input" }),
          createElement(Viewport, {
            model: sampleModel,
            selectedKey: null,
            styleMode: "studio",
            onStyleMode: () => {},
            onPick: () => {},
            emptyHint: "empty",
            activeCaseId: "sydney-corner-cafe",
            createView,
          }),
        ),
      ),
    );

    await waitFor(() => expect(screen.getByTestId("cutscene-skip")).toBeTruthy());

    // Open replay popover menu
    fireEvent.click(screen.getByTestId("reveal-menu-btn"));
    expect(screen.getByTestId("reveal-menu")).toBeTruthy();
    expect(screen.getByTestId("reveal-opt-normal")).toBeTruthy();
    expect(screen.getByTestId("reveal-opt-slow")).toBeTruthy();
    expect(screen.getByTestId("reveal-opt-fast")).toBeTruthy();
    expect(screen.getByTestId("reveal-opt-cutscene")).toBeTruthy();

    // Selecting Slow network demo closes menu, ends cutscene, and invokes replayGoldReveal("slow")
    fireEvent.click(screen.getByTestId("reveal-opt-slow"));
    expect(screen.queryByTestId("reveal-menu")).toBeNull();
    expect(screen.queryByTestId("cutscene-layer")).toBeNull();
    expect(calls.replays).toEqual(["slow"]);

    // Keyboard shortcuts Shift+R, Shift+F, Shift+S, Shift+C
    fireEvent.keyDown(window, { key: "R", shiftKey: true });
    fireEvent.keyDown(window, { key: "F", shiftKey: true });
    fireEvent.keyDown(window, { key: "S", shiftKey: true });
    // Ignored when dispatched from an editable input
    fireEvent.keyDown(screen.getByTestId("dummy-input"), { key: "R", shiftKey: true });
    expect(calls.replays).toEqual(["slow", "normal", "fast", "slow"]);

    fireEvent.keyDown(window, { key: "C", shiftKey: true });
    expect(screen.getByTestId("cutscene-layer")).toBeTruthy();

    // Click Skip -> enters fading state, then unmounts after 350ms
    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId("cutscene-skip"));
    expect(screen.getByTestId("cutscene-layer").getAttribute("data-phase")).toBe("fading");
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.queryByTestId("cutscene-layer")).toBeNull();
    expect(calls.locked.at(-1)).toBe(false);
  });

  it("does not mount cutscene or cutscene option when activeCaseId is null (live / sandbox) or in blocks style", async () => {
    const { createView } = makeStubView();
    const { rerender } = render(
      createElement(
        I18nProvider,
        null,
        createElement(Viewport, {
          model: sampleModel,
          selectedKey: null,
          styleMode: "studio",
          onStyleMode: () => {},
          onPick: () => {},
          emptyHint: "empty",
          activeCaseId: null,
          createView,
        }),
      ),
    );

    await waitFor(() => expect(screen.getByTestId("reveal-menu-btn")).toBeTruthy());
    expect(screen.queryByTestId("cutscene-layer")).toBeNull();
    fireEvent.click(screen.getByTestId("reveal-menu-btn"));
    expect(screen.queryByTestId("reveal-opt-cutscene")).toBeNull();

    // Switching to blocks hides the replay trigger completely
    rerender(
      createElement(
        I18nProvider,
        null,
        createElement(Viewport, {
          model: sampleModel,
          selectedKey: null,
          styleMode: "blocks",
          onStyleMode: () => {},
          onPick: () => {},
          emptyHint: "empty",
          activeCaseId: "sydney-corner-cafe",
          createView,
        }),
      ),
    );
    expect(screen.queryByTestId("reveal-menu-btn")).toBeNull();
    expect(screen.queryByTestId("cutscene-layer")).toBeNull();
  });

  it("falls back to #include <worldpos_vertex> when an upstream shader hook replaces #include <project_vertex> (ez-tree leaves)", () => {
    const mat = new THREE.MeshPhongMaterial();
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace("#include <project_vertex>", "// custom wind sway projection");
    };
    const uniforms = createGoldRevealUniforms();
    withGoldReveal(mat, uniforms);

    const fakeShader = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: "#include <common>\n#include <project_vertex>\n#include <worldpos_vertex>",
      fragmentShader: "#include <common>\n#include <dithering_fragment>",
    } as unknown as THREE.WebGLProgramParametersWithUniforms;

    mat.onBeforeCompile(fakeShader, {} as THREE.WebGLRenderer);
    expect(fakeShader.vertexShader).toContain("vGoldWPos =");
    expect(fakeShader.vertexShader).toContain("vGoldWNorm =");
    expect(fakeShader.fragmentShader).toContain("dot(relXZ, relXZ) > 1e-8");
  });

  it("holds cutscene final frame until onSceneReady fires when video ends early on slow network", async () => {
    let fireReady: ((ready: boolean) => void) | undefined;
    const locked: boolean[] = [];
    const createView: ViewFactory = (_el, callbacks) => {
      fireReady = callbacks.onSceneReady;
      return {
        setModel: () => {},
        setSelected: () => {},
        resetCamera: () => {},
        focus: () => {},
        setInteractionLocked: (v) => locked.push(v),
        setCutsceneActive: () => {},
        dispose: () => {},
      };
    };

    const { container } = render(
      createElement(
        I18nProvider,
        null,
        createElement(Viewport, {
          model: sampleModel,
          selectedKey: null,
          styleMode: "studio",
          onStyleMode: () => {},
          onPick: () => {},
          emptyHint: "empty",
          activeCaseId: "sydney-corner-cafe",
          createView,
        }),
      ),
    );

    await waitFor(() => expect(container.querySelector("video")).toBeTruthy());
    vi.useFakeTimers();

    // Video ends before 3D reports ready -> holds in playing state (no premature fade-out)
    fireEvent.ended(container.querySelector("video")!);
    expect(screen.getByTestId("cutscene-layer").getAttribute("data-phase")).toBe("playing");

    // Now 3D finishes warming up -> immediately begins smooth cross-fade and unlocks interaction
    act(() => {
      fireReady?.(true);
    });
    expect(screen.getByTestId("cutscene-layer").getAttribute("data-phase")).toBe("fading");
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.queryByTestId("cutscene-layer")).toBeNull();
    expect(locked.at(-1)).toBe(false);
  });
});
