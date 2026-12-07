import { describe, expect, it } from "vitest";
import { OPENING_KINDS, ROOM_TYPES, WALLS, type IssueCode } from "@arch-agent-studio/core";
import { LOCALES, MESSAGES, detectInitialLocale, normalizeLocale, parseLangParam } from "../src/i18n/messages.js";

describe("i18n locale normalization & auto-detection", () => {
  it("normalizes English, Simplified Chinese, and Traditional Chinese variants accurately", () => {
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("en-US")).toBe("en");
    expect(normalizeLocale("en_AU")).toBe("en");

    expect(normalizeLocale("zh")).toBe("zh-CN");
    expect(normalizeLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeLocale("zh_cn")).toBe("zh-CN");
    expect(normalizeLocale("zh-SG")).toBe("zh-CN");
    expect(normalizeLocale("zh-Hans")).toBe("zh-CN");
    expect(normalizeLocale("zh-Hans-CN")).toBe("zh-CN");

    expect(normalizeLocale("zh-TW")).toBe("zh-TW");
    expect(normalizeLocale("zh-HK")).toBe("zh-TW");
    expect(normalizeLocale("zh-MO")).toBe("zh-TW");
    expect(normalizeLocale("zh-Hant")).toBe("zh-TW");
    expect(normalizeLocale("zh-Hant-TW")).toBe("zh-TW");
    expect(normalizeLocale("zh-Hant-HK")).toBe("zh-TW");

    expect(normalizeLocale("fr-FR")).toBeNull();
    expect(normalizeLocale("")).toBeNull();
    expect(normalizeLocale(undefined)).toBeNull();
  });

  it("parses ?lang= and #lang= URL parameters safely", () => {
    expect(parseLangParam("?case=sydney-corner-cafe&lang=zh-CN", "")).toBe("zh-CN");
    expect(parseLangParam("", "#lang=zh-HK")).toBe("zh-TW");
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
    ).toBe("zh-TW");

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
    ).toBe("zh-TW");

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
        navigatorLanguages: ["ja-JP", "de-DE"],
      }),
    ).toBe("en");
  });
});

describe("i18n dictionaries completeness", () => {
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

  it("defines non-empty translations for all room types, walls, openings, and 4 recordings across 3 locales", () => {
    for (const loc of LOCALES) {
      const m = MESSAGES[loc];
      expect(m.appTitle.length).toBeGreaterThan(0);
      expect(m.gridScale(1)).toContain("1 m");
      for (const rt of ROOM_TYPES) expect(m.roomType(rt).length).toBeGreaterThan(0);
      for (const k of OPENING_KINDS) {
        for (const w of WALLS) expect(m.openingItem(k, w).length).toBeGreaterThan(0);
      }
      for (const code of validationCodes) expect(typeof m.issueCodeTag(code)).toBe("string");
      for (const id of recordingIds) {
        if (loc !== "en") expect(m.replayTitle(id, "fallback")).not.toBe("fallback");
      }
    }
  });
});
