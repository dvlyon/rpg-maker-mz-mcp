import { z } from "zod";
import { MzError } from "../core/errors.js";
import { mapPath, type Project } from "../core/project.js";
import { ProjectIndex } from "../core/project-index.js";
import { eventRefs, recordRefs, type Ref } from "../core/references.js";
import { assertStructure, COMMAND_TYPES, compileCommands } from "../events/compiler.js";
import { decompile } from "../events/decompiler.js";
import { decodePage, encodePage, pageInput, requirePage } from "../events/pages.js";
import { checkStructure, parseTree } from "../events/structure.js";
import type { RawCommand } from "../schemas/common.js";
import type { DbRecord } from "../schemas/database.js";
import type { MapEvent, MzMap } from "../schemas/map.js";
import type { Json } from "../utils/objects.js";
import { allowMissingAssets, idInput, requireEvent, requireInside } from "./shared.js";
import { defineTool } from "./tool.js";

const coordinate = z.number().int().min(0).max(255);

const commandsInput = z
  .array(z.looseObject({ type: z.enum(COMMAND_TYPES as [string, ...string[]]) }))
  .describe(
    'High-level commands. Each has a "type" plus its own fields, e.g. {"type":"show_text","text":"Hello!","speaker":"Guard"}, {"type":"transfer_player","map_id":2,"x":5,"y":8}, {"type":"conditional_branch","condition":{"kind":"switch","id":1},"then":[...],"else":[...]}. Call get_schema_reference with topic "event_commands" for the fields of each type.',
  );

const targetInput = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("map_event"), map_id: idInput, event_id: idInput, page: idInput.default(1) }),
    z.strictObject({ kind: z.literal("common_event"), id: idInput }),
    z.strictObject({ kind: z.literal("troop"), id: idInput, page: idInput.default(1) }),
  ])
  .describe("Whose command list to change. Pages are numbered from 1.");

/** A command list with what is needed to check and save a changed version of it. */
interface ListTarget {
  label: string;
  list: RawCommand[];
  mapId?: number;
  prepare(index: ProjectIndex, list: RawCommand[]): { refs: Ref[]; previousRefs: Ref[]; change: { path: string; json: unknown } };
}

async function loadTarget(project: Project, target: z.output<typeof targetInput>): Promise<ListTarget> {
  if (target.kind === "map_event") {
    const { map_id, event_id, page } = target;
    const map = await project.readMap(map_id);
    const event = requireEvent(map, map_id, event_id);
    return {
      label: `map ${map_id} event ${event_id} page ${page}`,
      list: requirePage(event.pages, page, `Event ${event_id}`).list,
      mapId: map_id,
      prepare: (_index, list) => {
        const next = { ...event, pages: event.pages.map((item, i) => (i === page - 1 ? { ...item, list } : item)) };
        return { refs: eventRefs(next), previousRefs: eventRefs(event), change: { path: mapPath(map_id), json: withEvent(map, next) } };
      },
    };
  }

  const type = target.kind === "troop" ? "Troops" : "CommonEvents";
  const rows = await project.readDatabase(type);
  const record = rows[target.id];
  if (!record) throw new MzError("ENTRY_NOT_FOUND", `${type} ${target.id} does not exist.`, `Create it with upsert_database_entry, or call list_database_entries with type "${type}".`);
  const pages = (record["pages"] ?? []) as (Json & { list: RawCommand[] })[];
  const list = target.kind === "troop" ? requirePage(pages, target.page, `Troop ${target.id}`).list : (record["list"] as RawCommand[]);
  return {
    label: target.kind === "troop" ? `troop ${target.id} page ${target.page}` : `common event ${target.id}`,
    list,
    prepare: (index, nextList) => {
      const next = (target.kind === "troop"
        ? { ...record, pages: pages.map((item, i) => (i === target.page - 1 ? { ...item, list: nextList } : item)) }
        : { ...record, list: nextList }) as DbRecord;
      index.setRecord(type, next);
      const json = [...rows];
      json[target.id] = next;
      return { refs: recordRefs(type, next), previousRefs: recordRefs(type, record), change: { path: `data/${type}.json`, json } };
    },
  };
}

function withEvent(map: MzMap, event: MapEvent): MzMap {
  const events = map.events.length === 0 ? [null] : [...map.events];
  events[event.id] = event;
  return { ...map, events };
}

/** Replace `removeCount` top-level commands at `index`. Commands outside that span are not touched at all. */
function splice(list: readonly RawCommand[], index: number, removeCount: number, added: readonly RawCommand[]): RawCommand[] {
  const nodes = parseTree(list);
  if (index > nodes.length) {
    throw new MzError("INDEX_OUT_OF_RANGE", `index ${index} is past the end; the list has ${nodes.length} top-level commands.`, "Use the position of a top-level command in get_event, counting from 0, or mode append.");
  }
  const terminator = Math.max(0, list.length - 1);
  const start = nodes[index]?.start ?? terminator;
  const end = removeCount === 0 ? start : (nodes[Math.min(index + removeCount, nodes.length) - 1]?.end ?? terminator);
  return [...list.slice(0, start), ...added, ...list.slice(end)];
}

export const eventTools = [
  defineTool({
    name: "get_event",
    title: "Read an event",
    description: "Get an event's pages with conditions, image, trigger, movement and readable commands. Command fields that hold their default value are left out. Pages have the same shape upsert_event accepts. Commands without a readable form appear as raw.",
    input: z.strictObject({
      map_id: idInput,
      event_id: idInput,
      page: idInput.optional().describe("Only this page, numbered from 1"),
    }),
    effect: "read",
    run: async ({ map_id, event_id, page }, { project }) => {
      const event = requireEvent(await project.readMap(map_id), map_id, event_id);
      const pages = page === undefined ? event.pages : [requirePage(event.pages, page, `Event ${event_id}`)];
      return {
        map_id, id: event.id, name: event.name, x: event.x, y: event.y, ...(event.note ? { note: event.note } : {}),
        page_count: event.pages.length, ...(page === undefined ? {} : { page }),
        pages: pages.map(decodePage),
      };
    },
  }),
  defineTool({
    name: "upsert_event",
    title: "Create or update an event",
    description:
      "Create an event at x, y (omit event_id) or update one (pass event_id). On update, omitted fields are kept, and pages are matched by position: the first listed page changes page 1, and so on. Creating an event where one with the same name already stands updates that event, so a repeated call is safe. Includes commands per page; use add_event_commands to add to an existing list.",
    input: z.strictObject({
      map_id: idInput,
      event_id: idInput.optional(),
      x: coordinate.optional().describe("Required when creating"),
      y: coordinate.optional().describe("Required when creating"),
      name: z.string().optional(),
      note: z.string().optional(),
      pages: z.array(pageInput).min(1).max(20).optional(),
      replace_pages: z.boolean().default(false).describe("Discard all existing pages and use only the given ones"),
      allow_overlap: z.boolean().default(false).describe("Allow creating a second event on an occupied tile"),
      allow_missing_assets: allowMissingAssets,
    }),
    effect: "destructive",
    run: async (args, { project }) => {
      const { map_id, pages = [] } = args;
      const map = await project.readMap(map_id);
      let existing = args.event_id === undefined ? undefined : requireEvent(map, map_id, args.event_id);
      if (!existing) {
        if (args.x === undefined || args.y === undefined) {
          throw new MzError("INVALID_ARGUMENTS", "x and y are required to create an event.", "Pass event_id instead to update an existing one.");
        }
        const here = map.events.filter((event) => event !== null && event.x === args.x && event.y === args.y) as MapEvent[];
        existing = args.allow_overlap ? undefined : here.find((event) => event.name === args.name);
        if (!existing && here.length > 0 && !args.allow_overlap) {
          throw new MzError(
            "TILE_OCCUPIED", `There is already an event at (${args.x}, ${args.y}) on map ${map_id}.`,
            "Pass its event_id to update it, choose another tile, or pass allow_overlap: true.", here.map(({ id, name }) => ({ id, name })),
          );
        }
      }
      if (args.replace_pages && pages.length === 0) throw new MzError("INVALID_ARGUMENTS", "replace_pages needs at least one page in pages.");

      const gap = map.events.findIndex((event, i) => i > 0 && event === null);
      const id = existing?.id ?? (gap > 0 ? gap : Math.max(1, map.events.length));
      const kept = args.replace_pages ? [] : (existing?.pages ?? []);
      const count = Math.max(kept.length, pages.length, 1);
      const nextPages = Array.from({ length: count }, (_, i) => {
        const current = kept[i];
        const input = pages[i];
        return input || !current ? encodePage(input ?? {}, current, `pages[${i}]`) : current;
      });
      const event: MapEvent = {
        ...(existing ?? { id, note: "" }),
        id,
        name: args.name ?? existing?.name ?? `EV${String(id).padStart(3, "0")}`,
        note: args.note ?? existing?.note ?? "",
        pages: nextPages,
        x: args.x ?? (existing?.x as number),
        y: args.y ?? (existing?.y as number),
      };
      requireInside(map, event.x, event.y);

      const next = withEvent(map, event);
      const index = await ProjectIndex.load(project);
      index.setMap(map_id, next);
      const tolerated = await index.assertNoNewProblems(eventRefs(event), existing ? eventRefs(existing) : [], { allowMissingAssets: args.allow_missing_assets, mapId: map_id });
      const result = await project.commit(`upsert event ${id} on map ${map_id}`, [{ path: mapPath(map_id), json: next }]);
      return {
        action: existing ? "updated" : "created", map_id, event_id: id, name: event.name, x: event.x, y: event.y, pages: event.pages.length,
        ...(tolerated.length > 0 ? { warnings: tolerated.map(({ message }) => message) } : {}), ...result,
      };
    },
  }),
  defineTool({
    name: "add_event_commands",
    title: "Add or replace event commands",
    description:
      'Compile high-level commands and write them to a map event page, a common event or a troop page. mode "append" adds to the end, "insert" adds before the top-level command at index (and first removes remove_count commands there, so it can also replace or delete), "replace_all" replaces the whole list.',
    input: z.strictObject({
      target: targetInput,
      commands: commandsInput,
      mode: z.enum(["append", "insert", "replace_all"]).default("append"),
      index: z.number().int().min(0).optional().describe("insert: zero-based position among the top-level commands shown by get_event"),
      remove_count: z.number().int().min(0).default(0).describe("insert: how many top-level commands to remove at index; a block counts as one"),
      allow_missing_assets: allowMissingAssets,
    }),
    effect: "destructive",
    run: async ({ target, commands, mode, index: position, remove_count, allow_missing_assets }, { project }) => {
      if ((mode === "insert") !== (position !== undefined) || (mode !== "insert" && remove_count > 0)) {
        throw new MzError("INVALID_ARGUMENTS", 'index is required for mode "insert", and index and remove_count are only valid there.');
      }
      const compiled = compileCommands(commands);
      const owner = await loadTarget(project, target);
      let list: RawCommand[];
      if (mode === "replace_all") {
        list = [...compiled, { code: 0, indent: 0, parameters: [] }];
      } else {
        const damage = checkStructure(owner.list).filter(({ severity }) => severity === "error");
        if (damage.length > 0) {
          throw new MzError("DAMAGED_COMMAND_LIST", `The existing commands of ${owner.label} are damaged, so nothing can be added safely.`, 'Read them, then write a corrected list with mode "replace_all".', damage.slice(0, 10));
        }
        list = splice(owner.list, position ?? parseTree(owner.list).length, remove_count, compiled);
      }
      assertStructure(list, owner.label);

      const index = await ProjectIndex.load(project);
      const { refs, previousRefs, change } = owner.prepare(index, list);
      const tolerated = await index.assertNoNewProblems(refs, previousRefs, {
        allowMissingAssets: allow_missing_assets, ...(owner.mapId === undefined ? {} : { mapId: owner.mapId }),
      });
      const result = await project.commit(`edit commands of ${owner.label}`, [change]);
      return {
        target: owner.label, raw_commands_written: compiled.length, top_level_commands: decompile(list).commands.length,
        ...(tolerated.length > 0 ? { warnings: tolerated.map(({ message }) => message) } : {}), ...result,
      };
    },
  }),
  defineTool({
    name: "delete_event",
    title: "Delete an event",
    description: "Remove an event from a map. Refused while other events on the map refer to it, unless force is true.",
    input: z.strictObject({ map_id: idInput, event_id: idInput, force: z.boolean().default(false) }),
    effect: "destructive",
    run: async ({ map_id, event_id, force }, { project }) => {
      const map = await project.readMap(map_id);
      const event = requireEvent(map, map_id, event_id);
      const index = await ProjectIndex.load(project);
      const users = (await index.findReferences("map_event", event_id, map_id)).filter(({ source }) => source.id !== event_id);
      if (users.length > 0 && !force) {
        throw new MzError("EVENT_IN_USE", `Event ${event_id} "${event.name}" is used by ${users.length} other event(s). Nothing was deleted.`, "Change those events first, or pass force: true.", users.slice(0, 20).map(({ source }) => source.label));
      }
      const events = [...map.events];
      events[event_id] = null;
      const result = await project.commit(`delete event ${event_id} on map ${map_id}`, [{ path: mapPath(map_id), json: { ...map, events } }]);
      return { deleted: true, map_id, event_id, name: event.name, ...(users.length > 0 ? { dangling_references: users.map(({ source }) => source.label) } : {}), ...result };
    },
  }),
];
