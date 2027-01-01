import { z } from "zod";
import type { Json } from "../utils/objects.js";

/** A two-way mapping between readable names and MZ's numeric values. */
export interface Names<K extends string> {
  schema: z.ZodEnum<{ [P in K]: P }>;
  encode(name: K): number;
  /** Undefined for values MZ does not define, which makes the decoder fall back to `raw`. */
  decode(value: unknown): K | undefined;
}

export function names<const T extends Record<string, number>>(table: T): Names<keyof T & string> {
  type K = keyof T & string;
  const keys = Object.keys(table) as K[];
  return {
    schema: z.enum(keys) as unknown as Names<K>["schema"],
    encode: (name) => table[name] as number,
    decode: (value) => keys.find((key) => table[key] === value),
  };
}

export const int = z.number().int();
export const id = int.min(1);
export const nonNegative = int.min(0);

export const facing = names({ down: 2, left: 4, right: 6, up: 8 });
export const facingOrRetain = names({ retain: 0, down: 2, left: 4, right: 6, up: 8 });
export const comparison = names({ "==": 0, ">=": 1, "<=": 2, ">": 3, "<": 4, "!=": 5 });
export const increaseDecrease = names({ increase: 0, decrease: 1 });
export const addRemove = names({ add: 0, remove: 1 });
export const windowBackground = names({ window: 0, dim: 1, transparent: 2 });
export const windowPosition = names({ top: 0, middle: 1, bottom: 2 });
export const choicePosition = names({ left: 0, middle: 1, right: 2 });
export const vehicles = names({ boat: 0, ship: 1, airship: 2 });
export const blendModes = names({ normal: 0, additive: 1, multiply: 2, screen: 3 });
export const goodsKinds = names({ item: 0, weapon: 1, armor: 2 });
export const actorParams = names({
  max_hp: 0, max_mp: 1, attack: 2, defense: 3, magic_attack: 4, magic_defense: 5, agility: 6, luck: 7,
});
export const onOff = { encode: (on: boolean): number => (on ? 0 : 1), decode: (value: unknown): boolean => value === 0 };

// A number, or the value held by a game variable -----------------------------------------------

export const amount = z
  .union([int, z.strictObject({ variable: id })])
  .describe("A number, or {\"variable\": id} to read the amount from a game variable");
export type Amount = z.infer<typeof amount>;
export const encodeAmount = (value: Amount): [number, number] =>
  typeof value === "number" ? [0, value] : [1, value.variable];
export const decodeAmount = (type: unknown, value: unknown): unknown => (type === 0 ? value : { variable: value });

// Actor and enemy targets -----------------------------------------------------------------------

export const actorTarget = z
  .union([id, z.literal("party"), z.strictObject({ variable: id })])
  .describe('Actor id, "party" for everyone, or {"variable": id}');
export const encodeActorTarget = (target: z.infer<typeof actorTarget>): [number, number] =>
  target === "party" ? [0, 0] : typeof target === "number" ? [0, target] : [1, target.variable];
export const decodeActorTarget = (type: unknown, value: unknown): unknown =>
  type === 1 ? { variable: value } : value === 0 ? "party" : value;

export const enemyTarget = z
  .union([int.min(0).max(7), z.literal("troop")])
  .describe('Zero-based position in the troop, or "troop" for all enemies');
export const encodeEnemyTarget = (target: number | "troop"): number => (target === "troop" ? -1 : target);
export const decodeEnemyTarget = (value: unknown): unknown => (value === -1 ? "troop" : value);

export const character = z
  .union([id, z.enum(["player", "this_event"])])
  .describe('"player", "this_event", or the id of another event on the same map');
export const encodeCharacter = (value: number | "player" | "this_event"): number =>
  value === "player" ? -1 : value === "this_event" ? 0 : value;
export const decodeCharacter = (value: unknown): unknown =>
  value === -1 ? "player" : value === 0 ? "this_event" : value;

// Audio, colours ---------------------------------------------------------------------------------

/** Spread into a command's fields. An empty name means "no sound". */
export const audioFields = {
  name: z.string().describe("File name without extension; empty for silence"),
  volume: int.min(0).max(100).default(90),
  pitch: int.min(50).max(150).default(100),
  pan: int.min(-100).max(100).default(0),
};
type Audio = { name: string; volume: number; pitch: number; pan: number };
export const encodeAudio = ({ name, volume, pitch, pan }: Audio): Json => ({ name, volume, pitch, pan });
export const decodeAudio = (value: unknown): Json => ({ ...(value as Json) });

const channel = int.min(-255).max(255);
export const tone = z.tuple([channel, channel, channel, int.min(0).max(255)]).describe("[red, green, blue, gray]");
export const color = z
  .tuple([int.min(0).max(255), int.min(0).max(255), int.min(0).max(255), int.min(0).max(255)])
  .describe("[red, green, blue, strength]");
export const frames = int.min(1).describe("Duration in frames (60 = 1 second)");
export const wait = z.boolean().default(true).describe("Wait for completion before the next command");
