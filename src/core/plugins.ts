import { pluginEntrySchema, type PluginEntry } from "../schemas/plugins.js";
import { formatIssues } from "../utils/zod.js";
import { MzError } from "./errors.js";

interface Span {
  start: number;
  end: number;
}

export interface PluginsFile {
  text: string;
  entries: { plugin: PluginEntry; span: Span }[];
}

const REPAIR_HINT = "Open the project in the RPG Maker MZ editor and save the Plugin Manager to regenerate js/plugins.js, or restore a backup.";

/**
 * Parse `var $plugins = [...];` without evaluating it. The source span of each
 * entry is kept so an edit can replace one entry and leave every other byte,
 * including comments and whitespace, exactly as the editor wrote it.
 */
export function parsePluginsJs(text: string): PluginsFile {
  const declaration = /(?:var|let|const)\s+\$plugins\s*=\s*/.exec(text);
  if (!declaration) {
    throw new MzError("MALFORMED_PLUGINS_JS", "js/plugins.js does not contain a `var $plugins = [...]` declaration.", REPAIR_HINT);
  }
  const arrayStart = declaration.index + declaration[0].length;
  const { end, items } = scanArray(text, arrayStart);

  let values: unknown;
  try {
    values = JSON.parse(text.slice(arrayStart, end));
  } catch (error) {
    throw new MzError("MALFORMED_PLUGINS_JS", `The $plugins array is not valid JSON: ${(error as Error).message}`, REPAIR_HINT);
  }
  const entries = (values as unknown[]).map((value, index) => {
    const parsed = pluginEntrySchema.safeParse(value);
    const span = items[index];
    if (!parsed.success || span === undefined) {
      throw new MzError(
        "MALFORMED_PLUGINS_JS",
        `Plugin entry ${index} in js/plugins.js is invalid.`,
        REPAIR_HINT,
        parsed.success ? undefined : formatIssues(parsed.error, `$plugins[${index}]`),
      );
    }
    return { plugin: parsed.data, span };
  });
  return { text, entries };
}

/** Return the file text with some entries replaced; everything else is byte-identical. */
export function replacePlugins(file: PluginsFile, changes: ReadonlyMap<number, PluginEntry>): string {
  let out = "";
  let cursor = 0;
  file.entries.forEach(({ span }, index) => {
    const replacement = changes.get(index);
    if (replacement === undefined) return;
    out += file.text.slice(cursor, span.start) + JSON.stringify(replacement);
    cursor = span.end;
  });
  return out + file.text.slice(cursor);
}

/** Find the end of a JSON array and the spans of its top-level objects, skipping string contents. */
function scanArray(text: string, start: number): { end: number; items: Span[] } {
  const items: Span[] = [];
  let depth = 0;
  let itemStart = -1;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
    } else if (char === "[" || char === "{") {
      if (depth === 1) itemStart = i;
      depth++;
    } else if (char === "]" || char === "}") {
      depth--;
      if (depth === 1) items.push({ start: itemStart, end: i + 1 });
      if (depth === 0) return { end: i + 1, items };
    } else if (depth === 0) {
      break;
    }
  }
  throw new MzError("MALFORMED_PLUGINS_JS", "The $plugins array in js/plugins.js is not closed.", REPAIR_HINT);
}

export interface PluginCommandInfo {
  command: string;
  text?: string;
  args: string[];
}

/** Read `@command` / `@arg` annotations from a plugin's source header. */
export function parsePluginCommands(source: string): PluginCommandInfo[] {
  // Localized headers (`/*:ja`) repeat the same commands, so only the default block is read.
  const header = /\/\*:\s*\n([\s\S]*?)\*\//.exec(source.replace(/\r\n/g, "\n"))?.[1] ?? "";
  const commands: PluginCommandInfo[] = [];
  let inArg = false;
  for (const line of header.split("\n")) {
    const match = /^\s*\*?\s*@(command|arg|text|param)\s+(.*?)\s*$/.exec(line);
    if (!match) continue;
    const [, tag, value = ""] = match;
    const current = commands.at(-1);
    if (tag === "command") {
      commands.push({ command: value, args: [] });
      inArg = false;
    } else if (tag === "arg") {
      current?.args.push(value);
      inArg = true;
    } else if (tag === "text" && current && !inArg) {
      current.text ??= value;
    } else if (tag === "param") {
      inArg = true;
    }
  }
  return commands;
}
