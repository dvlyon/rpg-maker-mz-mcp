import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema, ErrorCode, ListResourcesRequestSchema, ListToolsRequestSchema, McpError, ReadResourceRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { MzError, toMzError } from "./core/errors.js";
import type { Project } from "./core/project.js";
import { RESOURCES } from "./resources/index.js";
import { databaseTools } from "./tools/database.js";
import { diagnosticTools } from "./tools/diagnostics.js";
import { eventTools } from "./tools/events.js";
import { mapTools } from "./tools/maps.js";
import { pluginTools } from "./tools/plugins.js";
import { projectTools } from "./tools/project.js";
import { switchTools } from "./tools/switches.js";
import type { Session, Tool } from "./tools/tool.js";
import { formatIssues, toJsonSchema } from "./utils/zod.js";

export const TOOLS: Tool[] = [
  ...projectTools, ...switchTools, ...databaseTools, ...mapTools, ...eventTools, ...pluginTools, ...diagnosticTools,
];

const INSTRUCTIONS = `Tools for reading and editing an RPG Maker MZ project.
Start with get_project_info. Use the list, search and summary tools before reading full entries.
Create things before referring to them: writes that point to missing entries, maps or files are refused.
Look up command and field formats with get_schema_reference. Run validate_project after a series of edits.
If the project is open in the RPG Maker MZ editor, its next save overwrites changes made here: close the project first and reopen it afterwards.`;

export async function callTool(tool: Tool, args: unknown, session: Session): Promise<CallToolResult> {
  try {
    const parsed = tool.input.safeParse(args ?? {});
    if (!parsed.success) {
      throw new MzError("INVALID_ARGUMENTS", `Invalid arguments for ${tool.name}.`, "Fix the listed arguments and call the tool again.", formatIssues(parsed.error));
    }
    const run = (project: Project | undefined): Promise<unknown> => tool.run(parsed.data, { session, project: project as Project });
    const project = tool.needsProject === false ? undefined : session.project;
    const result = project ? await project.exclusive(() => run(project)) : await run(undefined);
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  } catch (error) {
    const failure = toMzError(error);
    if (failure.code === "INTERNAL_ERROR") console.error(`[${tool.name}]`, error);
    const body = { error: failure.toJSON() };
    return { isError: true, content: [{ type: "text", text: JSON.stringify(body) }], structuredContent: body };
  }
}

// The low-level Server is used instead of McpServer so that invalid arguments
// produce the same structured errors as every other failure.
export function createServer(session: Session, version: string): Server {
  const server = new Server(
    { name: "rpg-maker-mz-mcp", version },
    { capabilities: { tools: {}, resources: {} }, instructions: INSTRUCTIONS },
  );
  const byName = new Map(TOOLS.map((tool) => [tool.name, tool]));
  const definitions = TOOLS.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: toJsonSchema(tool.input) as { type: "object" },
    annotations: {
      readOnlyHint: tool.effect === "read",
      destructiveHint: tool.effect === "destructive",
      idempotentHint: tool.effect === "read" || tool.idempotent === true,
      openWorldHint: false,
    },
  }));

  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: definitions }));
  server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
    const tool = byName.get(params.name);
    if (!tool) throw new McpError(ErrorCode.InvalidParams, `Unknown tool "${params.name}". Available: ${[...byName.keys()].join(", ")}`);
    return callTool(tool, params.arguments, session);
  });
  server.setRequestHandler(ListResourcesRequestSchema, () => ({
    resources: RESOURCES.map(({ uri, name, description }) => ({ uri, name, description, mimeType: "application/json" })),
  }));
  server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
    const resource = RESOURCES.find(({ uri }) => uri === params.uri);
    if (!resource) throw new McpError(ErrorCode.InvalidParams, `Unknown resource "${params.uri}". Available: ${RESOURCES.map(({ uri }) => uri).join(", ")}`);
    try {
      return { contents: [{ uri: params.uri, mimeType: "application/json", text: JSON.stringify(await resource.read(session)) }] };
    } catch (error) {
      const failure = toMzError(error);
      throw new McpError(ErrorCode.InternalError, `${failure.message}${failure.hint ? ` ${failure.hint}` : ""}`, failure.toJSON());
    }
  });
  return server;
}
