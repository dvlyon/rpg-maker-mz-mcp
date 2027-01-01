import { z } from "zod";
import type { Json } from "../utils/objects.js";
import * as f from "./fields.js";
import { decodeRoute, encodeRoute, routeFields } from "./routes.js";
import { FOLLOWERS } from "./structure.js";

type Params = unknown[];

/** A high-level command that maps to one MZ command plus optional continuation lines. */
export interface CommandSpec {
  type: string;
  code: number;
  category: string;
  summary: string;
  schema: z.ZodObject;
  encode(args: Json): Params;
  /** Parameters of each continuation line (the text lines of Show Text, for example). */
  encodeFollowers?(args: Json): Params[];
  /** May return anything for unusual input: the result is re-encoded and compared before it is used. */
  decode(params: Params, followers: Params[]): Json | undefined;
}

export const COMMANDS: CommandSpec[] = [];
let category = "";

function define<S extends z.ZodRawShape>(
  type: string,
  code: number,
  summary: string,
  shape: S,
  encode: (args: z.output<z.ZodObject<S>>) => Params,
  decode: (params: Params, followers: Params[]) => Json | undefined,
  encodeFollowers?: (args: z.output<z.ZodObject<S>>) => Params[],
): void {
  COMMANDS.push({
    type, code, category, summary, schema: z.strictObject(shape),
    encode: encode as CommandSpec["encode"],
    decode,
    ...(encodeFollowers ? { encodeFollowers: encodeFollowers as NonNullable<CommandSpec["encodeFollowers"]> } : {}),
  });
}

const none = {};
const simple = (type: string, code: number, summary: string): void => define(type, code, summary, none, () => [], () => ({}));
const lines = (text: string): Params[] => text.split(/\r?\n/).map((line) => [line]);
const joinLines = (first: Params[], rest: Params[]): string => [...first, ...rest].map(([line]) => line).join("\n");

// ------------------------------------------------------------------------------------------------
category = "Message";

define("show_text", 101,
  "Show a message window. Lines are not wrapped automatically: break with \\n at roughly 50 characters (36 with a face). More than 4 lines continue in further windows. Escape codes such as \\V[n], \\N[n], \\C[n] work.",
  {
    text: z.string(),
    speaker: z.string().default("").describe("Name box text"),
    face_name: z.string().default("").describe("File in img/faces"),
    face_index: f.int.min(0).max(7).default(0),
    background: f.windowBackground.schema.default("window"),
    position: f.windowPosition.schema.default("bottom"),
  },
  (a) => [a.face_name, a.face_index, f.windowBackground.encode(a.background), f.windowPosition.encode(a.position), a.speaker],
  ([face, index, background, position, speaker], text) => ({
    text: joinLines([], text), speaker: speaker ?? "", face_name: face, face_index: index,
    background: f.windowBackground.decode(background), position: f.windowPosition.decode(position),
  }),
  (a) => lines(a.text));

define("input_number", 103, "Let the player enter a number into a variable.",
  { variable_id: f.id, digits: f.int.min(1).max(8) },
  (a) => [a.variable_id, a.digits],
  ([variable_id, digits]) => ({ variable_id, digits }));

const itemTypes = f.names({ regular: 1, key: 2, hidden_a: 3, hidden_b: 4 });
define("select_item", 104, "Let the player pick an item; its id is stored in a variable (0 if cancelled).",
  { variable_id: f.id, item_type: itemTypes.schema.default("key") },
  (a) => [a.variable_id, itemTypes.encode(a.item_type)],
  ([variable_id, type]) => ({ variable_id, item_type: itemTypes.decode(type) }));

define("show_scrolling_text", 105, "Scroll text up the screen.",
  { text: z.string(), speed: f.int.min(1).max(8).default(2), no_fast_forward: z.boolean().default(false) },
  (a) => [a.speed, a.no_fast_forward],
  ([speed, no_fast_forward], text) => ({ text: joinLines([], text), speed, no_fast_forward }),
  (a) => lines(a.text));

// ------------------------------------------------------------------------------------------------
category = "Flow control";

define("comment", 108, "A note for developers; some plugins read these.",
  { text: z.string() },
  (a) => lines(a.text)[0] ?? [""],
  (first, rest) => ({ text: joinLines([first], rest) }),
  (a) => lines(a.text).slice(1));
simple("break_loop", 113, "Leave the innermost loop.");
simple("exit_event", 115, "Stop running this event.");
define("common_event", 117, "Run a common event, then continue.",
  { common_event_id: f.id }, (a) => [a.common_event_id], ([common_event_id]) => ({ common_event_id }));
define("label", 118, "A target for jump_to_label.", { name: z.string() }, (a) => [a.name], ([name]) => ({ name }));
define("jump_to_label", 119, "Jump to a label in the same command list.", { name: z.string() }, (a) => [a.name], ([name]) => ({ name }));
define("wait", 230, "Pause the event (60 frames = 1 second).", { frames: f.int.min(1) }, (a) => [a.frames], ([frames]) => ({ frames }));

// ------------------------------------------------------------------------------------------------
category = "Game progress";

const range = (first: unknown, last: unknown): Json => (first === last ? { id: first } : { id: first, end_id: last });
const endId = f.id.optional().describe("Set to change every id from id to end_id");

define("control_switch", 121, "Turn a switch (or a range of switches) ON or OFF.",
  { id: f.id, end_id: endId, value: z.boolean().describe("true = ON") },
  (a) => [a.id, a.end_id ?? a.id, f.onOff.encode(a.value)],
  ([first, last, value]) => ({ ...range(first, last), value: f.onOff.decode(value) }));

const operations = f.names({ set: 0, add: 1, subtract: 2, multiply: 3, divide: 4, modulo: 5 });
const actorStats = f.names({
  level: 0, exp: 1, hp: 2, mp: 3, max_hp: 4, max_mp: 5, attack: 6, defense: 7, magic_attack: 8, magic_defense: 9,
  agility: 10, luck: 11, tp: 12,
});
const enemyStats = f.names({
  hp: 0, mp: 1, max_hp: 2, max_mp: 3, attack: 4, defense: 5, magic_attack: 6, magic_defense: 7, agility: 8, luck: 9, tp: 10,
});
const characterStats = f.names({ map_x: 0, map_y: 1, direction: 2, screen_x: 3, screen_y: 4 });
const otherData = f.names({
  map_id: 0, party_size: 1, gold: 2, steps: 3, play_time: 4, timer: 5, save_count: 6, battle_count: 7, win_count: 8, escape_count: 9,
});
const lastData = f.names({
  last_used_skill: 0, last_used_item: 1, last_actor_to_act: 2, last_enemy_to_act: 3, last_target_actor: 4, last_target_enemy: 5,
});
const gameData = z.discriminatedUnion("source", [
  z.strictObject({ source: z.enum(["item_count", "weapon_count", "armor_count"]), id: f.id }),
  z.strictObject({ source: z.literal("actor"), id: f.id, stat: actorStats.schema }),
  z.strictObject({ source: z.literal("enemy"), enemy_index: f.int.min(0).max(7), stat: enemyStats.schema }),
  z.strictObject({ source: z.literal("character"), character: f.character, stat: characterStats.schema }),
  z.strictObject({ source: z.literal("party_member"), position: f.int.min(0) }),
  z.strictObject({ source: z.literal("other"), stat: otherData.schema }),
  z.strictObject({ source: z.literal("last_action"), stat: lastData.schema }),
]);
const countSources = ["item_count", "weapon_count", "armor_count"] as const;

function encodeGameData(d: z.output<typeof gameData>): [number, number, number] {
  switch (d.source) {
    case "actor": return [3, d.id, actorStats.encode(d.stat)];
    case "enemy": return [4, d.enemy_index, enemyStats.encode(d.stat)];
    case "character": return [5, f.encodeCharacter(d.character), characterStats.encode(d.stat)];
    case "party_member": return [6, d.position, 0];
    case "other": return [7, otherData.encode(d.stat), 0];
    case "last_action": return [8, lastData.encode(d.stat), 0];
    default: return [countSources.indexOf(d.source), d.id, 0];
  }
}
function decodeGameData(type: unknown, a: unknown, b: unknown): Json | undefined {
  switch (type) {
    case 0: case 1: case 2: return { source: countSources[type], id: a };
    case 3: return { source: "actor", id: a, stat: actorStats.decode(b) };
    case 4: return { source: "enemy", enemy_index: a, stat: enemyStats.decode(b) };
    case 5: return { source: "character", character: f.decodeCharacter(a), stat: characterStats.decode(b) };
    case 6: return { source: "party_member", position: a };
    case 7: return { source: "other", stat: otherData.decode(a) };
    case 8: return { source: "last_action", stat: lastData.decode(a) };
    default: return undefined;
  }
}

define("control_variable", 122, "Change a variable (or a range of variables).",
  {
    id: f.id,
    end_id: endId,
    operation: operations.schema.default("set"),
    value: z
      .union([
        f.int,
        z.strictObject({ variable: f.id }),
        z.strictObject({ random: z.tuple([f.int, f.int]) }),
        z.strictObject({ game_data: gameData }),
        z.strictObject({ script: z.string() }),
      ])
      .describe('A number, {"variable": id}, {"random": [min, max]}, {"game_data": {"source": ...}} or {"script": "JS expression"}'),
  },
  (a) => {
    const head = [a.id, a.end_id ?? a.id, operations.encode(a.operation)];
    const v = a.value;
    if (typeof v === "number") return [...head, 0, v];
    if ("variable" in v) return [...head, 1, v.variable];
    if ("random" in v) return [...head, 2, ...v.random];
    if ("game_data" in v) return [...head, 3, ...encodeGameData(v.game_data)];
    return [...head, 4, v.script];
  },
  ([first, last, operation, type, a, b, c]) => {
    const value = [a, { variable: a }, { random: [a, b] }, { game_data: decodeGameData(a, b, c) }, { script: a }][type as number];
    return { ...range(first, last), operation: operations.decode(operation), value };
  });

define("control_self_switch", 123, "Turn one of this event's own switches ON or OFF.",
  { name: z.enum(["A", "B", "C", "D"]), value: z.boolean() },
  (a) => [a.name, f.onOff.encode(a.value)], ([name, value]) => ({ name, value: f.onOff.decode(value) }));

const timerActions = f.names({ start: 0, stop: 1 });
define("control_timer", 124, "Start or stop the countdown timer.",
  { action: timerActions.schema, seconds: f.int.min(0).default(0) },
  (a) => [timerActions.encode(a.action), a.seconds],
  ([action, seconds]) => ({ action: timerActions.decode(action), seconds }));

// ------------------------------------------------------------------------------------------------
category = "Party and inventory";

define("change_gold", 125, "Give or take money.",
  { operation: f.increaseDecrease.schema.default("increase"), amount: f.amount },
  (a) => [f.increaseDecrease.encode(a.operation), ...f.encodeAmount(a.amount)],
  ([op, type, value]) => ({ operation: f.increaseDecrease.decode(op), amount: f.decodeAmount(type, value) }));

for (const [kind, code] of [["item", 126], ["weapon", 127], ["armor", 128]] as const) {
  for (const [verb, op] of [["give", 0], ["take", 1]] as const) {
    const equipped = kind !== "item" && verb === "take";
    define(`${verb}_${kind}`, code, `${verb === "give" ? "Add" : "Remove"} ${kind === "item" ? "an item" : kind === "weapon" ? "a weapon" : "armor"} ${verb === "give" ? "to" : "from"} the party's inventory.`,
      {
        [`${kind}_id`]: f.id,
        amount: f.amount.default(1),
        ...(equipped ? { include_equipped: z.boolean().default(false) } : {}),
      } as z.ZodRawShape,
      (args) => {
        const a = args as Json;
        const params = [a[`${kind}_id`], op, ...f.encodeAmount(a["amount"] as f.Amount)];
        return kind === "item" ? params : [...params, a["include_equipped"] ?? false];
      },
      ([itemId, operation, type, value, include]) =>
        operation === op
          ? { [`${kind}_id`]: itemId, amount: f.decodeAmount(type, value), ...(equipped ? { include_equipped: include ?? false } : {}) }
          : undefined);
  }
}

define("change_party_member", 129, "Add or remove an actor from the party.",
  { actor_id: f.id, operation: f.addRemove.schema.default("add"), initialize: z.boolean().default(false).describe("Reset the actor when adding") },
  (a) => [a.actor_id, f.addRemove.encode(a.operation), a.initialize],
  ([actor_id, op, initialize]) => ({ actor_id, operation: f.addRemove.decode(op), initialize: Boolean(initialize) }));

// ------------------------------------------------------------------------------------------------
category = "Actors";

const actorAmount = { actor: f.actorTarget, operation: f.increaseDecrease.schema.default("increase"), amount: f.amount };
const encodeActorAmount = (a: { actor: z.infer<typeof f.actorTarget>; operation: "increase" | "decrease"; amount: f.Amount }): Params => [
  ...f.encodeActorTarget(a.actor), f.increaseDecrease.encode(a.operation), ...f.encodeAmount(a.amount),
];
const decodeActorAmount = ([t, actor, op, type, value]: Params): Json => ({
  actor: f.decodeActorTarget(t, actor), operation: f.increaseDecrease.decode(op), amount: f.decodeAmount(type, value),
});

define("change_hp", 311, "Heal or damage actors.",
  { ...actorAmount, allow_knockout: z.boolean().default(false) },
  (a) => [...encodeActorAmount(a), a.allow_knockout],
  (p) => ({ ...decodeActorAmount(p), allow_knockout: p[5] ?? false }));
define("change_mp", 312, "Change actors' MP.", actorAmount, encodeActorAmount, decodeActorAmount);
define("change_tp", 326, "Change actors' TP.", actorAmount, encodeActorAmount, decodeActorAmount);
define("change_state", 313, "Add or remove a state on actors.",
  { actor: f.actorTarget, operation: f.addRemove.schema.default("add"), state_id: f.id },
  (a) => [...f.encodeActorTarget(a.actor), f.addRemove.encode(a.operation), a.state_id],
  ([t, actor, op, state_id]) => ({ actor: f.decodeActorTarget(t, actor), operation: f.addRemove.decode(op), state_id }));
define("recover_all", 314, "Fully restore actors.",
  { actor: f.actorTarget.default("party") },
  (a) => f.encodeActorTarget(a.actor), ([t, actor]) => ({ actor: f.decodeActorTarget(t, actor) }));
for (const [type, code, what] of [["change_exp", 315, "EXP"], ["change_level", 316, "level"]] as const) {
  define(type, code, `Change actors' ${what}.`,
    { ...actorAmount, show_level_up: z.boolean().default(false) },
    (a) => [...encodeActorAmount(a), a.show_level_up],
    (p) => ({ ...decodeActorAmount(p), show_level_up: p[5] ?? false }));
}
define("change_parameter", 317, "Permanently change a parameter of actors.",
  { ...actorAmount, parameter: f.actorParams.schema },
  (a) => [...f.encodeActorTarget(a.actor), f.actorParams.encode(a.parameter), f.increaseDecrease.encode(a.operation), ...f.encodeAmount(a.amount)],
  ([t, actor, param, op, type, value]) => ({ ...decodeActorAmount([t, actor, op, type, value]), parameter: f.actorParams.decode(param) }));
const learnForget = f.names({ learn: 0, forget: 1 });
define("change_skill", 318, "Teach actors a skill or make them forget it.",
  { actor: f.actorTarget, operation: learnForget.schema.default("learn"), skill_id: f.id },
  (a) => [...f.encodeActorTarget(a.actor), learnForget.encode(a.operation), a.skill_id],
  ([t, actor, op, skill_id]) => ({ actor: f.decodeActorTarget(t, actor), operation: learnForget.decode(op), skill_id }));
define("change_equipment", 319, "Equip an item the party owns, or empty a slot with item_id 0.",
  { actor_id: f.id, equip_type: f.id.describe("1 = weapon, 2+ = armor types from System"), item_id: f.nonNegative.describe("Weapon id when equip_type is 1, else armor id") },
  (a) => [a.actor_id, a.equip_type, a.item_id],
  ([actor_id, equip_type, item_id]) => ({ actor_id, equip_type, item_id }));
for (const [type, code, field] of [["change_name", 320, "name"], ["change_nickname", 324, "nickname"], ["change_profile", 325, "profile"]] as const) {
  define(type, code, `Change an actor's ${field}.`,
    { actor_id: f.id, value: z.string() }, (a) => [a.actor_id, a.value], ([actor_id, value]) => ({ actor_id, value }));
}
define("change_class", 321, "Change an actor's class.",
  { actor_id: f.id, class_id: f.id, keep_exp: z.boolean().default(false) },
  (a) => [a.actor_id, a.class_id, a.keep_exp], ([actor_id, class_id, keep_exp]) => ({ actor_id, class_id, keep_exp: keep_exp ?? false }));
define("change_actor_images", 322, "Change an actor's walking, face and side-view battle images.",
  { actor_id: f.id, character_name: z.string(), character_index: f.nonNegative.default(0), face_name: z.string(), face_index: f.nonNegative.default(0), battler_name: z.string().default("") },
  (a) => [a.actor_id, a.character_name, a.character_index, a.face_name, a.face_index, a.battler_name],
  ([actor_id, character_name, character_index, face_name, face_index, battler_name]) => ({ actor_id, character_name, character_index, face_name, face_index, battler_name }));

// ------------------------------------------------------------------------------------------------
category = "Movement and characters";

const fades = f.names({ black: 0, white: 1, none: 2 });
const fromVariables = z.boolean().default(false).describe("true = the location fields are variable ids that hold the values");
define("transfer_player", 201, "Move the player to a map position.",
  { map_id: f.id, x: f.nonNegative, y: f.nonNegative, direction: f.facingOrRetain.schema.default("retain"), fade: fades.schema.default("black"), from_variables: fromVariables },
  (a) => [Number(a.from_variables), a.map_id, a.x, a.y, f.facingOrRetain.encode(a.direction), fades.encode(a.fade)],
  ([d, map_id, x, y, direction, fade]) => ({ map_id, x, y, direction: f.facingOrRetain.decode(direction), fade: fades.decode(fade), from_variables: d === 1 }));
define("set_vehicle_location", 202, "Place a vehicle on a map.",
  { vehicle: f.vehicles.schema, map_id: f.id, x: f.nonNegative, y: f.nonNegative, from_variables: fromVariables },
  (a) => [f.vehicles.encode(a.vehicle), Number(a.from_variables), a.map_id, a.x, a.y],
  ([vehicle, d, map_id, x, y]) => ({ vehicle: f.vehicles.decode(vehicle), map_id, x, y, from_variables: d === 1 }));
define("set_event_location", 203, "Move an event instantly on the current map.",
  { event: z.union([f.id, z.literal("this_event")]), x: f.nonNegative, y: f.nonNegative, direction: f.facingOrRetain.schema.default("retain"), from_variables: fromVariables },
  (a) => [f.encodeCharacter(a.event), Number(a.from_variables), a.x, a.y, f.facingOrRetain.encode(a.direction)],
  ([event, d, x, y, direction]) => (d === 2 ? undefined : { event: f.decodeCharacter(event), x, y, direction: f.facingOrRetain.decode(direction), from_variables: d === 1 }));
define("swap_event_locations", 203, "Exchange the positions of two events.",
  { event: z.union([f.id, z.literal("this_event")]), with_event: z.union([f.id, z.literal("this_event")]), direction: f.facingOrRetain.schema.default("retain") },
  (a) => [f.encodeCharacter(a.event), 2, f.encodeCharacter(a.with_event), 0, f.facingOrRetain.encode(a.direction)],
  ([event, d, other, , direction]) => (d === 2 ? { event: f.decodeCharacter(event), with_event: f.decodeCharacter(other), direction: f.facingOrRetain.decode(direction) } : undefined));
define("scroll_map", 204, "Scroll the camera.",
  { direction: f.facing.schema, distance: f.nonNegative, speed: f.int.min(1).max(6).default(4), wait: z.boolean().default(false) },
  (a) => [f.facing.encode(a.direction), a.distance, a.speed, a.wait],
  ([direction, distance, speed, wait]) => ({ direction: f.facing.decode(direction), distance, speed, wait: wait ?? false }));
define("set_movement_route", 205, "Move the player or an event along a route.",
  { character: f.character, ...routeFields },
  (a) => [f.encodeCharacter(a.character), encodeRoute(a)],
  ([character, route]) => ({ character: f.decodeCharacter(character), ...decodeRoute(route as Json) }),
  (a) => encodeRoute(a).list.slice(0, -1).map((step) => [step]));
simple("get_on_off_vehicle", 206, "Board or leave the nearby vehicle.");
define("change_transparency", 211, "Hide or show the player.",
  { transparent: z.boolean() }, (a) => [f.onOff.encode(a.transparent)], ([value]) => ({ transparent: f.onOff.decode(value) }));
define("show_animation", 212, "Play an animation on a character.",
  { character: f.character, animation_id: f.id, wait: f.wait },
  (a) => [f.encodeCharacter(a.character), a.animation_id, a.wait],
  ([character, animation_id, wait]) => ({ character: f.decodeCharacter(character), animation_id, wait }));
const balloons = f.names({
  exclamation: 1, question: 2, music_note: 3, heart: 4, anger: 5, sweat: 6, frustration: 7, silence: 8, light_bulb: 9, zzz: 10,
  user_defined_1: 11, user_defined_2: 12, user_defined_3: 13, user_defined_4: 14, user_defined_5: 15,
});
define("show_balloon_icon", 213, "Show an emotion balloon above a character.",
  { character: f.character, balloon: balloons.schema, wait: f.wait },
  (a) => [f.encodeCharacter(a.character), balloons.encode(a.balloon), a.wait],
  ([character, balloon, wait]) => ({ character: f.decodeCharacter(character), balloon: balloons.decode(balloon), wait }));
simple("erase_event", 214, "Remove this event until the map is reloaded.");
define("change_player_followers", 216, "Show or hide the party members that follow the player.",
  { visible: z.boolean() }, (a) => [f.onOff.encode(a.visible)], ([value]) => ({ visible: f.onOff.decode(value) }));
simple("gather_followers", 217, "Bring followers to the player's position.");

// ------------------------------------------------------------------------------------------------
category = "Screen and pictures";

simple("fadeout_screen", 221, "Fade the screen to black.");
simple("fadein_screen", 222, "Fade the screen back in.");
define("tint_screen", 223, "Tint the screen.", { tone: f.tone, frames: f.frames.default(60), wait: f.wait },
  (a) => [a.tone, a.frames, a.wait], ([tone, frames, wait]) => ({ tone, frames, wait }));
define("flash_screen", 224, "Flash the screen.", { color: f.color, frames: f.frames.default(60), wait: f.wait },
  (a) => [a.color, a.frames, a.wait], ([color, frames, wait]) => ({ color, frames, wait }));
define("shake_screen", 225, "Shake the screen.",
  { power: f.int.min(1).max(9).default(5), speed: f.int.min(1).max(9).default(5), frames: f.frames.default(60), wait: f.wait },
  (a) => [a.power, a.speed, a.frames, a.wait], ([power, speed, frames, wait]) => ({ power, speed, frames, wait }));

const pictureId = f.int.min(1).max(100).describe("Picture number 1-100; higher numbers draw on top");
const origins = f.names({ upper_left: 0, center: 1 });
const placement = {
  origin: origins.schema.default("upper_left"), x: f.int.default(0), y: f.int.default(0), from_variables: fromVariables,
  scale_x: f.int.default(100), scale_y: f.int.default(100), opacity: f.int.min(0).max(255).default(255), blend_mode: f.blendModes.schema.default("normal"),
};
type Placement = z.output<z.ZodObject<typeof placement>>;
const encodePlacement = (a: Placement): Params => [
  origins.encode(a.origin), Number(a.from_variables), a.x, a.y, a.scale_x, a.scale_y, a.opacity, f.blendModes.encode(a.blend_mode),
];
const decodePlacement = ([origin, d, x, y, scale_x, scale_y, opacity, blend]: Params): Json => ({
  origin: origins.decode(origin), x, y, from_variables: d === 1, scale_x, scale_y, opacity, blend_mode: f.blendModes.decode(blend),
});
define("show_picture", 231, "Show an image from img/pictures.",
  { picture_id: pictureId, name: z.string(), ...placement },
  (a) => [a.picture_id, a.name, ...encodePlacement(a)],
  ([picture_id, name, ...rest]) => ({ picture_id, name, ...decodePlacement(rest) }));
const easings = f.names({ constant: 0, ease_in: 1, ease_out: 2, ease_in_out: 3 });
define("move_picture", 232, "Move, scale or fade a picture over time.",
  { picture_id: pictureId, ...placement, frames: f.frames.default(60), wait: f.wait, easing: easings.schema.default("constant") },
  (a) => [a.picture_id, 0, ...encodePlacement(a), a.frames, a.wait, easings.encode(a.easing)],
  (p) => ({ picture_id: p[0], ...decodePlacement(p.slice(2)), frames: p[10], wait: p[11], easing: easings.decode(p[12] ?? 0) }));
define("rotate_picture", 233, "Keep rotating a picture.", { picture_id: pictureId, speed: f.int.min(-90).max(90) },
  (a) => [a.picture_id, a.speed], ([picture_id, speed]) => ({ picture_id, speed }));
define("tint_picture", 234, "Tint a picture.", { picture_id: pictureId, tone: f.tone, frames: f.frames.default(60), wait: f.wait },
  (a) => [a.picture_id, a.tone, a.frames, a.wait], ([picture_id, tone, frames, wait]) => ({ picture_id, tone, frames, wait }));
define("erase_picture", 235, "Remove a picture.", { picture_id: pictureId }, (a) => [a.picture_id], ([picture_id]) => ({ picture_id }));
const weather = z.enum(["none", "rain", "storm", "snow"]);
define("set_weather", 236, "Change the weather effect.",
  { weather, power: f.int.min(0).max(9).default(5), frames: f.nonNegative.default(60), wait: f.wait },
  (a) => [a.weather, a.power, a.frames, a.wait], ([type, power, frames, wait]) => ({ weather: type, power, frames, wait }));

// ------------------------------------------------------------------------------------------------
category = "Audio and video";

for (const [type, code, what] of [
  ["play_bgm", 241, "Play background music from audio/bgm."],
  ["play_bgs", 245, "Play a background sound from audio/bgs."],
  ["play_me", 249, "Play a music effect from audio/me."],
  ["play_se", 250, "Play a sound effect from audio/se."],
  ["change_battle_bgm", 132, "Change the battle music (audio/bgm)."],
  ["change_victory_me", 133, "Change the victory music (audio/me)."],
  ["change_defeat_me", 139, "Change the defeat music (audio/me)."],
] as const) {
  define(type, code, what, f.audioFields, (a) => [f.encodeAudio(a)], ([audio]) => f.decodeAudio(audio));
}
define("change_vehicle_bgm", 140, "Change the music of a vehicle.",
  { vehicle: f.vehicles.schema, ...f.audioFields },
  (a) => [f.vehicles.encode(a.vehicle), f.encodeAudio(a)],
  ([vehicle, audio]) => ({ vehicle: f.vehicles.decode(vehicle), ...f.decodeAudio(audio) }));
for (const [type, code, what] of [["fadeout_bgm", 242, "music"], ["fadeout_bgs", 246, "background sound"]] as const) {
  define(type, code, `Fade out the ${what}.`, { seconds: f.int.min(1) }, (a) => [a.seconds], ([seconds]) => ({ seconds }));
}
simple("save_bgm", 243, "Remember the current music and its position.");
simple("replay_bgm", 244, "Resume the music stored by save_bgm.");
simple("stop_se", 251, "Stop all sound effects.");
define("play_movie", 261, "Play a video from movies/.", { name: z.string() }, (a) => [a.name], ([name]) => ({ name }));

// ------------------------------------------------------------------------------------------------
category = "Scenes";

const goods = z.strictObject({ kind: f.goodsKinds.schema, id: f.id, price: f.nonNegative.optional().describe("Omit to use the database price") });
const encodeGoods = (g: z.output<typeof goods>): Params => [f.goodsKinds.encode(g.kind), g.id, g.price === undefined ? 0 : 1, g.price ?? 0];
const decodeGoods = ([kind, id, custom, price]: Params): Json => ({ kind: f.goodsKinds.decode(kind), id, ...(custom === 1 ? { price } : {}) });
define("open_shop", 302, "Open a shop.",
  { goods: z.array(goods).min(1), purchase_only: z.boolean().default(false) },
  (a) => [...encodeGoods(a.goods[0] as z.output<typeof goods>), a.purchase_only],
  (first, rest) => ({ goods: [first, ...rest].map(decodeGoods), purchase_only: first[4] ?? false }),
  (a) => a.goods.slice(1).map(encodeGoods));
define("input_name", 303, "Let the player name an actor.",
  { actor_id: f.id, max_characters: f.int.min(1).max(16).default(8) },
  (a) => [a.actor_id, a.max_characters], ([actor_id, max_characters]) => ({ actor_id, max_characters }));
simple("open_menu", 351, "Open the main menu.");
simple("open_save", 352, "Open the save screen.");
simple("game_over", 353, "Go to the game over screen.");
simple("return_to_title", 354, "Go back to the title screen.");

// ------------------------------------------------------------------------------------------------
category = "System and map settings";

for (const [type, code, what] of [
  ["change_save_access", 134, "saving"], ["change_menu_access", 135, "the main menu"],
  ["change_encounters", 136, "random encounters"], ["change_formation_access", 137, "changing the party formation"],
] as const) {
  define(type, code, `Allow or forbid ${what}.`, { enabled: z.boolean() }, (a) => [Number(a.enabled)], ([value]) => ({ enabled: value === 1 }));
}
define("change_window_color", 138, "Tint all windows.", { tone: f.tone }, (a) => [a.tone], ([tone]) => ({ tone }));
define("change_vehicle_image", 323, "Change how a vehicle looks.",
  { vehicle: f.vehicles.schema, character_name: z.string(), character_index: f.nonNegative.default(0) },
  (a) => [f.vehicles.encode(a.vehicle), a.character_name, a.character_index],
  ([vehicle, character_name, character_index]) => ({ vehicle: f.vehicles.decode(vehicle), character_name, character_index }));
define("change_map_name_display", 281, "Show or hide the map name when entering maps.",
  { visible: z.boolean() }, (a) => [f.onOff.encode(a.visible)], ([value]) => ({ visible: f.onOff.decode(value) }));
define("change_tileset", 282, "Change the current map's tileset.", { tileset_id: f.id }, (a) => [a.tileset_id], ([tileset_id]) => ({ tileset_id }));
define("change_battleback", 283, "Change the battle background.",
  { battleback1: z.string().describe("File in img/battlebacks1"), battleback2: z.string().describe("File in img/battlebacks2") },
  (a) => [a.battleback1, a.battleback2], ([battleback1, battleback2]) => ({ battleback1, battleback2 }));
define("change_parallax", 284, "Change the map's parallax background.",
  { name: z.string(), loop_x: z.boolean().default(false), loop_y: z.boolean().default(false), scroll_x: f.int.min(-32).max(32).default(0), scroll_y: f.int.min(-32).max(32).default(0) },
  (a) => [a.name, a.loop_x, a.loop_y, a.scroll_x, a.scroll_y],
  ([name, loop_x, loop_y, scroll_x, scroll_y]) => ({ name, loop_x, loop_y, scroll_x, scroll_y }));
const locationInfo = f.names({ terrain_tag: 0, event_id: 1, tile_layer_1: 2, tile_layer_2: 3, tile_layer_3: 4, tile_layer_4: 5, region_id: 6 });
define("get_location_info", 285, "Store information about a map position in a variable.",
  { variable_id: f.id, info: locationInfo.schema, x: f.nonNegative, y: f.nonNegative, from_variables: fromVariables },
  (a) => [a.variable_id, locationInfo.encode(a.info), Number(a.from_variables), a.x, a.y],
  ([variable_id, info, d, x, y]) => (d === 2 ? undefined : { variable_id, info: locationInfo.decode(info), x, y, from_variables: d === 1 }));

// ------------------------------------------------------------------------------------------------
category = "Battle (troop events)";

const enemyAmount = { enemy: f.enemyTarget, operation: f.increaseDecrease.schema.default("increase"), amount: f.amount };
const encodeEnemyAmount = (a: { enemy: number | "troop"; operation: "increase" | "decrease"; amount: f.Amount }): Params => [
  f.encodeEnemyTarget(a.enemy), f.increaseDecrease.encode(a.operation), ...f.encodeAmount(a.amount),
];
const decodeEnemyAmount = ([enemy, op, type, value]: Params): Json => ({
  enemy: f.decodeEnemyTarget(enemy), operation: f.increaseDecrease.decode(op), amount: f.decodeAmount(type, value),
});
define("change_enemy_hp", 331, "Heal or damage enemies.",
  { ...enemyAmount, allow_knockout: z.boolean().default(false) },
  (a) => [...encodeEnemyAmount(a), a.allow_knockout], (p) => ({ ...decodeEnemyAmount(p), allow_knockout: p[4] ?? false }));
define("change_enemy_mp", 332, "Change enemies' MP.", enemyAmount, encodeEnemyAmount, decodeEnemyAmount);
define("change_enemy_tp", 342, "Change enemies' TP.", enemyAmount, encodeEnemyAmount, decodeEnemyAmount);
define("change_enemy_state", 333, "Add or remove a state on enemies.",
  { enemy: f.enemyTarget, operation: f.addRemove.schema.default("add"), state_id: f.id },
  (a) => [f.encodeEnemyTarget(a.enemy), f.addRemove.encode(a.operation), a.state_id],
  ([enemy, op, state_id]) => ({ enemy: f.decodeEnemyTarget(enemy), operation: f.addRemove.decode(op), state_id }));
define("enemy_recover_all", 334, "Fully restore enemies.", { enemy: f.enemyTarget.default("troop") },
  (a) => [f.encodeEnemyTarget(a.enemy)], ([enemy]) => ({ enemy: f.decodeEnemyTarget(enemy) }));
define("enemy_appear", 335, "Reveal a hidden enemy.", { enemy_index: f.int.min(0).max(7) }, (a) => [a.enemy_index], ([enemy_index]) => ({ enemy_index }));
define("enemy_transform", 336, "Turn an enemy into another one.", { enemy_index: f.int.min(0).max(7), enemy_id: f.id },
  (a) => [a.enemy_index, a.enemy_id], ([enemy_index, enemy_id]) => ({ enemy_index, enemy_id }));
define("show_battle_animation", 337, "Play an animation on an enemy.",
  { enemy_index: f.int.min(0).max(7).default(0), animation_id: f.id, entire_troop: z.boolean().default(false) },
  (a) => [a.enemy_index, a.animation_id, a.entire_troop],
  ([enemy_index, animation_id, entire_troop]) => ({ enemy_index, animation_id, entire_troop: entire_troop ?? false }));
const forceTargets = f.names({ last_target: -2, random: -1 });
define("force_action", 339, "Make a battler act immediately.",
  {
    user: z.union([z.strictObject({ enemy_index: f.int.min(0).max(7) }), z.strictObject({ actor_id: f.id })]),
    skill_id: f.id,
    target: z.union([f.int.min(0).max(7), forceTargets.schema]).default("random").describe("Target position, last_target or random"),
  },
  (a) => [
    ...("enemy_index" in a.user ? [0, a.user.enemy_index] : [1, a.user.actor_id]),
    a.skill_id, typeof a.target === "number" ? a.target : forceTargets.encode(a.target),
  ],
  ([type, user, skill_id, target]) => ({ user: type === 0 ? { enemy_index: user } : { actor_id: user }, skill_id, target: forceTargets.decode(target) ?? target }));
simple("abort_battle", 340, "End the battle immediately.");

// ------------------------------------------------------------------------------------------------
category = "Advanced";

define("script_call", 355, "Run JavaScript. Separate lines with \\n.",
  { script: z.string() },
  (a) => lines(a.script)[0] ?? [""],
  (first, rest) => ({ script: joinLines([first], rest) }),
  (a) => lines(a.script).slice(1));
define("plugin_command", 357, "Run an MZ plugin command. list_plugins with include_commands shows the commands each plugin offers.",
  {
    plugin: z.string().min(1).describe("Plugin file name without .js"),
    command: z.string().min(1).describe("The @command name"),
    args: z.record(z.string(), z.string()).default({}).describe("All values are strings, as MZ stores them"),
    command_text: z.string().optional().describe("Label shown in the editor; defaults to the command name"),
    display_lines: z.array(z.string()).optional().describe("Argument summary shown in the editor; generated from args when omitted"),
  },
  (a) => [a.plugin, a.command, a.command_text ?? a.command, a.args],
  ([plugin, command, command_text, args], display) => {
    const generated = displayLines((args ?? {}) as Json);
    const shown = display.map(([line]) => line);
    const same = shown.length === generated.length && shown.every((line, i) => line === generated[i]);
    return { plugin, command, args, ...(command_text === command ? {} : { command_text }), ...(same ? {} : { display_lines: shown }) };
  },
  (a) => (a.display_lines ?? displayLines(a.args)).map((line) => [line]));
const displayLines = (args: Json): string[] => Object.entries(args).map(([key, value]) => `${key} = ${String(value)}`);
define("plugin_command_mv", 356, "Run an old MV-style plugin command string.", { command: z.string() }, (a) => [a.command], ([command]) => ({ command }));

export function followerCode(code: number): number {
  return FOLLOWERS[code] as number;
}
