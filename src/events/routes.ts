import { z } from "zod";
import type { Json } from "../utils/objects.js";
import { audioFields, blendModes, encodeAudio, id, int } from "./fields.js";

/** Movement steps without arguments, written as plain strings. */
const SIMPLE = {
  move_down: 1, move_left: 2, move_right: 3, move_up: 4,
  move_lower_left: 5, move_lower_right: 6, move_upper_left: 7, move_upper_right: 8,
  move_random: 9, move_toward_player: 10, move_away_from_player: 11, step_forward: 12, step_backward: 13,
  turn_down: 16, turn_left: 17, turn_right: 18, turn_up: 19,
  turn_90_right: 20, turn_90_left: 21, turn_180: 22, turn_90_right_or_left: 23,
  turn_random: 24, turn_toward_player: 25, turn_away_from_player: 26,
  walking_animation_on: 31, walking_animation_off: 32, stepping_animation_on: 33, stepping_animation_off: 34,
  direction_fix_on: 35, direction_fix_off: 36, through_on: 37, through_off: 38, transparent_on: 39, transparent_off: 40,
} as const;
type Simple = keyof typeof SIMPLE;
const simpleByCode = new Map<number, Simple>(Object.entries(SIMPLE).map(([name, code]) => [code, name as Simple]));

const stepWithArgs = z.discriminatedUnion("move", [
  z.strictObject({ move: z.literal("jump"), x: int, y: int }),
  z.strictObject({ move: z.literal("wait"), frames: int.min(1) }),
  z.strictObject({ move: z.literal("switch_on"), switch_id: id }),
  z.strictObject({ move: z.literal("switch_off"), switch_id: id }),
  z.strictObject({ move: z.literal("change_speed"), speed: int.min(1).max(6) }),
  z.strictObject({ move: z.literal("change_frequency"), frequency: int.min(1).max(5) }),
  z.strictObject({ move: z.literal("change_image"), character_name: z.string(), character_index: int.min(0).max(7) }),
  z.strictObject({ move: z.literal("change_opacity"), opacity: int.min(0).max(255) }),
  z.strictObject({ move: z.literal("change_blend_mode"), blend_mode: blendModes.schema }),
  z.strictObject({ move: z.literal("play_se"), ...audioFields }),
  z.strictObject({ move: z.literal("script"), script: z.string() }),
]);
type StepWithArgs = z.output<typeof stepWithArgs>;

export const routeStep = z.union([z.enum(Object.keys(SIMPLE) as [Simple, ...Simple[]]), stepWithArgs]);
export const routeFields = {
  steps: z
    .array(routeStep)
    .describe('Steps in order: strings such as "move_up" or objects such as {"move":"jump","x":1,"y":0}. See get_schema_reference topic "movement_route".'),
  repeat: z.boolean().default(false),
  skippable: z.boolean().default(false).describe("Skip steps that are blocked instead of waiting"),
  wait: z.boolean().default(true),
};
type Route = z.output<z.ZodObject<typeof routeFields>>;

function encodeStep(step: Simple | StepWithArgs): Json {
  if (typeof step === "string") return { code: SIMPLE[step], indent: null };
  const [code, ...parameters] = ((): [number, ...unknown[]] => {
    switch (step.move) {
      case "jump": return [14, step.x, step.y];
      case "wait": return [15, step.frames];
      case "switch_on": return [27, step.switch_id];
      case "switch_off": return [28, step.switch_id];
      case "change_speed": return [29, step.speed];
      case "change_frequency": return [30, step.frequency];
      case "change_image": return [41, step.character_name, step.character_index];
      case "change_opacity": return [42, step.opacity];
      case "change_blend_mode": return [43, blendModes.encode(step.blend_mode)];
      case "play_se": return [44, encodeAudio(step)];
      case "script": return [45, step.script];
    }
  })();
  return { code, parameters, indent: null };
}

function decodeStep(raw: Json): unknown {
  const code = raw["code"] as number;
  const [a, b] = (raw["parameters"] ?? []) as unknown[];
  switch (code) {
    case 14: return { move: "jump", x: a, y: b };
    case 15: return { move: "wait", frames: a };
    case 27: return { move: "switch_on", switch_id: a };
    case 28: return { move: "switch_off", switch_id: a };
    case 29: return { move: "change_speed", speed: a };
    case 30: return { move: "change_frequency", frequency: a };
    case 41: return { move: "change_image", character_name: a, character_index: b };
    case 42: return { move: "change_opacity", opacity: a };
    case 43: return { move: "change_blend_mode", blend_mode: blendModes.decode(a) };
    case 44: return { move: "play_se", ...(a as Json) };
    case 45: return { move: "script", script: a };
    default: return simpleByCode.get(code);
  }
}

export function encodeRoute(route: Route): Json & { list: Json[] } {
  return {
    list: [...route.steps.map(encodeStep), { code: 0 }],
    repeat: route.repeat,
    skippable: route.skippable,
    wait: route.wait,
  };
}

export function decodeRoute(raw: Json): Json {
  const list = raw["list"] as Json[];
  const end = list.findIndex((step) => step["code"] === 0);
  return {
    steps: list.slice(0, end < 0 ? undefined : end).map(decodeStep),
    repeat: raw["repeat"], skippable: raw["skippable"], wait: raw["wait"],
  };
}

/** Routes differ harmlessly in whether steps carry `indent: null` or an empty `parameters`. */
export function canonicalRoute(raw: Json): Json {
  const step = (item: Json): Json => {
    const { indent, parameters, ...rest } = item;
    return {
      ...rest,
      ...(indent === null || indent === undefined ? {} : { indent }),
      ...(Array.isArray(parameters) && parameters.length > 0 ? { parameters } : {}),
    };
  };
  return { ...raw, list: (raw["list"] as Json[]).map(step) };
}
export { stepWithArgs, SIMPLE as SIMPLE_STEPS };
