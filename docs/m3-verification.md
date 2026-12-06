# M3 verification record: live Claude Code mount and the four recorded replays

Facts only. Anything not run is listed under [Not tested](#not-tested).
Recorded on 2026-12-06 (UTC).

## 1. Environment

| Item | Value |
|---|---|
| OS | Debian GNU/Linux 12 (bookworm), x86_64 |
| Runtime | Bun 1.4.4 (`bun --version`) |
| Harness | Claude Code 2.1.323 (`claude --version`) |
| Model | Fable 5.2 — the session's init record reports the model id `claude-fable-5-2`, served through an API gateway (the gateway adds its own prefix to the id) |
| Node.js / npm | not installed on the test machine |
| Repository state | branch `feat/m3-harness-replays-readme`, built with `bun install --frozen-lockfile && bun run build:all` |

## 2. How the server was mounted

Config file passed to Claude Code (the path is a placeholder here; the real run used the absolute
path of the checkout and of the `bun` binary):

```json
{
  "mcpServers": {
    "arch-agent-studio": {
      "command": "bun",
      "args": ["/path/to/arch-agent-studio/packages/mcp-server/dist/cli.js", "--port", "47613", "--export-dir", "exports"]
    }
  }
}
```

Command (non-interactive session, only this MCP server, no built-in tools):

```bash
claude -p "<prompt>" \
  --mcp-config ./mcp.json --strict-mcp-config \
  --setting-sources project \
  --tools "" --allowedTools "mcp__arch-agent-studio" \
  --permission-mode dontAsk --no-session-persistence \
  --output-format stream-json --verbose < /dev/null > out.jsonl
```

`--tools ""` removes Claude Code's own tools (shell, file editing), so everything the model did
went through the MCP server. `--output-format stream-json` gives a machine-readable log of every
tool call and result, which is where the tables below come from.

For the four replay recordings the server arguments were
`--no-preview --export-dir exports` instead of `--port 47613` (no preview needed while recording).

## 3. Mount test: all 10 tools

Session init record: MCP server `arch-agent-studio` **connected**, **10 tools** listed
(`mcp__arch-agent-studio__*`). The prompt asked the model to call every tool once, in order, on a
small test building. Result: 14 turns, 27 s, session ended `success`.

| # | Tool call | Result |
|---|---|---|
| 1 | `get_preview_info` | ok — running, `127.0.0.1:47613`, `loopbackOnly: true`, `tokenRequired: false`, `viewerHosted: true` |
| 2 | `create_building` (10 × 8 m, 2 floors, 3 m) | ok — validation passed |
| 3 | `upsert_floor` (rename level 1) | ok |
| 4 | `add_room` (4 × 4 m office, level 0) | ok — validation passed |
| 5 | `add_rooms_batch` (two deliberately overlapping rooms, level 1) | ok — rooms placed, report has 1 error `ROOM_OVERLAP` |
| 6 | `validate_layout` | ok — same 1 error |
| 7 | `modify_room` (`x: 5` on one of them) | ok — validation passed |
| 8 | `delete_room` | ok — validation passed |
| 9 | `get_scene_state` | ok — returned the building |
| 10 | `export_scene` `json` → `mount-test.json` | ok — 648 bytes written |
| 11 | `export_scene` `gltf` → `mount-test.gltf` | ok — 8 297 bytes written |
| 12 | `export_scene` `replay` → `mount-test.replay.json` | ok — 15 344 bytes written |
| 13 | `export_scene` with `outputPath: "../escape.json"` | **refused** — `EXPORT_ERROR`, "outputPath must not contain \"..\""; no file written outside the export directory |

While that session was running, from a second shell on the same machine:

| Request | Result |
|---|---|
| `GET http://127.0.0.1:47613/healthz` | 200 |
| `GET http://127.0.0.1:47613/` | 200, `text/html` (the viewer page) |
| `GET http://127.0.0.1:47613/api/state` | 200, JSON with the "Mount Test" building, `readOnly: true` |

Checks on the exported files:

- the three files exist in the export directory with the sizes the tool reported;
- `mount-test.gltf` parses as JSON with `asset.version` `"2.0"`;
- `mount-test.replay.json` has `format: "arch-agent-studio.replay"`, `version: 1`, and 10 steps:
  calls 2–11 of the table. `create_building` starts a new trace, so the earlier
  `get_preview_info` call is not in it, and the replay export does not include itself;
- the replay file contains no absolute path. (The tool *result* returned to the agent does include
  the absolute path of the written file; that stays in the agent's conversation and is not part
  of the trace.)

Not checked here: the glTF was not opened in a 3D application on this machine (no GPU/browser);
its structure is covered by the unit tests in `packages/core`.

## 4. The four recorded replays

Each recording is one separate Claude Code session started with the command in section 2 and one
prompt. The prompt was the task text below plus this fixed last paragraph (with the recording's
id in place of `<id>`):

> Use the arch-agent-studio MCP tools for everything. When you are finished, call export_scene
> twice: format "replay" with outputPath "<id>.replay.json", and format "gltf" with outputPath
> "<id>.gltf".

The file the session exported was then copied to
`packages/viewer/replay-public/replays/<id>.json` with a `meta` block added
(`fixture: false`, `title`, `description`, `recordedBy`, `prompt` summary, `recordedAt`).
**No step was added, removed, reordered or edited**, and nothing was re-run to get a "better"
story: every session below is the first and only run of its prompt.

| id | Steps | Tool calls in session | Turns / time | Steps with validation errors | Refused calls | Final state |
|---|---|---|---|---|---|---|
| `sydney-corner-cafe` | 9 | 11 | 12 / 66 s | **1** (step 6: `ROOM_OVERLAP`) — repaired in step 7 | 0 | valid, 15 rooms, 42 openings |
| `urban-courtyard-house` | 4 | 6 | 7 / 77 s | 0 — passed first time | 0 | valid, 12 rooms, 42 openings |
| `arch-studio-gallery` | 8 | 10 | 11 / 70 s | 0 — passed first time, including the revision | 0 | valid, 16 rooms, 60 openings |
| `community-library-hub` | 10 | 12 | 13 / 69 s | 0 — passed first time | 0 | valid, 13 rooms, 42 openings |

("Tool calls" is two more than "steps" because the two final `export_scene` calls happen at or
after the moment the trace is exported. No recording produced a warning.)

What happened in each:

- **sydney-corner-cafe** — `create_building`, three `add_rooms_batch` (one per floor),
  `validate_layout` (clean). Follow-up revision: `modify_room` widened the 2F reading room from
  5 m to 7.5 m, which overlapped the bookshop next to it (`ROOM_OVERLAP`, 15 m²); the next
  `modify_room` moved and narrowed the bookshop and validation passed; then `add_room` for a
  landing and a final clean `validate_layout`. This is the only recording with an error and a
  repair, and the error is the intermediate state of a two-step change rather than a mistake the
  model had to discover.
- **urban-courtyard-house** — `create_building`, two `add_rooms_batch`, `validate_layout`.
  Clean throughout; there was nothing to repair, so there is no repair step.
- **arch-studio-gallery** — `create_building`, three `add_rooms_batch`, `validate_layout`, then
  the revision: `delete_room` (2F storage), `modify_room` (pin-up zone widened, south windows
  added), `validate_layout`. Clean throughout.
- **community-library-hub** — `create_building`, two `upsert_floor` (floor names), two
  `add_rooms_batch`, four `modify_room` (door/window adjustments as the "layout polish"),
  `validate_layout`. Clean throughout.

Task texts given to the model:

1. `sydney-corner-cafe` — Design a 3-storey Sydney corner café & independent bookshop on an 18×14 m footprint (3.4 m floor height). 1F: street-corner café, counter/bar, and entrance lobby with south and west doors/windows. 2F: independent bookshop and a quiet reading room with south/west windows. 3F: architect studio and small lounge. Validate the layout and fix any geometry issues. Then do a follow-up revision: widen the 2F reading room by at least 2 m, adjust the adjacent bookshop so nothing overlaps, and re-validate until clean.
2. `urban-courtyard-house` — Design a compact 2-storey urban courtyard house on a tight 12×10 m footprint (3.0 m floor height). 1F: living/dining room (at least 24 m²), kitchen, entry vestibule, utility room, and bathroom, with doors and exterior windows. 2F: primary bedroom, study, guest bedroom, and hallway. Run geometry validation; if any overlap, out-of-bounds, minimum-dimension, or opening issues occur, inspect the validator feedback and repair every room until validation passes cleanly.
3. `arch-studio-gallery` — Design a 3-storey architectural school studio & pin-up gallery on a 22×16 m footprint (3.6 m floor height). 1F: public exhibition gallery, model-making workshop, and lobby. 2F: open design studio, pin-up critique zone, and a small storage room. 3F: faculty offices, seminar room, and quiet print/archive room. After validating the initial scheme, perform a revision: delete the 2F storage room, expand the 2F pin-up critique zone into that space, add large south-facing windows to the pin-up zone, and validate until all checks pass.
4. `community-library-hub` — Design a 2-storey community library & maker hub on a 20×14 m footprint (3.5 m floor height). 1F: main reading hall, children's corner, reception lobby, and café kiosk with well-placed doors and exterior windows. 2F: digital maker lab, 3D-print room, meeting room, and study lounge. Validate, fix any opening-out-of-wall or room geometry errors, then run a final layout polish and export/validate cleanly.

SHA-256 of each trace as exported by its session (before `meta` was added):

```
c6ae23cb860d6841f0c799760be254c56edf3b9020e38dd7954bb4ee19de783d  sydney-corner-cafe.replay.json
b79589bf0b9a87208d19ffaad3769a04f65bfd841752b365daa554e251f1149d  urban-courtyard-house.replay.json
87fcaf3a0108beb84118e4b97b75e2fbf20150bbbf22c2c9bb3b443cc2bb4c51  arch-studio-gallery.replay.json
344be25d01b1e0262f0d0130f96e745d69ff8005a1f405ed56d271248473de79  community-library-hub.replay.json
```

The raw exports and session logs are kept outside the repository on the recording machine; they
are not committed because the session logs contain machine paths.

Each session also exported a glTF (`asset.version` `"2.0"`, one node per room and per floor plus a
root). Those files are not shipped; `export_scene` regenerates them.

Automated checks on the shipped files (`packages/viewer/test/recordings.test.ts`,
`app.test.tsx`): exactly these four are in the catalogue and in the folder; each parses with
`parseReplay`; each is `fixture: false` with `recordedBy` in the catalogue and in the file; every
stored snapshot is a valid building and every stored validation report equals a fresh run of the
validator on that snapshot; footprints, storey counts and floor heights match the prompts; no
absolute paths, host names, user names or credential-like strings; the page opens them, shows
`Static Replay Demo` and "Recorded with Claude Code + Fable 5.2", and never the dev-fixture label.

The two hand-scripted development fixtures from M2 are no longer shipped. They live in
`packages/viewer/test/fixtures/` as test data, still marked `fixture: true`, and the tests still
check that a `fixture: true` replay shows `Dev Fixture — 非真实模型实验`.

## 5. Problems and limits observed

- Three of the four prompts produced no validation error at all: the model laid the rooms out
  correctly the first time. They are kept as they are. Only `sydney-corner-cafe` shows the
  red → repaired sequence.
- `DISCONNECTED_FLOOR_HINT`, `OUT_OF_BOUNDS`, `MIN_DIMENSION`, `OPENING_OUT_OF_WALL` and
  `DUPLICATE_ID` did not occur in any live session. They are exercised by the unit tests only.
- All sessions used one model through one gateway. Nothing here says how other models behave.
- `get_scene_state` and `export_scene` (json/gltf) calls are recorded as trace steps when they
  happen before the replay export; in the four recordings the replay export came first, so the
  traces end at the last modeling or validation step.

## Not tested

- **Node.js / npm**: not installed on the test machine; only Bun was run.
- **Claude Code `.mcp.json` auto-discovery and `claude mcp add`**: not exercised. The verified
  path is `--mcp-config <file> --strict-mcp-config` in a non-interactive (`-p`) session.
- **Interactive Claude Code sessions** (the terminal UI): not exercised.
- **Codex CLI, OpenCode, Cursor, Antigravity**: configs in `examples/harness-configs/` are
  templates written from each tool's documented format; none was launched.
- **Preview with `--preview-token`, non-loopback bind, or behind a reverse proxy in a live
  session**: covered by automated tests in `packages/mcp-server`, not by a live agent session.
- **Rendering**: this machine has no browser or GPU. The pages' real rendering was checked
  separately in Chrome during M2 acceptance, not as part of this record.
- **macOS / Windows**: not run.
