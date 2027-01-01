import { z } from "zod";

export const pluginEntrySchema = z.looseObject({
  name: z.string().min(1),
  status: z.boolean(),
  description: z.string(),
  parameters: z.record(z.string(), z.unknown()),
});
export type PluginEntry = z.infer<typeof pluginEntrySchema>;
