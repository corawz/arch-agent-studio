/** Replay transport as a pure state machine: prev / next / seek / play / pause / tick. */
export interface PlayerState {
  /** Number of steps in the loaded replay. */
  length: number;
  /** Current step, -1 when nothing is loaded. */
  index: number;
  playing: boolean;
}

export type PlayerAction =
  | { type: "load"; length: number; initialIndex?: number }
  | { type: "next" } | { type: "prev" }
  | { type: "seek"; index: number }
  | { type: "play" } | { type: "pause" } | { type: "toggle" }
  /** One auto-play interval elapsed. */
  | { type: "tick" };

export const EMPTY_PLAYER: PlayerState = { length: 0, index: -1, playing: false };
export const AUTOPLAY_INTERVAL_MS = 1600;

function clampIndex(length: number, index: number): number {
  if (length <= 0) return -1;
  if (!Number.isFinite(index)) return 0;
  return Math.min(length - 1, Math.max(0, Math.round(index)));
}

export function playerReducer(s: PlayerState, a: PlayerAction): PlayerState {
  const last = s.length - 1;
  switch (a.type) {
    case "load": {
      const length = Math.max(0, Math.floor(a.length));
      if (length === 0) return EMPTY_PLAYER;
      // Default to the final step so visitors immediately see the finished building; pressing Play restarts from step 1.
      const index = a.initialIndex === undefined ? length - 1 : clampIndex(length, a.initialIndex);
      return { length, index, playing: false };
    }
    case "next": return { ...s, index: clampIndex(s.length, s.index + 1), playing: false };
    case "prev": return { ...s, index: clampIndex(s.length, s.index - 1), playing: false };
    case "seek": return { ...s, index: clampIndex(s.length, a.index), playing: false };
    case "pause": return { ...s, playing: false };
    case "play":
      if (s.length <= 1) return s;
      // Pressing play at the end starts over.
      return { ...s, index: s.index >= last ? 0 : s.index, playing: true };
    case "toggle": return playerReducer(s, { type: s.playing ? "pause" : "play" });
    case "tick":
      if (!s.playing) return s;
      if (s.index >= last) return { ...s, playing: false };
      return { ...s, index: s.index + 1, playing: s.index + 1 < last };
  }
}
