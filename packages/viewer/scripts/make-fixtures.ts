/**
 * Generates the two development replays used by the viewer tests (test/fixtures/). They are not shipped.
 *
 * THESE ARE DEV FIXTURES, NOT MODEL EXPERIMENTS. The tool calls below were written by hand to exercise
 * the viewer; no LLM chose them. What is real: every step runs through the actual ModelingSession, so the
 * building snapshots and validation reports are exactly what the engine produces for those calls.
 * The replays shipped with the Static Replay build are recordings of real agent sessions (replay-public/replays/).
 *
 *   bun scripts/make-fixtures.ts        (from packages/viewer; rewrites test/fixtures/; these are test data and are not shipped)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ModelingSession } from "@arch-agent-studio/core";

export const FIXTURE_LABEL = "Dev Fixture — 非真实模型实验";
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../test/fixtures");

interface Fixture { id: string; title: string; description: string; run(s: ModelingSession): void; }

const room = (id: string, name: string, type: string, x: number, y: number, width: number, depth: number, openings?: object[]) =>
  ({ id, name, type, x, y, width, depth, ...(openings ? { openings } : {}) });
const door = (id: string, wall: string, offset: number, width = 1) => ({ id, kind: "door", wall, offset, width });
const win = (id: string, wall: string, offset: number, width: number) => ({ id, kind: "window", wall, offset, width });

const fixtures: Fixture[] = [
  {
    id: "office-block",
    title: "Three-storey office block",
    description: "Build, hit an overlap and an out-of-bounds error, repair with modify_room, then several more rounds of layout changes.",
    run(s) {
      s.createBuilding({ name: "Riverside Office Block", width: 24, depth: 16, floorsCount: 3, floorHeight: 3.4 });
      s.addRoomsBatch(0, [
        room("g-lobby", "Lobby", "lobby", 0, 0, 10, 8),
        room("g-cafe", "Café", "other", 10, 0, 8, 8),
        room("g-meeting", "Meeting suite", "meeting", 16, 0, 10, 8), // overlaps the café and sticks out past x = 24
        room("g-corridor", "Corridor", "corridor", 0, 8, 24, 2),
        room("g-office-a", "Office A", "office", 0, 10, 12, 6),
        room("g-office-b", "Office B", "office", 12, 10, 12, 6),
      ]);
      s.validateLayout();
      s.modifyRoom(0, "g-meeting", { x: 18, width: 6 });
      s.addRoomsBatch(1, [
        room("l1-open", "Open office", "office", 0, 0, 24, 8),
        room("l1-corridor", "Corridor", "corridor", 0, 8, 24, 2),
        room("l1-office-a", "Office 1", "office", 0, 10, 8, 6),
        room("l1-office-b", "Office 2", "office", 8, 10, 8, 6),
        room("l1-office-c", "Office 3", "office", 16, 10, 8, 6),
      ]);
      s.addRoomsBatch(2, [
        room("l2-studio", "Design studio", "studio", 0, 0, 14, 8),
        room("l2-board", "Boardroom", "meeting", 14, 0, 10, 8),
        room("l2-corridor", "Corridor", "corridor", 0, 8, 24, 2),
        room("l2-riser", "Riser", "utility", 0, 10, 1, 6), // too narrow
        room("l2-exec", "Executive office", "office", 1, 10, 23, 6),
      ]);
      s.modifyRoom(2, "l2-riser", { width: 3 }); // wide enough now, but it runs into the office next door
      s.modifyRoom(2, "l2-exec", { x: 3, width: 21 });
      s.addRoom(0, room("g-lobby", "Second lobby", "lobby", 0, 0, 4, 4)); // refused: the id is taken
      s.modifyRoom(0, "g-lobby", { width: 8 });
      s.modifyRoom(0, "g-cafe", { x: 8, width: 10 });
      s.deleteRoom(1, "l1-office-b");
      s.modifyRoom(1, "l1-office-a", { width: 12 });
      s.modifyRoom(1, "l1-office-c", { x: 12, width: 12 });
      s.validateLayout();
    },
  },
  {
    id: "community-hub",
    title: "Community hub with atrium",
    description: "Two floors around an atrium, with doors and windows. Openings that run past their wall are reported and repaired. Try the exploded view.",
    run(s) {
      s.createBuilding({ name: "Maple Street Community Hub", width: 18, depth: 14, floorsCount: 2, floorHeight: 3.6 });
      s.addRoomsBatch(0, [
        room("hall", "Entrance hall", "lobby", 0, 0, 18, 4, [door("hall-door", "south", 8, 2), win("hall-w1", "south", 1.5, 4), win("hall-w2", "south", 12.5, 4)]),
        room("atrium", "Atrium", "atrium", 6, 4, 6, 6, [door("atrium-door", "south", 2, 2)]),
        room("library", "Library", "studio", 0, 4, 6, 10, [win("lib-w-west", "west", 2, 3), win("lib-w-north", "north", 4, 4)]), // north window runs 2 m past the wall
        room("workshop", "Workshop", "studio", 12, 4, 6, 10, [win("ws-w-east", "east", 1, 2), door("ws-door", "west", 9.5, 1)]), // door hangs off the end of the wall
        room("cafe", "Café", "other", 6, 10, 6, 4, [win("cafe-w", "north", 1, 4), door("cafe-door", "south", 2.5, 1)]),
      ]);
      s.validateLayout();
      s.modifyRoom(0, "library", { openings: [win("lib-w-west", "west", 2, 3), win("lib-w-north", "north", 1, 4)] });
      s.modifyRoom(0, "workshop", { openings: [win("ws-w-east", "east", 1, 2), door("ws-door", "west", 1, 1)] });
      s.upsertFloor({ level: 1, name: "Upper gallery", height: 4.2 });
      s.addRoomsBatch(1, [
        room("reading", "Reading room", "studio", 0, 0, 18, 4, [win("read-w", "south", 2, 14)]),
        room("void", "Atrium void", "atrium", 6, 4, 6, 6),
        room("class-a", "Classroom A", "meeting", 0, 4, 6, 10, [win("ca-w1", "west", 1, 4), win("ca-w2", "west", 4, 3)]), // the two windows overlap
        room("class-b", "Classroom B", "meeting", 12, 4, 6, 10, [win("cb-w1", "east", 1, 3), win("cb-w2", "east", 6, 3)]),
        room("bridge", "Gallery bridge", "corridor", 6, 10, 6, 4),
      ]);
      s.modifyRoom(1, "class-a", { openings: [win("ca-w1", "west", 1, 3), win("ca-w2", "west", 6, 3)] });
      s.validateLayout();
    },
  },
];

export function buildFixture(f: Fixture) {
  // Fixed clocks so the files are byte-for-byte reproducible.
  let wall = Date.UTC(2026, 11, 6, 0, 0, 0), mono = 0;
  const session = new ModelingSession({ sessionId: `dev-fixture-${f.id}`, now: () => (wall += 4000), clock: () => (mono += 3) });
  f.run(session);
  return {
    ...session.exportTrace(),
    meta: { fixture: true, label: FIXTURE_LABEL, title: f.title, description: f.description, generator: "packages/viewer/scripts/make-fixtures.ts (hand-written tool calls, real engine output)" },
  };
}

if (import.meta.main) {
  mkdirSync(OUT, { recursive: true });
  const index = fixtures.map((f) => {
    const doc = buildFixture(f);
    writeFileSync(path.join(OUT, `${f.id}.json`), JSON.stringify(doc) + "\n");
    console.log(`\n${f.id}: ${doc.steps.length} steps`);
    for (const s of doc.steps) {
      console.log(`  ${String(s.stepIndex).padStart(2)} ${s.ok ? "ok " : "REF"} ${s.toolName.padEnd(16)} errors=${s.validation.errorCount} ${s.validation.issues.filter((i) => i.severity === "error").map((i) => `${i.code}[${i.roomIds}]`).join(" ")}${s.ok ? "" : " " + s.error?.code}`);
    }
    return { id: f.id, title: f.title, description: f.description, file: `${f.id}.json`, fixture: true, label: FIXTURE_LABEL };
  });
  writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ note: "Development fixtures only: hand-written tool calls, not recordings of a model. Used by the tests only; the replay site ships real recordings.", replays: index }, null, 2) + "\n");
}

export { fixtures };
