import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Building } from "@arch-agent-studio/core";
import {
  addSandboxRoom,
  autoRepairLayout,
  buildExportPayload,
  createPresetSession,
  createSessionFromBuilding,
  deleteSandboxRoom,
  triggerViolation,
  updateSandboxRoom,
  type ViolationKind,
} from "../src/model/sandbox.js";
import type { TraceStep } from "../src/model/steps.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SYDNEY_PATH = path.join(HERE, "../replay-public/replays/sydney-corner-cafe.json");

function loadSydneyFinalBuilding(): Building {
  const doc = JSON.parse(readFileSync(SYDNEY_PATH, "utf8")) as { steps: TraceStep[] };
  return doc.steps.at(-1)!.buildingSnapshot!;
}

describe("sandbox — ModelingSession wrapper, CRUD, violations, deterministic auto-repair, exports", () => {
  it("initializes a valid 2-storey preset building and supports add / modify / delete room", () => {
    const session = createPresetSession();
    expect(session.building).not.toBeNull();
    expect(session.building!.floors).toHaveLength(2);
    expect(session.validation.valid).toBe(true);
    expect(session.validation.errorCount).toBe(0);

    const added = addSandboxRoom(session, {
      floorLevel: 1,
      name: "Roof Terrace",
      type: "courtyard",
      x: 0,
      y: 0,
      width: 3,
      depth: 3,
    });
    expect(added.ok).toBe(true);
    const addedId = String((added.step.args as { id: string }).id);
    expect(session.validation.errorCount).toBeGreaterThan(0); // overlaps f2-lounge

    const updated = updateSandboxRoom(session, 1, addedId, { name: "Updated Terrace" });
    expect(updated.ok).toBe(true);

    const deleted = deleteSandboxRoom(session, 1, addedId);
    expect(deleted.ok).toBe(true);
    expect(session.validation.valid).toBe(true);
  });

  it("imports a real replay building cleanly into an editable session", () => {
    const sydney = loadSydneyFinalBuilding();
    const session = createSessionFromBuilding(sydney);
    expect(session.building!.name).toBe(sydney.name);
    expect(session.building!.floors).toHaveLength(sydney.floors.length);
    expect(session.validation.valid).toBe(true);
  });

  const violations: ViolationKind[] = [
    "ROOM_OVERLAP",
    "OUT_OF_BOUNDS",
    "MIN_DIMENSION",
    "OPENING_OUT_OF_WALL",
  ];

  for (const kind of violations) {
    it(`triggers ${kind} on preset building and repairs it to 0 errors via rule-engine modify_room`, () => {
      const session = createPresetSession();
      const triggered = triggerViolation(session, kind);
      expect(triggered).not.toBeNull();
      expect(triggered!.ok).toBe(true);
      expect(session.validation.valid).toBe(false);
      expect(session.validation.issues.some((i) => i.code === kind)).toBe(true);

      const repair = autoRepairLayout(session);
      expect(repair.repaired).toBe(true);
      expect(repair.remainingErrors).toBe(0);
      expect(repair.stepsApplied).toBeGreaterThan(0);
      expect(repair.stepsApplied).toBeLessThanOrEqual(8);
      expect(repair.steps.every((st) => st.toolName === "modify_room")).toBe(true);
      expect(session.validation.valid).toBe(true);
    });

    it(`triggers ${kind} on imported sydney-corner-cafe and repairs it to 0 errors`, () => {
      const session = createSessionFromBuilding(loadSydneyFinalBuilding());
      const triggered = triggerViolation(session, kind);
      expect(triggered).not.toBeNull();
      expect(session.validation.issues.some((i) => i.code === kind)).toBe(true);

      const repair = autoRepairLayout(session);
      expect(repair.repaired).toBe(true);
      expect(repair.remainingErrors).toBe(0);
      expect(session.validation.valid).toBe(true);
    });
  }

  it("repairs multiple simultaneous violations within the 8-step cap without infinite looping", () => {
    const session = createPresetSession();
    triggerViolation(session, "OUT_OF_BOUNDS");
    triggerViolation(session, "MIN_DIMENSION");
    triggerViolation(session, "OPENING_OUT_OF_WALL");
    expect(session.validation.errorCount).toBeGreaterThanOrEqual(3);

    const repair = autoRepairLayout(session, 8);
    expect(repair.repaired).toBe(true);
    expect(repair.remainingErrors).toBe(0);
    expect(repair.stepsApplied).toBeLessThanOrEqual(8);
    expect(session.validation.valid).toBe(true);
  });

  it("exports valid glTF 2.0 and Building JSON payloads", () => {
    const session = createPresetSession();
    const building = session.building!;

    const gltfPayload = buildExportPayload(building, "gltf");
    expect(gltfPayload.filename).toBe("corner-caf-sandbox.gltf");
    expect(gltfPayload.mimeType).toBe("model/gltf+json");
    const gltf = JSON.parse(gltfPayload.content) as { asset: { version: string }; nodes: unknown[] };
    expect(gltf.asset.version).toBe("2.0");
    expect(gltf.nodes.length).toBeGreaterThan(5);

    const jsonPayload = buildExportPayload(building, "json");
    expect(jsonPayload.filename).toBe("corner-caf-sandbox.json");
    expect(jsonPayload.mimeType).toBe("application/json");
    const parsed = JSON.parse(jsonPayload.content) as Building;
    expect(parsed.name).toBe(building.name);
    expect(parsed.floors).toHaveLength(2);
  });
});
