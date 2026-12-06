import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

/**
 * Two builds from one code base:
 *   --mode live    -> dist/         served read-only by the MCP server's preview
 *   --mode replay  -> dist-replay/  plain static site (GitHub Pages), bundles replays/*.json
 * base "./" keeps every URL relative, so both work under any sub-path.
 */
export default defineConfig(({ mode }) => {
  const replay = mode === "replay";
  return {
    base: "./",
    plugins: [react()],
    resolve: { alias: { "@arch-agent-studio/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)) } },
    publicDir: replay ? "replay-public" : false,
    build: { outDir: replay ? "dist-replay" : "dist", emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 900 },
  };
});
