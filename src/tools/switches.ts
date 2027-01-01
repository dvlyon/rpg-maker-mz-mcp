import { z } from "zod";
import { MzError } from "../core/errors.js";
import type { Project } from "../core/project.js";
import { ProjectIndex } from "../core/project-index.js";
import { matches } from "../utils/objects.js";
import { idInput, paginate, pagination } from "./shared.js";
import { defineTool } from "./tool.js";

/** Ids that events or scripts use even though nobody named them. */
async function usedIds(project: Project, kind: "switch" | "variable"): Promise<Set<number>> {
  const used = new Set<number>();
  for await (const { refs } of (await ProjectIndex.load(project)).sources()) {
    for (const ref of refs) {
      if (ref.kind === kind) for (let id = ref.id; id <= (ref.endId ?? ref.id); id++) used.add(id);
    }
  }
  return used;
}

export const switchTools = [
  defineTool({
    name: "manage_switches_and_variables",
    title: "Switches and variables",
    description:
      'Work with the game\'s named switches (ON/OFF) and variables (numbers). "list" shows named ones. "rename" sets the name of one id. "allocate" finds free ids (unnamed and not used by any event), names them and returns them; allocating a name that already exists returns the existing id.',
    input: z.strictObject({
      action: z.enum(["list", "rename", "allocate"]),
      kind: z.enum(["switch", "variable"]),
      id: idInput.optional().describe("rename: which id"),
      name: z.string().optional().describe("rename: the new name; empty to clear it"),
      names: z.array(z.string().min(1)).min(1).max(100).optional().describe("allocate: one name per new switch or variable"),
      query: z.string().optional().describe("list: only names containing this text"),
      include_unnamed: z.boolean().default(false).describe("list: include unnamed ids"),
      ...pagination,
    }),
    effect: "write",
    idempotent: true,
    run: async (args, { project }) => {
      const system = await project.readSystem();
      const key = args.kind === "switch" ? "switches" : "variables";
      const current = system[key];
      const highest = current.length - 1;

      if (args.action === "list") {
        const entries = current
          .map((name, id) => ({ id, name: name ?? "" }))
          .filter(({ id, name }) => id > 0 && (name !== "" || args.include_unnamed) && (args.query === undefined || matches(name, args.query)));
        return { kind: args.kind, highest_id: highest, ...paginate(entries, args) };
      }

      const next = [...current];
      const save = () => project.commit(`${args.action} ${args.kind}`, [{ path: "data/System.json", json: { ...system, [key]: next } }]);

      if (args.action === "rename") {
        if (args.id === undefined || args.name === undefined) {
          throw new MzError("INVALID_ARGUMENTS", "rename needs both id and name.");
        }
        if (args.id > highest) {
          throw new MzError("ID_OUT_OF_RANGE", `${args.kind} ${args.id} does not exist; the highest id is ${highest}.`, 'Use action "allocate" to add more.');
        }
        next[args.id] = args.name;
        return { id: args.id, name: args.name, previous_name: current[args.id] ?? "", ...(await save()) };
      }

      if (!args.names) throw new MzError("INVALID_ARGUMENTS", "allocate needs names.", 'For example {"action":"allocate","kind":"switch","names":["Door opened"]}.');
      const used = await usedIds(project, args.kind);
      const allocated = args.names.map((name) => {
        const existing = next.indexOf(name);
        if (existing > 0) return { id: existing, name, created: false };
        let id = 1;
        while (next[id] || used.has(id)) id++;
        // Fill any gap so the array stays dense, as the editor expects.
        for (let i = next.length; i < id; i++) next[i] = "";
        next[id] = name;
        return { id, name, created: true };
      });
      return { kind: args.kind, allocated, ...(await save()) };
    },
  }),
];
