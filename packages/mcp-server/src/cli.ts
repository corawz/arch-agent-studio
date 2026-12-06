#!/usr/bin/env node
/**
 * Entry point: MCP over stdio + the read-only preview bridge.
 * stdout belongs to the MCP protocol, so every human-readable line goes to stderr.
 */
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ModelingSession } from "@arch-agent-studio/core";
import { ConfigError, HELP_TEXT, isLoopbackHost, parseConfig } from "./config.js";
import { PreviewServer, disabledPreviewInfo, type PreviewInfo } from "./preview.js";
import { createArchServer } from "./tools.js";

const log = (line: string) => process.stderr.write(`[arch-agent-mcp] ${line}\n`);

async function main(): Promise<void> {
  let config;
  try { config = parseConfig(process.argv.slice(2), process.env); }
  catch (e) {
    log(e instanceof ConfigError ? `configuration error: ${e.message}` : "configuration error");
    process.exit(2);
  }
  if (config.help) { process.stderr.write(HELP_TEXT); process.exit(0); }

  const session = new ModelingSession();
  let preview: PreviewServer | null = null;
  let previewInfo: () => PreviewInfo = () => disabledPreviewInfo("Preview was disabled with --no-preview or ARCH_PREVIEW=off.");

  if (config.previewEnabled) {
    const candidate = new PreviewServer(session, { host: config.host, port: config.port, allowedHosts: config.allowedHosts,
      // src/cli.ts and dist/cli.js both sit one level below the package, next to packages/viewer.
      viewerDir: config.viewerDir ?? fileURLToPath(new URL("../../viewer/dist", import.meta.url)),
      ...(config.token ? { token: config.token } : {}) });
    try {
      const info = await candidate.start();
      preview = candidate;
      previewInfo = () => candidate.info();
      log(`read-only preview listening on ${info.url} (token ${info.tokenRequired ? "required" : "not required"}, viewer page ${info.viewerHosted ? "hosted" : "not built: API only"})`);
      if (!isLoopbackHost(config.host) && !config.token) {
        log("warning: preview is bound to a non-loopback address without an access token; use a private network or set a token");
      }
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code ?? "error";
      const note = `Preview could not start on ${config.host}:${config.port} (${code}). Modeling tools still work; choose another port with --port.`;
      previewInfo = () => disabledPreviewInfo(note);
      log(note);
    }
  }

  const { server } = createArchServer({ session, exportDir: config.exportDir, previewInfo });
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await preview?.stop().catch(() => {});
    await server.close().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdin.on("close", shutdown);

  await server.connect(new StdioServerTransport());
  log("MCP server ready on stdio");
}

main().catch(() => { log("fatal error during startup"); process.exit(1); });
