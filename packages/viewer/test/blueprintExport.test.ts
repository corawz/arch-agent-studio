// @vitest-environment happy-dom
// Phase 2.9: one floor as a self-contained SVG drawing sheet.
import { describe, expect, it } from "vitest";
import type { Building } from "@arch-agent-studio/core";
import { BLUEPRINT_MIME, buildBlueprintPayload, buildBlueprintSvg, escapeXml, scaleBarLength } from "../src/model/blueprintExport.js";
import { blueprintLabels } from "../src/i18n/localizeModel.js";
import { LOCALES, MESSAGES } from "../src/i18n/messages.js";
import { SANDBOX_TEMPLATES, createTemplateSession } from "../src/model/sandbox.js";

const EN = blueprintLabels(MESSAGES.en);
const building = (id: (typeof SANDBOX_TEMPLATES)[number]["id"]): Building => createTemplateSession(id).building!;

/** Query the sheet as a DOM tree (happy-dom has no strict XML parser; `balanced` below checks well-formedness). */
function parse(svg: string): Element {
  expect(balanced(svg), "tags balanced").toBe(true);
  const host = document.createElement("div");
  host.innerHTML = svg.replace(/^<\?xml[^>]*\?>\s*/, "");
  const root = host.querySelector("svg");
  expect(root).not.toBeNull();
  return root!;
}
/** Every tag is closed in order (a parser-independent check of well-formedness). */
function balanced(svg: string): boolean {
  const stack: string[] = [];
  for (const m of svg.replace(/<\?xml[^>]*\?>/, "").matchAll(/<(\/?)([a-zA-Z][\w:-]*)([^<>]*?)(\/?)>/g)) {
    if (m[1]) { if (stack.pop() !== m[2]) return false; }
    else if (!m[4]) stack.push(m[2]!);
  }
  return stack.length === 0;
}

describe("buildBlueprintSvg", () => {
  it.each(SANDBOX_TEMPLATES.map((t) => t.id))("draws template %s as a valid sheet", (id) => {
    const b = building(id);
    const floor = b.floors[0]!;
    const svg = buildBlueprintSvg(b, floor.level, EN);
    expect(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toMatch(/viewBox="0 0 \d+ \d+"/);
    expect(svg.trimEnd().endsWith("</svg>")).toBe(true);
    expect(balanced(svg)).toBe(true);
    const doc = parse(svg);
    expect(doc.querySelector(".bp-sheet")?.getAttribute("fill")).toBe("#ffffff");
    expect(doc.querySelector(".bp-frame")).not.toBeNull();
    expect(doc.querySelector("#north-arrow title")?.textContent).toBe("N ↑");
    expect(doc.querySelector("#scale-bar")).not.toBeNull();
    expect(doc.querySelectorAll(".bp-room")).toHaveLength(floor.rooms.length);
    const openings = floor.rooms.flatMap((r) => r.openings ?? []);
    expect(doc.querySelectorAll(".bp-door")).toHaveLength(openings.filter((o) => o.kind === "door").length);
    expect(doc.querySelectorAll(".bp-window")).toHaveLength(openings.filter((o) => o.kind === "window").length);
    for (const r of floor.rooms) expect(svg).toContain(escapeXml(r.name));
    const area = Math.round(floor.rooms.reduce((s, r) => s + r.width * r.depth, 0) * 100) / 100;
    expect(svg).toContain(`Floor area: ${area} m²`);
    expect(svg).toContain(`Rooms: ${floor.rooms.length}`);
    expect(svg).toContain(`Plot: ${b.footprint.width} × ${b.footprint.depth} m`);
    expect(svg).toContain("Not a construction drawing");
    expect(svg).not.toMatch(/NaN|undefined|Infinity/);
  });

  it("the blank template is an empty plot, not a crash", () => {
    const svg = buildBlueprintSvg(building("blank"), 0, EN);
    expect(svg).toContain("Rooms: 0");
    expect(svg).toContain("Floor area: 0 m²");
    expect(parse(svg).querySelectorAll(".bp-room")).toHaveLength(0);
  });

  it("a floor that does not exist still gives a valid sheet", () => {
    const svg = buildBlueprintSvg(building("studio"), 7, EN);
    expect(balanced(svg)).toBe(true);
    expect(svg).toContain("Rooms: 0");
  });

  it("draws only the requested floor", () => {
    const cafe = building("cafe");
    const [f0, f1] = cafe.floors;
    const svg0 = buildBlueprintSvg(cafe, f0!.level, EN), svg1 = buildBlueprintSvg(cafe, f1!.level, EN);
    const only1 = f1!.rooms.map((r) => r.name).filter((name) => !f0!.rooms.some((r) => r.name === name));
    expect(only1.length).toBeGreaterThan(0);
    for (const name of only1) { expect(svg1).toContain(escapeXml(name)); expect(svg0).not.toContain(`>${escapeXml(name)}<`); }
    expect(svg0).toContain(`Floor: ${f0!.name}`);
    expect(svg1).toContain(`Floor: ${f1!.name}`);
  });

  it("room labels carry size and area; rooms keep the plan colours and geometry", () => {
    const b = building("studio");
    const doc = parse(buildBlueprintSvg(b, 0, EN));
    const room = b.floors[0]!.rooms[0]!;
    const g = doc.querySelector(`.bp-room[data-room-id="${room.id}"]`)!;
    const rect = g.querySelector("rect")!;
    // 10 x 8 m plot: 560 / 8 = 70 px per metre.
    expect(Number(rect.getAttribute("width"))).toBeCloseTo(room.width * 70, 1);
    expect(Number(rect.getAttribute("height"))).toBeCloseTo(room.depth * 70, 1);
    expect(rect.getAttribute("fill")).toMatch(/^#[0-9a-f]{6}$/);
    const text = Array.from(g.querySelectorAll("text")).map((x) => x.textContent);
    expect(text[0]).toBe(room.name);
    expect(text.join(" ")).toContain(`${room.width}×${room.depth} m · ${Math.round(room.width * room.depth * 100) / 100} m²`);
  });

  it("north is up: a room on the north side is drawn above one on the south side", () => {
    const b = building("studio");
    const rooms = [...b.floors[0]!.rooms].sort((a, c) => a.y - c.y);
    const south = rooms[0]!, north = rooms.at(-1)!;
    expect(north.y).toBeGreaterThan(south.y);
    const doc = parse(buildBlueprintSvg(b, 0, EN));
    const top = (id: string) => Number(doc.querySelector(`.bp-room[data-room-id="${id}"] rect`)!.getAttribute("y"));
    expect(top(north.id)).toBeLessThan(top(south.id));
  });

  it("a door is hinged on its wall, opens into its own room and sweeps a quarter circle; a window stays on the wall", () => {
    const b = structuredClone(building("blank")); // 14 x 10 m: 54.29 px per metre
    const k = 760 / 14, left = 40, bottom = 40 + 58 + 10 * k;
    b.floors[0]!.rooms.push({
      id: "r", name: "R", type: "office", x: 2, y: 2, width: 6, depth: 4,
      openings: [
        { id: "ds", kind: "door", wall: "south", offset: 1, width: 1 },
        { id: "dn", kind: "door", wall: "north", offset: 1, width: 1 },
        { id: "dw", kind: "door", wall: "west", offset: 1, width: 1 },
        { id: "de", kind: "door", wall: "east", offset: 1, width: 1 },
        { id: "w", kind: "window", wall: "north", offset: 3, width: 2 },
      ],
    } as Building["floors"][number]["rooms"][number]);
    const doc = parse(buildBlueprintSvg(b, 0, EN));
    const X = (x: number) => left + x * k, Y = (y: number) => bottom - y * k;
    const doors = Array.from(doc.querySelectorAll(".bp-door")).map((g) => {
      const leaf = g.querySelectorAll("line")[1]!;
      const num = (a: string) => Number(leaf.getAttribute(a));
      const d = g.querySelector("path")!.getAttribute("d")!.split(" ").map(Number); // M lx ly A r r 0 0 sweep bx by
      return { hinge: [num("x1"), num("y1")], leafEnd: [num("x2"), num("y2")], arcFrom: [d[1], d[2]], r: d[4], sweep: d[8], arcTo: [d[9], d[10]] };
    });
    const near = (a: (number | undefined)[], bb: number[]) => { expect(a[0]).toBeCloseTo(bb[0]!, 1); expect(a[1]).toBeCloseTo(bb[1]!, 1); };
    // [hinge, open leaf end (1 m into the room), closed end on the wall]
    const want: [number[], number[], number[]][] = [
      [[X(3), Y(2)], [X(3), Y(3)], [X(4), Y(2)]], // south wall: into the room is north (up)
      [[X(3), Y(6)], [X(3), Y(5)], [X(4), Y(6)]], // north wall: down
      [[X(2), Y(3)], [X(3), Y(3)], [X(2), Y(4)]], // west wall: east
      [[X(8), Y(3)], [X(7), Y(3)], [X(8), Y(4)]], // east wall: west
    ];
    expect(doors).toHaveLength(4);
    doors.forEach((d, i) => {
      near(d.hinge, want[i]![0]); near(d.leafEnd, want[i]![1]); near(d.arcFrom, want[i]![1]); near(d.arcTo, want[i]![2]);
      expect(d.r).toBeCloseTo(k, 1);
      // The arc bulges away from the hinge: sweep is clockwise exactly when (leaf x closed) points into the screen.
      const [h, l, c] = want[i]!;
      const cross = (l[0]! - h[0]!) * (c[1]! - h[1]!) - (l[1]! - h[1]!) * (c[0]! - h[0]!);
      expect(d.sweep).toBe(cross > 0 ? 1 : 0);
    });
    expect(doors.map((d) => d.sweep)).toEqual([1, 0, 0, 1]);
    const win = Array.from(doc.querySelectorAll(".bp-window line")).map((l) => ["x1", "y1", "x2", "y2"].map((a) => Number(l.getAttribute(a))));
    expect(win).toHaveLength(4); // gap + three lines
    near(win[0]!.slice(0, 2), [X(5), Y(6)]); near(win[0]!.slice(2), [X(7), Y(6)]);
    for (const l of win) { expect(l[0]).toBeCloseTo(X(5), 1); expect(l[2]).toBeCloseTo(X(7), 1); expect(Math.abs(l[1]! - Y(6))).toBeLessThan(3); }
  });

  it("long names, tiny rooms, rooms off the plot and broken plot sizes still give a tidy sheet", () => {
    const b = structuredClone(building("studio"));
    b.name = "An extremely long building name ".repeat(6);
    b.floors[0]!.rooms[0]!.name = "A very long room name that cannot fit";
    b.floors[0]!.rooms.push({ id: "tiny", name: "Tiny room with a long name", type: "utility", x: 9.8, y: 7.8, width: 0.15, depth: 0.2 } as Building["floors"][number]["rooms"][number]);
    const svg = buildBlueprintSvg(b, 0, EN);
    const doc = parse(svg);
    const head = doc.querySelectorAll("text")[0]!;
    expect(head.textContent!.endsWith("…")).toBe(true);
    expect(Number(head.getAttribute("font-size"))).toBe(9);
    expect(head.textContent!.length * 9 * 0.56).toBeLessThan(700 - 40); // stops short of the north arrow
    expect(doc.querySelector('.bp-room[data-room-id="tiny"] text')).toBeNull(); // too small for a label
    expect(doc.querySelector(".bp-plan")?.getAttribute("clip-path")).toBe("url(#bp-plan-clip)");
    expect(svg).not.toContain("dominant-baseline");
    for (const bad of [0, -5, Infinity, Number.NaN]) {
      const c = structuredClone(building("blank"));
      c.footprint = { width: bad, depth: bad };
      const out = buildBlueprintSvg(c, 0, EN);
      expect(out).not.toMatch(/NaN|Infinity/);
      expect(out).toMatch(/viewBox="0 0 \d+ \d+"/);
      const bar = parse(out).querySelector("#scale-bar")!;
      const w = Array.from(bar.querySelectorAll("rect")).reduce((sum, r) => sum + Number(r.getAttribute("width")), 0);
      expect(w).toBeLessThanOrEqual(760);
    }
  });

  it("escapes every piece of text", () => {
    const b = structuredClone(building("studio"));
    b.name = `Tom & "Jerry's" <house>`;
    b.floors[0]!.name = `<1F> & more`;
    b.floors[0]!.rooms[0]!.name = `Bed<room> & "bath" \u0001'x'`;
    b.floors[0]!.rooms[0]!.id = `id"<&>`;
    const svg = buildBlueprintSvg(b, 0, EN);
    expect(svg).toContain("Tom &amp; &quot;Jerry&apos;s&quot; &lt;house&gt;");
    expect(svg).toContain("Bed&lt;room&gt; &amp; &quot;bath&quot; &apos;x&apos;");
    expect(svg).toContain("&lt;1F&gt; &amp; more");
    expect(svg).not.toContain("<house>");
    expect(svg).not.toContain("<room>");
    expect(svg).not.toContain("\u0001");
    expect(balanced(svg)).toBe(true);
    const doc = parse(svg);
    expect(doc.querySelector("title")?.textContent).toContain(`Tom & "Jerry's" <house>`);
    expect(escapeXml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&apos;");
  });

  it.each(LOCALES)("prints the %s sheet in that language", (locale) => {
    const t = MESSAGES[locale];
    const b = building("two_bedroom");
    const svg = buildBlueprintSvg(b, 0, blueprintLabels(t));
    expect(balanced(svg)).toBe(true);
    expect(svg).toContain(escapeXml(t.modelNames.buildings["Two-Bedroom Home"] ?? "Two-Bedroom Home"));
    for (const r of b.floors[0]!.rooms) expect(svg).toContain(escapeXml(t.modelNames.rooms[r.name] ?? r.name));
    for (const k of ["sheetTitle", "floor", "plot", "rooms", "area", "scale", "note"] as const) {
      expect(t.blueprint[k].length, `${locale}.blueprint.${k}`).toBeGreaterThan(0);
      expect(svg).toContain(escapeXml(t.blueprint[k]));
    }
    if (locale !== "en") expect(t.blueprint.sheetTitle).not.toBe(MESSAGES.en.blueprint.sheetTitle);
  });
});

describe("scale bar", () => {
  it("picks a round length no longer than a third of the plot", () => {
    expect(scaleBarLength(16)).toBe(5);
    expect(scaleBarLength(14)).toBe(2);
    expect(scaleBarLength(10)).toBe(2);
    expect(scaleBarLength(30)).toBe(10);
    expect(scaleBarLength(2)).toBe(1);
    expect(scaleBarLength(400)).toBe(100);
  });
  it("is drawn to scale with 0, half and full labels", () => {
    const doc = parse(buildBlueprintSvg(building("cafe"), 0, EN)); // 16 x 12 m: 46.67 px per metre, 5 m bar
    const bar = doc.querySelector("#scale-bar")!;
    expect(bar.getAttribute("data-metres")).toBe("5");
    const widths = Array.from(bar.querySelectorAll("rect")).map((r) => Number(r.getAttribute("width")));
    expect(widths[0]! + widths[1]!).toBeCloseTo((560 / 12) * 5, 1);
    expect(Array.from(bar.querySelectorAll("text")).map((x) => x.textContent)).toEqual(["Scale", "0", "2.5", "5 m"]);
  });
});

describe("buildBlueprintPayload", () => {
  it("is an .svg download named after the building and floor", () => {
    const cafe = building("cafe");
    const p = buildBlueprintPayload(cafe, 1, EN);
    expect(p.mimeType).toBe("image/svg+xml;charset=utf-8");
    expect(p.mimeType).toBe(BLUEPRINT_MIME);
    expect(p.filename).toMatch(/^[a-z0-9-]+-f2-blueprint\.svg$/);
    expect(p.content).toBe(buildBlueprintSvg(cafe, 1, EN));
  });
  it("falls back to a safe file name", () => {
    const b = structuredClone(building("blank"));
    b.name = "咖啡馆";
    expect(buildBlueprintPayload(b, 0, EN).filename).toMatch(/^[a-z0-9-]+-f1-blueprint\.svg$/);
  });
});
