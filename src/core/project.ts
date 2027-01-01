import { stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { rm } from "node:fs/promises";
import type { DatabaseType, DbRecord } from "../schemas/database.js";
import { checkTextFile, schemaForFile } from "../schemas/files.js";
import type { MapInfo, MzMap } from "../schemas/map.js";
import type { MzSystem } from "../schemas/system.js";
import { matchTextStyle, stringifyMz } from "../utils/mz-json.js";
import { formatIssues, type FieldIssue } from "../utils/zod.js";
import { BackupStore } from "./backups.js";
import { MzError } from "./errors.js";
import { readTextIfExists, writeFilesAtomic } from "./files.js";

export interface ProjectOptions {
  backups: boolean;
  backupDirectory?: string;
  backupLimit: number;
}

export type Change = { path: string; json: unknown } | { path: string; text: string };

export interface CommitResult {
  files_written: string[];
  backup_id?: string;
  /** Schema problems that were already in the file and were left as they were. */
  preexisting_issues?: FieldIssue[];
}

export function mapPath(mapId: number): string {
  return `data/Map${String(mapId).padStart(3, "0")}.json`;
}

export class Project {
  readonly backups: BackupStore;
  private queue: Promise<unknown> = Promise.resolve();
  /** What the current operation has read, to detect edits made by other programs before it writes. */
  private seen = new Map<string, string | undefined>();

  private constructor(
    readonly root: string,
    readonly options: ProjectOptions,
  ) {
    this.backups = new BackupStore(options.backupDirectory ?? join(root, ".rmmz-mcp", "backups"), options.backupLimit);
  }

  static async open(path: string, options: ProjectOptions): Promise<Project> {
    let root = resolve(path);
    if (basename(root).toLowerCase() === "game.rmmzproject") root = dirname(root);
    const exists = async (relative: string): Promise<boolean> =>
      stat(join(root, relative)).then(() => true, () => false);
    if (!(await exists("."))) {
      throw new MzError("PROJECT_NOT_FOUND", `The folder "${root}" does not exist.`, "Pass the absolute path of the folder that contains game.rmmzproject.");
    }
    const missing: string[] = [];
    for (const file of ["game.rmmzproject", "data/System.json"]) if (!(await exists(file))) missing.push(file);
    if (missing.length > 0) {
      throw new MzError(
        "NOT_AN_MZ_PROJECT",
        `"${root}" is not an RPG Maker MZ project: ${missing.join(" and ")} not found.`,
        "Pass the folder that directly contains game.rmmzproject and data/, not one of its subfolders or a deployed build.",
      );
    }
    return new Project(root, options);
  }

  /** Run one operation at a time, so that each read-modify-write cycle sees a consistent project. */
  exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      this.seen = new Map();
      try {
        return await operation();
      } finally {
        this.seen.clear();
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  resolve(relative: string): string {
    return join(this.root, relative);
  }

  async readText(path: string): Promise<string | undefined> {
    const text = await readTextIfExists(this.resolve(path));
    if (!this.seen.has(path)) this.seen.set(path, text);
    return text;
  }

  async readJson(path: string): Promise<unknown> {
    const text = await this.readText(path);
    if (text === undefined) {
      throw new MzError("FILE_NOT_FOUND", `${path} does not exist in the project.`, "Run validate_project to see what is missing. Saving the project in the RPG Maker MZ editor recreates standard data files.");
    }
    return parseJson(path, text);
  }

  async readSystem(): Promise<MzSystem> {
    return this.readShaped<MzSystem>("data/System.json");
  }

  async readDatabase(type: DatabaseType): Promise<(DbRecord | null)[]> {
    return this.readShaped<(DbRecord | null)[]>(`data/${type}.json`, true);
  }

  async readMapInfos(): Promise<(MapInfo | null)[]> {
    return this.readShaped<(MapInfo | null)[]>("data/MapInfos.json", true);
  }

  async readMap(mapId: number): Promise<MzMap> {
    const info = (await this.readMapInfos())[mapId];
    if (!info) {
      throw new MzError("MAP_NOT_FOUND", `Map ${mapId} does not exist.`, "Call list_maps to see valid map ids, or create_map to add one.");
    }
    return this.readShaped<MzMap>(mapPath(mapId));
  }

  /**
   * Read a file and check only its outermost shape. Deeper problems do not block
   * reading, so an agent can still inspect and repair a damaged project.
   */
  private async readShaped<T>(path: string, array = false): Promise<T> {
    const value = await this.readJson(path);
    const ok = array ? Array.isArray(value) : typeof value === "object" && value !== null && !Array.isArray(value);
    if (!ok) {
      throw new MzError("MALFORMED_FILE", `${path} should contain a JSON ${array ? "array" : "object"}.`, "Restore the file from a backup or re-save the project in the RPG Maker MZ editor.");
    }
    return value as T;
  }

  /**
   * Validate every change, snapshot the files about to be replaced, then write
   * them all or none. Nothing touches the disk until every file has passed.
   */
  async commit(operation: string, changes: readonly Change[]): Promise<CommitResult> {
    const writes: { path: string; text: string; previous: string | undefined }[] = [];
    const preexisting: FieldIssue[] = [];
    for (const change of changes) {
      const previous = await readTextIfExists(this.resolve(change.path));
      if (this.seen.has(change.path) && this.seen.get(change.path) !== previous) {
        throw new MzError("CONCURRENT_MODIFICATION", `${change.path} was changed by another program while this call was running. Nothing was written.`, "Retry the call; it will use the new contents.");
      }
      let text: string;
      if ("text" in change) {
        checkTextFile(change.path, change.text);
        text = change.text;
      } else {
        preexisting.push(...checkSchema(change.path, change.json, previous));
        text = matchTextStyle(stringifyMz(change.json), previous);
      }
      if (text !== previous) writes.push({ path: change.path, text, previous });
    }
    const result: CommitResult = { files_written: writes.map(({ path }) => path) };
    if (preexisting.length > 0) result.preexisting_issues = preexisting.slice(0, 10);
    if (writes.length === 0) return result;
    if (this.options.backups) result.backup_id = await this.backups.create(operation, writes);
    await writeFilesAtomic(writes.map((write) => ({ ...write, path: this.resolve(write.path) })));
    return result;
  }

  async restoreBackup(id: string): Promise<{ restored: string[]; removed: string[]; undo_backup_id: string }> {
    const { files } = await this.backups.load(id);
    const current = await Promise.all(
      files.map(async ({ path, text }) => ({ path, text, previous: await readTextIfExists(this.resolve(path)) })),
    );
    // Taken even when automatic backups are off: a restore must itself be reversible.
    const undoId = await this.backups.create(`restore ${id}`, current);
    const restored = current.flatMap((file) => (file.text === undefined ? [] : [{ ...file, text: file.text }]));
    await writeFilesAtomic(restored.map((file) => ({ ...file, path: this.resolve(file.path) })));
    const removed = current.filter((file) => file.text === undefined && file.previous !== undefined);
    for (const { path } of removed) await rm(this.resolve(path), { force: true });
    return { restored: restored.map(({ path }) => path), removed: removed.map(({ path }) => path), undo_backup_id: undoId };
  }
}

export function parseJson(path: string, text: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new MzError("MALFORMED_JSON", `${path} is not valid JSON: ${(error as Error).message}`, "Restore the file with manage_backups or from version control, or re-save the project in the RPG Maker MZ editor.");
  }
}

/**
 * Reject a change that introduces schema violations. Violations already present
 * on disk are returned instead: blocking on them would make a project with two
 * damaged records impossible to repair one record at a time.
 */
function checkSchema(path: string, value: unknown, previous: string | undefined): FieldIssue[] {
  const schema = schemaForFile(path);
  if (!schema) throw new MzError("UNKNOWN_FILE", `Refusing to write ${path}: no schema is defined for it.`);
  const result = schema.safeParse(value);
  if (result.success) return [];
  const issues = formatIssues(result.error);
  let known = new Set<string>();
  if (previous !== undefined) {
    const before = schema.safeParse(parseJson(path, previous));
    if (!before.success) known = new Set(formatIssues(before.error).map((issue) => `${issue.path}|${issue.message}`));
  }
  const introduced = issues.filter((issue) => !known.has(`${issue.path}|${issue.message}`));
  if (introduced.length > 0) {
    throw new MzError("SCHEMA_VIOLATION", `The change would make ${path} invalid. Nothing was written.`, "Correct the listed fields and call the tool again. get_schema_reference shows the expected record shape.", introduced.slice(0, 20));
  }
  return issues;
}
