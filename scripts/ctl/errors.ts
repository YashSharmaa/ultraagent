/** How a command says it was used wrongly, or that it could not do what was asked. */
export class UsageError extends Error {}
export class RefusedError extends Error {}

/**
 * A database failure is an operator problem, not a crash. It writes nothing. A refusal or a wrong
 * command the work itself said (the prompt registry's shared changes, decision PRG118) stays what
 * it was.
 */
export async function refusedIfUnreachable<T>(work: Promise<T>) {
  try {
    return await work;
  } catch (cause) {
    if (cause instanceof RefusedError || cause instanceof UsageError) {
      throw cause;
    }
    throw new RefusedError(
      "The database refused the change, so nothing was written. Is DATABASE_URL reachable, and has `pnpm db:migrate` run?",
      { cause }
    );
  }
}
