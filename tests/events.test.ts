import { describe, expect, it } from "vitest";
import { MzError } from "../src/core/errors.js";
import { blankRecord } from "../src/schemas/database.js";
import type { RawCommand } from "../src/schemas/common.js";
import { COMMANDS } from "../src/events/commands.js";
import { compileList } from "../src/events/compiler.js";
import { decompile } from "../src/events/decompiler.js";
import { checkStructure } from "../src/events/structure.js";
import { connect, type Any } from "./helpers.js";

const c = (code: number, indent: number, ...parameters: unknown[]): RawCommand => ({ code, indent, parameters });
const END = c(0, 0);

/** Compile, compare with hand-written MZ data, then check that decoding gives the input back. */
function expectBothWays(commands: Any[], raw: RawCommand[]): void {
  expect(compileList(commands)).toEqual([...raw, END]);
  expect(decompile([...raw, END])).toEqual({ commands });
}

describe("simple commands compile to MZ codes and back", () => {
  const cases: [Any, RawCommand[]][] = [
    [{ type: "show_text", text: "Hi\nthere", speaker: "Bob", face_name: "Actor1", face_index: 2, position: "top" },
      [c(101, 0, "Actor1", 2, 0, 0, "Bob"), c(401, 0, "Hi"), c(401, 0, "there")]],
    [{ type: "control_switch", id: 3, value: true }, [c(121, 0, 3, 3, 0)]],
    [{ type: "control_switch", id: 3, end_id: 5, value: false }, [c(121, 0, 3, 5, 1)]],
    [{ type: "control_variable", id: 1, value: 5 }, [c(122, 0, 1, 1, 0, 0, 5)]],
    [{ type: "control_variable", id: 1, operation: "add", value: { variable: 2 } }, [c(122, 0, 1, 1, 1, 1, 2)]],
    [{ type: "control_variable", id: 1, value: { random: [1, 6] } }, [c(122, 0, 1, 1, 0, 2, 1, 6)]],
    [{ type: "control_variable", id: 1, value: { game_data: { source: "actor", id: 1, stat: "hp" } } }, [c(122, 0, 1, 1, 0, 3, 3, 1, 2)]],
    [{ type: "control_variable", id: 1, value: { game_data: { source: "other", stat: "gold" } } }, [c(122, 0, 1, 1, 0, 3, 7, 2, 0)]],
    [{ type: "control_variable", id: 1, value: { script: "1 + 1" } }, [c(122, 0, 1, 1, 0, 4, "1 + 1")]],
    [{ type: "control_self_switch", name: "B", value: true }, [c(123, 0, "B", 0)]],
    [{ type: "change_gold", operation: "decrease", amount: 100 }, [c(125, 0, 1, 0, 100)]],
    [{ type: "give_item", item_id: 1 }, [c(126, 0, 1, 0, 0, 1)]],
    [{ type: "take_item", item_id: 1, amount: { variable: 4 } }, [c(126, 0, 1, 1, 1, 4)]],
    [{ type: "take_weapon", weapon_id: 2, include_equipped: true }, [c(127, 0, 2, 1, 0, 1, true)]],
    [{ type: "transfer_player", map_id: 2, x: 5, y: 6, direction: "up", fade: "white" }, [c(201, 0, 0, 2, 5, 6, 8, 1)]],
    [{ type: "set_event_location", event: "this_event", x: 1, y: 2 }, [c(203, 0, 0, 0, 1, 2, 0)]],
    [{ type: "swap_event_locations", event: 1, with_event: 2 }, [c(203, 0, 1, 2, 2, 0, 0)]],
    [{ type: "set_movement_route", character: "player", steps: ["move_up", { move: "jump", x: 1, y: 0 }] }, [
      c(205, 0, -1, { list: [{ code: 4, indent: null }, { code: 14, parameters: [1, 0], indent: null }, { code: 0 }], repeat: false, skippable: false, wait: true }),
      c(505, 0, { code: 4, indent: null }), c(505, 0, { code: 14, parameters: [1, 0], indent: null })]],
    [{ type: "play_bgm", name: "Town1", volume: 80 }, [c(241, 0, { name: "Town1", volume: 80, pitch: 100, pan: 0 })]],
    [{ type: "show_picture", picture_id: 1, name: "Map", origin: "center", x: 10, y: 20 }, [c(231, 0, 1, "Map", 1, 0, 10, 20, 100, 100, 255, 0)]],
    [{ type: "open_shop", goods: [{ kind: "item", id: 1 }, { kind: "weapon", id: 2, price: 9 }] }, [c(302, 0, 0, 1, 0, 0, false), c(605, 0, 1, 2, 1, 9)]],
    [{ type: "change_hp", actor: "party", operation: "decrease", amount: 10 }, [c(311, 0, 0, 0, 1, 0, 10, false)]],
    [{ type: "change_parameter", actor: 1, amount: 3, parameter: "attack" }, [c(317, 0, 0, 1, 2, 0, 0, 3)]],
    [{ type: "force_action", user: { enemy_index: 0 }, skill_id: 3, target: "last_target" }, [c(339, 0, 0, 0, 3, -2)]],
    [{ type: "script_call", script: "const a = 1;\na + 1;" }, [c(355, 0, "const a = 1;"), c(655, 0, "a + 1;")]],
    [{ type: "comment", text: "one\ntwo" }, [c(108, 0, "one"), c(408, 0, "two")]],
    [{ type: "plugin_command", plugin: "P", command: "go", args: { a: "1" } }, [c(357, 0, "P", "go", "go", { a: "1" }), c(657, 0, "a = 1")]],
    [{ type: "start_battle", troop_id: 1 }, [c(301, 0, 0, 1, false, false)]],
    [{ type: "raw", code: 999, parameters: ["x"] }, [c(999, 0, "x")]],
  ];
  it.each(cases)("%j", (command, raw) => expectBothWays([command], raw));
});

describe("blocks", () => {
  it("nests a conditional branch, choices and a loop with the right indents", () => {
    expectBothWays(
      [
        {
          type: "conditional_branch",
          condition: { kind: "variable", id: 1, comparison: ">=", value: 10 },
          then: [{
            type: "show_choices",
            choices: [{ text: "Yes", commands: [{ type: "exit_event" }] }, { text: "No" }],
            cancel: "branch",
            cancel_commands: [{ type: "wait", frames: 5 }],
          }],
          else: [{ type: "loop", commands: [{ type: "break_loop" }] }],
        },
        { type: "erase_event" },
      ],
      [
        c(111, 0, 1, 1, 0, 10, 1),
        c(102, 1, ["Yes", "No"], -2, 0, 2, 0),
        c(402, 1, 0, "Yes"), c(115, 2), c(0, 2),
        c(402, 1, 1, "No"), c(0, 2),
        c(403, 1, 6, null), c(230, 2, 5), c(0, 2),
        c(404, 1), c(0, 1),
        c(411, 0),
        c(112, 1), c(113, 2), c(0, 2), c(413, 1), c(0, 1),
        c(412, 0),
        c(214, 0),
      ],
    );
  });

  it("adds battle branches only when escaping or losing is allowed", () => {
    expectBothWays(
      [{ type: "start_battle", troop_id: 1, can_lose: true, on_lose: [{ type: "recover_all" }] }],
      [c(301, 0, 0, 1, false, true), c(601, 0), c(0, 1), c(603, 0), c(314, 1, 0, 0), c(0, 1), c(604, 0)],
    );
  });

  it.each([
    [{ kind: "switch", id: 1, value: false }, [0, 1, 1]],
    [{ kind: "self_switch", name: "A", value: true }, [2, "A", 0]],
    [{ kind: "timer", seconds: 10, comparison: "<=" }, [3, 10, 1]],
    [{ kind: "actor_in_party", actor_id: 2 }, [4, 2, 0]],
    [{ kind: "actor", actor_id: 2, check: "skill", value: 3 }, [4, 2, 3, 3]],
    [{ kind: "enemy", enemy_index: 0, state_id: 2 }, [5, 0, 1, 2]],
    [{ kind: "character", character: "player", facing: "left" }, [6, -1, 4]],
    [{ kind: "gold", amount: 50, comparison: "<" }, [7, 50, 2]],
    [{ kind: "item", id: 1 }, [8, 1]],
    [{ kind: "armor", id: 1, include_equipped: true }, [10, 1, true]],
    [{ kind: "button", button: "ok", mode: "triggered" }, [11, "ok", 1]],
    [{ kind: "script", script: "true" }, [12, "true"]],
    [{ kind: "vehicle", vehicle: "ship" }, [13, 1]],
  ])("condition %j", (condition, params) => {
    expectBothWays([{ type: "conditional_branch", condition }], [c(111, 0, ...params), c(0, 1), c(412, 0)]);
  });
});

describe("show_text", () => {
  it("continues text longer than four lines in another window", () => {
    const list = compileList([{ type: "show_text", text: "1\n2\n3\n4\n5", speaker: "A" }]);
    expect(list.map(({ code }) => code)).toEqual([101, 401, 401, 401, 401, 101, 401, 0]);
    expect(list[5]?.parameters).toEqual(list[0]?.parameters);
  });
});

describe("decompiling is lossless", () => {
  it("keeps data that has no high-level form", () => {
    const odd = [c(101, 0, "", 0, 7, 2, ""), c(401, 0, "odd background"), c(122, 0, 1, 1, 0, 0, 1.5), c(301, 0, 0, 1, true, false), END];
    const { commands } = decompile(odd);
    expect(commands.map(({ type }) => type)).toEqual(["raw_block", "raw", "raw"]);
    expect(compileList(commands)).toEqual(odd);
  });

  it("returns a damaged list as one raw block with the reasons", () => {
    const damaged = [c(111, 0, 0, 1, 0), c(230, 1, 5), END];
    const { commands, warnings } = decompile(damaged);
    expect(commands).toHaveLength(1);
    expect(warnings?.join()).toContain("never closed");
  });

  it("round-trips every command list in the fixture", async () => {
    const { json } = await connect();
    const lists = [
      ...json("data/Map001.json").events, ...json("data/Map002.json").events,
    ].flatMap((event: Any) => event?.pages.map((page: Any) => page.list) ?? []);
    expect(lists.length).toBeGreaterThan(3);
    for (const list of lists) expect(compileList(decompile(list).commands)).toEqual(list);
  });
});

describe("compile errors", () => {
  const problems = (commands: unknown[]): Any => {
    try {
      compileList(commands);
    } catch (error) {
      return error as MzError;
    }
    throw new Error("should not compile");
  };

  it("reports every problem with its nested location", () => {
    const error = problems([
      { type: "transfer_player", map_id: "2", x: 1, y: 1 },
      { type: "loop", commands: [{ type: "show_txt" }, { type: "wait", frames: 5, seconds: 1 }] },
    ]);
    expect(error.code).toBe("INVALID_COMMANDS");
    expect(error.details.map(({ path }: Any) => path)).toEqual(["commands[0].map_id", "commands[1].commands[0].type", "commands[1].commands[1]"]);
    expect(error.details[1].message).toContain("show_text");
  });

  it("rejects raw commands that leave a block open", () => {
    expect(problems([{ type: "raw", code: 111, parameters: [0, 1, 0] }]).code).toBe("INVALID_COMMAND_STRUCTURE");
  });

  it("rejects battle branches that MZ cannot represent", () => {
    expect(problems([{ type: "start_battle", troop_id: 1, on_win: [] }]).details[0].path).toBe("commands[0].on_win");
  });
});

describe("structure check", () => {
  it("finds wrong indents, stray markers and a missing terminator", () => {
    const messages = checkStructure([c(230, 1, 5), c(412, 0)]).map(({ message }) => message).join("\n");
    expect(messages).toMatch(/indent 1, expected 0/);
    expect(messages).toMatch(/412 does not belong/);
    expect(messages).toMatch(/must end with an empty command/);
  });
  it("accepts the default command lists", () => {
    expect(checkStructure(blankRecord("CommonEvents", 1)["list"] as RawCommand[])).toEqual([]);
  });
});

it("gives every command a unique type and a summary", () => {
  expect(new Set(COMMANDS.map(({ type }) => type)).size).toBe(COMMANDS.length);
  expect(COMMANDS.every(({ summary }) => summary.length > 5)).toBe(true);
});
