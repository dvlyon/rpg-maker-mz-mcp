import { z } from "zod";
import { MzError } from "../core/errors.js";
import type { RawCommand } from "../schemas/common.js";
import { isObject, type Json } from "../utils/objects.js";
import { formatIssues, type FieldIssue } from "../utils/zod.js";
import {
  battleSchema, branchSchema, choicesSchema, encodeBattle, encodeCondition, loopSchema, rawBlockSchema, rawSchema,
} from "./blocks.js";
import { COMMANDS, followerCode, type CommandSpec } from "./commands.js";
import * as f from "./fields.js";
import { checkStructure } from "./structure.js";

export const MAX_LINES_PER_WINDOW = 4;

const specs = new Map<string, CommandSpec>(COMMANDS.map((spec) => [spec.type, spec]));

type Nested = (commands: readonly unknown[] | undefined, path: string) => RawCommand[];
interface BlockSpec {
  schema: z.ZodType;
  code: number;
  summary: string;
  category: string;
  compile(args: never, indent: number, nested: Nested): RawCommand[];
}

function block<S extends z.ZodType>(
  code: number, category: string, summary: string, schema: S,
  compile: (args: z.output<S>, indent: number, nested: Nested) => RawCommand[],
): BlockSpec {
  return { code, category, summary, schema, compile };
}

const raw = (code: number, indent: number, parameters: unknown[] = []): RawCommand => ({ code, indent, parameters });

export const BLOCK_COMMANDS: Record<string, BlockSpec> = {
  show_choices: block(102, "Message", "Show a list of choices, each with its own commands.", choicesSchema, (a, indent, nested) => {
    const cancel = a.cancel === "disallow" ? -1 : a.cancel === "branch" ? -2 : a.cancel;
    return [
      raw(102, indent, [
        a.choices.map(({ text }) => text), cancel, a.default_choice === "none" ? -1 : a.default_choice,
        f.choicePosition.encode(a.position), f.windowBackground.encode(a.background),
      ]),
      ...a.choices.flatMap(({ text, commands }, i) => [raw(402, indent, [i, text]), ...nested(commands, `choices[${i}].commands`)]),
      ...(a.cancel === "branch" ? [raw(403, indent, [6, null]), ...nested(a.cancel_commands, "cancel_commands")] : []),
      raw(404, indent),
    ];
  }),
  conditional_branch: block(111, "Flow control", "Run commands only when a condition holds, with an optional else branch.", branchSchema, (a, indent, nested) => [
    raw(111, indent, encodeCondition(a.condition)),
    ...nested(a.then, "then"),
    ...(a.else ? [raw(411, indent), ...nested(a.else, "else")] : []),
    raw(412, indent),
  ]),
  loop: block(112, "Flow control", "Repeat commands until break_loop.", loopSchema, (a, indent, nested) => [
    raw(112, indent), ...nested(a.commands, "commands"), raw(413, indent),
  ]),
  start_battle: block(301, "Scenes", "Start a battle, optionally with win/escape/lose branches.", battleSchema, (a, indent, nested) => [
    raw(301, indent, encodeBattle(a)),
    ...(a.can_escape || a.can_lose
      ? [
          raw(601, indent), ...nested(a.on_win, "on_win"),
          ...(a.can_escape ? [raw(602, indent), ...nested(a.on_escape, "on_escape")] : []),
          ...(a.can_lose ? [raw(603, indent), ...nested(a.on_lose, "on_lose")] : []),
          raw(604, indent),
        ]
      : []),
  ]),
  raw: block(-1, "Advanced", "Any single MZ command by numeric code, for commands without a high-level form.", rawSchema,
    (a, indent) => [raw(a.code, indent, a.parameters)]),
  raw_block: block(-1, "Advanced", "Several raw MZ commands that belong together.", rawBlockSchema,
    (a, indent) => a.commands.map((command) => raw(command.code, indent + command.indent, command.parameters))),
};

export const COMMAND_TYPES: string[] = [...COMMANDS.map(({ type }) => type), ...Object.keys(BLOCK_COMMANDS)].sort();

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min((next[j - 1] as number) + 1, (row[j] as number) + 1, (row[j - 1] as number) + Number(a[i - 1] !== b[j - 1]));
    }
    row = next;
  }
  return row[b.length] as number;
}

function suggest(type: string): string {
  const ranked = COMMAND_TYPES.map((name) => ({ name, distance: editDistance(type.toLowerCase(), name) }));
  const close = ranked.sort((a, b) => a.distance - b.distance).slice(0, 3).map(({ name }) => name);
  return ` Closest matches: ${close.join(", ")}.`;
}

/** Compile one high-level command, collecting problems instead of stopping at the first. */
function compileOne(input: unknown, indent: number, path: string, issues: FieldIssue[]): RawCommand[] {
  if (!isObject(input) || typeof input["type"] !== "string") {
    issues.push({ path, message: 'Each command must be an object with a "type" string, e.g. {"type":"show_text","text":"Hello"}' });
    return [];
  }
  const { type, ...fields } = input as Json & { type: string };
  const spec = specs.get(type);
  const blockSpec = Object.hasOwn(BLOCK_COMMANDS, type) ? BLOCK_COMMANDS[type] : undefined;
  if (!spec && !blockSpec) {
    issues.push({ path: `${path}.type`, message: `Unknown command type "${type}".${suggest(type)}` });
    return [];
  }
  const parsed = (spec?.schema ?? (blockSpec as BlockSpec).schema).safeParse(fields);
  if (!parsed.success) {
    issues.push(...formatIssues(parsed.error, path).map((issue) => ({ ...issue, message: `${issue.message} (in ${type})` })));
    return [];
  }
  if (blockSpec) {
    const nested: Nested = (commands, suffix) => [
      ...compileAll(commands ?? [], indent + 1, `${path}.${suffix}`, issues), raw(0, indent + 1),
    ];
    return blockSpec.compile(parsed.data as never, indent, nested);
  }
  const args = parsed.data as Json;
  return type === "show_text" ? compileText(spec as CommandSpec, args, indent) : compileSimple(spec as CommandSpec, args, indent);
}

function compileSimple(spec: CommandSpec, args: Json, indent: number): RawCommand[] {
  return [
    raw(spec.code, indent, spec.encode(args)),
    ...(spec.encodeFollowers?.(args) ?? []).map((parameters) => raw(followerCode(spec.code), indent, parameters)),
  ];
}

/** The editor allows four lines per Show Text, so longer text becomes several windows. */
function compileText(spec: CommandSpec, args: Json, indent: number): RawCommand[] {
  const lines = (args["text"] as string).split(/\r?\n/);
  const windows: RawCommand[] = [];
  for (let i = 0; i < lines.length; i += MAX_LINES_PER_WINDOW) {
    windows.push(...compileSimple(spec, { ...args, text: lines.slice(i, i + MAX_LINES_PER_WINDOW).join("\n") }, indent));
  }
  return windows;
}

function compileAll(commands: readonly unknown[], indent: number, path: string, issues: FieldIssue[]): RawCommand[] {
  return commands.flatMap((command, i) => compileOne(command, indent, `${path}[${i}]`, issues));
}

/**
 * Compile high-level commands to MZ commands at indent 0, without the final
 * terminator. Throws one error that lists every problem with its location.
 */
export function compileCommands(commands: readonly unknown[], path = "commands"): RawCommand[] {
  const issues: FieldIssue[] = [];
  const list = compileAll(commands, 0, path, issues);
  if (issues.length > 0) {
    throw new MzError(
      "INVALID_COMMANDS",
      `${issues.length} problem${issues.length === 1 ? "" : "s"} in the event commands. Nothing was written.`,
      'Fix the listed fields. Call get_schema_reference with topic "event_commands" and the command names to see their exact fields.',
      issues.slice(0, 20),
    );
  }
  assertStructure([...list, raw(0, 0)], path);
  return list;
}

/** Compile a complete command list, including its terminator. */
export function compileList(commands: readonly unknown[], path = "commands"): RawCommand[] {
  return [...compileCommands(commands, path), raw(0, 0)];
}

export function assertStructure(list: readonly RawCommand[], path: string): void {
  const errors = checkStructure(list).filter(({ severity }) => severity === "error");
  if (errors.length > 0) {
    throw new MzError(
      "INVALID_COMMAND_STRUCTURE",
      `The compiled commands in ${path} have unbalanced blocks or wrong indents. Nothing was written.`,
      "This comes from raw or raw_block commands. Use the high-level block commands (conditional_branch, loop, show_choices, start_battle), or include every closing command.",
      errors.slice(0, 20),
    );
  }
}
