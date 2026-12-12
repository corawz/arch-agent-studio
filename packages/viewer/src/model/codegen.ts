/**
 * Deterministic code generation for the sandbox editor (Phase 2, WP1).
 *
 * Turns a Building (or the steps of a ModelingSession trace) into MCP tool calls, and renders those
 * calls as MCP JSON, as a TypeScript script for @arch-agent-studio/core, or as a handoff text for an
 * AI agent. Pure functions: no DOM, no storage, no clock, the same input always gives the same text.
 *
 * Round-trip contract: for any building that the core operations can produce (floors in ascending
 * level order, no repeated level, strings trimmed, i.e. what BuildingSchema parsing returns)
 *   replayMcpCalls(buildingToMcpCalls(b)).building   deep-equals   b.
 */
import {
  DEFAULT_FLOOR_HEIGHT, ModelingSession, slugify, summarizeBuilding, validateBuilding,
  type Building, type CreateBuildingInput, type Opening, type Room, type SessionOptions, type StepResult,
  type TraceStep, type ValidationReport,
} from "@arch-agent-studio/core";

export interface McpToolCall {
  tool: string;
  args: Record<string, unknown>;
}

/** Tools that change the building, in the argument shape the MCP server and the session trace use. */
export const MUTATING_TOOLS = ["create_building", "upsert_floor", "add_room", "add_rooms_batch", "modify_room", "delete_room"] as const;
const READ_ONLY_TOOLS = new Set(["validate_layout", "get_scene_state", "export_scene", "get_preview_info"]);

/** The MCP server accepts at most this many rooms in one add_rooms_batch call. */
export const MAX_ROOMS_PER_BATCH = 200;
/** create_building can create at most this many default floors (levels 0..n-1). */
const MAX_DEFAULT_FLOORS = 200;

export interface BuildingToMcpOptions {
  /** One add_rooms_batch per floor (default) or one add_room per room. */
  batch?: boolean;
  /** Append a final validate_layout call (default true). */
  validate?: boolean;
}

export class CodegenReplayError extends Error {
  constructor(readonly callIndex: number, readonly tool: string, message: string) {
    super(`MCP call #${callIndex} (${tool}) ${message}`);
    this.name = "CodegenReplayError";
  }
}

// ---------------------------------------------------------------- building -> calls

function cloneJson<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map((v) => cloneJson(v as unknown)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (v !== undefined) out[k] = cloneJson(v);
  return out as T;
}

function openingArgs(o: Opening): Record<string, unknown> {
  return { id: o.id, kind: o.kind, wall: o.wall, offset: o.offset, width: o.width, ...(o.height !== undefined ? { height: o.height } : {}) };
}

/** A room as tool arguments, keys in one fixed order so the generated text is stable. */
function roomArgs(r: Room): Record<string, unknown> {
  return {
    id: r.id, name: r.name, type: r.type, x: r.x, y: r.y, width: r.width, depth: r.depth,
    ...(r.hasLift !== undefined ? { hasLift: r.hasLift } : {}),
    ...(r.openings !== undefined ? { openings: r.openings.map(openingArgs) } : {}),
  };
}

/** True when create_building must carry an explicit id to reproduce this building. */
export function needsExplicitBuildingId(building: Building): boolean {
  return building.id !== slugify(building.name);
}

/**
 * The shortest clean call sequence that rebuilds `building` from nothing:
 * create_building, upsert_floor for every floor create_building cannot produce by itself (a level
 * outside 0..n-1, a custom name or a custom height), the rooms floor by floor, then validate_layout.
 *
 * create_building carries `id` only when the id is not the one derived from the name. The MCP
 * server's create_building tool does not accept `id` (the core operation does), so such a call
 * replays in-process but would be refused by a real server; see needsExplicitBuildingId().
 */
export function buildingToMcpCalls(building: Building, opts: BuildingToMcpOptions = {}): McpToolCall[] {
  const batch = opts.batch ?? true;
  const floors = [...building.floors].sort((a, b) => a.level - b.level);
  const levels = new Set(floors.map((f) => f.level));
  let defaultFloors = 0;
  while (defaultFloors < MAX_DEFAULT_FLOORS && levels.has(defaultFloors)) defaultFloors++;

  const calls: McpToolCall[] = [{
    tool: "create_building",
    args: {
      ...(needsExplicitBuildingId(building) ? { id: building.id } : {}),
      name: building.name,
      width: building.footprint.width,
      depth: building.footprint.depth,
      ...(defaultFloors !== 1 ? { floorsCount: defaultFloors } : {}),
      ...(building.floorHeight !== DEFAULT_FLOOR_HEIGHT ? { floorHeight: building.floorHeight } : {}),
      ...(building.description !== undefined ? { description: building.description } : {}),
    },
  }];

  for (const f of floors) {
    const isDefault = f.level >= 0 && f.level < defaultFloors && f.name === `${f.level + 1}F` && f.height === undefined;
    if (!isDefault) {
      calls.push({ tool: "upsert_floor", args: { level: f.level, name: f.name, ...(f.height !== undefined ? { height: f.height } : {}) } });
    }
  }
  for (const f of floors) {
    if (batch) {
      for (let i = 0; i < f.rooms.length; i += MAX_ROOMS_PER_BATCH) {
        calls.push({ tool: "add_rooms_batch", args: { floorLevel: f.level, rooms: f.rooms.slice(i, i + MAX_ROOMS_PER_BATCH).map(roomArgs) } });
      }
    } else {
      for (const r of f.rooms) calls.push({ tool: "add_room", args: { floorLevel: f.level, ...roomArgs(r) } });
    }
  }
  if (opts.validate ?? true) calls.push({ tool: "validate_layout", args: {} });
  return calls;
}

// ---------------------------------------------------------------- calls -> session

function numberArg(call: McpToolCall, index: number, key: string): number {
  const v = call.args[key];
  if (typeof v !== "number") throw new CodegenReplayError(index, call.tool, `needs a numeric "${key}".`);
  return v;
}
function stringArg(call: McpToolCall, index: number, key: string): string {
  const v = call.args[key];
  if (typeof v !== "string") throw new CodegenReplayError(index, call.tool, `needs a string "${key}".`);
  return v;
}

function runCall(session: ModelingSession, call: McpToolCall, index: number): StepResult {
  const a = call.args;
  switch (call.tool) {
    case "create_building": return session.createBuilding(a as unknown as CreateBuildingInput);
    case "upsert_floor": return session.upsertFloor(a as { level: number; name: string; height?: number });
    case "add_room": {
      const { floorLevel: _level, ...room } = a;
      return session.addRoom(numberArg(call, index, "floorLevel"), room);
    }
    case "add_rooms_batch": {
      if (!Array.isArray(a.rooms)) throw new CodegenReplayError(index, call.tool, 'needs a "rooms" array.');
      return session.addRoomsBatch(numberArg(call, index, "floorLevel"), a.rooms);
    }
    case "modify_room": return session.modifyRoom(numberArg(call, index, "floorLevel"), stringArg(call, index, "id"), a.patch);
    case "delete_room": return session.deleteRoom(numberArg(call, index, "floorLevel"), stringArg(call, index, "id"));
    case "validate_layout": return session.validateLayout();
    default:
      if (READ_ONLY_TOOLS.has(call.tool)) return session.recordRead(call.tool, a, `${call.tool} (read-only, skipped in replay)`);
      throw new CodegenReplayError(index, call.tool, "is not a modeling tool this replay knows.");
  }
}

/**
 * Run the calls in order on a fresh ModelingSession and return it. Throws CodegenReplayError
 * (with the index of the offending call) as soon as one call is unknown, malformed or refused,
 * so a caller never mistakes a half-built model for the whole one.
 */
export function replayMcpCalls(calls: readonly McpToolCall[], options: SessionOptions = {}): ModelingSession {
  const session = new ModelingSession(options);
  calls.forEach((call, index) => {
    const result = runCall(session, call, index);
    if (!result.ok) throw new CodegenReplayError(index, call.tool, `was refused: ${result.error?.message ?? result.summary}`);
  });
  return session;
}

// ---------------------------------------------------------------- trace -> calls

/** The step as an MCP call, or null when it did not change the building (failed or read-only). */
export function stepToMcpCall(step: TraceStep): McpToolCall | null {
  if (!step.ok || !step.mutated) return null;
  return { tool: step.toolName, args: cloneJson(step.args) };
}

/** Only the steps that changed the building, in order. Trace arguments are the sanitised ones (strings over 500 characters are cut). */
export function stepsToMcpCalls(steps: readonly TraceStep[]): McpToolCall[] {
  const calls: McpToolCall[] = [];
  for (const s of steps) {
    const c = stepToMcpCall(s);
    if (c) calls.push(c);
  }
  return calls;
}

/** True when the value holds a string the session trace cut at 500 characters (sanitizeArgs appends an ellipsis). */
function hasCutString(value: unknown): boolean {
  if (typeof value === "string") return value.length === 501 && value.charCodeAt(500) === 0x2026;
  if (Array.isArray(value)) return value.some(hasCutString);
  if (typeof value === "object" && value !== null) return Object.values(value).some(hasCutString);
  return false;
}

/** The most recent step that changed the building, if any. */
export function lastMutatingStep(steps: readonly TraceStep[]): TraceStep | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (s && s.ok && s.mutated) return s;
  }
  return undefined;
}

// ---------------------------------------------------------------- rendering

export type CodeFormat = "mcp-json" | "typescript" | "ai-handoff";
export type CodeMode = "full" | "incremental";

/** Lines (1-based, inclusive) of the generated text that belong to one call or to one room inside it. */
export interface CodeLineRange {
  kind: "call" | "room";
  /** Index into GeneratedCode.calls. */
  callIndex: number;
  tool: string;
  floorLevel?: number;
  roomId?: string;
  startLine: number;
  endLine: number;
}

export interface GenerateCodeInput {
  building: Building;
  format: CodeFormat;
  /** "full" (default): the clean script for the whole building. "incremental": only the latest edit in `steps`. */
  mode?: CodeMode;
  /** The session trace; needed for "incremental" and for the "latest edit" part of the handoff. */
  steps?: readonly TraceStep[];
  /** Validation report for the handoff; computed from `building` when omitted. */
  validation?: ValidationReport;
  /** Passed to buildingToMcpCalls in "full" mode. */
  batch?: boolean;
}

export interface GeneratedCode {
  format: CodeFormat;
  mode: CodeMode;
  code: string;
  /** The calls the text was rendered from ("full": the rebuild; "incremental": the latest edit, or none). */
  calls: McpToolCall[];
  lineRanges: CodeLineRange[];
  /** Caveats a user should see next to the code. */
  notes: string[];
}

const LINE_SEPARATORS = new RegExp(`[${String.fromCharCode(0x2028, 0x2029)}]`, "g");

/**
 * One-line JSON with spaces, e.g. `{ "id": "a", "x": 1 }`. Strings go through JSON.stringify, so
 * quotes, backslashes and newlines are escaped; U+2028/U+2029 are escaped too so the text is one
 * line in every JavaScript engine. The result is valid JSON and a valid TypeScript expression.
 */
export function inlineJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string") return JSON.stringify(value).replace(LINE_SEPARATORS, (c) => (c.charCodeAt(0) === 0x2028 ? "\\u2028" : "\\u2029"));
  if (typeof value === "number") return Number.isFinite(value) ? String(Object.is(value, -0) ? 0 : value) : "null";
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.length === 0 ? "[]" : `[${value.map(inlineJson).join(", ")}]`;
  if (typeof value === "object") {
    const parts = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${inlineJson(k)}: ${inlineJson(v)}`);
    return parts.length === 0 ? "{}" : `{ ${parts.join(", ")} }`;
  }
  return "null";
}

/** Collects lines and remembers which of them belong to which call/room. */
class Writer {
  readonly lines: string[] = [];
  readonly ranges: CodeLineRange[] = [];
  push(...lines: string[]): void { this.lines.push(...lines); }
  get nextLine(): number { return this.lines.length + 1; }
  mark(range: Omit<CodeLineRange, "endLine">): void {
    this.ranges.push({ ...range, endLine: this.lines.length });
  }
}

function floorLevelOf(call: McpToolCall): number | undefined {
  const key = call.tool === "upsert_floor" ? "level" : "floorLevel";
  const v = call.args[key];
  return typeof v === "number" ? v : undefined;
}
function roomIdOf(call: McpToolCall): string | undefined {
  if (call.tool !== "add_room" && call.tool !== "modify_room" && call.tool !== "delete_room") return undefined;
  return typeof call.args.id === "string" ? call.args.id : undefined;
}
function batchRooms(call: McpToolCall): Record<string, unknown>[] | null {
  if (call.tool !== "add_rooms_batch" || !Array.isArray(call.args.rooms)) return null;
  return call.args.rooms as Record<string, unknown>[];
}

/** Record the range of a call written from `start` to the current last line, plus a room range when it is a one-room call. */
function markCall(w: Writer, call: McpToolCall, callIndex: number, start: number): void {
  const floorLevel = floorLevelOf(call);
  const base = { callIndex, tool: call.tool, ...(floorLevel !== undefined ? { floorLevel } : {}) };
  w.mark({ kind: "call", ...base, startLine: start });
  const roomId = roomIdOf(call);
  if (roomId !== undefined) w.mark({ kind: "room", ...base, roomId, startLine: start });
}

function markBatchRoom(w: Writer, call: McpToolCall, callIndex: number, room: Record<string, unknown>): void {
  const floorLevel = floorLevelOf(call);
  w.mark({
    kind: "room", callIndex, tool: call.tool,
    ...(floorLevel !== undefined ? { floorLevel } : {}),
    ...(typeof room.id === "string" ? { roomId: room.id } : {}),
    startLine: w.lines.length,
  });
}

/** The calls as a JSON array: one line per call, except add_rooms_batch which gets one line per room. */
function writeMcpJson(w: Writer, calls: readonly McpToolCall[], indent = ""): void {
  if (calls.length === 0) { w.push(`${indent}[]`); return; }
  w.push(`${indent}[`);
  calls.forEach((call, i) => {
    const comma = i < calls.length - 1 ? "," : "";
    const start = w.nextLine;
    const rooms = batchRooms(call);
    if (rooms) {
      const { rooms: _rooms, ...rest } = call.args;
      const head = Object.entries(rest).map(([k, v]) => `${inlineJson(k)}: ${inlineJson(v)}, `).join("");
      w.push(`${indent}  { "tool": ${inlineJson(call.tool)}, "args": { ${head}"rooms": [`);
      rooms.forEach((room, j) => {
        w.push(`${indent}    ${inlineJson(room)}${j < rooms.length - 1 ? "," : ""}`);
        markBatchRoom(w, call, i, room);
      });
      w.push(`${indent}  ] } }${comma}`);
    } else {
      w.push(`${indent}  { "tool": ${inlineJson(call.tool)}, "args": ${inlineJson(call.args)} }${comma}`);
    }
    markCall(w, call, i, start);
  });
  w.push(`${indent}]`);
  // Room ranges were pushed before their call's range; put every call before its rooms.
  sortRanges(w);
}

function sortRanges(w: Writer): void {
  w.ranges.sort((a, b) => a.callIndex - b.callIndex || (a.kind === b.kind ? a.startLine - b.startLine : a.kind === "call" ? -1 : 1));
}

/** One call as TypeScript statements on a ModelingSession called `session`. */
function writeTsCall(w: Writer, call: McpToolCall, callIndex: number, indent: string): void {
  const a = call.args;
  const start = w.nextLine;
  const level = inlineJson(a.floorLevel);
  switch (call.tool) {
    case "create_building": w.push(`${indent}session.createBuilding(${inlineJson(a)});`); break;
    case "upsert_floor": w.push(`${indent}session.upsertFloor(${inlineJson(a)});`); break;
    case "add_room": {
      const { floorLevel: _level, ...room } = a;
      w.push(`${indent}session.addRoom(${level}, ${inlineJson(room)});`);
      break;
    }
    case "add_rooms_batch": {
      const rooms = batchRooms(call) ?? [];
      w.push(`${indent}session.addRoomsBatch(${level}, [`);
      for (const room of rooms) {
        w.push(`${indent}  ${inlineJson(room)},`);
        markBatchRoom(w, call, callIndex, room);
      }
      w.push(`${indent}]);`);
      break;
    }
    case "modify_room": w.push(`${indent}session.modifyRoom(${level}, ${inlineJson(a.id)}, ${inlineJson(a.patch ?? {})});`); break;
    case "delete_room": w.push(`${indent}session.deleteRoom(${level}, ${inlineJson(a.id)});`); break;
    case "validate_layout": w.push(`${indent}session.validateLayout();`); break;
    // The tool name goes through inlineJson like every other string, so it cannot end the comment line.
    default: w.push(`${indent}// Skipped ${inlineJson(call.tool)}: not a modeling call this script can run.`); break;
  }
  markCall(w, call, callIndex, start);
}

function writeTypeScript(w: Writer, calls: readonly McpToolCall[], mode: CodeMode, building: Building): void {
  w.push("// Generated by Arch Agent Studio from the visual editor. Deterministic: the same model gives the same code.");
  if (mode === "full") {
    w.push(
      `// Rebuilds ${inlineJson(building.name)} from nothing. Lengths are metres; X grows east, Y grows north.`,
      'import { ModelingSession } from "@arch-agent-studio/core";',
      "",
      "export function buildModel(): ModelingSession {",
      "  const session = new ModelingSession();",
    );
    calls.forEach((c, i) => writeTsCall(w, c, i, "  "));
    w.push("  return session;", "}");
  } else {
    w.push(
      "// The latest edit only. Apply it to a session that already holds the model as it was before the edit.",
      'import type { ModelingSession } from "@arch-agent-studio/core";',
      "",
      "export function applyLastEdit(session: ModelingSession): void {",
    );
    if (calls.length === 0) w.push("  // No edit yet.");
    calls.forEach((c, i) => writeTsCall(w, c, i, "  "));
    w.push("}");
  }
  sortRanges(w);
}

function writeHandoff(
  w: Writer, building: Building, validation: ValidationReport, rebuild: readonly McpToolCall[],
  latest: TraceStep | undefined, mode: CodeMode,
): void {
  const s = summarizeBuilding(building);
  w.push(
    "# Arch Agent Studio: AI handoff",
    "",
    "A person sketched this building in the visual editor and is handing it to you to continue.",
    "Lengths are metres. X grows east, Y grows north; the footprint is (0,0)..(width,depth).",
    "",
    "## Building",
    `- name: ${inlineJson(building.name)} (id ${inlineJson(building.id)})`,
    `- footprint: ${s.footprint.width} x ${s.footprint.depth} m, default storey height ${building.floorHeight} m`,
    `- ${s.floorCount} floor(s), ${s.roomCount} room(s), ${s.totalRoomArea} m2 of rooms`,
  );
  for (const f of s.floors) w.push(`  - level ${f.level} ${inlineJson(f.name)}: ${f.roomCount} room(s), ${f.roomArea} m2`);

  w.push("", "## Validation");
  w.push(validation.valid && validation.warningCount === 0
    ? "Passed: no errors, no warnings."
    : `${validation.valid ? "Passed with warnings" : "FAILED"}: ${validation.errorCount} error(s), ${validation.warningCount} warning(s).`);
  for (const issue of validation.issues) {
    const where = [
      issue.floorLevel === null ? "all floors" : `floor ${issue.floorLevel}`,
      ...(issue.roomIds.length ? [`rooms ${issue.roomIds.map((id) => inlineJson(id)).join(", ")}`] : []),
    ].join("; ");
    w.push(`- [${issue.severity}] ${issue.code} (${where}): ${oneLine(issue.message)} Fix: ${oneLine(issue.suggestion)}`);
  }

  w.push("", "## Latest edit");
  const latestCall = latest ? stepToMcpCall(latest) : null;
  if (latest && latestCall) {
    w.push(`Step ${latest.stepIndex}: ${oneLine(latest.summary)}`, "", "```json");
    const start = w.nextLine;
    w.push(`{ "tool": ${inlineJson(latestCall.tool)}, "args": ${inlineJson(latestCall.args)} }`);
    if (mode === "incremental") markCall(w, latestCall, 0, start);
    w.push("```");
  } else {
    w.push("None recorded.");
  }

  if (mode === "full") {
    w.push("", "## Rebuild from nothing (MCP tool calls, in order)", "", "```json");
    writeMcpJson(w, rebuild);
    w.push("```");
  }
  w.push(
    "", "## How to continue",
    mode === "full"
      ? "Run the calls above on the arch-agent-studio MCP server to get exactly this model, then keep editing"
      : "The model already exists on your side; the edit above is the only change since. Keep editing",
    "with modify_room / add_room / delete_room and call validate_layout until it reports no errors.",
  );
}

function oneLine(s: string): string { return s.replace(/\s+/g, " ").trim(); }

/**
 * Render the model as text in one of three formats.
 *  - "mcp-json":   a JSON array of { tool, args } (JSON.parse gives back `calls`).
 *  - "typescript": a script for @arch-agent-studio/core (`buildModel()` in full mode, `applyLastEdit(session)` in incremental mode).
 *  - "ai-handoff": Markdown for an AI agent: building summary, validation issues, latest edit and (full mode) the rebuild calls.
 * `lineRanges` says which lines belong to which call and room, so a UI can highlight the latest change.
 *
 * "Latest edit" is simply the last building-changing step in `steps`. A session that was rebuilt
 * from a snapshot (history.ts restoreSessionToBuilding, after undo/redo) has the rebuild as its
 * trace, so its last step is not something the user did: after an undo/redo pass no `steps` (or
 * only the steps recorded since) until the user edits again.
 */
export function generateModelingCode(input: GenerateCodeInput): GeneratedCode {
  const mode: CodeMode = input.mode ?? "full";
  const latest = lastMutatingStep(input.steps ?? []);
  const rebuild = buildingToMcpCalls(input.building, input.batch === undefined ? {} : { batch: input.batch });
  const latestCall = latest ? stepToMcpCall(latest) : null;
  const calls = mode === "full" ? rebuild : latestCall ? [latestCall] : [];

  const notes: string[] = [];
  if (calls.some((c) => c.tool === "create_building" && c.args.id !== undefined)) {
    notes.push('create_building carries a custom "id". The core library accepts it, but the MCP server\'s create_building tool does not: remove "id" before sending this call to a real MCP server (the building id is then derived from its name).');
  }
  if (mode === "incremental" && calls.length === 0) notes.push("No edit has been recorded yet, so there is no incremental code.");
  if (mode === "incremental" && calls.some((c) => hasCutString(c.args))) {
    notes.push("A text in this edit is longer than 500 characters and was cut in the session trace, so the incremental code carries the shortened text. Use the full-building code for the complete text.");
  }

  const w = new Writer();
  if (input.format === "mcp-json") writeMcpJson(w, calls);
  else if (input.format === "typescript") writeTypeScript(w, calls, mode, input.building);
  else writeHandoff(w, input.building, input.validation ?? validateBuilding(input.building), rebuild, latest, mode);

  return { format: input.format, mode, code: w.lines.join("\n") + "\n", calls, lineRanges: w.ranges, notes };
}
