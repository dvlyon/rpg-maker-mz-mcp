import { z } from "zod";
import { MzError } from "../core/errors.js";
import { blankPage, type EventPage } from "../schemas/map.js";
import type { Json } from "../utils/objects.js";
import { compileList } from "./compiler.js";
import { decompile } from "./decompiler.js";
import * as f from "./fields.js";
import { decodeRoute, encodeRoute, routeFields } from "./routes.js";

const triggers = f.names({ action_button: 0, player_touch: 1, event_touch: 2, autorun: 3, parallel: 4 });
const priorities = f.names({ below_characters: 0, same_as_characters: 1, above_characters: 2 });
const moveTypes = f.names({ fixed: 0, random: 1, approach: 2, custom: 3 });

export const commandInput = z.array(z.looseObject({ type: z.string() }));

const conditions = z.strictObject({
  switch1: f.id.nullable(),
  switch2: f.id.nullable(),
  variable: z.strictObject({ id: f.id, at_least: f.int }).nullable(),
  self_switch: z.enum(["A", "B", "C", "D"]).nullable(),
  item: f.id.nullable(),
  actor: f.id.nullable(),
}).partial();

/** One event page as agents write it. Omitted fields keep their current (or default) value. */
export const pageInput = z.strictObject({
  conditions: conditions.describe("All listed conditions must hold for the page to be active. null removes a condition."),
  image: z.strictObject({
    character_name: z.string().describe("File in img/characters without extension; empty for none"),
    character_index: f.int.min(0).max(7),
    direction: f.facing.schema,
    pattern: f.int.min(0).max(2),
    tile_id: f.nonNegative.describe("Use a tileset tile as the image instead of a character"),
  }).partial(),
  trigger: triggers.schema,
  priority: priorities.schema,
  movement: z.strictObject({
    type: moveTypes.schema,
    speed: f.int.min(1).max(6),
    frequency: f.int.min(1).max(5),
    route: z.strictObject({ ...routeFields, repeat: z.boolean().default(true) }).describe("Used when type is custom"),
  }).partial(),
  walking_animation: z.boolean(),
  stepping_animation: z.boolean(),
  direction_fix: z.boolean(),
  through: z.boolean(),
  commands: commandInput.describe("High-level commands; replaces the page's whole command list"),
}).partial();
export type PageInput = z.output<typeof pageInput>;

function definedOnly(fields: Json): Json {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

/** Apply a page input to an existing page, or to a blank one, keeping unknown fields. */
export function encodePage(input: PageInput, existing: EventPage | undefined, path: string): EventPage {
  const page = structuredClone(existing ?? blankPage());
  const c = input.conditions ?? {};
  const condition = (key: string, valid: string, value: unknown): Json =>
    value === undefined ? {} : value === null ? { [valid]: false } : { [valid]: true, [key]: value };
  Object.assign(page.conditions, {
    ...condition("switch1Id", "switch1Valid", c.switch1),
    ...condition("switch2Id", "switch2Valid", c.switch2),
    ...condition("variableId", "variableValid", c.variable && c.variable.id),
    ...(c.variable ? { variableValue: c.variable.at_least } : {}),
    ...condition("selfSwitchCh", "selfSwitchValid", c.self_switch),
    ...condition("itemId", "itemValid", c.item),
    ...condition("actorId", "actorValid", c.actor),
  });
  const image = input.image ?? {};
  Object.assign(page.image, definedOnly({
    characterName: image.character_name,
    characterIndex: image.character_index,
    direction: image.direction && f.facing.encode(image.direction),
    pattern: image.pattern,
    tileId: image.tile_id,
  }));
  const movement = input.movement ?? {};
  Object.assign(page, definedOnly({
    trigger: input.trigger && triggers.encode(input.trigger),
    priorityType: input.priority && priorities.encode(input.priority),
    moveType: movement.type && moveTypes.encode(movement.type),
    moveSpeed: movement.speed,
    moveFrequency: movement.frequency,
    moveRoute: movement.route && encodeRoute(movement.route),
    walkAnime: input.walking_animation,
    stepAnime: input.stepping_animation,
    directionFix: input.direction_fix,
    through: input.through,
    list: input.commands && compileList(input.commands, `${path}.commands`),
  }));
  return page;
}

/** The readable form of a page. Has the same shape as the input, plus any decoding warnings. */
export function decodePage(page: EventPage): Json {
  const { conditions: c, image } = page;
  const { commands, warnings } = decompile(page.list);
  return {
    conditions: {
      ...(c.switch1Valid ? { switch1: c.switch1Id } : {}),
      ...(c.switch2Valid ? { switch2: c.switch2Id } : {}),
      ...(c.variableValid ? { variable: { id: c.variableId, at_least: c.variableValue } } : {}),
      ...(c.selfSwitchValid ? { self_switch: c.selfSwitchCh } : {}),
      ...(c.itemValid ? { item: c.itemId } : {}),
      ...(c.actorValid ? { actor: c.actorId } : {}),
    },
    image: {
      character_name: image.characterName, character_index: image.characterIndex,
      direction: f.facing.decode(image.direction), pattern: image.pattern, tile_id: image.tileId,
    },
    trigger: triggers.decode(page.trigger),
    priority: priorities.decode(page.priorityType),
    movement: {
      type: moveTypes.decode(page.moveType), speed: page.moveSpeed, frequency: page.moveFrequency,
      ...(page.moveType === 3 ? { route: decodeRoute(page.moveRoute) } : {}),
    },
    walking_animation: page.walkAnime,
    stepping_animation: page.stepAnime,
    direction_fix: page.directionFix,
    through: page.through,
    commands,
    ...(warnings ? { warnings } : {}),
  };
}

export function requirePage<T>(pages: readonly T[], page: number, owner: string): T {
  const found = pages[page - 1];
  if (found === undefined) {
    throw new MzError("PAGE_NOT_FOUND", `${owner} has ${pages.length} page(s); page ${page} does not exist.`, "Pages are numbered from 1, as in the editor.");
  }
  return found;
}
