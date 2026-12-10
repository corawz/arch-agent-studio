import type { IssueCode, OpeningKind, RoomType, Wall } from "@arch-agent-studio/core";
import type { LiveStatus } from "../model/liveClient.js";

export type Locale = "en" | "zh-CN" | "zh-HK" | "ca";
export const LOCALES: readonly Locale[] = ["en", "zh-CN", "zh-HK", "ca"] as const;
export const LANG_STORAGE_KEY = "arch-studio-lang";

/** Normalize any BCP-47 language tag (or custom alias) to one of our 4 supported locales. */
export function normalizeLocale(tag: string | null | undefined): Locale | null {
  if (!tag) return null;
  const norm = tag.trim().toLowerCase().replace(/_/g, "-");
  if (!norm) return null;
  if (
    norm === "zh-hk" ||
    norm === "zh-mo" ||
    norm === "zh-tw" ||
    norm === "zh-hant" ||
    norm === "hk" ||
    norm === "tw" ||
    norm === "hant"
  ) {
    return "zh-HK";
  }
  if (norm.startsWith("zh-")) {
    if (norm.includes("-hant") || norm.includes("-hk") || norm.includes("-mo") || norm.includes("-tw")) {
      return "zh-HK";
    }
    return "zh-CN";
  }
  if (norm === "zh" || norm === "cn" || norm === "hans") return "zh-CN";
  if (norm === "ca" || norm.startsWith("ca-") || norm === "catalan" || norm === "catala" || norm === "català") {
    return "ca";
  }
  if (norm === "en" || norm.startsWith("en-")) return "en";
  return null;
}

/** Parse optional `?lang=<tag>` or `#lang=<tag>` (including hash query) cleanly without touching storage. */
export function parseLangParam(search: string, hash: string): Locale | null {
  const read = (raw: string) => {
    const clean = raw.replace(/^[?#]/, "");
    if (!clean) return null;
    const qIdx = clean.indexOf("?");
    const query = qIdx >= 0 ? clean.slice(qIdx + 1) : clean;
    const params = new URLSearchParams(query);
    return normalizeLocale(params.get("lang"));
  };
  return read(search) ?? read(hash);
}

export interface DetectLocaleInput {
  search?: string;
  hash?: string;
  stored?: string | null;
  navigatorLanguages?: readonly string[];
  navigatorLanguage?: string;
}

/**
 * Resolve initial UI locale purely client-side:
 *   1. URL `?lang=` / `#lang=`
 *   2. User's explicit saved choice (only written on manual click)
 *   3. Browser `navigator.languages` / `navigator.language`
 *   4. Fallback `"en"`
 */
export function detectInitialLocale(input: DetectLocaleInput): Locale {
  const fromUrl = parseLangParam(input.search ?? "", input.hash ?? "");
  if (fromUrl) return fromUrl;

  const fromStored = normalizeLocale(input.stored);
  if (fromStored) return fromStored;

  const langs = input.navigatorLanguages?.length
    ? input.navigatorLanguages
    : input.navigatorLanguage
      ? [input.navigatorLanguage]
      : [];
  for (const tag of langs) {
    const matched = normalizeLocale(tag);
    if (matched) return matched;
  }
  return "en";
}

export function readStoredLocale(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(LANG_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveStoredLocale(locale: Locale): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LANG_STORAGE_KEY, locale);
  } catch {
    // Ignore storage quota or sandbox errors cleanly.
  }
}

export interface Messages {
  appTitle: string;
  languageSwitcher: string;
  langShort: Record<Locale, string>;
  langName: Record<Locale, string>;

  // Topbar & navigation
  staticReplayDemo: string;
  liveStatusLabel: Record<LiveStatus, string>;
  noModelYetBadge: string;
  validationErrorsBadge: (n: number) => string;
  validationValidBadge: (warnings: number) => string;
  resetCamera: string;
  resetView: string;

  // Offline / empty states
  offlineReconnecting: string;
  offlineDisconnected: string;
  offlineShowingLast: string;
  retryNow: string;
  loadingReplay: string;
  emptyStepNoBuilding: string;
  waitingCreateBuilding: string;
  enterTokenToSeeModel: string;
  connectingPreviewServer: string;

  // Tabs & panel shell
  modelDetailsAria: string;
  sectionsAria: string;
  tabFloors: string;
  tabIssues: string;
  tabSteps: string;
  tabRoom: string;
  collapsePanel: string;
  expandPanel: string;

  // Floors section
  floorsTitle: string;
  floorFilterAria: string;
  allFloors: string;
  roomsTooltip: (count: number) => string;
  floorErrorsAria: (count: number) => string;
  explodedView: string;
  explodedViewAria: string;
  noFloorsYet: string;

  // Validation section
  validationTitle: string;
  nothingToCheckYet: string;
  allGeometryChecksPass: string;
  severalFloors: string;
  floorNumber: (level: number) => string;
  geometryChecksDisclaimer: string;
  issueCodeTag: (code: IssueCode) => string;

  // Room details section
  roomTitle: string;
  tapRoomHint: string;
  clear: string;
  fieldId: string;
  fieldType: string;
  fieldFloor: string;
  fieldSize: string;
  fieldCorner: string;
  fieldOpenings: string;
  noneText: string;
  floorLine: (name: string, level: number) => string;
  cornerCoords: (x: number, y: number) => string;
  roomType: (type: RoomType) => string;
  openingItem: (kind: OpeningKind, wall: Wall) => string;

  // Steps section
  stepsTitle: string;
  jumpToLatest: string;
  noToolCallsYet: string;
  refusedTag: string;

  // Replay bar
  replayPickerLabel: string;
  chooseReplayAria: string;
  previousStep: string;
  play: string;
  pause: string;
  nextStep: string;
  timelineAria: string;
  stepOfValueText: (index1: number, total: number) => string;
  noStepsText: string;
  recordedWith: (by: string, date?: string) => string;
  noModelStatus: string;
  allChecksPassShort: string;
  refusedPrefix: string;
  errorCountShort: (n: number) => string;
  replayTitle: (id: string, fallback: string) => string;

  // Viewport & 3D styles
  canvasAria: string;
  noWebglNote: string;
  gridScale: (cellMeters: number) => string;
  styleGroupAria: string;
  styleStudio: string;
  styleBlocks: string;
  replayCutscene: string;
  cutsceneSkip: string;

  // Token dialog
  tokenTitle: string;
  tokenPromptBeforeCode: string;
  tokenPromptAfterCode: string;
  tokenRejected: string;
  accessTokenAria: string;
  connectBtn: string;
  tokenMemoryOnlyNote: string;

  // Friendly replay loader errors
  noReplaysBundled: string;
  couldNotLoadReplayList: string;
  couldNotLoadReplay: string;
  invalidReplayFormat: string;

  // A2: Error -> Repair comparison highlight
  compareHeading: string;
  compareErrorBtn: (step1: number, errors: number) => string;
  compareRepairBtn: (step1: number, fullyRepaired: boolean, remaining: number) => string;

  // A3: Workspace 2-mode switch & Sandbox
  workspaceModeAria: string;
  workspaceDemo: string;
  workspaceBuild: string;
  sandboxModeBadge: string;
  tabStudio: string;
  sandboxTitle: string;
  sandboxImportReplay: string;
  sandboxResetPreset: string;
  sandboxViolationsTitle: string;
  violationOverlap: string;
  violationOutOfBounds: string;
  violationMinDim: string;
  violationOpening: string;
  autoRepairBtn: string;
  autoRepairNote: string;
  autoRepairNoErrors: string;
  autoRepairDone: (steps: number, remaining: number) => string;
  sandboxExportTitle: string;
  exportGltfBtn: string;
  exportJsonBtn: string;
  sandboxAddRoomTitle: string;
  sandboxEditRoomTitle: string;
  sandboxRoomName: string;
  sandboxRoomType: string;
  sandboxFloor: string;
  sandboxWidth: string;
  sandboxDepth: string;
  sandboxAddBtn: string;
  sandboxApplyBtn: string;
  sandboxDeleteBtn: string;
  sandboxSelectRoomHint: string;
}

const REPLAY_TITLES: Record<Exclude<Locale, "en">, Record<string, string>> = {
  "zh-CN": {
    "sydney-corner-cafe": "悉尼街角咖啡馆与独立书店",
    "urban-courtyard-house": "城市院落住宅",
    "arch-studio-gallery": "建筑学院工作室与评图画廊",
    "community-library-hub": "社区图书馆与创客中心",
  },
  "zh-HK": {
    "sydney-corner-cafe": "悉尼街角咖啡館與獨立書店",
    "urban-courtyard-house": "城市院落住宅",
    "arch-studio-gallery": "建築學院工作室與評圖畫廊",
    "community-library-hub": "社區圖書館與創客中心",
  },
  ca: {
    "sydney-corner-cafe": "Cafeteria cantonera i llibreria independent de Sydney",
    "urban-courtyard-house": "Casa urbana amb pati interior",
    "arch-studio-gallery": "Estudi d'arquitectura i galeria de crítica",
    "community-library-hub": "Biblioteca comunitària i espai de creació",
  },
};

export function localizeReplayError(error: string | null, t: Messages): string | null {
  if (!error) return null;
  if (error === "No replays are bundled with this page.") return t.noReplaysBundled;
  if (error === "Could not load the list of replays.") return t.couldNotLoadReplayList;
  if (error === "Could not load this replay.") return t.couldNotLoadReplay;
  if (/not an arch-agent-studio replay/i.test(error)) return t.invalidReplayFormat;
  return error;
}

const LANG_SHORT: Record<Locale, string> = {
  en: "EN",
  "zh-CN": "简",
  "zh-HK": "繁",
  ca: "CA",
};

const LANG_NAME: Record<Locale, string> = {
  en: "English",
  "zh-CN": "简体中文",
  "zh-HK": "繁體中文（香港）",
  ca: "Català",
};

const EN: Messages = {
  appTitle: "Arch Agent Studio",
  languageSwitcher: "Language",
  langShort: LANG_SHORT,
  langName: LANG_NAME,

  staticReplayDemo: "Static Replay Demo",
  liveStatusLabel: {
    connecting: "Connecting…",
    live: "Live",
    reconnecting: "Reconnecting…",
    disconnected: "Disconnected",
    "need-token": "Token needed",
  },
  noModelYetBadge: "No model yet",
  validationErrorsBadge: (n) => `✕ ${n} ${n === 1 ? "error" : "errors"}`,
  validationValidBadge: (w) => `✓ Valid${w ? ` · ${w} hint${w === 1 ? "" : "s"}` : ""}`,
  resetCamera: "Reset camera",
  resetView: "Reset view",

  offlineReconnecting: "Connection lost — reconnecting…",
  offlineDisconnected: "Disconnected from the preview server — still retrying.",
  offlineShowingLast: "Showing the last model received.",
  retryNow: "Retry now",
  loadingReplay: "Loading replay…",
  emptyStepNoBuilding: "This step has no building yet.",
  waitingCreateBuilding: "Waiting for the agent to call create_building…",
  enterTokenToSeeModel: "Enter the access token to see the model.",
  connectingPreviewServer: "Connecting to the preview server…",

  modelDetailsAria: "Model details",
  sectionsAria: "Sections",
  tabFloors: "Floors",
  tabIssues: "Issues",
  tabSteps: "Steps",
  tabRoom: "Room",
  collapsePanel: "Collapse panel",
  expandPanel: "Expand panel",

  floorsTitle: "Floors",
  floorFilterAria: "Floor filter",
  allFloors: "All floors",
  roomsTooltip: (count) => `${count} rooms`,
  floorErrorsAria: (count) => `${count} rooms with errors`,
  explodedView: "Exploded view",
  explodedViewAria: "Exploded view: how far the floors are pulled apart",
  noFloorsYet: "No floors yet.",

  validationTitle: "Validation",
  nothingToCheckYet: "Nothing to check yet.",
  allGeometryChecksPass: "✓ All geometry checks pass.",
  severalFloors: "several floors",
  floorNumber: (level) => `floor ${level}`,
  geometryChecksDisclaimer: "Geometry checks only — not a building-code review.",
  issueCodeTag: () => "",

  roomTitle: "Room",
  tapRoomHint: "Tap a room in the model to see its details.",
  clear: "Clear",
  fieldId: "Id",
  fieldType: "Type",
  fieldFloor: "Floor",
  fieldSize: "Size",
  fieldCorner: "Corner",
  fieldOpenings: "Openings",
  noneText: "none",
  floorLine: (name, level) => `${name} (level ${level})`,
  cornerCoords: (x, y) => `x ${x} m, y ${y} m (south-west)`,
  roomType: (type) => type,
  openingItem: (kind, wall) => `${kind} on ${wall}`,

  stepsTitle: "Steps",
  jumpToLatest: "Jump to latest and follow",
  noToolCallsYet: "No tool calls yet.",
  refusedTag: "refused",

  replayPickerLabel: "Replay",
  chooseReplayAria: "Choose a replay",
  previousStep: "Previous step",
  play: "Play",
  pause: "Pause",
  nextStep: "Next step",
  timelineAria: "Timeline",
  stepOfValueText: (i1, total) => `Step ${i1} of ${total}`,
  noStepsText: "No steps.",
  recordedWith: (by, date) => `Recorded with ${by}${date ? ` · ${date}` : ""}`,
  noModelStatus: "no model yet",
  allChecksPassShort: "all checks pass",
  refusedPrefix: "refused",
  errorCountShort: (n) => `${n} error${n === 1 ? "" : "s"}`,
  replayTitle: (_id, fallback) => fallback,

  canvasAria: "3D model of the building. Drag to rotate, pinch or scroll to zoom.",
  noWebglNote: "The 3D view needs WebGL, which this browser did not provide. The floor, issue and step lists still work.",
  gridScale: (cell) => `Grid: ${cell} m · N ↑ is +Y`,
  styleGroupAria: "3D render style",
  styleStudio: "Studio",
  styleBlocks: "Blocks",
  replayCutscene: "Replay",
  cutsceneSkip: "Skip",

  tokenTitle: "Access token required",
  tokenPromptBeforeCode: "This preview is protected. Enter the access token set on the server (",
  tokenPromptAfterCode: ").",
  tokenRejected: "That token was not accepted.",
  accessTokenAria: "Access token",
  connectBtn: "Connect",
  tokenMemoryOnlyNote: "Kept in this tab's memory only: not saved, not put in the address bar. Reloading the page asks again.",

  noReplaysBundled: "No replays are bundled with this page.",
  couldNotLoadReplayList: "Could not load the list of replays.",
  couldNotLoadReplay: "Could not load this replay.",
  invalidReplayFormat: "This file is not an arch-agent-studio replay.",

  compareHeading: "⚡ Error → Repair",
  compareErrorBtn: (step1, errors) => `Red error · Step ${step1} (${errors})`,
  compareRepairBtn: (step1, ok, rem) => ok ? `Repaired · Step ${step1} (✓)` : `Improved · Step ${step1} (${rem})`,

  workspaceModeAria: "Workspace mode",
  workspaceDemo: "Watch Demo",
  workspaceBuild: "Free Build",
  sandboxModeBadge: "Free Build Sandbox",
  tabStudio: "Build",
  sandboxTitle: "Free Build Sandbox",
  sandboxImportReplay: "Import Replay",
  sandboxResetPreset: "Reset Preset",
  sandboxViolationsTitle: "Trigger Geometry Violation",
  violationOverlap: "Room Overlap",
  violationOutOfBounds: "Out of Bounds",
  violationMinDim: "Too Narrow",
  violationOpening: "Opening Out",
  autoRepairBtn: "Auto-Repair (Rule Engine)",
  autoRepairNote: "Deterministic geometry rule engine (not AI) calling modify_room.",
  autoRepairNoErrors: "No geometry errors to repair.",
  autoRepairDone: (steps, rem) =>
    rem === 0
      ? `Rule engine fixed layout in ${steps} step${steps === 1 ? "" : "s"} (✓ Valid).`
      : `Applied ${steps} repair step${steps === 1 ? "" : "s"}; ${rem} error${rem === 1 ? "" : "s"} remain.`,
  sandboxExportTitle: "Export Model",
  exportGltfBtn: "Export glTF 2.0",
  exportJsonBtn: "Export JSON",
  sandboxAddRoomTitle: "Add Room",
  sandboxEditRoomTitle: "Edit Selected Room",
  sandboxRoomName: "Name",
  sandboxRoomType: "Type",
  sandboxFloor: "Floor",
  sandboxWidth: "W (m)",
  sandboxDepth: "D (m)",
  sandboxAddBtn: "Add Room",
  sandboxApplyBtn: "Apply Changes",
  sandboxDeleteBtn: "Delete Room",
  sandboxSelectRoomHint: "Tap any room in the 3D view to edit or delete it.",
};

const ZH_CN_TYPES: Record<RoomType, string> = {
  lobby: "大堂",
  office: "办公空间",
  meeting: "会议室",
  corridor: "走廊",
  stair: "楼梯间",
  atrium: "中庭",
  studio: "工作室",
  restroom: "卫生间",
  utility: "设备间",
  courtyard: "庭院",
  other: "功能空间",
};

const ZH_HK_TYPES: Record<RoomType, string> = {
  lobby: "大堂",
  office: "辦公空間",
  meeting: "會議室",
  corridor: "走廊",
  stair: "樓梯間",
  atrium: "中庭",
  studio: "工作室",
  restroom: "洗手間",
  utility: "設備間",
  courtyard: "庭院",
  other: "功能空間",
};

const CA_TYPES: Record<RoomType, string> = {
  lobby: "Vestíbul",
  office: "Oficina",
  meeting: "Sala de reunions",
  corridor: "Passadís",
  stair: "Escala",
  atrium: "Atri",
  studio: "Estudi",
  restroom: "Lavabo",
  utility: "Sala tècnica",
  courtyard: "Pati",
  other: "Altre espai",
};

const ZH_CN_WALLS: Record<Wall, string> = {
  north: "北墙",
  south: "南墙",
  east: "东墙",
  west: "西墙",
};

const ZH_HK_WALLS: Record<Wall, string> = {
  north: "北牆",
  south: "南牆",
  east: "東牆",
  west: "西牆",
};

const CA_WALLS: Record<Wall, string> = {
  north: "paret nord",
  south: "paret sud",
  east: "paret est",
  west: "paret oest",
};

const ZH_CN_CODES: Record<IssueCode, string> = {
  OUT_OF_BOUNDS: "超出用地",
  ROOM_OVERLAP: "房间重叠",
  MIN_DIMENSION: "尺寸过小",
  DUPLICATE_ID: "编号重复",
  OPENING_OUT_OF_WALL: "门窗越墙",
  DISCONNECTED_FLOOR_HINT: "独立区域提示",
  STAIR_MISSING: "缺少楼梯",
  STAIR_MISALIGNED: "楼梯上下没对齐",
  SINGLE_STAIR_LARGE_FLOOR: "只有一部楼梯",
  NO_DOOR_PATH: "门走不到",
};

const ZH_HK_CODES: Record<IssueCode, string> = {
  OUT_OF_BOUNDS: "超出地塊",
  ROOM_OVERLAP: "房間重疊",
  MIN_DIMENSION: "尺寸過小",
  DUPLICATE_ID: "編號重複",
  OPENING_OUT_OF_WALL: "門窗越牆",
  DISCONNECTED_FLOOR_HINT: "獨立區域提示",
  STAIR_MISSING: "缺少樓梯",
  STAIR_MISALIGNED: "樓梯上下未對齊",
  SINGLE_STAIR_LARGE_FLOOR: "只有一條樓梯",
  NO_DOOR_PATH: "無法經門到達",
};

const CA_CODES: Record<IssueCode, string> = {
  OUT_OF_BOUNDS: "Fora de la parcel·la",
  ROOM_OVERLAP: "Solapament d'estances",
  MIN_DIMENSION: "Dimensió insuficient",
  DUPLICATE_ID: "Identificador duplicat",
  OPENING_OUT_OF_WALL: "Obertura fora de paret",
  DISCONNECTED_FLOOR_HINT: "Zona aïllada",
  STAIR_MISSING: "Falta una escala",
  STAIR_MISALIGNED: "Escales desalineades",
  SINGLE_STAIR_LARGE_FLOOR: "Escala única",
  NO_DOOR_PATH: "Sense accés per porta",
};

const ZH_CN: Messages = {
  appTitle: "Arch Agent Studio · 建筑沙盘",
  languageSwitcher: "界面语言",
  langShort: LANG_SHORT,
  langName: LANG_NAME,

  staticReplayDemo: "静态回放演示",
  liveStatusLabel: {
    connecting: "连接中…",
    live: "实时预览",
    reconnecting: "重连中…",
    disconnected: "已断开",
    "need-token": "需要口令",
  },
  noModelYetBadge: "暂无模型",
  validationErrorsBadge: (n) => `✕ ${n} 处错误`,
  validationValidBadge: (w) => `✓ 校验通过${w ? ` · ${w} 条提示` : ""}`,
  resetCamera: "重置视角",
  resetView: "重置视角",

  offlineReconnecting: "连接已断开 — 正在重连…",
  offlineDisconnected: "与预览服务断开连接 — 仍在重试中。",
  offlineShowingLast: "当前展示最后一次收到的模型。",
  retryNow: "立即重试",
  loadingReplay: "加载回放中…",
  emptyStepNoBuilding: "这一步还没有建立建筑模型。",
  waitingCreateBuilding: "等待 Agent 调用 create_building…",
  enterTokenToSeeModel: "请输入访问口令以查看模型。",
  connectingPreviewServer: "正在连接预览服务器…",

  modelDetailsAria: "模型详情",
  sectionsAria: "详情分组",
  tabFloors: "楼层",
  tabIssues: "校验",
  tabSteps: "步骤",
  tabRoom: "房间",
  collapsePanel: "收起面板",
  expandPanel: "展开面板",

  floorsTitle: "楼层",
  floorFilterAria: "楼层筛选",
  allFloors: "全部楼层",
  roomsTooltip: (count) => `${count} 个房间`,
  floorErrorsAria: (count) => `${count} 个出错房间`,
  explodedView: "分层展开",
  explodedViewAria: "分层展开：拉开各楼层之间的垂直距离",
  noFloorsYet: "暂无楼层。",

  validationTitle: "几何校验",
  nothingToCheckYet: "暂无可校验模型。",
  allGeometryChecksPass: "✓ 全部几何校验均已通过。",
  severalFloors: "跨楼层",
  floorNumber: (level) => `第 ${level} 层`,
  geometryChecksDisclaimer: "仅限确定性几何检查，不替代真实建筑规范审查。",
  issueCodeTag: (code) => ` · ${ZH_CN_CODES[code]}`,

  roomTitle: "房间",
  tapRoomHint: "点击 3D 模型中的房间可查看详细信息。",
  clear: "清除",
  fieldId: "编号",
  fieldType: "类型",
  fieldFloor: "楼层",
  fieldSize: "尺寸",
  fieldCorner: "角点",
  fieldOpenings: "门窗",
  noneText: "无",
  floorLine: (name, level) => `${name}（第 ${level} 层）`,
  cornerCoords: (x, y) => `x ${x} m, y ${y} m（西南角）`,
  roomType: (type) => ZH_CN_TYPES[type],
  openingItem: (kind, wall) => `${ZH_CN_WALLS[wall]}${kind === "door" ? "的门" : "的窗"}`,

  stepsTitle: "步骤",
  jumpToLatest: "跳至最新并持续跟随",
  noToolCallsYet: "暂无工具调用记录。",
  refusedTag: "已拒绝",

  replayPickerLabel: "回放案例",
  chooseReplayAria: "选择回放案例",
  previousStep: "上一步",
  play: "播放",
  pause: "暂停",
  nextStep: "下一步",
  timelineAria: "时间轴",
  stepOfValueText: (i1, total) => `第 ${i1} 步 / 共 ${total} 步`,
  noStepsText: "暂无步骤。",
  recordedWith: (by, date) => `真实录制：${by}${date ? ` · ${date}` : ""}`,
  noModelStatus: "暂无模型",
  allChecksPassShort: "校验全通过",
  refusedPrefix: "已拒绝",
  errorCountShort: (n) => `${n} 处错误`,
  replayTitle: (id, fallback) => REPLAY_TITLES["zh-CN"][id] ?? fallback,

  canvasAria: "建筑三维沙盘模型。单指或鼠标拖动旋转，双指捏合或滚轮缩放。",
  noWebglNote: "当前浏览器未提供 WebGL，无法显示三维视图；下方的楼层、校验与步骤列表仍可正常查看。",
  gridScale: (cell) => `网格：${cell} m · 北 ↑ 为 +Y`,
  styleGroupAria: "三维渲染风格",
  styleStudio: "精模",
  styleBlocks: "色块",
  replayCutscene: "重播过场",
  cutsceneSkip: "跳过",

  tokenTitle: "需要访问口令",
  tokenPromptBeforeCode: "当前预览已启用口令保护，请输入服务端配置的访问口令（",
  tokenPromptAfterCode: "）。",
  tokenRejected: "该口令未被接受，请重新输入。",
  accessTokenAria: "访问口令",
  connectBtn: "连接",
  tokenMemoryOnlyNote: "仅保存在当前标签页内存中：不会落盘保存，也不会写入地址栏；刷新页面需重新输入。",

  noReplaysBundled: "当前页面未打包任何回放轨迹。",
  couldNotLoadReplayList: "无法加载回放列表。",
  couldNotLoadReplay: "无法加载该条回放记录。",
  invalidReplayFormat: "该文件不是有效的 Arch Agent Studio 回放记录。",

  compareHeading: "⚡ 报错 → 修复对比",
  compareErrorBtn: (step1, errors) => `违规亮红 · 第${step1}步（${errors}处错）`,
  compareRepairBtn: (step1, ok, rem) => ok ? `修复通过 · 第${step1}步（✓）` : `错误减少 · 第${step1}步（剩${rem}）`,

  workspaceModeAria: "工作区模式",
  workspaceDemo: "观看演示",
  workspaceBuild: "自由建造",
  sandboxModeBadge: "自由建造沙盒",
  tabStudio: "建造",
  sandboxTitle: "自由建造沙盒",
  sandboxImportReplay: "导入当前回放",
  sandboxResetPreset: "重置预设",
  sandboxViolationsTitle: "一键制造经典违规",
  violationOverlap: "房间重叠",
  violationOutOfBounds: "超出地块",
  violationMinDim: "尺寸过窄",
  violationOpening: "门窗越墙",
  autoRepairBtn: "自动修复（规则引擎）",
  autoRepairNote: "由确定性几何规则引擎调用 modify_room 修复（非 AI）。",
  autoRepairNoErrors: "当前无几何报错需要修复。",
  autoRepairDone: (steps, rem) =>
    rem === 0
      ? `规则引擎已完成修复（共 ${steps} 步，✓ 全部通过）。`
      : `规则引擎已执行 ${steps} 步修正，仍剩 ${rem} 处报错。`,
  sandboxExportTitle: "导出模型",
  exportGltfBtn: "导出 glTF 2.0",
  exportJsonBtn: "导出 JSON",
  sandboxAddRoomTitle: "添加房间",
  sandboxEditRoomTitle: "编辑选中房间",
  sandboxRoomName: "名称",
  sandboxRoomType: "类型",
  sandboxFloor: "楼层",
  sandboxWidth: "宽 (m)",
  sandboxDepth: "深 (m)",
  sandboxAddBtn: "添加房间",
  sandboxApplyBtn: "应用修改",
  sandboxDeleteBtn: "删除房间",
  sandboxSelectRoomHint: "点击 3D 沙盘中的任意房间即可编辑参数或删除。",
};

const ZH_HK: Messages = {
  appTitle: "Arch Agent Studio · 建築沙盤",
  languageSwitcher: "介面語言",
  langShort: LANG_SHORT,
  langName: LANG_NAME,

  staticReplayDemo: "靜態回放示範",
  liveStatusLabel: {
    connecting: "連接中…",
    live: "即時預覽",
    reconnecting: "重新連接中…",
    disconnected: "已斷開",
    "need-token": "需要令牌",
  },
  noModelYetBadge: "暫無模型",
  validationErrorsBadge: (n) => `✕ ${n} 項錯誤`,
  validationValidBadge: (w) => `✓ 校驗通過${w ? ` · ${w} 項提示` : ""}`,
  resetCamera: "重設視角",
  resetView: "重設視角",

  offlineReconnecting: "連接已中斷 — 正在嘗試重新連接…",
  offlineDisconnected: "已與預覽伺服器斷開連接 — 仍在重試中。",
  offlineShowingLast: "當前顯示最後一次收到的模型。",
  retryNow: "立即重試",
  loadingReplay: "載入回放中…",
  emptyStepNoBuilding: "此步驟尚未建立建築模型。",
  waitingCreateBuilding: "等待 Agent 調用 create_building…",
  enterTokenToSeeModel: "請輸入存取令牌以查看模型。",
  connectingPreviewServer: "正在連接至預覽伺服器…",

  modelDetailsAria: "模型詳情",
  sectionsAria: "詳情標籤頁",
  tabFloors: "樓層",
  tabIssues: "校驗",
  tabSteps: "步驟",
  tabRoom: "房間",
  collapsePanel: "收起面板",
  expandPanel: "展開面板",

  floorsTitle: "樓層",
  floorFilterAria: "樓層篩選",
  allFloors: "全部樓層",
  roomsTooltip: (count) => `${count} 間房間`,
  floorErrorsAria: (count) => `${count} 間出錯房間`,
  explodedView: "分層展開",
  explodedViewAria: "分層展開：拉開各樓層之間的垂直距離",
  noFloorsYet: "暫無樓層。",

  validationTitle: "幾何校驗",
  nothingToCheckYet: "暫無可校驗的模型。",
  allGeometryChecksPass: "✓ 全部幾何校驗均已通過。",
  severalFloors: "跨樓層",
  floorNumber: (level) => `第 ${level} 層`,
  geometryChecksDisclaimer: "僅限確定性幾何檢查，不替代正式建築法規審查。",
  issueCodeTag: (code) => ` · ${ZH_HK_CODES[code]}`,

  roomTitle: "房間",
  tapRoomHint: "點擊 3D 模型中的房間即可查看詳細資料。",
  clear: "清除",
  fieldId: "編號",
  fieldType: "類型",
  fieldFloor: "樓層",
  fieldSize: "尺寸",
  fieldCorner: "角點",
  fieldOpenings: "門窗",
  noneText: "無",
  floorLine: (name, level) => `${name}（第 ${level} 層）`,
  cornerCoords: (x, y) => `x ${x} m, y ${y} m（西南角）`,
  roomType: (type) => ZH_HK_TYPES[type],
  openingItem: (kind, wall) => `${ZH_HK_WALLS[wall]}${kind === "door" ? "的門" : "的窗"}`,

  stepsTitle: "步驟",
  jumpToLatest: "跳至最新並持續跟隨",
  noToolCallsYet: "暫無工具調用記錄。",
  refusedTag: "已拒絕",

  replayPickerLabel: "回放案例",
  chooseReplayAria: "選擇回放案例",
  previousStep: "上一步",
  play: "播放",
  pause: "暫停",
  nextStep: "下一步",
  timelineAria: "時間軸",
  stepOfValueText: (i1, total) => `第 ${i1} 步／共 ${total} 步`,
  noStepsText: "暫無步驟。",
  recordedWith: (by, date) => `真實錄製：${by}${date ? ` · ${date}` : ""}`,
  noModelStatus: "暫無模型",
  allChecksPassShort: "校驗全通過",
  refusedPrefix: "已拒絕",
  errorCountShort: (n) => `${n} 項錯誤`,
  replayTitle: (id, fallback) => REPLAY_TITLES["zh-HK"][id] ?? fallback,

  canvasAria: "建築三維沙盤模型。單指或滑鼠拖動旋轉，雙指捏合或滾輪縮放。",
  noWebglNote: "當前瀏覽器未提供 WebGL，無法顯示三維視圖；下方的樓層、校驗與步驟列表仍可正常查看。",
  gridScale: (cell) => `網格：${cell} m · 北 ↑ 為 +Y`,
  styleGroupAria: "三維渲染風格",
  styleStudio: "精模",
  styleBlocks: "色塊",
  replayCutscene: "重播過場",
  cutsceneSkip: "跳過",

  tokenTitle: "需要存取令牌",
  tokenPromptBeforeCode: "此預覽已啟用令牌保護，請輸入伺服器端設定的存取令牌（",
  tokenPromptAfterCode: "）。",
  tokenRejected: "該令牌未被接受，請重新輸入。",
  accessTokenAria: "存取令牌",
  connectBtn: "連接",
  tokenMemoryOnlyNote: "僅暫存於當前標籤頁記憶體中：不會寫入儲存空間或網址列；重新載入頁面需再次輸入。",

  noReplaysBundled: "當前頁面未包含任何回放軌跡。",
  couldNotLoadReplayList: "無法載入回放列表。",
  couldNotLoadReplay: "無法載入這條回放記錄。",
  invalidReplayFormat: "這份檔案不是有效的 Arch Agent Studio 回放記錄。",

  compareHeading: "⚡ 報錯 → 修復對比",
  compareErrorBtn: (step1, errors) => `違規亮紅 · 第${step1}步（${errors}項錯）`,
  compareRepairBtn: (step1, ok, rem) => ok ? `修復通過 · 第${step1}步（✓）` : `錯誤減少 · 第${step1}步（剩${rem}）`,

  workspaceModeAria: "工作區模式",
  workspaceDemo: "觀看示範",
  workspaceBuild: "自由建造",
  sandboxModeBadge: "自由建造沙盒",
  tabStudio: "建造",
  sandboxTitle: "自由建造沙盒",
  sandboxImportReplay: "匯入當前回放",
  sandboxResetPreset: "重設預設",
  sandboxViolationsTitle: "一鍵觸發經典違規",
  violationOverlap: "房間重疊",
  violationOutOfBounds: "超出地塊",
  violationMinDim: "尺寸過窄",
  violationOpening: "門窗越牆",
  autoRepairBtn: "自動修復（規則引擎）",
  autoRepairNote: "由確定性幾何規則引擎調用 modify_room 修復（非 AI）。",
  autoRepairNoErrors: "當前無幾何錯誤需要修復。",
  autoRepairDone: (steps, rem) =>
    rem === 0
      ? `規則引擎已完成修復（共 ${steps} 步，✓ 全部通過）。`
      : `規則引擎已執行 ${steps} 步修正，仍剩 ${rem} 項錯誤。`,
  sandboxExportTitle: "匯出模型",
  exportGltfBtn: "匯出 glTF 2.0",
  exportJsonBtn: "匯出 JSON",
  sandboxAddRoomTitle: "新增房間",
  sandboxEditRoomTitle: "編輯已選房間",
  sandboxRoomName: "名稱",
  sandboxRoomType: "類型",
  sandboxFloor: "樓層",
  sandboxWidth: "寬 (m)",
  sandboxDepth: "深 (m)",
  sandboxAddBtn: "新增房間",
  sandboxApplyBtn: "應用修改",
  sandboxDeleteBtn: "刪除房間",
  sandboxSelectRoomHint: "點擊 3D 沙盤中的任意房間即可編輯參數或刪除。",
};

const CA: Messages = {
  appTitle: "Arch Agent Studio · Estudi arquitectònic",
  languageSwitcher: "Idioma de la interfície",
  langShort: LANG_SHORT,
  langName: LANG_NAME,

  staticReplayDemo: "Demo de reproducció estàtica",
  liveStatusLabel: {
    connecting: "Connectant…",
    live: "En directe",
    reconnecting: "Reconnectant…",
    disconnected: "Desconnectat",
    "need-token": "Cal un testimoni",
  },
  noModelYetBadge: "Sense model",
  validationErrorsBadge: (n) => `✕ ${n} ${n === 1 ? "error" : "errors"}`,
  validationValidBadge: (w) => `✓ Vàlid${w ? ` · ${w} ${w === 1 ? "avís" : "avisos"}` : ""}`,
  resetCamera: "Restablir càmera",
  resetView: "Restablir vista",

  offlineReconnecting: "S'ha perdut la connexió — reconnectant…",
  offlineDisconnected: "Desconnectat del servidor de previsualització — s'està reintentant.",
  offlineShowingLast: "Es mostra l'últim model rebut.",
  retryNow: "Reintenta ara",
  loadingReplay: "Carregant reproducció…",
  emptyStepNoBuilding: "Aquest pas encara no té cap edifici.",
  waitingCreateBuilding: "Esperant que l'agent invoqui create_building…",
  enterTokenToSeeModel: "Introdueix el testimoni d'accés per veure el model.",
  connectingPreviewServer: "Connectant al servidor de previsualització…",

  modelDetailsAria: "Detalls del model",
  sectionsAria: "Seccions",
  tabFloors: "Plantes",
  tabIssues: "Incidències",
  tabSteps: "Passos",
  tabRoom: "Estança",
  collapsePanel: "Plega el panell",
  expandPanel: "Desplega el panell",

  floorsTitle: "Plantes",
  floorFilterAria: "Filtre de plantes",
  allFloors: "Totes les plantes",
  roomsTooltip: (count) => `${count} ${count === 1 ? "estança" : "estances"}`,
  floorErrorsAria: (count) => `${count} ${count === 1 ? "estança amb errors" : "estances amb errors"}`,
  explodedView: "Vista explosionada",
  explodedViewAria: "Vista explosionada: separació vertical entre plantes",
  noFloorsYet: "Encara no hi ha plantes.",

  validationTitle: "Validació geomètrica",
  nothingToCheckYet: "Encara no hi ha res a validar.",
  allGeometryChecksPass: "✓ Totes les comprovacions geomètriques han passat.",
  severalFloors: "diverses plantes",
  floorNumber: (level) => `planta ${level}`,
  geometryChecksDisclaimer: "Només comprovacions geomètriques deterministes — no substitueix una revisió normativa.",
  issueCodeTag: (code) => ` · ${CA_CODES[code]}`,

  roomTitle: "Estança",
  tapRoomHint: "Prem una estança al model 3D per veure'n els detalls.",
  clear: "Neteja",
  fieldId: "Id",
  fieldType: "Tipus",
  fieldFloor: "Planta",
  fieldSize: "Mides",
  fieldCorner: "Cantonada",
  fieldOpenings: "Obertures",
  noneText: "cap",
  floorLine: (name, level) => `${name} (planta ${level})`,
  cornerCoords: (x, y) => `x ${x} m, y ${y} m (sud-oest)`,
  roomType: (type) => CA_TYPES[type],
  openingItem: (kind, wall) => `${kind === "door" ? "porta" : "finestra"} a la ${CA_WALLS[wall]}`,

  stepsTitle: "Passos",
  jumpToLatest: "Ves a l'últim pas i segueix",
  noToolCallsYet: "Encara no hi ha crides d'eines.",
  refusedTag: "rebutjat",

  replayPickerLabel: "Reproducció",
  chooseReplayAria: "Tria una reproducció",
  previousStep: "Pas anterior",
  play: "Reprodueix",
  pause: "Pausa",
  nextStep: "Pas següent",
  timelineAria: "Línia de temps",
  stepOfValueText: (i1, total) => `Pas ${i1} de ${total}`,
  noStepsText: "Sense passos.",
  recordedWith: (by, date) => `Enregistrat amb ${by}${date ? ` · ${date}` : ""}`,
  noModelStatus: "sense model",
  allChecksPassShort: "tot correcte",
  refusedPrefix: "rebutjat",
  errorCountShort: (n) => `${n} ${n === 1 ? "error" : "errors"}`,
  replayTitle: (id, fallback) => REPLAY_TITLES.ca[id] ?? fallback,

  canvasAria: "Model 3D de l'edifici. Arrossega per girar, pessiga o fes roda per fer zoom.",
  noWebglNote: "La vista 3D necessita WebGL, que aquest navegador no ofereix. Les llistes de plantes, incidències i passos continuen funcionant.",
  gridScale: (cell) => `Graella: ${cell} m · N ↑ és +Y`,
  styleGroupAria: "Estil de renderització 3D",
  styleStudio: "Estudi",
  styleBlocks: "Blocs",
  replayCutscene: "Repeteix",
  cutsceneSkip: "Omet",

  tokenTitle: "Cal un testimoni d'accés",
  tokenPromptBeforeCode: "Aquesta previsualització està protegida. Introdueix el testimoni configurat al servidor (",
  tokenPromptAfterCode: ").",
  tokenRejected: "El testimoni no s'ha acceptat.",
  accessTokenAria: "Testimoni d'accés",
  connectBtn: "Connecta",
  tokenMemoryOnlyNote: "Es guarda només a la memòria d'aquesta pestanya: no s'emmagatzema ni apareix a l'adreça. Si recarregues la pàgina, te'l tornarà a demanar.",

  noReplaysBundled: "Aquesta pàgina no inclou cap reproducció.",
  couldNotLoadReplayList: "No s'ha pogut carregar la llista de reproduccions.",
  couldNotLoadReplay: "No s'ha pogut carregar aquesta reproducció.",
  invalidReplayFormat: "Aquest fitxer no és una reproducció vàlida d'Arch Agent Studio.",

  compareHeading: "⚡ Error → Reparació",
  compareErrorBtn: (step1, errors) => `Error en vermell · Pas ${step1} (${errors})`,
  compareRepairBtn: (step1, ok, rem) => ok ? `Reparat · Pas ${step1} (✓)` : `Millorat · Pas ${step1} (${rem})`,

  workspaceModeAria: "Mode de l'espai de treball",
  workspaceDemo: "Veure demo",
  workspaceBuild: "Construcció lliure",
  sandboxModeBadge: "Entorn de proves lliure",
  tabStudio: "Construeix",
  sandboxTitle: "Entorn de proves lliure",
  sandboxImportReplay: "Importa reproducció",
  sandboxResetPreset: "Restableix exemple",
  sandboxViolationsTitle: "Provoca una infracció geomètrica",
  violationOverlap: "Solapament",
  violationOutOfBounds: "Fora de límits",
  violationMinDim: "Massa estret",
  violationOpening: "Obertura fora",
  autoRepairBtn: "Reparació automàtica (Motor de regles)",
  autoRepairNote: "Motor determinista de regles geomètriques (no AI) que invoca modify_room.",
  autoRepairNoErrors: "No hi ha errors geomètrics per reparar.",
  autoRepairDone: (steps, rem) =>
    rem === 0
      ? `El motor de regles ha reparat la distribució en ${steps} ${steps === 1 ? "pas" : "passos"} (✓ Vàlid).`
      : `S'han aplicat ${steps} ${steps === 1 ? "pas" : "passos"} de reparació; queden ${rem} ${rem === 1 ? "error" : "errors"}.`,
  sandboxExportTitle: "Exporta el model",
  exportGltfBtn: "Exporta glTF 2.0",
  exportJsonBtn: "Exporta JSON",
  sandboxAddRoomTitle: "Afegeix una estança",
  sandboxEditRoomTitle: "Edita l'estança seleccionada",
  sandboxRoomName: "Nom",
  sandboxRoomType: "Tipus",
  sandboxFloor: "Planta",
  sandboxWidth: "Amplada (m)",
  sandboxDepth: "Fons (m)",
  sandboxAddBtn: "Afegeix estança",
  sandboxApplyBtn: "Aplica els canvis",
  sandboxDeleteBtn: "Suprimeix estança",
  sandboxSelectRoomHint: "Prem qualsevol estança a la vista 3D per editar-la o suprimir-la.",
};

export const MESSAGES: Record<Locale, Messages> = {
  en: EN,
  "zh-CN": ZH_CN,
  "zh-HK": ZH_HK,
  ca: CA,
};
