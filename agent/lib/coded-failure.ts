/**
 * The framework logs what a tool throws, and a database error's message holds the query and
 * every parameter, so an outage would print a person's profile to the log. So a tool's work
 * runs through here: what escapes is a code, with no message of its own and no cause.
 */
export class ToolWorkError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`This could not be done just now (${code}).`);
    this.name = "ToolWorkError";
    this.code = code;
  }
}

/** Postgres's own code for what went wrong, which is the one thing here that holds no words. */
function codeOf(cause: unknown, depth = 0): string {
  if (depth > 4 || !(cause instanceof Error)) return "tool.failed";
  if ("code" in cause && /^[0-9A-Z]{5}$/u.test(String(cause.code))) {
    return `db.${String(cause.code)}`;
  }
  return codeOf(cause.cause, depth + 1);
}

/** Postgres refuses a NUL in text, so one in what a model passed would fail the whole write. */
export function withoutNul<TValue>(value: TValue): TValue {
  // SAFETY: JSON in, and the same shape out, with the character gone from its strings.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A deep copy of its own input.
  return JSON.parse(JSON.stringify(value).replaceAll("\\u0000", "")) as TValue;
}

/** Runs work whose failure could quote what it was given. Aborts stay what they are. */
export async function withCodedFailure<TResult>(
  work: () => Promise<TResult>,
  keep: (cause: unknown) => boolean = () => false
): Promise<TResult> {
  try {
    return await work();
  } catch (cause) {
    if (
      keep(cause) ||
      (cause instanceof Error && cause.name === "AbortError")
    ) {
      throw cause;
    }
    throw new ToolWorkError(codeOf(cause));
  }
}
