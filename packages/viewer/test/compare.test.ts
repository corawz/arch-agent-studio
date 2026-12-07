import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ModelingSession } from "@arch-agent-studio/core";
import { findErrorRepairPair } from "../src/model/compare.js";
import type { TraceStep } from "../src/model/steps.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPLAYS_DIR = path.join(HERE, "../replay-public/replays");
const FIXTURES_DIR = path.join(HERE, "fixtures");

function loadSteps(dir: string, file: string): TraceStep[] {
  return (JSON.parse(readFileSync(path.join(dir, file), "utf8")) as { steps: TraceStep[] }).steps;
}

describe("findErrorRepairPair", () => {
  it("detects the real step 6 -> step 7 error/repair pair in sydney-corner-cafe", () => {
    const steps = loadSteps(REPLAYS_DIR, "sydney-corner-cafe.json");
    const pair = findErrorRepairPair(steps);
    expect(pair).not.toBeNull();
    expect(pair!.errorStepIndex).toBe(5);
    expect(pair!.repairStepIndex).toBe(6);
    expect(pair!.errorCountBefore).toBe(1);
    expect(pair!.errorCountAfter).toBe(0);
    expect(pair!.fullyRepaired).toBe(true);
    expect(pair!.errorCodes).toEqual(["ROOM_OVERLAP"]);
    expect(pair!.repairToolName).toBe("modify_room");
    expect(pair!.repairArgsSummary).toContain("f2-bookshop");
    expect(pair!.repairArgsSummary).toContain("x=7.5");
    expect(pair!.repairArgsSummary).toContain("width=10.5");
  });

  it("returns null for recordings with zero errors throughout", () => {
    const steps = loadSteps(REPLAYS_DIR, "urban-courtyard-house.json");
    expect(findErrorRepairPair(steps)).toBeNull();
  });

  it("jumps past unchanged validate_layout steps to the full-repair step in office-block fixture", () => {
    const steps = loadSteps(FIXTURES_DIR, "office-block.json");
    const pair = findErrorRepairPair(steps);
    expect(pair).not.toBeNull();
    expect(pair!.errorStepIndex).toBe(1);
    expect(pair!.repairStepIndex).toBe(3);
    expect(pair!.errorCountBefore).toBe(2);
    expect(pair!.errorCountAfter).toBe(0);
    expect(pair!.errorCodes.sort()).toEqual(["OUT_OF_BOUNDS", "ROOM_OVERLAP"]);
    expect(pair!.repairToolName).toBe("modify_room");
    expect(pair!.repairArgsSummary).toContain("g-meeting");
  });

  it("falls back to partial error reduction when no later step reaches 0 errors", () => {
    const s = new ModelingSession();
    s.createBuilding({ name: "Partial", width: 10, depth: 10, floorsCount: 1 });
    s.addRoomsBatch(0, [
      { id: "r1", name: "R1", type: "office", x: 0, y: 0, width: 6, depth: 6 },
      { id: "r2", name: "R2", type: "office", x: 4, y: 0, width: 8, depth: 6 }, // overlap + oob (2 errors)
    ]);
    s.modifyRoom(0, "r2", { width: 6 }); // fixes oob, overlap remains (1 error)
    const pair = findErrorRepairPair(s.trace);
    expect(pair).not.toBeNull();
    expect(pair!.errorStepIndex).toBe(1);
    expect(pair!.repairStepIndex).toBe(2);
    expect(pair!.errorCountBefore).toBe(2);
    expect(pair!.errorCountAfter).toBe(1);
    expect(pair!.fullyRepaired).toBe(false);
  });

  it("returns null when errors are never reduced", () => {
    const s = new ModelingSession();
    s.createBuilding({ name: "Stuck", width: 10, depth: 10, floorsCount: 1 });
    s.addRoom(0, { id: "r1", name: "OOB", type: "office", x: 8, y: 0, width: 4, depth: 4 });
    s.validateLayout();
    expect(findErrorRepairPair(s.trace)).toBeNull();
  });
});
