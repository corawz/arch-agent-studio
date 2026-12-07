# Maquette surfaces (diffuse, plus normal maps for roof and wall plaster)

Source: [Poly Haven](https://polyhaven.com) textures, CC0 1.0 (public domain, no attribution required):
painted_plaster_wall (walls, round 9; was white_plaster_02), rectangular_parquet (work-room floors), interior_tiles (lobby / corridor / utility floors, ~0.6 m diagonal squares), brown_floor_tiles (restroom floors, ~0.2 m squares).
Exterior (round 6): grass_ground → `lawn_grass.jpg` (deck lawn, one tile per 3 m), cobblestone_square → `plaza_cobblestone.jpg`
(entrance forecourts and walks, one tile per 1.1 m), large_sandstone_blocks_01 → `base_sandstone.jpg` (ground-floor base course, one tile per 1.6 m).

Downscaled from the 1k diffuse JPG to 512 px and lifted to the pale maquette key with ffmpeg `eq` (plaster also greyscaled):
plaster `format=gray,eq=contrast=0.25:brightness=0.4`, parquet `eq=contrast=0.75:brightness=0.2:gamma_r=1.08`,
interior_tiles `eq=contrast=0.8:brightness=0.12:saturation=0.6`, brown_floor_tiles `eq=contrast=0.7:brightness=0.28:saturation=0.25`; lawn `hue=h=28:s=1.5,eq=brightness=0.07:gamma=1.15`, plaza `eq=brightness=0.05:gamma=1.1:saturation=0.9`,
sandstone `eq=brightness=0.02:gamma=1.05:saturation=0.85`; all `-map_metadata -1 -q:v 5`.
`SceneView` lazy-loads them and maps them in world space (one tile per N metres), so they never stretch with a wall's size.

Roof (round 8): clay_roof_tiles_02 (Poly Haven, CC0, by Amal Kumar) → `roof_tiles.jpg` (diffuse, 512 px, `format=gray,eq=contrast=0.7:brightness=0.28:gamma=1.2`
so the roof colourway tints it) and `roof_tiles_normal.jpg` (the OpenGL normal map, 512 px, loaded without sRGB). One tile per 4 m, i.e. the
barrel tiles are drawn about 1.6x real size so they still read at model scale; `hipRoofGeometry` gives each face UVs that run down its slope.

Walls (round 9): painted_plaster_wall (Poly Haven, CC0) → `painted_plaster.jpg` (diffuse, 512 px, `format=gray,eq=contrast=0.5:brightness=0.3`)
and `painted_plaster_normal.jpg` (its OpenGL normal map, 512 px, loaded without sRGB, one tile per 2.5 m in world-space UVs like the diffuse).

Terrace deck (round 10): wood_floor_deck (Poly Haven, CC0) → `wood_floor_deck.jpg` (diffuse, 512 px, `eq=saturation=0.6:gamma=1.45:brightness=0.04`
to lift the dark red-brown boards to a light teak). Used on courtyard decks and balcony floors (`addTerraces`).

Round 11: `gravel_strip.jpg` = Poly Haven `gravel_floor_02` diffuse (CC0), 512 px, gamma 1.08 (drip strip along the
ground-floor façade); `quoin_stone.jpg` = Poly Haven `sandstone_cracks` diffuse (CC0), 256 px, desaturated and
lightened to a pale stone (corner quoins).
