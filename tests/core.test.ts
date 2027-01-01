import { existsSync, readdirSync, readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeFilesAtomic } from "../src/core/files.js";
import { parsePluginCommands, parsePluginsJs, replacePlugins } from "../src/core/plugins.js";
import { Project } from "../src/core/project.js";
import { refreshAutotiles } from "../src/core/tiles.js";
import { blankMap } from "../src/schemas/map.js";
import { mergeDeep } from "../src/utils/objects.js";
import { stringifyMz } from "../src/utils/mz-json.js";
import { copyFixture, FIXTURE } from "./helpers.js";

const read = (path: string): string => readFileSync(join(FIXTURE, path), "utf8");
const open = (root: string, backups = true) => Project.open(root, { backups, backupLimit: 3 });

describe("file format", () => {
  it.each(readdirSync(join(FIXTURE, "data")))("%s is reproduced byte for byte", (name) => {
    const text = read(`data/${name}`);
    expect(stringifyMz(JSON.parse(text))).toBe(text);
  });
});

describe("plugins.js", () => {
  const text = read("js/plugins.js");

  it("round-trips unchanged", () => {
    const file = parsePluginsJs(text);
    expect(file.entries.map(({ plugin }) => plugin.name)).toEqual(["TestPlugin", "OtherPlugin", "GonePlugin"]);
    expect(replacePlugins(file, new Map())).toBe(text);
    expect(replacePlugins(file, new Map(file.entries.map(({ plugin }, i) => [i, plugin])))).toBe(text);
  });

  it("changes only the edited entry, keeping odd formatting elsewhere", () => {
    const messy = '/* mine */ var $plugins = [ {"name":"A","status":false,"description":"}]","parameters":{}} ,\r\n  {"name":"B","status":true,"description":"","parameters":{}}];\r\n// end';
    const file = parsePluginsJs(messy);
    const first = file.entries[0]?.plugin;
    expect(first).toBeDefined();
    const edited = replacePlugins(file, new Map([[0, { ...first!, status: true }]]));
    expect(edited).toBe(messy.replace('"status":false', '"status":true'));
  });

  it.each([
    ["no declaration", "var plugins = [];"],
    ["unclosed array", 'var $plugins = [{"name":"A"'],
    ["not JSON", "var $plugins = [{name: 'A'}];"],
    ["bad entry", 'var $plugins = [{"name":"A"}];'],
  ])("rejects %s", (_name, source) => {
    expect(() => parsePluginsJs(source)).toThrow(expect.objectContaining({ code: "MALFORMED_PLUGINS_JS" }));
  });

  it("reads plugin commands from the header", () => {
    expect(parsePluginCommands(read("js/plugins/TestPlugin.js"))).toEqual([{ command: "greet", text: "Greet someone", args: ["who"] }]);
  });
});

describe("writing", () => {
  it("rolls back files already replaced when a later one fails", async () => {
    const root = copyFixture();
    const first = join(root, "data/Actors.json");
    const before = readFileSync(first, "utf8");
    const blocked = join(root, "data/Blocked.json");
    mkdirSync(join(blocked, "child"), { recursive: true });
    await expect(writeFilesAtomic([
      { path: first, text: "new", previous: before },
      { path: blocked, text: "x", previous: undefined },
    ])).rejects.toThrow();
    expect(readFileSync(first, "utf8")).toBe(before);
    expect(readdirSync(join(root, "data")).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("writes nothing when any file in the change is invalid", async () => {
    const root = copyFixture();
    const project = await open(root);
    const actors = await project.readDatabase("Actors");
    await expect(project.commit("test", [
      { path: "data/Actors.json", json: [...actors, { ...actors[1], id: 3, name: "New" }] },
      { path: "data/Items.json", json: [{ id: 0 }] },
    ])).rejects.toMatchObject({ code: "SCHEMA_VIOLATION" });
    expect(readFileSync(join(root, "data/Actors.json"), "utf8")).toBe(read("data/Actors.json"));
  });

  it("refuses to overwrite an edit made by another program meanwhile", async () => {
    const root = copyFixture();
    const project = await open(root);
    await expect(project.exclusive(async () => {
      const system = await project.readSystem();
      await writeFilesAtomic([{ path: join(root, "data/System.json"), text: "{}", previous: undefined }]);
      return project.commit("test", [{ path: "data/System.json", json: { ...system, gameTitle: "Mine" } }]);
    })).rejects.toMatchObject({ code: "CONCURRENT_MODIFICATION" });
    expect(readFileSync(join(root, "data/System.json"), "utf8")).toBe("{}");
  });

  it("keeps CRLF line endings", async () => {
    const root = copyFixture();
    const crlf = read("data/Items.json").replaceAll("\n", "\r\n");
    await writeFilesAtomic([{ path: join(root, "data/Items.json"), text: crlf, previous: undefined }]);
    const project = await open(root);
    const items = structuredClone(await project.readDatabase("Items"));
    items[1]!.name = "Tonic";
    await project.commit("test", [{ path: "data/Items.json", json: items }]);
    expect(readFileSync(join(root, "data/Items.json"), "utf8")).toBe(crlf.replace('"Potion"', '"Tonic"'));
  });

  it("keeps only the newest backups and skips them when turned off", async () => {
    const root = copyFixture();
    const project = await open(root);
    const rename = async (target: Project, gameTitle: string) =>
      target.exclusive(async () => target.commit("rename", [{ path: "data/System.json", json: { ...(await target.readSystem()), gameTitle } }]));
    for (let i = 0; i < 5; i++) await rename(project, `v${i}`);
    expect(await project.backups.list()).toHaveLength(3);
    expect(await rename(project, "v4")).toEqual({ files_written: [] });

    const other = copyFixture();
    expect(await rename(await open(other, false), "x")).toEqual({ files_written: ["data/System.json"] });
    expect(existsSync(join(other, ".rmmz-mcp"))).toBe(false);
  });
});

describe("opening a project", () => {
  it("accepts the project file itself and explains wrong folders", async () => {
    expect((await open(join(FIXTURE, "game.rmmzproject"))).root).toBe(FIXTURE);
    await expect(open(join(FIXTURE, "data"))).rejects.toMatchObject({ code: "NOT_AN_MZ_PROJECT" });
    await expect(open(join(FIXTURE, "nope"))).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });
});

describe("autotiles", () => {
  const GRASS = 2816;
  const shapes = (cells: [number, number][]): number[] => {
    const map = blankMap(5, 5, 1);
    for (const [x, y] of cells) map.data[y * 5 + x] = GRASS;
    refreshAutotiles(map, { layer: 0, x: 0, y: 0, width: 5, height: 5 });
    return cells.map(([x, y]) => (map.data[y * 5 + x] as number) - GRASS);
  };

  it("draws a single tile with all borders", () => expect(shapes([[2, 2]])).toEqual([46]));
  it("draws a 3x3 block with corners, edges and a plain centre", () => {
    const block = [1, 2, 3].flatMap((y) => [1, 2, 3].map((x): [number, number] => [x, y]));
    expect(shapes(block)).toEqual([34, 20, 36, 16, 0, 24, 40, 28, 38]);
  });
  it("has no border at the map edge", () => {
    const all = Array.from({ length: 25 }, (_, i): [number, number] => [i % 5, Math.floor(i / 5)]);
    expect(new Set(shapes(all))).toEqual(new Set([0]));
  });
});

it("merges objects, replaces arrays and keeps unknown fields", () => {
  expect(mergeDeep({ a: { x: 1, y: 2 }, list: [1, 2], keep: true }, { a: { y: 3 }, list: [9] })).toEqual({ a: { x: 1, y: 3 }, list: [9], keep: true });
});
