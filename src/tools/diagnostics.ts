import { z } from "zod";
import { validateProject } from "../core/validator.js";
import { REFERENCE_TOPICS, schemaReference } from "../resources/reference.js";
import { paginate, pagination } from "./shared.js";
import { defineTool } from "./tool.js";

export const diagnosticTools = [
  defineTool({
    name: "validate_project",
    title: "Validate the project",
    description: "Scan the whole project for malformed files, broken references and map transfers, missing images or audio, duplicate event ids, non-null index 0, and unclosed event command blocks. Changes nothing. Run it after a series of edits.",
    input: z.strictObject({
      severity: z.enum(["all", "error"]).default("all"),
      file: z.string().optional().describe('Only issues in this file, e.g. "data/Map001.json"'),
      ...pagination,
    }),
    effect: "read",
    run: async ({ severity, file, ...page }, { project }) => {
      const issues = await validateProject(project);
      const errors = issues.filter((issue) => issue.severity === "error").length;
      const byCode: Record<string, number> = {};
      for (const { code } of issues) byCode[code] = (byCode[code] ?? 0) + 1;
      const shown = issues.filter((issue) => (severity === "all" || issue.severity === "error") && (file === undefined || issue.file === file));
      const { items, ...rest } = paginate(shown, page);
      return { valid: errors === 0, errors, warnings: issues.length - errors, by_code: byCode, ...rest, issues: items };
    },
  }),
  defineTool({
    name: "get_schema_reference",
    title: "Look up fields and commands",
    description: 'Explain the input formats. Topic "event_commands" without names lists every command type with a summary; with names it returns their exact fields. Topic "movement_route" lists movement steps. A database type returns its JSON Schema and the defaults used for new entries.',
    input: z.strictObject({
      topic: z.enum(REFERENCE_TOPICS),
      names: z.array(z.string()).optional().describe('For event_commands, e.g. ["show_text", "transfer_player"]'),
    }),
    effect: "read",
    needsProject: false,
    run: async ({ topic, names }) => schemaReference(topic, names),
  }),
];
