/**
 * Cohorts and access windows for invited testers (decisions TV3 to TV5).
 * A cohort is a content-free label on an invite, so counts and wording can follow it and nothing
 * about the person does. A window is days of access counted from the day they join, not from the
 * invite, with two service lines before it ends: a week before (day 23 of 30) and on its last day.
 *
 * Those two lines are the only thing the beta mechanics would ever say to a tester on their own, so
 * they are shut until a founder opens them: the market must stand at `beta`, and its
 * `features.betaNotices` must be on, which nothing but a founder's audited `pnpm ctl set` or a
 * deploy turns on (deny by default). Nothing sends an invite: the founders pass every link on
 * themselves (LB2). Pure: the clock, the plane and the rows arrive as arguments.
 */
import { marketStanding } from "../compliance/ladder";
import type { LadderWorld } from "../compliance/ladder";
import { ownEntry } from "../control-plane/decide";

/** Who a tester is, as a label and nothing more (P2): an investor, a business, or anyone else. */
export const betaCohorts = ["investor", "business", "everyday"] as const;
export type BetaCohort = (typeof betaCohorts)[number];

export function cohortOf(raw: string | undefined): BetaCohort | undefined {
  return betaCohorts.find((cohort) => cohort === raw);
}

/** Days of access from the day they join (P3), unless the founder says otherwise, and the most. */
export const windowDays = { usual: 30, most: 90 } as const;

const dayMs = 24 * 60 * 60 * 1000;

/** The heads-up goes this many days before the end: day 23 of 30. */
const soonDays = 7;

export type WindowNotice = "soon" | "last";

/** One tester's window, as its invite's row says. */
export interface TesterWindow {
  readonly acceptedAt: number;
  readonly days: number;
  readonly soonSentAt?: number | undefined;
  readonly lastSentAt?: number | undefined;
}

/** When a window ends: the same moment of the day they joined, `days` later. */
export function windowEndsAt(
  window: Pick<TesterWindow, "acceptedAt" | "days">
) {
  return window.acceptedAt + window.days * dayMs;
}

/** Whether a window has ended, so its tester's access is due to come off (the end flow). */
export function windowEnded(
  window: Pick<TesterWindow, "acceptedAt" | "days">,
  now: number
) {
  return windowEndsAt(window) <= now;
}

/**
 * The line a window owes now, if any, each once: the heads-up from a week before its end, never
 * for a window of a week or less, which the welcome already said; the last day's line in its last
 * 24 hours; and nothing once it has ended. A heads-up still owed on the last day gives way to it.
 */
export function noticeDue(
  window: TesterWindow,
  now: number
): WindowNotice | undefined {
  const end = windowEndsAt(window);
  if (now >= end || now < window.acceptedAt) return undefined;
  if (now >= end - dayMs) {
    return window.lastSentAt === undefined ? "last" : undefined;
  }
  if (window.days > soonDays && now >= end - soonDays * dayMs) {
    return window.soonSentAt === undefined ? "soon" : undefined;
  }
  return undefined;
}

/** Why a window's line may not go, or nothing when it may. */
export type NoticeRefusal =
  /** The market does not stand at `beta` now, so nobody there is a tester. */
  | "beta.not_beta"
  /** No founder has said go for this market (`features.betaNotices` is off). */
  | "beta.no_go";

/** The gate on the one path that says anything to a tester unasked: deny unless both hold. */
export function noticeRefusal(input: {
  readonly world: LadderWorld;
  readonly market: string;
}): NoticeRefusal | undefined {
  if (marketStanding(input.world, input.market).status !== "beta") {
    return "beta.not_beta";
  }
  return ownEntry(input.world.plane.markets, input.market)?.features
    .betaNotices === true
    ? undefined
    : "beta.no_go";
}

/** A window made longer by a founder (P3's extension), to the most a window can be. */
export function extendedDays(current: number | undefined, more: number) {
  return Math.min(windowDays.most, (current ?? 0) + more);
}

/** Where one invite stands (P2 to P4): never spent, spent and in, ended, run out, or taken back. */
type InviteStanding = "open" | "accepted" | "ended" | "expired" | "revoked";

/** One invite's row, as far as a tester's card reads it. Epoch ms throughout. */
interface CardRow {
  readonly market: string;
  readonly expiresAt: number;
  readonly acceptedAt?: number | undefined;
  readonly revokedAt?: number | undefined;
  readonly cohort?: string | undefined;
  readonly windowDays?: number | undefined;
}

/** Where an invite stands now, as `beta list` and `beta card` both say it. */
function inviteStanding(row: CardRow, now: number): InviteStanding {
  if (row.revokedAt !== undefined) return "revoked";
  if (row.acceptedAt !== undefined) {
    const window =
      row.windowDays === undefined
        ? undefined
        : { acceptedAt: row.acceptedAt, days: row.windowDays };
    return window !== undefined && windowEnded(window, now)
      ? "ended"
      : "accepted";
  }
  return row.expiresAt <= now ? "expired" : "open";
}

/**
 * One tester's card for `pnpm ctl beta card` (ON-6, decision KB5): their cohort, their window and
 * how much of it is left, the invites they could hand out now, and where their invite stands.
 * Labels and counts only, never who they are.
 */
export function testerCard(input: {
  readonly row: CardRow;
  readonly now: number;
  /** What `invitesLeft` says for them, for a tester still in. */
  readonly invitesLeft: number;
}) {
  const { row, now } = input;
  const state = inviteStanding(row, now);
  const window =
    row.acceptedAt === undefined || row.windowDays === undefined
      ? undefined
      : { acceptedAt: row.acceptedAt, days: row.windowDays };
  const ends = window === undefined ? undefined : windowEndsAt(window);
  return {
    market: row.market,
    cohort: cohortOf(row.cohort) ?? "none",
    state,
    window:
      window === undefined || ends === undefined
        ? undefined
        : {
            days: window.days,
            joined: new Date(window.acceptedAt).toISOString().slice(0, 10),
            ends: new Date(ends).toISOString().slice(0, 10),
            daysLeft: Math.max(0, Math.ceil((ends - now) / dayMs)),
          },
    invitesLeft: state === "accepted" ? input.invitesLeft : 0,
  };
}
