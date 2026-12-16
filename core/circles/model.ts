/**
 * Circles (wave 9, 9A; decisions CR1 to CR14; bets G1, F4, E1, F8 and 22): two of our people, each
 * in the other's circle, with nothing shared between them until both have said yes to it. A scope
 * is one thing, one way: whose it is (the subject) and who it serves (the viewer). It is live only
 * while both have said yes and neither has taken it back, and either can take it back at once.
 * Nothing is shared by default, and nothing here ever shows one person the other's events, messages
 * or whereabouts: only what the scope says (a free slot, an "about" line, a missed tap, a sign of a
 * scam, a spend to approve). Pure: nothing here reads a clock, a database or a random source.
 */
import { z } from "zod";

/**
 * What a circle can carry, one way each.
 * - `free_busy`: the subject's free and busy times are read to find a time with the viewer, and
 *   only slots both have free are ever shown, never an event.
 * - `eta`: the subject's "about" lines (how far away they are, from their live share) go to the
 *   viewer when the subject asks.
 * - `care_reminders`: the viewer may set reminders that go to the subject (Mum's medicine).
 * - `escalate`: when the subject does not tap a reminder in time, the viewer is told.
 * - `scam_alerts`: when a message the subject asks about has signs of a scam, the viewer is told
 *   which signs, never the message.
 * - `spend_approval`: the subject's spends over the cap wait for the viewer's tap.
 * - `messages`: the subject's own words and things go to the viewer, one line at a time, in the
 *   viewer's own chat (people messaging, PX1, which amends CR1). Granted both ways on one accept,
 *   each way with both yeses, and never asked through an invite: only a request by name makes it.
 */
export const circleScopes = [
  "free_busy",
  "eta",
  "care_reminders",
  "escalate",
  "scam_alerts",
  "spend_approval",
  "messages",
] as const;
export type CircleScope = (typeof circleScopes)[number];

/** The scope a person's own messages travel on (PX1). */
export const messagesScope = "messages" satisfies CircleScope;

/**
 * The scopes that look after someone: a block that would end them asks first (review A14), and a
 * link counts toward `circleLimits.peoplePerPerson` only when it carries a scope that isn't
 * `messages` (PXL3).
 */
export const careScopes = [
  "care_reminders",
  "escalate",
  "scam_alerts",
] as const satisfies readonly CircleScope[];

/** How two people are to each other, for the words only. Nothing is decided by it. */
export const circleRelations = [
  "family",
  "partner",
  "cofounder",
  "friend",
] as const;
export type CircleRelation = (typeof circleRelations)[number];

/** Whose a scope is, as the person inviting says it: the invited person's, their own, or both ways. */
const scopeWhose = ["theirs", "mine", "both"] as const;

export const circleLimits = {
  /** People one person may have in circles at once. */
  peoplePerPerson: 12,
  /** An invite's code works this long: a parent may need a day to open the app. */
  inviteMs: 7 * 24 * 60 * 60_000,
  /** Open invites one person may have at once. */
  openInvitesPerPerson: 5,
  /** Once the person invited has said yes, how long the inviter's "that's her" can take. */
  confirmMs: 2 * 24 * 60 * 60_000,
  /** The window of an escalation, when nobody said: an hour (F4, CR-01). */
  defaultWindowMinutes: 60,
  shortestWindowMinutes: 15,
  longestWindowMinutes: 12 * 60,
  /** A spend approval holds this long once given, and is spent by one purchase. */
  approvalHoldsMs: 24 * 60 * 60_000,
  /** An approval nobody answered is closed after this, and the spender told. */
  approvalAskMs: 24 * 60 * 60_000,
  /** A time asked of the other, unanswered, is closed after this. */
  timeAskMs: 48 * 60 * 60_000,
  /** Care reminders one person may have going at once, set by anyone. */
  careRemindersPerPerson: 10,
  /** A snooze. */
  snoozeMinutes: 10,
  /** How many snoozes one reminder takes before it stops offering another. */
  snoozesPerOccurrence: 3,
  /** An ETA watch with nothing to say ends with the share, and never later than this. */
  etaWatchMs: 4 * 60 * 60_000,
  /** What a name a person gives someone may be. */
  nameChars: 40,
} as const;

/** A name someone uses for a person in their circle: "Mum", "Dhruv", "Priya". */
export const calledSchema = z
  .string()
  .trim()
  .min(1)
  .max(circleLimits.nameChars)
  .refine(
    (value) => /^[\p{L}\p{M}\p{N} .'-]+$/u.test(value),
    "A name, as they call them."
  );

const currencySchema = z.string().regex(/^[A-Z]{3}$/u);

/** One thing an invite asks for, as the inviter put it. */
export const inviteAskSchema = z.strictObject({
  scope: z
    .enum(circleScopes)
    .refine(
      (scope): boolean => scope !== messagesScope,
      "Messages come only from a request by name and their accept."
    ),
  whose: z.enum(scopeWhose),
  /** `spend_approval`: the cap above which a spend waits, in minor units. */
  capMinor: z.number().int().positive().optional(),
  currency: currencySchema.optional(),
  /** `escalate`: how long a reminder waits for a tap before the viewer is told. */
  windowMinutes: z
    .number()
    .int()
    .min(circleLimits.shortestWindowMinutes)
    .max(circleLimits.longestWindowMinutes)
    .optional(),
});
export type InviteAsk = z.infer<typeof inviteAskSchema>;

/** What is wrong with a set of asks, as a code the tool turns into words. */
export type AskProblem =
  | "none_asked"
  | "repeated"
  | "cap_missing"
  | "cap_not_for_this"
  | "window_not_for_this";

/**
 * The asks, checked: at least one, each scope once, a cap only on a spend approval and always there,
 * a window only on an escalation. A care reminder for the person inviting makes no sense from an
 * invite (they set their own), so `mine` there is read as nothing they need anyone's yes for.
 */
export function checkAsks(asks: readonly InviteAsk[]): AskProblem | undefined {
  if (asks.length === 0) return "none_asked";
  const seen = new Set<CircleScope>();
  for (const ask of asks) {
    if (seen.has(ask.scope)) return "repeated";
    seen.add(ask.scope);
    if (ask.scope === "spend_approval") {
      if (ask.capMinor === undefined || ask.currency === undefined) {
        return "cap_missing";
      }
    } else if (ask.capMinor !== undefined || ask.currency !== undefined) {
      return "cap_not_for_this";
    }
    if (ask.scope !== "escalate" && ask.windowMinutes !== undefined) {
      return "window_not_for_this";
    }
  }
  return undefined;
}

/** One scope between two people, one way: whose it is, and who it serves. */
export interface ScopeGrant {
  readonly scope: CircleScope;
  readonly subjectIsInviter: boolean;
  readonly capMinor?: number | undefined;
  readonly currency?: string | undefined;
  readonly windowMinutes?: number | undefined;
}

/**
 * Each ask as the grants it makes: `theirs` is the invited person's (they are the subject),
 * `mine` the inviter's, `both` one of each.
 */
export function grantsOf(asks: readonly InviteAsk[]): readonly ScopeGrant[] {
  return asks.flatMap((ask) => {
    const base = {
      scope: ask.scope,
      capMinor: ask.capMinor,
      currency: ask.currency,
      windowMinutes:
        ask.scope === "escalate"
          ? (ask.windowMinutes ?? circleLimits.defaultWindowMinutes)
          : undefined,
    };
    const theirs = { ...base, subjectIsInviter: false };
    const mine = { ...base, subjectIsInviter: true };
    return ask.whose === "both"
      ? [theirs, mine]
      : [ask.whose === "theirs" ? theirs : mine];
  });
}

/**
 * The invited person chooses each line: the grants they kept, by their place in the list. Anything
 * not kept is not asked again by this invite.
 */
export function keptGrants(
  grants: readonly ScopeGrant[],
  kept: readonly number[]
): readonly ScopeGrant[] {
  const wanted = new Set(kept);
  return grants.filter((_, index) => wanted.has(index));
}

/** Where a scope's consent stands, from the two yeses and the end. */
export type ScopeStanding =
  | "live"
  | "waiting_subject"
  | "waiting_viewer"
  | "ended";

export function standingOf(row: {
  readonly subjectYesAt: number | undefined;
  readonly viewerYesAt: number | undefined;
  readonly endedAt: number | undefined;
}): ScopeStanding {
  if (row.endedAt !== undefined) return "ended";
  if (row.subjectYesAt === undefined) return "waiting_subject";
  if (row.viewerYesAt === undefined) return "waiting_viewer";
  return "live";
}

/** Whether a scope is live: both said yes, and neither took it back. Unknown is not live. */
export function isLive(row: Parameters<typeof standingOf>[0]) {
  return standingOf(row) === "live";
}

/**
 * The two-person rule (bet 22, CR-02): a spend of the subject's waits for the viewer's tap when it
 * is over a cap they both agreed. A spend in another currency than the cap's cannot be compared, so
 * it waits too: fail closed.
 */
export function spendNeedsSecondYes(
  cap: { readonly capMinor: number; readonly currency: string },
  spend: { readonly amountMinor: number; readonly currency: string }
) {
  return spend.currency !== cap.currency || spend.amountMinor > cap.capMinor;
}

/** The lowest cap that holds a spend, of every live spend scope of theirs. */
export function capThatHolds<
  TCap extends { readonly capMinor: number; readonly currency: string },
>(
  caps: readonly TCap[],
  spend: { readonly amountMinor: number; readonly currency: string }
): TCap | undefined {
  return caps
    .filter((cap) => spendNeedsSecondYes(cap, spend))
    .toSorted((left, right) => left.capMinor - right.capMinor)[0];
}

/**
 * What an approval binds: where the money goes and exactly how much. One given for one total does
 * not cover another, and one given on one site does not cover another site.
 */
export function approvalBinding(input: {
  readonly payee: string;
  readonly amountMinor: number;
  readonly currency: string;
}) {
  const payee = input.payee
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//u, "")
    .replace(/^www\./u, "")
    .replace(/\/.*$/u, "");
  return `${payee}|${String(input.amountMinor)}|${input.currency}`;
}
