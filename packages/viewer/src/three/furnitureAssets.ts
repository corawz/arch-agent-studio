// Lazy-loaded chunk: URLs of the maquette assets (all CC0): Poly Haven furniture/props + wall/floor textures,
// Kenney Mini Characters scale figures.
import desk from "../assets/maquette-furniture/metal_office_desk.glb?url";
import chair from "../assets/maquette-furniture/SchoolChair_01.glb?url";
import table from "../assets/maquette-furniture/dining_table.glb?url";
import sofa from "../assets/maquette-furniture/Sofa_01.glb?url";
import coffee from "../assets/maquette-furniture/coffee_table_round_01.glb?url";
import plant from "../assets/maquette-furniture/potted_plant_04.glb?url";
import frame from "../assets/maquette-furniture/hanging_picture_frame_01.glb?url";

export const FURNITURE_URLS = { desk, chair, table, sofa, coffee, plant, frame } as const;
export type FurnitureName = keyof typeof FURNITURE_URLS;

import plaster from "../assets/maquette-surfaces/painted_plaster.jpg?url";
import plasterNormal from "../assets/maquette-surfaces/painted_plaster_normal.jpg?url";
import parquet from "../assets/maquette-surfaces/rectangular_parquet.jpg?url";
import stoneTiles from "../assets/maquette-surfaces/interior_tiles.jpg?url";
import smallTiles from "../assets/maquette-surfaces/brown_floor_tiles.jpg?url";
import lawn from "../assets/maquette-surfaces/lawn_grass.jpg?url";
import plaza from "../assets/maquette-surfaces/plaza_cobblestone.jpg?url";
import stoneBase from "../assets/maquette-surfaces/base_sandstone.jpg?url";
import roofTiles from "../assets/maquette-surfaces/roof_tiles.jpg?url";
import roofNormal from "../assets/maquette-surfaces/roof_tiles_normal.jpg?url";
import deck from "../assets/maquette-surfaces/wood_floor_deck.jpg?url";
import gravel from "../assets/maquette-surfaces/gravel_strip.jpg?url";
import quoin from "../assets/maquette-surfaces/quoin_stone.jpg?url";

/** Wall / floor diffuse textures (Poly Haven, CC0). See ../assets/maquette-surfaces/README.md */
export const SURFACE_URLS = { plaster, parquet, stoneTiles, smallTiles, lawn, plaza, stoneBase, roofTiles, roofNormal, plasterNormal, deck, gravel, quoin } as const;
export type SurfaceName = keyof typeof SURFACE_URLS;

import figFA from "../assets/maquette-figures/female-a.glb?url";
import figFB from "../assets/maquette-figures/female-b.glb?url";
import figFD from "../assets/maquette-figures/female-d.glb?url";
import figMA from "../assets/maquette-figures/male-a.glb?url";
import figMC from "../assets/maquette-figures/male-c.glb?url";
import figME from "../assets/maquette-figures/male-e.glb?url";

/** Scale figures (Kenney Mini Characters, CC0), baked to a standing pose. See ../assets/maquette-figures/README.md */
export const FIGURE_URLS = [figFA, figMC, figFD, figME, figFB, figMA] as const;

import flRA from "../assets/maquette-plants/flower-red-a.glb?url";
import flRB from "../assets/maquette-plants/flower-red-b.glb?url";
import flRC from "../assets/maquette-plants/flower-red-c.glb?url";
import flPA from "../assets/maquette-plants/flower-purple-a.glb?url";
import flPB from "../assets/maquette-plants/flower-purple-b.glb?url";
import flPC from "../assets/maquette-plants/flower-purple-c.glb?url";
import flYA from "../assets/maquette-plants/flower-yellow-a.glb?url";
import flYB from "../assets/maquette-plants/flower-yellow-b.glb?url";
import flYC from "../assets/maquette-plants/flower-yellow-c.glb?url";
import bushD from "../assets/maquette-plants/bush-detailed.glb?url";
import bushM from "../assets/maquette-plants/bush.glb?url";
import bushL from "../assets/maquette-plants/bush-large.glb?url";

/** Façade-bed plants (Kenney Nature Kit 2.1, CC0). See ../assets/maquette-plants/README.md */
export const FLOWER_URLS = [flRA, flPB, flYC, flPA, flYB, flRC, flYA, flRB, flPC] as const;
export const BUSH_URLS = [bushD, bushM, bushL] as const;

import terraceSet from "../assets/maquette-terrace/outdoor_table_chair_set_01.glb?url";
import planterBox from "../assets/maquette-terrace/planter_box_01.glb?url";

/** Terrace / balcony furniture (Poly Haven, CC0). See ../assets/maquette-terrace/README.md */
export const TERRACE_URLS = { set: terraceSet, planter: planterBox } as const;
export type TerraceName = keyof typeof TERRACE_URLS;
