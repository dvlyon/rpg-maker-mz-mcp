import { DATABASE_TYPES, isBlankRecord, type DatabaseType, type DbRecord } from "../schemas/database.js";
import type { MapEvent, MapInfo, MzMap } from "../schemas/map.js";
import type { MzSystem } from "../schemas/system.js";
import { isObject } from "../utils/objects.js";
import { listAssetNames, type AssetFolder } from "./assets.js";
import { MzError, toMzError } from "./errors.js";
import { mapPath, type Project } from "./project.js";
import { covers, eventRefs, KIND_TO_TYPE, mapRefs, recordRefs, systemRefs, type Ref, type RefKind } from "./references.js";

export interface RefProblem {
  code: "missing_reference" | "blank_reference" | "position_out_of_bounds" | "missing_asset" | "asset_case_mismatch";
  message: string;
  hint: string;
}

/** Where a reference was found. */
export interface Source {
  file: string;
  /** For example `Skills 12 "Fire"` or `Map 3 "Cave" > event 5 "Chest"`. */
  label: string;
  type: DatabaseType | "Map" | "MapEvent" | "System";
  id: number;
  mapId?: number;
  refs: Ref[];
}

/**
 * A read-only view of the project used to resolve references. Files that cannot
 * be read are recorded in `loadErrors`; references into them are not judged.
 */
export class ProjectIndex {
  readonly database = new Map<DatabaseType, (DbRecord | null)[]>();
  readonly loadErrors: { file: string; error: MzError }[] = [];
  system: MzSystem | undefined;
  mapInfos: (MapInfo | null)[] | undefined;
  private readonly maps = new Map<number, Promise<MzMap | undefined>>();
  private readonly assets = new Map<AssetFolder, Promise<Set<string>>>();

  private constructor(private readonly project: Project) {}

  static async load(project: Project): Promise<ProjectIndex> {
    const index = new ProjectIndex(project);
    for (const type of DATABASE_TYPES) {
      const rows = await index.attempt(`data/${type}.json`, () => project.readDatabase(type));
      if (rows) index.database.set(type, rows);
    }
    index.system = await index.attempt("data/System.json", () => project.readSystem());
    index.mapInfos = await index.attempt("data/MapInfos.json", () => project.readMapInfos());
    return index;
  }

  /** Replace what the index knows, so that a pending change is checked against its own result. */
  setRecord(type: DatabaseType, record: DbRecord): void {
    const rows = [...(this.database.get(type) ?? [null])];
    rows[record.id] = record;
    this.database.set(type, rows);
  }
  setMap(mapId: number, map: MzMap): void {
    this.maps.set(mapId, Promise.resolve(map));
  }

  map(mapId: number): Promise<MzMap | undefined> {
    let map = this.maps.get(mapId);
    if (!map) {
      map = this.attempt(mapPath(mapId), () => this.project.readMap(mapId));
      this.maps.set(mapId, map);
    }
    return map;
  }

  private assetNames(folder: AssetFolder): Promise<Set<string>> {
    let names = this.assets.get(folder);
    if (!names) {
      names = listAssetNames(this.project, folder).then((list) => new Set(list));
      this.assets.set(folder, names);
    }
    return names;
  }

  private async attempt<T>(file: string, read: () => Promise<T>): Promise<T | undefined> {
    try {
      return await read();
    } catch (error) {
      this.loadErrors.push({ file, error: toMzError(error) });
      return undefined;
    }
  }

  /** Every place in the project that can refer to something else. */
  async *sources(): AsyncGenerator<Source> {
    if (this.system) yield { file: "data/System.json", label: "System", type: "System", id: 0, refs: systemRefs(this.system) };
    for (const [type, rows] of this.database) {
      for (const [id, record] of rows.entries()) {
        if (!isObject(record) || id === 0 || isBlankRecord(type, record as DbRecord)) continue;
        yield {
          file: `data/${type}.json`, label: `${type} ${id} "${String(record.name)}"`, type, id,
          refs: recordRefs(type, record as DbRecord, this.database.get("Classes")),
        };
      }
    }
    for (const [mapId, info] of (this.mapInfos ?? []).entries()) {
      if (!info || mapId === 0) continue;
      const map = await this.map(mapId);
      if (!map) continue;
      const file = mapPath(mapId);
      const label = `Map ${mapId} "${info.name}"`;
      yield { file, label, type: "Map", id: mapId, mapId, refs: mapRefs(map) };
      for (const event of Array.isArray(map.events) ? map.events : []) {
        if (isObject(event)) yield { file, label: `${label} > event ${event.id} "${event.name}"`, type: "MapEvent", id: event.id, mapId, refs: eventRefs(event as MapEvent) };
      }
    }
  }

  /** Why a reference is broken, or undefined when it is fine. */
  async check(ref: Ref, mapId?: number): Promise<RefProblem | undefined> {
    if (ref.kind === "asset") return this.checkAsset(ref.folder, ref.name);
    switch (ref.kind) {
      case "switch":
      case "variable": {
        const names = ref.kind === "switch" ? this.system?.switches : this.system?.variables;
        const last = ref.endId ?? ref.id;
        if (!Array.isArray(names) || last < names.length) return undefined;
        return missing(`${ref.kind} ${last} does not exist (the highest ${ref.kind} id is ${names.length - 1})`,
          `Call manage_switches_and_variables with action "allocate" to create a ${ref.kind}, or "list" to find an existing one.`);
      }
      case "map_event": {
        // Common events and troops run on any map, so their event ids cannot be resolved.
        const map = mapId === undefined ? undefined : await this.map(mapId);
        if (!map || map.events[ref.id]) return undefined;
        return missing(`Event ${ref.id} does not exist on map ${mapId}`, "Call get_map_summary to see the events on this map.");
      }
      case "map": {
        if (!this.mapInfos) return undefined;
        if (!this.mapInfos[ref.id]) return missing(`Map ${ref.id} does not exist`, "Call list_maps to see valid map ids, or create_map to add the map first.");
        const map = ref.position && (await this.map(ref.id));
        if (!ref.position || !map) return undefined;
        const { x, y } = ref.position;
        if (x >= 0 && y >= 0 && x < map.width && y < map.height) return undefined;
        return {
          code: "position_out_of_bounds",
          message: `Position (${x}, ${y}) is outside map ${ref.id}, which is ${map.width}x${map.height}`,
          hint: `Use x 0-${map.width - 1} and y 0-${map.height - 1}.`,
        };
      }
      default: {
        const type = KIND_TO_TYPE[ref.kind];
        const rows = this.database.get(type);
        if (!rows) return undefined;
        const record = rows[ref.id];
        if (!record) return missing(`${type} ${ref.id} does not exist`, `Call list_database_entries with type "${type}" to see valid ids, or create the entry first.`);
        if (!isBlankRecord(type, record)) return undefined;
        return { code: "blank_reference", message: `${type} ${ref.id} is an empty slot`, hint: `Create the entry with upsert_database_entry, or refer to an existing one from list_database_entries.` };
      }
    }
  }

  private async checkAsset(folder: AssetFolder, name: string): Promise<RefProblem | undefined> {
    const folders: AssetFolder[] = folder === "img/enemies" ? ["img/enemies", "img/sv_enemies"] : [folder];
    const available = (await Promise.all(folders.map((item) => this.assetNames(item)))).flatMap((names) => [...names]);
    if (available.includes(name)) return undefined;
    const sameLetters = available.find((other) => other.toLowerCase() === name.toLowerCase());
    if (sameLetters !== undefined) {
      return { code: "asset_case_mismatch", message: `${folder}/${name} exists only as "${sameLetters}"`, hint: `Use "${sameLetters}". Different letter case works on Windows but fails on web, Linux and mobile.` };
    }
    return { code: "missing_asset", message: `${folder}/${name} does not exist`, hint: `Call list_assets with folder "${folder}" to see available names (without extension).` };
  }

  /** Everything that refers to an id. Events are only matched on their own map. */
  async findReferences(kind: RefKind, id: number, mapId?: number): Promise<{ source: Source; refs: Ref[] }[]> {
    const found: { source: Source; refs: Ref[] }[] = [];
    for await (const source of this.sources()) {
      if (kind === "map_event" && source.mapId !== mapId) continue;
      const refs = source.refs.filter((ref) => covers(ref, kind, id));
      if (refs.length > 0) found.push({ source, refs });
    }
    return found;
  }

  /**
   * Throw if a change introduces broken references. Ones that were already in
   * the previous version are ignored, so a record can be improved step by step.
   */
  async assertNoNewProblems(next: readonly Ref[], previous: readonly Ref[], options: { allowMissingAssets: boolean; mapId?: number }): Promise<RefProblem[]> {
    const key = (ref: Ref): string => (ref.kind === "asset" ? `${ref.folder}/${ref.name}` : `${ref.kind}:${ref.id}:${ref.endId ?? ""}:${ref.position?.x ?? ""},${ref.position?.y ?? ""}`);
    const known = new Set(previous.map(key));
    const problems: (RefProblem & { path: string })[] = [];
    const tolerated: RefProblem[] = [];
    for (const ref of next) {
      if (known.has(key(ref))) continue;
      const problem = await this.check(ref, options.mapId);
      if (!problem) continue;
      if (ref.kind === "asset" ? options.allowMissingAssets : ref.textual) tolerated.push(problem);
      else problems.push({ path: ref.path, ...problem });
    }
    if (problems.length > 0) {
      const onlyAssets = problems.every(({ code }) => code === "missing_asset" || code === "asset_case_mismatch");
      throw new MzError(
        "BROKEN_REFERENCES",
        `The change refers to ${problems.length} thing${problems.length === 1 ? "" : "s"} that cannot be found. Nothing was written.`,
        onlyAssets
          ? "Use names from list_assets. If the files will be added later, repeat the call with allow_missing_assets: true."
          : "Create the missing entries first or use existing ids, then call the tool again.",
        problems.slice(0, 20),
      );
    }
    return tolerated;
  }
}

function missing(message: string, hint: string): RefProblem {
  return { code: "missing_reference", message, hint };
}
