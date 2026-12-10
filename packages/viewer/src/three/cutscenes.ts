/**
 * Declarative manifest of pre-rendered showcase cutscenes (Genshin-style smooth intro handoff).
 *
 * Showcase cases listed here play a lightweight muted `<video>` intro while the 3D scene
 * loads textures and assets silently underneath, then cross-fade smoothly into live interactive 3D.
 * Live MCP mode, Free Build sandbox, and unlisted cases automatically use the live golden-dewdrop shader.
 */

export interface ShowcaseCutscene {
  caseId: string;
  /** Relative URL resolved against the built site base (`./cutscenes/<slug>.webm`). */
  videoUrl: string;
  /** Short semantic label key for telemetry / aria / extension. */
  labelKey: string;
}

export const SHOWCASE_CUTSCENES: Readonly<Record<string, ShowcaseCutscene>> = {
  "sydney-corner-cafe": {
    caseId: "sydney-corner-cafe",
    videoUrl: "./cutscenes/sydney-corner-cafe.webm",
    labelKey: "sydney",
  },
};

export function getShowcaseCutscene(caseId: string | null | undefined): ShowcaseCutscene | null {
  if (!caseId || typeof caseId !== "string") return null;
  if (!Object.prototype.hasOwnProperty.call(SHOWCASE_CUTSCENES, caseId)) return null;
  return SHOWCASE_CUTSCENES[caseId] ?? null;
}
