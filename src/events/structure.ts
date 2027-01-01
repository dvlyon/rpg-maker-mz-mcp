import type { RawCommand } from "../schemas/common.js";

export interface StructureProblem {
  index: number;
  severity: "error" | "warning";
  message: string;
}

interface BlockShape {
  name: string;
  middle: number[];
  close: number;
}

/** Commands that open a block, the markers that divide it, and the marker that closes it. */
const BLOCKS: Record<number, BlockShape> = {
  102: { name: "Show Choices", middle: [402, 403], close: 404 },
  109: { name: "Skip", middle: [], close: 409 },
  111: { name: "Conditional Branch", middle: [411], close: 412 },
  112: { name: "Loop", middle: [], close: 413 },
  301: { name: "Battle Processing", middle: [601, 602, 603], close: 604 },
};
const MARKERS = new Set(Object.values(BLOCKS).flatMap(({ middle, close }) => [...middle, close]));

/** Lines that continue the command before them, such as the text lines of Show Text. */
export const FOLLOWERS: Record<number, number> = {
  101: 401, 105: 405, 108: 408, 205: 505, 302: 605, 355: 655, 357: 657,
};
const LEADERS = new Map(Object.entries(FOLLOWERS).map(([lead, follow]) => [follow, Number(lead)]));

function opensBlock(list: readonly RawCommand[], index: number): boolean {
  const command = list[index];
  if (!command || !(command.code in BLOCKS)) return false;
  // A battle only has Win/Escape/Lose branches when escaping or losing is allowed.
  const next = list[index + 1];
  return command.code !== 301 || (next !== undefined && next.code >= 601 && next.code <= 604 && next.indent === command.indent);
}

/** Check that every block is closed in order and that indents match, as the interpreter requires. */
export function checkStructure(list: readonly RawCommand[]): StructureProblem[] {
  const problems: StructureProblem[] = [];
  const open: { index: number; shape: BlockShape }[] = [];
  const report = (index: number, message: string, severity: "error" | "warning" = "error"): void => {
    problems.push({ index, severity, message });
  };
  list.forEach((command, index) => {
    const top = open.at(-1);
    if (MARKERS.has(command.code)) {
      const closes = top?.shape.close === command.code;
      if (!top || !(closes || top.shape.middle.includes(command.code))) {
        report(index, `Command ${command.code} does not belong to an open block${top ? ` (the innermost open block is ${top.shape.name} at index ${top.index})` : ""}`);
        return;
      }
      if (command.indent !== open.length - 1) report(index, `Command ${command.code} has indent ${command.indent}, expected ${open.length - 1}`);
      if (closes) open.pop();
      return;
    }
    if (command.indent !== open.length) report(index, `Command ${command.code} has indent ${command.indent}, expected ${open.length}`);
    const leader = LEADERS.get(command.code);
    const previous = list[index - 1]?.code;
    if (leader !== undefined && previous !== leader && previous !== command.code) {
      report(index, `Continuation line ${command.code} does not follow command ${leader}`, "warning");
    }
    if (opensBlock(list, index)) open.push({ index, shape: BLOCKS[command.code] as BlockShape });
  });
  for (const { index, shape } of open) report(index, `${shape.name} is never closed (missing command ${shape.close})`);
  const last = list.at(-1);
  if (!last || last.code !== 0 || last.indent !== 0) {
    report(Math.max(0, list.length - 1), "The command list must end with an empty command (code 0, indent 0)");
  }
  return problems;
}

export interface Branch {
  /** The command that starts this branch: the opener itself for If and Loop, else a marker such as 402. */
  marker: RawCommand;
  body: Node[];
}

/** One command with its continuation lines and nested branches. Covers `list[start, end)`. */
export interface Node {
  start: number;
  end: number;
  command: RawCommand;
  followers: RawCommand[];
  branches?: Branch[];
}

/** Group a flat list into a tree. The list must have passed `checkStructure` without errors. */
export function parseTree(list: readonly RawCommand[]): Node[] {
  let position = 0;

  const parseBody = (indent: number): Node[] => {
    const nodes: Node[] = [];
    while (position < list.length) {
      const command = list[position] as RawCommand;
      if (command.indent < indent || MARKERS.has(command.code)) break;
      nodes.push(parseNode(command));
    }
    // The trailing empty command is the editor's "add here" line, not content.
    if (nodes.at(-1)?.command.code === 0) nodes.pop();
    return nodes;
  };

  const parseNode = (command: RawCommand): Node => {
    const start = position;
    const isBlock = opensBlock(list, start);
    position++;
    const followers: RawCommand[] = [];
    while (FOLLOWERS[command.code] !== undefined && list[position]?.code === FOLLOWERS[command.code]) {
      followers.push(list[position++] as RawCommand);
    }
    if (!isBlock) return { start, end: position, command, followers };

    const shape = BLOCKS[command.code] as BlockShape;
    const branches: Branch[] = [];
    if (command.code !== 102 && command.code !== 301) branches.push({ marker: command, body: parseBody(command.indent + 1) });
    while (list[position] && list[position]?.code !== shape.close) {
      const marker = list[position++] as RawCommand;
      branches.push({ marker, body: parseBody(command.indent + 1) });
    }
    position++;
    return { start, end: position, command, followers, branches };
  };

  return parseBody(0);
}
