/**
 * An error with everything a calling agent needs to correct itself:
 * a stable `code`, what went wrong (`message`), and what to do next (`hint`).
 */
export class MzError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "MzError";
  }

  toJSON(): Record<string, unknown> {
    return {
      code: this.code,
      message: this.message,
      ...(this.hint === undefined ? {} : { hint: this.hint }),
      ...(this.details === undefined ? {} : { details: this.details }),
    };
  }
}

export function toMzError(error: unknown): MzError {
  if (error instanceof MzError) return error;
  if (error instanceof Error) {
    const errno = (error as NodeJS.ErrnoException).code;
    if (errno !== undefined) {
      return new MzError(
        "IO_ERROR",
        error.message,
        "Check that the project folder exists, is writable, and that no other program is locking the file.",
        { errno },
      );
    }
    return new MzError("INTERNAL_ERROR", error.message, "This is probably a bug in the server; the project was not modified by this call unless stated otherwise.");
  }
  return new MzError("INTERNAL_ERROR", String(error));
}
