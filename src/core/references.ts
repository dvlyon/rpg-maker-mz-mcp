import type { RawCommand } from "../schemas/common.js";
import type { DatabaseType, DbRecord } from "../schemas/database.js";
import type { MapEvent, MzMap } from "../schemas/map.js";
import type { MzSystem } from "../schemas/system.js";
import { isObject, type Json } from "../utils/objects.js";
import type { AssetFolder } from "./assets.js";

export const KIND_TO_TYPE = {
  actor: "Actors", class: "Classes", skill: "Skills", item: "Items", weapon: "Weapons", armor: "Armors", enemy: "Enemies",
  troop: "Troops", state: "States", common_event: "CommonEvents", tileset: "Tilesets", animation: "Animations",
} as const satisfies Record<string, DatabaseType>;
export type DbKind = keyof typeof KIND_TO_TYPE;
export const REFERENCE_KINDS = [...(Object.keys(KIND_TO_TYPE) as DbKind[]), "map", "switch", "variable", "map_event"] as const;
export type RefKind = (typeof REFERENCE_KINDS)[number];

export interface IdRef {
  kind: RefKind;
  id: number;
  /** Last id of a switch or variable range. */
  endId?: number;
  /** Target tile, for references to a map. */
  position?: { x: number; y: number };
  /** Found inside a script or text escape code, where the match is a good guess rather than certain. */
  textual?: boolean;
  path: string;
}
export interface AssetRef {
  kind: "asset";
  folder: AssetFolder;
  name: string;
  path: string;
}
export type Ref = IdRef | AssetRef;

export function covers(ref: Ref, kind: RefKind, id: number): boolean {
  return ref.kind === kind && ref.id <= id && id <= (ref.endId ?? ref.id);
}

/**
 * Collects references while tolerating damaged data: values of the wrong type
 * are skipped, because schema validation reports those separately.
 */
class Collector {
  readonly refs: Ref[] = [];

  id(kind: RefKind, value: unknown, path: string, extra: Partial<IdRef> = {}): void {
    if (typeof value === "number" && value > 0) this.refs.push({ kind, id: value, path, ...extra });
  }

  asset(folder: AssetFolder, name: unknown, path: string): void {
    if (typeof name === "string" && name !== "") this.refs.push({ kind: "asset", folder, name, path });
  }

  audio(folder: AssetFolder, audio: unknown, path: string): void {
    if (isObject(audio)) this.asset(folder, audio["name"], `${path}.name`);
  }

  script(code: unknown, path: string): void {
    if (typeof code !== "string") return;
    for (const [, object, id] of code.matchAll(/\$game(Switches|Variables)\s*\.\s*(?:setValue|value)\s*\(\s*(\d+)/g)) {
      this.id(object === "Switches" ? "switch" : "variable", Number(id), path, { textual: true });
    }
  }

  text(text: unknown, path: string): void {
    if (typeof text !== "string") return;
    for (const [, code = "", id] of text.matchAll(/\\([VN])\[(\d+)\]/gi)) {
      this.id(code.toUpperCase() === "V" ? "variable" : "actor", Number(id), path, { textual: true });
    }
  }
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const objects = (value: unknown): Json[] => list(value).map((item) => (isObject(item) ? item : {}));

const TRAIT_KINDS: Record<number, DbKind> = { 13: "state", 14: "state", 32: "state", 35: "skill", 43: "skill", 44: "skill" };
const EFFECT_KINDS: Record<number, DbKind> = { 21: "state", 22: "state", 43: "skill", 44: "common_event" };
const GOODS: DbKind[] = ["item", "weapon", "armor"];
const DUAL_WIELD = 55;

export function recordRefs(type: DatabaseType, record: DbRecord, classes: readonly (DbRecord | null)[] = []): Ref[] {
  const c = new Collector();
  const r = record as Json;
  objects(r["traits"]).forEach((trait, i) => {
    const kind = TRAIT_KINDS[trait["code"] as number];
    if (kind) c.id(kind, trait["dataId"], `traits[${i}].dataId`);
  });
  objects(r["effects"]).forEach((effect, i) => {
    const kind = EFFECT_KINDS[effect["code"] as number];
    if (kind) c.id(kind, effect["dataId"], `effects[${i}].dataId`);
  });
  if (type !== "Animations") c.id("animation", r["animationId"], "animationId");

  switch (type) {
    case "Actors": {
      c.id("class", r["classId"], "classId");
      // With dual wield, the second slot holds a weapon instead of a shield.
      const owners = [r, classes[r["classId"] as number] ?? {}] as Json[];
      const dualWield = owners.some((owner) => objects(owner["traits"]).some((t) => t["code"] === DUAL_WIELD && t["dataId"] === 1));
      list(r["equips"]).forEach((itemId, slot) => c.id(slot === 0 || (slot === 1 && dualWield) ? "weapon" : "armor", itemId, `equips[${slot}]`));
      c.asset("img/characters", r["characterName"], "characterName");
      c.asset("img/faces", r["faceName"], "faceName");
      c.asset("img/sv_actors", r["battlerName"], "battlerName");
      break;
    }
    case "Classes":
      objects(r["learnings"]).forEach((learning, i) => c.id("skill", learning["skillId"], `learnings[${i}].skillId`));
      break;
    case "Enemies":
      objects(r["actions"]).forEach((action, i) => {
        c.id("skill", action["skillId"], `actions[${i}].skillId`);
        if (action["conditionType"] === 4) c.id("state", action["conditionParam1"], `actions[${i}].conditionParam1`);
        if (action["conditionType"] === 6) c.id("switch", action["conditionParam1"], `actions[${i}].conditionParam1`);
      });
      objects(r["dropItems"]).forEach((drop, i) => {
        const kind = GOODS[(drop["kind"] as number) - 1];
        if (kind) c.id(kind, drop["dataId"], `dropItems[${i}].dataId`);
      });
      // Resolved against img/sv_enemies as well, since the folder depends on the battle view setting.
      c.asset("img/enemies", r["battlerName"], "battlerName");
      break;
    case "Troops":
      objects(r["members"]).forEach((member, i) => c.id("enemy", member["enemyId"], `members[${i}].enemyId`));
      objects(r["pages"]).forEach((page, i) => {
        const conditions = isObject(page["conditions"]) ? page["conditions"] : {};
        if (conditions["actorValid"]) c.id("actor", conditions["actorId"], `pages[${i}].conditions.actorId`);
        if (conditions["switchValid"]) c.id("switch", conditions["switchId"], `pages[${i}].conditions.switchId`);
        commandRefs(c, page["list"], `pages[${i}].list`);
      });
      break;
    case "CommonEvents":
      if (r["trigger"] !== 0) c.id("switch", r["switchId"], "switchId");
      commandRefs(c, r["list"], "list");
      break;
    case "Tilesets":
      list(r["tilesetNames"]).forEach((name, i) => c.asset("img/tilesets", name, `tilesetNames[${i}]`));
      break;
    case "Animations":
      c.asset("effects", r["effectName"], "effectName");
      for (const key of ["animation1Name", "animation2Name"]) c.asset("img/animations", r[key], key);
      for (const key of ["soundTimings", "timings"]) objects(r[key]).forEach((timing, i) => c.audio("audio/se", timing["se"], `${key}[${i}].se`));
      break;
  }
  return c.refs;
}

/** References made by the map itself, not by its events. */
export function mapRefs(map: MzMap): Ref[] {
  const c = new Collector();
  c.id("tileset", map.tilesetId, "tilesetId");
  c.audio("audio/bgm", map.bgm, "bgm");
  c.audio("audio/bgs", map.bgs, "bgs");
  c.asset("img/parallaxes", map.parallaxName, "parallaxName");
  if (map.specifyBattleback) {
    c.asset("img/battlebacks1", map.battleback1Name, "battleback1Name");
    c.asset("img/battlebacks2", map.battleback2Name, "battleback2Name");
  }
  objects(map.encounterList).forEach((encounter, i) => c.id("troop", encounter["troopId"], `encounterList[${i}].troopId`));
  return c.refs;
}

export function eventRefs(event: MapEvent): Ref[] {
  const c = new Collector();
  objects(event.pages).forEach((page, i) => {
    const at = `pages[${i}]`;
    const k = isObject(page["conditions"]) ? page["conditions"] : {};
    if (k["switch1Valid"]) c.id("switch", k["switch1Id"], `${at}.conditions.switch1Id`);
    if (k["switch2Valid"]) c.id("switch", k["switch2Id"], `${at}.conditions.switch2Id`);
    if (k["variableValid"]) c.id("variable", k["variableId"], `${at}.conditions.variableId`);
    if (k["itemValid"]) c.id("item", k["itemId"], `${at}.conditions.itemId`);
    if (k["actorValid"]) c.id("actor", k["actorId"], `${at}.conditions.actorId`);
    if (isObject(page["image"])) c.asset("img/characters", page["image"]["characterName"], `${at}.image.characterName`);
    if (page["moveType"] === 3) routeRefs(c, page["moveRoute"], `${at}.moveRoute`);
    commandRefs(c, page["list"], `${at}.list`);
  });
  return c.refs;
}

export function systemRefs(system: MzSystem): Ref[] {
  const c = new Collector();
  const s = system as Json;
  c.id("map", s["startMapId"], "startMapId", { position: { x: system.startX, y: system.startY } });
  list(s["partyMembers"]).forEach((actor, i) => c.id("actor", actor, `partyMembers[${i}]`));
  for (const key of ["boat", "ship", "airship"]) {
    const vehicle = s[key];
    if (!isObject(vehicle)) continue;
    c.id("map", vehicle["startMapId"], `${key}.startMapId`, { position: { x: vehicle["startX"] as number, y: vehicle["startY"] as number } });
    c.asset("img/characters", vehicle["characterName"], `${key}.characterName`);
    c.audio("audio/bgm", vehicle["bgm"], `${key}.bgm`);
  }
  for (const key of ["titleBgm", "battleBgm"]) c.audio("audio/bgm", s[key], key);
  for (const key of ["victoryMe", "defeatMe", "gameoverMe"]) c.audio("audio/me", s[key], key);
  list(s["sounds"]).forEach((sound, i) => c.audio("audio/se", sound, `sounds[${i}]`));
  c.asset("img/titles1", s["title1Name"], "title1Name");
  c.asset("img/titles2", s["title2Name"], "title2Name");
  c.asset("img/battlebacks1", s["battleback1Name"], "battleback1Name");
  c.asset("img/battlebacks2", s["battleback2Name"], "battleback2Name");
  return c.refs;
}

function routeRefs(c: Collector, route: unknown, path: string): void {
  if (!isObject(route)) return;
  objects(route["list"]).forEach((step, i) => {
    const at = `${path}.list[${i}]`;
    const [first] = list(step["parameters"]);
    switch (step["code"]) {
      case 27: case 28: return c.id("switch", first, at);
      case 41: return c.asset("img/characters", first, at);
      case 44: return c.audio("audio/se", first, at);
      case 45: return c.script(first, at);
    }
  });
}

function commandRefs(c: Collector, commands: unknown, path: string): void {
  (objects(commands) as RawCommand[]).forEach((command, i) => {
    if (Array.isArray(command.parameters)) oneCommandRefs(c, command.code, command.parameters, `${path}[${i}]`);
  });
}

const AUDIO_COMMANDS: Record<number, AssetFolder> = {
  132: "audio/bgm", 133: "audio/me", 139: "audio/me", 241: "audio/bgm", 245: "audio/bgs", 249: "audio/me", 250: "audio/se",
};

function oneCommandRefs(c: Collector, code: number, p: unknown[], at: string): void {
  const audioFolder = AUDIO_COMMANDS[code];
  if (audioFolder) return c.audio(audioFolder, p[0], at);
  /** `[type, value]` pairs where type 1 means "read from variable". */
  const operand = (type: unknown, value: unknown): void => {
    if (type === 1) c.id("variable", value, at);
  };
  const actor = (type: unknown, value: unknown): void => c.id(type === 1 ? "variable" : "actor", value, at);
  const location = (type: unknown, map: unknown, x: unknown, y: unknown): void => {
    if (type === 1) for (const value of [map, x, y]) c.id("variable", value, at);
    else c.id("map", map, at, { position: { x: x as number, y: y as number } });
  };

  switch (code) {
    case 101: c.asset("img/faces", p[0], at); return c.text(p[4], at);
    case 401: case 405: return c.text(p[0], at);
    case 102: return list(p[0]).forEach((choice) => c.text(choice, at));
    case 103: case 104: return c.id("variable", p[0], at);
    case 111: return conditionRefs(c, p, at);
    case 117: return c.id("common_event", p[0], at);
    case 121: return c.id("switch", p[0], at, { endId: p[1] as number });
    case 122:
      c.id("variable", p[0], at, { endId: p[1] as number });
      if (p[3] === 1) c.id("variable", p[4], at);
      if (p[3] === 3) {
        const kind = ([...GOODS, "actor"] as DbKind[])[p[4] as number];
        if (kind) c.id(kind, p[5], at);
        else if (p[4] === 5) c.id("map_event", p[5], at);
      }
      if (p[3] === 4) c.script(p[4], at);
      return;
    case 125: return operand(p[1], p[2]);
    case 126: case 127: case 128: c.id(GOODS[code - 126] as DbKind, p[0], at); return operand(p[2], p[3]);
    case 129: case 303: case 320: case 324: case 325: return c.id("actor", p[0], at);
    case 140: return c.audio("audio/bgm", p[1], at);
    case 201: return location(p[0], p[1], p[2], p[3]);
    case 202: return location(p[1], p[2], p[3], p[4]);
    case 203:
      c.id("map_event", p[0], at);
      if (p[1] === 1) for (const value of [p[2], p[3]]) c.id("variable", value, at);
      if (p[1] === 2) c.id("map_event", p[2], at);
      return;
    case 205: c.id("map_event", p[0], at); return routeRefs(c, p[1], at);
    case 212: c.id("map_event", p[0], at); return c.id("animation", p[1], at);
    case 213: return c.id("map_event", p[0], at);
    case 231: case 232:
      if (code === 231) c.asset("img/pictures", p[1], at);
      if (p[3] === 1) for (const value of [p[4], p[5]]) c.id("variable", value, at); return;
    case 261: return c.asset("movies", p[0], at);
    case 282: return c.id("tileset", p[0], at);
    case 283: c.asset("img/battlebacks1", p[0], at); return c.asset("img/battlebacks2", p[1], at);
    case 284: return c.asset("img/parallaxes", p[0], at);
    case 285:
      c.id("variable", p[0], at);
      if (p[2] === 1) for (const value of [p[3], p[4]]) c.id("variable", value, at);
      return;
    case 301: if (p[0] === 0) c.id("troop", p[1], at); return operand(p[0], p[1]);
    case 302: case 605: {
      const kind = GOODS[p[0] as number];
      if (kind) c.id(kind, p[1], at);
      return;
    }
    case 311: case 312: case 315: case 316: case 326: actor(p[0], p[1]); return operand(p[3], p[4]);
    case 313: actor(p[0], p[1]); return c.id("state", p[3], at);
    case 314: return actor(p[0], p[1]);
    case 317: actor(p[0], p[1]); return operand(p[4], p[5]);
    case 318: actor(p[0], p[1]); return c.id("skill", p[3], at);
    case 319: c.id("actor", p[0], at); return c.id(p[1] === 1 ? "weapon" : "armor", p[2], at);
    case 321: c.id("actor", p[0], at); return c.id("class", p[1], at);
    case 322:
      c.id("actor", p[0], at);
      c.asset("img/characters", p[1], at);
      c.asset("img/faces", p[3], at);
      return c.asset("img/sv_actors", p[5], at);
    case 323: return c.asset("img/characters", p[1], at);
    case 331: case 332: case 342: return operand(p[2], p[3]);
    case 333: return c.id("state", p[2], at);
    case 336: return c.id("enemy", p[1], at);
    case 337: return c.id("animation", p[1], at);
    case 339: if (p[0] === 1) c.id("actor", p[1], at); return c.id("skill", p[2], at);
    case 355: case 655: return c.script(p[0], at);
  }
}

function conditionRefs(c: Collector, [kind, a, b, value]: unknown[], at: string): void {
  switch (kind) {
    case 0: return c.id("switch", a, at);
    case 1: c.id("variable", a, at); if (b === 1) c.id("variable", value, at); return;
    case 4: {
      c.id("actor", a, at);
      const checked = ({ 2: "class", 3: "skill", 4: "weapon", 5: "armor", 6: "state" } as Record<number, DbKind>)[b as number];
      if (checked) c.id(checked, value, at);
      return;
    }
    case 5: if (b === 1) c.id("state", value, at); return;
    case 6: return c.id("map_event", a, at);
    case 8: case 9: case 10: return c.id(GOODS[kind - 8] as DbKind, a, at);
    case 12: return c.script(a, at);
  }
}
