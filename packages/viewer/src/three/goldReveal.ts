/**
 * "天降甘露 · 点石成金" (Golden Dewdrop Reveal) — pure state machine, geometry-adaptive
 * multi-seed origin planner, and restrained architectural-alchemy WebGL shader pass.
 *
 * Design principles:
 * - No horizontal scanline and no additive neon glow.
 * - Multi-seed gravity-biased flow: a primary dewdrop falls onto the highest roof ridge,
 *   pooling across roof tiles with isotropic ripples, triggering staggered secondary origins
 *   along ridge ends / wings / upper corners, and spilling down vertical facades in uneven
 *   golden rivulets.
 * - Warm cast plaster -> crisp ultra-narrow luminous champagne-gold / cream-gold meniscus
 *   (#FFE999 -> #FFF3C4 -> #FFFDF2) with unlit additive sheen (immune to shadow darkening)
 *   and delicate pinpoint gold-leaf micro-sparkles -> clean real material immediately behind.
 * - Fast/cached loads (< fastLoadThresholdMs) switch to an airy ~520ms fast-glint sweep so
 *   the viewer never forces a long wait.
 */
import * as THREE from "three";
import type { SceneModel } from "../model/sceneModel.js";

export type GoldRevealMode = "normal" | "slow" | "fast";
export type GoldRevealPhase = "idle" | "dewdrop" | "flowing" | "fast-glint" | "done";

/** `[worldX, worldY, worldZ, staggerDelay]` */
export type GoldRevealSeed = [number, number, number, number];

export interface GoldRevealBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface GoldRevealConfig {
  /** Number of active flow origins (1 primary roof ridge drop + up to 4 staggered secondary origins). */
  seedCount: number;
  /** Progress delay stagger between consecutive secondary seeds. */
  seedStagger: number;
  /** Frequency scale for organic roof ripples & vertical facade rivulets. */
  dripNoiseScale: number;
  /** Distortion amplitude for vertical rivulet fingers and organic spread. */
  dripNoiseAmp: number;
  /** Width of the liquid champagne gold frontier film (in normalized flow units). */
  goldFilmWidth: number;
  /** Fresnel grazing highlight strength on the liquid gold meniscus. */
  fresnelStrength: number;
  /** Subtle sunlit micro-sparkle strength strictly inside the active gold film. */
  sparkleStrength: number;
  /** If assets settle faster than this threshold (ms), use the airy fast-glint instead of full flow. */
  fastLoadThresholdMs: number;
  /** Duration (ms) of the fast-glint shimmer sweep for cached/fast loads. */
  fastGlintDurationMs: number;
  /** Duration (ms) of the golden dewdrop falling from sky onto the roof ridge. */
  dewdropDurationMs: number;
  /** Smooth completion tail duration (ms) once all assets have arrived. */
  tailDurationMs: number;
  /** Safety timeout (ms) after which plaster hold always releases cleanly. */
  safetyTimeoutMs: number;
  /** Simulated slow-network total progress timeline (ms) for interactive Slow demo mode. */
  simulatedSlowDurationMs: number;
  /** Height (m) above the primary roof ridge where the dewdrop starts falling. */
  dewdropDropHeight: number;
  /** Duration (ms) of the subtle impact ripple ring when the dewdrop touches the roof. */
  rippleDurationMs: number;
}

export const DEFAULT_GOLD_REVEAL_CONFIG: GoldRevealConfig = {
  seedCount: 5,
  seedStagger: 0.15,
  dripNoiseScale: 1.45,
  dripNoiseAmp: 0.24,
  goldFilmWidth: 0.085,
  fresnelStrength: 0.58,
  sparkleStrength: 0.95,
  fastLoadThresholdMs: 400,
  fastGlintDurationMs: 520,
  dewdropDurationMs: 280,
  tailDurationMs: 1350,
  safetyTimeoutMs: 8000,
  simulatedSlowDurationMs: 3200,
  dewdropDropHeight: 2.4,
  rippleDurationMs: 240,
};

/** Alias matching the design document name for convenient tuning & inspection. */
export const GOLD_REVEAL_CONFIG: GoldRevealConfig = DEFAULT_GOLD_REVEAL_CONFIG;

/** Maximum flow progress value ensuring even the farthest plinth/tree corner fully reveals. */
export const GOLD_REVEAL_MAX_PROGRESS = 1.65;
/** Fast-glint sweep endpoint ensuring full top-to-bottom clearance including noise margin. */
export const GOLD_FAST_GLINT_MAX = 1.32;
/** Far-away inactive seed slot when fewer than 5 origins are requested. */
const INACTIVE_SEED: GoldRevealSeed = [1e4, 1e4, 1e4, 9];

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function easeOutCubic(t: number): number {
  const k = 1 - clamp01(t);
  return 1 - k * k * k;
}

function easeInOutQuad(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

function isFiniteBounds(b: GoldRevealBounds): boolean {
  return (
    Number.isFinite(b.minX) &&
    Number.isFinite(b.maxX) &&
    Number.isFinite(b.minY) &&
    Number.isFinite(b.maxY) &&
    Number.isFinite(b.minZ) &&
    Number.isFinite(b.maxZ) &&
    b.maxX > b.minX + 1e-4 &&
    b.maxY > b.minY + 1e-4 &&
    b.maxZ > b.minZ + 1e-4
  );
}

/**
 * Extract 5 geometry-adaptive flow origins `[x, y, z, delay]` for any building:
 * - `seed[0]` (`delay = 0`): highest roof ridge center over solid roof mass (never floating in a courtyard notch).
 * - `seed[1..4]`: staggered secondary origins spread across ridge ends, distinct wings, lower-storey
 *   terraces/wings, and upper corners using farthest-point selection.
 * Always returns exactly 5 finite entries.
 */
export function computeRevealSeeds(
  model: SceneModel,
  buildingBox: GoldRevealBounds,
  config: Partial<GoldRevealConfig> = DEFAULT_GOLD_REVEAL_CONFIG,
): GoldRevealSeed[] {
  const cfg: GoldRevealConfig = { ...DEFAULT_GOLD_REVEAL_CONFIG, ...config };
  const targetCount = Math.max(1, Math.min(5, Math.round(cfg.seedCount)));
  const stagger = Math.max(0, cfg.seedStagger);

  const validBox = isFiniteBounds(buildingBox);
  const rooms = model.rooms.filter((r) => !r.degenerate);
  const roofRooms = rooms.filter((r) => r.type !== "courtyard" && r.type !== "atrium");
  const activeRooms = roofRooms.length ? roofRooms : rooms;

  if (!validBox && !activeRooms.length) {
    const fw = Number.isFinite(model.footprint.width) && model.footprint.width > 0 ? model.footprint.width : 0;
    const fd = Number.isFinite(model.footprint.depth) && model.footprint.depth > 0 ? model.footprint.depth : 0;
    if (fw > 0 && fd > 0) {
      const cy = Number.isFinite(model.center[1]) ? Math.max(model.center[1], 0) : 0;
      const out: GoldRevealSeed[] = [[fw / 2, cy, -fd / 2, 0]];
      while (out.length < 5) out.push([...INACTIVE_SEED]);
      return out;
    }
    return [
      [0, 0, 0, 0],
      [...INACTIVE_SEED],
      [...INACTIVE_SEED],
      [...INACTIVE_SEED],
      [...INACTIVE_SEED],
    ];
  }

  // Derive top-floor rooms and building height envelope
  let minX = validBox ? buildingBox.minX : Infinity;
  let maxX = validBox ? buildingBox.maxX : -Infinity;
  let minY = validBox ? buildingBox.minY : Infinity;
  let maxY = validBox ? buildingBox.maxY : -Infinity;
  let minZ = validBox ? buildingBox.minZ : Infinity;
  let maxZ = validBox ? buildingBox.maxZ : -Infinity;

  if (!validBox) {
    for (const r of activeRooms) {
      minX = Math.min(minX, r.center[0] - r.size[0] / 2);
      maxX = Math.max(maxX, r.center[0] + r.size[0] / 2);
      minY = Math.min(minY, r.center[1] - r.size[1] / 2);
      maxY = Math.max(maxY, r.center[1] + r.size[1] / 2);
      minZ = Math.min(minZ, r.center[2] - r.size[2] / 2);
      maxZ = Math.max(maxZ, r.center[2] + r.size[2] / 2);
    }
  }

  const maxFloorLevel = activeRooms.length
    ? Math.max(...activeRooms.map((r) => r.floorLevel))
    : 0;
  const topRooms = activeRooms.filter((r) => r.floorLevel === maxFloorLevel);
  const lowerRooms = activeRooms.filter((r) => r.floorLevel < maxFloorLevel);

  const topWallY = topRooms.length
    ? Math.max(...topRooms.map((r) => r.center[1] + r.size[1] / 2))
    : maxY;
  const ridgeY = Math.max(maxY, topWallY);
  const roofRise = Math.max(0, ridgeY - topWallY);
  const eaveSeedY = topWallY + roofRise * 0.38;

  // Primary seed: area-weighted centroid of topRooms, projected onto solid roof mass if it falls in a void (L/courtyard)
  let primaryX = (minX + maxX) / 2;
  let primaryZ = (minZ + maxZ) / 2;
  if (topRooms.length) {
    let areaSum = 0;
    let wx = 0;
    let wz = 0;
    let largest = topRooms[0]!;
    let largestArea = -1;
    for (const r of topRooms) {
      const a = Math.max(r.size[0] * r.size[2], 0.1);
      areaSum += a;
      wx += r.center[0] * a;
      wz += r.center[2] * a;
      if (a > largestArea) {
        largestArea = a;
        largest = r;
      }
    }
    const cx = wx / Math.max(areaSum, 1e-4);
    const cz = wz / Math.max(areaSum, 1e-4);
    const insideTop = topRooms.some(
      (r) =>
        cx >= r.center[0] - r.size[0] / 2 &&
        cx <= r.center[0] + r.size[0] / 2 &&
        cz >= r.center[2] - r.size[2] / 2 &&
        cz <= r.center[2] + r.size[2] / 2,
    );
    if (insideTop) {
      primaryX = cx;
      primaryZ = cz;
    } else {
      primaryX = largest.center[0];
      primaryZ = largest.center[2];
    }
  }

  const chosen: [number, number, number][] = [[primaryX, ridgeY, primaryZ]];

  // Build candidate pool for secondary origins:
  // 1. Ridge ends along the major axis of topRooms
  // 2. Individual top-floor room centers & outer corners (captures L-wings / U-courtyards)
  // 3. Lower-storey wing roofs protruding beyond topRooms
  // 4. Overall upper bounding corners
  const candidates: [number, number, number][] = [];

  if (topRooms.length) {
    let tMinX = Infinity, tMaxX = -Infinity, tMinZ = Infinity, tMaxZ = -Infinity;
    for (const r of topRooms) {
      tMinX = Math.min(tMinX, r.center[0] - r.size[0] / 2);
      tMaxX = Math.max(tMaxX, r.center[0] + r.size[0] / 2);
      tMinZ = Math.min(tMinZ, r.center[2] - r.size[2] / 2);
      tMaxZ = Math.max(tMaxZ, r.center[2] + r.size[2] / 2);
    }
    const spanX = tMaxX - tMinX;
    const spanZ = tMaxZ - tMinZ;
    const ridgeEndY = topWallY + roofRise * 0.72;
    if (spanX >= spanZ) {
      candidates.push(
        [tMinX + spanX * 0.16, ridgeEndY, (tMinZ + tMaxZ) / 2],
        [tMaxX - spanX * 0.16, ridgeEndY, (tMinZ + tMaxZ) / 2],
      );
    } else {
      candidates.push(
        [(tMinX + tMaxX) / 2, ridgeEndY, tMinZ + spanZ * 0.16],
        [(tMinX + tMaxX) / 2, ridgeEndY, tMaxZ - spanZ * 0.16],
      );
    }

    for (const r of topRooms) {
      const rx0 = r.center[0] - r.size[0] * 0.34;
      const rx1 = r.center[0] + r.size[0] * 0.34;
      const rz0 = r.center[2] - r.size[2] * 0.34;
      const rz1 = r.center[2] + r.size[2] * 0.34;
      candidates.push(
        [r.center[0], eaveSeedY, r.center[2]],
        [rx0, eaveSeedY, rz0],
        [rx1, eaveSeedY, rz0],
        [rx0, eaveSeedY, rz1],
        [rx1, eaveSeedY, rz1],
      );
    }
  }

  for (const r of lowerRooms) {
    const insideUpper = topRooms.some(
      (t) =>
        r.center[0] >= t.center[0] - t.size[0] / 2 &&
        r.center[0] <= t.center[0] + t.size[0] / 2 &&
        r.center[2] >= t.center[2] - t.size[2] / 2 &&
        r.center[2] <= t.center[2] + t.size[2] / 2,
    );
    if (!insideUpper) {
      const y = r.center[1] + r.size[1] / 2;
      candidates.push([r.center[0], y, r.center[2]]);
    }
  }

  // Fallback corners inside the building box
  const bxSpan = Math.max(maxX - minX, 1);
  const bzSpan = Math.max(maxZ - minZ, 1);
  candidates.push(
    [minX + bxSpan * 0.2, eaveSeedY, minZ + bzSpan * 0.2],
    [maxX - bxSpan * 0.2, eaveSeedY, minZ + bzSpan * 0.2],
    [minX + bxSpan * 0.2, eaveSeedY, maxZ - bzSpan * 0.2],
    [maxX - bxSpan * 0.2, eaveSeedY, maxZ - bzSpan * 0.2],
  );

  // Greedy farthest-point sampling in XZ so secondary seeds distribute naturally across the roofscape
  while (chosen.length < targetCount && candidates.length > 0) {
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]!;
      let minDist = Infinity;
      for (const s of chosen) {
        const d = Math.hypot(c[0] - s[0], c[2] - s[2]);
        if (d < minDist) minDist = d;
      }
      if (minDist > bestScore) {
        bestScore = minDist;
        bestIdx = i;
      }
    }
    const picked = candidates.splice(bestIdx, 1)[0]!;
    chosen.push(picked);
  }

  const out: GoldRevealSeed[] = chosen.map((pt, idx) => [
    pt[0],
    pt[1],
    pt[2],
    idx === 0 ? 0 : Math.min(0.68, idx * stagger),
  ]);
  while (out.length < 5) out.push([...INACTIVE_SEED]);
  return out;
}

export interface CreateGoldRevealOptions {
  mode: GoldRevealMode;
  startTimeMs: number;
  config?: Partial<GoldRevealConfig>;
  reducedMotion?: boolean;
  /** When true (explicit user replay), always play full flow even if assets are already cached. */
  forceFullFlow?: boolean;
}

export interface GoldRevealInputs {
  nowMs: number;
  /** Real asset loading progress in [0, 1]. */
  loadProgress: number;
  /** Stage 1: surface textures are installed on walls/roof/floors. */
  texturesReady: boolean;
  /** Stage 2: all furniture/figures/plants settled (or timeout reached). */
  assetsReady: boolean;
}

export interface GoldRevealState {
  mode: GoldRevealMode;
  phase: GoldRevealPhase;
  config: GoldRevealConfig;
  startTimeMs: number;
  lastTimeMs: number;
  forceFullFlow: boolean;
  /** Shader uniform uRevealProgress (< 0 = off / full real material). */
  revealProgress: number;
  /** Shader uniform uRevealTime (seconds since start). */
  revealTime: number;
  /** Shader uniform uRevealMode (0 = multi-seed flow, 1 = fast glint). */
  revealModeUniform: number;
  /** Shader uniform uGoldFade (0..1). */
  goldFade: number;
  /** Whether the falling golden dewdrop mesh is visible. */
  dewdropVisible: boolean;
  /** Normalized drop progress 0 (start height) -> 1 (roof impact). */
  dewdropT: number;
  /** Impact ripple progress in [0, 1], or -1 when hidden. */
  rippleT: number;
  /** Internal smooth surface flow progress. */
  flowProgress: number;
  tailStartMs: number | null;
  tailStartProgress: number;
  fastGlintStartMs: number | null;
  impactMs: number | null;
  checkedFastShortcut: boolean;
}

/** Create an initial pure state-machine snapshot for a reveal run. */
export function createGoldRevealState(options: CreateGoldRevealOptions): GoldRevealState {
  const cfg: GoldRevealConfig = { ...DEFAULT_GOLD_REVEAL_CONFIG, ...options.config };
  const t0 = options.startTimeMs;

  if (options.reducedMotion) {
    return {
      mode: options.mode,
      phase: "done",
      config: cfg,
      startTimeMs: t0,
      lastTimeMs: t0,
      forceFullFlow: !!options.forceFullFlow,
      revealProgress: -1,
      revealTime: 0,
      revealModeUniform: 0,
      goldFade: 0,
      dewdropVisible: false,
      dewdropT: 1,
      rippleT: -1,
      flowProgress: GOLD_REVEAL_MAX_PROGRESS,
      tailStartMs: t0,
      tailStartProgress: GOLD_REVEAL_MAX_PROGRESS,
      fastGlintStartMs: null,
      impactMs: null,
      checkedFastShortcut: true,
    };
  }

  if (options.mode === "fast") {
    return {
      mode: "fast",
      phase: "fast-glint",
      config: cfg,
      startTimeMs: t0,
      lastTimeMs: t0,
      forceFullFlow: !!options.forceFullFlow,
      revealProgress: 0,
      revealTime: 0,
      revealModeUniform: 1,
      goldFade: 1,
      dewdropVisible: false,
      dewdropT: 1,
      rippleT: -1,
      flowProgress: 0,
      tailStartMs: null,
      tailStartProgress: 0,
      fastGlintStartMs: t0,
      impactMs: null,
      checkedFastShortcut: true,
    };
  }

  return {
    mode: options.mode,
    phase: "dewdrop",
    config: cfg,
    startTimeMs: t0,
    lastTimeMs: t0,
    forceFullFlow: !!options.forceFullFlow,
    revealProgress: 0,
    revealTime: 0,
    revealModeUniform: 0,
    goldFade: 1,
    dewdropVisible: true,
    dewdropT: 0,
    rippleT: -1,
    flowProgress: 0,
    tailStartMs: null,
    tailStartProgress: 0,
    fastGlintStartMs: null,
    impactMs: null,
    checkedFastShortcut: false,
  };
}

/**
 * Pure step function advancing the gold reveal state machine by one frame.
 * Never mutates the input state object; returns a new snapshot.
 */
export function stepGoldRevealState(prev: GoldRevealState, inputs: GoldRevealInputs): GoldRevealState {
  if (prev.phase === "idle" || prev.phase === "done") return prev;

  const cfg = prev.config;
  const now = Math.max(inputs.nowMs, prev.lastTimeMs);
  const dtSec = clamp((now - prev.lastTimeMs) / 1000, 0, 0.12);
  const elapsed = Math.max(0, now - prev.startTimeMs);
  const revealTime = elapsed / 1000;

  // Simulated slow-network demo overrides real load status so slow-network behavior is
  // reproducibly inspectable even when assets are cached locally.
  let effLoad = clamp01(inputs.loadProgress);
  let effTexturesReady = inputs.texturesReady;
  let effAssetsReady = inputs.assetsReady;

  if (prev.mode === "slow") {
    const slowScale = Math.max(cfg.simulatedSlowDurationMs, 1200) / 3200;
    const texAt = 700 * slowScale;
    const glbDoneAt = 2800 * slowScale;
    effTexturesReady = elapsed >= texAt;
    effAssetsReady = elapsed >= glbDoneAt;
    if (elapsed < texAt) {
      effLoad = 0.25 * clamp01(elapsed / Math.max(texAt, 1));
    } else if (elapsed < glbDoneAt) {
      const s = clamp01((elapsed - texAt) / Math.max(glbDoneAt - texAt, 1));
      // Strictly monotonic trickle curve (derivative = 1 + 0.05*cos > 0)
      const trickle = clamp01(s + (0.05 * Math.sin(s * Math.PI * 4)) / (Math.PI * 4));
      effLoad = 0.28 + 0.72 * trickle;
    } else {
      effLoad = 1;
    }
  }

  // Hard safety cap: never leave the scene white even if network hangs forever.
  if (elapsed >= cfg.safetyTimeoutMs + cfg.tailDurationMs + 600) {
    return {
      ...prev,
      phase: "done",
      lastTimeMs: now,
      revealProgress: -1,
      revealTime,
      goldFade: 0,
      dewdropVisible: false,
      dewdropT: 1,
      rippleT: -1,
    };
  }
  if (elapsed >= cfg.safetyTimeoutMs) {
    effTexturesReady = true;
    effAssetsReady = true;
    effLoad = 1;
  }

  // ---- Fast-glint phase ----
  if (prev.phase === "fast-glint") {
    const glintStart = prev.fastGlintStartMs ?? prev.startTimeMs;
    const t = clamp01((now - glintStart) / Math.max(cfg.fastGlintDurationMs, 80));
    const eased = easeInOutQuad(t);
    const fade = t < 0.72 ? 1 : 1 - clamp01((t - 0.72) / 0.28);
    if (t >= 1) {
      return {
        ...prev,
        phase: "done",
        lastTimeMs: now,
        revealProgress: -1,
        revealTime,
        revealModeUniform: 1,
        goldFade: 0,
        dewdropVisible: false,
        dewdropT: 1,
        rippleT: -1,
      };
    }
    return {
      ...prev,
      lastTimeMs: now,
      revealProgress: eased * GOLD_FAST_GLINT_MAX,
      revealTime,
      revealModeUniform: 1,
      goldFade: fade,
      dewdropVisible: false,
      dewdropT: 1,
      rippleT: -1,
    };
  }

  // ---- Dewdrop falling phase ----
  if (prev.phase === "dewdrop") {
    // Fast/cached auto-load shortcut: if everything arrived almost immediately, don't force a long wait
    if (
      prev.mode === "normal" &&
      !prev.forceFullFlow &&
      effAssetsReady &&
      elapsed < cfg.fastLoadThresholdMs
    ) {
      return {
        ...prev,
        phase: "fast-glint",
        lastTimeMs: now,
        revealProgress: 0,
        revealTime,
        revealModeUniform: 1,
        goldFade: 1,
        dewdropVisible: false,
        dewdropT: 1,
        rippleT: -1,
        fastGlintStartMs: now,
        checkedFastShortcut: true,
      };
    }

    const dropDur = Math.max(cfg.dewdropDurationMs, 50);
    const dropT = clamp01(elapsed / dropDur);
    if (dropT < 1) {
      return {
        ...prev,
        lastTimeMs: now,
        revealProgress: 0,
        revealTime,
        revealModeUniform: 0,
        goldFade: 1,
        dewdropVisible: true,
        dewdropT: dropT,
        rippleT: -1,
      };
    }

    // Dewdrop impacts the roof ridge -> enter flowing phase and spawn impact ripple
    return {
      ...prev,
      phase: "flowing",
      lastTimeMs: now,
      revealProgress: 0.03,
      flowProgress: 0.03,
      revealTime,
      revealModeUniform: 0,
      goldFade: 1,
      dewdropVisible: false,
      dewdropT: 1,
      impactMs: now,
      rippleT: 0,
    };
  }

  // ---- Flowing phase ----
  const rippleDur = Math.max(cfg.rippleDurationMs, 40);
  const rippleRaw = prev.impactMs !== null ? (now - prev.impactMs) / rippleDur : 2;
  const rippleT = rippleRaw >= 0 && rippleRaw < 1 ? rippleRaw : -1;

  // Check fast-load shortcut right as assets arrive if still very early in flow
  if (
    prev.mode === "normal" &&
    !prev.forceFullFlow &&
    !prev.checkedFastShortcut &&
    effAssetsReady
  ) {
    if (elapsed < cfg.fastLoadThresholdMs && prev.flowProgress < 0.22) {
      return {
        ...prev,
        phase: "fast-glint",
        lastTimeMs: now,
        revealProgress: 0,
        revealTime,
        revealModeUniform: 1,
        goldFade: 1,
        dewdropVisible: false,
        dewdropT: 1,
        rippleT: -1,
        fastGlintStartMs: now,
        checkedFastShortcut: true,
      };
    }
  }

  if (!effAssetsReady) {
    // Loading still in flight: smoothly track real load progress without jumping or freezing
    let target: number;
    if (!effTexturesReady) {
      // Gentle breathing golden pool on the roof ridge while surface textures are still in flight
      const breathe = 0.022 * Math.sin(revealTime * 3.4);
      target = clamp(0.09 + effLoad * 0.14 + breathe, 0.05, 0.24);
    } else {
      // Textures are in! Rivulets smoothly advance down roof & walls as GLBs arrive
      target = clamp(0.24 + effLoad * 0.72, 0.24, 0.96);
    }
    const damp = 1 - Math.exp(-dtSec * 5.2);
    const nextFlow = prev.flowProgress + (target - prev.flowProgress) * damp;
    return {
      ...prev,
      lastTimeMs: now,
      flowProgress: nextFlow,
      revealProgress: nextFlow,
      revealTime,
      revealModeUniform: 0,
      goldFade: 1,
      dewdropVisible: false,
      dewdropT: 1,
      rippleT,
    };
  }

  // Assets settled (or safety timeout): smoothly accelerate to completion and fade gold meniscus cleanly to 0
  const tailStartMs = prev.tailStartMs ?? now;
  const tailStartProgress = prev.tailStartMs !== null ? prev.tailStartProgress : prev.flowProgress;

  // For simulated slow mode, keep a crisp ~800ms tail so total lands around ~3.6s.
  // For normal mode, scale tail smoothly by how much distance remains.
  const remainFrac = clamp01(
    (GOLD_REVEAL_MAX_PROGRESS - tailStartProgress) / GOLD_REVEAL_MAX_PROGRESS,
  );
  const baseTail =
    prev.mode === "slow"
      ? Math.min(cfg.tailDurationMs, 820)
      : Math.max(520, cfg.tailDurationMs * (0.45 + 0.55 * remainFrac));
  const tailT = clamp01((now - tailStartMs) / Math.max(baseTail, 100));
  const eased = easeOutCubic(tailT);
  const nextProgress =
    tailStartProgress + (GOLD_REVEAL_MAX_PROGRESS - tailStartProgress) * eased;

  // Fade gold film cleanly during the final 28% of the tail so no shimmer snaps off
  const fade = tailT < 0.72 ? 1 : 1 - easeInOutQuad((tailT - 0.72) / 0.28);

  if (tailT >= 1) {
    return {
      ...prev,
      phase: "done",
      lastTimeMs: now,
      flowProgress: GOLD_REVEAL_MAX_PROGRESS,
      revealProgress: -1,
      revealTime,
      revealModeUniform: 0,
      goldFade: 0,
      dewdropVisible: false,
      dewdropT: 1,
      rippleT: -1,
      tailStartMs,
      tailStartProgress,
      checkedFastShortcut: true,
    };
  }

  return {
    ...prev,
    lastTimeMs: now,
    flowProgress: nextProgress,
    revealProgress: nextProgress,
    revealTime,
    revealModeUniform: 0,
    goldFade: fade,
    dewdropVisible: false,
    dewdropT: 1,
    rippleT,
    tailStartMs,
    tailStartProgress,
    checkedFastShortcut: true,
  };
}

// ---------------------------------------------------------------- shader uniforms & pass

export interface GoldRevealUniforms {
  uRevealProgress: { value: number };
  uRevealTime: { value: number };
  uRevealMode: { value: number };
  uGoldFade: { value: number };
  uRevealSeeds: { value: THREE.Vector4[] };
  uRevealBounds: { value: THREE.Vector4 };
  uRevealStyle: { value: THREE.Vector4 };
  uRevealFresnel: { value: number };
}

export function createGoldRevealUniforms(
  config: GoldRevealConfig = DEFAULT_GOLD_REVEAL_CONFIG,
): GoldRevealUniforms {
  return {
    uRevealProgress: { value: -1 },
    uRevealTime: { value: 0 },
    uRevealMode: { value: 0 },
    uGoldFade: { value: 0 },
    uRevealSeeds: {
      value: Array.from(
        { length: 5 },
        () => new THREE.Vector4(INACTIVE_SEED[0], INACTIVE_SEED[1], INACTIVE_SEED[2], INACTIVE_SEED[3]),
      ),
    },
    uRevealBounds: { value: new THREE.Vector4(0, 10, 10, 0) },
    uRevealStyle: {
      value: new THREE.Vector4(
        config.goldFilmWidth,
        config.dripNoiseScale,
        config.dripNoiseAmp,
        config.sparkleStrength,
      ),
    },
    uRevealFresnel: { value: config.fresnelStrength },
  };
}

export function applySeedsToUniforms(
  uniforms: GoldRevealUniforms,
  seeds: GoldRevealSeed[],
  bounds: GoldRevealBounds,
): void {
  for (let i = 0; i < 5; i++) {
    const s = seeds[i] ?? INACTIVE_SEED;
    uniforms.uRevealSeeds.value[i]!.set(s[0], s[1], s[2], s[3]);
  }
  const minY = Number.isFinite(bounds.minY) ? bounds.minY : 0;
  const maxY = Number.isFinite(bounds.maxY) && bounds.maxY > minY + 0.1 ? bounds.maxY : minY + 6;
  const spanX = Number.isFinite(bounds.maxX - bounds.minX) ? bounds.maxX - bounds.minX : 10;
  const spanZ = Number.isFinite(bounds.maxZ - bounds.minZ) ? bounds.maxZ - bounds.minZ : 10;
  const horizSpan = Math.max(spanX, spanZ, 2);
  uniforms.uRevealBounds.value.set(minY, maxY, horizSpan, 0);
}

export function syncGoldRevealUniforms(
  uniforms: GoldRevealUniforms,
  state: GoldRevealState,
  config: GoldRevealConfig = state.config,
): void {
  uniforms.uRevealProgress.value = state.revealProgress;
  uniforms.uRevealTime.value = state.revealTime;
  uniforms.uRevealMode.value = state.revealModeUniform;
  uniforms.uGoldFade.value = state.goldFade;
  uniforms.uRevealStyle.value.set(
    config.goldFilmWidth,
    config.dripNoiseScale,
    config.dripNoiseAmp,
    config.sparkleStrength,
  );
  uniforms.uRevealFresnel.value = config.fresnelStrength;
}

const goldRevealed = new WeakSet<THREE.Material>();

const GOLD_FRAGMENT_HELPERS = /* glsl */ `
varying vec3 vGoldWPos;
varying vec3 vGoldWNorm;
uniform float uRevealProgress;
uniform float uRevealTime;
uniform float uRevealMode;
uniform float uGoldFade;
uniform vec4 uRevealSeeds[5];
uniform vec4 uRevealBounds;
uniform vec4 uRevealStyle;
uniform float uRevealFresnel;

float goldHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float goldValueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = goldHash21(i);
  float b = goldHash21(i + vec2(1.0, 0.0));
  float c = goldHash21(i + vec2(0.0, 1.0));
  float d = goldHash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float goldFbm3(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * goldValueNoise(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

float goldSmax(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return max(a, b) + h * h * k * 0.25;
}
`;

const GOLD_FRAGMENT_BODY = /* glsl */ `
  if (uRevealProgress >= 0.0) {
    vec3 wPos = vGoldWPos;
    vec3 wn = length(vGoldWNorm) > 1e-4 ? normalize(vGoldWNorm) : vec3(0.0, 1.0, 0.0);
    float minY = uRevealBounds.x;
    float maxY = uRevealBounds.y;
    float height = max(maxY - minY, 1.0);
    float horizSpan = max(uRevealBounds.z, 2.0);
    float filmW = max(uRevealStyle.x, 0.04);
    float nScale = max(uRevealStyle.y, 0.2);
    float nAmp = max(uRevealStyle.z, 0.0);
    float spStrength = max(uRevealStyle.w, 0.0);
    float fade = clamp(uGoldFade, 0.0, 1.0);

    vec3 realRgb = gl_FragColor.rgb;
    float lum = dot(realRgb, vec3(0.2126, 0.7152, 0.0722));
    vec3 plasterRgb = vec3(0.925, 0.912, 0.888) * clamp(0.76 + 0.34 * lum, 0.62, 1.06);
    vec3 toCam = cameraPosition - wPos;
    vec3 viewDir = length(toCam) > 1e-4 ? normalize(toCam) : vec3(0.0, 1.0, 0.0);
    float ndotv = max(dot(wn, viewDir), 0.0);
    float fresnel = pow(1.0 - ndotv, 2.6) * uRevealFresnel;

    // Bright, clean liquid champagne-gold palette (zero brownish/ochre/rust tones, unlit)
    vec3 goldChampagne = vec3(1.000, 0.910, 0.540); // #FFE88A pure bright champagne gold
    vec3 goldCream     = vec3(1.000, 0.953, 0.769); // #FFF3C4 luminous cream gold
    vec3 goldWarmWhite = vec3(1.000, 0.992, 0.949); // #FFFDF2 warm starlight white

    if (uRevealMode > 0.5) {
      // Fast/cached mode: crisp luminous cream-gold shimmer sweeping swiftly top-to-bottom
      float topNorm = clamp((maxY - wPos.y) / height, 0.0, 1.0);
      float gNoise = (goldFbm3(wPos.xz * 0.42 + vec2(wPos.y * 0.24, uRevealTime * 0.35)) - 0.5) * 0.14;
      float gDist = topNorm + gNoise;
      float gDelta = uRevealProgress - gDist;
      float gBand = 0.13;
      float aheadVeil = (1.0 - smoothstep(-gBand * 0.6, 0.02, gDelta)) * 0.18 * fade;
      vec3 baseRgb = mix(realRgb, plasterRgb, aheadVeil);
      float shimmerCore = smoothstep(-gBand * 0.45, 0.0, gDelta) * (1.0 - smoothstep(0.0, gBand * 0.55, gDelta)) * fade;
      float shimmerTrail = smoothstep(-gBand * 0.25, gBand * 0.12, gDelta) * (1.0 - smoothstep(gBand * 0.15, gBand * 0.95, gDelta)) * fade;
      vec3 glintRgb = mix(baseRgb, goldCream, clamp(shimmerTrail * 0.34, 0.0, 0.42));
      glintRgb = mix(glintRgb, goldWarmWhite, clamp(shimmerCore * 0.58, 0.0, 0.68));
      glintRgb += goldWarmWhite * (shimmerCore * (0.22 + 0.18 * fresnel));
      gl_FragColor.rgb = clamp(glintRgb, 0.0, 1.0);
    } else {
      // Normal / slow mode: multi-seed roof-to-facade gravity-biased organic alchemy flow
      float upFactor = smoothstep(0.35, 0.78, abs(wn.y));
      float roofRipple = goldFbm3(wPos.xz * (0.38 * nScale) + vec2(uRevealTime * 0.07, -uRevealTime * 0.05));

      // Continuous horizontal coordinate along vertical facade walls for distinct vertical rivulets
      float wallU = abs(wn.x) * wPos.z + abs(wn.z) * wPos.x;
      float bayFlow = goldFbm3(vec2(wallU * (0.52 * nScale), wPos.y * 0.07 + uRevealTime * 0.05));
      float rivulet = goldFbm3(vec2(wallU * (1.35 * nScale) + 7.3, wPos.y * 0.16 + uRevealTime * 0.09));
      float wallDistort = ((bayFlow - 0.48) * 0.72 + (rivulet * rivulet - 0.27) * 1.25) * nAmp * 1.45;
      float roofDistort = (roofRipple - 0.5) * nAmp * 0.95;

      float flowLead = -4.0;
      for (int i = 0; i < 5; i++) {
        vec4 seed = uRevealSeeds[i];
        float front = uRevealProgress - seed.w;
        if (front <= 0.0001) continue;
        float dy = seed.y - wPos.y;
        float downDist = max(dy, 0.0) / height;
        float upDist = min(max(-dy, 0.0) / height * 2.4, 0.75);
        vec2 relXZ = wPos.xz - seed.xz;
        float dh = length(relXZ) / horizSpan;
        float baseDist = downDist * 0.72 + dh * 0.62 + upDist;

        // Per-seed organic angular lobe on roof puddles so origins never look circular
        float ang = dot(relXZ, relXZ) > 1e-8 ? atan(relXZ.y, relXZ.x) : 0.0;
        float lobe = (goldValueNoise(vec2(ang * 2.1, float(i) * 3.7 + 1.3)) - 0.5) * nAmp * 0.45;
        float dampNearOrigin = smoothstep(0.0, 0.10, baseDist);
        float surfWarp = mix(wallDistort, roofDistort + lobe, upFactor) * dampNearOrigin;
        float effDist = max(0.0, baseDist - surfWarp);

        float lead = front - effDist;
        flowLead = (flowLead < -3.5) ? lead : goldSmax(flowLead, lead, 0.08);
      }

      // Crisp transition directly beneath the narrow luminous frontier (no muddy plaster/roof blend)
      float revealMask = smoothstep(-filmW * 0.10, filmW * 0.16, flowLead);
      vec3 baseRgb = mix(plasterRgb, realRgb, revealMask);

      // Razor-sharp bright gold-white leading edge + clean liquid champagne-gold ribbon (no white chalk band)
      float coreLine = smoothstep(-filmW * 0.14, 0.0, flowLead)
        * (1.0 - smoothstep(0.0, filmW * 0.20, flowLead)) * fade;
      float goldRibbon = smoothstep(-filmW * 0.22, filmW * 0.02, flowLead)
        * (1.0 - smoothstep(filmW * 0.14, filmW * 0.66, flowLead)) * fade;

      float filmSheen = goldValueNoise(wPos.xz * 3.2 + vec2(wPos.y * 2.6, uRevealTime * 0.75));

      // Unlit luminous champagne-gold blend + controlled additive glow (stays pure bright gold even in deep shadow)
      vec3 ribbonColor = mix(goldChampagne, goldCream, 0.35 + 0.45 * filmSheen);
      vec3 leadColor = mix(goldCream, goldWarmWhite, 0.48 + 0.42 * clamp(fresnel, 0.0, 1.0));
      float ribbonCover = clamp(goldRibbon * (0.64 + 0.22 * filmSheen), 0.0, 0.84);
      vec3 litRgb = mix(baseRgb, ribbonColor, ribbonCover);
      litRgb = mix(litRgb, leadColor, clamp(coreLine * 0.82, 0.0, 0.88));

      vec3 glowAdd = goldChampagne * (goldRibbon * (0.20 + 0.16 * fresnel))
        + goldWarmWhite * (coreLine * (0.24 + 0.20 * fresnel));
      litRgb += glowAdd;

      // Delicate twinkling 4-point starlight sparkles strictly inside the narrow champagne-gold stream
      float sparkleMask = clamp(coreLine * 0.90 + goldRibbon * 1.0, 0.0, 1.0);
      vec2 spUvA = wPos.xz * 4.2 + vec2(wPos.y * 3.8, -wPos.z * 1.3);
      vec2 spCellA = floor(spUvA);
      vec2 spLocalA = abs(fract(spUvA) - 0.5);
      float spRandA = goldHash21(spCellA);
      float spStarA = pow(max(0.0, 1.0 - (spLocalA.x + spLocalA.y) * 2.8), 2.4);
      float spTwinkleA = pow(0.5 + 0.5 * sin(uRevealTime * 8.0 + spRandA * 57.0), 2.2);
      float sparkleA = step(0.76, spRandA) * spStarA * spTwinkleA;

      vec2 spUvB = wPos.xz * 7.8 + vec2(wPos.y * 7.2 + 13.7, wPos.x * 2.1);
      vec2 spCellB = floor(spUvB);
      vec2 spLocalB = abs(fract(spUvB) - 0.5);
      float spRandB = goldHash21(spCellB + 29.3);
      float spStarB = pow(max(0.0, 1.0 - (spLocalB.x + spLocalB.y) * 3.0), 2.2);
      float spTwinkleB = pow(0.5 + 0.5 * sin(uRevealTime * 10.5 + spRandB * 71.0), 2.0);
      float sparkleB = step(0.78, spRandB) * spStarB * spTwinkleB;

      float sparkle = clamp((sparkleA * 1.25 + sparkleB * 0.95) * sparkleMask * spStrength, 0.0, 1.35);
      litRgb += mix(goldCream, goldWarmWhite, 0.78) * sparkle;

      gl_FragColor.rgb = clamp(litRgb, 0.0, 1.0);
    }
  }
`;

/**
 * Chain the multi-seed golden dewdrop reveal pass onto any lit Three.js material.
 * Idempotent per material instance and safe to compose with `useWorldUv`.
 */
export function withGoldReveal(mat: THREE.Material, uniforms: GoldRevealUniforms): void {
  if (goldRevealed.has(mat)) return;
  goldRevealed.add(mat);
  const prevCompile = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey?.bind(mat);

  mat.onBeforeCompile = (sh, renderer) => {
    prevCompile.call(mat, sh, renderer);
    sh.uniforms.uRevealProgress = uniforms.uRevealProgress as THREE.IUniform<number>;
    sh.uniforms.uRevealTime = uniforms.uRevealTime as THREE.IUniform<number>;
    sh.uniforms.uRevealMode = uniforms.uRevealMode as THREE.IUniform<number>;
    sh.uniforms.uGoldFade = uniforms.uGoldFade as THREE.IUniform<number>;
    sh.uniforms.uRevealSeeds = uniforms.uRevealSeeds as THREE.IUniform<THREE.Vector4[]>;
    sh.uniforms.uRevealBounds = uniforms.uRevealBounds as THREE.IUniform<THREE.Vector4>;
    sh.uniforms.uRevealStyle = uniforms.uRevealStyle as THREE.IUniform<THREE.Vector4>;
    sh.uniforms.uRevealFresnel = uniforms.uRevealFresnel as THREE.IUniform<number>;

    const vAnchor = sh.vertexShader.includes("#include <project_vertex>")
      ? "#include <project_vertex>"
      : "#include <worldpos_vertex>";
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vGoldWPos;\nvarying vec3 vGoldWNorm;")
      .replace(
        vAnchor,
        `${vAnchor}
#ifdef USE_INSTANCING
  vGoldWPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
  vec3 goldRawN = mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal;
  vGoldWNorm = length(goldRawN) > 1e-4 ? normalize(goldRawN) : vec3(0.0, 1.0, 0.0);
#else
  vGoldWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
  vec3 goldRawN = mat3(modelMatrix) * objectNormal;
  vGoldWNorm = length(goldRawN) > 1e-4 ? normalize(goldRawN) : vec3(0.0, 1.0, 0.0);
#endif`,
      );

    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\n${GOLD_FRAGMENT_HELPERS}`)
      .replace("#include <dithering_fragment>", `#include <dithering_fragment>\n${GOLD_FRAGMENT_BODY}`);
  };

  mat.customProgramCacheKey = () => `${prevKey ? prevKey() : ""}|gold-dewdrop-v3`;
  mat.needsUpdate = true;
}
