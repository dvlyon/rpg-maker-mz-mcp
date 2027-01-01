# RPG Maker MZ MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets any MCP-compatible AI agent inspect, edit and validate an RPG Maker MZ project. It runs over stdio and has no agent- or model-specific behaviour.

- Agents write readable event commands such as `{"type": "transfer_player", "map_id": 2, "x": 5, "y": 8}`. The server translates them to and from MZ's numeric codes.
- Every write is checked first. Invalid data and references to missing entries, maps, switches or files are refused with an explanation of how to fix them.
- Files are replaced atomically and backed up first. Fields the server does not know, such as plugin data, are kept.

## Setup

Requires Node.js 22.12 or newer.

```sh
git clone https://github.com/dvlyon/rpg-maker-mz-mcp.git
cd rpg-maker-mz-mcp
npm install
npm run build
```

Then add the server to your MCP client. Most clients, including Claude Desktop (`claude_desktop_config.json`), use this format:

```json
{
  "mcpServers": {
    "rpg-maker-mz": {
      "command": "node",
      "args": [
        "C:\\path\\to\\rpg-maker-mz-mcp\\dist\\index.js",
        "--project",
        "C:\\path\\to\\MyGame"
      ]
    }
  }
}
```

For a client that takes a plain stdio command, use:

```sh
node /path/to/rpg-maker-mz-mcp/dist/index.js --project /path/to/MyGame
```

The project is the folder that contains `game.rmmzproject` and `data/`. You can set it in three ways:

1. the `--project` flag
2. the `PROJECT_PATH` environment variable
3. the `set_project` tool, while the server is running

| Option | Effect |
| --- | --- |
| `-p`, `--project <path>` | Project folder |
| `--backup-dir <path>` | Where backups go. Default: `<project>/.rmmz-mcp/backups` |
| `--backup-limit <n>` | How many backups to keep. Default: 50 |
| `--no-backup` | Turn automatic backups off |

## Before you start

**Close the project in the RPG Maker MZ editor while an agent is working on it.** The editor keeps the whole project in memory, so its next save overwrites changes made on disk. Reopen the project to see the changes.

**Backups are stored inside the project by default.** Delete `.rmmz-mcp/` before you ship the game, or keep backups elsewhere with `--backup-dir`. If the project is in Git, add `.rmmz-mcp/` to its `.gitignore`.

## Tools

| Group | Tools |
| --- | --- |
| Project | `set_project`, `get_project_info`, `update_system_settings`, `manage_switches_and_variables`, `manage_backups` |
| Database | `list_database_entries`, `search_database`, `get_database_entry`, `upsert_database_entry`, `delete_database_entry`, `find_references` |
| Maps | `list_maps`, `get_map_summary`, `get_map_tiles`, `create_map`, `update_map_settings`, `paint_tiles` |
| Events | `get_event`, `upsert_event`, `add_event_commands`, `delete_event` |
| Plugins and assets | `list_plugins`, `toggle_plugin`, `list_assets` |
| Diagnostics | `validate_project`, `get_schema_reference` |

Actors, Classes, Skills, Items, Weapons, Armors, Enemies, Troops, States and CommonEvents can be edited. Tilesets and Animations are read-only.

Resources: `rmmz://project/summary`, `rmmz://system/switches-and-variables` and `rmmz://schema/event-commands`. Some clients do not show resources to the model, so the same information is available from `get_project_info`, `manage_switches_and_variables` and `get_schema_reference`.

### Event commands

```json
{
  "target": { "kind": "map_event", "map_id": 1, "event_id": 3 },
  "commands": [
    { "type": "show_text", "speaker": "Guard", "text": "Do you have the key?" },
    {
      "type": "conditional_branch",
      "condition": { "kind": "item", "id": 2 },
      "then": [{ "type": "transfer_player", "map_id": 2, "x": 5, "y": 8 }],
      "else": [{ "type": "show_text", "text": "Come back later." }]
    }
  ]
}
```

Commands the server has no readable form for, such as ones added by plugins, appear as `raw` and are written back unchanged.

### Behaviour worth knowing

- Deleting a database entry clears its slot, like the editor's Clear command, so other ids stay the same. New entries reuse a cleared slot only if nothing refers to it.
- Updating merges objects and replaces arrays. To add one trait, send the full `traits` array.
- `paint_tiles` draws autotile borders like the editor does. Set `auto_borders` to `false` to store exact tile ids.
- Missing images and sounds are refused unless `allow_missing_assets` is `true`.
- References inside scripts are only found when written like `$gameSwitches.value(5)`.
- The server does not run the game. `validate_project` checks the data, not how it plays.

### Errors

A failed call returns `isError: true` and this structure:

```json
{
  "error": {
    "code": "BROKEN_REFERENCES",
    "message": "The change refers to 1 thing that cannot be found. Nothing was written.",
    "hint": "Create the missing entries first or use existing ids, then call the tool again.",
    "details": [
      { "path": "pages[0].list[2]", "code": "missing_reference", "message": "Map 99 does not exist", "hint": "Call list_maps to see valid map ids, or create_map to add the map first." }
    ]
  }
}
```

## Development

```sh
npm test           # Vitest, against copies of tests/fixtures/mock-project
npm run typecheck
npm run build
```

```
src/
  index.ts      command line entry point
  server.ts     MCP wiring and error handling
  core/         file access, backups, references, validation, tiles, plugins.js
  schemas/      Zod schemas and default records
  events/       event command compiler and decompiler
  tools/        one file per tool group
  resources/    resources and the schema reference
```

To add an event command, add one `define(...)` call in `src/events/commands.ts`. It then works in both directions and shows up in the reference.
