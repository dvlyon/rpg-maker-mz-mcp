import { projectSummary } from "../core/summary.js";
import type { Session } from "../tools/tool.js";
import { commandOverview } from "./reference.js";

interface Resource {
  uri: string;
  name: string;
  description: string;
  read(session: Session): Promise<unknown>;
}

export const RESOURCES: Resource[] = [
  {
    uri: "rmmz://project/summary",
    name: "Project summary",
    description: "Game title, versions, resolution, start position, number of maps and database counts.",
    read: (session) => session.project.exclusive(() => projectSummary(session.project)),
  },
  {
    uri: "rmmz://system/switches-and-variables",
    name: "Switches and variables",
    description: "Names of all named switches and variables by id.",
    read: (session) =>
      session.project.exclusive(async () => {
        const { switches, variables } = await session.project.readSystem();
        const named = (list: (string | null)[]) => Object.fromEntries(list.flatMap((name, id) => (name ? [[id, name]] : [])));
        return {
          switches: { highest_id: switches.length - 1, named: named(switches) },
          variables: { highest_id: variables.length - 1, named: named(variables) },
        };
      }),
  },
  {
    uri: "rmmz://schema/event-commands",
    name: "Event command reference",
    description: "All high-level event commands with their fields and examples.",
    read: async () => commandOverview(),
  },
];
