import { z } from "zod";
import { audioSchema, int } from "./common.js";

const names = z
  .array(z.string().nullable())
  .refine((list) => list.length > 0 && !list[0], "Index 0 is unused and must stay empty");

const vehicle = z.looseObject({
  bgm: audioSchema, characterIndex: int, characterName: z.string(), startMapId: int, startX: int, startY: int,
});

export const systemSchema = z.looseObject({
  gameTitle: z.string(),
  currencyUnit: z.string(),
  startMapId: int.min(0), startX: int.min(0), startY: int.min(0),
  partyMembers: z.array(int.min(1)),
  switches: names,
  variables: names,
  versionId: int.optional(),
  locale: z.string().optional(),
  boat: vehicle.optional(), ship: vehicle.optional(), airship: vehicle.optional(),
  advanced: z
    .looseObject({
      screenWidth: int.min(1), screenHeight: int.min(1), uiAreaWidth: int.min(1), uiAreaHeight: int.min(1),
    })
    .optional(),
});
export type MzSystem = z.infer<typeof systemSchema>;
