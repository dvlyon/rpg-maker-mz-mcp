import { z } from "zod";

export interface FieldIssue {
  path: string;
  message: string;
}

export function formatPath(path: readonly PropertyKey[], prefix = ""): string {
  return path.reduce<string>(
    (out, part) => (typeof part === "number" ? `${out}[${part}]` : out === "" ? String(part) : `${out}.${String(part)}`),
    prefix,
  );
}

/**
 * Flatten a Zod error to one line per problem. For unions, only the branch that
 * came closest to matching is reported, which is what the caller meant to send.
 */
export function formatIssues(error: z.ZodError, prefix = ""): FieldIssue[] {
  return flatten(error.issues, prefix);
}

function flatten(issues: readonly z.core.$ZodIssue[], prefix: string): FieldIssue[] {
  return issues.flatMap((issue): FieldIssue[] => {
    const path = formatPath(issue.path, prefix);
    if (issue.code === "invalid_union" && issue.errors.length > 0) {
      const score = (branch: readonly z.core.$ZodIssue[]): number =>
        branch.reduce((sum, item) => sum + (item.path.length === 0 && item.code === "invalid_type" ? 100 : 1), 0);
      const best = [...issue.errors].sort((a, b) => score(a) - score(b))[0] ?? [];
      const typeOnly = issue.errors.every((branch) => score(branch) >= 100);
      if (typeOnly) {
        const messages = [...new Set(issue.errors.flat().map((item) => item.message))];
        return [{ path, message: messages.join(" OR ") }];
      }
      return flatten(best, path);
    }
    return [{ path: path || "(root)", message: issue.message }];
  });
}

/** JSON Schema for tool inputs and reference docs, without noise that only costs tokens. */
export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
    override: ({ jsonSchema }) => {
      if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete jsonSchema.maximum;
      if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) delete jsonSchema.minimum;
    },
  }) as Record<string, unknown>;
  delete json["$schema"];
  return json;
}
