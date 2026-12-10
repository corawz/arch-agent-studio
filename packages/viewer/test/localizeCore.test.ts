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

describe("localizeCore — validation issues (all 6 IssueCodes + stair/door)", () => {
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

  it("translates all issue codes accurately into zh-CN, zh-HK, and ca preserving room ids and numbers", () => {
    const codes = new Set(report.issues.map((i) => i.code));
    expect(codes).toEqual(
      new Set([
        "OUT_OF_BOUNDS",
        "ROOM_OVERLAP",
        "MIN_DIMENSION",
        "OPENING_OUT_OF_WALL",
        "DUPLICATE_ID",
        "DISCONNECTED_FLOOR_HINT",
        "STAIR_MISSING",
        "NO_DOOR_PATH",
      ]),
    );

    for (const loc of ["zh-CN", "zh-HK", "ca"] as const) {
      for (const issue of report.issues) {
        const msg = localizeIssueMessage(issue, loc);
        const sug = localizeIssueSuggestion(issue, loc);
        expect(msg, `${loc} msg for ${issue.code}`).not.toBe(issue.message);
        expect(sug, `${loc} sug for ${issue.code}`).not.toBe(issue.suggestion);
        for (const id of issue.roomIds) {
          expect(msg).toContain(id);
        }
      }
    }

    const overlap = report.issues.find((i) => i.code === "ROOM_OVERLAP")!;
    expect(localizeIssueMessage(overlap, "zh-CN")).toContain("重叠");
    expect(localizeIssueMessage(overlap, "zh-HK")).toContain("重疊");
    expect(localizeIssueMessage(overlap, "ca")).toContain("se solapen");
    expect(localizeIssueSuggestion(overlap, "zh-CN")).toContain("modify_room");
    expect(localizeIssueSuggestion(overlap, "ca")).toContain("modify_room");

    const oob = report.issues.find((i) => i.code === "OUT_OF_BOUNDS")!;
    expect(localizeIssueMessage(oob, "zh-CN")).toContain("东侧超出 2 m");
    expect(localizeIssueMessage(oob, "zh-HK")).toContain("東側超出 2 m");
    expect(localizeIssueMessage(oob, "zh-HK")).toContain("地塊");
    expect(localizeIssueMessage(oob, "zh-HK")).not.toContain("基地");
    expect(localizeIssueMessage(oob, "ca")).toContain("costat est en 2 m");

    // Verify no Taiwan-specific wording leaks in zh-HK core suggestions/messages
    const allHkCore = report.issues
      .flatMap((i) => [localizeIssueMessage(i, "zh-HK"), localizeIssueSuggestion(i, "zh-HK")])
      .join("\n");
    expect(allHkCore).not.toContain("呼叫");
    expect(allHkCore).not.toContain("基地");
    expect(allHkCore).not.toContain("公尺");
    expect(allHkCore).not.toContain("陣列");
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
    expect(localizeIssueSuggestion(custom, "zh-HK")).toBe("Custom unrecognized suggestion");
    expect(localizeIssueSuggestion(custom, "ca")).toBe("Custom unrecognized suggestion");
  });
});

describe("localizeCore — step summaries & real recordings", () => {
  it("translates all core ModelingSession step types and refused calls in zh-CN / zh-HK / ca", () => {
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
      expect(localizeStepSummary(step, "zh-HK")).not.toBe(step.summary);
      expect(localizeStepSummary(step, "ca")).not.toBe(step.summary);
      expect(localizeStepSummary(step, "zh-HK")).not.toContain("呼叫");
    }

    const refused = s.trace.find((st) => !st.ok)!;
    expect(localizeStepDisplay(refused, "en")).toBe(refused.error?.message);
    expect(localizeStepDisplay(refused, "zh-CN")).toContain("已存在");
    expect(localizeStepDisplay(refused, "zh-HK")).toContain("已存在");
    expect(localizeStepDisplay(refused, "ca")).toContain("ja existeix");
    expect(localizeCoreErrorMessage("There is no building yet.", "zh-HK")).toContain("當前尚未建立");
    expect(localizeCoreErrorMessage("There is no building yet.", "ca")).toBe("Encara no hi ha cap edifici.");
  });

  it("translates every single step summary across all 4 bundled real recordings in zh-CN, zh-HK, and ca", () => {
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
        const hk = localizeStepSummary(step, "zh-HK");
        const ca = localizeStepSummary(step, "ca");
        expect(cn, `${file} step ${step.stepIndex} zh-CN`).not.toBe(step.summary);
        expect(hk, `${file} step ${step.stepIndex} zh-HK`).not.toBe(step.summary);
        expect(ca, `${file} step ${step.stepIndex} ca`).not.toBe(step.summary);
      }
    }
  });
});

describe("localizeCore — stair and door-path warnings (P1-1)", () => {
  const room = (id: string, type: string, x: number, y: number, width: number, depth: number, openings: unknown[] = []) =>
    ({ id, name: id, type, x, y, width, depth, openings }) as Building["floors"][number]["rooms"][number];
  const b: Building = {
    id: "stairs",
    name: "Stairs",
    footprint: { width: 30, depth: 20 },
    floorHeight: 3.2,
    floors: [
      { level: 0, name: "1F", rooms: [
        room("s0", "stair", 0, 0, 3, 6),
        room("hall", "lobby", 3, 0, 20, 10, [{ id: "d1", kind: "door", wall: "west", offset: 1, width: 1 }, { id: "in", kind: "door", wall: "south", offset: 2, width: 1 }]),
        room("shut", "office", 23, 0, 4, 4),
      ] },
      { level: 1, name: "2F", rooms: [room("s1", "stair", 10, 10, 3, 6), room("up", "office", 13, 10, 4, 4)] },
      { level: 2, name: "3F", rooms: [room("loft", "studio", 0, 0, 4, 4)] },
      { level: 3, name: "4F", rooms: [room("roof", "studio", 0, 0, 4, 4)] },
    ],
  };
  const issues = validateBuilding(b).issues.filter((i) =>
    ["STAIR_MISSING", "STAIR_MISALIGNED", "SINGLE_STAIR_LARGE_FLOOR", "NO_DOOR_PATH"].includes(i.code));

  it("covers all four codes and translates every message and suggestion across zh-CN, zh-HK, and ca", () => {
    expect(new Set(issues.map((i) => i.code))).toEqual(
      new Set(["STAIR_MISSING", "STAIR_MISALIGNED", "SINGLE_STAIR_LARGE_FLOOR", "NO_DOOR_PATH"]));
    for (const loc of ["zh-CN", "zh-HK", "ca"] as const) {
      for (const i of issues) {
        const msg = localizeIssueMessage(i, loc);
        expect(msg, `${loc}: ${i.message}`).not.toBe(i.message);
        expect(localizeIssueSuggestion(i, loc), `${loc}: ${i.suggestion}`).not.toBe(i.suggestion);
        if (loc === "ca") {
          expect(msg).toContain(`planta ${i.floorLevel}`);
        } else {
          expect(msg).toContain(`第 ${i.floorLevel} `);
        }
        if (i.code === "NO_DOOR_PATH") for (const id of i.roomIds) expect(msg).toContain(id);
      }
    }
  });

  it("the entry-floor 'no outside door' and the area-based single-stair messages translate too", () => {
    const flat: Building = {
      ...b,
      floors: [
        { level: 0, name: "1F", rooms: [room("s0", "stair", 0, 0, 3, 6), room("big", "lobby", 3, 0, 20, 12, [{ id: "d", kind: "door", wall: "west", offset: 7, width: 1 }, { id: "to-s0", kind: "door", wall: "west", offset: 2, width: 1 }])] },
        { level: 1, name: "2F", rooms: [room("s1", "stair", 0, 0, 3, 6)] },
      ],
    };
    const closed: Building = {
      ...b,
      floors: [{ level: 0, name: "1F", rooms: [room("a", "lobby", 0, 0, 4, 4, [{ id: "d", kind: "door", wall: "east", offset: 1, width: 1 }]), room("c", "office", 4, 0, 4, 4)] }],
    };
    const got = [...validateBuilding(flat).issues, ...validateBuilding(closed).issues]
      .filter((i) => i.code === "SINGLE_STAIR_LARGE_FLOOR" || i.code === "NO_DOOR_PATH");
    expect(got.map((i) => i.code).sort()).toEqual(["NO_DOOR_PATH", "SINGLE_STAIR_LARGE_FLOOR"]);
    expect(got.find((i) => i.code === "NO_DOOR_PATH")!.details).toEqual({ entrances: [] });
    for (const i of got) {
      expect(localizeIssueMessage(i, "zh-CN")).not.toBe(i.message);
      expect(localizeIssueMessage(i, "zh-HK")).not.toBe(i.message);
      expect(localizeIssueMessage(i, "ca")).not.toBe(i.message);
    }
  });
});
