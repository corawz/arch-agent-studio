# Arch Agent Studio

**An open-source, harness-agnostic architectural modeling toolkit for AI agents.**

> If this helps you, a Star would mean a lot to the author ⭐
>
> 如果对你有帮助，欢迎点个 Star 鼓励作者～⭐

An agent describes a building through a small set of structured tools. A deterministic geometry
checker tells it exactly what is wrong. A read-only 3D viewer shows the result — bad rooms in red,
repaired rooms back to neutral — on a phone or a desktop, live or as a static replay.

> **Live interactive demo & static replay (zero backend, works on phone & desktop):**
> https://arch.corazon.cat/
>
> Status: Phase 2 interactive release (through Phase 2.9) — live 2D floorplan auto-building with
> four starter templates, explicit door and window sizing, direct 3D drag editing with see-through
> walls, and real-time code generation (`MCP JSON` / `TypeScript` / `AI Handoff`) in a 4-language
> UI, alongside bundled Claude Code replay recordings. See the [compatibility matrix](#harness-compatibility) for what
> has been live-verified so far.

## Why this architecture

The common way to get 3D out of a language model is to have it write a one-off script and hope
the result is right. That fails quietly: rooms overlap, walls poke through the site boundary, a
door sits past the end of its wall, and nothing in the loop notices.

Arch Agent Studio takes the opposite approach.

- **Restricted, structured tools instead of free-form code.** The agent can only create a
  building, add or change rooms and export. Every argument is schema-checked; an unknown field is
  refused rather than silently dropped. There is no shell and no code execution behind these tools, and the
  only files they can write are exports inside one export directory.
- **A deterministic validator instead of self-assessment.** After every change the server returns
  a validation report computed by plain geometry code: which rooms, which rule, by how much, and a
  suggested fix. The same input always produces the same report.
- **Errors are shown, not hidden.** A room that breaks a rule is still placed in the scene so the
  viewer can paint it red and the agent can repair it with `modify_room`. The repair loop is
  visible step by step.
- **The harness is interchangeable.** The server speaks standard MCP over stdio. It does not ship
  its own chat UI, model proxy or API-key handling; you bring the agent you already use.

## Architecture and features

```
 AI agent (any MCP harness)
        │  stdio (MCP)
        ▼
 packages/mcp-server ──────► packages/core
   10 modeling tools           building model, operations,
   read-only preview bridge    10 validation checks, glTF export, session trace
        │  HTTP GET + WebSocket (read-only, loopback by default)
        ▼
 packages/viewer
   live 3D white-model preview  ·  static replay site (no backend)
```

**10 MCP tools**

| Tool | Purpose |
|---|---|
| `create_building` | Start a building: footprint, floor height, number of floors |
| `upsert_floor` | Add or rename a floor, or change its height |
| `add_room` / `add_rooms_batch` | Place one room or several, with optional doors and windows |
| `modify_room` | Change a room's position, size, type, name or openings |
| `delete_room` | Remove a room |
| `validate_layout` | Run the geometry checks and return the full report |
| `get_scene_state` | Read the current model, summary and validation |
| `export_scene` | Export the model (JSON), a glTF 2.0 white model, or the session replay |
| `get_preview_info` | Where the preview is listening and how it is protected |

**10 deterministic checks** (5 errors, 5 warnings)

| Code | Severity | Meaning |
|---|---|---|
| `OUT_OF_BOUNDS` | error | A room extends past the building footprint |
| `ROOM_OVERLAP` | error | Two rooms on the same floor overlap |
| `MIN_DIMENSION` | error | A room is narrower than 1.5 m (corridors: 1.2 m) or has a non-positive size |
| `OPENING_OUT_OF_WALL` | error | A door or window does not fit on its wall, or overlaps another opening |
| `DUPLICATE_ID` | error | Two rooms share an id (also: duplicate floor levels, duplicate opening ids in a room) |
| `DISCONNECTED_FLOOR_HINT` | warning | Some rooms on a floor are not connected to the floor's main group of rooms (a hint, never blocking) |
| `STAIR_MISSING` | warning | A storey of a multi-storey building has no room of type `stair` |
| `STAIR_MISALIGNED` | warning | No stair on a floor overlaps a stair on the floor below, so the flights do not stack |
| `SINGLE_STAIR_LARGE_FLOOR` | warning | Only one stair on a storey of more than about 200 m² of rooms, or in a building over 3 storeys (a common rule of thumb, not a code check) |
| `NO_DOOR_PATH` | warning | Rooms that cannot be reached through doors from an outside door (entry floor) or a stair; floors without any door are skipped |

Stair rooms (`type: "stair"`, optional `hasLift`) are drawn and exported with step blocks (decorative, not a designed flight): a dog-leg
with a half landing when the room is at least 2.2 m across, otherwise a single flight.

**Viewer**

- Mobile/remote-first: on a phone the 3D view is the main area with a collapsible bottom sheet;
  on a desktop it sits next to a fixed sidebar. One-finger rotate, two-finger zoom and pan.
- **Studio / Blocks 3D render toggle**: defaults to a physical architectural maquette view
  (hollow plaster walls with normal relief, stone sills/lintels and corner quoins, pitched clay-tile
  hip roofs with pent eaves, translucent glazing with slim mullions, full-notch timber terraces with
  frosted glass balustrades and a steel-framed glass canopy, CC0 decorative scale furniture,
  miniature figures and façade plantings, lazy-loaded procedural trees, and crisp section cuts when
  filtering or exploding floors), with a bottom-right switch to inspect raw engineering massing
  blocks at any time. All decorative assets are purely visual and never alter the underlying
  geometry or validation rules.
- **4-locale UI (`EN` / `简体中文` / `繁體中文（香港）` / `Català`)**: works 100% client-side on
  static hosting by following your browser language (`navigator.languages`), with an optional
  `?lang=en|zh-CN|zh-HK|ca` URL parameter and a language dropdown in the top bar (saved only when
  explicitly selected), including localized geometry validation messages, suggestions, and step
  summaries.
- **Two zero-install web demo modes** (in the static site; Live mode stays strictly read-only, and
  the viewer intentionally ships no built-in chat UI, agent harness, or BYOK key form):
  - **Watch Demo**: bundled real Claude Code MCP recordings with a one-click **Error → Repair**
    highlight bar to toggle directly between the red violation frame and the repaired green frame.
  - **Free Build (Interactive Sandbox)**: runs `@arch-agent-studio/core` directly in the browser
    with no API key —
    - **4 built-in starter templates**: *Corner café* (two storeys, the default), *Blank canvas*
      (an empty 14 × 10 m plot), *Cozy studio flat* (10 × 8 m) and *Two-bedroom home* (14 × 10 m).
      Pick one from the 2D toolbar's **More** panel or from the Build panel; switching is a single
      undoable step, so **Undo** brings your previous building back. Every template passes the
      geometry checks with no errors and no warnings, and its room names follow the UI language.
    - **2D Floorplan Auto-Building**: switch between `2D`, `Split`, and `3D` views (mobile: `2D | 3D`)
      to draw rooms by marquee, drag/resize, rotate ±90° with openings preserved, place doors and
      windows on walls, and undo/redo (`Ctrl/Cmd+Z`) while the 3D maquette updates live. A two-row
      toolbar keeps the everyday tools on screen without sideways scrolling, on phones too; the
      rarely used ones sit in a **More** panel.
    - **Auto-align**: edges snap to a 0.25 m, 0.5 m or 1 m grid and to neighbouring walls, or turn
      it off to drag freely.
    - **Explicit door & window sizing and deletion**: select a door or window to see its width,
      make it wider or narrower in 0.2 m steps (it never leaves its wall or runs into its
      neighbour), or delete just that opening while the room stays.
    - **Touch loupe**: while a finger drags on the plan, a magnifier beside it shows the spot the
      finger is covering, with the live size or position.
    - **Direct 3D Drag & see-through walls**: enable the opt-in **3D Drag Edit** toggle to drag,
      resize, or rotate rooms directly in the 3D scene. A separate see-through (X-ray) switch, on
      by default in Free Build, draws walls translucent so the rooms inside stay visible.
    - **Live Codegen with round-trip parity**: a **Code** panel streams deterministic `MCP JSON`,
      `TypeScript`, or `AI Handoff` modeling code with latest-edit highlighting, copy, and
      download; replaying the generated calls rebuilds the same building. Plus one-click violation
      injection, deterministic **Auto-Repair**, and standard glTF 2.0 / JSON export.
    - **Blueprint SVG export**: download the floor on the plan as a self-contained SVG drawing
      sheet (rooms, doors, windows, names and sizes, north arrow, scale bar, title block) in the
      language on screen. A concept plan for illustration, not a construction drawing.
- **Sunlight study** (Watch Demo and Free Build): an opt-in slider moves the sun from 07:00 to
  18:00 along a simplified east–south–west arc, changing light colour, strength and shadows. It
  is a presentation aid, not a solar simulation for a real location; off by default.
- Rooms with errors are highlighted in red; selecting an issue isolates its floor and frames the
  room; a clean layout shows a green pass state.
- Floor filter and exploded view; tap or hover a room for its name, type, floor, size and area.
- **Live** mode follows the agent over a WebSocket and reconnects on its own.
- **Static Replay** mode is the same front-end built as a plain static site (relative paths, no
  server), with play, step and timeline controls. It is always labelled `Static Replay Demo`.

**Export**: standard glTF 2.0 (one box per room, stair rooms as step blocks, Y-up, metres), the building as JSON, and a per-floor blueprint as SVG.

## Screenshots

Captured in Chromium from the live Phase 2.9 English viewer at [`arch.corazon.cat/?lang=en`](https://arch.corazon.cat/?lang=en) (`Watch Demo` replay of *Sydney Corner Café & Bookshop* and `Free Build` sandbox):

| Watch Demo — 3D sunlight study (`16:00`) | Watch Demo — Step 6 `ROOM_OVERLAP` (`15 m²`) & repair diff |
|---|---|
| ![Desktop: finished building with 16:00 sunlight study](docs/screenshots/desktop-sunlight.png) | ![Desktop: Step 6 15 m² overlap highlighted in red with repair comparison](docs/screenshots/desktop-violation.png) |

| Free Build — 2D floor plan & live code sync | Free Build — 3D X-Ray walls, templates & export controls |
|---|---|
| ![Desktop: Free Build 2D floor plan with synchronized live code](docs/screenshots/desktop-freebuild-code.png) | ![Desktop: Free Build 3D X-Ray walls and sandbox controls](docs/screenshots/desktop-freebuild-3d.png) |

| Exported 2D architectural blueprint (SVG) | Mobile (`390 px`) — Free Build 2D two-row toolbar |
|---|---|
| ![Exported 2D architectural blueprint SVG with north arrow, scale bar and title block](docs/screenshots/desktop-blueprint-svg.png) | ![Mobile portrait: Free Build 2D floor plan with zero-horizontal-scroll toolbar](docs/screenshots/mobile-freebuild.png) |

## Quick start

```bash
bun install
bun run build:all     # core + MCP server, the live viewer page and the static replay site
bun run test
```

Mount the server in your harness (Claude Code shown; more in
[`examples/harness-configs/`](examples/harness-configs/)):

```json
{
  "mcpServers": {
    "arch-agent-studio": {
      "command": "bun",
      "args": ["/path/to/arch-agent-studio/packages/mcp-server/dist/cli.js"]
    }
  }
}
```

Then ask the agent for a building, and open `http://127.0.0.1:4747/` to watch it take shape.

To look at the bundled replays without any agent:

```bash
cd packages/viewer/dist-replay && python3 -m http.server 8080
```

### Harness compatibility

| Harness | Status | Notes |
|---|---|---|
| Claude Code | **Verified** | v2.1.323 on Linux with Bun 1.4.4, in a non-interactive session started with `--mcp-config`; all 10 tools exercised end to end. `.mcp.json` auto-discovery and `claude mcp add` not yet exercised. Details: [`docs/m3-verification.md`](docs/m3-verification.md) |
| Codex CLI | Config Template (Unverified) | [`codex.config.toml`](examples/harness-configs/codex.config.toml) |
| OpenCode | Config Template (Unverified) | [`opencode.json`](examples/harness-configs/opencode.json) |
| Cursor | Config Template (Unverified) | [`cursor.mcp.json`](examples/harness-configs/cursor.mcp.json) |
| Antigravity | Config Template (Unverified) | [`antigravity.mcp.json`](examples/harness-configs/antigravity.mcp.json) |

"Verified" means we ran it. "Config Template" means the file follows the harness's documented
format and has not been launched against the real tool.

### Bundled replays

The static replay site ships four recordings. Each one is a real Claude Code session driving this
MCP server from a single prompt; the steps are stored exactly as the session produced them.
Prompts, model, step counts and which runs hit validation errors are listed in
[`docs/m3-verification.md`](docs/m3-verification.md).

## Remote-first security model

The preview is meant to be watched from another device while an agent works on a remote machine,
so its defaults are conservative.

- **Loopback by default.** The preview binds to `127.0.0.1`. Nothing is reachable from the network
  unless you change `--host`.
- **Read-only.** It answers `GET`/`HEAD` and pushes updates over a WebSocket. Every other method
  is `405`, messages sent by clients are ignored, and no endpoint can change the model, read a
  file or run anything.
- **Remote access goes through something you already trust**: a private network such as Tailscale,
  or an authenticated reverse proxy named with `--allowed-hosts`. Requests addressed to an
  unexpected host name are refused, which blocks DNS rebinding.
- **Optional access token.** When the `ARCH_PREVIEW_TOKEN` environment variable is set (at least
  16 characters), the model data requires that token; `--preview-token` makes a missing variable a
  start-up error instead of an open preview. The value is never taken from the command line. The
  viewer page keeps it in memory only — not in `localStorage`, not in the URL — and sends it to the
  WebSocket as a sub-protocol, so the page does not put it into history, logs or referrers.
  (Scripts may still pass it as an `Authorization` header or a `?token=` query parameter.)
- **Static hosting by lookup table.** The viewer build is read into memory at start-up and served
  by exact match; a request path is never joined to a disk path.
- **Exports stay in one directory.** `export_scene` accepts relative paths inside the export
  directory only; absolute paths, `..` and symlink escapes are refused.

## Limitations and non-goals

- **Geometry checks and rules of thumb only.** The validator checks rectangles against rectangles,
  plus stair and door-path warnings based on common rules of thumb. It is not a building-code,
  fire-safety or accessibility review and makes no such claim; travel distances, stair widths and
  escape routes are not checked.
- **Not BIM.** Rooms are axis-aligned boxes with doors and windows as marks on walls. There is no
  IFC import or export, no walls with thickness, structure or services. Stairs are rooms of type
  `stair` filled with step blocks, not designed flights.
- **Runtime.** Everything here has been run on Bun 1.4.4. Node.js/npm has not been tested yet.
- **One harness verified.** See the matrix above.
- **No chat UI, no model proxy, no key management, no usage dashboard.** Those belong to the
  harness.
- The viewer has been checked in desktop Chrome and at phone widths in Chrome's device mode;
  testing on a range of physical phones is still to come.

## AI-assisted development

Arch Agent Studio was conceived, designed, and developed by Cora using an AI-assisted engineering
workflow.

Cora defined the project's core architecture, cross-harness integration strategy, product design,
mobile-first remote experience, and technical requirements, and led its iterative development,
technical decision-making, and quality assurance.

Her AI development partners, Claude Fable 5.2 (Anthropic) and Gemini 4 Neon (Google), worked on
implementation, testing, replay generation, and code review. The recordings in the replay site were
produced by a model calling the tools; none of their steps were written or edited by hand.

## Acknowledgments

Thank you to Claude Fable 5.2 and Gemini 4 Neon, Cora's development partners on this project.

Third-party 3D assets bundled for the optional Studio maquette view (all locally hosted, zero external requests):
- Procedural trees powered by [`@dgreenheck/ez-tree`](https://github.com/dgreenheck/ez-tree) (MIT).
- Maquette furniture, outdoor terrace sets, and PBR surface textures from [Poly Haven](https://polyhaven.com) (CC0 1.0).
- Scale figures (*Mini Characters 2.0*) and façade plantings (*Nature Kit 2.1*) from [Kenney](https://kenney.nl) (CC0 1.0).

## License

[MIT](LICENSE) — Copyright (c) 2026 Cora.
