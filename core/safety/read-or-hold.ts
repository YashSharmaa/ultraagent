/**
 * A read that decides whether something of theirs goes, in three states (SAF1): `present` with what
 * it read, `absent` where the read itself proved there is nothing (no row, no object), and
 * `unread` where it could not say (a throw, a time-out, a value that no longer parses after a
 * deploy). Only `absent`, or what `present` holds, may lead to a delete, a send, a charge or an
 * end; `unread` holds the thing and is named on the receipt as not checked (the founder's rule of
 * 3 December 2026: an unreadable record may hold, it may never delete). Pure: the caller logs.
 */
export type HeldRead<T> =
  | { readonly state: "present"; readonly value: T }
  | { readonly state: "absent" }
  | { readonly state: "unread"; readonly cause: unknown };

/**
 * Runs `read` and says which of the three it came to. `undefined` from the read is `absent`, so a
 * read that would rather hold than prove absence must throw, never answer `undefined`.
 */
export async function readOrHold<T>(
  read: () => Promise<T | undefined>
): Promise<HeldRead<T>> {
  try {
    const value = await read();
    return value === undefined
      ? { state: "absent" }
      : { state: "present", value };
  } catch (cause) {
    return { state: "unread", cause };
  }
}
