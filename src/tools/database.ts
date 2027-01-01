import { z } from "zod";
import { MzError } from "../core/errors.js";
import { ProjectIndex } from "../core/project-index.js";
import { KIND_TO_TYPE, recordRefs, REFERENCE_KINDS, type DbKind } from "../core/references.js";
import { assertStructure } from "../events/compiler.js";
import { decompile } from "../events/decompiler.js";
import type { RawCommand } from "../schemas/common.js";
import { blankRecord, DATABASE_TYPES, EDITABLE_TYPES, isBlankRecord, type DatabaseType, type DbRecord, type EditableType } from "../schemas/database.js";
import { isObject, matches, mergeDeep, type Json } from "../utils/objects.js";
import { allowMissingAssets, idInput, paginate, pagination } from "./shared.js";
import { defineTool } from "./tool.js";

const readableType = z.enum(DATABASE_TYPES);
const editableType = z.enum(EDITABLE_TYPES);

const kindOf = (type: DatabaseType): DbKind =>
  (Object.keys(KIND_TO_TYPE) as DbKind[]).find((kind) => KIND_TO_TYPE[kind] === type) as DbKind;

function requireRecord(rows: readonly (DbRecord | null)[], type: DatabaseType, id: number): DbRecord {
  const record = rows[id];
  if (!record) {
    throw new MzError("ENTRY_NOT_FOUND", `${type} ${id} does not exist (the highest id is ${rows.length - 1}).`, `Call list_database_entries with type "${type}" to see valid ids.`);
  }
  return record;
}

const overview = (type: DatabaseType, record: DbRecord): Json => ({
  id: record.id,
  name: record.name,
  ...(record["note"] ? { note: record["note"] } : {}),
  ...(isBlankRecord(type, record) ? { empty: true } : {}),
});

/** Raw command lists inside a patch must be balanced, like compiled ones. */
function checkLists(type: EditableType, data: Json): void {
  const check = (list: unknown, path: string): void => {
    const wellFormed = Array.isArray(list) && list.every((item) => isObject(item) && Array.isArray(item["parameters"]));
    // Malformed entries are left to schema validation, which explains them better.
    if (wellFormed) assertStructure(list as RawCommand[], path);
  };
  if (type === "CommonEvents") check(data["list"], "data.list");
  if (type === "Troops" && Array.isArray(data["pages"])) {
    data["pages"].forEach((page: unknown, i) => isObject(page) && check(page["list"], `data.pages[${i}].list`));
  }
}

function withDecodedCommands(type: DatabaseType, record: DbRecord): Json {
  const decode = (owner: Json): Json => {
    const { list, ...rest } = owner;
    return { ...rest, ...decompile(list as RawCommand[]) };
  };
  if (type === "CommonEvents") return decode(record);
  if (type === "Troops") return { ...record, pages: (record["pages"] as Json[]).map(decode) };
  return record;
}

/** First untouched slot that nothing refers to, else a new one at the end. */
async function freeId(rows: readonly (DbRecord | null)[], type: EditableType, index: ProjectIndex): Promise<number> {
  for (let id = 1; id < rows.length; id++) {
    const record = rows[id];
    if (record && !isBlankRecord(type, record)) continue;
    if ((await index.findReferences(kindOf(type), id)).length === 0) return id;
  }
  return Math.max(1, rows.length);
}

export const databaseTools = [
  defineTool({
    name: "list_database_entries",
    title: "List database entries",
    description: "List entries of one database type as id, name and note. Use get_database_entry for the full data of one entry.",
    input: z.strictObject({
      type: readableType,
      query: z.string().optional().describe("Only entries whose name or note contains this text"),
      ...pagination,
    }),
    effect: "read",
    run: async ({ type, query, ...page }, { project }) => {
      const rows = (await project.readDatabase(type)).filter((row): row is DbRecord => row !== null);
      const found = query === undefined ? rows : rows.filter((row) => matches(row.name, query) || matches(row["note"], query));
      return { type, ...paginate(found.map((row) => overview(type, row)), page) };
    },
  }),
  defineTool({
    name: "search_database",
    title: "Search the database",
    description: "Find entries by text across all database types at once. Searches names, notes and descriptions.",
    input: z.strictObject({
      query: z.string().min(1),
      types: z.array(readableType).optional().describe("Limit the search to these types"),
      ...pagination,
    }),
    effect: "read",
    run: async ({ query, types, ...page }, { project }) => {
      const results: Json[] = [];
      for (const type of types ?? DATABASE_TYPES) {
        for (const row of await project.readDatabase(type)) {
          if (!row) continue;
          const fields = ["name", "nickname", "description", "profile", "note"].filter((field) => matches(row[field], query));
          if (fields.length > 0) results.push({ type, id: row.id, name: row.name, matched: fields });
        }
      }
      return paginate(results, page);
    },
  }),
  defineTool({
    name: "get_database_entry",
    title: "Read a database entry",
    description: "Get the full data of one database entry, in RPG Maker's own JSON format. Class entries are long; use fields to get only what you need.",
    input: z.strictObject({
      type: readableType,
      id: idInput,
      fields: z.array(z.string()).optional().describe('Return only these top-level fields, e.g. ["name", "traits"]'),
      decode_commands: z.boolean().default(false).describe("For CommonEvents and Troops: return readable commands instead of raw command lists"),
    }),
    effect: "read",
    run: async ({ type, id, fields, decode_commands }, { project }) => {
      const record = requireRecord(await project.readDatabase(type), type, id);
      const shown = decode_commands ? withDecodedCommands(type, record) : record;
      return { type, entry: fields ? Object.fromEntries(Object.entries(shown).filter(([key]) => key === "id" || fields.includes(key))) : shown };
    },
  }),
  defineTool({
    name: "upsert_database_entry",
    title: "Create or update a database entry",
    description:
      'Create an entry (omit id) or update one (pass id). "data" uses RPG Maker\'s own field names; call get_schema_reference with the type as topic to see them. On update, omitted fields are kept, objects are merged, and arrays are replaced as a whole. On create, omitted fields get the editor\'s defaults. To write event commands of CommonEvents and Troops, use add_event_commands.',
    input: z.strictObject({
      type: editableType,
      id: idInput.optional().describe("Omit to create a new entry with a free id"),
      data: z.looseObject({ name: z.string().optional() }),
      allow_missing_assets: allowMissingAssets,
    }),
    effect: "destructive",
    run: async ({ type, id, data, allow_missing_assets }, { project }) => {
      const rows = await project.readDatabase(type);
      const index = await ProjectIndex.load(project);
      if (data["id"] !== undefined && data["id"] !== id) {
        throw new MzError("ID_MISMATCH", "data.id differs from the id argument.", "Remove id from data; the id argument decides which entry is written.");
      }
      if (id !== undefined && id > rows.length) {
        throw new MzError("ID_OUT_OF_RANGE", `${type} ${id} would leave a gap; the next new id is ${rows.length}.`, "Omit id to let the server pick a free one.");
      }
      checkLists(type, data);

      const targetId = id ?? (await freeId(rows, type, index));
      const existing = rows[targetId] ?? undefined;
      const created = !existing || isBlankRecord(type, existing);
      if (created && !data.name) throw new MzError("NAME_REQUIRED", `A new ${type} entry needs data.name.`);
      const base = existing ?? blankRecord(type, targetId);
      const next = mergeDeep(base, { ...data, id: targetId }) as DbRecord;

      const warnings: string[] = [];
      const unknown = Object.keys(data).filter((field) => !Object.hasOwn(base, field) && !Object.hasOwn(blankRecord(type, 1), field));
      if (unknown.length > 0) warnings.push(`Stored fields RPG Maker does not know: ${unknown.join(", ")}. Check the spelling unless a plugin uses them.`);
      const twin = created && rows.find((row) => row && row.id !== targetId && row.name === next.name);
      if (twin) warnings.push(`${type} ${twin.id} has the same name.`);

      index.setRecord(type, next);
      const classes = index.database.get("Classes");
      const tolerated = await index.assertNoNewProblems(
        recordRefs(type, next, classes), existing && !created ? recordRefs(type, existing, classes) : [], { allowMissingAssets: allow_missing_assets },
      );
      warnings.push(...tolerated.map(({ message }) => message));

      const nextRows = rows.length === 0 ? [null] : [...rows];
      nextRows[targetId] = next;
      const result = await project.commit(`upsert ${type} ${targetId}`, [{ path: `data/${type}.json`, json: nextRows }]);
      return { action: created ? "created" : "updated", type, id: targetId, name: next.name, ...(warnings.length > 0 ? { warnings } : {}), ...result };
    },
  }),
  defineTool({
    name: "delete_database_entry",
    title: "Delete a database entry",
    description: "Clear an entry. The slot stays as an empty entry, like the editor's Clear command, so other ids do not move. Refused while anything still refers to the entry, unless force is true.",
    input: z.strictObject({
      type: editableType,
      id: idInput,
      force: z.boolean().default(false).describe("Delete even though references will be left pointing at an empty entry"),
    }),
    effect: "destructive",
    idempotent: true,
    run: async ({ type, id, force }, { project }) => {
      const rows = await project.readDatabase(type);
      const record = requireRecord(rows, type, id);
      if (isBlankRecord(type, record)) return { deleted: false, type, id, message: "The entry was already empty." };

      const index = await ProjectIndex.load(project);
      const references = (await index.findReferences(kindOf(type), id))
        .filter(({ source }) => !(source.type === type && source.id === id))
        .map(({ source, refs }) => ({ source: source.label, paths: refs.slice(0, 5).map(({ path }) => path) }));
      if (references.length > 0 && !force) {
        throw new MzError(
          "ENTRY_IN_USE", `${type} ${id} "${record.name}" is used in ${references.length} place${references.length === 1 ? "" : "s"}. Nothing was deleted.`,
          "Change those places first, or pass force: true to delete anyway and leave them pointing at an empty entry.", references.slice(0, 20),
        );
      }
      const nextRows = [...rows];
      nextRows[id] = blankRecord(type, id);
      const result = await project.commit(`delete ${type} ${id}`, [{ path: `data/${type}.json`, json: nextRows }]);
      return { deleted: true, type, id, name: record.name, ...(references.length > 0 ? { dangling_references: references.slice(0, 20) } : {}), ...result };
    },
  }),
  defineTool({
    name: "find_references",
    title: "Find where something is used",
    description: "List every place that refers to a database entry, map, switch, variable or map event. Uses inside scripts are only found when written as $gameSwitches.value(5) or similar.",
    input: z.strictObject({
      kind: z.enum(REFERENCE_KINDS),
      id: idInput,
      map_id: idInput.optional().describe("Required for map_event: the map the event is on"),
      ...pagination,
    }),
    effect: "read",
    run: async ({ kind, id, map_id, ...page }, { project }) => {
      if (kind === "map_event" && map_id === undefined) throw new MzError("INVALID_ARGUMENTS", "map_id is required when kind is map_event.");
      const index = await ProjectIndex.load(project);
      const found = await index.findReferences(kind, id, map_id);
      return paginate(found.map(({ source, refs }) => ({ source: source.label, file: source.file, paths: refs.map(({ path }) => path) })), page);
    },
  }),
];
