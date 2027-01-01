import type { z } from "zod";
import { parsePluginsJs } from "../core/plugins.js";
import { databaseFileSchemas, type DatabaseType } from "./database.js";
import { mapInfosSchema, mapSchema } from "./map.js";
import { systemSchema } from "./system.js";

/** The schema for a data file, by project-relative path. Undefined if the file is not a known type. */
export function schemaForFile(path: string): z.ZodType | undefined {
  const name = /^data\/(\w+)\.json$/.exec(path)?.[1];
  if (name === undefined) return undefined;
  if (name === "System") return systemSchema;
  if (name === "MapInfos") return mapInfosSchema;
  if (/^Map\d{3,}$/.test(name)) return mapSchema;
  return databaseFileSchemas[name as DatabaseType];
}

/** Parse a non-JSON project file, throwing when it is malformed. */
export function checkTextFile(path: string, text: string): void {
  if (path === "js/plugins.js") parsePluginsJs(text);
}
