import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { connect, copyFixture, type Any } from "./helpers.js";

describe("protocol", () => {
  it("lists self-contained tool schemas and works without a project", async () => {
    const { client, fails, ok } = await connect({ root: null });
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual(expect.arrayContaining([
      "get_project_info", "update_system_settings", "manage_switches_and_variables", "list_database_entries", "get_database_entry",
      "upsert_database_entry", "delete_database_entry", "list_maps", "get_map_summary", "create_map", "paint_tiles", "get_event",
      "upsert_event", "add_event_commands", "list_plugins", "toggle_plugin", "list_assets", "validate_project",
    ]));
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe("object");
      expect(JSON.stringify(tool.inputSchema)).not.toContain("$ref");
    }
    expect(await fails("list_maps")).toMatchObject({ code: "NO_PROJECT", hint: expect.stringContaining("set_project") });
    expect(await ok("set_project", { path: copyFixture() })).toMatchObject({ title: "Mock Project" });
    expect((await ok("list_maps")).total).toBe(2);
  });

  it("reports invalid arguments as structured errors", async () => {
    const { fails } = await connect();
    expect(await fails("get_event", { map_id: 0, page: 1, extra: true })).toMatchObject({
      code: "INVALID_ARGUMENTS", details: expect.arrayContaining([expect.objectContaining({ path: "map_id" }), expect.objectContaining({ path: "event_id" })]),
    });
  });

  it("serves the three resources", async () => {
    const { client } = await connect();
    const read = async (uri: string): Promise<Any> => JSON.parse(((await client.readResource({ uri })).contents[0] as Any).text);
    expect((await client.listResources()).resources).toHaveLength(3);
    expect(await read("rmmz://project/summary")).toMatchObject({
      title: "Mock Project", engine_version: "1.9.0", screen: { width: 816, height: 624 }, total_maps: 2,
      start_position: { map_id: 1, map_name: "Village", x: 2, y: 3 }, database_counts: { Actors: 2, Skills: 3 },
    });
    expect((await read("rmmz://system/switches-and-variables")).switches).toEqual({ highest_id: 5, named: { 1: "Met the guard" } });
    expect(JSON.stringify(await read("rmmz://schema/event-commands"))).toContain("(map_id, x, y, direction?, fade?, from_variables?)");
  });
});

describe("system", () => {
  it("updates settings and keeps everything else", async () => {
    const { ok, fails, json } = await connect();
    const before = json("data/System.json");
    await ok("update_system_settings", { title: "New", screen: { width: 640, height: 480 }, start_position: { map_id: 2, x: 4, y: 4 } });
    expect(json("data/System.json")).toEqual({
      ...before, gameTitle: "New", startMapId: 2, startX: 4, startY: 4,
      advanced: { ...before.advanced, screenWidth: 640, screenHeight: 480, uiAreaWidth: 640, uiAreaHeight: 480 },
    });
    expect((await fails("update_system_settings", { start_position: { map_id: 2, x: 5, y: 0 } })).details[0].code).toBe("position_out_of_bounds");
    expect((await fails("update_system_settings", { starting_party: [9] })).code).toBe("BROKEN_REFERENCES");
  });

  it("allocates free switches, skipping unnamed ones that events use", async () => {
    const { ok, json } = await connect();
    await ok("add_event_commands", { target: { kind: "common_event", id: 1 }, commands: [{ type: "control_switch", id: 2, value: true }] });
    const args = { action: "allocate", kind: "switch", names: ["Door", "Met the guard", "A", "B", "C"] };
    const { allocated } = await ok("manage_switches_and_variables", args);
    expect(allocated.map(({ id }: Any) => id)).toEqual([3, 1, 4, 5, 6]);
    expect(json("data/System.json").switches).toEqual(["", "Met the guard", "", "Door", "A", "B", "C"]);
    expect((await ok("manage_switches_and_variables", args)).files_written).toEqual([]);
  });

  it("renames and lists", async () => {
    const { ok, fails } = await connect();
    await ok("manage_switches_and_variables", { action: "rename", kind: "variable", id: 2, name: "Score" });
    expect((await ok("manage_switches_and_variables", { action: "list", kind: "variable", query: "sco" })).items).toEqual([{ id: 2, name: "Score" }]);
    expect((await fails("manage_switches_and_variables", { action: "rename", kind: "variable", id: 99, name: "x" })).code).toBe("ID_OUT_OF_RANGE");
  });
});

describe("database", () => {
  it("creates with defaults at the next id and keeps index 0 null", async () => {
    const { ok, json } = await connect();
    const result = await ok("upsert_database_entry", { type: "Items", data: { name: "Ether", price: 120 } });
    expect(result).toMatchObject({ action: "created", id: 3, files_written: ["data/Items.json"] });
    const items = json("data/Items.json");
    expect(items[0]).toBeNull();
    expect(items[3]).toMatchObject({ id: 3, name: "Ether", price: 120, consumable: true });
  });

  it("creates a valid entry of every editable type", async () => {
    const { ok } = await connect();
    for (const type of ["Actors", "Classes", "Skills", "Items", "Weapons", "Armors", "Enemies", "Troops", "States", "CommonEvents"]) {
      await ok("upsert_database_entry", { type, data: { name: "New" } });
    }
    expect((await ok("validate_project")).errors).toBe(0);
  });

  it("merges updates and preserves plugin fields and notetags", async () => {
    const { ok, json } = await connect();
    const before = json("data/Actors.json");
    await ok("upsert_database_entry", { type: "Actors", id: 1, data: { nickname: "Hero" } });
    expect(json("data/Actors.json")).toEqual([null, { ...before[1], nickname: "Hero" }, before[2]]);
  });

  it("rejects bad values, gaps and references to missing entries without writing", async () => {
    const { fails, text } = await connect();
    const before = text("data/Enemies.json");
    expect((await fails("upsert_database_entry", { type: "Enemies", id: 1, data: { gold: "lots" } })).details[0].path).toBe("[1].gold");
    expect((await fails("upsert_database_entry", { type: "Enemies", id: 9, data: { name: "x" } })).code).toBe("ID_OUT_OF_RANGE");
    const error = await fails("upsert_database_entry", { type: "Enemies", data: { name: "Bat", battlerName: "Bat", dropItems: [{ kind: 1, dataId: 42, denominator: 1 }] } });
    expect(error.code).toBe("BROKEN_REFERENCES");
    expect(error.details.map(({ code }: Any) => code).sort()).toEqual(["missing_asset", "missing_reference"]);
    expect(text("data/Enemies.json")).toBe(before);
  });

  it("accepts missing assets on request and warns about misspelt fields", async () => {
    const { ok } = await connect();
    const { warnings } = await ok("upsert_database_entry", { type: "Enemies", data: { name: "Bat", battlerName: "Bat", hitpoints: 5 }, allow_missing_assets: true });
    expect(warnings.join()).toMatch(/hitpoints.*img\/enemies\/Bat/);
  });

  it("refuses to delete an entry in use, then clears it when forced and reuses only unreferenced slots", async () => {
    const { ok, fails, json } = await connect();
    const error = await fails("delete_database_entry", { type: "Items", id: 1 });
    expect(error.code).toBe("ENTRY_IN_USE");
    expect(error.details.map(({ source }: Any) => source)).toEqual(['Enemies 1 "Slime"', 'Map 1 "Village" > event 3 "Chest"']);

    expect((await ok("delete_database_entry", { type: "Items", id: 1, force: true })).dangling_references).toHaveLength(2);
    expect((await ok("delete_database_entry", { type: "Items", id: 1 })).deleted).toBe(false);
    await ok("delete_database_entry", { type: "Items", id: 2 });
    expect(json("data/Items.json")).toHaveLength(3);
    expect((await ok("upsert_database_entry", { type: "Items", data: { name: "New" } })).id).toBe(2);
    expect((await ok("validate_project")).by_code.blank_reference).toBe(2);
  });

  it("lists, searches and reads", async () => {
    const { ok } = await connect();
    expect((await ok("list_database_entries", { type: "Actors", limit: 1 }))).toEqual({
      type: "Actors", total: 2, next_offset: 1, items: [{ id: 1, name: "Reid", note: "<CustomTag: keep me>" }],
    });
    expect((await ok("search_database", { query: "venom" })).items).toEqual([{ type: "Skills", id: 3, name: "Poison Blade", matched: ["description"] }]);
    expect((await ok("get_database_entry", { type: "Classes", id: 1, fields: ["name"] })).entry).toEqual({ id: 1, name: "Swordsman" });
    expect((await ok("get_database_entry", { type: "CommonEvents", id: 1, decode_commands: true })).entry.commands).toEqual([
      { type: "change_hp", actor: "party", amount: 100 }, { type: "play_se", name: "Heal1" },
    ]);
  });

  it("finds references", async () => {
    const { ok } = await connect();
    expect((await ok("find_references", { kind: "switch", id: 1 })).items[0]).toMatchObject({ source: 'Map 1 "Village" > event 1 "Guard"', file: "data/Map001.json" });
    expect((await ok("find_references", { kind: "state", id: 2 })).items).toHaveLength(1);
  });

  it("can repair one damaged record while another stays damaged", async () => {
    const { ok, json, write } = await connect();
    const items = json("data/Items.json");
    items[1].price = "free";
    items[2].price = "free";
    write("data/Items.json", items);
    const result = await ok("upsert_database_entry", { type: "Items", id: 1, data: { price: 10 } });
    expect(result.preexisting_issues.map(({ path }: Any) => path)).toEqual(["[2].price"]);
  });
});

describe("maps", () => {
  it("creates and registers a map", async () => {
    const { ok, json } = await connect();
    const created = await ok("create_map", { name: "Tower", width: 20, height: 15, tileset_id: 1, parent_id: 1, fill_tile_id: 2816, bgm: { name: "Town1" } });
    expect(created).toMatchObject({ map_id: 3, files_written: ["data/Map003.json", "data/MapInfos.json"] });
    const map = json("data/Map003.json");
    expect(map.data).toHaveLength(20 * 15 * 6);
    expect(map.data.slice(0, 300).every((tile: number) => tile === 2816)).toBe(true);
    expect(map).toMatchObject({ autoplayBgm: true, bgm: { name: "Town1" } });
    expect(json("data/MapInfos.json")[3]).toMatchObject({ id: 3, name: "Tower", parentId: 1, order: 3 });
    expect((await ok("list_maps")).maps.map(({ name, depth }: Any) => [name, depth])).toEqual([["Village", 0], ["Cave", 1], ["Tower", 1]]);
    expect((await ok("validate_project")).errors).toBe(0);
  });

  it("does not overwrite a leftover map file", async () => {
    const { ok, write, text } = await connect();
    write("data/Map003.json", "leftover");
    expect((await ok("create_map", { name: "X", tileset_id: 1 })).map_id).toBe(4);
    expect(text("data/Map003.json")).toBe("leftover");
  });

  it("rejects a missing tileset or parent", async () => {
    const { fails, root } = await connect();
    expect((await fails("create_map", { name: "X", tileset_id: 7 })).code).toBe("BROKEN_REFERENCES");
    expect((await fails("create_map", { name: "X", tileset_id: 1, parent_id: 7 })).code).toBe("MAP_NOT_FOUND");
    expect((await fails("update_map_settings", { map_id: 1, parent_id: 2 })).code).toBe("INVALID_PARENT");
    expect(existsSync(join(root, "data/Map003.json"))).toBe(false);
  });

  it("paints rectangles and keeps unknown map fields", async () => {
    const { ok, fails, json } = await connect();
    const result = await ok("paint_tiles", { map_id: 1, operations: [
      { layer: 0, tile_id: 2816, x: 1, y: 1, width: 3, height: 3 },
      { layer: 2, tile_id: 10, x: 9, y: 7 },
      { layer: 5, tile_id: 3, x: 0, y: 0, width: 10, height: 1 },
    ] });
    expect(result.tiles_changed).toBe(20);
    expect((await ok("get_map_tiles", { map_id: 1, layer: 0, x: 1, y: 1, width: 3, height: 3 })).rows).toEqual([[2850, 2836, 2852], [2832, 2816, 2840], [2856, 2844, 2854]]);
    const map = json("data/Map001.json");
    expect(map.data[(2 * 8 + 7) * 10 + 9]).toBe(10);
    expect(map.customMapField).toBe("keep");

    expect((await fails("paint_tiles", { map_id: 1, operations: [{ layer: 0, tile_id: 1, x: 9, y: 0, width: 2 }] })).code).toBe("OUT_OF_BOUNDS");
    expect((await fails("paint_tiles", { map_id: 1, operations: [{ layer: 4, tile_id: 16, x: 0, y: 0 }] })).code).toBe("INVALID_TILE");
    expect((await ok("paint_tiles", { map_id: 1, operations: [{ layer: 1, tile_id: 300, x: 0, y: 0 }] })).warnings[0]).toContain("sheet C");
  });

  it("summarizes without tile data", async () => {
    const { ok } = await connect();
    const summary = await ok("get_map_summary", { map_id: 1 });
    expect(summary.events).toEqual([{ id: 1, name: "Guard", x: 4, y: 4, pages: 2 }, { id: 3, name: "Chest", x: 6, y: 2, pages: 1 }]);
    expect(summary).not.toHaveProperty("data");
  });
});

describe("events", () => {
  it("decodes an editor-made event", async () => {
    const { ok } = await connect();
    const { pages } = await ok("get_event", { map_id: 1, event_id: 1 });
    expect(pages[1].conditions).toEqual({ self_switch: "A" });
    expect(pages[0].commands).toEqual([
      { type: "show_text", text: "Halt!\nDo you want to pass?", speaker: "Guard", face_name: "Actor1", face_index: 2 },
      {
        type: "show_choices", cancel: 1,
        choices: [
          { text: "Yes", commands: [{
            type: "conditional_branch", condition: { kind: "switch", id: 1, value: true },
            then: [{ type: "show_text", text: "I know you." }], else: [{ type: "control_switch", id: 1, value: true }],
          }] },
          { text: "No", commands: [{ type: "exit_event" }] },
        ],
      },
      { type: "set_movement_route", character: "player", steps: ["move_up", { move: "wait", frames: 30 }], skippable: true },
      { type: "plugin_command", plugin: "TestPlugin", command: "greet", args: { who: "Reid" }, command_text: "Greet someone", display_lines: ["Who = Reid"] },
      { type: "raw", code: 999, parameters: ["from", { a: "plugin" }] },
      { type: "transfer_player", map_id: 2, x: 1, y: 1 },
    ]);
  });

  it("writing back a decoded event changes nothing", async () => {
    const { ok } = await connect();
    const { pages } = await ok("get_event", { map_id: 1, event_id: 1 });
    expect((await ok("upsert_event", { map_id: 1, event_id: 1, pages })).files_written).toEqual([]);
  });

  it("creates an event in the first free slot, and repeating the call is safe", async () => {
    const { ok, fails, json } = await connect();
    const args = {
      map_id: 1, x: 0, y: 0, name: "Door",
      pages: [
        { image: { character_name: "!Door1" }, trigger: "player_touch", commands: [{ type: "transfer_player", map_id: 2, x: 2, y: 2 }] },
        { conditions: { switch1: 1, variable: { id: 1, at_least: 3 } } },
      ],
    };
    expect(await ok("upsert_event", args)).toMatchObject({ action: "created", event_id: 2 });
    expect(await ok("upsert_event", args)).toMatchObject({ action: "updated", event_id: 2, files_written: [] });
    const event = json("data/Map001.json").events[2];
    expect(event.pages[0]).toMatchObject({ trigger: 1, image: { characterName: "!Door1" } });
    expect(event.pages[1].conditions).toMatchObject({ switch1Valid: true, switch1Id: 1, variableValid: true, variableValue: 3 });
    expect((await fails("upsert_event", { ...args, name: "Other" })).code).toBe("TILE_OCCUPIED");
  });

  it("updates one page field and leaves the rest", async () => {
    const { ok, json } = await connect();
    const before = json("data/Map001.json").events[1];
    await ok("upsert_event", { map_id: 1, event_id: 1, x: 5, pages: [{ trigger: "autorun" }] });
    expect(json("data/Map001.json").events[1]).toEqual({ ...before, x: 5, pages: [{ ...before.pages[0], trigger: 3 }, before.pages[1]] });
  });

  it("refuses transfers to missing maps or positions, unknown switches and missing files", async () => {
    const { fails, text } = await connect();
    const before = text("data/Map001.json");
    const add = (command: Any) => fails("add_event_commands", { target: { kind: "map_event", map_id: 1, event_id: 3 }, commands: [command] });
    const code = async (command: Any) => (await add(command)).details[0].code;
    expect(await code({ type: "transfer_player", map_id: 99, x: 0, y: 0 })).toBe("missing_reference");
    expect(await code({ type: "transfer_player", map_id: 2, x: 50, y: 0 })).toBe("position_out_of_bounds");
    expect(await code({ type: "control_switch", id: 500, value: true })).toBe("missing_reference");
    expect(await code({ type: "play_bgm", name: "town1" })).toBe("asset_case_mismatch");
    expect(await code({ type: "set_movement_route", character: 2, steps: [] })).toBe("missing_reference");
    expect(text("data/Map001.json")).toBe(before);
  });

  it("appends, inserts, replaces and removes top-level commands", async () => {
    const { ok, fails } = await connect();
    const target = { kind: "map_event", map_id: 1, event_id: 3 };
    const types = async () => (await ok("get_event", { map_id: 1, event_id: 3 })).pages[0].commands.map(({ type }: Any) => type);
    await ok("add_event_commands", { target, commands: [{ type: "loop", commands: [{ type: "break_loop" }] }] });
    expect(await types()).toEqual(["give_item", "control_self_switch", "loop"]);
    await ok("add_event_commands", { target, mode: "insert", index: 0, commands: [{ type: "wait", frames: 1 }] });
    await ok("add_event_commands", { target, mode: "insert", index: 3, remove_count: 1, commands: [{ type: "erase_event" }] });
    expect(await types()).toEqual(["wait", "give_item", "control_self_switch", "erase_event"]);
    await ok("add_event_commands", { target, mode: "insert", index: 0, remove_count: 3, commands: [] });
    expect(await types()).toEqual(["erase_event"]);
    await ok("add_event_commands", { target, mode: "replace_all", commands: [] });
    expect(await types()).toEqual([]);
    expect((await fails("add_event_commands", { target, mode: "insert", index: 5, commands: [] })).code).toBe("INDEX_OUT_OF_RANGE");
  });

  it("writes to troops and common events", async () => {
    const { ok, json } = await connect();
    await ok("add_event_commands", { target: { kind: "troop", id: 1 }, commands: [{ type: "enemy_transform", enemy_index: 0, enemy_id: 1 }] });
    await ok("add_event_commands", { target: { kind: "common_event", id: 1 }, mode: "replace_all", commands: [{ type: "recover_all" }] });
    expect(json("data/Troops.json")[1].pages[0].list.map(({ code }: Any) => code)).toEqual([336, 0]);
    expect(json("data/CommonEvents.json")[1].list.map(({ code }: Any) => code)).toEqual([314, 0]);
  });

  it("deletes an event unless another one uses it", async () => {
    const { ok, fails, json } = await connect();
    await ok("add_event_commands", { target: { kind: "map_event", map_id: 1, event_id: 1, page: 2 }, commands: [{ type: "show_balloon_icon", character: 3, balloon: "heart" }] });
    expect((await fails("delete_event", { map_id: 1, event_id: 3 })).code).toBe("EVENT_IN_USE");
    await ok("delete_event", { map_id: 1, event_id: 1 });
    await ok("delete_event", { map_id: 1, event_id: 3 });
    expect(json("data/Map001.json").events).toEqual([null, null, null, null]);
  });
});

describe("plugins and assets", () => {
  it("toggles one plugin and touches nothing else in the file", async () => {
    const { ok, fails, text } = await connect();
    const before = text("js/plugins.js");
    await ok("toggle_plugin", { name: "OtherPlugin", enabled: true });
    expect(text("js/plugins.js")).toBe(before.replace('"OtherPlugin","status":false', '"OtherPlugin","status":true'));
    expect((await ok("toggle_plugin", { name: "OtherPlugin", enabled: true })).changed).toBe(false);
    expect((await fails("toggle_plugin", { name: "GonePlugin", enabled: true })).code).toBe("PLUGIN_FILE_MISSING");
    expect((await fails("toggle_plugin", { name: "Nope", enabled: true })).code).toBe("PLUGIN_NOT_FOUND");
  });

  it("lists plugins with their commands", async () => {
    const { ok } = await connect();
    const { plugins } = await ok("list_plugins", { include_commands: true });
    expect(plugins[0]).toMatchObject({ name: "TestPlugin", enabled: true, commands: [{ command: "greet", args: ["who"] }] });
    expect(plugins[2].file_missing).toBe(true);
  });

  it("lists assets by name, including subfolders and encrypted files", async () => {
    const { ok } = await connect();
    expect((await ok("list_assets", { folder: "img/pictures" })).items).toEqual(["ui/Frame"]);
    expect((await ok("list_assets", { folder: "img/titles1" })).items).toEqual(["Castle"]);
    expect((await ok("list_assets")).folders).toMatchObject({ "audio/bgm": 3, movies: 0 });
  });
});

describe("validate_project", () => {
  it("passes the fixture", async () => {
    const { ok } = await connect();
    expect(await ok("validate_project")).toMatchObject({ valid: true, errors: 0, warnings: 0 });
  });

  it("finds each kind of damage", async () => {
    const { ok, json, write } = await connect();
    const map = json("data/Map001.json");
    map.events[1].pages[0].list = [
      { code: 111, indent: 0, parameters: [0, 1, 0] }, { code: 201, indent: 1, parameters: [0, 77, 0, 0, 0, 0] },
      { code: 250, indent: 1, parameters: [{ name: "Missing", volume: 90, pitch: 100, pan: 0 }] },
      { code: 119, indent: 1, parameters: ["nowhere"] }, { code: 0, indent: 0, parameters: [] },
    ];
    map.events[3].id = 1;
    map.events[3].x = 50;
    write("data/Map001.json", map);
    write("data/Map009.json", json("data/Map002.json"));
    write("data/Armors.json", "[null, {");
    const items = json("data/Items.json");
    items[0] = items[1];
    write("data/Items.json", items);
    const infos = json("data/MapInfos.json");
    infos[2].parentId = 50;
    write("data/MapInfos.json", infos);
    write("js/plugins.js", 'var $plugins = [{"name":"Lost","status":true,"description":"","parameters":{}}];');

    const report = await ok("validate_project");
    expect(report.valid).toBe(false);
    expect(Object.keys(report.by_code)).toEqual(expect.arrayContaining([
      "unclosed_block", "broken_map_reference", "missing_asset", "missing_label", "duplicate_event_id", "event_out_of_bounds",
      "orphan_map_file", "malformed_json", "index_zero_not_null", "invalid_parent_map", "missing_plugin_file",
    ]));
    expect(report.issues.find(({ code }: Any) => code === "broken_map_reference")).toMatchObject({
      severity: "error", file: "data/Map001.json", location: expect.stringContaining('event 1 "Guard" > pages[0].list[1]'),
    });
  });
});

describe("backups", () => {
  it("restores changed files, removes created ones, and can undo the restore", async () => {
    const { ok, fails, text, root } = await connect();
    const before = text("data/MapInfos.json");
    const { backup_id } = await ok("create_map", { name: "Temp", tileset_id: 1 });
    const after = text("data/MapInfos.json");
    const { undo_backup_id, removed } = await ok("manage_backups", { action: "restore", backup_id });
    expect(text("data/MapInfos.json")).toBe(before);
    expect(removed).toEqual(["data/Map003.json"]);
    await ok("manage_backups", { action: "restore", backup_id: undo_backup_id });
    expect(text("data/MapInfos.json")).toBe(after);
    expect(existsSync(join(root, "data/Map003.json"))).toBe(true);
    expect((await ok("manage_backups", { action: "list" })).backups).toHaveLength(3);
    expect((await fails("manage_backups", { action: "restore", backup_id: "../../x" })).code).toBe("BACKUP_NOT_FOUND");
  });
});

it("keeps parallel writes from overwriting each other", async () => {
  const { ok, json } = await connect();
  await Promise.all(Array.from({ length: 10 }, (_, i) => ok("upsert_database_entry", { type: "Items", data: { name: `Item ${i}` } })));
  expect(json("data/Items.json")).toHaveLength(13);
});

it("describes commands and record fields on request", async () => {
  const { ok, fails } = await connect();
  expect((await ok("get_schema_reference", { topic: "event_commands", names: ["transfer_player"] })).transfer_player).toMatchObject({
    mz_code: 201, fields: { required: ["map_id", "x", "y"] }, example: { type: "transfer_player" },
  });
  expect((await ok("get_schema_reference", { topic: "Skills" })).defaults.scope).toBe(1);
  expect((await fails("get_schema_reference", { topic: "event_commands", names: ["nope"] })).code).toBe("UNKNOWN_COMMAND");
});
