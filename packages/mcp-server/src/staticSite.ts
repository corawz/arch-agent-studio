/**
 * Read-only hosting of the built viewer page.
 *
 * The build directory is read ONCE at start-up into an in-memory table (URL path -> bytes).
 * Serving a request is a plain table lookup: the request path is never joined to a disk path,
 * so there is nothing for "../", encoded dots, symlinks or later file swaps to escape through.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export interface StaticAsset { type: string; body: Buffer }
export interface StaticSite { dir: string; assets: Map<string, StaticAsset> }

/** Only what a Vite build of the viewer produces; anything else in the directory is ignored. */
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".webm": "video/webm",
  ".glb": "model/gltf-binary",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};
const MAX_FILES = 200, MAX_FILE_BYTES = 8 * 1024 * 1024, MAX_TOTAL_BYTES = 32 * 1024 * 1024, MAX_DEPTH = 4;

/**
 * Load a built viewer directory. Returns null when it is not a usable build
 * (missing, unreadable, or without an index.html) so the caller can run API-only.
 */
export function loadStaticSite(dir: string): StaticSite | null {
  const root = path.resolve(dir);
  const assets = new Map<string, StaticAsset>();
  let total = 0;
  const walk = (abs: string, urlPrefix: string, depth: number): void => {
    for (const name of readdirSync(abs).sort()) {
      if (name.startsWith(".") || assets.size >= MAX_FILES) continue;
      const file = path.join(abs, name);
      const st = lstatSync(file); // lstat: symlinks are skipped, never followed
      if (st.isDirectory()) { if (depth < MAX_DEPTH) walk(file, `${urlPrefix}${name}/`, depth + 1); continue; }
      const type = TYPES[path.extname(name).toLowerCase()];
      if (!st.isFile() || !type || st.size > MAX_FILE_BYTES || total + st.size > MAX_TOTAL_BYTES) continue;
      if (!/^[\w.-]+$/.test(name)) continue;
      const body = readFileSync(file);
      total += body.length;
      assets.set(`${urlPrefix}${name}`, { type, body });
    }
  };
  try { walk(root, "/", 0); } catch { return null; }
  const index = assets.get("/index.html");
  if (!index) return null;
  assets.set("/", index);
  return { dir: root, assets };
}
