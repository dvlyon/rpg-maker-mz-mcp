import { readdir } from "node:fs/promises";
import type { Project } from "./project.js";

const IMAGE = ["png", "png_"];
const SOUND = ["ogg", "ogg_", "m4a", "m4a_"];

/** Asset folders and the extensions MZ loads from them. A trailing _ marks encrypted files. */
export const ASSET_FOLDERS = {
  "img/animations": IMAGE, "img/battlebacks1": IMAGE, "img/battlebacks2": IMAGE, "img/characters": IMAGE,
  "img/enemies": IMAGE, "img/faces": IMAGE, "img/parallaxes": IMAGE, "img/pictures": IMAGE, "img/sv_actors": IMAGE,
  "img/sv_enemies": IMAGE, "img/system": IMAGE, "img/tilesets": IMAGE, "img/titles1": IMAGE, "img/titles2": IMAGE,
  "audio/bgm": SOUND, "audio/bgs": SOUND, "audio/me": SOUND, "audio/se": SOUND,
  "effects": ["efkefc"], "movies": ["webm", "mp4"],
} as const satisfies Record<string, readonly string[]>;
export type AssetFolder = keyof typeof ASSET_FOLDERS;
export const ASSET_FOLDER_NAMES = Object.keys(ASSET_FOLDERS) as [AssetFolder, ...AssetFolder[]];

/** Asset names as event commands use them: no extension, subfolders separated by "/". */
export async function listAssetNames(project: Project, folder: AssetFolder): Promise<string[]> {
  let files;
  try {
    files = await readdir(project.resolve(folder), { recursive: true, withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const root = project.resolve(folder);
  const extensions: readonly string[] = ASSET_FOLDERS[folder];
  const result = new Set<string>();
  for (const file of files) {
    const dot = file.name.lastIndexOf(".");
    if (file.isDirectory() || dot < 1 || !extensions.includes(file.name.slice(dot + 1).toLowerCase())) continue;
    const parent = file.parentPath.slice(root.length).replaceAll("\\", "/").replace(/^\//, "");
    result.add((parent === "" ? "" : `${parent}/`) + file.name.slice(0, dot));
  }
  return [...result].sort();
}
