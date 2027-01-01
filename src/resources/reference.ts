import { MzError } from "../core/errors.js";
import { COMMANDS } from "../events/commands.js";
import { BLOCK_COMMANDS, COMMAND_TYPES } from "../events/compiler.js";
import { SIMPLE_STEPS, stepWithArgs } from "../events/routes.js";
import { blankRecord, EDITABLE_TYPES, recordSchemas, type EditableType } from "../schemas/database.js";
import type { Json } from "../utils/objects.js";
import { toJsonSchema } from "../utils/zod.js";

export const REFERENCE_TOPICS = ["event_commands", "movement_route", ...EDITABLE_TYPES] as const;
type Topic = (typeof REFERENCE_TOPICS)[number];

const EXAMPLES: Record<string, Json> = {
  show_text: { type: "show_text", speaker: "Guard", text: "Halt!\nWho goes there?" },
  show_choices: {
    type: "show_choices", cancel: 1,
    choices: [{ text: "Yes", commands: [{ type: "control_switch", id: 1, value: true }] }, { text: "No" }],
  },
  conditional_branch: {
    type: "conditional_branch", condition: { kind: "variable", id: 1, comparison: ">=", value: 10 },
    then: [{ type: "show_text", text: "Enough!" }], else: [{ type: "show_text", text: "Not enough." }],
  },
  control_variable: { type: "control_variable", id: 1, operation: "add", value: { random: [1, 6] } },
  transfer_player: { type: "transfer_player", map_id: 2, x: 5, y: 8, direction: "up" },
  give_item: { type: "give_item", item_id: 1, amount: 3 },
  start_battle: { type: "start_battle", troop_id: 1, can_lose: true, on_lose: [{ type: "recover_all" }] },
  set_movement_route: { type: "set_movement_route", character: "player", steps: ["move_up", { move: "wait", frames: 30 }] },
  script_call: { type: "script_call", script: "$gameVariables.setValue(1, 5);" },
};

interface CommandInfo {
  type: string;
  category: string;
  summary: string;
  code: number;
  schema: Parameters<typeof toJsonSchema>[0];
}
const commandInfo = new Map<string, CommandInfo>([
  ...COMMANDS.map((spec) => [spec.type, spec] as const),
  ...Object.entries(BLOCK_COMMANDS).map(([type, spec]) => [type, { type, ...spec }] as const),
]);

/** Every command with its fields in one line each, e.g. `transfer_player(map_id, x, y, direction?, ...)`. */
export function commandOverview(): Json {
  const categories: Record<string, Json> = {};
  for (const { type, category, summary, schema } of commandInfo.values()) {
    const json = toJsonSchema(schema);
    const required = new Set((json["required"] ?? []) as string[]);
    const fields = Object.keys((json["properties"] ?? {}) as Json).map((field) => (required.has(field) ? field : `${field}?`));
    (categories[category] ??= {})[type] = `(${fields.join(", ")}) ${summary}`;
  }
  return {
    usage: 'Write each command as an object: {"type": "<name>", ...fields}. Fields marked ? are optional. Call get_schema_reference with topic "event_commands" and names for exact field types.',
    commands: categories,
    examples: Object.values(EXAMPLES),
  };
}

export function schemaReference(topic: Topic, names?: readonly string[]): Json {
  if (topic === "movement_route") {
    return { steps_without_arguments: Object.keys(SIMPLE_STEPS), steps_with_arguments: toJsonSchema(stepWithArgs) };
  }
  if (topic !== "event_commands") {
    const type: EditableType = topic;
    const defaults = blankRecord(type, 1) as Json;
    // The default curves of 100 numbers would bury everything else.
    const shown = type === "Classes" ? { ...defaults, params: "8 arrays (MHP, MMP, ATK, DEF, MAT, MDF, AGI, LUK) of 100 numbers; index = level" } : defaults;
    return { type, schema: toJsonSchema(recordSchemas[type]), defaults: shown };
  }
  if (!names || names.length === 0) return commandOverview();
  const unknown = names.filter((name) => !commandInfo.has(name));
  if (unknown.length > 0) {
    throw new MzError("UNKNOWN_COMMAND", `Unknown command types: ${unknown.join(", ")}.`, "Use the exact names.", { available: COMMAND_TYPES });
  }
  return Object.fromEntries(names.map((name) => {
    const { summary, schema, code } = commandInfo.get(name) as CommandInfo;
    return [name, {
      summary, ...(code > 0 ? { mz_code: code } : {}), fields: toJsonSchema(schema), ...(EXAMPLES[name] ? { example: EXAMPLES[name] } : {}),
    }];
  }));
}

