import type { RawCommand } from "../schemas/common.js";
import { deepEqual, type Json } from "../utils/objects.js";
import { decodeBattle, decodeCondition } from "./blocks.js";
import { COMMANDS, type CommandSpec } from "./commands.js";
import { BLOCK_COMMANDS, compileCommands } from "./compiler.js";
import * as f from "./fields.js";
import { canonicalRoute } from "./routes.js";
import { checkStructure, parseTree, type Branch, type Node } from "./structure.js";

export type HighLevelCommand = Json & { type: string };

const specsByCode = new Map<number, CommandSpec[]>();
for (const spec of COMMANDS) specsByCode.set(spec.code, [...(specsByCode.get(spec.code) ?? []), spec]);

export interface Decompiled {
  commands: HighLevelCommand[];
  /** Present when the list is too damaged to interpret; `commands` is then one raw_block. */
  warnings?: string[];
}

/**
 * Turn an MZ command list into high-level commands. Each result is recompiled
 * and compared with the original; anything that would not survive the round trip
 * is returned as `raw`, so editing decoded commands can never lose data.
 */
export function decompile(list: readonly RawCommand[]): Decompiled {
  const errors = checkStructure(list).filter(({ severity }) => severity === "error");
  if (errors.length > 0) {
    return {
      commands: list.length === 0 ? [] : [rawBlock(list, 0)],
      warnings: errors.slice(0, 5).map(({ index, message }) => `Command ${index}: ${message}`),
    };
  }
  return { commands: parseTree(list).map((node) => decodeNode(node, list)) };
}

function decodeNode(node: Node, list: readonly RawCommand[]): HighLevelCommand {
  const source = list.slice(node.start, node.end);
  const decoded = node.branches || BLOCK_CODES.has(node.command.code) ? decodeBlock(node, list) : decodeSimple(node, source);
  if (decoded) return decoded;
  if (source.length === 1) {
    return { type: "raw", code: node.command.code, parameters: node.command.parameters };
  }
  return rawBlock(source, node.command.indent);
}

const BLOCK_CODES = new Set(Object.values(BLOCK_COMMANDS).map(({ code }) => code));

function rawBlock(source: readonly RawCommand[], baseIndent: number): HighLevelCommand {
  return {
    type: "raw_block",
    commands: source.map(({ code, indent, parameters }) => ({
      code, ...(indent === baseIndent ? {} : { indent: indent - baseIndent }), parameters,
    })),
  };
}

function decodeSimple(node: Node, source: readonly RawCommand[]): HighLevelCommand | undefined {
  for (const spec of specsByCode.get(node.command.code) ?? []) {
    try {
      const fields = spec.decode(node.command.parameters, node.followers.map(({ parameters }) => parameters));
      if (!fields) continue;
      const command = withoutDefaults({ type: spec.type, ...fields }, (args) => spec.schema.parse(args) as Json);
      if (sameCommands(compileCommands([command]), source, node.command.indent)) return command;
    } catch {
      // Unusual parameters do not fit this command's schema: the caller falls back to `raw`, which is lossless.
    }
  }
  return undefined;
}

function decodeBlock(node: Node, list: readonly RawCommand[]): HighLevelCommand | undefined {
  const { command, branches = [] } = node;
  try {
    // First check the block without its contents; nested commands are checked on their own.
    const frame = blockFrame(command, branches, () => []);
    if (!frame) return undefined;
    const markers = [command, ...branches.map(({ marker }) => marker).filter((marker) => marker !== command)];
    const compiled = compileCommands([frame]).filter(({ code }) => code !== 0);
    if (!sameCommands(compiled.slice(0, branches.length > 0 ? -1 : undefined), markers, command.indent)) return undefined;
    const full = blockFrame(command, branches, (body) => body.map((child) => decodeNode(child, list)));
    const { schema } = BLOCK_COMMANDS[frame.type] as { schema: { parse(value: unknown): unknown } };
    return full && withoutDefaults(full, (args) => schema.parse(args) as Json);
  } catch {
    return undefined;
  }
}

function blockFrame(
  command: RawCommand, branches: readonly Branch[], decodeBody: (body: Node[]) => HighLevelCommand[],
): HighLevelCommand | undefined {
  const params = command.parameters;
  const find = (code: number): HighLevelCommand[] | undefined => {
    const branch = branches.find(({ marker }) => marker.code === code);
    return branch && decodeBody(branch.body);
  };
  const optional = (key: string, body: HighLevelCommand[] | undefined): Json => (body ? { [key]: body } : {});
  const nonEmpty = (key: string, body: HighLevelCommand[] | undefined): Json => (body?.length ? { [key]: body } : {});
  switch (command.code) {
    case 102: {
      const [texts, cancel, defaultChoice, position, background] = params as [string[], number, number, number, number];
      const bodies = branches.filter(({ marker }) => marker.code === 402);
      return {
        type: "show_choices",
        choices: texts.map((text, i) => ({ text, ...nonEmpty("commands", bodies[i] && decodeBody(bodies[i].body)) })),
        cancel: cancel === -1 ? "disallow" : cancel === -2 ? "branch" : cancel,
        ...nonEmpty("cancel_commands", find(403)),
        default_choice: defaultChoice === -1 ? "none" : defaultChoice,
        position: f.choicePosition.decode(position ?? 2),
        background: f.windowBackground.decode(background ?? 0),
      };
    }
    case 111:
      return { type: "conditional_branch", condition: decodeCondition(params), then: find(111) ?? [], ...optional("else", find(411)) };
    case 112:
      return { type: "loop", commands: find(112) ?? [] };
    case 301:
      return {
        type: "start_battle", ...decodeBattle(params),
        ...nonEmpty("on_win", find(601)), ...nonEmpty("on_escape", find(602)), ...nonEmpty("on_lose", find(603)),
      };
    default:
      return undefined;
  }
}

/** Drop fields that hold their default value, to keep decoded events short. */
function withoutDefaults(command: HighLevelCommand, parse: (args: Json) => Json): HighLevelCommand {
  const { type, ...fields } = command;
  // Only a field's own value matters here, so nested bodies are left out of the repeated parsing.
  const full = parse(fields);
  let result: Json = fields;
  for (const key of Object.keys(fields)) {
    const { [key]: value, ...rest } = result;
    if (value !== null && typeof value === "object" && !isEmptyContainer(value)) continue;
    try {
      if (deepEqual(parse(rest), full)) result = rest;
    } catch {
      // The field is required.
    }
  }
  return { type, ...result };
}

function isEmptyContainer(value: object): boolean {
  return Object.keys(value).length === 0;
}

function sameCommands(compiled: readonly RawCommand[], original: readonly RawCommand[], baseIndent: number): boolean {
  return (
    compiled.length === original.length &&
    compiled.every((command, i) => {
      const other = original[i] as RawCommand;
      return command.code === other.code && command.indent + baseIndent === other.indent && sameParameters(command, other);
    })
  );
}

/**
 * Older editor versions stored fewer parameters, and the engine treats a missing
 * one like an empty one, so trailing falsy values may be absent on either side.
 */
function sameParameters(a: RawCommand, b: RawCommand): boolean {
  const left = canonicalParameters(a);
  const right = canonicalParameters(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const missing = i >= left.length || i >= right.length;
    if (missing ? Boolean(left[i]) || Boolean(right[i]) : !deepEqual(left[i], right[i])) return false;
  }
  return true;
}

function canonicalParameters({ code, parameters }: RawCommand): unknown[] {
  if (code === 205) return [parameters[0], canonicalRoute(parameters[1] as Json)];
  if (code === 505) return (canonicalRoute({ list: parameters })["list"] as unknown[]);
  return parameters;
}
