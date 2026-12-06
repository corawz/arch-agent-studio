# Harness configuration examples

Arch Agent Studio is a standard **stdio MCP server**, so any harness that can launch a local MCP
server should be able to use it. Only one of these files has actually been run against a live
harness; the others are starting points written from each tool's documented config format.

| File | Harness | Status |
|---|---|---|
| `claude-code.mcp.json` | Claude Code | **✅ Verified on live Claude Code** (v2.1.323, Bun 1.4.4, Linux) — see [`docs/m3-verification.md`](../../docs/m3-verification.md) |
| `codex.config.toml` | Codex CLI | **Template — not yet live-verified** |
| `opencode.json` | OpenCode | **Template — not yet live-verified** |
| `cursor.mcp.json` | Cursor | **Template — not yet live-verified** |
| `antigravity.mcp.json` | Antigravity | **Template — not yet live-verified** |

JSON has no comments, so the status lives in this table rather than in the files.

## Before you use any of them

1. Build the server once: `bun install && bun run build` (add `bun run build:viewer` if you want
   the 3D preview page).
2. Replace `/path/to/arch-agent-studio` with the absolute path of your clone.
3. `bun` must be on the harness's `PATH`. Node.js has not been tested yet; if you try it, the
   equivalent is `"command": "node"` with the same `args`.

## Claude Code (verified)

Either copy `claude-code.mcp.json` to `.mcp.json` in your project, or pass it explicitly:

```bash
claude --mcp-config /path/to/claude-code.mcp.json
```

What was verified: a non-interactive session started with `--mcp-config <file> --strict-mcp-config`
connected to the server, listed all 10 tools and used them to model, validate, repair and export
buildings. Project-level auto-discovery of `.mcp.json` and `claude mcp add` use the same server
definition but were not exercised separately.

## The templates (unverified)

- **Codex CLI** — merge `codex.config.toml` into `~/.codex/config.toml`.
- **OpenCode** — merge `opencode.json` into your project's `opencode.json`.
- **Cursor** — copy `cursor.mcp.json` to `.cursor/mcp.json` in your project.
- **Antigravity** — add the `mcpServers` entry from `antigravity.mcp.json` to its MCP config.

These follow each tool's published config shape as we understand it. None has been launched
against the real tool, so treat a failure as a bug in the template, and please report it.

## Optional server flags

Append to `args` as needed (full list: `--help`):

- `--port 0` — pick a free preview port instead of 4747
- `--no-preview` — do not start the read-only preview server
- `--export-dir ./arch-exports` — the only directory `export_scene` may write into
- `--preview-token` — refuse to start unless an access token is configured. The token itself is
  read from the `ARCH_PREVIEW_TOKEN` environment variable (at least 16 characters; setting it is
  enough to protect the preview) and is never accepted on the command line

No configuration here needs an API key or any secret.
