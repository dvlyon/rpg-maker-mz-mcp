import { z } from "zod";
import type { Json } from "../utils/objects.js";
import { audioSchema, id, int, rawCommandSchema, recordArray } from "./common.js";

/** Tile layers 0–3, then shadow bits, then region IDs. */
export const MAP_LAYERS = 6;

export const eventPageSchema = z.looseObject({
  conditions: z.looseObject({
    actorId: int, actorValid: z.boolean(),
    itemId: int, itemValid: z.boolean(),
    selfSwitchCh: z.enum(["A", "B", "C", "D"]), selfSwitchValid: z.boolean(),
    switch1Id: int, switch1Valid: z.boolean(),
    switch2Id: int, switch2Valid: z.boolean(),
    variableId: int, variableValid: z.boolean(), variableValue: z.number(),
  }),
  directionFix: z.boolean(),
  image: z.looseObject({
    characterIndex: int.min(0), characterName: z.string(), direction: int, pattern: int, tileId: int.min(0),
  }),
  list: z.array(rawCommandSchema),
  moveFrequency: int,
  moveRoute: z.looseObject({
    list: z.array(z.looseObject({ code: int })), repeat: z.boolean(), skippable: z.boolean(), wait: z.boolean(),
  }),
  moveSpeed: int,
  moveType: int.min(0).max(3),
  priorityType: int.min(0).max(2),
  stepAnime: z.boolean(),
  through: z.boolean(),
  trigger: int.min(0).max(4),
  walkAnime: z.boolean(),
});
export type EventPage = z.infer<typeof eventPageSchema>;

export const mapEventSchema = z.looseObject({
  id, name: z.string(), note: z.string(), x: int, y: int,
  pages: z.array(eventPageSchema).min(1, "An event needs at least one page"),
});
export type MapEvent = z.infer<typeof mapEventSchema>;

export const mapSchema = z
  .looseObject({
    autoplayBgm: z.boolean(), autoplayBgs: z.boolean(),
    battleback1Name: z.string(), battleback2Name: z.string(),
    bgm: audioSchema, bgs: audioSchema,
    disableDashing: z.boolean(), displayName: z.string(),
    encounterList: z.array(z.looseObject({ regionSet: z.array(int), troopId: id, weight: int })),
    encounterStep: int, note: z.string(),
    parallaxLoopX: z.boolean(), parallaxLoopY: z.boolean(), parallaxName: z.string(),
    parallaxShow: z.boolean(), parallaxSx: z.number(), parallaxSy: z.number(),
    scrollType: int.min(0).max(3), specifyBattleback: z.boolean(), tilesetId: id,
    width: int.min(1).max(256), height: int.min(1).max(256),
    data: z.array(int.min(0)),
    events: recordArray(mapEventSchema),
  })
  .superRefine((map, ctx) => {
    const expected = map.width * map.height * MAP_LAYERS;
    if (map.data.length !== expected) {
      ctx.addIssue({
        code: "custom", path: ["data"],
        message: `data has ${map.data.length} entries but ${map.width}x${map.height}x${MAP_LAYERS} = ${expected} are required`,
      });
    }
  });
export type MzMap = z.infer<typeof mapSchema>;

export const mapInfoSchema = z.looseObject({
  id, name: z.string(), order: int, parentId: int.min(0),
  expanded: z.boolean().optional(), scrollX: z.number().optional(), scrollY: z.number().optional(),
});
export type MapInfo = z.infer<typeof mapInfoSchema>;
export const mapInfosSchema = recordArray(mapInfoSchema);

export function blankMap(width: number, height: number, tilesetId: number): MzMap {
  const silence = () => ({ name: "", pan: 0, pitch: 100, volume: 90 });
  return {
    autoplayBgm: false, autoplayBgs: false, battleback1Name: "", battleback2Name: "", bgm: silence(), bgs: silence(),
    disableDashing: false, displayName: "", encounterList: [], encounterStep: 30, height, note: "",
    parallaxLoopX: false, parallaxLoopY: false, parallaxName: "", parallaxShow: true, parallaxSx: 0, parallaxSy: 0,
    scrollType: 0, specifyBattleback: false, tilesetId, width,
    data: new Array<number>(width * height * MAP_LAYERS).fill(0),
    events: [null],
  };
}

export function blankPage(): EventPage {
  const page: Json = {
    conditions: {
      actorId: 1, actorValid: false, itemId: 1, itemValid: false, selfSwitchCh: "A", selfSwitchValid: false,
      switch1Id: 1, switch1Valid: false, switch2Id: 1, switch2Valid: false, variableId: 1, variableValid: false, variableValue: 0,
    },
    directionFix: false,
    image: { characterIndex: 0, characterName: "", direction: 2, pattern: 1, tileId: 0 },
    list: [{ code: 0, indent: 0, parameters: [] }],
    moveFrequency: 3,
    moveRoute: { list: [{ code: 0, parameters: [] }], repeat: true, skippable: false, wait: false },
    moveSpeed: 3, moveType: 0, priorityType: 0, stepAnime: false, through: false, trigger: 0, walkAnime: true,
  };
  return page as EventPage;
}
