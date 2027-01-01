import { z } from "zod";
import type { Json } from "../utils/objects.js";
import * as f from "./fields.js";

/**
 * Commands that contain other commands. Nested lists are declared as arrays of
 * plain objects and compiled recursively, because recursive JSON Schemas are
 * rejected by several MCP clients.
 */
const body = z.array(z.looseObject({ type: z.string() })).describe("Nested commands");

// --- conditional_branch -------------------------------------------------------------------------

const goldComparison = f.names({ ">=": 0, "<=": 1, "<": 2 });
const timerComparison = f.names({ ">=": 0, "<=": 1 });
const actorChecks = f.names({ name: 1, class: 2, skill: 3, weapon: 4, armor: 5, state: 6 });
const buttonModes = f.names({ pressed: 0, triggered: 1, repeated: 2 });

export const conditionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("switch"), id: f.id, value: z.boolean().default(true) }),
  z.strictObject({ kind: z.literal("variable"), id: f.id, comparison: f.comparison.schema.default("=="), value: f.amount }),
  z.strictObject({ kind: z.literal("self_switch"), name: z.enum(["A", "B", "C", "D"]), value: z.boolean().default(true) }),
  z.strictObject({ kind: z.literal("timer"), comparison: timerComparison.schema, seconds: f.nonNegative }),
  z.strictObject({ kind: z.literal("actor_in_party"), actor_id: f.id }),
  z.strictObject({
    kind: z.literal("actor"), actor_id: f.id, check: actorChecks.schema,
    value: z.union([f.id, z.string()]).describe("The name as text, or the id of the class, skill, weapon, armor or state"),
  }),
  z.strictObject({ kind: z.literal("enemy"), enemy_index: f.int.min(0).max(7), state_id: f.id.optional().describe("Omit to check that the enemy has appeared") }),
  z.strictObject({ kind: z.literal("character"), character: f.character, facing: f.facing.schema }),
  z.strictObject({ kind: z.literal("gold"), comparison: goldComparison.schema.default(">="), amount: f.nonNegative }),
  z.strictObject({ kind: z.literal("item"), id: f.id }),
  z.strictObject({ kind: z.literal("weapon"), id: f.id, include_equipped: z.boolean().default(false) }),
  z.strictObject({ kind: z.literal("armor"), id: f.id, include_equipped: z.boolean().default(false) }),
  z.strictObject({
    kind: z.literal("button"),
    button: z.enum(["ok", "cancel", "shift", "down", "left", "right", "up", "pageup", "pagedown"]),
    mode: buttonModes.schema.default("pressed"),
  }),
  z.strictObject({ kind: z.literal("script"), script: z.string() }),
  z.strictObject({ kind: z.literal("vehicle"), vehicle: f.vehicles.schema }),
]);
type Condition = z.output<typeof conditionSchema>;

export function encodeCondition(c: Condition): unknown[] {
  switch (c.kind) {
    case "switch": return [0, c.id, f.onOff.encode(c.value)];
    case "variable": return [1, c.id, ...f.encodeAmount(c.value), f.comparison.encode(c.comparison)];
    case "self_switch": return [2, c.name, f.onOff.encode(c.value)];
    case "timer": return [3, c.seconds, timerComparison.encode(c.comparison)];
    case "actor_in_party": return [4, c.actor_id, 0];
    case "actor": return [4, c.actor_id, actorChecks.encode(c.check), c.value];
    case "enemy": return c.state_id === undefined ? [5, c.enemy_index, 0] : [5, c.enemy_index, 1, c.state_id];
    case "character": return [6, f.encodeCharacter(c.character), f.facing.encode(c.facing)];
    case "gold": return [7, c.amount, goldComparison.encode(c.comparison)];
    case "item": return [8, c.id];
    case "weapon": return [9, c.id, c.include_equipped];
    case "armor": return [10, c.id, c.include_equipped];
    case "button": return [11, c.button, buttonModes.encode(c.mode)];
    case "script": return [12, c.script];
    case "vehicle": return [13, f.vehicles.encode(c.vehicle)];
  }
}

export function decodeCondition([kind, a, b, c, d]: unknown[]): Json | undefined {
  switch (kind) {
    case 0: return { kind: "switch", id: a, value: f.onOff.decode(b) };
    case 1: return { kind: "variable", id: a, comparison: f.comparison.decode(d), value: f.decodeAmount(b, c) };
    case 2: return { kind: "self_switch", name: a, value: f.onOff.decode(b) };
    case 3: return { kind: "timer", seconds: a, comparison: timerComparison.decode(b) };
    case 4: return b === 0 ? { kind: "actor_in_party", actor_id: a } : { kind: "actor", actor_id: a, check: actorChecks.decode(b), value: c };
    case 5: return { kind: "enemy", enemy_index: a, ...(b === 1 ? { state_id: c } : {}) };
    case 6: return { kind: "character", character: f.decodeCharacter(a), facing: f.facing.decode(b) };
    case 7: return { kind: "gold", amount: a, comparison: goldComparison.decode(b) };
    case 8: return { kind: "item", id: a };
    case 9: return { kind: "weapon", id: a, include_equipped: b ?? false };
    case 10: return { kind: "armor", id: a, include_equipped: b ?? false };
    case 11: return { kind: "button", button: a, mode: buttonModes.decode(b ?? 0) };
    case 12: return { kind: "script", script: a };
    case 13: return { kind: "vehicle", vehicle: f.vehicles.decode(a) };
    default: return undefined;
  }
}

// --- schemas ------------------------------------------------------------------------------------

export const branchSchema = z.strictObject({
  condition: conditionSchema,
  then: body.default([]),
  else: body.optional(),
});

export const loopSchema = z.strictObject({ commands: body.describe("Repeated until break_loop") });

export const choicesSchema = z
  .strictObject({
    choices: z.array(z.strictObject({ text: z.string(), commands: body.default([]) })).min(1).max(6),
    cancel: z
      .union([z.enum(["disallow", "branch"]), f.nonNegative])
      .default("disallow")
      .describe('What the cancel button does: "disallow", "branch" (runs cancel_commands), or a zero-based choice index'),
    cancel_commands: body.optional(),
    default_choice: z.union([f.nonNegative, z.literal("none")]).default(0).describe("Zero-based index selected at first"),
    position: f.choicePosition.schema.default("right"),
    background: f.windowBackground.schema.default("window"),
  })
  .superRefine((value, ctx) => {
    for (const field of ["cancel", "default_choice"] as const) {
      const index = value[field];
      if (typeof index === "number" && index >= value.choices.length) {
        ctx.addIssue({ code: "custom", path: [field], message: `Choice index ${index} is out of range; there are ${value.choices.length} choices (0-${value.choices.length - 1})` });
      }
    }
    if (value.cancel_commands && value.cancel !== "branch") {
      ctx.addIssue({ code: "custom", path: ["cancel_commands"], message: 'cancel_commands only runs when cancel is "branch"' });
    }
  });

const battleSources = f.names({ troop: 0, variable: 1, random_encounter: 2 });
export const battleSchema = z
  .strictObject({
    troop_id: f.id.optional().describe("Omit for a random encounter from the map's encounter list"),
    troop_variable: f.id.optional().describe("Read the troop id from this variable instead"),
    can_escape: z.boolean().default(false),
    can_lose: z.boolean().default(false).describe("true = the event continues after a defeat instead of a game over"),
    on_win: body.optional(),
    on_escape: body.optional(),
    on_lose: body.optional(),
  })
  .superRefine((value, ctx) => {
    const issue = (path: string, message: string): void => ctx.addIssue({ code: "custom", path: [path], message });
    if (value.troop_id !== undefined && value.troop_variable !== undefined) issue("troop_variable", "Use either troop_id or troop_variable, not both");
    if (value.on_escape && !value.can_escape) issue("on_escape", "on_escape needs can_escape: true");
    if (value.on_lose && !value.can_lose) issue("on_lose", "on_lose needs can_lose: true");
    if (value.on_win && !value.can_escape && !value.can_lose) {
      issue("on_win", "Without can_escape or can_lose, MZ has no battle branches: put the commands directly after start_battle");
    }
  });

export function encodeBattle(a: z.output<typeof battleSchema>): unknown[] {
  const [source, troop] = a.troop_variable !== undefined ? ["variable", a.troop_variable] as const
    : a.troop_id !== undefined ? ["troop", a.troop_id] as const
    : ["random_encounter", 0] as const;
  return [battleSources.encode(source), troop, a.can_escape, a.can_lose];
}

export function decodeBattle([source, troop, can_escape, can_lose]: unknown[]): Json | undefined {
  const kind = battleSources.decode(source);
  if (kind === undefined) return undefined;
  return {
    ...(kind === "troop" ? { troop_id: troop } : kind === "variable" ? { troop_variable: troop } : {}),
    can_escape, can_lose,
  };
}

// --- raw escape hatches ---------------------------------------------------------------------------

export const rawSchema = z.strictObject({ code: f.nonNegative, parameters: z.array(z.unknown()).default([]) });
export const rawBlockSchema = z.strictObject({
  commands: z.array(z.strictObject({
    code: f.nonNegative,
    indent: f.nonNegative.default(0).describe("Relative to the surrounding block"),
    parameters: z.array(z.unknown()).default([]),
  })),
});
