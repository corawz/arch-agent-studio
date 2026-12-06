import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { BuildingSchema, validateBuilding } from "@arch-agent-studio/core";
import { buildFixture, fixtures, FIXTURE_LABEL } from "../scripts/make-fixtures.js";
import { parseReplay } from "../src/model/steps.js";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const read = (f: string) => JSON.parse(readFileSync(path.join(DIR, f), "utf8"));

describe("dev fixtures (test data, not shipped)", () => {
  const index = read("index.json") as { note: string; replays: { id: string; file: string; fixture: boolean; label: string }[] };

  it("there are two, both marked as dev fixtures in the catalogue and inside the file", () => {
    expect(index.replays.map((r) => r.id)).toEqual(["office-block", "community-hub"]);
    expect(index.note).toMatch(/not recordings of a model/);
    for (const r of index.replays) {
      expect(r).toMatchObject({ fixture: true, label: FIXTURE_LABEL });
      const doc = parseReplay(read(r.file));
      expect(doc.meta).toMatchObject({ fixture: true, label: FIXTURE_LABEL });
      expect(doc.sessionId).toMatch(/^dev-fixture-/);
    }
    expect(FIXTURE_LABEL).toBe("Dev Fixture — 非真实模型实验");
  });

  it("the committed files are exactly what the generator produces from the real engine", () => {
    for (const f of fixtures) expect(read(`${f.id}.json`), f.id).toEqual(JSON.parse(JSON.stringify(buildFixture(f))));
  });

  it("every snapshot is a valid Building and every stored report equals a fresh validation of it", () => {
    for (const r of index.replays) {
      for (const s of parseReplay(read(r.file)).steps) {
        if (!s.buildingSnapshot) continue;
        const b = BuildingSchema.parse(s.buildingSnapshot);
        expect(validateBuilding(b), `${r.id} step ${s.stepIndex}`).toEqual(s.validation);
      }
    }
  });

  it("fixture 1 tells the overlap + out-of-bounds -> repair -> more edits story on three floors", () => {
    const steps = parseReplay(read("office-block.json")).steps;
    const codes = (i: number) => steps[i]!.validation.issues.filter((x) => x.severity === "error").map((x) => x.code).sort();
    expect(steps[0]).toMatchObject({ toolName: "create_building" });
    expect(steps[0]!.buildingSnapshot!.floors).toHaveLength(3);
    expect(codes(1)).toEqual(["OUT_OF_BOUNDS", "ROOM_OVERLAP"]);
    expect(steps[3]).toMatchObject({ toolName: "modify_room", validation: { valid: true } });
    expect(steps.filter((s) => s.toolName === "modify_room").length).toBeGreaterThanOrEqual(5);
    expect(steps.some((s) => !s.ok && s.error?.code === "DUPLICATE_ROOM_ID")).toBe(true);
    expect(steps.at(-1)!.validation).toMatchObject({ valid: true, errorCount: 0 });
  });

  it("fixture 2 has an atrium, doors and windows on two floors, and opening errors that get repaired", () => {
    const steps = parseReplay(read("community-hub.json")).steps;
    const last = steps.at(-1)!;
    const rooms = last.buildingSnapshot!.floors.flatMap((f) => f.rooms);
    expect(last.buildingSnapshot!.floors).toHaveLength(2);
    expect(rooms.some((r) => r.type === "atrium")).toBe(true);
    const kinds = rooms.flatMap((r) => r.openings ?? []).map((o) => o.kind);
    expect(kinds).toContain("door");
    expect(kinds).toContain("window");
    expect(steps[1]!.validation.issues.map((i) => i.code)).toContain("OPENING_OUT_OF_WALL");
    expect(steps.filter((s) => s.validation.errorCount > 0).length).toBeGreaterThanOrEqual(3);
    expect(last.validation.valid).toBe(true);
  });
});
