import type { MzMap } from "../schemas/map.js";

// Tile id ranges, from the MZ tileset layout: sheets B–E, then A5, A1, A2, A3, A4.
const A5 = 1536;
const A1 = 2048;
const A3 = 4352;
const A4 = 5888;
export const MAX_TILE_ID = 8191;
const SHAPES_PER_KIND = 48;

export function isAutotile(tileId: number): boolean {
  return tileId >= A1;
}

/** The tileset image (index into `tilesetNames`, and its usual name) a tile is drawn from. */
export function tileSheet(tileId: number): { index: number; name: string } | undefined {
  const sheets: [number, number, string][] = [
    [A4, 3, "A4"], [A3, 2, "A3"], [2816, 1, "A2"], [A1, 0, "A1"], [1664, -1, ""], [A5, 4, "A5"], [1024, -1, ""],
    [768, 8, "E"], [512, 7, "D"], [256, 6, "C"], [0, 5, "B"],
  ];
  const sheet = sheets.find(([start]) => tileId >= start);
  return !sheet || sheet[1] < 0 ? undefined : { index: sheet[1], name: sheet[2] };
}

const kindOf = (tileId: number): number => Math.floor((tileId - A1) / SHAPES_PER_KIND);

type Connected = (dx: number, dy: number) => boolean;

/** Shape 0–47 of a ground-style autotile, from which of its eight neighbours are the same kind. */
function floorShape(same: Connected): number {
  const [left, up, right, down] = [!same(-1, 0), !same(0, -1), !same(1, 0), !same(0, 1)];
  const corner = (dx: number, dy: number, bit: number): number => (same(dx, dy) ? 0 : bit);
  const upLeft = (bit: number): number => corner(-1, -1, bit);
  const upRight = (bit: number): number => corner(1, -1, bit);
  const downRight = (bit: number): number => corner(1, 1, bit);
  const downLeft = (bit: number): number => corner(-1, 1, bit);

  // Borders are indexed left=1, up=2, right=4, down=8.
  switch (Number(left) + 2 * Number(up) + 4 * Number(right) + 8 * Number(down)) {
    case 0: return upLeft(1) + upRight(2) + downRight(4) + downLeft(8);
    case 1: return 16 + upRight(1) + downRight(2);
    case 2: return 20 + downRight(1) + downLeft(2);
    case 4: return 24 + downLeft(1) + upLeft(2);
    case 8: return 28 + upLeft(1) + upRight(2);
    case 5: return 32;
    case 10: return 33;
    case 3: return 34 + downRight(1);
    case 6: return 36 + downLeft(1);
    case 12: return 38 + upLeft(1);
    case 9: return 40 + upRight(1);
    case 7: return 42;
    case 11: return 43;
    case 13: return 44;
    case 14: return 45;
    default: return 46;
  }
}

function autotileShape(tileId: number, same: Connected): number {
  const kind = kindOf(tileId);
  const border = (dx: number, dy: number, bit: number): number => (same(dx, dy) ? 0 : bit);
  const isWaterfall = tileId < 2816 && kind >= 4 && kind % 2 === 1;
  if (isWaterfall) return border(-1, 0, 1) + border(1, 0, 2);
  // A3 is all walls and roofs; in A4, rows alternate between wall tops and wall sides.
  const isWall = (tileId >= A3 && tileId < A4) || (tileId >= A4 && kind % 16 >= 8);
  if (isWall) return border(-1, 0, 1) + border(0, -1, 2) + border(1, 0, 4) + border(0, 1, 8);
  return floorShape(same);
}

export interface Rect {
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Index into a map's flat tile array. */
export function tileIndex(map: Pick<MzMap, "width" | "height">, x: number, y: number, layer: number): number {
  return (layer * map.height + y) * map.width + x;
}

/** Redraw the borders of autotiles in and directly around a region, as the editor does while painting. */
export function refreshAutotiles(map: MzMap, { layer, x, y, width, height }: Rect): void {
  const at = (tx: number, ty: number): number | undefined =>
    tx < 0 || ty < 0 || tx >= map.width || ty >= map.height ? undefined : map.data[tileIndex(map, tx, ty, layer)];
  for (let ty = Math.max(0, y - 1); ty < Math.min(map.height, y + height + 1); ty++) {
    for (let tx = Math.max(0, x - 1); tx < Math.min(map.width, x + width + 1); tx++) {
      const tileId = at(tx, ty);
      if (tileId === undefined || !isAutotile(tileId)) continue;
      const kind = kindOf(tileId);
      // Tiles beyond the map edge count as matching, so areas do not get a border at the edge.
      const same: Connected = (dx, dy) => {
        const other = at(tx + dx, ty + dy);
        return other === undefined || (isAutotile(other) && kindOf(other) === kind);
      };
      map.data[tileIndex(map, tx, ty, layer)] = A1 + kind * SHAPES_PER_KIND + autotileShape(tileId, same);
    }
  }
}
