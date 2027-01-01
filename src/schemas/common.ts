import { z } from "zod";

// Every schema here is "loose": only fields the engine depends on are checked,
// and unknown fields (plugin data, newer editor fields) pass through untouched.

export const int = z.number().int();
export const id = int.min(1);
/** A reference where 0 (or -1 for animations) means "none". */
export const optionalId = int;

export const audioSchema = z.looseObject({
  name: z.string(),
  volume: z.number(),
  pitch: z.number(),
  pan: z.number(),
});

export const rawCommandSchema = z.looseObject({
  code: int.min(0),
  indent: int.min(0),
  parameters: z.array(z.unknown()),
});
export type RawCommand = z.infer<typeof rawCommandSchema>;

export const traitSchema = z.looseObject({ code: int, dataId: int, value: z.number() });
export const effectSchema = z.looseObject({ code: int, dataId: int, value1: z.number(), value2: z.number() });
export const damageSchema = z.looseObject({
  critical: z.boolean(),
  elementId: int,
  formula: z.string(),
  type: int.min(0).max(6),
  variance: z.number(),
});

/** An RPG Maker record array: `null` at index 0, and every record's `id` equal to its index. */
export function recordArray<T extends z.ZodType>(record: T) {
  return z.array(z.union([z.null(), record])).superRefine((rows, ctx) => {
    if (rows.length === 0 || rows[0] !== null) {
      ctx.addIssue({ code: "custom", path: [0], message: "Index 0 must be null (RPG Maker arrays are 1-indexed)" });
    }
    rows.forEach((row, index) => {
      const rowId = (row as { id?: unknown } | null)?.id;
      if (row !== null && index > 0 && rowId !== index) {
        ctx.addIssue({ code: "custom", path: [index, "id"], message: `Record at index ${index} has id ${String(rowId)}; id must equal the index` });
      }
    });
  });
}
