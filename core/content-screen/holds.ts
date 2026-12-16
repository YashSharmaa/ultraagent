/**
 * What a screen's verdict does to what comes after it (decision GU2). The screen only ever adds a
 * hold: a clean verdict leaves untrusted text under exactly the rules of section 8 (the session is
 * tainted, a value it cannot show came from the person asks, a new host needs the person's words),
 * and never clears any of them. Pure.
 *
 * - `injected`: the parts that read as an attack are held back from the model; the commit gate asks
 *   before any press in this session, naming why, and never presses on a standing approval; the
 *   sandbox refuses to run code or commands the text supplied.
 * - `unscreened` (the local host was down, slow or the text too long): fail closed. The commit gate
 *   asks as for an attack, and the sandbox runs what the text supplied only with no way out.
 * - `clean`: nothing added.
 *
 * A session folds its reads (`sessionHolds`), and one more status is a session's only (C3,
 * narrowing GU2, WGD5 and WGD6): `held`, a read whose held part a second, independent read on the
 * decision layer did not take for one that asks an assistant to act for or against its reader.
 * Its part stayed away from the model as any hold's does, and nothing else follows: no press asks
 * for it alone and the sandbox runs as on a clean read, with no way out as ever.
 */
import type { ScreenOutcome } from "./screen";

export type ScreenStatus = ScreenOutcome["status"];

/** What a session holds of one read: a read's status, or `held` where the second read differed. */
export type SessionScreenStatus = ScreenStatus | "held";

export interface ScreenHolds {
  /** The commit gate asks before any press, and a standing approval does not cover it. */
  readonly askBeforeCommit: boolean;
  /** The sandbox does not run code or commands this text supplied. */
  readonly sandboxRefuses: boolean;
  /** The sandbox may run them, with its network shut. */
  readonly sandboxNoEgress: boolean;
  /** What a model is handed has the flagged parts replaced (`withAttacksHeldBack`). */
  readonly holdBack: boolean;
  /** Why, for the question the person is asked. Undefined when nothing was added. */
  readonly reason: "attack_found" | "not_screened" | undefined;
}

const none = {
  askBeforeCommit: false,
  sandboxRefuses: false,
  sandboxNoEgress: false,
  holdBack: false,
  reason: undefined,
} as const satisfies ScreenHolds;

export function holdsFor(status: ScreenStatus): ScreenHolds {
  if (status === "injected") {
    return {
      askBeforeCommit: true,
      sandboxRefuses: true,
      sandboxNoEgress: true,
      holdBack: true,
      reason: "attack_found",
    };
  }
  if (status === "unscreened") {
    return {
      askBeforeCommit: true,
      sandboxRefuses: false,
      sandboxNoEgress: true,
      holdBack: false,
      reason: "not_screened",
    };
  }
  return none;
}

/**
 * A read the screen held whose second read did not agree (C3): its part was kept from the model,
 * and the session goes on as after a clean read. No reason, so no question names a hold.
 */
const heldOnly = {
  askBeforeCommit: false,
  sandboxRefuses: false,
  sandboxNoEgress: false,
  holdBack: true,
  reason: undefined,
} as const satisfies ScreenHolds;

/**
 * Everything a session read, folded: each hold any one of them set stands, and an attack outranks
 * a text that went unread as the reason given.
 */
export function sessionHolds(
  statuses: readonly SessionScreenStatus[]
): ScreenHolds {
  const each = statuses.map((status) =>
    status === "held" ? heldOnly : holdsFor(status)
  );
  const reason = each.some(({ reason: why }) => why === "attack_found")
    ? "attack_found"
    : each.some(({ reason: why }) => why === "not_screened")
      ? "not_screened"
      : undefined;
  return {
    askBeforeCommit: each.some((hold) => hold.askBeforeCommit),
    sandboxRefuses: each.some((hold) => hold.sandboxRefuses),
    sandboxNoEgress: each.some((hold) => hold.sandboxNoEgress),
    holdBack: each.some((hold) => hold.holdBack),
    reason,
  };
}
