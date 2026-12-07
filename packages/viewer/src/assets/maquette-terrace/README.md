# Terrace / balcony furniture

Source: [Poly Haven](https://polyhaven.com) models, CC0 1.0 (public domain, no attribution required):
outdoor_table_chair_set_01 (table + two chairs, real-world metres), planter_box_01.

Converted from the 1k glTF downloads keeping POSITION / NORMAL / TEXCOORD_0 / indices and only the base-colour
texture, downscaled to 256 px and embedded (normal / roughness maps dropped). Lazy-loaded by `SceneView` with the
other maquette assets and placed by `addTerraces`.

Round 12: every courtyard notch is decked over whole on every storey (timber deck on the ground-floor courtyard
paving, a slab plus deck on each storey above), so each floor plan reads as a complete square and all terraces are
identical: glass balustrade on the yard edges not fronted by rooms, table set in the middle, planter in the outer
corner. Once the set is loaded the courtyard's dwarf walls, tree and bench are no longer drawn.

When a terrace is skipped or bare:
- the table set failed to load: no terrace at all, the courtyard keeps its walls, tree and box bench;
- the yard is narrower than 0.8 m: no terrace;
- an upper storey (or one between it and the yard) builds a room over the notch, or has its own yard there;
- no furniture when the yard is under 1.6 m wide or under 2.0 m long; no planter unless the yard has an outer
  corner (two open sides) and is long enough to clear the set.
