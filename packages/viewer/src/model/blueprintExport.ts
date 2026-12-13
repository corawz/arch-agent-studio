/**
 * Blueprint export (Phase 2.9): one floor of the building as a self-contained SVG drawing sheet.
 *
 * Pure text in, text out: no DOM, no i18n imports. The caller passes the words and the name lookups
 * (`BlueprintLabels`), so the sheet comes out in the language on screen. Geometry reuses the plan helpers
 * (`openingSegment`), so a door sits exactly where the 2D plan draws it.
 *
 * Sheet layout, top to bottom: heading with the north arrow, the plan (north up), the scale bar, the title block.
 */
import { ROOM_COLORS, slugify, type Building, type Floor, type Opening, type Room } from "@arch-agent-studio/core";
import { openingSegment, round2 } from "./floorplan2d.js";
import type { ExportPayload } from "./sandbox.js";

export interface BlueprintLabels {
  /** Name lookups: preset names are shown translated, anything the user typed stays as typed. */
  buildingName(building: { name: string }): string;
  floorName(floor: { name: string }): string;
  roomName(room: { name: string }): string;
  /** Heading of the sheet, e.g. "Floor plan". */
  sheetTitle: string;
  /** Captions of the title block, e.g. "Floor", "Plot", "Rooms", "Floor area", "Scale". */
  floor: string;
  plot: string;
  rooms: string;
  area: string;
  scale: string;
  /** One-line disclaimer: a concept plan, not a construction drawing. */
  note: string;
}

export const BLUEPRINT_MIME = "image/svg+xml;charset=utf-8";

const MARGIN = 40;
const HEAD_H = 58;
const SCALE_ROW_H = 54;
const TITLE_H = 78;
const PLAN_MAX_W = 760;
const PLAN_MAX_H = 560;
const MIN_SHEET_INNER_W = 520;
const FONT = "'Helvetica Neue', Arial, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif";
const INK = "#2b2a27";
const INK_2 = "#6b675f";

/** Escape text for XML content and attribute values; characters XML 1.0 forbids are dropped. */
export function escapeXml(text: string): string {
  return String(text)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const n = (v: number): string => String(Math.round(v * 100) / 100 + 0);
const fmt = (v: number): string => String(round2(v));

function hex(rgb: readonly number[]): string {
  return "#" + rgb.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0")).join("");
}

/** The longest "round" bar (1, 2, 5, 10 ... m) that is at most a third of the plot width. */
export function scaleBarLength(plotWidth: number): number {
  const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500];
  let best = steps[0]!;
  for (const s of steps) if (s <= plotWidth / 3) best = s;
  return best;
}

/** Rough width of a label in pixels: wide (CJK) glyphs count one em, the rest about half. */
function textWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) units += ch.codePointAt(0)! > 0x2e7f ? 1 : 0.56;
  return units * fontSize;
}

/** Font size (px) at which `text` fits `maxWidth`, between `min` and `base`. */
function fitSize(text: string, maxWidth: number, base: number, min = 6): number {
  return Math.max(min, Math.min(base, Math.floor((maxWidth / Math.max(1, textWidth(text, 1))) * 10) / 10));
}

/** Cut `text` with an ellipsis so it fits `maxWidth` at `fontSize`; empty when not even one glyph fits. */
function truncate(text: string, maxWidth: number, fontSize: number): string {
  if (textWidth(text, fontSize) <= maxWidth) return text;
  const glyphs = Array.from(text);
  while (glyphs.length > 0 && textWidth(glyphs.join("") + "…", fontSize) > maxWidth) glyphs.pop();
  return glyphs.length > 0 ? glyphs.join("") + "…" : "";
}

/** Vertical centring without `dominant-baseline` (many SVG importers ignore it): baseline = centre + 0.35 em. */
const midY = (centre: number, fontSize: number): number => centre + fontSize * 0.35;

interface Frame { left: number; top: number; scale: number; depth: number }
const sx = (f: Frame, x: number): number => f.left + x * f.scale;
/** Plan y grows to the north; on the sheet north is up. */
const sy = (f: Frame, y: number): number => f.top + (f.depth - y) * f.scale;

function drawOpening(f: Frame, room: Room, o: Opening): string {
  const seg = openingSegment(room, o);
  const ax = sx(f, seg.a.x), ay = sy(f, seg.a.y), bx = sx(f, seg.b.x), by = sy(f, seg.b.y);
  const horizontal = o.wall === "south" || o.wall === "north";
  // Unit vector pointing into the room, in sheet pixels.
  const inX = o.wall === "west" ? 1 : o.wall === "east" ? -1 : 0;
  const inY = o.wall === "south" ? -1 : o.wall === "north" ? 1 : 0;
  const len = o.width * f.scale;
  const gap = `<line x1="${n(ax)}" y1="${n(ay)}" x2="${n(bx)}" y2="${n(by)}" stroke="#ffffff" stroke-width="4.4"/>`;
  if (o.kind === "door") {
    const lx = ax + inX * len, ly = ay + inY * len; // free end of the open leaf, hinged at `a`
    // Sweep direction: the short way round from the leaf end back to the closed position.
    const cross = (lx - ax) * (by - ay) - (ly - ay) * (bx - ax);
    return `<g class="bp-door">${gap}`
      + `<line x1="${n(ax)}" y1="${n(ay)}" x2="${n(lx)}" y2="${n(ly)}" stroke="${INK}" stroke-width="1.4"/>`
      + `<path d="M ${n(lx)} ${n(ly)} A ${n(len)} ${n(len)} 0 0 ${cross > 0 ? 1 : 0} ${n(bx)} ${n(by)}" fill="none" stroke="${INK_2}" stroke-width="0.9" stroke-dasharray="3 2"/>`
      + `</g>`;
  }
  const ox = horizontal ? 0 : 2.2, oy = horizontal ? 2.2 : 0;
  const line = (dx: number, dy: number, w: number) =>
    `<line x1="${n(ax + dx)}" y1="${n(ay + dy)}" x2="${n(bx + dx)}" y2="${n(by + dy)}" stroke="#3f6f9b" stroke-width="${w}"/>`;
  return `<g class="bp-window">${gap}${line(-ox, -oy, 1)}${line(0, 0, 0.8)}${line(ox, oy, 1)}</g>`;
}

function drawRoom(f: Frame, room: Room, labels: BlueprintLabels): string {
  const x = sx(f, room.x), y = sy(f, room.y + room.depth);
  const w = Math.max(0, room.width * f.scale), h = Math.max(0, room.depth * f.scale);
  const fill = hex(ROOM_COLORS[room.type] ?? ROOM_COLORS.other);
  const name = labels.roomName(room);
  const size = `${fmt(room.width)}×${fmt(room.depth)} m · ${fmt(room.width * room.depth)} m²`;
  // Shrink the label until it fits the room; at the 6 px floor a long name is cut with an ellipsis, and a
  // room too small for even one glyph carries no label.
  const nameSize = fitSize(name, w - 6, 13);
  const sizeSize = fitSize(size, w - 6, 10);
  const cut = h >= nameSize + 2 ? truncate(name, w - 6, nameSize) : "";
  const shownName = cut === name || Array.from(cut).length >= 4 ? cut : ""; // "T…" says nothing: leave it off
  const showSize = shownName !== "" && h >= nameSize + sizeSize + 10 && sizeSize >= 6.5 && textWidth(size, sizeSize) <= w - 4;
  const cx = x + w / 2, cy = y + h / 2;
  const parts = [
    `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="${fill}" stroke="${INK}" stroke-width="2.2" stroke-linejoin="miter"/>`,
  ];
  if (shownName !== "") {
    parts.push(`<text x="${n(cx)}" y="${n(midY(showSize ? cy - sizeSize / 2 - 1 : cy, nameSize))}" font-size="${n(nameSize)}" font-weight="700" fill="${INK}" text-anchor="middle">${escapeXml(shownName)}</text>`);
  }
  if (showSize) {
    parts.push(`<text x="${n(cx)}" y="${n(midY(cy + nameSize / 2 + 3, sizeSize))}" font-size="${n(sizeSize)}" fill="${INK_2}" text-anchor="middle">${escapeXml(size)}</text>`);
  }
  return `<g class="bp-room" data-room-id="${escapeXml(room.id)}">${parts.join("")}</g>`;
}

function drawGrid(f: Frame, width: number, depth: number): string {
  const step = f.scale >= 9 ? 1 : f.scale >= 2.5 ? 5 : 20;
  const lines: string[] = [];
  for (let v = step; v < width - 1e-9 && lines.length < 400; v += step) {
    lines.push(`<line x1="${n(sx(f, v))}" y1="${n(sy(f, depth))}" x2="${n(sx(f, v))}" y2="${n(sy(f, 0))}"/>`);
  }
  for (let v = step; v < depth - 1e-9 && lines.length < 800; v += step) {
    lines.push(`<line x1="${n(sx(f, 0))}" y1="${n(sy(f, v))}" x2="${n(sx(f, width))}" y2="${n(sy(f, v))}"/>`);
  }
  return `<g class="bp-grid" stroke="#e6e2d9" stroke-width="0.6">${lines.join("")}</g>`;
}

function drawNorthArrow(cx: number, top: number): string {
  // Plan north (+y) is the top of the sheet, so the arrow points straight up.
  return `<g class="bp-north" id="north-arrow"><title>N ↑</title>`
    + `<text x="${n(cx)}" y="${n(top + 11)}" font-size="13" font-weight="700" fill="${INK}" text-anchor="middle">N</text>`
    + `<path d="M ${n(cx)} ${n(top + 16)} L ${n(cx + 7)} ${n(top + 40)} L ${n(cx)} ${n(top + 34)} L ${n(cx - 7)} ${n(top + 40)} Z" fill="${INK}"/>`
    + `<path d="M ${n(cx)} ${n(top + 16)} L ${n(cx + 7)} ${n(top + 40)} L ${n(cx)} ${n(top + 34)} Z" fill="#ffffff" stroke="${INK}" stroke-width="0.8"/>`
    + `</g>`;
}

function drawScaleBar(f: Frame, left: number, top: number, plotWidth: number, caption: string): string {
  const length = scaleBarLength(plotWidth);
  const px = Math.min(length * f.scale, plotWidth * f.scale), half = px / 2; // never longer than the plot itself
  const tick = (x: number, label: string, anchor: string) =>
    `<text x="${n(x)}" y="${n(top + 22)}" font-size="9" fill="${INK}" text-anchor="${anchor}">${escapeXml(label)}</text>`;
  return `<g class="bp-scale" id="scale-bar" data-metres="${length}">`
    + `<text x="${n(left)}" y="${n(top - 4)}" font-size="9" fill="${INK_2}">${escapeXml(caption)}</text>`
    + `<rect x="${n(left)}" y="${n(top)}" width="${n(half)}" height="6" fill="${INK}" stroke="${INK}" stroke-width="0.8"/>`
    + `<rect x="${n(left + half)}" y="${n(top)}" width="${n(half)}" height="6" fill="#ffffff" stroke="${INK}" stroke-width="0.8"/>`
    + tick(left, "0", "start") + tick(left + half, fmt(length / 2), "middle") + tick(left + px, `${fmt(length)} m`, "middle")
    + `</g>`;
}

/** The floor with this level, or null. */
function floorAt(building: Building, floorLevel: number): Floor | null {
  return building.floors.find((fl) => fl.level === floorLevel) ?? null;
}

/**
 * One floor as a complete SVG document: white sheet, frame, faint metre grid, rooms with doors and windows,
 * names and sizes, north arrow, scale bar and a title block. A floor that does not exist (or has no rooms)
 * still gives a valid sheet with the empty plot.
 */
export function buildBlueprintSvg(building: Building, floorLevel: number, labels: BlueprintLabels): string {
  const floor = floorAt(building, floorLevel);
  const rooms = floor?.rooms ?? [];
  // A missing, zero, negative or non-finite plot size falls back to 1 m so the sheet stays drawable.
  const side = (v: unknown): number => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : 1; };
  const width = side(building.footprint?.width);
  const depth = side(building.footprint?.depth);
  const scale = Math.min(PLAN_MAX_W / width, PLAN_MAX_H / depth);
  const planW = width * scale, planH = depth * scale;
  const innerW = Math.max(planW, MIN_SHEET_INNER_W);
  const sheetW = Math.round(innerW + MARGIN * 2);
  const sheetH = Math.round(MARGIN + HEAD_H + planH + SCALE_ROW_H + TITLE_H + MARGIN);
  const frame: Frame = { left: MARGIN + (innerW - planW) / 2, top: MARGIN + HEAD_H, scale, depth };

  const buildingName = labels.buildingName(building);
  const floorName = floor ? labels.floorName(floor) : `L${floorLevel}`;
  const totalArea = round2(rooms.reduce((sum, r) => sum + r.width * r.depth, 0));
  const titleTop = frame.top + planH + SCALE_ROW_H;
  const right = MARGIN + innerW;
  const facts = [
    `${labels.floor}: ${floorName}`,
    `${labels.plot}: ${fmt(width)} × ${fmt(depth)} m`,
    `${labels.rooms}: ${rooms.length}`,
    `${labels.area}: ${fmt(totalArea)} m²`,
  ];
  const col = innerW / facts.length;
  // Long names shrink, then are cut, so they never reach the north arrow or the sheet title.
  const headMax = innerW - 44, headSize = fitSize(buildingName, headMax, 18, 9);
  const blockMax = innerW - textWidth(labels.sheetTitle, 10) - 28, blockSize = fitSize(buildingName, blockMax, 12, 7);
  const clipPad = 3;

  const out: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetW}" height="${sheetH}" viewBox="0 0 ${sheetW} ${sheetH}" font-family="${escapeXml(FONT)}">`,
    `<title>${escapeXml(`${buildingName} — ${labels.sheetTitle} — ${floorName}`)}</title>`,
    `<rect class="bp-sheet" x="0" y="0" width="${sheetW}" height="${sheetH}" fill="#ffffff"/>`,
    `<rect class="bp-frame" x="14" y="14" width="${sheetW - 28}" height="${sheetH - 28}" fill="none" stroke="${INK}" stroke-width="1.6"/>`,
    `<rect x="19" y="19" width="${sheetW - 38}" height="${sheetH - 38}" fill="none" stroke="${INK}" stroke-width="0.5"/>`,
    // Heading
    `<text x="${MARGIN}" y="${MARGIN + 18}" font-size="${n(headSize)}" font-weight="700" fill="${INK}">${escapeXml(truncate(buildingName, headMax, headSize))}</text>`,
    `<text x="${MARGIN}" y="${MARGIN + 38}" font-size="11" fill="${INK_2}">${escapeXml(`${labels.sheetTitle} · ${floorName}`)}</text>`,
    drawNorthArrow(right - 14, MARGIN),
    // Plan
    drawGrid(frame, width, depth),
    `<rect class="bp-plot" x="${n(frame.left)}" y="${n(frame.top)}" width="${n(planW)}" height="${n(planH)}" fill="none" stroke="${INK_2}" stroke-width="1" stroke-dasharray="7 4"/>`,
    // Rooms that stick out of the plot (an error state the checks report) are cut at the plot edge.
    `<clipPath id="bp-plan-clip"><rect x="${n(frame.left - clipPad)}" y="${n(frame.top - clipPad)}" width="${n(planW + clipPad * 2)}" height="${n(planH + clipPad * 2)}"/></clipPath>`,
    `<g class="bp-plan" clip-path="url(#bp-plan-clip)">`,
    `<g class="bp-rooms">${rooms.map((r) => drawRoom(frame, r, labels)).join("")}</g>`,
    // Doors and windows go on top of every wall: a neighbour's wall line must not close a doorway again.
    `<g class="bp-openings">${rooms.flatMap((r) => (r.openings ?? []).map((o) => drawOpening(frame, r, o))).join("")}</g>`,
    `</g>`,
    drawScaleBar(frame, MARGIN, frame.top + planH + 22, width, labels.scale),
    // Title block
    `<g class="bp-titleblock">`,
    `<rect x="${MARGIN}" y="${n(titleTop)}" width="${n(innerW)}" height="${TITLE_H - 24}" fill="none" stroke="${INK}" stroke-width="1"/>`,
    `<line x1="${MARGIN}" y1="${n(titleTop + 26)}" x2="${n(right)}" y2="${n(titleTop + 26)}" stroke="${INK}" stroke-width="0.6"/>`,
    `<text x="${MARGIN + 8}" y="${n(titleTop + 18)}" font-size="${n(blockSize)}" font-weight="700" fill="${INK}">${escapeXml(truncate(buildingName, blockMax, blockSize))}</text>`,
    `<text x="${n(right - 8)}" y="${n(titleTop + 18)}" font-size="10" fill="${INK_2}" text-anchor="end">${escapeXml(labels.sheetTitle)}</text>`,
    ...facts.map((text, i) => {
      const x = MARGIN + col * i;
      const size = fitSize(text, col - 12, 10);
      return (i > 0 ? `<line x1="${n(x)}" y1="${n(titleTop + 26)}" x2="${n(x)}" y2="${n(titleTop + TITLE_H - 24)}" stroke="${INK}" stroke-width="0.6"/>` : "")
        + `<text x="${n(x + 6)}" y="${n(titleTop + 44)}" font-size="${n(size)}" fill="${INK}">${escapeXml(truncate(text, col - 10, size))}</text>`;
    }),
    `<text x="${MARGIN}" y="${n(titleTop + TITLE_H - 8)}" font-size="8.5" fill="${INK_2}">${escapeXml(labels.note)}</text>`,
    `</g>`,
    `</svg>`,
  ];
  return out.join("\n") + "\n";
}

/** The blueprint as a download: `<building>-f<floor>-blueprint.svg`. */
export function buildBlueprintPayload(building: Building, floorLevel: number, labels: BlueprintLabels): ExportPayload {
  const base = slugify(building.name || building.id || "building") || "building";
  return {
    filename: `${base}-f${floorLevel + 1}-blueprint.svg`,
    mimeType: BLUEPRINT_MIME,
    content: buildBlueprintSvg(building, floorLevel, labels),
  };
}
