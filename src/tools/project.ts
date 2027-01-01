import { z } from "zod";
import { MzError } from "../core/errors.js";
import { ProjectIndex } from "../core/project-index.js";
import { systemRefs } from "../core/references.js";
import { projectSummary } from "../core/summary.js";
import { idInput } from "./shared.js";
import { defineTool } from "./tool.js";

const screenSide = z.number().int().min(1).max(8192);

export const projectTools = [
  defineTool({
    name: "set_project",
    title: "Open a project",
    description: "Choose the RPG Maker MZ project that all other tools work on. Only needed when the server was started without a project path, or to switch projects.",
    input: z.strictObject({ path: z.string().min(1).describe("Absolute path of the folder containing game.rmmzproject and data/") }),
    effect: "write",
    idempotent: true,
    needsProject: false,
    run: async ({ path }, { session }) => projectSummary(await session.open(path)),
  }),
  defineTool({
    name: "get_project_info",
    title: "Project overview",
    description: "Get the game title, versions, screen size, start position, starting party, number of maps and number of entries per database type. A good first call.",
    input: z.strictObject({}),
    effect: "read",
    run: (_args, { project }) => projectSummary(project),
  }),
  defineTool({
    name: "update_system_settings",
    title: "Change system settings",
    description: "Change the game title, currency, player start position, starting party or screen size. Omitted settings keep their value.",
    input: z.strictObject({
      title: z.string().optional(),
      currency: z.string().optional().describe('Currency unit, e.g. "G"'),
      start_position: z.strictObject({ map_id: idInput, x: z.number().int().min(0), y: z.number().int().min(0) }).optional(),
      starting_party: z.array(idInput).optional().describe("Actor ids in order; replaces the current starting party"),
      screen: z.strictObject({
        width: screenSide, height: screenSide,
        ui_width: screenSide.optional().describe("Width of the area for windows; defaults to the current value, limited to the screen width"),
        ui_height: screenSide.optional(),
      }).optional(),
    }),
    effect: "destructive",
    idempotent: true,
    run: async ({ title, currency, start_position, starting_party, screen }, { project }) => {
      const system = await project.readSystem();
      const next = structuredClone(system);
      if (title !== undefined) next.gameTitle = title;
      if (currency !== undefined) next.currencyUnit = currency;
      if (start_position) Object.assign(next, { startMapId: start_position.map_id, startX: start_position.x, startY: start_position.y });
      if (starting_party) next.partyMembers = starting_party;
      if (screen) {
        const { width, height, ui_width, ui_height } = screen;
        if ((ui_width ?? 0) > width || (ui_height ?? 0) > height) {
          throw new MzError("INVALID_SCREEN", "The UI area cannot be larger than the screen.", "Lower ui_width/ui_height or omit them.");
        }
        next.advanced = {
          ...next.advanced,
          screenWidth: width, screenHeight: height,
          uiAreaWidth: ui_width ?? Math.min(next.advanced?.uiAreaWidth ?? width, width),
          uiAreaHeight: ui_height ?? Math.min(next.advanced?.uiAreaHeight ?? height, height),
        };
      }
      const index = await ProjectIndex.load(project);
      await index.assertNoNewProblems(systemRefs(next), systemRefs(system), { allowMissingAssets: true });
      const result = await project.commit("update_system_settings", [{ path: "data/System.json", json: next }]);
      return {
        title: next.gameTitle, currency: next.currencyUnit,
        start_position: { map_id: next.startMapId, x: next.startX, y: next.startY },
        starting_party: next.partyMembers, screen: next.advanced, ...result,
      };
    },
  }),
  defineTool({
    name: "manage_backups",
    title: "List or restore backups",
    description: "Every write first saves the files it changes. \"list\" shows those snapshots, newest first. \"restore\" puts one snapshot's files back exactly as they were, which also undoes later changes to the same files; the state before the restore is saved too.",
    input: z.strictObject({
      action: z.enum(["list", "restore"]),
      backup_id: z.string().optional().describe("Required for restore"),
    }),
    effect: "destructive",
    run: async ({ action, backup_id }, { project }) => {
      if (action === "list") {
        const backups = await project.backups.list();
        return { automatic_backups: project.options.backups, backups: backups.map(({ id, operation, created_at, files }) => ({ id, operation, created_at, files: files.map(({ path }) => path) })) };
      }
      if (backup_id === undefined) throw new MzError("INVALID_ARGUMENTS", "backup_id is required to restore.", 'Call manage_backups with action "list" first.');
      return project.restoreBackup(backup_id);
    },
  }),
];
