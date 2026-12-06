import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      // Tests run against the TypeScript sources, so no build step is needed first.
      "@arch-agent-studio/core": fileURLToPath(new URL("./packages/core/src/index.ts", import.meta.url)),
    },
  },
  esbuild: { jsx: "automatic" },
  test: {
    include: ["packages/*/test/**/*.test.{ts,tsx}"],
    testTimeout: 20000,
    // zod ships dual ESM/CJS entry points; let Vite transform it so `import { z }` resolves the same way under Node and Bun.
    server: { deps: { inline: ["zod"] } },
  },
});
