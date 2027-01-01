import { z } from "zod";
import type { Json } from "../utils/objects.js";
import { deepEqual } from "../utils/objects.js";
import { audioSchema, damageSchema, effectSchema, id, int, optionalId, rawCommandSchema, recordArray, traitSchema } from "./common.js";

/** Types an agent may create, change and delete. */
export const EDITABLE_TYPES = [
  "Actors", "Classes", "Skills", "Items", "Weapons", "Armors", "Enemies", "Troops", "States", "CommonEvents",
] as const;
/** Tilesets and Animations can be read (maps and skills refer to them) but not written. */
export const DATABASE_TYPES = [...EDITABLE_TYPES, "Tilesets", "Animations"] as const;
export type EditableType = (typeof EDITABLE_TYPES)[number];
export type DatabaseType = (typeof DATABASE_TYPES)[number];
export type DbRecord = Json & { id: number; name: string };

const params8 = z.array(int).min(8);
const named = { id, name: z.string() };
const noted = { ...named, note: z.string() };

const usable = {
  ...noted,
  animationId: optionalId,
  damage: damageSchema,
  description: z.string(),
  effects: z.array(effectSchema),
  hitType: int.min(0).max(2),
  iconIndex: int.min(0),
  occasion: int.min(0).max(3),
  repeats: int.min(1),
  scope: int.min(0).max(14),
  speed: int,
  successRate: int,
  tpGain: int,
};
const equippable = {
  ...noted,
  description: z.string(),
  etypeId: int.min(1),
  iconIndex: int.min(0),
  params: params8,
  price: int.min(0),
  traits: z.array(traitSchema),
};

export const recordSchemas: Record<DatabaseType, z.ZodType> = {
  Actors: z.looseObject({
    ...noted,
    battlerName: z.string(),
    characterIndex: int.min(0),
    characterName: z.string(),
    classId: id,
    equips: z.array(int.min(0)),
    faceIndex: int.min(0),
    faceName: z.string(),
    initialLevel: int.min(1),
    maxLevel: int.min(1),
    nickname: z.string(),
    profile: z.string(),
    traits: z.array(traitSchema),
  }),
  Classes: z.looseObject({
    ...noted,
    expParams: z.array(z.number()).length(4),
    learnings: z.array(z.looseObject({ level: int.min(1), skillId: id })),
    params: z
      .array(z.array(int).min(100, "Each parameter curve needs 100 values (index = level, index 0 unused)"))
      .min(8, "params needs 8 curves: MHP, MMP, ATK, DEF, MAT, MDF, AGI, LUK"),
    traits: z.array(traitSchema),
  }),
  Skills: z.looseObject({
    ...usable,
    message1: z.string(),
    message2: z.string(),
    mpCost: int.min(0),
    requiredWtypeId1: int.min(0),
    requiredWtypeId2: int.min(0),
    stypeId: int.min(0),
    tpCost: int.min(0),
  }),
  Items: z.looseObject({ ...usable, consumable: z.boolean(), itypeId: int.min(1).max(4), price: int.min(0) }),
  Weapons: z.looseObject({ ...equippable, animationId: optionalId, wtypeId: int.min(0) }),
  Armors: z.looseObject({ ...equippable, atypeId: int.min(0) }),
  Enemies: z.looseObject({
    ...noted,
    actions: z.array(
      z.looseObject({
        conditionParam1: z.number(),
        conditionParam2: z.number(),
        conditionType: int.min(0).max(6),
        rating: int.min(1).max(9),
        skillId: id,
      }),
    ),
    battlerHue: int,
    battlerName: z.string(),
    dropItems: z.array(z.looseObject({ dataId: int, denominator: int.min(1), kind: int.min(0).max(3) })),
    exp: int.min(0),
    gold: int.min(0),
    params: params8,
    traits: z.array(traitSchema),
  }),
  Troops: z.looseObject({
    ...named,
    members: z.array(z.looseObject({ enemyId: id, x: z.number(), y: z.number(), hidden: z.boolean() })),
    pages: z.array(
      z.looseObject({
        conditions: z.looseObject({
          actorHp: z.number(), actorId: int, actorValid: z.boolean(),
          enemyHp: z.number(), enemyIndex: int, enemyValid: z.boolean(),
          switchId: int, switchValid: z.boolean(),
          turnA: int, turnB: int, turnEnding: z.boolean(), turnValid: z.boolean(),
        }),
        list: z.array(rawCommandSchema),
        span: int.min(0).max(2),
      }),
    ),
  }),
  States: z.looseObject({
    ...noted,
    autoRemovalTiming: int.min(0).max(2),
    chanceByDamage: z.number(),
    iconIndex: int.min(0),
    maxTurns: int,
    message1: z.string(),
    message2: z.string(),
    message3: z.string(),
    message4: z.string(),
    minTurns: int,
    motion: int.min(0),
    overlay: int.min(0),
    priority: int,
    removeAtBattleEnd: z.boolean(),
    removeByDamage: z.boolean(),
    removeByRestriction: z.boolean(),
    removeByWalking: z.boolean(),
    restriction: int.min(0).max(4),
    stepsToRemove: int,
    traits: z.array(traitSchema),
  }),
  CommonEvents: z.looseObject({ ...named, list: z.array(rawCommandSchema), switchId: int, trigger: int.min(0).max(2) }),
  Tilesets: z.looseObject({ ...named, flags: z.array(int), mode: int, tilesetNames: z.array(z.string()) }),
  Animations: z.looseObject({ ...named, soundTimings: z.array(z.looseObject({ se: audioSchema.nullable() })).optional() }),
};

export const databaseFileSchemas = Object.fromEntries(
  DATABASE_TYPES.map((type) => [type, recordArray(recordSchemas[type])]),
) as unknown as Record<DatabaseType, z.ZodType>;

const endCommand = () => ({ code: 0, indent: 0, parameters: [] });
const noDamage = () => ({ critical: false, elementId: 0, formula: "0", type: 0, variance: 20 });
const trait = (code: number, dataId: number, value: number) => ({ code, dataId, value });

/** Linear level 1–99 growth, used when a class is created without explicit curves. */
function curve(level1: number, level99: number): number[] {
  return Array.from({ length: 100 }, (_, level) =>
    level === 0 ? level1 : Math.round(level1 + ((level99 - level1) * (level - 1)) / 98),
  );
}

const templates: Record<EditableType, () => Json> = {
  Actors: () => ({
    battlerName: "", characterIndex: 0, characterName: "", classId: 1, equips: [0, 0, 0, 0, 0], faceIndex: 0, faceName: "",
    traits: [], initialLevel: 1, maxLevel: 99, name: "", nickname: "", note: "", profile: "",
  }),
  Classes: () => ({
    expParams: [30, 20, 30, 30],
    traits: [trait(23, 0, 1), trait(22, 0, 0.95), trait(22, 1, 0.05)],
    learnings: [], name: "", note: "",
    params: [
      curve(450, 5500), curve(90, 1500), curve(16, 150), curve(16, 150),
      curve(16, 150), curve(16, 150), curve(32, 250), curve(32, 250),
    ],
  }),
  Skills: () => ({
    animationId: 0, damage: noDamage(), description: "", effects: [], hitType: 0, iconIndex: 0, message1: "", message2: "",
    mpCost: 0, name: "", note: "", occasion: 1, repeats: 1, requiredWtypeId1: 0, requiredWtypeId2: 0, scope: 1, speed: 0,
    stypeId: 1, successRate: 100, tpCost: 0, tpGain: 0, messageType: 1,
  }),
  Items: () => ({
    animationId: 0, consumable: true, damage: noDamage(), description: "", effects: [], hitType: 0, iconIndex: 0, itypeId: 1,
    name: "", note: "", occasion: 0, price: 0, repeats: 1, scope: 7, speed: 0, successRate: 100, tpGain: 0,
  }),
  Weapons: () => ({
    animationId: 0, description: "", etypeId: 1, traits: [trait(31, 1, 0), trait(22, 0, 0)], iconIndex: 0, name: "", note: "",
    params: [0, 0, 0, 0, 0, 0, 0, 0], price: 0, wtypeId: 1,
  }),
  Armors: () => ({
    atypeId: 1, description: "", etypeId: 2, traits: [trait(22, 1, 0)], iconIndex: 0, name: "", note: "",
    params: [0, 0, 0, 0, 0, 0, 0, 0], price: 0,
  }),
  Enemies: () => ({
    actions: [{ conditionParam1: 0, conditionParam2: 0, conditionType: 0, rating: 5, skillId: 1 }],
    battlerHue: 0, battlerName: "",
    dropItems: [1, 2, 3].map(() => ({ dataId: 1, denominator: 1, kind: 0 })),
    exp: 0, traits: [trait(22, 0, 0.95), trait(22, 1, 0.05), trait(31, 1, 0)], gold: 0, name: "", note: "",
    params: [100, 0, 10, 10, 10, 10, 10, 10],
  }),
  Troops: () => ({
    members: [], name: "",
    pages: [
      {
        conditions: {
          actorHp: 50, actorId: 1, actorValid: false, enemyHp: 50, enemyIndex: 0, enemyValid: false,
          switchId: 1, switchValid: false, turnA: 0, turnB: 0, turnEnding: false, turnValid: false,
        },
        list: [endCommand()],
        span: 0,
      },
    ],
  }),
  States: () => ({
    autoRemovalTiming: 0, chanceByDamage: 100, iconIndex: 0, maxTurns: 1, message1: "", message2: "", message3: "", message4: "",
    minTurns: 1, motion: 0, name: "", note: "", overlay: 0, priority: 50, releaseByDamage: false, removeAtBattleEnd: false,
    removeByDamage: false, removeByRestriction: false, removeByWalking: false, restriction: 0, stepsToRemove: 100, traits: [],
    messageType: 1,
  }),
  CommonEvents: () => ({ list: [endCommand()], name: "", switchId: 1, trigger: 0 }),
};

export function blankRecord(type: EditableType, recordId: number): DbRecord {
  return { id: recordId, ...templates[type]() } as DbRecord;
}

export function isEditable(type: DatabaseType): type is EditableType {
  return (EDITABLE_TYPES as readonly string[]).includes(type);
}

/** True for an untouched slot, such as the one left behind by a delete. */
export function isBlankRecord(type: DatabaseType, record: DbRecord): boolean {
  return record.name === "" && isEditable(type) && deepEqual(record, blankRecord(type, record.id));
}
