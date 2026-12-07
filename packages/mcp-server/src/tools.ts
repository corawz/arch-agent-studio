/**
 * The MCP server: ten restricted modeling tools over one ModelingSession.
 * No tool evaluates code; the model can only be changed through these structured calls.
 *
 * Arguments are validated here (strictly: unknown fields are refused, not dropped) rather
 * than by the SDK, so that every call, including a malformed one, lands in the session
 * trace and gets the same { ok:false, error:{ code, message, suggestion } } reply.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import {
  ArchError, ModelingSession, OPENING_KINDS, ROOM_TYPES, WALLS, MAX_COORDINATE,
  buildGltf, exportBuildingJson, formatZodError, summarizeBuilding, type StepResult,
} from "@arch-agent-studio/core";
import { writeExportFile } from "./exportPath.js";
import { disabledPreviewInfo, type PreviewInfo } from "./preview.js";

export const SERVER_NAME = "arch-agent-studio";
export const SERVER_VERSION = "0.1.0";
/** Larger exports must be written to a file instead of being returned into the agent's context. */
export const MAX_INLINE_EXPORT_BYTES = 256 * 1024;

export const CONVENTIONS =
  "Units: metres. Plan coordinates: X grows east (building width), Y grows north (building depth); " +
  "the footprint is the rectangle from (0,0) to (width,depth). A room is the axis-aligned rectangle " +
  "with south-west corner (x,y), size width (along X) by depth (along Y). Floors: level 0 = ground floor, 1 = next floor up.";

const INSTRUCTIONS =
  "Architectural massing tools. " + CONVENTIONS + " Typical flow: create_building -> add_rooms_batch per floor -> " +
  "read the returned validation -> fix each error with modify_room (or delete_room) until validation.valid is true -> export_scene. " +
  "Every changing tool returns a validation report; each issue has code, roomIds, a message with exact coordinates and a suggestion. " +
  "A failed call returns { ok:false, error:{ code, message, suggestion } } and changes nothing. " +
  "Rooms may share walls but must not overlap or leave the footprint. This is geometry checking only, not building-code compliance.";

const num = () => z.number().finite().min(-MAX_COORDINATE).max(MAX_COORDINATE);
const id = () => z.string().trim().min(1).max(64);
const OpeningInput = z.object({
  id: id().describe("Unique within the room"),
  kind: z.enum(OPENING_KINDS),
  wall: z.enum(WALLS).describe("north = the y+depth side, south = the y side, east = the x+width side, west = the x side"),
  offset: num().describe("Metres from the wall's west end (north/south walls) or south end (east/west walls) to the opening's start"),
  width: num().describe("Opening width in metres; offset + width must not exceed the wall length"),
  height: num().positive().optional(),
}).strict();
const roomShape = {
  id: id().describe('Unique in the whole building, e.g. "f1-lobby"'),
  name: z.string().trim().min(1).max(120),
  type: z.enum(ROOM_TYPES),
  x: num().describe("West edge, metres from the footprint's west side"),
  y: num().describe("South edge, metres from the footprint's south side"),
  width: num().describe("Size along X in metres (min 1.5, corridors 1.2)"),
  depth: num().describe("Size along Y in metres (min 1.5, corridors 1.2)"),
  openings: z.array(OpeningInput).max(64).optional().describe("Doors and windows on this room's walls (kept in the model; not drawn in the glTF export)"),
  hasLift: z.boolean().optional().describe('Stair rooms only: the stair core also holds a lift shaft (a 2 m bay at the far end when the room long side is at least 5 m)'),
};
const floorLevel = z.number().int().describe("Floor level: 0 = ground floor. The floor must exist (create_building or upsert_floor).");

type ToolReply = { content: { type: "text"; text: string }[]; isError?: boolean };
function reply(body: Record<string, unknown>, isError = false): ToolReply {
  return { content: [{ type: "text", text: JSON.stringify(body) }], ...(isError ? { isError: true } : {}) };
}
function stepReply(r: StepResult, extra: Record<string, unknown> = {}): ToolReply {
  if (!r.ok) return reply({ ok: false, error: r.error, stepIndex: r.step.stepIndex }, true);
  return reply({ ok: true, summary: r.summary, stepIndex: r.step.stepIndex, ...extra, validation: r.validation });
}

interface ToolDef<S extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  title: string;
  description: string;
  schema: S;
  run: (args: z.infer<S>) => ToolReply | Promise<ToolReply>;
}
function def<S extends z.ZodTypeAny>(d: ToolDef<S>): ToolDef { return d as unknown as ToolDef; }

export interface ArchServerOptions {
  session?: ModelingSession;
  /** Absolute directory export_scene may write into. */
  exportDir: string;
  /** Live preview status provider; omit when the preview is disabled. */
  previewInfo?: () => PreviewInfo;
}

export function createArchServer(options: ArchServerOptions): { server: Server; session: ModelingSession } {
  const session = options.session ?? new ModelingSession();

  const tools: ToolDef[] = [
    def({
      name: "create_building", title: "Create building",
      description: "Start a new building and make it the current scene. Replaces any existing building and starts a new session trace at step 0. " +
        "width/depth define the footprint rectangle (0,0)..(width,depth) that every room must stay inside. " +
        "Creates floors 0..floorsCount-1 (default 1). " + CONVENTIONS,
      schema: z.object({
        name: z.string().trim().min(1).max(120),
        width: num().positive().describe("Footprint size along X (east-west), metres"),
        depth: num().positive().describe("Footprint size along Y (north-south), metres"),
        floorsCount: z.number().int().min(0).max(200).optional().describe("Number of floors to create, default 1"),
        floorHeight: num().positive().max(100).optional().describe("Default storey height in metres, default 3.2"),
        description: z.string().max(2000).optional(),
      }).strict(),
      run: (args) => stepReply(session.createBuilding(args), { building: session.building && summarizeBuilding(session.building) }),
    }),
    def({
      name: "upsert_floor", title: "Add or update a floor",
      description: "Create the floor at `level` if it does not exist, otherwise update its name/height (its rooms are kept). " +
        "level 0 = ground floor, 1 = the floor above. Needed before adding rooms to a level that create_building did not create.",
      schema: z.object({
        level: z.number().int().describe("0 = ground floor"),
        name: z.string().trim().min(1).max(120).describe('e.g. "2F Offices"'),
        height: num().positive().max(100).optional().describe("Storey height in metres for this floor only"),
      }).strict(),
      run: (args) => stepReply(session.upsertFloor(args)),
    }),
    def({
      name: "add_room", title: "Add one room",
      description: "Add a rectangular room to a floor, then validate the whole building and return the report. " +
        "The room is added even if it breaks a geometry rule (so you can see and fix it): check `validation.issues` and repair with modify_room. " +
        "A room id that already exists is refused. " + CONVENTIONS,
      schema: z.object({ floorLevel, ...roomShape }).strict(),
      run: ({ floorLevel: level, ...room }) => stepReply(session.addRoom(level, room)),
    }),
    def({
      name: "add_rooms_batch", title: "Add several rooms",
      description: "Add many rooms to one floor in a single call (preferred over repeated add_room), then validate the whole building and return every issue. " +
        "All-or-nothing: if any room is malformed or reuses an id, none are added. Geometry problems do not block the add; fix them with modify_room. " + CONVENTIONS,
      schema: z.object({ floorLevel, rooms: z.array(z.object(roomShape).strict()).min(1).max(200) }).strict(),
      run: ({ floorLevel: level, rooms }) => stepReply(session.addRoomsBatch(level, rooms)),
    }),
    def({
      name: "modify_room", title: "Modify a room",
      description: "Change fields of an existing room, then re-validate. Only the fields in `patch` change; the id cannot be changed. " +
        "`openings`, if given, replaces the room's whole openings list. Use this to fix validation errors, e.g. patch {\"x\": 8} to stop an overlap.",
      schema: z.object({
        floorLevel,
        id: id().describe("Id of the room to change"),
        patch: z.object({
          name: roomShape.name.optional(), type: roomShape.type.optional(),
          x: roomShape.x.optional(), y: roomShape.y.optional(), width: roomShape.width.optional(), depth: roomShape.depth.optional(),
          openings: roomShape.openings, hasLift: roomShape.hasLift,
        }).strict().describe("Any of: name, type, x, y, width, depth, openings, hasLift"),
      }).strict(),
      run: ({ floorLevel: level, id: roomId, patch }) => stepReply(session.modifyRoom(level, roomId, patch)),
    }),
    def({
      name: "delete_room", title: "Delete a room",
      description: "Remove a room (and its openings) from a floor, then re-validate the building and return the report. " +
        "Give the floor the room is on and its id; use get_scene_state to list ids.",
      schema: z.object({ floorLevel, id: id() }).strict(),
      run: ({ floorLevel: level, id: roomId }) => stepReply(session.deleteRoom(level, roomId)),
    }),
    def({
      name: "validate_layout", title: "Validate layout",
      description: "Run the deterministic geometry check on the current building. Returns { valid, errorCount, warningCount, issues[] }; each issue has " +
        "code (errors: OUT_OF_BOUNDS, ROOM_OVERLAP, MIN_DIMENSION, DUPLICATE_ID, OPENING_OUT_OF_WALL; warnings: DISCONNECTED_FLOOR_HINT, " +
        "STAIR_MISSING (a storey of a multi-storey building has no room of type \"stair\"), STAIR_MISALIGNED (stairs on adjacent floors do not overlap), " +
        "SINGLE_STAIR_LARGE_FLOOR (one stair on a storey over about 200 m2 or in a building over 3 storeys), NO_DOOR_PATH (rooms not reachable through " +
        "doors from an outside door on the entry floor, or from a stair on upper floors; floors without doors are skipped)), floorLevel " +
        "(null if the issue spans floors), roomIds, a message with exact coordinates, a suggestion and machine-readable details. " +
        "The stair and door warnings are rules of thumb, not a fire-code, structural or regulatory check.",
      schema: z.object({}).strict(),
      run: () => stepReply(session.validateLayout()),
    }),
    def({
      name: "get_scene_state", title: "Get scene state",
      description: "Read the current building (all floors, rooms and openings as JSON), a summary and the current validation report. " +
        "Use it to see what exists before editing. Set includeTraceSummary to also get the list of tool calls so far.",
      schema: z.object({ includeTraceSummary: z.boolean().optional() }).strict(),
      run: ({ includeTraceSummary }) => {
        const building = session.building;
        const r = session.recordRead("get_scene_state", { includeTraceSummary: !!includeTraceSummary }, "Read scene state");
        return reply({
          ok: true,
          building,
          summary: building ? summarizeBuilding(building) : null,
          ...(building ? {} : { hint: "No building yet. Call create_building first." }),
          validation: r.validation,
          ...(includeTraceSummary
            ? { trace: session.trace.map((s) => ({ stepIndex: s.stepIndex, toolName: s.toolName, ok: s.ok, summary: s.summary, errors: s.validation.errorCount })) }
            : {}),
        });
      },
    }),
    def({
      name: "export_scene", title: "Export scene",
      description: 'Export the current scene. format "json" = the building model; "replay" = the full session trace for the static replay viewer; ' +
        '"gltf" = a 3D white model (glTF 2.0 JSON, Y-up, one box per room, stair rooms as a group of step boxes; openings are not drawn and rooms without a positive size are skipped and listed in skippedRoomIds). ' +
        "Without outputPath the content is returned inline (refused above 256 KB: replay and large models need a file). " +
        "With outputPath the file is written inside the server's export directory only, replacing a file of the same name: give a relative path such as \"scene.gltf\" " +
        "(.json for json/replay, .gltf for gltf); absolute paths and \"..\" are refused.",
      schema: z.object({
        format: z.enum(["json", "replay", "gltf"]),
        outputPath: z.string().min(1).max(240).optional().describe("Relative path inside the export directory"),
      }).strict(),
      run: async ({ format, outputPath }) => {
        let written: { path: string; bytes: number } | undefined;
        let content = "";
        let skippedRoomIds: string[] | undefined;
        let failure: ArchError | undefined;
        try {
          const building = session.building;
          if (format !== "replay" && !building) throw new ArchError("NO_BUILDING", "There is no building to export.", "Call create_building first.");
          if (format === "json") content = exportBuildingJson(building!);
          else if (format === "gltf") {
            const doc = buildGltf(building!);
            skippedRoomIds = doc.extras?.skippedRoomIds as string[] | undefined;
            content = JSON.stringify(doc, null, 2);
          } else content = JSON.stringify(session.exportTrace(), null, 2);
          if (outputPath !== undefined) written = await writeExportFile(options.exportDir, outputPath, format, content);
          else if (Buffer.byteLength(content) > MAX_INLINE_EXPORT_BYTES) {
            throw new ArchError("EXPORT_ERROR", `The ${format} export is ${Math.ceil(Buffer.byteLength(content) / 1024)} KB, too large to return inline.`,
              `Call export_scene again with outputPath, e.g. "scene${format === "gltf" ? ".gltf" : ".json"}".`);
          }
        } catch (e) {
          failure = e instanceof ArchError ? e
            : new ArchError("EXPORT_ERROR", "Could not write the export file.", "Check that the export directory is writable, or omit outputPath to get the content inline.");
        }
        const r = session.record("export_scene", { format, ...(outputPath !== undefined ? { outputPath } : {}) }, () => {
          if (failure) throw failure;
          return { summary: `Exported ${format}` + (written ? ` to a file (${written.bytes} bytes)` : " inline") };
        });
        if (!r.ok) return reply({ ok: false, error: r.error, stepIndex: r.step.stepIndex }, true);
        return reply({
          ok: true, format, summary: r.summary, stepIndex: r.step.stepIndex,
          ...(written ? { path: written.path, bytes: written.bytes } : { content }),
          ...(skippedRoomIds?.length ? { skippedRoomIds } : {}),
          validation: { valid: r.validation.valid, errorCount: r.validation.errorCount, warningCount: r.validation.warningCount },
        });
      },
    }),
    def({
      name: "get_preview_info", title: "Get preview info",
      description: "Where the live preview is listening and how it is protected: url, host, port, loopbackOnly, tokenRequired, readOnly (always true), endpoints. " +
        "The preview only shows the model; it can never change it. The access token itself is never returned.",
      schema: z.object({}).strict(),
      run: () => {
        const info = options.previewInfo ? options.previewInfo() : disabledPreviewInfo("Preview is disabled for this server.");
        session.recordRead("get_preview_info", {}, info.running ? `Preview at ${info.url}` : "Preview not running");
        return reply({ ok: true, preview: info });
      },
    }),
  ];

  const byName = new Map(tools.map((t) => [t.name, t]));
  const listing = tools.map((t) => {
    const { $schema: _drop, ...inputSchema } = zodToJsonSchema(t.schema, { $refStrategy: "none" }) as Record<string, unknown>;
    return { name: t.name, title: t.title, description: t.description, inputSchema };
  });

  const server = new Server({ name: SERVER_NAME, version: SERVER_VERSION }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listing }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = byName.get(request.params.name);
    if (!tool) {
      return reply({ ok: false, error: { code: "UNKNOWN_TOOL", message: `There is no tool named "${String(request.params.name).slice(0, 64)}".`,
        suggestion: `Available tools: ${tools.map((t) => t.name).join(", ")}.` } }, true);
    }
    const raw = request.params.arguments ?? {};
    const parsed = tool.schema.safeParse(raw);
    if (!parsed.success) {
      const r = session.recordFailure(tool.name, raw as Record<string, unknown>, new ArchError("INVALID_INPUT",
        `Invalid arguments for ${tool.name}: ${formatZodError(parsed.error)}`,
        "Fix the listed fields and call again. Unknown fields are not accepted; numbers are metres."));
      return reply({ ok: false, error: r.error, stepIndex: r.step.stepIndex }, true);
    }
    return tool.run(parsed.data);
  });

  return { server, session };
}
