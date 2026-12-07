import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ModelingSession, validateBuilding, type Building, type ValidationIssue } from "@arch-agent-studio/core";
import {
  localizeCoreErrorMessage,
  localizeIssueMessage,
  localizeIssueSuggestion,
  localizeStepDisplay,
  localizeStepSummary,
} from "../src/i18n/localizeCore.js";
import type { TraceStep } from "../src/model/steps.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPLAYS_DIR = path.join(HERE, "../replay-public/replays");

describe("localizeCore — validation issues (all 6 IssueCodes)", () => {
  const brokenBuilding: Building = {
    id: "test-b",
    name: "Test Building",
    footprint: { width: 10, depth: 10 },
    floorHeight: 3.2,
    floors: [
      {
        level: 0,
        name: "1F",
        rooms: [
          {
            id: "r-oob",
            name: "OOB",
            type: "office",
            x: 8,
            y: 0,
            width: 4,
            depth: 4,
            openings: [
              { id: "o1", kind: "window", wall: "north", offset: 3, width: 2 },
              { id: "o2", kind: "door", wall: "south", offset: 0.5, width: 1.5 },
              { id: "o3", kind: "window", wall: "south", offset: 1.0, width: 1.5 },
            ],
          },
          {
            id: "r-overlap",
            name: "Overlap",
            type: "meeting",
            x: 6,
            y: 0,
            width: 3,
            depth: 4,
          },
          {
            id: "r-narrow",
            name: "Narrow",
            type: "utility",
            x: 0,
            y: 0,
            width: 0.9,
            depth: 2,
          },
          {
            id: "r-dup-op",
            name: "DupOp",
            type: "office",
            x: 0,
            y: 6,
            width: 3,
            depth: 3,
            openings: [
              { id: "d1", kind: "door", wall: "west", offset: 0.2, width: 0.8 },
              { id: "d1", kind: "window", wall: "east", offset: 0.2, width: 0.8 },
            ],
          },
        ],
      },
      {
        level: 1,
        name: "2F",
        rooms: [
          {
            id: "r-oob", // duplicate room id across floors
            name: "DupRoom",
            type: "lobby",
            x: 0,
            y: 0,
            width: 4,
            depth: 4,
          },
        ],
      },
      {
        level: 1, // duplicate floor level
        name: "2F dup",
        rooms: [],
      },
    ],
  };

  const report = validateBuilding(brokenBuilding);

  it("keeps English messages and suggestions byte-for-byte identical", () => {
    for (const issue of report.issues) {
      expect(localizeIssueMessage(issue, "en")).toBe(issue.message);
      expect(localizeIssueSuggestion(issue, "en")).toBe(issue.suggestion);
    }
  });

  it("translates all 6 issue codes accurately into zh-CN and zh-TW preserving room ids and numbers", () => {
    const codes = new Set(report.issues.map((i) => i.code));
    expect(codes).toEqual(
      new Set([
        "OUT_OF_BOUNDS",
        "ROOM_OVERLAP",
        "MIN_DIMENSION",
        "OPENING_OUT_OF_WALL",
        "DUPLICATE_ID",
        "DISCONNECTED_FLOOR_HINT",
      ]),
    );

    for (const loc of ["zh-CN", "zh-TW"] as const) {
      for (const issue of report.issues) {
        const msg = localizeIssueMessage(issue, loc);
        const sug = localizeIssueSuggestion(issue, loc);
        expect(msg).not.toBe(issue.message);
        expect(sug).not.toBe(issue.suggestion);
        for (const id of issue.roomIds) {
          expect(msg).toContain(id);
        }
      }
    }

    const overlap = report.issues.find((i) => i.code === "ROOM_OVERLAP")!;
    expect(localizeIssueMessage(overlap, "zh-CN")).toContain("重叠");
    expect(localizeIssueMessage(overlap, "zh-TW")).toContain("重疊");
    expect(localizeIssueSuggestion(overlap, "zh-CN")).toContain("modify_room");

    const oob = report.issues.find((i) => i.code === "OUT_OF_BOUNDS")!;
    expect(localizeIssueMessage(oob, "zh-CN")).toContain("东侧超出 2 m");
    expect(localizeIssueMessage(oob, "zh-TW")).toContain("東側超出 2 m");
  });

  it("falls back to original string for unrecognized custom messages", () => {
    const custom: ValidationIssue = {
      code: "OUT_OF_BOUNDS",
      severity: "error",
      floorLevel: 0,
      roomIds: ["x"],
      message: "Custom unrecognized message",
      suggestion: "Custom unrecognized suggestion",
    };
    expect(localizeIssueMessage(custom, "zh-CN")).toBe("Custom unrecognized message");
    expect(localizeIssueSuggestion(custom, "zh-TW")).toBe("Custom unrecognized suggestion");
  });
});

describe("localizeCore — step summaries & real recordings", () => {
  it("translates all core ModelingSession step types and refused calls in zh-CN / zh-TW", () => {
    const s = new ModelingSession({ now: () => 1700000000000 });
    s.createBuilding({ name: "Test Cafe", width: 14, depth: 10, floorsCount: 2 });
    s.upsertFloor({ level: 1, name: "2F Lounge" });
    s.addRoomsBatch(0, [
      { id: "r1", name: "Hall", type: "lobby", x: 0, y: 0, width: 6, depth: 6 },
      { id: "r2", name: "Cafe", type: "other", x: 4, y: 0, width: 6, depth: 6 },
    ]);
    s.modifyRoom(0, "r2", { x: 6, width: 6 });
    s.addRoom(0, { id: "r1", name: "Dup", type: "office", x: 0, y: 6, width: 3, depth: 3 }); // refused
    s.deleteRoom(0, "r2");
    s.validateLayout();
    s.recordRead("get_scene_state", {}, "Read scene state");
    s.recordRead("export_scene", { format: "gltf" }, "Exported gltf to a file (2048 bytes)");

    for (const step of s.trace) {
      expect(localizeStepSummary(step, "en")).toBe(step.summary);
      expect(localizeStepSummary(step, "zh-CN")).not.toBe(step.summary);
      expect(localizeStepSummary(step, "zh-TW")).not.toBe(step.summary);
    }

    const refused = s.trace.find((st) => !st.ok)!;
    expect(localizeStepDisplay(refused, "en")).toBe(refused.error?.message);
    expect(localizeStepDisplay(refused, "zh-CN")).toContain("已存在");
    expect(localizeCoreErrorMessage("There is no building yet.", "zh-TW")).toContain("尚未建立");
  });

  it("translates every single step summary across all 4 bundled real recordings", () => {
    const files = [
      "sydney-corner-cafe.json",
      "urban-courtyard-house.json",
      "arch-studio-gallery.json",
      "community-library-hub.json",
    ];
    for (const file of files) {
      const doc = JSON.parse(readFileSync(path.join(REPLAYS_DIR, file), "utf8")) as { steps: TraceStep[] };
      for (const step of doc.steps) {
        expect(localizeStepSummary(step, "en")).toBe(step.summary);
        const cn = localizeStepSummary(step, "zh-CN");
        const tw = localizeStepSummary(step, "zh-TW");
        expect(cn, `${file} step ${step.stepIndex} zh-CN`).not.toBe(step.summary);
        expect(tw, `${file} step ${step.stepIndex} zh-TW`).not.toBe(step.summary);
      }
    }
  });
});
