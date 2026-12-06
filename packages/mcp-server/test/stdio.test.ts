/**
 * End to end over a real stdio pipe: spawn the CLI as a child process, talk MCP to it,
 * and watch the read-only preview (HTTP + WebSocket) follow each tool call.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { openSocket } from "./util.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const isBun = typeof (process.versions as Record<string, string>).bun === "string";
// Bun runs the TypeScript entry directly; Node needs the compiled output (npm run build).
const entry = isBun ? path.join(here, "../src/cli.ts") : path.join(here, "../dist/cli.js");
const TOKEN = "stdio-e2e-token-0123456789";

describe("stdio server end to end", () => {
  it("has an entry point to run (under Node this needs `npm run build` first)", () => { expect(existsSync(entry), entry).toBe(true); });
  let tmp: string, client: Client, stderr = "";
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res: any = await client.callTool({ name, arguments: args });
    return { isError: !!res.isError, body: JSON.parse(res.content[0].text) };
  };

  beforeAll(async () => {
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "arch-stdio-")));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [entry, "--port", "0", "--export-dir", "exports", "--preview-token"],
      cwd: tmp,
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ARCH_PREVIEW_TOKEN: TOKEN },
      stderr: "pipe",
    });
    transport.stderr?.on("data", (d) => (stderr += String(d)));
    client = new Client({ name: "stdio-test", version: "0.0.0" });
    await client.connect(transport);
  });
  afterAll(async () => { await client?.close(); await fs.rm(tmp, { recursive: true, force: true }); });

  it("answers tools/list with the ten tools", async () => {
    expect((await client.listTools()).tools).toHaveLength(10);
    expect(client.getServerVersion()).toMatchObject({ name: "arch-agent-studio" });
  });

  it("preview is loopback-only, token-protected, and follows model -> error -> repair -> export live", async () => {
    const { preview } = (await call("get_preview_info")).body;
    expect(preview).toMatchObject({ running: true, readOnly: true, host: "127.0.0.1", loopbackOnly: true, tokenRequired: true });
    expect(JSON.stringify(preview)).not.toContain(TOKEN);
    expect((await fetch(`${preview.url}/api/state`)).status).toBe(401);
    expect((await fetch(`${preview.url}/api/state`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}` }, body: "{}" })).status).toBe(405);

    const sock = openSocket(`${preview.url.replace("http", "ws")}/ws?token=${TOKEN}`);
    await sock.opened;
    expect(await sock.next()).toMatchObject({ type: "hello", scene: null });

    await call("create_building", { name: "E2E Tower", width: 20, depth: 10 });
    expect(await sock.next()).toMatchObject({ type: "update", traceStep: { toolName: "create_building" }, scene: { name: "E2E Tower" } });

    const added = await call("add_rooms_batch", { floorLevel: 0, rooms: [
      { id: "a", name: "A", type: "office", x: 0, y: 0, width: 8, depth: 6 }, { id: "b", name: "B", type: "office", x: 5, y: 0, width: 8, depth: 6 },
    ] });
    expect(added.body.validation.issues[0]).toMatchObject({ code: "ROOM_OVERLAP", roomIds: ["a", "b"], details: { overlap: { x1: 5, x2: 8 } } });
    const pushedBad = await sock.next();
    expect(pushedBad.validation).toMatchObject({ valid: false, errorCount: 1 });
    expect(pushedBad.scene.floors[0].rooms).toHaveLength(2);

    const fixed = await call("modify_room", { floorLevel: 0, id: "b", patch: { x: 8 } });
    expect(fixed.body.validation.valid).toBe(true);
    expect((await sock.next()).validation).toMatchObject({ valid: true, errorCount: 0 });

    const state = await (await fetch(`${preview.url}/api/state`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();
    expect(state.scene.floors[0].rooms[1]).toMatchObject({ id: "b", x: 8 });
    const trace = await (await fetch(`${preview.url}/api/trace?token=${TOKEN}`)).json();
    expect(trace.steps.map((s: any) => s.toolName)).toEqual(["create_building", "add_rooms_batch", "modify_room"]);

    const exported = await call("export_scene", { format: "gltf", outputPath: "tower.gltf" });
    expect(exported.body.path).toBe(path.join(tmp, "exports", "tower.gltf"));
    expect(JSON.parse(await fs.readFile(exported.body.path, "utf8")).asset.version).toBe("2.0");
    expect((await call("export_scene", { format: "json", outputPath: "../escape.json" })).isError).toBe(true);
    expect((await fs.readdir(tmp)).sort()).toEqual(["exports"]);
    sock.close();

    expect(stderr).toContain("read-only preview listening on http://127.0.0.1:");
    expect(stderr).not.toContain(TOKEN);
  });
});
