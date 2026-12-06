import { ModelingSession, type Room, type TraceStep } from "@arch-agent-studio/core";

export const room = (id: string, x: number, y = 0, width = 6, depth = 5, extra: object = {}): Room => ({ id, name: id, type: "office", x, y, width, depth, ...extra });

/** A real session: overlap + out-of-bounds, then repaired. Steps: create, batch(bad), modify, modify. */
export function sampleSession(): ModelingSession {
  let t = Date.UTC(2026, 0, 1);
  const s = new ModelingSession({ sessionId: "viewer-test", now: () => (t += 1000) });
  s.createBuilding({ name: "Sample", width: 20, depth: 10, floorsCount: 2 });
  s.addRoomsBatch(0, [room("a", 0), room("b", 5), room("c", 16)]);
  s.modifyRoom(0, "b", { x: 6 });
  s.modifyRoom(0, "c", { x: 14 });
  return s;
}
export function sampleSteps(): TraceStep[] { return sampleSession().exportTrace().steps; }

export function toUpdate(step: TraceStep) {
  const { buildingSnapshot, validation, ...traceStep } = step;
  return { type: "update" as const, scene: buildingSnapshot, validation, traceStep };
}
