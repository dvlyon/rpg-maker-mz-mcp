import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export async function readTextIfExists(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Antivirus and the editor can briefly hold a file open on Windows, so a refused rename is retried. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (attempt >= 5 || !["EPERM", "EACCES", "EBUSY"].includes(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 * 2 ** attempt));
    }
  }
}

export interface FileWrite {
  path: string;
  text: string;
  /** Current contents, or undefined when the file does not exist yet. Used to roll back. */
  previous: string | undefined;
}

/**
 * Write several files as one unit. Everything is written and flushed to temp
 * files beside the targets first, then renamed into place. If a rename fails,
 * the files already replaced are restored, so related files never disagree.
 */
export async function writeFilesAtomic(writes: readonly FileWrite[]): Promise<void> {
  const staged: { temp: string; target: string; write: FileWrite }[] = [];
  const replaced: typeof staged = [];
  try {
    for (const write of writes) {
      await mkdir(dirname(write.path), { recursive: true });
      // Follow symlinks so that a linked data file is updated rather than replaced by a regular file.
      const target = await realpath(write.path).catch(() => write.path);
      const temp = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString("hex")}.tmp`);
      staged.push({ temp, target, write });
      const handle = await open(temp, "wx");
      try {
        await handle.writeFile(write.text, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    for (const item of staged) {
      await renameWithRetry(item.temp, item.target);
      replaced.push(item);
    }
  } catch (error) {
    const failures: unknown[] = [error];
    for (const { target, write } of replaced.reverse()) {
      try {
        if (write.previous === undefined) await rm(target, { force: true });
        else await writeFilesAtomic([{ path: target, text: write.previous, previous: write.previous }]);
      } catch (rollbackError) {
        failures.push(rollbackError);
      }
    }
    await Promise.allSettled(staged.map(({ temp }) => rm(temp, { force: true })));
    if (failures.length > 1) {
      throw new AggregateError(failures, `Write failed and could not be fully rolled back: ${failures.map(String).join("; ")}`);
    }
    throw error;
  }
}
