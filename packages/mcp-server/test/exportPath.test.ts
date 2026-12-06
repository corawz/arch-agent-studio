import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ArchError } from "@arch-agent-studio/core";
import { resolveExportPath, writeExportFile } from "../src/index.js";

let tmp: string, dir: string, outside: string;
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "arch-export-")));
  dir = path.join(tmp, "exports");
  outside = path.join(tmp, "outside");
  await fs.mkdir(outside);
});
afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

async function refused(p: string, format: "json" | "replay" | "gltf" = "json") {
  await expect(resolveExportPath(dir, p, format)).rejects.toBeInstanceOf(ArchError);
}

describe("resolveExportPath", () => {
  it("accepts plain relative paths and creates sub-directories", async () => {
    expect(await resolveExportPath(dir, "scene.json", "json")).toBe(path.join(dir, "scene.json"));
    expect(await resolveExportPath(dir, "runs/a/model.gltf", "gltf")).toBe(path.join(dir, "runs", "a", "model.gltf"));
    expect((await fs.stat(path.join(dir, "runs", "a"))).isDirectory()).toBe(true);
    expect(await resolveExportPath(dir, "./trace.JSON", "replay")).toBe(path.join(dir, "trace.JSON"));
  });
  it("refuses traversal, absolute paths and odd input", async () => {
    for (const p of ["../evil.json", "a/../../evil.json", "..\\evil.json", "/etc/evil.json", "C:\\evil.json", "~/evil.json", "", "   ", "a\0.json", "..", "x/".repeat(130) + "a.json"]) {
      await refused(p);
    }
    expect(await fs.readdir(outside)).toEqual([]);
  });
  it("requires the extension to match the format", async () => {
    await refused("scene.gltf", "json");
    await refused("scene.json", "gltf");
    await refused("scene", "json");
    await refused("run.sh", "replay");
  });
  it("refuses to follow symlinks out of the export directory", async () => {
    await fs.mkdir(dir, { recursive: true });
    await fs.symlink(outside, path.join(dir, "link"));
    await refused("link/evil.json");
    await fs.writeFile(path.join(outside, "victim.json"), "keep");
    await fs.symlink(path.join(outside, "victim.json"), path.join(dir, "alias.json"));
    await refused("alias.json");
    expect(await fs.readFile(path.join(outside, "victim.json"), "utf8")).toBe("keep");
    await fs.mkdir(path.join(dir, "adir.json"));
    await refused("adir.json");
  });
  it("works when the export directory itself is reached through a symlink", async () => {
    await fs.mkdir(path.join(tmp, "real"));
    await fs.symlink(path.join(tmp, "real"), path.join(tmp, "viaLink"));
    expect(await resolveExportPath(path.join(tmp, "viaLink"), "a.json", "json")).toBe(path.join(tmp, "real", "a.json"));
  });
  it("writeExportFile writes, replaces a regular file, and never writes through a symlink", async () => {
    expect(await writeExportFile(dir, "a.json", "json", "one")).toEqual({ path: path.join(dir, "a.json"), bytes: 3 });
    await writeExportFile(dir, "a.json", "json", "二");
    expect(await fs.readFile(path.join(dir, "a.json"), "utf8")).toBe("二");
    const victim = path.join(outside, "victim.json");
    await fs.writeFile(victim, "untouched");
    await fs.symlink(victim, path.join(dir, "link.json"));
    await expect(writeExportFile(dir, "link.json", "json", "pwned")).rejects.toBeInstanceOf(ArchError);
    // even with the pre-checks bypassed, the open itself refuses to follow a link
    const { constants } = await import("node:fs");
    await expect(fs.open(path.join(dir, "link.json"), constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW)).rejects.toMatchObject({ code: "ELOOP" });
    expect(await fs.readFile(victim, "utf8")).toBe("untouched");
  });
});
