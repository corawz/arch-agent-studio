# Maquette furniture and props

Source: [Poly Haven](https://polyhaven.com) models, CC0 1.0 (public domain, no attribution required):
metal_office_desk, SchoolChair_01, dining_table, Sofa_01, coffee_table_round_01, potted_plant_04,
hanging_picture_frame_01.

Converted from the 1k glTF downloads keeping POSITION / NORMAL / TEXCOORD_0 / indices and only the base-colour
texture, downscaled to 256 px and embedded (normal / roughness maps and glass panes dropped). They are
lazy-loaded by `SceneView` and replace the box furniture once ready.
