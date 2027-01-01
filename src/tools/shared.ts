import { z } from "zod";
import { MzError } from "../core/errors.js";
import type { MzMap } from "../schemas/map.js";

export const idInput = z.number().int().min(1);

export const allowMissingAssets = z
  .boolean()
  .default(false)
  .describe("Accept image/audio names that do not exist yet, e.g. when the files will be added later");

export const pagination = {
  limit: z.number().int().min(1).max(500).default(100),
  offset: z.number().int().min(0).default(0),
};

/** One page of results, with the total so the caller knows whether to ask for more. */
export function paginate<T>(items: readonly T[], { limit, offset }: { limit: number; offset: number }): { total: number; next_offset?: number; items: T[] } {
  const end = offset + limit;
  return { total: items.length, ...(end < items.length ? { next_offset: end } : {}), items: items.slice(offset, end) };
}

export function requireEvent(map: MzMap, mapId: number, eventId: number): NonNullable<MzMap["events"][number]> {
  const event = map.events[eventId];
  if (!event) {
    throw new MzError("EVENT_NOT_FOUND", `Event ${eventId} does not exist on map ${mapId}.`, "Call get_map_summary to see the events on this map.");
  }
  return event;
}

export function requireInside(map: MzMap, x: number, y: number, width = 1, height = 1): void {
  if (x + width > map.width || y + height > map.height) {
    throw new MzError(
      "OUT_OF_BOUNDS",
      `(${x}, ${y})${width * height > 1 ? ` with size ${width}x${height}` : ""} does not fit in the map, which is ${map.width}x${map.height}.`,
      `Use x 0-${map.width - 1} and y 0-${map.height - 1}.`,
    );
  }
}
