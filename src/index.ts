#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";
import { Session } from "./tools/tool.js";

const USAGE = `Usage: rpg-maker-mz-mcp [options]

Options:
  -p, --project <path>      Folder containing game.rmmzproject (or set PROJECT_PATH).
                            If omitted, the client must call set_project.
      --backup-dir <path>   Where to keep backups (default: <project>/.rmmz-mcp/backups)
      --backup-limit <n>    How many backups to keep (default: 50)
      --no-backup           Do not back up files before changing them
  -h, --help                Show this help
  -v, --version             Show the version`;

function fail(message: string): never {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
}

function readArguments() {
  try {
    return parseArgs({
      options: {
        project: { type: "string", short: "p" },
        "backup-dir": { type: "string" },
        "backup-limit": { type: "string", default: "50" },
        "no-backup": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
      },
    }).values;
  } catch (error) {
    return fail((error as Error).message);
  }
}

const args = readArguments();
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

if (args.help || args.version) {
  console.log(args.help ? USAGE : version);
} else {
  const backupLimit = Number(args["backup-limit"]);
  if (!Number.isInteger(backupLimit) || backupLimit < 1) fail("--backup-limit must be a whole number of at least 1.");
  const session = new Session({
    backups: !args["no-backup"],
    backupLimit,
    ...(args["backup-dir"] === undefined ? {} : { backupDirectory: resolve(args["backup-dir"]) }),
  });
  const path = args.project ?? process.env["PROJECT_PATH"];
  // stdout carries the protocol, so all logging goes to stderr.
  if (path) {
    const error = await session.tryOpen(path);
    console.error(error ? `Could not open the project: ${error.message}` : `Project: ${session.project.root}`);
  } else {
    console.error("No project path given; waiting for set_project.");
  }
  await createServer(session, version).connect(new StdioServerTransport());
}
