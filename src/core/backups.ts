import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { MzError } from "./errors.js";

const manifestSchema = z.object({
  id: z.string(),
  operation: z.string(),
  created_at: z.string(),
  /** `existed: false` marks a file the operation created, which a restore removes. */
  files: z.array(z.object({ path: z.string(), existed: z.boolean() })),
});
export type BackupManifest = z.infer<typeof manifestSchema>;

const ID_PATTERN = /^\d{8}T\d{9}Z-[0-9a-f]{6}$/;

/** Snapshots of the files each write is about to change, one folder per operation. */
export class BackupStore {
  constructor(
    readonly directory: string,
    readonly limit: number,
  ) {}

  async create(operation: string, files: readonly { path: string; previous: string | undefined }[]): Promise<string> {
    const now = new Date().toISOString();
    const id = `${now.replace(/[-:.]/g, "")}-${randomBytes(3).toString("hex")}`;
    const folder = join(this.directory, id);
    for (const { path, previous } of files) {
      if (previous === undefined) continue;
      const target = join(folder, "files", path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, previous, "utf8");
    }
    await mkdir(folder, { recursive: true });
    const manifest: BackupManifest = {
      id, operation, created_at: now,
      files: files.map(({ path, previous }) => ({ path, existed: previous !== undefined })),
    };
    await writeFile(join(folder, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
    await this.prune();
    return id;
  }

  /** Newest first. */
  async list(): Promise<BackupManifest[]> {
    const manifests: BackupManifest[] = [];
    for (const id of await this.ids()) manifests.push(await this.manifest(id));
    return manifests;
  }

  async load(id: string): Promise<{ manifest: BackupManifest; files: { path: string; text: string | undefined }[] }> {
    if (!(await this.ids()).includes(id)) {
      throw new MzError("BACKUP_NOT_FOUND", `No backup with id "${id}".`, 'Call manage_backups with action "list" to see the available ids.');
    }
    const manifest = await this.manifest(id);
    const files = await Promise.all(
      manifest.files.map(async ({ path, existed }) => {
        if (!/^(data\/\w+\.json|js\/plugins\.js)$/.test(path)) {
          throw new MzError("INVALID_BACKUP", `Backup "${id}" names an unexpected file: ${path}`);
        }
        return { path, text: existed ? await readFile(join(this.directory, id, "files", path), "utf8") : undefined };
      }),
    );
    return { manifest, files };
  }

  private async manifest(id: string): Promise<BackupManifest> {
    try {
      return manifestSchema.parse(JSON.parse(await readFile(join(this.directory, id, "manifest.json"), "utf8")));
    } catch (error) {
      throw new MzError("INVALID_BACKUP", `Backup "${id}" has an unreadable manifest: ${(error as Error).message}`, `Delete the folder ${join(this.directory, id)} if it is no longer needed.`);
    }
  }

  private async ids(): Promise<string[]> {
    try {
      return (await readdir(this.directory)).filter((name) => ID_PATTERN.test(name)).sort().reverse();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private async prune(): Promise<void> {
    for (const id of (await this.ids()).slice(this.limit)) {
      await rm(join(this.directory, id), { recursive: true, force: true });
    }
  }
}
