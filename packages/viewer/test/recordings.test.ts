import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { BuildingSchema, validateBuilding, type ValidationReport } from "@arch-agent-studio/core";
import { parseReplay } from "../src/model/steps.js";

/** The replays shipped with the static site: real recorded sessions, never dev fixtures. */
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../replay-public/replays");
const text = (f: string) => readFileSync(path.join(DIR, f), "utf8");
const IDS = ["sydney-corner-cafe", "urban-courtyard-house", "arch-studio-gallery", "community-library-hub"];
const BY = "Claude Code + Fable 5.2";

/**
 * Checks added after the recordings were made (P1-1, stairs and door paths). The recordings are kept
 * exactly as recorded (D-007), so a fresh validation is compared with these warnings taken out.
 */
const LATER_CODES = new Set(["STAIR_MISSING", "STAIR_MISALIGNED", "SINGLE_STAIR_LARGE_FLOOR", "NO_DOOR_PATH"]);
function asRecorded(r: ValidationReport): ValidationReport {
  const issues = r.issues.filter((x) => !LATER_CODES.has(x.code));
  return { ...r, issues, warningCount: issues.filter((x) => x.severity === "warning").length };
}

describe("bundled replays (real recordings)", () => {
  const index = JSON.parse(text("index.json")) as { note: string; replays: Record<string, unknown>[] };

  it("the catalogue lists exactly the four recordings and nothing else is shipped", () => {
    expect(index.replays.map((r) => r.id)).toEqual(IDS);
    expect(readdirSync(DIR).sort()).toEqual(["index.json", ...IDS.map((id) => `${id}.json`)].sort());
    expect(index.note).toMatch(/Real recordings/);
  });

  it("each is marked as a real recording with its source, in the catalogue and inside the file", () => {
    for (const r of index.replays) {
      expect(r).toMatchObject({ fixture: false, recordedBy: BY, file: `${String(r.id)}.json` });
      expect(r).not.toHaveProperty("label");
      const doc = parseReplay(JSON.parse(text(String(r.file))));
      expect(doc.meta).toMatchObject({ fixture: false, recordedBy: BY, title: r.title, description: r.description, prompt: r.prompt });
      expect(doc.meta!.recordedAt).toBe(doc.startedAt);
      expect(doc.meta!.prompt!.length).toBeGreaterThan(40);
      expect(doc.sessionId).not.toMatch(/fixture/);
      expect(doc.steps.length).toBe(doc.stepCount);
      expect(doc.steps.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("every snapshot is a valid Building, every stored report equals a fresh validation, and each ends clean", () => {
    for (const id of IDS) {
      const steps = parseReplay(JSON.parse(text(`${id}.json`))).steps;
      steps.forEach((s, i) => {
        expect(s.stepIndex, id).toBe(i);
        if (!s.buildingSnapshot) return;
        expect(asRecorded(validateBuilding(BuildingSchema.parse(s.buildingSnapshot))), `${id} step ${i}`).toEqual(s.validation);
      });
      expect(steps[0]!.toolName).toBe("create_building");
      expect(steps.at(-1)!.validation, id).toMatchObject({ valid: true, errorCount: 0 });
    }
  });

  it("the footprints and storey counts are the ones the prompts asked for", () => {
    const want: Record<string, [number, number, number, number]> = {
      "sydney-corner-cafe": [18, 14, 3, 3.4], "urban-courtyard-house": [12, 10, 2, 3.0],
      "arch-studio-gallery": [22, 16, 3, 3.6], "community-library-hub": [20, 14, 2, 3.5],
    };
    for (const id of IDS) {
      const b = parseReplay(JSON.parse(text(`${id}.json`))).steps.at(-1)!.buildingSnapshot!;
      expect([b.footprint.width, b.footprint.depth, b.floors.length, b.floorHeight], id).toEqual(want[id]);
    }
  });

  it("nothing private leaked into the shipped files: no absolute paths, e-mail or network addresses, or credentials", () => {
    for (const f of readdirSync(DIR)) {
      const t = text(f);
      expect(t, f).not.toMatch(/\/(var|root|home|opt|tmp|etc|usr)\//i);
      expect(t, f).not.toMatch(/ghp_|github_pat|sk-[a-z0-9]|bearer|token|password|secret|api[_-]?key/i);
      expect(t, f).not.toMatch(/[\w.-]+@[\w-]+\.[a-z]{2,}|https?:\/\/|\b\d{1,3}(\.\d{1,3}){3}\b/i); // e-mail, URL, IP address
    }
  });
});
