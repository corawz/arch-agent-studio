# Maquette bed plants

Source: Kenney "Nature Kit" 2.1 (www.kenney.nl), CC0 1.0, see `LICENSE-kenney.txt`
(downloaded from the OpenGameArt mirror, `Nature Kit (2.1).zip`, since kenney.nl blocks scripted downloads).

Unmodified GLBs (vertex-colour materials only, no textures), renamed:

| file | original |
|---|---|
| flower-{red,purple,yellow}-{a,b,c}.glb | flower_{red,purple,yellow}{A,B,C}.glb |
| bush-detailed.glb / bush.glb / bush-large.glb | plant_bushDetailed / plant_bush / plant_bushLarge .glb |

Lazy-loaded by `SceneView` (same path as the scale figures) and planted in the façade beds:
one bush per bed spot with a few flowers around it. Until they load, the old procedural clumps show.
