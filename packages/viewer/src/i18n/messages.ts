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
  /** Blueprint export (Phase 2.9): the buttons and the words printed on the SVG sheet. */
  exportSvgBtn: string;
  exportSvgTitle: string;
  planExportSvg: string;
  blueprint: { sheetTitle: string; floor: string; plot: string; rooms: string; area: string; scale: string; note: string };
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
  // Phase 2 / WP2: 2D floor plan editor
  viewSwitchAria: string;
  view2d: string;
  viewSplit: string;
  view3d: string;
  planAria: string;
  planToolsAria: string;
  planToolSelect: string;
  planToolDraw: string;
  planToolDoor: string;
  planToolWindow: string;
  planDrawTypeAria: string;
  planRotateCw: string;
  planRotateCcw: string;
  edit3dBarAria: string;
  edit3dDrag: string;
  edit3dDragTitle: string;
  planDelete: string;
  planDeleteAria: string;
  planUndo: string;
  planRedo: string;
  planSnapAria: string;
  planSnapOff: string;
  planZoomIn: string;
  planZoomOut: string;
  planFit: string;
  planFloorAria: string;
  planAddFloor: string;
  planNewFloorName: (level: number) => string;
  planNewRoomName: (type: RoomType) => string;
  planHintSelect: string;
  planHintDraw: string;
  planHintDoor: string;
  planHintWindow: string;
  planNoWall: string;
  planNoFreeSpot: string;
  planEmpty: string;
  planShowingLatest: string;
  // Phase 2.5: display names of the preset model, beginner guide, slimmer toolbar.
  modelNames: { buildings: Readonly<Record<string, string>>; floors: Readonly<Record<string, string>>; rooms: Readonly<Record<string, string>> };
  sandboxNewRoomName: string;
  planMore: string;
  planMoreAria: string;
  planRotateShort: string;
  planRotateCcwShort: string;
  planSnapLabel: string;
  planFloorLabel: string;
  planDrawTypeLabel: string;
  planDrawContinuous: string;
  planDrawContinuousTitle: string;
  planToolDrawShort: string;
  planToolDoorShort: string;
  planToolWindowShort: string;
  planSnapFine: string;
  planSnapStandard: string;
  planSnapWhole: string;
  planSnapHelp: string;
  // Phase 2.8: starter templates, door/window width and delete.
  planTemplateLabel: string;
  planTemplateAria: string;
  templateNames: Readonly<Record<"cafe" | "blank" | "studio" | "two_bedroom", string>>;
  templateCustom: string;
  sandboxTemplateLabel: string;
  planOpeningContextAria: string;
  planOpeningDoor: string;
  planOpeningWindow: string;
  planOpeningNarrow: string;
  planOpeningWiden: string;
  planDeleteDoor: string;
  planDeleteWindow: string;
  planDeleteDoorAria: string;
  planDeleteWindowAria: string;
  planOpeningDone: string;
  planZoomOutLabel: string;
  planZoomInLabel: string;
  codeIntro: string;
  edit3dDragHint: string;
  guideAria: string;
  // Phase 2.6: sheet handle, x-ray walls.
  sheetHandleClose: string;
  sheetHandleOpen: string;
  xrayLabel: string;
  xrayTitle: string;
  /** Sunlight study (Phase 2.9). */
  sunLabel: string;
  sunToggleTitle: string;
  sunPanelAria: string;
  sunPanelTitle: string;
  sunSliderAria: string;
  sunDefault: string;
  sunReset: string;
  sunResetTitle: string;
  sunEast: string;
  sunWest: string;
  guideProgress: (step: number, total: number) => string;
  guideStep1: string;
  guideStep2: string;
  guideStep3: string;
  guideStep1Short: string;
  guideStep2Short: string;
  guideStep3Short: string;
  guideDone: string;
  guideDoneShort: string;
  guideShowCode: string;
  guideCollapse: string;
  guideReopen: string;
  tabCode: string;
  codeTitle: string;
  codeFormatAria: string;
  codeFormatMcp: string;
  codeFormatTs: string;
  codeFormatHandoff: string;
  codeModeAria: string;
  codeModeFull: string;
  codeModeIncremental: string;
  codeAria: (format: string, mode: string) => string;
  codeEmpty: string;
  codeCopy: string;
  codeCopied: string;
  codeCopyFailed: string;
  codeDownload: string;
  codeLegendSelected: string;
  codeLegendLatest: string;
  codeNoteCustomId: string;
  codeNoteNoEdit: string;
  codeNoteCutText: string;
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
  sandboxResetPreset: "Reset template",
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
  exportSvgBtn: "Export blueprint SVG",
  exportSvgTitle: "Download this floor as a printable SVG floor plan",
  planExportSvg: "⬇ Blueprint SVG",
  blueprint: { sheetTitle: "Floor plan", floor: "Floor", plot: "Plot", rooms: "Rooms", area: "Floor area", scale: "Scale", note: "Concept plan for illustration only. Not a construction drawing." },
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
  viewSwitchAria: "View layout",
  view2d: "2D Plan",
  viewSplit: "Split 2D/3D",
  view3d: "3D Model",
  planAria: "2D floor plan editor",
  planToolsAria: "Floor plan tools",
  planToolSelect: "Move",
  planToolDraw: "Draw room",
  planToolDoor: "Add door",
  planToolWindow: "Add window",
  planDrawTypeAria: "Type of the new room",
  planRotateCw: "Rotate 90° clockwise",
  planRotateCcw: "Rotate 90° anticlockwise",
  edit3dBarAria: "3D room editing",
  edit3dDrag: "Drag rooms in 3D",
  edit3dDragTitle: "Turn on to drag the selected room or its handles in 3D to move and resize it. Off: dragging only moves the camera.",
  planDelete: "Delete",
  planDeleteAria: "Delete the selected room, door or window",
  planUndo: "Undo",
  planRedo: "Redo",
  planSnapAria: "Auto-align",
  planSnapOff: "Off (free drag)",
  planZoomIn: "Zoom in",
  planZoomOut: "Zoom out",
  planFit: "Fit to canvas",
  planFloorAria: "Floor being edited",
  planAddFloor: "+ New floor",
  planHintSelect: "Tap a room to select it. Drag it to move, drag a handle to resize, drag a door or window along its wall.",
  planHintDraw: "Drag on the plan to draw a new room.",
  planHintDoor: "Tap on or next to a room wall to place a door.",
  planHintWindow: "Tap on or next to a room wall to place a window.",
  planNoWall: "Tap on or right next to a room wall.",
  planNoFreeSpot: "No free space left on that wall.",
  planEmpty: "No floor to edit yet.",
  planShowingLatest: "Back to the current model. Edits apply to it, not to an earlier step.",
  modelNames: { buildings: {}, floors: {}, rooms: {} },
  sandboxNewRoomName: "New Room",
  planMore: "More",
  planMoreAria: "More tools: rotate the other way, auto-align, zoom, new floor",
  planRotateShort: "Rotate 90°",
  planRotateCcwShort: "Rotate 90° the other way",
  planSnapLabel: "Auto-align",
  planFloorLabel: "Floor",
  planDrawTypeLabel: "Room type",
  planDrawContinuous: "Repeat",
  planDrawContinuousTitle: "Keep drawing rooms one after another",
  planToolDrawShort: "Draw",
  planToolDoorShort: "Door",
  planToolWindowShort: "Window",
  planSnapFine: "0.25 m (fine)",
  planSnapStandard: "0.5 m (standard)",
  planSnapWhole: "1 m (whole m)",
  planSnapHelp: "Snaps edges like a magnet so walls line up cleanly",
  planTemplateLabel: "Template",
  planTemplateAria: "Start from a template (Undo brings your building back)",
  templateNames: { cafe: "Corner café", blank: "Blank canvas", studio: "Cozy studio flat", two_bedroom: "Two-bedroom home" },
  templateCustom: "Your own building",
  sandboxTemplateLabel: "Start from",
  planOpeningContextAria: "Selected door or window",
  planOpeningDoor: "Door",
  planOpeningWindow: "Window",
  planOpeningNarrow: "Narrower by 0.2 m",
  planOpeningWiden: "Wider by 0.2 m",
  planDeleteDoor: "Del door",
  planDeleteWindow: "Del win",
  planDeleteDoorAria: "Delete this door (the room stays)",
  planDeleteWindowAria: "Delete this window (the room stays)",
  planOpeningDone: "Back to the room",
  planZoomOutLabel: "Zoom out −",
  planZoomInLabel: "Zoom in +",
  codeIntro: "Every time you draw or drag, the modeling code is written here live. Copy it and hand it to an AI to keep building.",
  edit3dDragHint: "Drag the blue diamond on the roof to move, drag a dot to resize",
  guideAria: "Beginner guide",
  sheetHandleClose: "Close panel (or swipe down)",
  sheetHandleOpen: "Open panel (or swipe up)",
  xrayLabel: "X-Ray",
  xrayTitle: "See-through walls, roof off",
  sunLabel: "Sun",
  sunToggleTitle: "Sunlight study: move the sun through the day",
  sunPanelAria: "Sunlight study",
  sunPanelTitle: "Sunlight",
  sunSliderAria: "Time of day",
  sunDefault: "Default",
  sunReset: "Reset",
  sunResetTitle: "Back to the default lighting",
  sunEast: "E",
  sunWest: "W",
  guideProgress: (step, total) => `✦ Guide ${step}/${total}`,
  guideStep1: "Step 1: tap a room in the floor plan and drag it aside. “Floor” at the top switches storeys. Watch the 3D house follow.",
  guideStep2: "Step 2: tap “Draw room”, pick a room type, then drag a box. Or tap “Add door” / “Add window” and tap a wall.",
  guideStep3: "Step 3: look at the modeling code written for you. Copy it and hand it to an AI to keep building.",
  guideStep1Short: "Drag a room (Floor is up top)",
  guideStep2Short: "Draw room: pick a type, drag. Or add a door",
  guideStep3Short: "See the code written for you",
  guideDone: "Well done! You can draw a plan, see it in 3D live, and get the code written for you ✨",
  guideDoneShort: "Well done, all three steps ✨",
  guideShowCode: "Show me the code",
  guideCollapse: "Hide guide",
  guideReopen: "✦ Guide",
  tabCode: "Code",
  codeTitle: "Live code",
  codeFormatAria: "Code format",
  codeFormatMcp: "MCP JSON",
  codeFormatTs: "TypeScript",
  codeFormatHandoff: "AI handoff",
  codeModeAria: "How much code",
  codeModeFull: "Whole building",
  codeModeIncremental: "Latest edit",
  codeAria: (format, mode) => `Generated code: ${format}, ${mode}`,
  codeEmpty: "No model yet, so there is no code.",
  codeCopy: "Copy code",
  codeCopied: "Copied",
  codeCopyFailed: "Could not copy. Select the code and copy it by hand.",
  codeDownload: "Download file",
  codeLegendSelected: "Selected room",
  codeLegendLatest: "Your latest edit",
  codeNoteCustomId: 'This building has a custom id. The core library accepts it, but a real MCP server does not: remove "id" from create_building before sending it there.',
  codeNoteNoEdit: "No edit of yours has been recorded yet, so there is no latest-edit code. Edit the model and it appears here.",
  codeNoteCutText: "A text in this edit is longer than 500 characters and was shortened in the record. Use the whole-building code for the full text.",
  planNewFloorName: (level) => (level < 0 ? `Basement ${-level}` : `Floor ${level + 1}`),
  planNewRoomName: (type) => type.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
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
  sandboxResetPreset: "重置当前模板",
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
  exportSvgBtn: "导出蓝图 SVG",
  exportSvgTitle: "把当前楼层下载成可打印的 SVG 平面图",
  planExportSvg: "⬇ 导出蓝图 SVG",
  blueprint: { sheetTitle: "建筑平面图", floor: "楼层", plot: "地块", rooms: "房间数", area: "楼层面积", scale: "比例尺", note: "仅为概念平面示意，非施工图。" },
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
  viewSwitchAria: "视图布局",
  view2d: "2D 平面",
  viewSplit: "分屏 2D/3D",
  view3d: "3D 模型",
  planAria: "2D 平面编辑器",
  planToolsAria: "平面工具",
  planToolSelect: "移动",
  planToolDraw: "画房间",
  planToolDoor: "加门",
  planToolWindow: "加窗",
  planDrawTypeAria: "新房间的类型",
  planRotateCw: "顺时针旋转 90°",
  planRotateCcw: "逆时针旋转 90°",
  edit3dBarAria: "3D 房间编辑",
  edit3dDrag: "3D 拖房间",
  edit3dDragTitle: "打开后，可在 3D 里拖动选中的房间或手柄来移动、缩放。关闭时拖动只转动镜头。",
  planDelete: "删除",
  planDeleteAria: "删除选中的房间或门窗",
  planUndo: "撤销",
  planRedo: "重做",
  planSnapAria: "自动对齐",
  planSnapOff: "关闭（自由拖）",
  planZoomIn: "放大",
  planZoomOut: "缩小",
  planFit: "适配画布",
  planFloorAria: "正在编辑的楼层",
  planAddFloor: "+ 新建楼层",
  planHintSelect: "点房间选中；拖房间移动，拖手柄缩放，沿墙拖动门窗。",
  planHintDraw: "在平面上拖一个框，画出新房间。",
  planHintDoor: "点房间的墙边放一扇门。",
  planHintWindow: "点房间的墙边放一扇窗。",
  planNoWall: "请点在房间的墙上或墙边。",
  planNoFreeSpot: "这面墙没有空位了。",
  planEmpty: "还没有可编辑的楼层。",
  planShowingLatest: "已回到当前模型。编辑只作用于当前模型，不作用于较早的步骤。",
  modelNames: {
    buildings: { "Corner Café Sandbox": "街角咖啡馆沙盒" , "Blank Canvas": "白纸从零画", "Cozy Studio Flat": "温馨单身公寓", "Two-Bedroom Home": "两室一厅小宅" },
    floors: { "1F Café": "1层 咖啡厅", "2F Studio": "2层 工作室" , "1F": "1层" },
    rooms: {
      "Entry": "玄关",
      "Living & Bedroom": "起居卧室",
      "Kitchen": "厨房",
      "Dining Nook": "餐区",
      "Bathroom": "卫生间",
      "Living & Dining": "客餐厅",
      "Hallway": "过道",
      "Master Bedroom": "主卧",
      "Second Bedroom": "次卧",
      "Corner Lobby": "大堂",
      "Café Hall": "咖啡厅",
      "Stair Corridor": "楼梯间",
      "Kitchen & Bar": "厨房吧台",
      "Restroom": "洗手间",
      "Reading Lounge": "阅读区",
      "Design Studio": "工作室",
      "Upper Landing": "二层楼梯",
      "Overlap Demo": "重叠演示房",
      "Out-of-Bounds Demo": "越界演示房",
      "Narrow Room Demo": "过窄演示房",
      "Demo Room": "演示房间",
      "Room A": "房间 A",
      "Room B": "房间 B",
    },
  },
  sandboxNewRoomName: "新房间",
  planMore: "更多",
  planMoreAria: "更多工具：逆时针旋转、自动对齐、缩放、新建楼层",
  planRotateShort: "旋转 90°",
  planRotateCcwShort: "逆时针 90°",
  planSnapLabel: "自动对齐",
  planFloorLabel: "楼层",
  planDrawTypeLabel: "房间类型",
  planDrawContinuous: "连续画",
  planDrawContinuousTitle: "画完一间接着画下一间",
  planToolDrawShort: "画房间",
  planToolDoorShort: "加门",
  planToolWindowShort: "加窗",
  planSnapFine: "0.25 m（精细）",
  planSnapStandard: "0.5 m（标准）",
  planSnapWhole: "1 m（整米）",
  planSnapHelp: "像磁铁一样自动对齐尺寸，防手抖画歪",
  planTemplateLabel: "模板",
  planTemplateAria: "换一个起步模板（点撤销能回到原来的楼）",
  templateNames: { cafe: "街角咖啡馆", blank: "白纸从零画", studio: "温馨单身公寓", two_bedroom: "两室一厅小宅" },
  templateCustom: "自己的楼",
  sandboxTemplateLabel: "起步模板",
  planOpeningContextAria: "选中的门或窗",
  planOpeningDoor: "门",
  planOpeningWindow: "窗",
  planOpeningNarrow: "缩窄 0.2 m",
  planOpeningWiden: "加宽 0.2 m",
  planDeleteDoor: "删门",
  planDeleteWindow: "删窗",
  planDeleteDoorAria: "删掉这扇门（房间保留）",
  planDeleteWindowAria: "删掉这扇窗（房间保留）",
  planOpeningDone: "回到房间",
  planZoomOutLabel: "缩小 −",
  planZoomInLabel: "放大 +",
  codeIntro: "你每画或拖一下，这里都会实时写出建模代码，复制就能发给 AI 接着盖楼。",
  edit3dDragHint: "拖屋顶蓝菱形挪位置，拖圆点调大小",
  guideAria: "新手引导",
  sheetHandleClose: "收起面板（也可以向下滑）",
  sheetHandleOpen: "展开面板（也可以向上滑）",
  xrayLabel: "透视",
  xrayTitle: "墙变透明、掀开屋顶，看清里面的房间",
  sunLabel: "日照",
  sunToggleTitle: "日照模拟：拖动时间看一天里的光影",
  sunPanelAria: "日照模拟",
  sunPanelTitle: "日照时刻",
  sunSliderAria: "一天中的时刻",
  sunDefault: "默认",
  sunReset: "恢复默认",
  sunResetTitle: "回到默认光照",
  sunEast: "东",
  sunWest: "西",
  guideProgress: (step, total) => `✦ 新手 ${step}/${total}`,
  guideStep1: "第 1 步：点一下平面图里的房间拖到旁边，顶部「楼层」可切换几楼，看 3D 房子跟着变",
  guideStep2: "第 2 步：点「画房间」先选房间类型再拉框，或点「加门 / 加窗」往墙上戳一下",
  guideStep3: "第 3 步：看看自动生成的建模代码——复制就能发给 AI 接着盖楼",
  guideStep1Short: "拖一下房间（顶部可切楼层）",
  guideStep2Short: "点「画房间」选类型拉框，或加门窗",
  guideStep3Short: "看看自动写出的代码",
  guideDone: "太棒啦！你已经会画平面、实时变 3D、还能让它自动写代码啦 ✨",
  guideDoneShort: "太棒啦，三步都完成了 ✨",
  guideShowCode: "带我看代码",
  guideCollapse: "收起引导",
  guideReopen: "✦ 新手引导",
  tabCode: "代码",
  codeTitle: "实时代码",
  codeFormatAria: "代码格式",
  codeFormatMcp: "MCP JSON",
  codeFormatTs: "TypeScript",
  codeFormatHandoff: "AI 交接包",
  codeModeAria: "代码范围",
  codeModeFull: "整楼脚本",
  codeModeIncremental: "最近一步增量",
  codeAria: (format, mode) => `生成的代码：${format}，${mode}`,
  codeEmpty: "还没有模型，所以没有代码。",
  codeCopy: "复制代码",
  codeCopied: "已复制",
  codeCopyFailed: "复制失败，请手动选中代码复制。",
  codeDownload: "下载文件",
  codeLegendSelected: "选中的房间",
  codeLegendLatest: "你最近的一次编辑",
  codeNoteCustomId: '这栋楼用了自定义 id。核心库接受它，但真正的 MCP 服务器不接受：发过去之前请删掉 create_building 里的 "id"。',
  codeNoteNoEdit: "还没有记录到你的编辑，所以没有增量代码。改一下模型，这里就会出现。",
  codeNoteCutText: "这次编辑里有一段文字超过 500 个字符，在记录中被截短了。完整文字请用整楼脚本。",
  planNewFloorName: (level) => (level < 0 ? `地下 ${-level} 层` : `${level + 1} 层`),
  planNewRoomName: (type) => ZH_CN_TYPES[type],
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
  sandboxResetPreset: "重設目前範本",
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
  exportSvgBtn: "匯出藍圖 SVG",
  exportSvgTitle: "將目前樓層下載為可列印的 SVG 平面圖",
  planExportSvg: "⬇ 匯出藍圖 SVG",
  blueprint: { sheetTitle: "建築平面圖", floor: "樓層", plot: "地段", rooms: "房間數", area: "樓層面積", scale: "比例尺", note: "只屬概念平面示意，並非施工圖。" },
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
  viewSwitchAria: "視圖佈局",
  view2d: "2D 平面",
  viewSplit: "分屏 2D/3D",
  view3d: "3D 模型",
  planAria: "2D 平面編輯器",
  planToolsAria: "平面工具",
  planToolSelect: "移動",
  planToolDraw: "畫房間",
  planToolDoor: "加門",
  planToolWindow: "加窗",
  planDrawTypeAria: "新房間的類型",
  planRotateCw: "順時針旋轉 90°",
  planRotateCcw: "逆時針旋轉 90°",
  edit3dBarAria: "3D 房間編輯",
  edit3dDrag: "3D 拖房間",
  edit3dDragTitle: "開啟後，可在 3D 內拖動選中的房間或控制點來移動、縮放。關閉時拖動只轉動鏡頭。",
  planDelete: "刪除",
  planDeleteAria: "刪除所選的房間或門窗",
  planUndo: "撤銷",
  planRedo: "重做",
  planSnapAria: "自動對齊",
  planSnapOff: "關閉（自由拖）",
  planZoomIn: "放大",
  planZoomOut: "縮細",
  planFit: "適配畫布",
  planFloorAria: "正在編輯的樓層",
  planAddFloor: "+ 新增樓層",
  planHintSelect: "點擊房間即可選取；拖動房間可移動，拖動手柄可縮放，門窗可沿牆拖動。",
  planHintDraw: "在平面上拖出一個方框，即可畫出新房間。",
  planHintDoor: "點擊房間的牆邊，即可放置一道門。",
  planHintWindow: "點擊房間的牆邊，即可放置一扇窗。",
  planNoWall: "請點擊房間的牆上或牆邊。",
  planNoFreeSpot: "這面牆已沒有空位。",
  planEmpty: "尚未有可編輯的樓層。",
  planShowingLatest: "已返回目前的模型。編輯只會作用於目前的模型，而非較早的步驟。",
  modelNames: {
    buildings: { "Corner Café Sandbox": "街角咖啡店沙盒" , "Blank Canvas": "白紙由零畫", "Cozy Studio Flat": "溫馨開放式單位", "Two-Bedroom Home": "兩房一廳小宅" },
    floors: { "1F Café": "1樓 咖啡廳", "2F Studio": "2樓 工作室" , "1F": "1樓" },
    rooms: {
      "Entry": "玄關",
      "Living & Bedroom": "起居睡房",
      "Kitchen": "廚房",
      "Dining Nook": "飯廳",
      "Bathroom": "浴室",
      "Living & Dining": "客飯廳",
      "Hallway": "走廊",
      "Master Bedroom": "主人房",
      "Second Bedroom": "第二睡房",
      "Corner Lobby": "大堂",
      "Café Hall": "咖啡廳",
      "Stair Corridor": "樓梯間",
      "Kitchen & Bar": "廚房吧枱",
      "Restroom": "洗手間",
      "Reading Lounge": "閱讀區",
      "Design Studio": "工作室",
      "Upper Landing": "二樓樓梯",
      "Overlap Demo": "重疊示範房",
      "Out-of-Bounds Demo": "越界示範房",
      "Narrow Room Demo": "過窄示範房",
      "Demo Room": "示範房間",
      "Room A": "房間 A",
      "Room B": "房間 B",
    },
  },
  sandboxNewRoomName: "新房間",
  planMore: "更多",
  planMoreAria: "更多工具：逆時針旋轉、自動對齊、縮放、新增樓層",
  planRotateShort: "旋轉 90°",
  planRotateCcwShort: "逆時針 90°",
  planSnapLabel: "自動對齊",
  planFloorLabel: "樓層",
  planDrawTypeLabel: "房間類型",
  planDrawContinuous: "連續畫",
  planDrawContinuousTitle: "畫完一間接着畫下一間",
  planToolDrawShort: "畫房間",
  planToolDoorShort: "加門",
  planToolWindowShort: "加窗",
  planSnapFine: "0.25 m（精細）",
  planSnapStandard: "0.5 m（標準）",
  planSnapWhole: "1 m（整米）",
  planSnapHelp: "像磁鐵一樣自動對齊尺寸，防手震畫歪",
  planTemplateLabel: "範本",
  planTemplateAria: "換一個起步範本（按復原可返回原來的樓）",
  templateNames: { cafe: "街角咖啡店", blank: "白紙由零畫", studio: "溫馨開放式單位", two_bedroom: "兩房一廳小宅" },
  templateCustom: "自己的樓",
  sandboxTemplateLabel: "起步範本",
  planOpeningContextAria: "已選取的門或窗",
  planOpeningDoor: "門",
  planOpeningWindow: "窗",
  planOpeningNarrow: "收窄 0.2 m",
  planOpeningWiden: "加闊 0.2 m",
  planDeleteDoor: "刪門",
  planDeleteWindow: "刪窗",
  planDeleteDoorAria: "刪除這道門（房間保留）",
  planDeleteWindowAria: "刪除這扇窗（房間保留）",
  planOpeningDone: "返回房間",
  planZoomOutLabel: "縮細 −",
  planZoomInLabel: "放大 +",
  codeIntro: "你每畫一下或拖一下，這裏都會即時寫出建模代碼，複製就可以交給 AI 繼續建造。",
  edit3dDragHint: "拖屋頂的藍色菱形移位，拖圓點改大小",
  guideAria: "新手指引",
  sheetHandleClose: "收起面板（也可以向下掃）",
  sheetHandleOpen: "展開面板（也可以向上掃）",
  xrayLabel: "透視",
  xrayTitle: "牆身變透明、揭開屋頂，看清裏面的房間",
  sunLabel: "日照",
  sunToggleTitle: "日照模擬：拖動時間看一天裏的光影",
  sunPanelAria: "日照模擬",
  sunPanelTitle: "日照時刻",
  sunSliderAria: "一天中的時刻",
  sunDefault: "預設",
  sunReset: "還原預設",
  sunResetTitle: "回到預設光照",
  sunEast: "東",
  sunWest: "西",
  guideProgress: (step, total) => `✦ 新手 ${step}/${total}`,
  guideStep1: "第 1 步：點一下平面圖裏的房間拖到旁邊，頂部「樓層」可以轉去其他樓層，看 3D 房子跟着變",
  guideStep2: "第 2 步：點「畫房間」先選房間類型再拉框，或點「加門 / 加窗」再點一下牆邊",
  guideStep3: "第 3 步：看看自動寫好的建模代碼——複製就可以交給 AI 繼續建造",
  guideStep1Short: "拖一下房間（頂部可轉樓層）",
  guideStep2Short: "點「畫房間」選類型拉框，或加門窗",
  guideStep3Short: "看看自動寫好的代碼",
  guideDone: "做得好！你已經懂得畫平面、即時變 3D，還可以讓它自動寫代碼 ✨",
  guideDoneShort: "做得好，三步都完成了 ✨",
  guideShowCode: "帶我看代碼",
  guideCollapse: "收起指引",
  guideReopen: "✦ 新手指引",
  tabCode: "代碼",
  codeTitle: "即時代碼",
  codeFormatAria: "代碼格式",
  codeFormatMcp: "MCP JSON",
  codeFormatTs: "TypeScript",
  codeFormatHandoff: "AI 交接包",
  codeModeAria: "代碼範圍",
  codeModeFull: "整幢腳本",
  codeModeIncremental: "最近一步增量",
  codeAria: (format, mode) => `生成的代碼：${format}，${mode}`,
  codeEmpty: "尚未有模型，因此沒有代碼。",
  codeCopy: "複製代碼",
  codeCopied: "已複製",
  codeCopyFailed: "複製失敗，請手動選取代碼後複製。",
  codeDownload: "下載檔案",
  codeLegendSelected: "選中的房間",
  codeLegendLatest: "你最近一次編輯",
  codeNoteCustomId: '這幢建築用了自訂 id。核心程式庫接受，但真正的 MCP 伺服器不接受：傳送前請刪除 create_building 內的 "id"。',
  codeNoteNoEdit: "尚未記錄到你的編輯，因此沒有增量代碼。修改模型後便會在這裏出現。",
  codeNoteCutText: "這次編輯有一段文字超過 500 個字元，在記錄內已被截短。完整文字請用整幢腳本。",
  planNewFloorName: (level) => (level < 0 ? `地庫 ${-level} 層` : `${level + 1} 樓`),
  planNewRoomName: (type) => ZH_HK_TYPES[type],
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
  sandboxResetPreset: "Restableix plantilla",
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
  exportSvgBtn: "Exporta el plànol SVG",
  exportSvgTitle: "Baixa aquesta planta com a plànol SVG imprimible",
  planExportSvg: "⬇ Plànol SVG",
  blueprint: { sheetTitle: "Plànol de planta", floor: "Planta", plot: "Parcel·la", rooms: "Estances", area: "Superfície", scale: "Escala", note: "Plànol conceptual només il·lustratiu. No és un plànol d'obra." },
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
  viewSwitchAria: "Disposició de la vista",
  view2d: "Planta 2D",
  viewSplit: "Dividit 2D/3D",
  view3d: "Model 3D",
  planAria: "Editor de planta 2D",
  planToolsAria: "Eines de la planta",
  planToolSelect: "Mou",
  planToolDraw: "Dibuixa estança",
  planToolDoor: "+ Porta",
  planToolWindow: "+ Finestra",
  planDrawTypeAria: "Tipus de la nova estança",
  planRotateCw: "Gira 90° en sentit horari",
  planRotateCcw: "Gira 90° en sentit antihorari",
  edit3dBarAria: "Edició 3D de l’espai",
  edit3dDrag: "Arrossega estances en 3D",
  edit3dDragTitle: "Activa-ho per arrossegar en 3D l’espai seleccionat o les seves nanses per moure’l i redimensionar-lo. Desactivat, arrossegar només mou la càmera.",
  planDelete: "Suprimeix",
  planDeleteAria: "Suprimeix l'estança, la porta o la finestra seleccionada",
  planUndo: "Desfés",
  planRedo: "Refés",
  planSnapAria: "Alineació",
  planSnapOff: "Desactivat (lliure)",
  planZoomIn: "Amplia",
  planZoomOut: "Redueix",
  planFit: "Ajusta al llenç",
  planFloorAria: "Planta que s'edita",
  planAddFloor: "+ Planta nova",
  planHintSelect: "Toca una estança per seleccionar-la. Arrossega-la per moure-la, arrossega una nansa per redimensionar-la, arrossega una porta o finestra al llarg de la paret.",
  planHintDraw: "Arrossega sobre la planta per dibuixar una estança nova.",
  planHintDoor: "Toca una paret d'una estança, o just al costat, per posar-hi una porta.",
  planHintWindow: "Toca una paret d'una estança, o just al costat, per posar-hi una finestra.",
  planNoWall: "Toca una paret d'una estança o just al costat.",
  planNoFreeSpot: "No queda espai lliure en aquesta paret.",
  planEmpty: "Encara no hi ha cap planta per editar.",
  planShowingLatest: "Has tornat al model actual. Les edicions s'hi apliquen, no a un pas anterior.",
  modelNames: {
    buildings: { "Corner Café Sandbox": "Cafè de la cantonada (entorn de proves)" , "Blank Canvas": "Full en blanc", "Cozy Studio Flat": "Estudi acollidor", "Two-Bedroom Home": "Pis de dues habitacions" },
    floors: { "1F Café": "PB Cafè", "2F Studio": "P1 Estudi" , "1F": "PB" },
    rooms: {
      "Entry": "Entrada",
      "Living & Bedroom": "Sala i dormitori",
      "Kitchen": "Cuina",
      "Dining Nook": "Racó de menjador",
      "Bathroom": "Bany",
      "Living & Dining": "Sala i menjador",
      "Hallway": "Passadís",
      "Master Bedroom": "Dormitori principal",
      "Second Bedroom": "Segon dormitori",
      "Corner Lobby": "Vestíbul",
      "Café Hall": "Sala del cafè",
      "Stair Corridor": "Escala",
      "Kitchen & Bar": "Cuina i barra",
      "Restroom": "Lavabo",
      "Reading Lounge": "Sala de lectura",
      "Design Studio": "Estudi",
      "Upper Landing": "Replà",
      "Overlap Demo": "Demo de solapament",
      "Out-of-Bounds Demo": "Demo fora de límits",
      "Narrow Room Demo": "Demo estança estreta",
      "Demo Room": "Estança demo",
      "Room A": "Estança A",
      "Room B": "Estança B",
    },
  },
  sandboxNewRoomName: "Estança nova",
  planMore: "Més",
  planMoreAria: "Més eines: gir antihorari, alineació, zoom, planta nova",
  planRotateShort: "Gira 90°",
  planRotateCcwShort: "Gira 90° a l’inrevés",
  planSnapLabel: "Alineació",
  planFloorLabel: "Planta",
  planDrawTypeLabel: "Tipus",
  planDrawContinuous: "Seguit",
  planDrawContinuousTitle: "Continua dibuixant estances una rere l’altra",
  planToolDrawShort: "Dibuixa",
  planToolDoorShort: "Porta",
  planToolWindowShort: "Finestra",
  planSnapFine: "0.25 m (fi)",
  planSnapStandard: "0.5 m (estàndard)",
  planSnapWhole: "1 m (sencer)",
  planSnapHelp: "Alinea les mides com un imant perquè les parets encaixin",
  planTemplateLabel: "Plantilla",
  planTemplateAria: "Comença des d'una plantilla (Desfés recupera el teu edifici)",
  templateNames: { cafe: "Cafè de la cantonada", blank: "Full en blanc", studio: "Estudi acollidor", two_bedroom: "Pis de dues habitacions" },
  templateCustom: "Edifici propi",
  sandboxTemplateLabel: "Plantilla",
  planOpeningContextAria: "Porta o finestra seleccionada",
  planOpeningDoor: "Porta",
  planOpeningWindow: "Finestra",
  planOpeningNarrow: "0.2 m més estreta",
  planOpeningWiden: "0.2 m més ampla",
  planDeleteDoor: "Treu porta",
  planDeleteWindow: "Treu finestra",
  planDeleteDoorAria: "Elimina aquesta porta (l'habitació es manté)",
  planDeleteWindowAria: "Elimina aquesta finestra (l'habitació es manté)",
  planOpeningDone: "Torna a l'habitació",
  planZoomOutLabel: "Redueix −",
  planZoomInLabel: "Amplia +",
  codeIntro: "Cada cop que dibuixes o arrossegues, aquí s’escriu el codi de modelatge en directe. Copia’l i passa’l a una IA perquè continuï construint.",
  edit3dDragHint: "Arrossega el rombe blau de la coberta per moure, i un punt per canviar la mida",
  guideAria: "Guia per a principiants",
  sheetHandleClose: "Plega el panell (o llisca avall)",
  sheetHandleOpen: "Desplega el panell (o llisca amunt)",
  xrayLabel: "Raigs X",
  xrayTitle: "Parets transparents i sense teulada",
  sunLabel: "Sol",
  sunToggleTitle: "Estudi d'assolellament: mou el sol al llarg del dia",
  sunPanelAria: "Estudi d'assolellament",
  sunPanelTitle: "Llum solar",
  sunSliderAria: "Hora del dia",
  sunDefault: "Per defecte",
  sunReset: "Restableix",
  sunResetTitle: "Torna a la llum per defecte",
  sunEast: "E",
  sunWest: "O",
  guideProgress: (step, total) => `✦ Guia ${step}/${total}`,
  guideStep1: "Pas 1: toca una estança de la planta i arrossega-la a un costat. A dalt, «Planta» canvia de pis. Mira com la casa en 3D la segueix.",
  guideStep2: "Pas 2: toca «Dibuixa estança», tria el tipus i arrossega un rectangle. O toca «+ Porta» / «+ Finestra» i després una paret.",
  guideStep3: "Pas 3: mira el codi de modelatge que s’ha escrit sol. Copia’l i passa’l a una IA perquè continuï construint.",
  guideStep1Short: "Arrossega una estança (Planta, a dalt)",
  guideStep2Short: "Dibuixa: tria tipus i arrossega, o afegeix porta",
  guideStep3Short: "Mira el codi que s’ha escrit sol",
  guideDone: "Molt bé! Ja saps dibuixar una planta, veure’l en 3D en directe i obtenir-ne el codi ✨",
  guideDoneShort: "Molt bé, els tres passos fets ✨",
  guideShowCode: "Ensenya’m el codi",
  guideCollapse: "Amaga la guia",
  guideReopen: "✦ Guia",
  tabCode: "Codi",
  codeTitle: "Codi en viu",
  codeFormatAria: "Format del codi",
  codeFormatMcp: "MCP JSON",
  codeFormatTs: "TypeScript",
  codeFormatHandoff: "Traspàs a la IA",
  codeModeAria: "Abast del codi",
  codeModeFull: "Tot l’edifici",
  codeModeIncremental: "Última edició",
  codeAria: (format, mode) => `Codi generat: ${format}, ${mode}`,
  codeEmpty: "Encara no hi ha cap model i, per tant, tampoc codi.",
  codeCopy: "Copia el codi",
  codeCopied: "Copiat",
  codeCopyFailed: "No s’ha pogut copiar. Selecciona el codi i copia’l a mà.",
  codeDownload: "Baixa el fitxer",
  codeLegendSelected: "Espai seleccionat",
  codeLegendLatest: "La teva última edició",
  codeNoteCustomId: 'Aquest edifici té un id personalitzat. La biblioteca central l’accepta, però un servidor MCP real no: treu "id" de create_building abans d’enviar-l’hi.',
  codeNoteNoEdit: "Encara no s’ha registrat cap edició teva i, per tant, no hi ha codi incremental. Edita el model i apareixerà aquí.",
  codeNoteCutText: "Un text d’aquesta edició té més de 500 caràcters i s’ha escurçat al registre. Fes servir el codi de tot l’edifici per tenir el text sencer.",
  planNewFloorName: (level) => (level < 0 ? `Soterrani ${-level}` : `Planta ${level + 1}`),
  planNewRoomName: (type) => CA_TYPES[type],
  sandboxSelectRoomHint: "Prem qualsevol estança a la vista 3D per editar-la o suprimir-la.",
};

export const MESSAGES: Record<Locale, Messages> = {
  en: EN,
  "zh-CN": ZH_CN,
  "zh-HK": ZH_HK,
  ca: CA,
};
