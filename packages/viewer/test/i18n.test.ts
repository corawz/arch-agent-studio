import { describe, expect, it } from "vitest";
import { OPENING_KINDS, ROOM_TYPES, WALLS, type IssueCode } from "@arch-agent-studio/core";
import { LOCALES, MESSAGES, detectInitialLocale, normalizeLocale, parseLangParam } from "../src/i18n/messages.js";

describe("i18n locale normalization & auto-detection", () => {
  it("normalizes English, Simplified Chinese, Hong Kong Traditional Chinese, and Catalan variants accurately", () => {
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("en-US")).toBe("en");
    expect(normalizeLocale("en_AU")).toBe("en");

    expect(normalizeLocale("zh")).toBe("zh-CN");
    expect(normalizeLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeLocale("zh_cn")).toBe("zh-CN");
    expect(normalizeLocale("zh-SG")).toBe("zh-CN");
    expect(normalizeLocale("zh-Hans")).toBe("zh-CN");
    expect(normalizeLocale("zh-Hans-CN")).toBe("zh-CN");
    expect(normalizeLocale("cn")).toBe("zh-CN");
    expect(normalizeLocale("hans")).toBe("zh-CN");

    expect(normalizeLocale("zh-HK")).toBe("zh-HK");
    expect(normalizeLocale("zh-MO")).toBe("zh-HK");
    expect(normalizeLocale("zh-TW")).toBe("zh-HK");
    expect(normalizeLocale("zh-Hant")).toBe("zh-HK");
    expect(normalizeLocale("zh-Hant-TW")).toBe("zh-HK");
    expect(normalizeLocale("zh-Hant-HK")).toBe("zh-HK");
    expect(normalizeLocale("tw")).toBe("zh-HK");
    expect(normalizeLocale("hk")).toBe("zh-HK");
    expect(normalizeLocale("hant")).toBe("zh-HK");

    expect(normalizeLocale("ca")).toBe("ca");
    expect(normalizeLocale("ca-ES")).toBe("ca");
    expect(normalizeLocale("ca-AD")).toBe("ca");
    expect(normalizeLocale("ca-ES-valencia")).toBe("ca");
    expect(normalizeLocale("catalan")).toBe("ca");
    expect(normalizeLocale("catala")).toBe("ca");
    expect(normalizeLocale("Català")).toBe("ca");

    expect(normalizeLocale("fr-FR")).toBeNull();
    expect(normalizeLocale("")).toBeNull();
    expect(normalizeLocale(undefined)).toBeNull();
  });

  it("parses ?lang=, #lang=, and hash query parameters safely", () => {
    expect(parseLangParam("?case=sydney-corner-cafe&lang=zh-CN", "")).toBe("zh-CN");
    expect(parseLangParam("", "#lang=zh-HK")).toBe("zh-HK");
    expect(parseLangParam("", "#lang=zh-TW")).toBe("zh-HK");
    expect(parseLangParam("", "#/view?lang=ca-ES")).toBe("ca");
    expect(parseLangParam("?lang=en-GB", "#lang=zh-CN")).toBe("en");
    expect(parseLangParam("?lang=klingon", "")).toBeNull();
  });

  it("resolves priority: URL param > saved preference > navigator.languages > fallback en", () => {
    expect(
      detectInitialLocale({
        search: "?lang=zh-TW",
        stored: "zh-CN",
        navigatorLanguages: ["en-US"],
      }),
    ).toBe("zh-HK");

    expect(
      detectInitialLocale({
        search: "",
        stored: "zh-TW",
        navigatorLanguages: ["en-US"],
      }),
    ).toBe("zh-HK");

    expect(
      detectInitialLocale({
        search: "",
        stored: "zh-CN",
        navigatorLanguages: ["en-US", "zh-HK"],
      }),
    ).toBe("zh-CN");

    expect(
      detectInitialLocale({
        search: "",
        stored: null,
        navigatorLanguages: ["fr-FR", "zh-HK", "en-US"],
      }),
    ).toBe("zh-HK");

    expect(
      detectInitialLocale({
        search: "",
        stored: null,
        navigatorLanguages: ["fr-FR", "zh-TW", "en-US"],
      }),
    ).toBe("zh-HK");

    expect(
      detectInitialLocale({
        search: "",
        stored: null,
        navigatorLanguages: ["ca-ES", "es-ES", "en-US"],
      }),
    ).toBe("ca");

    expect(
      detectInitialLocale({
        search: "",
        stored: null,
        navigatorLanguages: [],
        navigatorLanguage: "zh-CN",
      }),
    ).toBe("zh-CN");

    expect(
      detectInitialLocale({
        search: "",
        stored: null,
        navigatorLanguages: ["fr", "de-DE"],
      }),
    ).toBe("en");
  });
});

describe("i18n dictionaries completeness & authenticity", () => {
  const validationCodes: IssueCode[] = [
    "OUT_OF_BOUNDS",
    "ROOM_OVERLAP",
    "MIN_DIMENSION",
    "OPENING_OUT_OF_WALL",
    "DUPLICATE_ID",
    "DISCONNECTED_FLOOR_HINT",
    "STAIR_MISSING",
    "STAIR_MISALIGNED",
    "SINGLE_STAIR_LARGE_FLOOR",
    "NO_DOOR_PATH",
  ];
  const recordingIds = [
    "sydney-corner-cafe",
    "urban-courtyard-house",
    "arch-studio-gallery",
    "community-library-hub",
  ];

  it("defines non-empty translations for every string key, room type, opening, issue code, and recording across all 4 locales", () => {
    expect(LOCALES).toEqual(["en", "zh-CN", "zh-HK", "ca"]);

    for (const loc of LOCALES) {
      const m = MESSAGES[loc];
      expect(m.appTitle.length).toBeGreaterThan(0);
      expect(m.gridScale(1)).toContain("1 m");

      for (const [key, val] of Object.entries(m)) {
        if (typeof val === "string") {
          expect(val.trim().length, `${loc}.${key} should be non-empty`).toBeGreaterThan(0);
        }
      }

      for (const rt of ROOM_TYPES) expect(m.roomType(rt).length).toBeGreaterThan(0);
      for (const k of OPENING_KINDS) {
        for (const w of WALLS) expect(m.openingItem(k, w).length).toBeGreaterThan(0);
      }
      for (const code of validationCodes) {
        const tag = m.issueCodeTag(code);
        expect(typeof tag).toBe("string");
        if (loc !== "en") expect(tag.trim().length, `${loc} issueCodeTag(${code})`).toBeGreaterThan(0);
      }
      for (const id of recordingIds) {
        if (loc !== "en") expect(m.replayTitle(id, "fallback")).not.toBe("fallback");
      }
    }
  });

  it("uses authentic Hong Kong Traditional Chinese vocabulary without Taiwan-specific wording in zh-HK", () => {
    const hk = MESSAGES["zh-HK"];
    const collected: string[] = [];
    for (const val of Object.values(hk)) {
      if (typeof val === "string") collected.push(val);
      else if (val && typeof val === "object") {
        for (const inner of Object.values(val)) {
          if (typeof inner === "string") collected.push(inner);
        }
      }
    }
    for (const rt of ROOM_TYPES) collected.push(hk.roomType(rt));
    for (const code of validationCodes) collected.push(hk.issueCodeTag(code));
    for (const id of recordingIds) collected.push(hk.replayTitle(id, ""));
    collected.push(
      hk.validationErrorsBadge(2),
      hk.validationValidBadge(1),
      hk.roomsTooltip(3),
      hk.floorErrorsAria(2),
      hk.floorNumber(1),
      hk.floorLine("1F", 0),
      hk.cornerCoords(1, 2),
      hk.stepOfValueText(1, 5),
      hk.recordedWith("Agent", "2026-12-06"),
      hk.errorCountShort(2),
      hk.gridScale(1),
      hk.compareErrorBtn(6, 1),
      hk.compareRepairBtn(7, true, 0),
      hk.autoRepairDone(2, 0),
    );

    const allHkText = collected.join("\n");
    const forbiddenTwTerms = [
      "呼叫",
      "點選",
      "檢視",
      "資訊",
      "紀錄",
      "此筆",
      "一筆",
      "收合",
      "略過",
      "拖曳",
      "套用",
      "連線",
      "分頁",
      "重新整理",
      "基地",
      "權杖",
      "雪梨",
      "公尺",
    ];
    for (const term of forbiddenTwTerms) {
      expect(allHkText, `zh-HK should not contain Taiwan wording "${term}"`).not.toContain(term);
    }

    expect(hk.langName["zh-HK"]).toBe("繁體中文（香港）");
    expect(hk.waitingCreateBuilding).toContain("調用");
    expect(hk.tapRoomHint).toContain("點擊");
    expect(hk.collapsePanel).toBe("收起面板");
    expect(hk.cutsceneSkip).toBe("跳過");
    expect(hk.violationOutOfBounds).toBe("超出地塊");
    expect(hk.replayTitle("sydney-corner-cafe", "")).toContain("悉尼");
  });

  it("provides substantive Catalan translations distinct from English across UI strings", () => {
    const ca = MESSAGES.ca;
    const en = MESSAGES.en;
    expect(ca.langShort.ca).toBe("CA");
    expect(ca.langName.ca).toBe("Català");
    expect(ca.staticReplayDemo).not.toBe(en.staticReplayDemo);
    expect(ca.workspaceDemo).not.toBe(en.workspaceDemo);
    expect(ca.workspaceBuild).not.toBe(en.workspaceBuild);
    expect(ca.autoRepairBtn).not.toBe(en.autoRepairBtn);
    expect(ca.allGeometryChecksPass).not.toBe(en.allGeometryChecksPass);
    expect(ca.roomType("lobby")).toBe("Vestíbul");
    expect(ca.roomType("courtyard")).toBe("Pati");
    expect(ca.openingItem("door", "south")).toBe("porta a la paret sud");
    expect(ca.replayTitle("sydney-corner-cafe", "")).toContain("Cafeteria");
  });
});
