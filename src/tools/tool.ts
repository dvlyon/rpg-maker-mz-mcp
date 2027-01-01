import type { z } from "zod";
import { MzError, toMzError } from "../core/errors.js";
import { Project, type ProjectOptions } from "../core/project.js";

/** The project the server currently works on. It can be replaced with set_project. */
export class Session {
  private current: Project | undefined;
  private startupError: MzError | undefined;

  constructor(readonly options: ProjectOptions) {}

  async open(path: string): Promise<Project> {
    this.current = await Project.open(path, this.options);
    this.startupError = undefined;
    return this.current;
  }

  /** Open the configured project without failing startup; the reason is reported on first use. */
  async tryOpen(path: string): Promise<MzError | undefined> {
    try {
      await this.open(path);
    } catch (error) {
      this.startupError = toMzError(error);
    }
    return this.startupError;
  }

  get project(): Project {
    if (this.current) return this.current;
    throw new MzError(
      "NO_PROJECT",
      this.startupError ? `The configured project could not be opened: ${this.startupError.message}` : "No project is open.",
      "Call set_project with the absolute path of the folder that contains game.rmmzproject.",
    );
  }
}

export interface ToolContext {
  session: Session;
  project: Project;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  /** readOnly tools never write; destructive ones can remove or replace existing content. */
  effect: "read" | "write" | "destructive";
  idempotent?: boolean;
  /** set_project is the only tool that works before a project is open. */
  needsProject?: false;
  run(args: unknown, context: ToolContext): Promise<unknown>;
}

export function defineTool<S extends z.ZodObject>(
  tool: Omit<Tool, "input" | "run"> & { input: S; run(args: z.output<S>, context: ToolContext): Promise<unknown> },
): Tool {
  return tool as unknown as Tool;
}
