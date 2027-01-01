import { z } from "zod";
import { ASSET_FOLDER_NAMES, listAssetNames } from "../core/assets.js";
import { MzError } from "../core/errors.js";
import { parsePluginCommands, parsePluginsJs, replacePlugins, type PluginsFile } from "../core/plugins.js";
import type { Project } from "../core/project.js";
import { matches } from "../utils/objects.js";
import { paginate, pagination } from "./shared.js";
import { defineTool } from "./tool.js";

const PLUGINS_JS = "js/plugins.js";

async function readPlugins(project: Project): Promise<PluginsFile> {
  const text = await project.readText(PLUGINS_JS);
  if (text === undefined) {
    throw new MzError("FILE_NOT_FOUND", `${PLUGINS_JS} does not exist.`, "Open the Plugin Manager in the RPG Maker MZ editor and save to create it.");
  }
  return parsePluginsJs(text);
}

export const pluginTools = [
  defineTool({
    name: "list_plugins",
    title: "List plugins",
    description: "List installed plugins in load order with their ON/OFF status. Optionally include parameters, or the plugin commands each one offers for use with the plugin_command event command.",
    input: z.strictObject({
      query: z.string().optional().describe("Only plugins whose name or description contains this text"),
      include_parameters: z.boolean().default(false),
      include_commands: z.boolean().default(false),
    }),
    effect: "read",
    run: async ({ query, include_parameters, include_commands }, { project }) => {
      const { entries } = await readPlugins(project);
      const plugins = [];
      for (const { plugin } of entries) {
        if (query !== undefined && !matches(plugin.name, query) && !matches(plugin.description, query)) continue;
        const source = await project.readText(`js/plugins/${plugin.name}.js`);
        plugins.push({
          name: plugin.name, enabled: plugin.status, description: plugin.description,
          ...(source === undefined ? { file_missing: true } : {}),
          ...(include_parameters ? { parameters: plugin.parameters } : {}),
          ...(include_commands && source !== undefined ? { commands: parsePluginCommands(source) } : {}),
        });
      }
      return { total: entries.length, plugins };
    },
  }),
  defineTool({
    name: "toggle_plugin",
    title: "Turn a plugin on or off",
    description: "Set the ON/OFF status of an installed plugin in js/plugins.js. The rest of the file stays exactly as it was. Does not install new plugins.",
    input: z.strictObject({ name: z.string().min(1).describe("Plugin name as shown by list_plugins"), enabled: z.boolean() }),
    effect: "destructive",
    idempotent: true,
    run: async ({ name, enabled }, { project }) => {
      const file = await readPlugins(project);
      const found = file.entries.flatMap(({ plugin }, i) => (plugin.name === name ? [[i, plugin] as const] : []));
      if (found.length === 0) {
        throw new MzError("PLUGIN_NOT_FOUND", `No plugin named "${name}" is installed.`, "Names are case-sensitive.", { installed: file.entries.map(({ plugin }) => plugin.name) });
      }
      if (enabled && (await project.readText(`js/plugins/${name}.js`)) === undefined) {
        throw new MzError("PLUGIN_FILE_MISSING", `js/plugins/${name}.js does not exist, and enabling it would stop the game at startup.`, "Add the plugin file to js/plugins first.");
      }
      const changes = new Map(found.filter(([, plugin]) => plugin.status !== enabled).map(([i, plugin]) => [i, { ...plugin, status: enabled }]));
      const result = await project.commit(`toggle plugin ${name}`, [{ path: PLUGINS_JS, text: replacePlugins(file, changes) }]);
      return { name, enabled, changed: changes.size > 0, ...result };
    },
  }),
  defineTool({
    name: "list_assets",
    title: "List image and audio files",
    description: "List available asset names, without file extensions, exactly as events and database entries must write them. Without a folder, returns how many files each folder has.",
    input: z.strictObject({
      folder: z.enum(ASSET_FOLDER_NAMES).optional(),
      query: z.string().optional().describe("Only names containing this text"),
      ...pagination,
    }),
    effect: "read",
    run: async ({ folder, query, ...page }, { project }) => {
      if (!folder) {
        const counts = await Promise.all(ASSET_FOLDER_NAMES.map(async (name) => [name, (await listAssetNames(project, name)).length] as const));
        return { folders: Object.fromEntries(counts) };
      }
      const names = await listAssetNames(project, folder);
      return { folder, ...paginate(query === undefined ? names : names.filter((name) => matches(name, query)), page) };
    },
  }),
];
