import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { onTestFinished } from "vitest";
import { createServer } from "../src/server.js";
import { Session } from "../src/tools/tool.js";

export const FIXTURE = fileURLToPath(new URL("./fixtures/mock-project", import.meta.url));
const SCRATCH = fileURLToPath(new URL("./.tmp", import.meta.url));

/** A private copy of the fixture, inside the repository and removed after the test. */
export function copyFixture(): string {
  mkdirSync(SCRATCH, { recursive: true });
  const root = mkdtempSync(join(SCRATCH, "project-"));
  cpSync(FIXTURE, root, { recursive: true });
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// Tool results are free-form JSON, so tests read them untyped.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Any = any;

export interface Harness {
  root: string;
  client: Client;
  /** Call a tool and return its result; fails the test if the tool reports an error. */
  ok(name: string, args?: Record<string, unknown>): Promise<Any>;
  /** Call a tool that is expected to fail and return the structured error. */
  fails(name: string, args?: Record<string, unknown>): Promise<Any>;
  text(path: string): string;
  json(path: string): Any;
  write(path: string, content: unknown): void;
}

/** A real MCP client connected to the server over an in-memory transport. */
export async function connect(options: { root?: string | null; backups?: boolean } = {}): Promise<Harness> {
  const root = options.root === undefined ? copyFixture() : (options.root ?? "");
  const session = new Session({ backups: options.backups ?? true, backupLimit: 50 });
  if (root) await session.tryOpen(root);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer(session, "0").connect(a), client.connect(b)]);
  onTestFinished(() => client.close());

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; body: Any }> => {
    const result = (await client.callTool({ name, arguments: args })) as Any;
    return { isError: result.isError === true, body: JSON.parse(result.content[0].text) };
  };
  const text = (path: string): string => readFileSync(join(root, path), "utf8");
  return {
    root, client, text,
    ok: async (name, args) => {
      const { isError, body } = await call(name, args);
      if (isError) throw new Error(`${name} failed: ${JSON.stringify(body, null, 2)}`);
      return body;
    },
    fails: async (name, args) => {
      const { isError, body } = await call(name, args);
      if (!isError) throw new Error(`${name} should have failed but returned ${JSON.stringify(body)}`);
      return body.error;
    },
    json: (path) => JSON.parse(text(path)),
    write: (path, content) => writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content)),
  };
}
