import { z } from "zod";
import { MzError } from "../core/errors.js";
import { mapPath, type Project } from "../core/project.js";
import { ProjectIndex } from "../core/project-index.js";
import { mapRefs } from "../core/references.js";
import { isAutotile, MAX_TILE_ID, refreshAutotiles, tileIndex, tileSheet } from "../core/tiles.js";
import { audioFields } from "../events/fields.js";
import { blankMap, type MapInfo, type MzMap } from "../schemas/map.js";
import type { Json } from "../utils/objects.js";
import { allowMissingAssets, idInput, requireInside } from "./shared.js";
import { defineTool } from "./tool.js";

const MAX_MAPS = 999;
const MAX_REGION_CELLS = 2500;
const SHADOW_LAYER = 4;
const REGION_LAYER = 5;
const coordinate = z.number().int().min(0).max(255);
const side = z.number().int().min(1).max(256);
const layerInput = z.number().int().min(0).max(5).describe("0-3 tile layers from bottom to top, 4 shadows (0-15), 5 region ids (0-255)");

const mapSettings = {
  display_name: z.string().describe("Name shown to the player on entering"),
  tileset_id: idInput,
  bgm: z.strictObject(audioFields).nullable().describe("Music that starts on entering; null for none"),
  bgs: z.strictObject(audioFields).nullable(),
  encounters: z.array(z.strictObject({
    troop_id: idInput, weight: z.number().int().min(1).default(5),
    region_ids: z.array(z.number().int().min(1).max(255)).default([]).describe("Limit to these regions; empty for the whole map"),
  })),
  encounter_steps: z.number().int().min(1).describe("Average steps between random battles"),
  disable_dashing: z.boolean(),
  note: z.string(),
};
const settingsInput = z.strictObject(mapSettings).partial();

function applySettings(map: MzMap, s: z.output<typeof settingsInput>): MzMap {
  const audio = (value: z.output<typeof settingsInput>["bgm"], key: "bgm" | "bgs", flag: string): Json =>
    value === undefined ? {} : value === null ? { [flag]: false, [key]: { ...map[key], name: "" } } : { [flag]: true, [key]: { ...map[key], ...value } };
  return {
    ...map,
    ...(s.display_name === undefined ? {} : { displayName: s.display_name }),
    ...(s.tileset_id === undefined ? {} : { tilesetId: s.tileset_id }),
    ...audio(s.bgm, "bgm", "autoplayBgm"),
    ...audio(s.bgs, "bgs", "autoplayBgs"),
    ...(s.encounters ? { encounterList: s.encounters.map((e) => ({ regionSet: e.region_ids, troopId: e.troop_id, weight: e.weight })) } : {}),
    ...(s.encounter_steps === undefined ? {} : { encounterStep: s.encounter_steps }),
    ...(s.disable_dashing === undefined ? {} : { disableDashing: s.disable_dashing }),
    ...(s.note === undefined ? {} : { note: s.note }),
  };
}

/** Lowest id that is neither registered nor still on disk as a leftover file. */
async function freeMapId(project: Project, infos: readonly (MapInfo | null)[]): Promise<number> {
  for (let id = 1; id <= MAX_MAPS; id++) {
    if (!infos[id] && (await project.readText(mapPath(id))) === undefined) return id;
  }
  throw new MzError("TOO_MANY_MAPS", `RPG Maker MZ supports at most ${MAX_MAPS} maps.`);
}

function requireParent(infos: readonly (MapInfo | null)[], parentId: number, mapId?: number): void {
  if (parentId === 0) return;
  for (let id = parentId, steps = 0; id > 0 && steps <= infos.length; steps++) {
    const parent = infos[id];
    if (!parent) throw new MzError("MAP_NOT_FOUND", `Parent map ${id} does not exist.`, "Use 0 for the top level, or an id from list_maps.");
    if (id === mapId) throw new MzError("INVALID_PARENT", `Map ${parentId} is map ${mapId} itself or below it, so it cannot be its parent.`);
    id = parent.parentId;
  }
}

/** Warn about tiles whose image is missing from the tileset, since they would be invisible. */
async function tileWarnings(project: Project, map: MzMap, tileIds: Iterable<number>): Promise<string[]> {
  const tileset = (await project.readDatabase("Tilesets"))[map.tilesetId];
  const names = tileset?.["tilesetNames"];
  if (!Array.isArray(names)) return [];
  const warnings = new Set<string>();
  for (const id of tileIds) {
    if (id === 0) continue;
    const sheet = tileSheet(id);
    if (!sheet) warnings.add(`Tile ${id} is not part of any tileset sheet.`);
    else if (!names[sheet.index]) warnings.add(`Tile ${id} is on sheet ${sheet.name}, which has no image in tileset ${map.tilesetId} "${tileset?.name}".`);
  }
  return [...warnings];
}

export const mapTools = [
  defineTool({
    name: "list_maps",
    title: "List maps",
    description: "List all maps in editor order with their id, name, parent and depth in the map tree.",
    input: z.strictObject({}),
    effect: "read",
    run: async (_args, { project }) => {
      const infos = (await project.readMapInfos()).filter((info): info is MapInfo => info !== null);
      const byId = new Map(infos.map((info) => [info.id, info]));
      const depth = (info: MapInfo): number => {
        let level = 0;
        for (let parent = byId.get(info.parentId); parent && level < infos.length; parent = byId.get(parent.parentId)) level++;
        return level;
      };
      return { total: infos.length, maps: infos.sort((a, b) => a.order - b.order).map((info) => ({ id: info.id, name: info.name, parent_id: info.parentId, depth: depth(info) })) };
    },
  }),
  defineTool({
    name: "get_map_summary",
    title: "Map overview",
    description: "Get a map's size, tileset, music, encounters and a list of its events (id, name, position, pages), without tile data.",
    input: z.strictObject({ map_id: idInput }),
    effect: "read",
    run: async ({ map_id }, { project }) => {
      const info = (await project.readMapInfos())[map_id];
      const map = await project.readMap(map_id);
      const tileset = (await project.readDatabase("Tilesets"))[map.tilesetId];
      return {
        id: map_id, name: info?.name, display_name: map.displayName, parent_id: info?.parentId,
        width: map.width, height: map.height, tileset: { id: map.tilesetId, name: tileset?.name },
        bgm: map.autoplayBgm ? map.bgm : null, bgs: map.autoplayBgs ? map.bgs : null,
        encounters: map.encounterList.map((e) => ({ troop_id: e.troopId, weight: e.weight, region_ids: e.regionSet })),
        encounter_steps: map.encounterStep,
        ...(map.note ? { note: map.note } : {}),
        events: map.events.filter((event) => event !== null).map(({ id, name, x, y, pages }) => ({ id, name, x, y, pages: pages.length })),
      };
    },
  }),
  defineTool({
    name: "get_map_tiles",
    title: "Read map tiles",
    description: `Read the tile ids of a rectangle on one layer, as rows from top to bottom. At most ${MAX_REGION_CELLS} tiles per call.`,
    input: z.strictObject({ map_id: idInput, layer: layerInput, x: coordinate.default(0), y: coordinate.default(0), width: side, height: side }),
    effect: "read",
    run: async ({ map_id, layer, x, y, width, height }, { project }) => {
      if (width * height > MAX_REGION_CELLS) {
        throw new MzError("REGION_TOO_LARGE", `${width}x${height} is ${width * height} tiles; the limit is ${MAX_REGION_CELLS}.`, "Read the map in smaller rectangles.");
      }
      const map = await project.readMap(map_id);
      requireInside(map, x, y, width, height);
      const rows = Array.from({ length: height }, (_, row) => {
        const start = tileIndex(map, x, y + row, layer);
        return map.data.slice(start, start + width);
      });
      return { map_id, layer, x, y, rows };
    },
  }),
  defineTool({
    name: "create_map",
    title: "Create a map",
    description: "Create a map file and register it in the map tree. Returns the new map id. The map is empty unless fill_tile_id is given.",
    input: z.strictObject({
      name: z.string().min(1).describe("Name in the editor's map tree"),
      width: side.default(17),
      height: side.default(13),
      parent_id: z.number().int().min(0).default(0).describe("Map to nest under; 0 for the top level"),
      fill_tile_id: z.number().int().min(0).max(MAX_TILE_ID).default(0).describe("Fill layer 0 with this tile"),
      ...settingsInput.shape,
      tileset_id: idInput,
      allow_missing_assets: allowMissingAssets,
    }),
    effect: "write",
    run: async ({ name, width, height, parent_id, fill_tile_id, allow_missing_assets, ...settings }, { project }) => {
      const infos = await project.readMapInfos();
      requireParent(infos, parent_id);
      const mapId = await freeMapId(project, infos);
      const map = applySettings(blankMap(width, height, settings.tileset_id), settings);
      map.data.fill(fill_tile_id, 0, width * height);
      if (isAutotile(fill_tile_id)) refreshAutotiles(map, { layer: 0, x: 0, y: 0, width, height });

      const index = await ProjectIndex.load(project);
      const tolerated = await index.assertNoNewProblems(mapRefs(map), [], { allowMissingAssets: allow_missing_assets, mapId });
      const warnings = [...tolerated.map(({ message }) => message), ...(await tileWarnings(project, map, [fill_tile_id]))];

      const nextInfos = infos.length === 0 ? [null] : [...infos];
      for (let i = nextInfos.length; i < mapId; i++) nextInfos[i] = null;
      const order = Math.max(0, ...infos.map((info) => info?.order ?? 0)) + 1;
      nextInfos[mapId] = { id: mapId, expanded: false, name, order, parentId: parent_id, scrollX: 0, scrollY: 0 };
      const result = await project.commit(`create map ${mapId}`, [
        { path: mapPath(mapId), json: map },
        { path: "data/MapInfos.json", json: nextInfos },
      ]);
      return { map_id: mapId, name, width, height, ...(warnings.length > 0 ? { warnings } : {}), ...result };
    },
  }),
  defineTool({
    name: "update_map_settings",
    title: "Change map settings",
    description: "Change a map's name, parent, tileset, music, encounters or note. Omitted settings keep their value. Use paint_tiles for tiles and upsert_event for events.",
    input: z.strictObject({
      map_id: idInput,
      name: z.string().min(1).optional(),
      parent_id: z.number().int().min(0).optional(),
      ...settingsInput.shape,
      allow_missing_assets: allowMissingAssets,
    }),
    effect: "destructive",
    idempotent: true,
    run: async ({ map_id, name, parent_id, allow_missing_assets, ...settings }, { project }) => {
      const infos = await project.readMapInfos();
      const map = await project.readMap(map_id);
      if (parent_id !== undefined) requireParent(infos, parent_id, map_id);
      const next = applySettings(map, settings);
      const index = await ProjectIndex.load(project);
      const tolerated = await index.assertNoNewProblems(mapRefs(next), mapRefs(map), { allowMissingAssets: allow_missing_assets, mapId: map_id });
      const nextInfos = infos.map((info) =>
        info?.id === map_id ? { ...info, name: name ?? info.name, parentId: parent_id ?? info.parentId } : info);
      const result = await project.commit(`update map ${map_id}`, [
        { path: mapPath(map_id), json: next },
        { path: "data/MapInfos.json", json: nextInfos },
      ]);
      return { map_id, ...(tolerated.length > 0 ? { warnings: tolerated.map(({ message }) => message) } : {}), ...result };
    },
  }),
  defineTool({
    name: "paint_tiles",
    title: "Paint tiles",
    description:
      "Set tiles on a map. Each operation fills a rectangle (1x1 by default) on one layer; operations run in order and are saved together. Tile ids: B 1-255, C 256-511, D 512-767, E 768-1023, A5 1536-1663, and autotiles from 2048 (A1), 2816 (A2), 4352 (A3), 5888 (A4) in steps of 48 per kind. 0 erases.",
    input: z.strictObject({
      map_id: idInput,
      operations: z.array(z.strictObject({
        layer: layerInput,
        tile_id: z.number().int().min(0).max(MAX_TILE_ID),
        x: coordinate, y: coordinate, width: side.default(1), height: side.default(1),
      })).min(1).max(1000),
      auto_borders: z.boolean().default(true).describe("Pick autotile shapes so borders join their neighbours, as the editor does. false stores tile ids exactly as given."),
    }),
    effect: "destructive",
    idempotent: true,
    run: async ({ map_id, operations, auto_borders }, { project }) => {
      const source = await project.readMap(map_id);
      const map = { ...source, data: [...source.data] };
      const tileIds = new Set<number>();
      operations.forEach(({ layer, tile_id, x, y, width, height }, i) => {
        const limit = layer === SHADOW_LAYER ? 15 : layer === REGION_LAYER ? 255 : MAX_TILE_ID;
        if (tile_id > limit) {
          throw new MzError("INVALID_TILE", `operations[${i}]: layer ${layer} accepts values 0-${limit}, got ${tile_id}.`, "Layer 4 holds shadow bits and layer 5 holds region ids; tiles go on layers 0-3.");
        }
        requireInside(map, x, y, width, height);
        for (let row = y; row < y + height; row++) {
          const start = tileIndex(map, x, row, layer);
          map.data.fill(tile_id, start, start + width);
        }
        if (layer < SHADOW_LAYER) {
          tileIds.add(tile_id);
          if (auto_borders) refreshAutotiles(map, { layer, x, y, width, height });
        }
      });
      const warnings = await tileWarnings(project, map, tileIds);
      const changed = map.data.reduce((count, tile, i) => count + Number(tile !== source.data[i]), 0);
      const result = await project.commit(`paint map ${map_id}`, [{ path: mapPath(map_id), json: map }]);
      return { map_id, tiles_changed: changed, ...(warnings.length > 0 ? { warnings } : {}), ...result };
    },
  }),
];

