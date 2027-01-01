import { isObject } from "./objects.js";

/**
 * Serialize data the way the RPG Maker MZ editor does, so that version-control
 * diffs stay one line per record: arrays of records get a line per entry, maps
 * put `data` and each event on their own line, and everything else is compact.
 */
export function stringifyMz(value: unknown): string {
  if (Array.isArray(value)) return stringifyRows(value);
  if (isObject(value) && Array.isArray(value["data"]) && Array.isArray(value["events"])) {
    let out = "{\n";
    let separator = "";
    for (const [key, item] of Object.entries(value)) {
      const ownLine = key === "data" || key === "events";
      out += separator + (ownLine && separator !== "" ? "\n" : "");
      out += `${JSON.stringify(key)}:${key === "events" ? stringifyRows(item as unknown[]) : JSON.stringify(item)}`;
      separator = ",";
    }
    return `${out}\n}`;
  }
  return JSON.stringify(value);
}

function stringifyRows(rows: unknown[]): string {
  return rows.length === 0 ? "[]" : `[\n${rows.map((row) => JSON.stringify(row)).join(",\n")}\n]`;
}

/** Re-apply the line endings and trailing newline of the file being replaced. */
export function matchTextStyle(text: string, previous: string | undefined): string {
  if (previous === undefined) return text;
  const withEnding = /\n$/.test(previous) && !/\n$/.test(text) ? `${text}\n` : text;
  return previous.includes("\r\n") ? withEnding.replace(/\r?\n/g, "\r\n") : withEnding;
}
