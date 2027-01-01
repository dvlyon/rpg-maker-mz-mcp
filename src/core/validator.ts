import { readdir } from "node:fs/promises";
import { checkStructure } from "../events/structure.js";
import type { RawCommand } from "../schemas/common.js";
import { DATABASE_TYPES } from "../schemas/database.js";
import { schemaForFile } from "../schemas/files.js";
import { isObject, type Json } from "../utils/objects.js";
import { formatIssues } from "../utils/zod.js";
import { toMzError } from "./errors.js";
import { parsePluginsJs } from "./plugins.js";
import { mapPath, type Project } from "./project.js";
import { ProjectIndex } from "./project-index.js";
import type { Ref } from "./references.js";

export type Severity = "error" | "warning";
export interface Issue {
  severity: Severity;
  code: string;
  file: string;
  location?: string;
  message: string;
  hint?: string;
}

/** Scan the whole project. Reads only; every problem becomes an issue instead of an exception. */
export async function validateProject(project: Project): Promise<Issue[]> {
  const issues: Issue[] = [];
  const index = await ProjectIndex.load(project);

  const mapIds = (index.mapInfos ?? []).flatMap((info, id) => (info && id > 0 ? [id] : []));
  const files: [string, unknown][] = [
    ["data/System.json", index.system],
    ["data/MapInfos.json", index.mapInfos],
    ...DATABASE_TYPES.map((type): [string, unknown] => [`data/${type}.json`, index.database.get(type)]),
  ];
  for (const id of mapIds) files.push([mapPath(id), await index.map(id)]);
  for (const [file, value] of files) if (value !== undefined) checkSchema(file, value, issues);

  for await (const source of index.sources()) {
    for (const ref of source.refs) {
      const problem = await index.check(ref, source.mapId);
      if (problem) {
        issues.push({
          severity: severityOf(ref, problem.code), code: codeOf(ref, problem.code), file: source.file,
          location: `${source.label} > ${ref.path}`, message: problem.message, hint: problem.hint,
        });
      }
    }
  }

  checkCommonLists(index, issues);
  for (const id of mapIds) checkEvents(id, await index.map(id), issues);
  checkMapTree(index, issues);
  await checkOrphanMaps(project, index, issues);
  if (index.system && !index.system.startMapId) {
    issues.push({ severity: "error", code: "no_start_position", file: "data/System.json", message: "No starting map is set; the game cannot start.", hint: "Set start_position with update_system_settings." });
  }
  await checkPlugins(project, issues);

  for (const { file, error } of index.loadErrors) {
    issues.push({ severity: "error", code: error.code.toLowerCase(), file, message: error.message, ...(error.hint ? { hint: error.hint } : {}) });
  }
  return issues.sort((a, b) => Number(a.severity === "warning") - Number(b.severity === "warning"));
}

function severityOf(ref: Ref, code: string): Severity {
  if (ref.kind !== "asset" && (ref.textual || ref.kind === "switch" || ref.kind === "variable")) return "warning";
  return code === "blank_reference" || code === "asset_case_mismatch" ? "warning" : "error";
}

function codeOf(ref: Ref, code: string): string {
  return ref.kind === "map" && code === "missing_reference" ? "broken_map_reference" : code;
}

function checkSchema(file: string, value: unknown, issues: Issue[]): void {
  const result = schemaForFile(file)?.safeParse(value);
  if (!result || result.success) return;
  for (const { path, message } of formatIssues(result.error)) {
    const code = message.startsWith("Index 0") ? "index_zero_not_null" : message.includes("id must equal the index") ? "id_mismatch" : "schema_violation";
    issues.push({ severity: "error", code, file, location: path, message });
  }
}

function checkList(list: unknown, file: string, location: string, issues: Issue[]): void {
  // Lists with malformed entries are already reported by the schema check.
  if (!Array.isArray(list) || !list.every((item) => isObject(item) && Array.isArray(item["parameters"]))) return;
  const commands = list as RawCommand[];
  for (const { index, severity, message } of checkStructure(commands)) {
    issues.push({
      severity, code: message.includes("never closed") ? "unclosed_block" : "command_structure", file,
      location: `${location}[${index}]`, message,
    });
  }
  const labels = new Set(commands.filter(({ code }) => code === 118).map(({ parameters }) => parameters[0]));
  commands.forEach(({ code, parameters }, i) => {
    if (code === 119 && !labels.has(parameters[0])) {
      issues.push({ severity: "warning", code: "missing_label", file, location: `${location}[${i}]`, message: `Jump to label "${String(parameters[0])}", which is not in this command list` });
    }
  });
}

function checkCommonLists(index: ProjectIndex, issues: Issue[]): void {
  for (const record of index.database.get("CommonEvents") ?? []) {
    if (isObject(record)) checkList((record as Json)["list"], "data/CommonEvents.json", `CommonEvents ${record.id} "${record.name}" > list`, issues);
  }
  for (const record of index.database.get("Troops") ?? []) {
    if (!isObject(record)) continue;
    const pages = (record as Json)["pages"];
    (Array.isArray(pages) ? pages : []).forEach((page: unknown, i) => {
      if (isObject(page)) checkList(page["list"], "data/Troops.json", `Troops ${record.id} "${record.name}" > pages[${i}].list`, issues);
    });
  }
}

function checkEvents(mapId: number, map: unknown, issues: Issue[]): void {
  if (!isObject(map) || !Array.isArray(map["events"])) return;
  const file = mapPath(mapId);
  const seen = new Map<unknown, number>();
  (map["events"] as unknown[]).forEach((event, index) => {
    if (!isObject(event)) return;
    const { id, name, x, y } = event;
    const location = `events[${index}] "${String(name)}"`;
    const first = seen.get(id);
    if (first !== undefined) {
      issues.push({ severity: "error", code: "duplicate_event_id", file, location, message: `Event id ${String(id)} is already used by events[${first}]` });
    } else seen.set(id, index);
    if ((x as number) < 0 || (y as number) < 0 || (x as number) >= (map["width"] as number) || (y as number) >= (map["height"] as number)) {
      issues.push({ severity: "error", code: "event_out_of_bounds", file, location, message: `Event is at (${String(x)}, ${String(y)}) but the map is ${String(map["width"])}x${String(map["height"])}` });
    }
    const pages = event["pages"];
    (Array.isArray(pages) ? pages : []).forEach((page: unknown, i) => {
      if (isObject(page)) checkList(page["list"], file, `${location} > pages[${i}].list`, issues);
    });
  });
}

function checkMapTree({ mapInfos = [] }: ProjectIndex, issues: Issue[]): void {
  for (const info of mapInfos) {
    if (!info) continue;
    const visited = new Set<number>([info.id]);
    let parentId = info.parentId;
    while (parentId > 0) {
      const parent = mapInfos[parentId];
      if (!parent || visited.has(parentId)) {
        issues.push({
          severity: "error", code: "invalid_parent_map", file: "data/MapInfos.json", location: `[${info.id}] "${info.name}"`,
          message: parent ? "The map is its own ancestor" : `Parent map ${parentId} does not exist`,
        });
        break;
      }
      visited.add(parentId);
      parentId = parent.parentId;
    }
  }
}

async function checkOrphanMaps(project: Project, { mapInfos }: ProjectIndex, issues: Issue[]): Promise<void> {
  if (!mapInfos) return;
  for (const name of await readdir(project.resolve("data"))) {
    const id = Number(/^Map(\d{3,})\.json$/.exec(name)?.[1]);
    if (id && !mapInfos[id]) {
      issues.push({ severity: "warning", code: "orphan_map_file", file: `data/${name}`, message: `Map ${id} has a file but is not registered in MapInfos.json, so the editor does not show it` });
    }
  }
}

async function checkPlugins(project: Project, issues: Issue[]): Promise<void> {
  const file = "js/plugins.js";
  const text = await project.readText(file);
  if (text === undefined) {
    issues.push({ severity: "warning", code: "file_not_found", file, message: `${file} does not exist` });
    return;
  }
  try {
    for (const { plugin } of parsePluginsJs(text).entries) {
      if (plugin.status && (await project.readText(`js/plugins/${plugin.name}.js`)) === undefined) {
        issues.push({ severity: "error", code: "missing_plugin_file", file, location: plugin.name, message: `Plugin "${plugin.name}" is enabled but js/plugins/${plugin.name}.js does not exist`, hint: "Add the file or turn the plugin off with toggle_plugin." });
      }
    }
  } catch (error) {
    const { code, message, hint } = toMzError(error);
    issues.push({ severity: "error", code: code.toLowerCase(), file, message, ...(hint ? { hint } : {}) });
  }
}
