import { describe, expect, it } from "vitest";
import { EMPTY_VALIDATION, ReplayFormatError, frameAt, isUpdateMessage, mergeUpdate, parseReplay } from "../src/model/steps.js";
import { AUTOPLAY_INTERVAL_MS, EMPTY_PLAYER, playerReducer, type PlayerAction, type PlayerState } from "../src/model/replayPlayer.js";
import { room, sampleSession, sampleSteps, toUpdate } from "./helpers.js";

describe("replay documents", () => {
  it("accepts a real exported trace, with or without fixture metadata", () => {
    const trace = JSON.parse(JSON.stringify(sampleSession().exportTrace()));
    expect(parseReplay(trace).steps).toHaveLength(4);
    expect(parseReplay({ ...trace, meta: { fixture: true, label: "Dev Fixture" } }).meta).toMatchObject({ fixture: true });
    expect(parseReplay({ ...trace, meta: { fixture: false, recordedBy: "X + Y", recordedAt: "2026-12-06T00:00:00Z" } }).meta).toMatchObject({ recordedBy: "X + Y" });
  });
  it("refuses a malformed meta block instead of guessing whether it is a fixture", () => {
    const trace = JSON.parse(JSON.stringify(sampleSession().exportTrace()));
    for (const meta of [null, "x", {}, { fixture: "false" }, { fixture: false, recordedAt: 20261206 }, { fixture: true, label: 1 }]) {
      expect(() => parseReplay({ ...trace, meta }), JSON.stringify(meta)).toThrow(ReplayFormatError);
    }
  });
  it("refuses other JSON with a plain reason", () => {
    const trace = JSON.parse(JSON.stringify(sampleSession().exportTrace()));
    for (const bad of [null, 3, [], {}, { ...trace, format: "x" }, { ...trace, version: 2 }, { ...trace, steps: "no" },
      { ...trace, steps: [{ toolName: "x" }] }, { ...trace, steps: [null] }]) {
      expect(() => parseReplay(bad), JSON.stringify(bad)?.slice(0, 40)).toThrow(ReplayFormatError);
    }
  });
  it("frameAt gives the scene and validation of a step, and an empty frame outside the list", () => {
    const steps = sampleSteps();
    expect(frameAt(steps, 1)).toMatchObject({ step: { toolName: "add_rooms_batch" }, validation: { valid: false } });
    expect(frameAt(steps, 3).validation.valid).toBe(true);
    expect(frameAt(steps, -1)).toEqual({ step: null, scene: null, validation: EMPTY_VALIDATION });
    expect(frameAt([], 0).scene).toBeNull();
  });
});

describe("mergeUpdate (live pushes)", () => {
  const steps = sampleSteps();
  it("appends the next step and rebuilds the full step from the push", () => {
    const r = mergeUpdate(steps.slice(0, 2), toUpdate(steps[2]!));
    expect(r.resync).toBe(false);
    expect(r.steps).toHaveLength(3);
    expect(r.steps[2]).toEqual(steps[2]);
  });
  it("ignores a step it already has, asks for a resync on a gap or a mismatch", () => {
    const have = steps.slice(0, 3);
    expect(mergeUpdate(have, toUpdate(steps[1]!))).toEqual({ steps: have, resync: false });
    expect(mergeUpdate(steps.slice(0, 1), toUpdate(steps[3]!))).toMatchObject({ resync: true });
    expect(mergeUpdate(have, toUpdate({ ...steps[1]!, timestamp: "2030-01-01T00:00:00.000Z" }))).toMatchObject({ resync: true });
  });
  it("a successful create_building starts the list over; a failed one at index 0 does not wipe it", () => {
    const s = sampleSession();
    s.createBuilding({ name: "Second", width: 9, depth: 9 });
    const fresh = s.exportTrace().steps[0]!;
    expect(mergeUpdate(steps, toUpdate(fresh)).steps).toEqual([fresh]);
    const failed = { ...fresh, ok: false };
    expect(mergeUpdate(steps, toUpdate(failed))).toMatchObject({ steps, resync: true });
  });
  it("recognises update messages only", () => {
    expect(isUpdateMessage(toUpdate(steps[0]!))).toBe(true);
    for (const m of [null, "x", { type: "hello" }, { type: "update" }, { type: "update", traceStep: {}, validation: {} }]) expect(isUpdateMessage(m)).toBe(false);
    void room;
  });
});

describe("replay player", () => {
  const run = (s: PlayerState, ...a: PlayerAction["type"][]) => a.reduce((acc, type) => playerReducer(acc, { type } as PlayerAction), s);
  const loaded = playerReducer(EMPTY_PLAYER, { type: "load", length: 4 });
  const atStart = playerReducer(EMPTY_PLAYER, { type: "load", length: 4, initialIndex: 0 });
  it("loads at the final step by default (paused) and supports an explicit initialIndex", () => {
    expect(loaded).toEqual({ length: 4, index: 3, playing: false });
    expect(atStart).toEqual({ length: 4, index: 0, playing: false });
    expect(playerReducer(EMPTY_PLAYER, { type: "load", length: 4, initialIndex: 99 })).toEqual({ length: 4, index: 3, playing: false });
    expect(playerReducer(EMPTY_PLAYER, { type: "load", length: 0 })).toEqual(EMPTY_PLAYER);
  });
  it("steps and seeks within bounds", () => {
    expect(run(atStart, "prev").index).toBe(0);
    expect(run(atStart, "next", "next", "next", "next", "next").index).toBe(3);
    expect(playerReducer(loaded, { type: "seek", index: 99 }).index).toBe(3);
    expect(playerReducer(loaded, { type: "seek", index: -5 }).index).toBe(0);
    expect(playerReducer(loaded, { type: "seek", index: 1.6 }).index).toBe(2);
    expect(playerReducer(loaded, { type: "seek", index: Number.NaN }).index).toBe(0);
    expect(run(EMPTY_PLAYER, "next", "play", "tick")).toEqual(EMPTY_PLAYER);
  });
  it("pressing play at the default final step restarts from step 1 and auto-play stops at the end", () => {
    let s = run(loaded, "play");
    expect(s).toEqual({ length: 4, index: 0, playing: true });
    s = run(s, "tick"); expect(s).toMatchObject({ index: 1, playing: true });
    s = run(s, "tick", "tick"); expect(s).toMatchObject({ index: 3, playing: false });
    expect(run(s, "tick")).toEqual(s);
    expect(run(s, "play")).toMatchObject({ index: 0, playing: true }); // play at the end restarts
  });
  it("manual stepping or seeking pauses; toggle flips", () => {
    expect(run(atStart, "play", "next")).toMatchObject({ index: 1, playing: false });
    expect(run(atStart, "toggle").playing).toBe(true);
    expect(run(atStart, "toggle", "toggle").playing).toBe(false);
    expect(run(atStart, "tick")).toEqual(atStart); // ticks while paused do nothing
    expect(AUTOPLAY_INTERVAL_MS).toBeGreaterThan(500);
  });
});
