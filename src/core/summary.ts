import { DATABASE_TYPES, isBlankRecord } from "../schemas/database.js";
import type { Project } from "./project.js";
import { ProjectIndex } from "./project-index.js";

export async function projectSummary(project: Project): Promise<Record<string, unknown>> {
  const index = await ProjectIndex.load(project);
  const { system, mapInfos = [] } = index;
  const core = await project.readText("js/rmmz_core.js");
  const engine = /RPGMAKER_VERSION\s*=\s*["']([^"']+)["']/.exec(core ?? "")?.[1];
  const projectFile = (await project.readText("game.rmmzproject"))?.trim();
  const counts = Object.fromEntries(
    DATABASE_TYPES.map((type) => [
      type, index.database.get(type)?.filter((row) => row && !isBlankRecord(type, row)).length ?? null,
    ]),
  );
  return {
    path: project.root,
    title: system?.gameTitle,
    editor_version: projectFile,
    ...(engine ? { engine_version: engine } : {}),
    locale: system?.locale,
    currency: system?.currencyUnit,
    screen: system?.advanced && {
      width: system.advanced.screenWidth, height: system.advanced.screenHeight,
      ui_width: system.advanced.uiAreaWidth, ui_height: system.advanced.uiAreaHeight,
    },
    start_position: system && {
      map_id: system.startMapId, map_name: mapInfos[system.startMapId]?.name, x: system.startX, y: system.startY,
    },
    starting_party: system?.partyMembers,
    total_maps: mapInfos.filter(Boolean).length,
    database_counts: counts,
    named_switches: system?.switches.filter(Boolean).length,
    named_variables: system?.variables.filter(Boolean).length,
    ...(index.loadErrors.length > 0 ? { unreadable_files: index.loadErrors.map(({ file, error }) => ({ file, error: error.message })) } : {}),
  };
}
