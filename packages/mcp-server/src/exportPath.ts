/**
 * Path guard for export_scene. A requested output path must stay inside the export
 * directory: no absolute paths, no "..", no hopping out through symlinks, and the
 * extension must match the format.
 */
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { ArchError } from "@arch-agent-studio/core";

export type ExportFormat = "json" | "replay" | "gltf";
const EXTENSION: Record<ExportFormat, string> = { json: ".json", replay: ".json", gltf: ".gltf" };

function refuse(message: string): never {
  throw new ArchError("EXPORT_ERROR", message,
    'Use a simple relative path inside the export directory, e.g. "lobby-v1.gltf" or "runs/scene.json", or omit outputPath to get the content inline.');
}

/** Validate `outputPath` and return the absolute path to write (parent directories created). */
export async function resolveExportPath(exportDir: string, outputPath: string, format: ExportFormat): Promise<string> {
  if (typeof outputPath !== "string" || !outputPath.trim() || outputPath.length > 240 || outputPath.includes("\0")) {
    refuse("outputPath is empty, too long or contains invalid characters.");
  }
  if (path.isAbsolute(outputPath) || path.win32.isAbsolute(outputPath) || outputPath.startsWith("~")) {
    refuse("outputPath must be relative to the export directory (absolute paths are not allowed).");
  }
  const segments = outputPath.split(/[\\/]+/).filter((s) => s !== "" && s !== ".");
  if (!segments.length || segments.some((s) => s === "..")) refuse('outputPath must not contain "..".');
  const fileName = segments[segments.length - 1] as string;
  if (path.extname(fileName).toLowerCase() !== EXTENSION[format]) {
    refuse(`For format "${format}" the file name must end with ${EXTENSION[format]}.`);
  }

  await fs.mkdir(exportDir, { recursive: true });
  const root = await fs.realpath(exportDir);
  let current = root;
  for (const seg of segments.slice(0, -1)) {
    current = path.join(current, seg);
    const st = await fs.lstat(current).catch(() => null);
    if (!st) await fs.mkdir(current);
    else if (st.isSymbolicLink() || !st.isDirectory()) refuse(`"${seg}" inside the export directory is not a plain directory.`);
  }
  const target = path.join(current, fileName);
  const st = await fs.lstat(target).catch(() => null);
  if (st && (st.isSymbolicLink() || !st.isFile())) refuse("The target exists and is not a regular file.");
  const rel = path.relative(root, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) refuse("outputPath escapes the export directory.");
  return target;
}

/**
 * Validate the path and write the file. The final open refuses to follow a symlink
 * (O_NOFOLLOW), so swapping the target for a link after the checks cannot redirect the write.
 * An existing regular file of the same name is replaced.
 */
export async function writeExportFile(exportDir: string, outputPath: string, format: ExportFormat, content: string): Promise<{ path: string; bytes: number }> {
  const target = await resolveExportPath(exportDir, outputPath, format);
  let handle;
  try {
    handle = await fs.open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0), 0o644);
  } catch {
    refuse("Could not open the target file for writing.");
  }
  try { await handle.writeFile(content, "utf8"); } finally { await handle.close(); }
  return { path: target, bytes: Buffer.byteLength(content) };
}
