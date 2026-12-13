import type { Messages } from "./messages.js";
import type { BlueprintLabels } from "../model/blueprintExport.js";

/**
 * Display-only localization of the names the free-build presets write into the model (Phase 2.5).
 *
 * The model itself keeps the English preset names, so generated code, exports and the core checks are
 * untouched. A name is translated only when it is exactly one of the known preset names; anything the
 * user typed is shown as typed, in every language.
 */
export function localizeRoomName(room: { name: string }, t: Messages): string {
  return lookup(t.modelNames.rooms, room.name);
}

export function localizeFloorName(floor: { name: string }, t: Messages): string {
  return lookup(t.modelNames.floors, floor.name);
}

export function localizeBuildingName(building: { name: string }, t: Messages): string {
  return lookup(t.modelNames.buildings, building.name);
}

function lookup(table: Readonly<Record<string, string>>, name: string): string {
  return Object.prototype.hasOwnProperty.call(table, name) ? table[name]! : name;
}

/** The English names the starter templates and demo violations write (see `model/sandbox.ts`). */
export const PRESET_BUILDING_NAMES = ["Corner Café Sandbox", "Blank Canvas", "Cozy Studio Flat", "Two-Bedroom Home"] as const;
export const PRESET_FLOOR_NAMES = ["1F Café", "2F Studio", "1F"] as const;
export const PRESET_ROOM_NAMES = [
  "Corner Lobby", "Café Hall", "Stair Corridor", "Kitchen & Bar", "Restroom", "Reading Lounge", "Design Studio", "Upper Landing",
  "Entry", "Living & Bedroom", "Kitchen", "Dining Nook", "Bathroom", "Living & Dining", "Hallway", "Master Bedroom", "Second Bedroom",
  "Overlap Demo", "Out-of-Bounds Demo", "Narrow Room Demo", "Demo Room", "Room A", "Room B",
] as const;

/** Visual width of a label in "narrow character" units: ASCII counts 1, wide (CJK etc.) characters 1.85. */
export function visualWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) < 0x2e80 ? 1 : 1.85;
  return w;
}

/**
 * Fit a label into `units` narrow-character widths. A label that fits is returned whole; otherwise it is
 * cut on a character boundary and ends with an ellipsis. At least `minUnits` are always allowed.
 */
export function fitLabel(text: string, units: number, minUnits = 3): string {
  const budget = Math.max(minUnits, units);
  if (visualWidth(text) <= budget) return text;
  let out = "", w = 1; // the ellipsis takes one unit
  for (const ch of text) {
    const cw = ch.charCodeAt(0) < 0x2e80 ? 1 : 1.85;
    if (w + cw > budget) break;
    out += ch; w += cw;
  }
  return `${out.trimEnd()}…`;
}

/** The words and name lookups the blueprint export prints, in the language on screen (Phase 2.9). */
export function blueprintLabels(t: Messages): BlueprintLabels {
  return {
    buildingName: (b) => localizeBuildingName(b, t),
    floorName: (f) => localizeFloorName(f, t),
    roomName: (r) => localizeRoomName(r, t),
    ...t.blueprint,
  };
}
