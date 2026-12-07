import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createArchServer } from "../src/index.js";

const TOOLS = ["create_building", "upsert_floor", "add_room", "add_rooms_batch", "modify_room", "delete_room",
  "validate_layout", "get_scene_state", "export_scene", "get_preview_info"];
const room = (id: string, x: number, y = 0, width = 6, depth = 5, extra: object = {}) => ({ id, name: id, type: "office", x, y, width, depth, ...extra });

let tmp: string, exportDir: string, client: Client, close: () => Promise<void>;
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "arch-tools-")));
  exportDir = path.join(tmp, "exports");
  const { server } = createArchServer({ exportDir });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test-harness", version: "0.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  close = async () => { await client.close(); await server.close(); };
});
afterEach(async () => { await close(); await fs.rm(tmp, { recursive: true, force: true }); });

async function call(name: string, args: Record<string, unknown> = {}) {
  const res: any = await client.callTool({ name, arguments: args });
  const text = res.content?.[0]?.text ?? "";
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* SDK-level error text */ }
  return { isError: !!res.isError, body, text };
}

describe("MCP tools", () => {
  it("lists exactly the ten restricted tools, each self-describing", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    for (const t of tools) {
      expect(t.description!.length, t.name).toBeGreaterThan(60);
      expect(t.inputSchema.type).toBe("object");
    }
    const add = tools.find((t) => t.name === "add_room")!;
    expect(add.description).toMatch(/metres/);
    expect(add.description).toMatch(/X grows east/);
    expect(add.description).toMatch(/modify_room/);
    expect((add.inputSchema.properties as any).type.enum).toContain("corridor");
    expect(add.inputSchema.required).toEqual(expect.arrayContaining(["floorLevel", "id", "x", "y", "width", "depth"]));
    expect(client.getInstructions()).toMatch(/create_building/);
    for (const t of tools) expect(t.name).not.toMatch(/exec|eval|run|shell|script/);
  });

  it("full loop: model -> precise errors -> repair -> green -> export", async () => {
    const created = await call("create_building", { name: "Studio Block", width: 20, depth: 12, floorsCount: 2 });
    expect(created.body).toMatchObject({ ok: true, stepIndex: 0, building: { floorCount: 2 }, validation: { valid: true } });

    const batch = await call("add_rooms_batch", { floorLevel: 0, rooms: [
      room("lobby", 0, 0, 8, 6, { type: "lobby", openings: [{ id: "main", kind: "door", wall: "south", offset: 7, width: 2 }] }),
      room("office", 6, 0, 8, 6), room("meet", 16, 6, 6, 6, { type: "meeting" }), room("wc", 0, 6, 1, 3, { type: "restroom" }),
    ] });
    expect(batch.isError).toBe(false);
    expect(batch.body.validation).toMatchObject({ valid: false, errorCount: 4 });
    const byCode = Object.fromEntries(batch.body.validation.issues.map((i: any) => [i.code, i]));
    expect(byCode.ROOM_OVERLAP).toMatchObject({ roomIds: ["lobby", "office"], floorLevel: 0, details: { overlap: { x1: 6, y1: 0, x2: 8, y2: 6, area: 12 } } });
    expect(byCode.OUT_OF_BOUNDS).toMatchObject({ roomIds: ["meet"], details: { exceeds: { east: 2 } } });
    expect(byCode.MIN_DIMENSION).toMatchObject({ roomIds: ["wc"], details: { minimum: 1.5 } });
    expect(byCode.OPENING_OUT_OF_WALL).toMatchObject({ roomIds: ["lobby"], details: { openingIds: ["main"], wallLength: 8 } });

    const dup = await call("add_room", { floorLevel: 1, ...room("lobby", 0) });
    expect(dup.isError).toBe(true);
    expect(dup.body.error).toMatchObject({ code: "DUPLICATE_ROOM_ID" });

    await call("modify_room", { floorLevel: 0, id: "office", patch: { x: 8 } });
    await call("modify_room", { floorLevel: 0, id: "meet", patch: { x: 14 } });
    await call("modify_room", { floorLevel: 0, id: "wc", patch: { width: 2 } });
    const last = await call("modify_room", { floorLevel: 0, id: "lobby", patch: { openings: [{ id: "main", kind: "door", wall: "south", offset: 3, width: 2 }] } });
    expect(last.body.validation).toMatchObject({ valid: true, errorCount: 0 });
    // Only the lobby has a door, so the door-path hint (a warning, not an error) lists the other rooms.
    expect((await call("validate_layout")).body.validation.issues.map((i: any) => [i.code, i.severity, i.roomIds]))
      .toEqual([["NO_DOOR_PATH", "warning", ["office", "meet", "wc"]]]);

    const gltf = await call("export_scene", { format: "gltf", outputPath: "out/studio.gltf" });
    expect(gltf.body).toMatchObject({ ok: true, format: "gltf", path: path.join(exportDir, "out", "studio.gltf") });
    const doc = JSON.parse(await fs.readFile(gltf.body.path, "utf8"));
    expect(doc.asset.version).toBe("2.0");
    expect(doc.nodes.filter((n: any) => n.mesh !== undefined)).toHaveLength(4);

    const inline = await call("export_scene", { format: "json" });
    expect(JSON.parse(inline.body.content).floors[0].rooms.map((r: any) => r.id)).toEqual(["lobby", "office", "meet", "wc"]);
    const replay = JSON.parse((await call("export_scene", { format: "replay" })).body.content);
    expect(replay.format).toBe("arch-agent-studio.replay");
    expect(replay.steps[0].stepIndex).toBe(0);
    expect(replay.steps.map((s: any) => s.toolName).slice(0, 3)).toEqual(["create_building", "add_rooms_batch", "add_room"]);
    expect(replay.steps[2]).toMatchObject({ ok: false, error: { code: "DUPLICATE_ROOM_ID" } });
    expect(replay.steps[1].buildingSnapshot.floors[0].rooms).toHaveLength(4);
  });

  it("tools fail helpfully before a building exists and for unknown floors/rooms", async () => {
    for (const [name, args] of [["add_room", { floorLevel: 0, ...room("a", 0) }], ["validate_layout", {}], ["delete_room", { floorLevel: 0, id: "a" }], ["export_scene", { format: "gltf" }]] as const) {
      const r = await call(name, args);
      expect(r.isError, name).toBe(true);
      expect(r.body.error, name).toMatchObject({ code: "NO_BUILDING" });
      expect(r.body.error.suggestion).toContain("create_building");
    }
    expect((await call("get_scene_state")).body).toMatchObject({ ok: true, building: null, hint: expect.stringContaining("create_building") });
    await call("create_building", { name: "B", width: 20, depth: 10 });
    expect((await call("add_room", { floorLevel: 2, ...room("a", 0) })).body.error).toMatchObject({ code: "FLOOR_NOT_FOUND" });
    expect((await call("upsert_floor", { level: 2, name: "3F", height: 4 })).body.ok).toBe(true);
    expect((await call("add_room", { floorLevel: 2, ...room("a", 0) })).body.ok).toBe(true);
    expect((await call("modify_room", { floorLevel: 0, id: "a", patch: { x: 1 } })).body.error).toMatchObject({ code: "ROOM_NOT_FOUND", suggestion: expect.stringContaining("floorLevel 2") });
    expect((await call("delete_room", { floorLevel: 2, id: "a" })).body.ok).toBe(true);
  });

  it("malformed arguments are rejected and do not change the scene", async () => {
    await call("create_building", { name: "B", width: 20, depth: 10 });
    const bad = [
      await call("add_room", { floorLevel: 0, ...room("a", 0), type: "bedroom" }),
      await call("add_room", { floorLevel: 0, id: "a", name: "a", type: "office", x: "0", y: 0, width: 3, depth: 3 }),
      await call("add_room", { floorLevel: 0.5, ...room("a", 0) }),
      await call("modify_room", { floorLevel: 0, id: "a", patch: { id: "b" } }),
      await call("create_building", { name: "X", width: -1, depth: 10 }),
      await call("export_scene", { format: "exe" }),
    ];
    for (const r of bad) {
      expect(r.isError).toBe(true);
      expect(r.body).toMatchObject({ ok: false, error: { code: "INVALID_INPUT", suggestion: expect.any(String) }, stepIndex: expect.any(Number) });
    }
    const state = (await call("get_scene_state", { includeTraceSummary: true })).body;
    expect(state.building.name).toBe("B");
    expect(state.summary.roomCount).toBe(0);
    expect(state.trace.at(-1)).toMatchObject({ toolName: "get_scene_state" });
    // every refused call is in the trace, in order, as a failed step
    expect(state.trace.slice(1, 7).map((s: any) => [s.toolName, s.ok])).toEqual([
      ["add_room", false], ["add_room", false], ["add_room", false], ["modify_room", false], ["create_building", false], ["export_scene", false]]);
  });

  it("unknown fields are refused, not silently dropped; unknown tools get the same error shape", async () => {
    await call("create_building", { name: "B", width: 20, depth: 10 });
    const typo = await call("add_room", { floorLevel: 0, ...room("a", 0), widht: 9 });
    expect(typo.body.error).toMatchObject({ code: "INVALID_INPUT", message: expect.stringContaining("widht") });
    const nested = await call("modify_room", { floorLevel: 0, id: "a", patch: { hieght: 3 } });
    expect(nested.body.error).toMatchObject({ code: "INVALID_INPUT", message: expect.stringContaining("hieght") });
    expect((await call("validate_layout", { strict: true })).body.error.code).toBe("INVALID_INPUT");
    expect((await call("add_room", { floorLevel: 0, ...room("a", 0), x: 1e9 })).body.error.code).toBe("INVALID_INPUT");
    const none = await call("run_python", { code: "1" });
    expect(none.isError).toBe(true);
    expect(none.body.error).toMatchObject({ code: "UNKNOWN_TOOL", suggestion: expect.stringContaining("create_building") });
    expect((await call("get_scene_state")).body.summary.roomCount).toBe(0);
  });

  it("room ids are matched after trimming, the same way they are stored", async () => {
    await call("create_building", { name: "B", width: 20, depth: 10 });
    expect((await call("add_room", { floorLevel: 0, ...room(" a ", 0) })).body.ok).toBe(true);
    expect((await call("modify_room", { floorLevel: 0, id: " a", patch: { x: 2 } })).body.ok).toBe(true);
    expect((await call("add_room", { floorLevel: 0, ...room("a  ", 10) })).body.error.code).toBe("DUPLICATE_ROOM_ID");
    expect((await call("delete_room", { floorLevel: 0, id: "a " })).body.ok).toBe(true);
  });

  it("create_building starts a new trace; exports say what the glTF leaves out and refuse oversized inline content", async () => {
    await call("create_building", { name: "Old", width: 20, depth: 10 });
    await call("add_room", { floorLevel: 0, ...room("a", 0) });
    await call("create_building", { name: "New", width: 60, depth: 60 });
    await call("add_rooms_batch", { floorLevel: 0, rooms: [room("ok", 0), room("flat", 10, 0, 0, 5)] });
    const gltf = await call("export_scene", { format: "gltf", outputPath: "m.gltf" });
    expect(gltf.body).toMatchObject({ ok: true, skippedRoomIds: ["flat"] });
    // writing again replaces the file rather than failing
    await call("delete_room", { floorLevel: 0, id: "flat" });
    const again = await call("export_scene", { format: "gltf", outputPath: "m.gltf" });
    expect(again.body.ok).toBe(true);
    expect(again.body.skippedRoomIds).toBeUndefined();
    expect(JSON.parse(await fs.readFile(again.body.path, "utf8")).nodes.filter((n: any) => n.mesh !== undefined)).toHaveLength(1);

    const replay = JSON.parse((await call("export_scene", { format: "replay" })).body.content);
    expect(replay.steps[0]).toMatchObject({ stepIndex: 0, toolName: "create_building", args: { name: "New" } });
    expect(replay.steps.some((s: any) => s.args?.name === "Old")).toBe(false);

    const many = Array.from({ length: 200 }, (_, i) => room(`r${i}`, (i % 20) * 3, Math.floor(i / 20) * 3, 3, 3, { name: "n".repeat(100) }));
    for (let k = 0; k < 4; k++) await call("add_rooms_batch", { floorLevel: 0, rooms: many.map((r) => ({ ...r, id: `${r.id}-${k}` })) });
    const big = await call("export_scene", { format: "replay" });
    expect(big.isError).toBe(true);
    expect(big.body.error).toMatchObject({ code: "EXPORT_ERROR", suggestion: expect.stringContaining("outputPath") });
    expect(big.text.length).toBeLessThan(2000);
    expect((await call("export_scene", { format: "replay", outputPath: "big.json" })).body.bytes).toBeGreaterThan(256 * 1024);
  });

  it("export_scene cannot write outside the export directory", async () => {
    await call("create_building", { name: "B", width: 20, depth: 10 });
    const victim = path.join(tmp, "victim.json");
    for (const p of ["../victim.json", victim, "a/../../victim.json", "..\\victim.json", "notes.txt", "model.json"]) {
      const r = await call("export_scene", { format: p === "model.json" ? "gltf" : "json", outputPath: p });
      expect(r.isError, p).toBe(true);
      expect(r.body.error.code, p).toBe("EXPORT_ERROR");
    }
    await expect(fs.stat(victim)).rejects.toBeTruthy();
    expect(await fs.readdir(tmp)).toEqual([]); // refused before anything is created
    const ok = await call("export_scene", { format: "replay", outputPath: "trace.json" });
    expect(ok.body.path).toBe(path.join(exportDir, "trace.json"));
    expect(JSON.parse(await fs.readFile(ok.body.path, "utf8")).steps.at(-1)).toMatchObject({ ok: false, args: { format: "gltf", outputPath: "model.json" } });
  });

  it("get_preview_info reports a disabled preview honestly", async () => {
    expect((await call("get_preview_info")).body.preview).toMatchObject({ enabled: false, running: false, readOnly: true, url: null });
  });
});
