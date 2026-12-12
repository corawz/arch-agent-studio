import { describe, expect, it } from "vitest";
import type { Building } from "@arch-agent-studio/core";
import {
  DEFAULT_MAX_HISTORY, canRedo, canUndo, clearHistory, cloneSnapshot, createHistory, pushHistory,
  redoHistory, redoLabel, restoreSessionToBuilding, snapshotsEqual, undoHistory, undoLabel,
} from "../src/model/history.js";
import { createPresetSession } from "../src/model/sandbox.js";

function building(roomX = 0): Building {
  return {
    id: "b", name: "B", footprint: { width: 20, depth: 10 }, floorHeight: 3.2,
    floors: [{
      level: 0, name: "1F",
      rooms: [{ id: "r1", name: "Room", type: "office", x: roomX, y: 0, width: 4, depth: 4, openings: [{ id: "d", kind: "door", wall: "south", offset: 1, width: 1 }] }],
    }],
  };
}

describe("history: push, undo, redo", () => {
  it("starts with nothing to undo or redo", () => {
    const h = createHistory(building());
    expect(h.maxEntries).toBe(DEFAULT_MAX_HISTORY);
    expect(canUndo(h)).toBe(false);
    expect(canRedo(h)).toBe(false);
    expect(undoHistory(h)).toBe(h);
    expect(redoHistory(h)).toBe(h);
    expect(undoLabel(h)).toBeUndefined();
    expect(redoLabel(h)).toBeUndefined();
  });

  it("walks back and forward through several edits", () => {
    let h = createHistory(building(0));
    h = pushHistory(h, building(1), "move 1");
    h = pushHistory(h, building(2), "move 2");
    h = pushHistory(h, building(3), "move 3");
    expect(h.past).toHaveLength(3);
    expect(undoLabel(h)).toBe("move 3");

    h = undoHistory(h);
    expect(h.present.snapshot).toEqual(building(2));
    expect(redoLabel(h)).toBe("move 3");
    h = undoHistory(undoHistory(h));
    expect(h.present.snapshot).toEqual(building(0));
    expect(canUndo(h)).toBe(false);
    expect(h.future).toHaveLength(3);

    h = redoHistory(h);
    expect(h.present.snapshot).toEqual(building(1));
    h = redoHistory(redoHistory(h));
    expect(h.present.snapshot).toEqual(building(3));
    expect(canRedo(h)).toBe(false);
    expect(redoHistory(h)).toBe(h);
  });

  it("never mutates the history it was given", () => {
    const h0 = createHistory(building(0));
    const h1 = pushHistory(h0, building(1), "a");
    const h2 = undoHistory(h1);
    expect(h0.past).toHaveLength(0);
    expect(h1.past).toHaveLength(1);
    expect(h1.future).toHaveLength(0);
    expect(h2.future).toHaveLength(1);
    expect(h1.present.snapshot).toEqual(building(1));
  });

  it("a new edit in the middle drops the redo branch", () => {
    let h = createHistory(building(0));
    h = pushHistory(h, building(1));
    h = pushHistory(h, building(2));
    h = undoHistory(h);
    expect(canRedo(h)).toBe(true);
    h = pushHistory(h, building(9), "fork");
    expect(canRedo(h)).toBe(false);
    expect(h.past.map((e) => e.snapshot.floors[0]!.rooms[0]!.x)).toEqual([0, 1]);
    expect(h.present.snapshot).toEqual(building(9));
  });

  it("does not add an entry for an unchanged snapshot, and keeps the redo branch then", () => {
    let h = createHistory(building(0));
    expect(pushHistory(h, building(0), "noop")).toBe(h);
    h = pushHistory(h, building(1));
    h = undoHistory(h);
    const same = pushHistory(h, JSON.parse(JSON.stringify(building(0))) as Building);
    expect(same).toBe(h);
    expect(canRedo(same)).toBe(true);
  });

  it("keeps at most maxEntries states and drops the oldest", () => {
    let h = createHistory(building(0), 3);
    for (let i = 1; i <= 5; i++) h = pushHistory(h, building(i));
    expect(h.past).toHaveLength(2);
    expect(h.past.map((e) => e.snapshot.floors[0]!.rooms[0]!.x)).toEqual([3, 4]);
    h = undoHistory(undoHistory(h));
    expect(h.present.snapshot).toEqual(building(3));
    expect(canUndo(h)).toBe(false);
  });

  it("the default limit is 50 states; a limit below 1 or not finite is repaired", () => {
    let h = createHistory(0);
    for (let i = 1; i <= 80; i++) h = pushHistory(h, i);
    expect(h.past).toHaveLength(49);
    expect(h.past[0]!.snapshot).toBe(31);

    let one = createHistory(0, 0);
    expect(one.maxEntries).toBe(1);
    one = pushHistory(one, 1);
    expect(one.present.snapshot).toBe(1);
    expect(canUndo(one)).toBe(false);
    expect(createHistory(0, Number.NaN).maxEntries).toBe(DEFAULT_MAX_HISTORY);
  });

  it("clearHistory starts again and keeps the limit", () => {
    let h = createHistory(building(0), 7);
    h = pushHistory(h, building(1));
    const c = clearHistory(h, building(5));
    expect(c.maxEntries).toBe(7);
    expect(canUndo(c)).toBe(false);
    expect(c.present.snapshot).toEqual(building(5));
  });
});

describe("history: snapshots are isolated", () => {
  it("later changes to the object that was pushed do not reach the history", () => {
    const initial = building(0);
    let h = createHistory(initial);
    const next = building(1);
    h = pushHistory(h, next);
    initial.floors[0]!.rooms[0]!.x = 99;
    next.floors[0]!.rooms[0]!.openings![0]!.offset = 99;
    next.floors.push({ level: 1, name: "2F", rooms: [] });
    expect(h.past[0]!.snapshot).toEqual(building(0));
    expect(h.present.snapshot).toEqual(building(1));
  });

  it("snapshots are frozen all the way down", () => {
    const h = createHistory(building(0));
    const snap = h.present.snapshot;
    expect(Object.isFrozen(snap)).toBe(true);
    expect(Object.isFrozen(snap.floors)).toBe(true);
    expect(Object.isFrozen(snap.floors[0]!.rooms[0]!.openings![0])).toBe(true);
    expect(() => { snap.floors[0]!.rooms[0]!.x = 5; }).toThrow(TypeError);
  });

  it("snapshotsEqual ignores key order and undefined keys, and tells real differences", () => {
    expect(snapshotsEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(snapshotsEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(snapshotsEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(snapshotsEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(snapshotsEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(snapshotsEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(snapshotsEqual([], {})).toBe(false);
    expect(snapshotsEqual(null, {})).toBe(false);
    expect(snapshotsEqual({ openings: [] }, {})).toBe(false);
    expect(cloneSnapshot({ a: undefined, b: 1 })).toEqual({ b: 1 });
  });
});

describe("history: writing a snapshot back into a ModelingSession", () => {
  it("undo then restore gives a session whose building equals the snapshot, so nothing new is pushed", () => {
    const session = createPresetSession();
    const before = session.building!;
    let h = createHistory(before);
    const room = before.floors[0]!.rooms[0]!;
    session.modifyRoom(0, room.id, { x: room.x + 0.5 });
    h = pushHistory(h, session.building!, "move");
    h = undoHistory(h);

    const restored = restoreSessionToBuilding(h.present.snapshot);
    expect(restored.building).toEqual(before);
    expect(pushHistory(h, restored.building!)).toBe(h);
    // The restored session is editable: the frozen snapshot is not what the session holds on to.
    expect(restored.modifyRoom(0, room.id, { x: room.x + 1 }).ok).toBe(true);
    expect(h.present.snapshot).toEqual(before);
  });

  it("keeps an empty openings list, which sandbox createSessionFromBuilding would drop", () => {
    const b = building(0);
    b.floors[0]!.rooms[0]!.openings = [];
    expect(restoreSessionToBuilding(b).building).toEqual(b);
  });
});
