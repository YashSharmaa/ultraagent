/**
 * Beta invites: made by a founder, spent once by a tester whose number is in the invite's market,
 * and taken back by a founder. Each step writes its row, the allowlist change it makes and its
 * row on the audit ledger in one transaction, so none can happen without the others. The rules
 * themselves are pure, in `core/beta/invite.ts`, and arrive here as functions. Decision LB2.
 */
import { randomInt } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { jsonValueSchema, testerTermsSchema } from "@core/control-plane/types";
import type { TesterTerms } from "@core/control-plane/types";
import {
  allowlistPath,
  inviteCodeAlphabet,
  inviteCodeLength,
  seatsPath,
  withoutSeat,
  withoutTester,
  withSeat,
  withTester,
} from "@core/beta/invite";
import type {
  AcceptRefusal,
  InviteRefusal,
  InviteState,
} from "@core/beta/invite";
import type { BetaCohort, WindowNotice } from "@core/beta/window";
import { betaInvites } from "../schema/beta";
import { channelIdentities } from "../schema/messaging";
import { inviteNames } from "../schema/portal";
import { waitlistEntries } from "../schema/waitlist";
import { appendAuditEvent } from "./audit/ledger";
import type { AuditDatabase } from "./audit/ledger";
import { sha256Hex } from "./audit/keys";
import type { AuditKeyring } from "./audit/keys";
import {
  listControlPlaneOverrides,
  setControlPlaneOverride,
} from "./control-plane";

const hourMs = 60 * 60 * 1000;

/** What a stored allowlist row holds. One that does not read as this is started afresh. */
const storedListSchema = z.array(z.string());

/** One market's invites are made and spent one at a time, so a cap holds between replicas. */
const inviteLockBase = 7_201_400;

function lockMarket<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(transaction: AuditDatabase<TQuery, TSchema>, market: string) {
  return transaction.execute(
    sql`SELECT pg_advisory_xact_lock(${inviteLockBase}, hashtext(${market}))`
  );
}

/**
 * The places of every market are given and spent one at a time too, so the file's one ceiling on
 * them all holds between replicas (CBA8). Always taken after the market's own lock.
 */
export function lockEveryPlace<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(transaction: AuditDatabase<TQuery, TSchema>) {
  return lockMarket(transaction, "*every-place*");
}

/** Every live place in every market, open or spent, none taken back: what the ceiling counts. */
async function takenEverywhere<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(transaction: AuditDatabase<TQuery, TSchema>, now: number) {
  const [row] = await transaction
    .select({ count: sql<number>`count(*)::int` })
    .from(betaInvites)
    .where(
      and(
        isNull(betaInvites.revokedAt),
        or(
          isNotNull(betaInvites.acceptedAt),
          gt(betaInvites.expiresAt, new Date(now))
        )
      )
    );
  return row?.count ?? 0;
}

/**
 * Whether a row has switched a rail that moves money on in this market, read under the market's
 * lock, which `pnpm ctl payment-rails` takes too: a place is never given or spent where one is on,
 * whatever the plane read before the lock said (CBT2, CBA14, OBR4).
 */
async function railsRowOn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(transaction: AuditDatabase<TQuery, TSchema>, market: string) {
  const path = `markets.${market}.features.paymentRails`;
  return (await listControlPlaneOverrides(transaction)).some(
    (entry) => entry.path === path && entry.value === true
  );
}

/**
 * Take one market's lock over its places for the length of `work`'s transaction (OBR4): what
 * `pnpm ctl payment-rails` decides and writes under, as every place given or spent there does.
 */
export function underPlacesLock<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
  T,
>(
  database: AuditDatabase<TQuery, TSchema>,
  market: string,
  work: (transaction: AuditDatabase<TQuery, TSchema>) => Promise<T>
) {
  return database.transaction(async (transaction) => {
    await lockMarket(transaction, market);
    return work(transaction);
  });
}

/** Every place spent in every market and not taken back (CBA8). */
async function acceptedEverywhere<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(transaction: AuditDatabase<TQuery, TSchema>) {
  const [row] = await transaction
    .select({ count: sql<number>`count(*)::int` })
    .from(betaInvites)
    .where(
      and(isNull(betaInvites.revokedAt), isNotNull(betaInvites.acceptedAt))
    );
  return row?.count ?? 0;
}

/** What `pnpm ctl beta check` and `accept` print of the ceiling: every live place now (CBA8). */
export async function placesEverywhere<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number) {
  return takenEverywhere(database, now);
}

/**
 * Live places standing at founder level, for the file's `founderLevelMax` (CBA12): founder level
 * itself, and any place whose own day is above a tester's day (`testerDayMicros`), since that is
 * what founder level spends more of (OBR8).
 */
async function founderLevelPlaces<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  now: number,
  testerDayMicros: number
) {
  const [row] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(betaInvites)
    .where(
      and(
        or(
          eq(betaInvites.level, "founder"),
          gt(betaInvites.dayMicros, testerDayMicros)
        ),
        isNull(betaInvites.revokedAt),
        or(
          isNotNull(betaInvites.acceptedAt),
          gt(betaInvites.expiresAt, new Date(now))
        )
      )
    );
  return row?.count ?? 0;
}

/** A fresh code in the invite code's own format: `inv-` and twelve letters nobody misreads. */
export function newCode() {
  let code = "inv-";
  for (let index = 0; index < inviteCodeLength; index += 1) {
    code += inviteCodeAlphabet.charAt(randomInt(inviteCodeAlphabet.length));
  }
  return code;
}

const codeHashOf = (code: string) => sha256Hex(`beta-invite:${code}`);

/** The hash an invite is found by, for a page visit that carries one (decision FI6). */
export const inviteCodeHash = codeHashOf;

/** Testers in through an invite, plus invites anyone could still spend. Both count to a cap. */
async function takenIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(transaction: AuditDatabase<TQuery, TSchema>, market: string, now: number) {
  const [row] = await transaction
    .select({ count: sql<number>`count(*)::int` })
    .from(betaInvites)
    .where(
      and(
        eq(betaInvites.market, market),
        isNull(betaInvites.revokedAt),
        or(
          isNotNull(betaInvites.acceptedAt),
          gt(betaInvites.expiresAt, new Date(now))
        )
      )
    );
  return row?.count ?? 0;
}

/** Of those, the ones one person handed out, by who the row says issued them (decision OB2). */
async function takenByIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: AuditDatabase<TQuery, TSchema>,
  market: string,
  issuedBy: string,
  now: number
) {
  const [row] = await transaction
    .select({ count: sql<number>`count(*)::int` })
    .from(betaInvites)
    .where(
      and(
        eq(betaInvites.market, market),
        eq(betaInvites.issuedBy, issuedBy),
        isNull(betaInvites.revokedAt),
        or(
          isNotNull(betaInvites.acceptedAt),
          gt(betaInvites.expiresAt, new Date(now))
        )
      )
    );
  return row?.count ?? 0;
}

/**
 * What the welcome counts (decision OB2): every place taken or promised in a market, and how many
 * of those one person handed out.
 */
export async function inviteCounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly market: string;
    readonly issuedBy: string;
    readonly now: number;
  }
) {
  const [taken, takenByThem] = await Promise.all([
    takenIn(database, input.market, input.now),
    takenByIn(database, input.market, input.issuedBy, input.now),
  ]);
  return { taken, takenByThem };
}

async function acceptedIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(transaction: AuditDatabase<TQuery, TSchema>, market: string) {
  const [row] = await transaction
    .select({ count: sql<number>`count(*)::int` })
    .from(betaInvites)
    .where(
      and(
        eq(betaInvites.market, market),
        isNull(betaInvites.revokedAt),
        isNotNull(betaInvites.acceptedAt)
      )
    );
  return row?.count ?? 0;
}

/**
 * The market's allowlist with a change made to it, stored as an override in this transaction with
 * its own row in the override audit. It starts from what is stored, or else what runs now.
 */
async function changeAllowlist<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly market: string;
    readonly running: readonly string[];
    readonly actor: string;
    readonly reason: string;
    readonly change: (list: readonly string[]) => readonly string[];
  }
) {
  const path = allowlistPath(input.market);
  const stored = (await listControlPlaneOverrides(transaction)).find(
    (entry) => entry.path === path
  )?.value;
  const current = storedListSchema.safeParse(stored).data ?? input.running;
  await setControlPlaneOverride(
    transaction,
    {
      actor: input.actor,
      reason: input.reason,
      path,
      value: [...input.change(current)],
    },
    // What this writes is a list of hashes made here, and the plane checks it again on load.
    () => undefined
  );
}

const storedSeatsSchema = z.record(z.string(), z.string());
const storedTermsSchema = z.record(z.string(), testerTermsSchema);

/** The override path that holds a market's testers' own terms (CBA12). */
function termsPath(market: string) {
  return `markets.${market}.beta.terms`;
}

/** A place's terms as the plane holds them: only what differs from a tester's defaults. */
function termsOfRow(row: typeof betaInvites.$inferSelect): TesterTerms {
  // Each part only where it differs: JSON leaves out what is undefined, and the schema reads it back.
  return testerTermsSchema.parse(
    JSON.parse(
      JSON.stringify({
        level: row.level === "founder" ? "founder" : undefined,
        dayMicros: row.dayMicros ?? undefined,
        off:
          row.featuresOff === null || row.featuresOff.length === 0
            ? undefined
            : row.featuresOff,
        paused: row.pausedAt === null ? undefined : true,
      })
    )
  );
}

/**
 * The testers' terms of a market with one person's changed (CBA12), stored as an override in this
 * transaction with its own row in the override audit, as the seats are. Terms with nothing in them
 * take the person off it.
 */
async function changeTerms<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly market: string;
    readonly running: Readonly<Record<string, TesterTerms>>;
    readonly subject: string;
    readonly terms: TesterTerms | undefined;
    readonly actor: string;
    readonly reason: string;
  }
) {
  const path = termsPath(input.market);
  const stored = (await listControlPlaneOverrides(transaction)).find(
    (entry) => entry.path === path
  )?.value;
  const current = storedTermsSchema.safeParse(stored).data ?? input.running;
  const next: Record<string, TesterTerms> = Object.fromEntries(
    Object.entries(current).filter(([subject]) => subject !== input.subject)
  );
  if (input.terms !== undefined && Object.keys(input.terms).length > 0) {
    next[input.subject] = input.terms;
  }
  if (Object.keys(next).length === 0 && stored === undefined) return;
  await setControlPlaneOverride(
    transaction,
    {
      actor: input.actor,
      reason: input.reason,
      path,
      // Plain JSON: each part a string, a number, a boolean or a list of strings.
      value: jsonValueSchema.parse(JSON.parse(JSON.stringify(next))),
    },
    // Terms made here from a row's own columns, and the plane checks them again on load.
    () => undefined
  );
}

/**
 * The seats of a market of places alone with a change made to them (CBA3), stored as an override
 * in this transaction beside the allowlist's, with its own row in the override audit. It starts
 * from what is stored, or else what runs now.
 */
async function changeSeats<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly market: string;
    readonly running: Readonly<Record<string, string>>;
    readonly actor: string;
    readonly reason: string;
    readonly change: (
      seats: Readonly<Record<string, string>>
    ) => Readonly<Record<string, string>>;
  }
) {
  const path = seatsPath(input.market);
  const stored = (await listControlPlaneOverrides(transaction)).find(
    (entry) => entry.path === path
  )?.value;
  const current = storedSeatsSchema.safeParse(stored).data ?? input.running;
  await setControlPlaneOverride(
    transaction,
    {
      actor: input.actor,
      reason: input.reason,
      path,
      value: { ...input.change(current) },
    },
    // Hashes and market ids made here, and the plane checks them again on load.
    () => undefined
  );
}

export async function issueBetaInvite<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly market: string;
    readonly issuedBy: string;
    readonly hours: number;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
    /** `takenByThem` counts this issuer's own, for a tester's allowance (decision OB2). */
    readonly refusal: (
      taken: number,
      takenByThem: number
    ) => InviteRefusal | undefined;
    /** On the ledger: an operator at a terminal, or a founder in their own chat. */
    readonly actor: {
      readonly kind: "operator" | "user";
      readonly id?: string;
    };
    readonly subject?: string | undefined;
    /** The first name the invite page shows (design 1.10). Letters only, at most 24. */
    readonly inviterName?: string | undefined;
    /** Who this tester is, as a label (P2; TV3). */
    readonly cohort?: BetaCohort | undefined;
    /** Days of access from the day it is spent (P3; TV4). Left out, access has no end. */
    readonly windowDays?: number | undefined;
    /** The file's one ceiling on every live place (`closedBeta.placesCeiling`, CBA8, OBR3). */
    readonly ceiling: number;
  }
) {
  return database.transaction(async (transaction) => {
    await lockMarket(transaction, input.market);
    // A code is a place like any other: inside the one ceiling, under its lock (OBR3).
    await lockEveryPlace(transaction);
    if ((await takenEverywhere(transaction, input.now)) >= input.ceiling) {
      return { refused: "beta.ceiling_reached" as const } as const;
    }
    if (await railsRowOn(transaction, input.market)) {
      return { refused: "beta.rails_on" as const } as const;
    }
    const refused = input.refusal(
      await takenIn(transaction, input.market, input.now),
      await takenByIn(transaction, input.market, input.issuedBy, input.now)
    );
    if (refused) return { refused } as const;
    const code = newCode();
    const expiresAt = input.now + input.hours * hourMs;
    const [row] = await transaction
      .insert(betaInvites)
      .values({
        market: input.market,
        codeHash: codeHashOf(code),
        issuedBy: input.issuedBy,
        issuedAt: new Date(input.now),
        expiresAt: new Date(expiresAt),
        cohort: input.cohort,
        windowDays: input.windowDays,
      })
      .returning({ id: betaInvites.id });
    if (!row) throw new Error("The invite was not written.");
    if (input.inviterName !== undefined) {
      await transaction
        .insert(inviteNames)
        .values({ inviteId: row.id, name: input.inviterName });
    }
    await appendAuditEvent(
      transaction,
      {
        type: "beta.invite_issued",
        actor: input.actor,
        subject: input.keyring ? input.subject : undefined,
        market: input.market,
        target: { kind: "beta_invite", id: row.id },
        reasonCode: `hours_${String(input.hours)}`,
      },
      { keyring: input.keyring, now: () => input.now }
    );
    return { invite: { id: row.id, code, expiresAt } } as const;
  });
}

/**
 * Someone opened an invite before their number was known, as a Telegram link does. Their hash is
 * put on it so the invite can be spent once the number places them. Nobody else can hold it, and
 * a spent, revoked or stale one holds nothing.
 */
export async function holdBetaInvite<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly code: string;
    readonly subject: string;
    readonly now: number;
  }
) {
  const held = await database
    .update(betaInvites)
    .set({ heldBy: input.subject, heldAt: new Date(input.now) })
    .where(
      and(
        eq(betaInvites.codeHash, codeHashOf(input.code)),
        isNull(betaInvites.acceptedAt),
        isNull(betaInvites.revokedAt),
        gt(betaInvites.expiresAt, new Date(input.now)),
        or(isNull(betaInvites.heldBy), eq(betaInvites.heldBy, input.subject))
      )
    )
    .returning({ id: betaInvites.id });
  return held.length > 0;
}

/**
 * The same hold, by the hash a page visit kept rather than the code (design 1.10): the visit's
 * link was opened before anyone knew whose chat it would open.
 */
export async function holdBetaInviteByHash<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly codeHash: string;
    readonly subject: string;
    readonly now: number;
  }
) {
  const held = await database
    .update(betaInvites)
    .set({ heldBy: input.subject, heldAt: new Date(input.now) })
    .where(
      and(
        eq(betaInvites.codeHash, input.codeHash),
        isNull(betaInvites.acceptedAt),
        isNull(betaInvites.revokedAt),
        gt(betaInvites.expiresAt, new Date(input.now)),
        or(isNull(betaInvites.heldBy), eq(betaInvites.heldBy, input.subject))
      )
    )
    .returning({ id: betaInvites.id });
  return held.length > 0;
}

/**
 * What an invite page may say about a code, read only: a link preview fetches every link, so
 * nothing is held or spent here. Nothing at all for a code that was never made.
 */
export async function inviteForPage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, code: string, now: number) {
  const [found] = await database
    .select({ invite: betaInvites, inviter: inviteNames.name })
    .from(betaInvites)
    .leftJoin(inviteNames, eq(inviteNames.inviteId, betaInvites.id))
    .where(eq(betaInvites.codeHash, codeHashOf(code)))
    .limit(1);
  if (!found) return undefined;
  const row = found.invite;
  const state =
    row.revokedAt !== null
      ? ("revoked" as const)
      : row.acceptedAt !== null
        ? ("used" as const)
        : row.expiresAt.getTime() <= now
          ? ("expired" as const)
          : ("valid" as const);
  return {
    state,
    market: row.market,
    inviter: found.inviter ?? undefined,
  };
}

function stateOf(row: typeof betaInvites.$inferSelect): InviteState {
  return {
    market: row.market,
    expiresAt: row.expiresAt.getTime(),
    acceptedAt: row.acceptedAt?.getTime(),
    revokedAt: row.revokedAt?.getTime(),
    seatedFrom: row.seatedFrom ?? undefined,
    issuedBy: row.issuedBy,
  };
}

/**
 * Spend the invite this person holds, or the one whose code they just sent, in the market their
 * number places them in. On a yes they are on that market's allowlist when this returns. Nothing
 * comes back when they hold no invite at all.
 */
export async function acceptBetaInvite<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly subject: string;
    readonly market: string;
    readonly channel: string;
    readonly code?: string | undefined;
    /**
     * The waitlist's keyed hash of the number their own message just proved (CBT10): a place the
     * founders gave that number is spent by it, and its waitlist row goes in the same transaction.
     */
    readonly numberHash?: string | undefined;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
    readonly running: readonly string[];
    /** The market's seats as they run now, for a place in the market of places alone (CBA3). */
    readonly runningSeats?: Readonly<Record<string, string>> | undefined;
    /** The market's testers' terms as they run now (CBA12). */
    readonly runningTerms?: Readonly<Record<string, TesterTerms>> | undefined;
    /** The file's one ceiling on every place, whoever gave this one (CBA8, OBR3). */
    readonly ceiling: number;
    readonly refusal: (
      invite: InviteState,
      accepted: number,
      /** Places spent in every market, not counting this one (CBA8). */
      everywhere: number
    ) => AcceptRefusal | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    await lockMarket(transaction, input.market);
    await lockEveryPlace(transaction);
    const byNumber = input.code === undefined && input.numberHash !== undefined;
    const [row] = await transaction
      .select()
      .from(betaInvites)
      .where(
        byNumber
          ? and(
              eq(betaInvites.numberHash, input.numberHash ?? ""),
              isNull(betaInvites.acceptedAt),
              isNull(betaInvites.revokedAt)
            )
          : input.code === undefined
            ? and(
                eq(betaInvites.heldBy, input.subject),
                isNull(betaInvites.acceptedAt)
              )
            : eq(betaInvites.codeHash, codeHashOf(input.code))
      )
      .orderBy(byNumber ? desc(betaInvites.issuedAt) : desc(betaInvites.heldAt))
      .limit(1);
    if (!row) return undefined;
    // A code held by someone else is theirs to spend.
    if (
      row.heldBy !== null &&
      row.heldBy !== input.subject &&
      row.acceptedAt === null
    ) {
      return { refused: "beta.invite_used" as const };
    }
    if (row.acceptedBy === input.subject && row.revokedAt === null) {
      return { accepted: row.id, already: true } as const;
    }
    // A place is spent only in the market it was given in: never on another market's list (CBA4).
    if (row.market !== input.market) {
      return { refused: "beta.invite_wrong_market" as const };
    }
    // Every place spent counts against the one ceiling, a code's and a founder's link's too (OBR3).
    const everywhere = await acceptedEverywhere(transaction);
    if (everywhere >= input.ceiling) {
      return { refused: "beta.ceiling_reached" as const };
    }
    if (await railsRowOn(transaction, input.market)) {
      return { refused: "beta.rails_on" as const };
    }
    const refused = input.refusal(
      stateOf(row),
      await acceptedIn(transaction, input.market),
      everywhere
    );
    if (refused) return { refused } as const;
    await transaction
      .update(betaInvites)
      .set({
        acceptedBy: input.subject,
        acceptedAt: new Date(input.now),
        heldBy: input.subject,
        heldAt: row.heldAt ?? new Date(input.now),
      })
      .where(eq(betaInvites.id, row.id));
    await changeAllowlist(transaction, {
      market: input.market,
      running: input.running,
      actor: "beta-invite",
      reason: `Invite ${row.id} accepted`,
      change: (list) => withTester(list, input.subject),
    });
    // A seat in the market of places alone names where they are from, in the same transaction, so
    // the gate holds them to that market's standing from their first call on (CBA3).
    const from = row.seatedFrom;
    if (from !== null) {
      await changeSeats(transaction, {
        market: input.market,
        running: input.runningSeats ?? {},
        actor: "beta-invite",
        reason: `Invite ${row.id} accepted, seated from ${from}`,
        change: (seats) => withSeat(seats, input.subject, from),
      });
    }
    // The place's own terms go with them, in the same transaction (CBA12).
    const terms = termsOfRow(row);
    if (Object.keys(terms).length > 0) {
      await changeTerms(transaction, {
        market: input.market,
        running: input.runningTerms ?? {},
        subject: input.subject,
        terms,
        actor: "beta-invite",
        reason: `Invite ${row.id} accepted with its terms`,
      });
    }
    // They are a tester now, so no "it's open" notice should follow them (CBT10).
    if (byNumber && row.numberHash !== null) {
      await transaction
        .delete(waitlistEntries)
        .where(eq(waitlistEntries.numberHash, row.numberHash));
    }
    await appendAuditEvent(
      transaction,
      {
        type: "beta.invite_accepted",
        actor: { kind: "user" },
        subject: input.subject,
        market: input.market,
        channel: input.channel,
        target: { kind: "beta_invite", id: row.id },
        reasonCode: byNumber ? "number_grant" : undefined,
        dedupeKey: `beta:${row.id}:accepted`,
      },
      { keyring: input.keyring, now: () => input.now }
    );
    return { accepted: row.id, already: false } as const;
  });
}

/**
 * Take an invite back. One not yet spent can no longer be. One that was spent takes its tester
 * off the market's allowlist in the same transaction, so their next message hears the decline.
 */
export async function revokeBetaInvite<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly by: string;
    readonly reason: string;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
    readonly running: (market: string) => readonly string[];
    /** The market's seats as they run now, where it is a market of places alone (CBA3). */
    readonly runningSeats?: (
      market: string
    ) => Readonly<Record<string, string>>;
    /** Its window has ended, and this is the end flow taking access off (P3; TV4). */
    readonly windowEnded?: boolean | undefined;
    /** The market's testers' terms as they run now (CBA12). */
    readonly runningTerms?: (
      market: string
    ) => Readonly<Record<string, TesterTerms>>;
  }
) {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select()
      .from(betaInvites)
      .where(eq(betaInvites.id, input.id))
      .limit(1);
    if (!row) return { outcome: "unknown" } as const;
    if (row.revokedAt !== null) return { outcome: "already" } as const;
    await lockMarket(transaction, row.market);
    await transaction
      .update(betaInvites)
      .set({ revokedAt: new Date(input.now), revokedBy: input.by })
      .where(eq(betaInvites.id, row.id));
    const tester = row.acceptedBy;
    if (tester !== null) {
      await changeAllowlist(transaction, {
        market: row.market,
        running: input.running(row.market),
        actor: input.by,
        reason: input.reason,
        change: (list) => withoutTester(list, tester),
      });
      if (row.seatedFrom !== null) {
        await changeSeats(transaction, {
          market: row.market,
          running: input.runningSeats?.(row.market) ?? {},
          actor: input.by,
          reason: input.reason,
          change: (seats) => withoutSeat(seats, tester),
        });
      }
      if (Object.keys(termsOfRow(row)).length > 0) {
        await changeTerms(transaction, {
          market: row.market,
          running: input.runningTerms?.(row.market) ?? {},
          subject: tester,
          terms: undefined,
          actor: input.by,
          reason: input.reason,
        });
      }
    }
    await appendAuditEvent(
      transaction,
      {
        type: "beta.invite_revoked",
        actor: { kind: "operator", id: input.keyring ? input.by : undefined },
        subject: input.keyring ? (tester ?? undefined) : undefined,
        market: row.market,
        target: { kind: "beta_invite", id: row.id },
        reasonCode:
          tester === null
            ? "unspent"
            : input.windowEnded === true
              ? "window_ended"
              : "tester_removed",
      },
      { keyring: input.keyring, now: () => input.now }
    );
    return {
      outcome: "revoked",
      market: row.market,
      testerRemoved: tester !== null,
    } as const;
  });
}

/** Every invite of a market, newest first, with no code and no tester hash. */
export async function listBetaInvites<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, market?: string) {
  const rows = await database
    .select({
      id: betaInvites.id,
      market: betaInvites.market,
      issuedBy: betaInvites.issuedBy,
      issuedAt: betaInvites.issuedAt,
      expiresAt: betaInvites.expiresAt,
      heldAt: betaInvites.heldAt,
      acceptedAt: betaInvites.acceptedAt,
      // Whose invites a tester's card counts (KB5). A keyed hash, never printed.
      acceptedBy: betaInvites.acceptedBy,
      revokedAt: betaInvites.revokedAt,
      cohort: betaInvites.cohort,
      windowDays: betaInvites.windowDays,
      noticedSoonAt: betaInvites.noticedSoonAt,
      noticedLastAt: betaInvites.noticedLastAt,
      // A place given to a waitlist entry (CBT7): a keyed hash, shown only as its `w-` reference.
      numberHash: betaInvites.numberHash,
      // A seat in the market of places alone: the market its number's own country is (CBA1).
      seatedFrom: betaInvites.seatedFrom,
    })
    .from(betaInvites)
    .where(market === undefined ? undefined : eq(betaInvites.market, market))
    .orderBy(desc(betaInvites.issuedAt));
  return rows;
}

const dayMs = 24 * 60 * 60 * 1000;

/** A spent invite still in force that has a window: a tester whose access ends on a day. */
const inWindow = and(
  isNotNull(betaInvites.acceptedAt),
  isNotNull(betaInvites.acceptedBy),
  isNull(betaInvites.revokedAt),
  isNotNull(betaInvites.windowDays)
);

/**
 * Testers whose window may owe a line (TV5): spent, still in force, with a line not yet sent, and
 * not ended more than a day ago. Which line, if any, is `noticeDue`'s to say. Oldest first, a few
 * at a time: a line is never urgent.
 */
export async function windowsToNotice<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly now: number; readonly limit: number }
) {
  const rows = await database
    .select({
      id: betaInvites.id,
      market: betaInvites.market,
      acceptedBy: betaInvites.acceptedBy,
      acceptedAt: betaInvites.acceptedAt,
      windowDays: betaInvites.windowDays,
      noticedSoonAt: betaInvites.noticedSoonAt,
      noticedLastAt: betaInvites.noticedLastAt,
    })
    .from(betaInvites)
    .where(
      and(
        inWindow,
        or(
          isNull(betaInvites.noticedSoonAt),
          isNull(betaInvites.noticedLastAt)
        ),
        sql`${betaInvites.acceptedAt} + make_interval(days => ${betaInvites.windowDays}) > ${new Date(input.now - dayMs)}`
      )
    )
    .orderBy(asc(betaInvites.acceptedAt))
    .limit(input.limit);
  return rows.flatMap((row) =>
    row.acceptedBy === null ||
    row.acceptedAt === null ||
    row.windowDays === null
      ? []
      : [
          {
            id: row.id,
            market: row.market,
            tester: row.acceptedBy,
            window: {
              acceptedAt: row.acceptedAt.getTime(),
              days: row.windowDays,
              soonSentAt: row.noticedSoonAt?.getTime(),
              lastSentAt: row.noticedLastAt?.getTime(),
            },
          },
        ]
  );
}

/** A window's line has gone, so it never goes again. True only for the call that marked it. */
export async function markWindowNoticed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly notice: WindowNotice;
    readonly at: number;
  }
) {
  const column =
    input.notice === "soon"
      ? betaInvites.noticedSoonAt
      : betaInvites.noticedLastAt;
  const marked = await database
    .update(betaInvites)
    .set(
      input.notice === "soon"
        ? { noticedSoonAt: new Date(input.at) }
        : { noticedLastAt: new Date(input.at) }
    )
    .where(and(eq(betaInvites.id, input.id), isNull(column)))
    .returning({ id: betaInvites.id });
  return marked.length > 0;
}

/** Testers whose window has ended and whose access is still on: the end flow's list (TV4). */
export async function windowsEnded<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly now: number; readonly market?: string | undefined }
) {
  return database
    .select({
      id: betaInvites.id,
      market: betaInvites.market,
      cohort: betaInvites.cohort,
      acceptedAt: betaInvites.acceptedAt,
      windowDays: betaInvites.windowDays,
    })
    .from(betaInvites)
    .where(
      and(
        inWindow,
        input.market === undefined
          ? undefined
          : eq(betaInvites.market, input.market),
        lte(
          sql`${betaInvites.acceptedAt} + make_interval(days => ${betaInvites.windowDays})`,
          new Date(input.now)
        )
      )
    )
    .orderBy(asc(betaInvites.acceptedAt));
}

/**
 * More days for one tester's window, a founder's to give (P3's extension; TV4), up to the most a
 * window can be. Its lines are owed again before the new end, and the change is on the ledger.
 */
export async function extendBetaWindow<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly days: (current: number | undefined) => number;
    readonly by: string;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select()
      .from(betaInvites)
      .where(eq(betaInvites.id, input.id))
      .limit(1);
    if (!row) return { outcome: "unknown" } as const;
    if (row.revokedAt !== null) return { outcome: "revoked" } as const;
    const days = input.days(row.windowDays ?? undefined);
    await transaction
      .update(betaInvites)
      .set({ windowDays: days, noticedSoonAt: null, noticedLastAt: null })
      .where(eq(betaInvites.id, row.id));
    await appendAuditEvent(
      transaction,
      {
        type: "beta.window_extended",
        actor: { kind: "operator", id: input.keyring ? input.by : undefined },
        subject: input.keyring ? (row.acceptedBy ?? undefined) : undefined,
        market: row.market,
        target: { kind: "beta_invite", id: row.id },
        reasonCode: `days_${String(days)}`,
      },
      { keyring: input.keyring, now: () => input.now }
    );
    return { outcome: "extended", market: row.market, days } as const;
  });
}

/**
 * Whether this person's access came off because their window ended (P4's "ended"; TV6): an invite
 * they spent, taken back at or after its window's end. Nothing else about them is read.
 */
export async function windowEndedFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, subject: string) {
  const [row] = await database
    .select({ id: betaInvites.id })
    .from(betaInvites)
    .where(
      and(
        eq(betaInvites.acceptedBy, subject),
        isNotNull(betaInvites.revokedAt),
        isNotNull(betaInvites.windowDays),
        sql`${betaInvites.revokedAt} >= ${betaInvites.acceptedAt} + make_interval(days => ${betaInvites.windowDays})`
      )
    )
    .limit(1);
  return row !== undefined;
}

/** The window of the invite this person spent and still holds, if it has one (TV4). */
export async function windowOfTester<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, subject: string) {
  const [row] = await database
    .select({
      acceptedAt: betaInvites.acceptedAt,
      windowDays: betaInvites.windowDays,
      cohort: betaInvites.cohort,
    })
    .from(betaInvites)
    .where(and(eq(betaInvites.acceptedBy, subject), inWindow))
    .orderBy(desc(betaInvites.acceptedAt))
    .limit(1);
  return row?.acceptedAt === null ||
    row?.acceptedAt === undefined ||
    row.windowDays === null
    ? undefined
    : {
        acceptedAt: row.acceptedAt.getTime(),
        days: row.windowDays,
        cohort: row.cohort ?? undefined,
      };
}

/**
 * Where to reach a tester a line is owed to (TV5): the identity in their market whose keyed subject
 * hash is theirs. The hash is keyed, so it is worked out here for each identity in that market,
 * which at `beta` is a capped handful; nothing about anyone else leaves this function.
 */
export async function testerIdentity<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly market: string;
    readonly tester: string;
    readonly hashOf: (channel: string, externalId: string) => string;
  }
) {
  const rows = await database
    .select({
      channel: channelIdentities.channel,
      externalId: channelIdentities.externalId,
      userId: channelIdentities.userId,
      timezone: channelIdentities.timezone,
    })
    .from(channelIdentities)
    .where(eq(channelIdentities.market, input.market))
    .limit(5000);
  const found = rows.find(
    (row) => input.hashOf(row.channel, row.externalId) === input.tester
  );
  return found === undefined
    ? undefined
    : { userId: found.userId, timezone: found.timezone ?? undefined };
}

/**
 * Each market's and cohort's invites as counts (TV7): made, still open, testers in, of them with a
 * window ending within a week, windows ended, and taken back. Codes and counts, never who; what
 * counts people is floored by its reader (`smallCell`, BG2-OPS).
 */
export async function cohortCounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly now: number; readonly market?: string | undefined }
) {
  const now = new Date(input.now);
  const weekOn = new Date(input.now + 7 * dayMs);
  const ends = sql`${betaInvites.acceptedAt} + make_interval(days => ${betaInvites.windowDays})`;
  const rows = await database
    .select({
      market: betaInvites.market,
      cohort: betaInvites.cohort,
      issued: sql<number>`count(*)::int`,
      open: sql<number>`count(*) FILTER (WHERE ${betaInvites.acceptedAt} IS NULL AND ${betaInvites.revokedAt} IS NULL AND ${betaInvites.expiresAt} > ${now})::int`,
      testers: sql<number>`count(*) FILTER (WHERE ${betaInvites.acceptedAt} IS NOT NULL AND ${betaInvites.revokedAt} IS NULL)::int`,
      endingSoon: sql<number>`count(*) FILTER (WHERE ${betaInvites.acceptedAt} IS NOT NULL AND ${betaInvites.revokedAt} IS NULL AND ${betaInvites.windowDays} IS NOT NULL AND ${ends} > ${now} AND ${ends} <= ${weekOn})::int`,
      ended: sql<number>`count(*) FILTER (WHERE ${betaInvites.acceptedAt} IS NOT NULL AND ${betaInvites.windowDays} IS NOT NULL AND ${ends} <= ${now})::int`,
      revoked: sql<number>`count(*) FILTER (WHERE ${betaInvites.revokedAt} IS NOT NULL)::int`,
    })
    .from(betaInvites)
    .where(
      input.market === undefined
        ? undefined
        : eq(betaInvites.market, input.market)
    )
    .groupBy(betaInvites.market, betaInvites.cohort)
    .orderBy(asc(betaInvites.market), asc(betaInvites.cohort));
  return rows.map((row) => ({
    market: row.market,
    cohort: row.cohort ?? undefined,
    issued: row.issued,
    open: row.open,
    testers: row.testers,
    endingSoon: row.endingSoon,
    ended: row.ended,
    revoked: row.revoked,
  }));
}

/**
 * What a deletion does here: their hash comes off every invite, an invite they spent is revoked so
 * it no longer counts to the cap, and their entry comes off a stored allowlist. Coming back takes
 * a new invite. In the deletion's own transaction, so it goes with everything else or not at all.
 */
export async function forgetBetaTester<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: AuditDatabase<TQuery, TSchema>,
  input: { readonly subject: string; readonly now: number }
) {
  const spent = await transaction
    .update(betaInvites)
    .set({ revokedAt: new Date(input.now), revokedBy: "erasure" })
    .where(
      and(
        eq(betaInvites.acceptedBy, input.subject),
        isNull(betaInvites.revokedAt)
      )
    )
    .returning({
      market: betaInvites.market,
      seatedFrom: betaInvites.seatedFrom,
    });
  await transaction
    .update(betaInvites)
    .set({ heldBy: null, heldAt: null, acceptedBy: null, numberHash: null })
    .where(
      or(
        eq(betaInvites.heldBy, input.subject),
        eq(betaInvites.acceptedBy, input.subject)
      )
    );
  const stored = await listControlPlaneOverrides(transaction);
  for (const market of new Set(spent.map((row) => row.market))) {
    const path = allowlistPath(market);
    const listed = storedListSchema.safeParse(
      stored.find((entry) => entry.path === path)?.value
    ).data;
    if (!listed?.includes(input.subject)) continue;
    /* oxlint-disable-next-line eslint/no-await-in-loop -- One transaction, in order. */
    await changeAllowlist(transaction, {
      market,
      running: listed,
      actor: "erasure",
      reason: "Deleted at their request",
      change: (list) => withoutTester(list, input.subject),
    });
  }
  // Their terms go too, wherever stored (CBA12).
  for (const market of new Set(spent.map((row) => row.market))) {
    const terms = storedTermsSchema.safeParse(
      stored.find((entry) => entry.path === termsPath(market))?.value
    ).data;
    if (terms === undefined || !Object.hasOwn(terms, input.subject)) continue;
    /* oxlint-disable-next-line eslint/no-await-in-loop -- One transaction, in order. */
    await changeTerms(transaction, {
      market,
      running: terms,
      subject: input.subject,
      terms: undefined,
      actor: "erasure",
      reason: "Deleted at their request",
    });
  }
  // Their seat goes too, wherever one is stored (CBA3).
  for (const market of new Set(
    spent.filter((row) => row.seatedFrom !== null).map((row) => row.market)
  )) {
    const seats = storedSeatsSchema.safeParse(
      stored.find((entry) => entry.path === seatsPath(market))?.value
    ).data;
    if (seats === undefined || !Object.hasOwn(seats, input.subject)) continue;
    /* oxlint-disable-next-line eslint/no-await-in-loop -- One transaction, in order. */
    await changeSeats(transaction, {
      market,
      running: seats,
      actor: "erasure",
      reason: "Deleted at their request",
      change: (each) => withoutSeat(each, input.subject),
    });
  }
}

/**
 * The founders accept a waitlist entry into the closed beta (FD2, CBT7): a beta invite bound to its
 * number, whose code is hashed and thrown away, so nobody is ever handed one and the person's own
 * message proving that number is what spends it. It counts against the market's cap as any invite
 * does, so `refusal` is `issueRefusal`, and a number that already holds a place in force gets that
 * one back and no second row. One transaction with its ledger row, as an invite is.
 *
 * The entry's email, if it kept one, is handed back sealed. Without `keepEmail` it is taken off the
 * row in this same transaction, for `beta accept` to print once to the founders (CBT20), and it
 * cannot outlive that one use, even if the command stops before it prints. With it (`--send`,
 * CBA14) the row keeps it until the acceptance email from the product's own sender has gone
 * (`acceptanceSent`), so a send that failed is tried again by `beta resend`. Founder level's most
 * (`founders`) is counted here, under the lock over every place, so two accepts at once cannot pass
 * it.
 */
export async function acceptFromWaitlist<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly numberHash: string;
    readonly market: string;
    readonly issuedBy: string;
    readonly days: number;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
    readonly refusal: (
      taken: number,
      /** Every live place in every market (CBA8). */
      everywhere: number,
      /** Every live place at founder level, in every market (CBA12, counted under the locks). */
      founders: number
    ) => InviteRefusal | "beta.founder_level_full" | undefined;
    readonly how: "by_ref" | "by_number";
    readonly cohort?: BetaCohort | undefined;
    readonly windowDays?: number | undefined;
    /** A seat in the market of places alone: the market the number's own country is (CBA4). */
    readonly seatedFrom?: string | undefined;
    /** At founder level (CBA12): the market's effective day and no window. */
    readonly level?: "tester" | "founder" | undefined;
    /** A tester's day: a place whose own day is above it counts at founder level (OBR8). */
    readonly testerDayMicros: number;
    /**
     * Their own market stands below `internal`: the place puts it there by a row of its own, in this
     * transaction, as the founders' standing (CBA8).
     */
    readonly raise?: boolean | undefined;
    /**
     * The acceptance email goes from the product's own sender after this returns (`--send`, CBA14):
     * the entry's address is handed back sealed and kept on the row until that mail has gone
     * (`acceptanceSent`), so a failed send can be tried again. Left out, the address is taken off
     * the row in this transaction, as before (CBT20).
     */
    readonly keepEmail?: boolean | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    await lockMarket(transaction, input.market);
    await lockEveryPlace(transaction);
    const [held] = await transaction
      .select({ id: betaInvites.id, acceptedAt: betaInvites.acceptedAt })
      .from(betaInvites)
      .where(
        and(
          eq(betaInvites.numberHash, input.numberHash),
          isNull(betaInvites.revokedAt),
          or(
            isNotNull(betaInvites.acceptedAt),
            gt(betaInvites.expiresAt, new Date(input.now))
          )
        )
      )
      .limit(1);
    if (held) {
      return {
        already: { id: held.id, spent: held.acceptedAt !== null },
      } as const;
    }
    if (await railsRowOn(transaction, input.market)) {
      return { refused: "beta.rails_on" as const } as const;
    }
    const refused = input.refusal(
      await takenIn(transaction, input.market, input.now),
      await takenEverywhere(transaction, input.now),
      await founderLevelPlaces(transaction, input.now, input.testerDayMicros)
    );
    if (refused) return { refused } as const;
    const [row] = await transaction
      .insert(betaInvites)
      .values({
        market: input.market,
        // A code nobody will ever see: the row is found by the number, never by this.
        codeHash: codeHashOf(newCode()),
        issuedBy: input.issuedBy,
        issuedAt: new Date(input.now),
        expiresAt: new Date(input.now + input.days * 24 * hourMs),
        cohort: input.cohort,
        // Founder level has no window (CBA12).
        windowDays: input.level === "founder" ? undefined : input.windowDays,
        numberHash: input.numberHash,
        seatedFrom: input.seatedFrom,
        level: input.level ?? "tester",
      })
      .returning({ id: betaInvites.id, expiresAt: betaInvites.expiresAt });
    if (!row) throw new Error("The place was not written.");
    // Their own market at the founders' standing, by a row of the place's own (CBA8): a status row
    // only ever sets `internal`, which serves the founders and the people listed there alone.
    if (input.raise === true) {
      await setControlPlaneOverride(
        transaction,
        {
          actor: input.issuedBy,
          reason: `Closed-beta place ${row.id}: ${input.market} at internal for its listed people (CBA8)`,
          path: `markets.${input.market}.status`,
          value: "internal",
        },
        () => undefined
      );
    }
    const [kept] = await transaction
      .select({ sealedEmail: waitlistEntries.sealedEmail })
      .from(waitlistEntries)
      .where(eq(waitlistEntries.numberHash, input.numberHash))
      .for("update");
    if (
      kept !== undefined &&
      kept.sealedEmail !== null &&
      input.keepEmail !== true
    ) {
      await transaction
        .update(waitlistEntries)
        .set({ sealedEmail: null })
        .where(eq(waitlistEntries.numberHash, input.numberHash));
    }
    await appendAuditEvent(
      transaction,
      {
        type: "beta.waitlist_accepted",
        actor: {
          kind: "operator",
          id: input.keyring ? input.issuedBy : undefined,
        },
        market: input.market,
        target: { kind: "beta_invite", id: row.id },
        // Where a seated person is from goes on the ledger as a market id, never their number.
        reasonCode: [
          input.how,
          ...(input.seatedFrom === undefined
            ? []
            : [`from.${input.seatedFrom}`]),
          ...(input.level === "founder" ? ["founder"] : []),
        ].join("."),
      },
      { keyring: input.keyring, now: () => input.now }
    );
    return {
      granted: {
        id: row.id,
        expiresAt: row.expiresAt.getTime(),
        sealedEmail: kept?.sealedEmail ?? null,
      },
    } as const;
  });
}

/**
 * Claim the address the waitlist entry behind a place still keeps, sealed, to send the acceptance
 * email once (CBA14, OBR5, OBR9): under a lock on the place's row and the entry's, the address comes
 * off the entry in the claim's own transaction, so two sends at once find it only once. Undefined
 * where the place is unknown, taken back, or out of date unspent (no place is live to tell them of),
 * or the entry keeps no address, or another send holds it. A send that fails puts it back
 * (`restoreAcceptanceEmail`); one that goes leaves it gone (`acceptanceSent`).
 */
export async function claimAcceptanceEmail<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly id: string; readonly now: number }
) {
  return database.transaction(async (transaction) => {
    const [place] = await transaction
      .select({
        market: betaInvites.market,
        seatedFrom: betaInvites.seatedFrom,
        numberHash: betaInvites.numberHash,
        revokedAt: betaInvites.revokedAt,
        acceptedAt: betaInvites.acceptedAt,
        expiresAt: betaInvites.expiresAt,
      })
      .from(betaInvites)
      .where(eq(betaInvites.id, input.id))
      .limit(1)
      .for("update");
    if (
      place === undefined ||
      place.revokedAt !== null ||
      place.numberHash === null ||
      (place.acceptedAt === null && place.expiresAt.getTime() <= input.now)
    ) {
      return undefined;
    }
    const [entry] = await transaction
      .select({ sealedEmail: waitlistEntries.sealedEmail })
      .from(waitlistEntries)
      .where(eq(waitlistEntries.numberHash, place.numberHash))
      .limit(1)
      .for("update");
    if (entry?.sealedEmail == null) return undefined;
    await transaction
      .update(waitlistEntries)
      .set({ sealedEmail: null })
      .where(eq(waitlistEntries.numberHash, place.numberHash));
    return {
      market: place.market,
      seatedFrom: place.seatedFrom ?? undefined,
      numberHash: place.numberHash,
      sealedEmail: entry.sealedEmail,
    };
  });
}

/** A claimed address back on its entry, where the send could not go and nothing replaced it. */
export async function restoreAcceptanceEmail<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly numberHash: string; readonly sealedEmail: string }
) {
  await database
    .update(waitlistEntries)
    .set({ sealedEmail: input.sealedEmail })
    .where(
      and(
        eq(waitlistEntries.numberHash, input.numberHash),
        isNull(waitlistEntries.sealedEmail)
      )
    );
}

/**
 * The acceptance email went from the product's own sender (CBA14): the entry's address comes off its
 * row, and the ledger names the place and a keyed hash of the address, never the address, in one
 * transaction.
 */
export async function acceptanceSent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly market: string;
    readonly numberHash: string;
    /** A keyed hash of the address, as a code. */
    readonly emailHash: string;
    readonly by: string;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
  }
) {
  await database.transaction(async (transaction) => {
    await transaction
      .update(waitlistEntries)
      .set({ sealedEmail: null })
      .where(eq(waitlistEntries.numberHash, input.numberHash));
    await appendAuditEvent(
      transaction,
      {
        type: "beta.acceptance_sent",
        actor: { kind: "operator", id: input.keyring ? input.by : undefined },
        market: input.market,
        target: { kind: "beta_invite", id: input.id },
        reasonCode: `sent.${input.emailHash}`,
      },
      { keyring: input.keyring, now: () => input.now }
    );
  });
}

/** The places one issuer handed out in every market: open ones and spent ones, none taken back. */
async function usedBy<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, issuedBy: string, now: number) {
  const [row] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(betaInvites)
    .where(
      and(
        eq(betaInvites.issuedBy, issuedBy),
        isNull(betaInvites.revokedAt),
        or(
          isNotNull(betaInvites.acceptedAt),
          gt(betaInvites.expiresAt, new Date(now))
        )
      )
    );
  return row?.count ?? 0;
}

/**
 * What a founder's Invites page counts (WD6): the places their invite link has handed out, open or
 * spent, none an operator took back, so a place taken back frees its count.
 */
export async function invitesUsedBy<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, issuedBy: string, now: number) {
  return usedBy(database, issuedBy, now);
}

/**
 * A friend who signs up through a founder's invite link (WD6): a place bound to the number they
 * typed, exactly as `beta accept` gives one (FD2, CBT1, CBT20), which their own message proving that
 * number spends, so they stand where the founders stand. Refused past the inviter's own `each`, past
 * the market's cap, or where `refusal` says the market may not take them (the caller's rule: a
 * market at the inviter's own standing that takes testers). A number that already holds a place gets
 * that one and no second row, so a form sent twice counts once. One transaction with its ledger row,
 * by issuer and by market, so neither count can be overrun by two forms at once. An operator takes a
 * place back with `pnpm ctl beta revoke <id>`, which frees its count.
 */
export async function grantFromInviteLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly numberHash: string;
    readonly market: string;
    /** `friends:` and the first sixteen of the inviter's subject hash. */
    readonly issuedBy: string;
    readonly inviterSubject: string;
    readonly each: number;
    readonly days: number;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
    /** The file's one ceiling on every live place (`closedBeta.placesCeiling`, CBA8, OBR3). */
    readonly ceiling: number;
    readonly refusal: (taken: number) => InviteRefusal | undefined;
    /**
     * The place's ledger row where it is not a friend's through a founder's link: a waitlist lead's
     * own link gives the founders' place for that lead (WLA2), on the ledger as theirs.
     */
    readonly ledger?:
      | {
          readonly type: "beta.waitlist_accepted";
          readonly actor: {
            readonly kind: "operator";
            readonly id?: string | undefined;
          };
          readonly subject: string;
          readonly reasonCode: string;
        }
      | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(${inviteLockBase + 1}, hashtext(${input.issuedBy}))`
    );
    await lockMarket(transaction, input.market);
    const [held] = await transaction
      .select({ id: betaInvites.id, acceptedAt: betaInvites.acceptedAt })
      .from(betaInvites)
      .where(
        and(
          eq(betaInvites.numberHash, input.numberHash),
          isNull(betaInvites.revokedAt),
          or(
            isNotNull(betaInvites.acceptedAt),
            gt(betaInvites.expiresAt, new Date(input.now))
          )
        )
      )
      .limit(1);
    if (held) {
      return {
        already: { id: held.id, spent: held.acceptedAt !== null },
      } as const;
    }
    if ((await usedBy(transaction, input.issuedBy, input.now)) >= input.each) {
      return { refused: "beta.none_left" as const };
    }
    // A founder's link's place is inside the one ceiling too, under its lock (OBR3).
    await lockEveryPlace(transaction);
    if ((await takenEverywhere(transaction, input.now)) >= input.ceiling) {
      return { refused: "beta.ceiling_reached" as const };
    }
    if (await railsRowOn(transaction, input.market)) {
      return { refused: "beta.rails_on" as const };
    }
    const refused = input.refusal(
      await takenIn(transaction, input.market, input.now)
    );
    if (refused) return { refused } as const;
    const [row] = await transaction
      .insert(betaInvites)
      .values({
        market: input.market,
        // A code nobody will ever see: the row is found by the number, never by this.
        codeHash: codeHashOf(newCode()),
        issuedBy: input.issuedBy,
        issuedAt: new Date(input.now),
        expiresAt: new Date(input.now + input.days * 24 * hourMs),
        numberHash: input.numberHash,
      })
      .returning({ id: betaInvites.id });
    if (!row) throw new Error("The place was not written.");
    await appendAuditEvent(
      transaction,
      input.ledger === undefined
        ? {
            type: "beta.friend_invited",
            actor: { kind: "user" },
            subject: input.keyring ? input.inviterSubject : undefined,
            market: input.market,
            target: { kind: "beta_invite", id: row.id },
            reasonCode: "invite_link",
          }
        : {
            type: input.ledger.type,
            actor: {
              kind: input.ledger.actor.kind,
              id: input.keyring ? input.ledger.actor.id : undefined,
            },
            subject: input.keyring ? input.ledger.subject : undefined,
            market: input.market,
            target: { kind: "beta_invite", id: row.id },
            reasonCode: input.ledger.reasonCode,
          },
      { keyring: input.keyring, now: () => input.now }
    );
    return { granted: { id: row.id } } as const;
  });
}

/**
 * Whether this number holds a place the founders gave it in this market, not yet spent, taken back
 * or out of date (CBT11): the sign-up page reads it, and nothing is written or held here.
 */
export async function grantHolds<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly numberHash: string;
    readonly market: string;
    readonly now: number;
  }
) {
  const [row] = await database
    .select({ id: betaInvites.id })
    .from(betaInvites)
    .where(
      and(
        eq(betaInvites.numberHash, input.numberHash),
        eq(betaInvites.market, input.market),
        isNull(betaInvites.acceptedAt),
        isNull(betaInvites.revokedAt),
        gt(betaInvites.expiresAt, new Date(input.now))
      )
    )
    .limit(1);
  return row !== undefined;
}

/** What `pnpm ctl beta set` changes on one place (CBA12). Left out, a part stays as it is. */
export interface PlaceTermsChange {
  readonly level?: "tester" | "founder" | undefined;
  /** A day of their own, or `null` to go back to a tester's. */
  readonly dayMicros?: number | null | undefined;
  readonly off?: readonly string[] | undefined;
  /** Takes back only what an earlier `off` turned off. */
  readonly on?: readonly string[] | undefined;
  readonly paused?: boolean | undefined;
  /** Days of access from the day it is spent, or `null` for no end. */
  readonly windowDays?: number | null | undefined;
}

/**
 * One place's terms changed (CBA12): the row, and, where it is spent and still in force, the
 * market's `beta.terms` for its tester, in one transaction with a ledger row naming what changed
 * and an override audit row with the founders' reason. `refusal` sees the place as it would be,
 * under the market's lock, so founder level's count and a day's bound hold.
 */
export async function setPlaceTerms<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly change: PlaceTermsChange;
    readonly by: string;
    readonly reason: string;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
    readonly runningTerms: (
      market: string
    ) => Readonly<Record<string, TesterTerms>>;
    /** A tester's day: a place whose own day is above it counts at founder level (OBR8). */
    readonly testerDayMicros: number;
    readonly refusal: (input: {
      readonly market: string;
      readonly becomesFounder: boolean;
      readonly founders: number;
    }) => string | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    const [found] = await transaction
      .select()
      .from(betaInvites)
      .where(eq(betaInvites.id, input.id))
      .limit(1);
    if (!found) return { outcome: "unknown" } as const;
    if (found.revokedAt !== null) return { outcome: "revoked" } as const;
    await lockMarket(transaction, found.market);
    await lockEveryPlace(transaction);
    // Read again under the locks, so the founder count and the place's own level are both current.
    const [current] = await transaction
      .select()
      .from(betaInvites)
      .where(eq(betaInvites.id, input.id))
      .limit(1);
    if (current?.revokedAt !== null) {
      return { outcome: "revoked" } as const;
    }
    const { change } = input;
    // Counted at founder level: founder level itself, or a day of its own above a tester's (OBR8).
    const counted = (level: string, day: number | null) =>
      level === "founder" || (day !== null && day > input.testerDayMicros);
    const becomesFounder =
      counted(
        change.level ?? current.level,
        change.dayMicros === undefined ? current.dayMicros : change.dayMicros
      ) && !counted(current.level, current.dayMicros);
    const refused = input.refusal({
      market: current.market,
      becomesFounder,
      founders: await founderLevelPlaces(
        transaction,
        input.now,
        input.testerDayMicros
      ),
    });
    if (refused !== undefined) return { outcome: "refused", refused } as const;
    const off = new Set(current.featuresOff ?? []);
    for (const feature of change.off ?? []) off.add(feature);
    for (const feature of change.on ?? []) off.delete(feature);
    const level = change.level ?? current.level;
    const renotice = change.windowDays !== undefined || level === "founder";
    const [row] = await transaction
      .update(betaInvites)
      .set({
        level,
        dayMicros:
          change.dayMicros === undefined ? current.dayMicros : change.dayMicros,
        featuresOff: off.size === 0 ? null : [...off].toSorted(),
        pausedAt:
          change.paused === undefined
            ? current.pausedAt
            : change.paused
              ? (current.pausedAt ?? new Date(input.now))
              : null,
        // Founder level has no window (CBA12); a window set by itself is the founders' own say.
        windowDays:
          level === "founder"
            ? null
            : change.windowDays === undefined
              ? current.windowDays
              : change.windowDays,
        // A new window owes its lines again before its end.
        noticedSoonAt: renotice ? null : current.noticedSoonAt,
        noticedLastAt: renotice ? null : current.noticedLastAt,
      })
      .where(eq(betaInvites.id, current.id))
      .returning();
    if (!row) throw new Error("The place's terms were not written.");
    const tester = row.acceptedBy;
    if (tester !== null) {
      await changeTerms(transaction, {
        market: row.market,
        running: input.runningTerms(row.market),
        subject: tester,
        terms: termsOfRow(row),
        actor: input.by,
        reason: input.reason,
      });
    }
    const what = [
      change.level === undefined ? undefined : `level_${change.level}`,
      change.dayMicros === undefined
        ? undefined
        : change.dayMicros === null
          ? "day_tester"
          : `day_${String(change.dayMicros)}`,
      change.off === undefined ? undefined : "features_off",
      change.on === undefined ? undefined : "features_on",
      change.paused === undefined
        ? undefined
        : change.paused
          ? "paused"
          : "resumed",
      change.windowDays === undefined
        ? undefined
        : change.windowDays === null
          ? "window_none"
          : `window_${String(change.windowDays)}`,
    ]
      .filter((part) => part !== undefined)
      .join(".");
    await appendAuditEvent(
      transaction,
      {
        type: "beta.terms_changed",
        actor: { kind: "operator", id: input.keyring ? input.by : undefined },
        subject: input.keyring ? (tester ?? undefined) : undefined,
        market: row.market,
        target: { kind: "beta_invite", id: row.id },
        reasonCode: what === "" ? "unchanged" : what.slice(0, 128),
      },
      { keyring: input.keyring, now: () => input.now }
    );
    return {
      outcome: "set",
      market: row.market,
      spent: tester !== null,
      terms: termsOfRow(row),
      windowDays: row.windowDays ?? undefined,
    } as const;
  });
}

/**
 * Whether this number spent a place in this market and holds it still (CBA12): the web sign-in
 * reads it for a person seated in the market of places alone, whose own country's market takes
 * nobody. Read only, by the keyed hash alone.
 */
export async function spentPlaceHolds<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly numberHash: string; readonly market: string }
) {
  const [row] = await database
    .select({ id: betaInvites.id })
    .from(betaInvites)
    .where(
      and(
        eq(betaInvites.numberHash, input.numberHash),
        eq(betaInvites.market, input.market),
        isNotNull(betaInvites.acceptedAt),
        isNull(betaInvites.revokedAt)
      )
    )
    .limit(1);
  return row !== undefined;
}
