export type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Structural equality that ignores object key order. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
}

/**
 * Merge `patch` into `base` without mutating either. Objects merge recursively,
 * arrays and scalars are replaced, and keys missing from `patch` are kept, so
 * fields added by plugins or newer editor versions always survive an update.
 */
export function mergeDeep(base: Json, patch: Json): Json {
  const result: Json = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || key === "__proto__") continue;
    const current = Object.hasOwn(result, key) ? result[key] : undefined;
    result[key] = isObject(current) && isObject(value) ? mergeDeep(current, value) : value;
  }
  return result;
}

/** Case-insensitive substring test used by every search/filter option. */
export function matches(text: unknown, query: string): boolean {
  return typeof text === "string" && text.toLowerCase().includes(query.toLowerCase());
}
