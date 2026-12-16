/**
 * The public waitlist (the founder, 2026-12-11; decisions JWL1 to JWL14): a name and an email left on
 * the landing site's form. A row and its rows on the ledger stand or fall together, so nobody is on
 * the list with no record of what they agreed to. The email and the name are sealed under the
 * installation's key, on a key used for nothing else, and found again only by a keyed hash of the
 * email: no column, ledger row, log line or counter holds either in the clear. Nothing here sends
 * anything: a join whose words named the welcome note marks it due, and the minute sweep sends it
 * (WLM2, WLM3); a founder's invite makes the lead a single-use link of its own, seals its code under
 * the lead's key and marks it due, and the sweep mails it (WLA1, WLA3); the person's own message
 * proving their number on the visit that carried it gives the place (WLA2). A lead or an email
 * domain can be blocked, which takes an open link or an unspent place back (WLA8, WLA9).
 */
import { createHmac } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { inviteHours, leadIssuer } from "@core/beta/invite";
import type { InviteRefusal } from "@core/beta/invite";
import {
  domainOfEmail,
  emailOf,
  isBlockableDomain,
  isPublicSuffix,
  isUnderDomain,
  maskedEmail,
} from "@core/portal/form";
import { purposeKeyOf, subjectHash } from "@shared/identity/subject-hash";
import { betaInvites } from "../schema/beta";
import {
  waitlistBlockedDomains,
  waitlistBlockedLeads,
  waitlistLeads,
} from "../schema/waitlist";
import type { AuditKeyring } from "./audit/keys";
import { openDetail, sealDetail } from "./audit/keys";
import { appendAuditEvent } from "./audit/ledger";
import type { AuditDatabase } from "./audit/ledger";
import {
  grantFromInviteLink,
  inviteCodeHash,
  lockEveryPlace,
  newCode,
  placesEverywhere,
  revokeBetaInvite,
} from "./beta";
import { takeAmount } from "./request-windows";
import { writeMetricPoints } from "./telemetry";
import { waitlistKeptDays } from "./waitlist";

const hourMs = 60 * 60 * 1000;
const dayMs = 24 * hourMs;

/** The ledger's channel for anything about a lead: it came from the landing site's form. */
const leadChannel = "waitlist_site";

/** The same keyed hash everywhere an email on this list is looked up, and a list of its own. */
export function leadHashOf(email: string) {
  return subjectHash("waitlist-lead", email);
}

/**
 * The hashes an address's entry may stand under (WLA37): its own, and the same address with a
 * trailing dot, as a join before WLA20 kept one, so the person can still take it off the list and an
 * account's erasure still finds it.
 */
export function leadHashesOf(email: string) {
  return [leadHashOf(email), leadHashOf(`${email}.`)];
}

/** Under this deployment's encryption secret, on a key used for nothing else. */
function leadKey(secretEncryptionKey: string) {
  return createHmac("sha256", Buffer.from(secretEncryptionKey, "base64"))
    .update("waitlist-lead-v1")
    .digest();
}

/** A lead's short reference: `l-` and the first hex of its keyed hash, as a `w-` ref is. */
export function leadRef(leadHash: string, length: number) {
  return `l-${leadHash.slice(0, length)}`;
}

/**
 * Joining, or joining again: one row a person, its 12 months renewed and the newer name kept, on the
 * words they have just agreed to. With no ledger key this refuses, as the old join does.
 */
export async function joinWaitlistLead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  join: {
    /** As `emailOf` reads it. Sealed before it is stored, and in no log or ledger row. */
    readonly email: string;
    /** Trimmed, as typed. Sealed like the email. */
    readonly name: string;
    readonly consentWording: string;
    /** Whether the words agreed to named the welcome note, which makes one due (WLM2). */
    readonly welcome: boolean;
    readonly now: number;
    readonly secretEncryptionKey: string;
    readonly keyring: AuditKeyring | undefined;
  }
) {
  const leadHash = leadHashOf(join.email);
  const dueNow = join.welcome ? new Date(join.now).toISOString() : null;
  const key = leadKey(join.secretEncryptionKey);
  const values = {
    sealedEmail: sealDetail(key, `${leadHash}:email`, join.email),
    sealedName: sealDetail(key, `${leadHash}:name`, join.name),
    consentWording: join.consentWording,
    consentedAt: new Date(join.now),
    expiresAt: new Date(join.now + waitlistKeptDays * dayMs),
    from: "site" as const,
  };
  await database.transaction(async (transaction) => {
    // A block kept since this email's entry went comes back onto it (WLA17), so a leave and a join
    // never lift a founder's block; one past its 12 months is gone with it.
    const [kept] = await transaction
      .delete(waitlistBlockedLeads)
      .where(eq(waitlistBlockedLeads.leadHash, leadHash))
      .returning({
        blockedAt: waitlistBlockedLeads.blockedAt,
        expiresAt: waitlistBlockedLeads.expiresAt,
      });
    const keptBlock =
      kept !== undefined && kept.expiresAt.getTime() > join.now
        ? kept.blockedAt
        : null;
    await transaction
      .insert(waitlistLeads)
      .values({
        leadHash,
        ...values,
        // A block kept through a leave withholds the welcome on the join again (WLA29).
        welcomeDueAt:
          join.welcome && keptBlock === null ? new Date(join.now) : null,
        blockedAt: keptBlock,
      })
      .onConflictDoUpdate({
        target: waitlistLeads.leadHash,
        // A row welcomed already is never due again, one due stays due, and any other is due when
        // these words named the note, its failed tries counted afresh (WLM2). One still due keeps
        // the words that named it, so a join again from a page published before never leaves the
        // row's words without the note it is sent (WLM9); the ledger keeps both joins' words.
        set: {
          ...values,
          consentWording: sql`CASE WHEN ${waitlistLeads.welcomeDueAt} IS NOT NULL THEN ${waitlistLeads.consentWording} ELSE excluded.consent_wording END`,
          welcomeDueAt: sql`CASE WHEN ${waitlistLeads.welcomedAt} IS NOT NULL THEN NULL WHEN ${waitlistLeads.welcomeDueAt} IS NOT NULL THEN ${waitlistLeads.welcomeDueAt} ELSE ${dueNow}::timestamptz END`,
          welcomeTries: sql`CASE WHEN ${waitlistLeads.welcomedAt} IS NULL AND ${waitlistLeads.welcomeDueAt} IS NULL AND ${dueNow}::timestamptz IS NOT NULL THEN 0 ELSE ${waitlistLeads.welcomeTries} END`,
          blockedAt: sql`COALESCE(${waitlistLeads.blockedAt}, ${keptBlock?.toISOString() ?? null}::timestamptz)`,
        },
      });
    const fields = {
      actor: { kind: "user" as const },
      subject: leadHash,
      channel: leadChannel,
    };
    const options = { keyring: join.keyring, now: () => join.now };
    await appendAuditEvent(
      transaction,
      {
        ...fields,
        type: "consent.recorded",
        detail: { consentTemplate: join.consentWording },
      },
      options
    );
    await appendAuditEvent(
      transaction,
      { ...fields, type: "gate.waitlist_joined", reasonCode: "lead" },
      options
    );
  });
}

/** A lead's place taken back where nobody has spent it: one spent is a tester's, and stays. */
async function revokeUnsent<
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
  }
) {
  const [kept] = await database
    .select({ acceptedAt: betaInvites.acceptedAt })
    .from(betaInvites)
    .where(eq(betaInvites.id, input.id))
    .limit(1);
  if (kept === undefined || kept.acceptedAt !== null) return;
  await revokeBetaInvite(database, {
    ...input,
    // Unspent, so no tester comes off any list.
    running: () => [],
  });
}

/**
 * Taking a lead off: by the person's own leave, which answers the same whether or not it was there,
 * or by a founder's removal. The ledger keeps that the consent ended; its open link goes with the
 * row, and a place its link gave that nobody spent is revoked in the same transaction (WLM39, WLA8).
 * A lead a founder blocked leaves its keyed hash and the block's time behind, for 12 months from the
 * block, so the same email joining again is blocked again (WLA17). Whether a row went.
 */
export async function leaveWaitlistLead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  leave: {
    readonly leadHash: string;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
    /** A founder's removal (`pnpm ctl beta waitlist --remove`); left out, the person's own. */
    readonly by?: string | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    const [removed] = await transaction
      .delete(waitlistLeads)
      .where(eq(waitlistLeads.leadHash, leave.leadHash))
      .returning({
        inviteId: waitlistLeads.inviteId,
        blockedAt: waitlistLeads.blockedAt,
      });
    if (removed === undefined) return false;
    if (removed.blockedAt !== null) {
      await keepLeadBlock(transaction, leave.leadHash, removed.blockedAt);
    }
    // The link goes with the row. A place it gave that nobody spent goes too, so no place nobody
    // will take holds room under the ceiling (WLM39); one spent is the person's own, and stays.
    if (removed.inviteId !== null) {
      await revokeUnsent(transaction, {
        id: removed.inviteId,
        by: leave.by ?? "waitlist-lead",
        reason: "The waitlist lead left before its place was taken.",
        now: leave.now,
        keyring: leave.keyring,
      });
    }
    await appendAuditEvent(
      transaction,
      {
        type: "consent.revoked",
        actor:
          leave.by === undefined
            ? { kind: "user" }
            : {
                kind: "operator",
                id: leave.keyring ? leave.by : undefined,
              },
        subject: leave.leadHash,
        channel: leadChannel,
        reasonCode: leave.by === undefined ? "lead_left" : "lead_removed",
      },
      { keyring: leave.keyring, now: () => leave.now }
    );
    return true;
  });
}

/** A blocked lead's keyed hash kept after its entry went, 12 months from the block (WLA17). */
async function keepLeadBlock<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: AuditDatabase<TQuery, TSchema>,
  leadHash: string,
  blockedAt: Date
) {
  const expiresAt = new Date(blockedAt.getTime() + waitlistKeptDays * dayMs);
  await transaction
    .insert(waitlistBlockedLeads)
    .values({ leadHash, blockedAt, expiresAt })
    .onConflictDoUpdate({
      target: waitlistBlockedLeads.leadHash,
      set: { blockedAt, expiresAt },
    });
}

/**
 * The blocks kept for leads whose entry went (WLA17), newest first: each one's keyed hash, when it
 * was blocked and when the kept block ends. Never an email: a founder finds one by its `l-` ref.
 */
export async function listKeptLeadBlocks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  return database
    .select({
      leadHash: waitlistBlockedLeads.leadHash,
      blockedAt: waitlistBlockedLeads.blockedAt,
      expiresAt: waitlistBlockedLeads.expiresAt,
    })
    .from(waitlistBlockedLeads)
    .orderBy(desc(waitlistBlockedLeads.blockedAt));
}

/**
 * What the sweep clears of the leads: anything past its 12 months, and any block kept past its own
 * 12 months from the block (WLA17). How many leads went.
 */
export async function purgeWaitlistLeads<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number) {
  const removed = await database
    .delete(waitlistLeads)
    .where(lt(waitlistLeads.expiresAt, new Date(now)))
    .returning({ leadHash: waitlistLeads.leadHash });
  await database
    .delete(waitlistBlockedLeads)
    .where(lt(waitlistBlockedLeads.expiresAt, new Date(now)));
  return removed.length;
}

/**
 * A deletion of someone's account takes any lead left under an email it knows them by (their
 * profile's, their sign-in's), found by the same keyed hash, and any block kept under it (WLA17). A
 * lead under an address the account never held cannot be linked to them, and stays until it is
 * left, removed or expires.
 */
export async function forgetWaitlistLeads<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  emails: readonly (string | null | undefined)[]
) {
  const hashes = [
    ...new Set(
      emails.flatMap((raw) => {
        const email = emailOf(raw);
        return email === undefined ? [] : leadHashesOf(email);
      })
    ),
  ];
  if (hashes.length === 0) return 0;
  const removed = await database
    .delete(waitlistLeads)
    .where(inArray(waitlistLeads.leadHash, hashes))
    .returning({ leadHash: waitlistLeads.leadHash });
  await database
    .delete(waitlistBlockedLeads)
    .where(inArray(waitlistBlockedLeads.leadHash, hashes));
  return removed.length;
}

/**
 * The leads whose welcome note is due, oldest first, as the sweep reads them (WLM3): the hash, the
 * sealed email and when it fell due. Never the name.
 */
export async function dueWaitlistWelcomes<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, limit: number) {
  return (
    database
      .select({
        leadHash: waitlistLeads.leadHash,
        sealedEmail: waitlistLeads.sealedEmail,
        welcomeDueAt: waitlistLeads.welcomeDueAt,
      })
      .from(waitlistLeads)
      // A blocked lead is never welcomed: the note promises a letter a block withholds (WLA29).
      .where(
        and(
          isNotNull(waitlistLeads.welcomeDueAt),
          isNull(waitlistLeads.blockedAt)
        )
      )
      .orderBy(asc(waitlistLeads.welcomeDueAt))
      .limit(limit)
  );
}

/**
 * The sweep's hold on one due row before it sends (WLM8): the due mark taken off in one statement,
 * only where it still stands, so a second sweep at the same moment finds nothing to send,
 * and a mark that fails after a send leaves no row due. Whether this sweep holds it.
 */
export async function claimWaitlistWelcome<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, leadHash: string) {
  const claimed = await database
    .update(waitlistLeads)
    .set({ welcomeDueAt: null })
    .where(
      and(
        eq(waitlistLeads.leadHash, leadHash),
        isNotNull(waitlistLeads.welcomeDueAt),
        isNull(waitlistLeads.welcomedAt),
        isNull(waitlistLeads.blockedAt)
      )
    )
    .returning({ leadHash: waitlistLeads.leadHash });
  return claimed.length > 0;
}

/** A welcome note that went: when, and nothing due any more. */
export async function welcomeSent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, leadHash: string, now: number) {
  await database
    .update(waitlistLeads)
    .set({ welcomedAt: new Date(now), welcomeDueAt: null })
    .where(eq(waitlistLeads.leadHash, leadHash));
}

/** A welcome note that will never go: a day late, or past its tries. */
export async function welcomeDropped<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, leadHash: string) {
  await database
    .update(waitlistLeads)
    .set({ welcomeDueAt: null })
    .where(eq(waitlistLeads.leadHash, leadHash));
}

/**
 * A failed send of a row the sweep held, counted: due again from when it first fell due, and at
 * `maxTries` no longer due. Whether it was dropped.
 */
export async function welcomeFailed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  failed: {
    readonly leadHash: string;
    readonly dueAt: Date;
    readonly maxTries: number;
  }
) {
  const [row] = await database
    .update(waitlistLeads)
    .set({
      welcomeTries: sql`${waitlistLeads.welcomeTries} + 1`,
      welcomeDueAt: sql`CASE WHEN ${waitlistLeads.welcomeTries} + 1 >= ${failed.maxTries} THEN NULL ELSE COALESCE(${waitlistLeads.welcomeDueAt}, ${failed.dueAt.toISOString()}::timestamptz) END`,
    })
    .where(
      and(
        eq(waitlistLeads.leadHash, failed.leadHash),
        isNull(waitlistLeads.welcomedAt)
      )
    )
    .returning({ welcomeDueAt: waitlistLeads.welcomeDueAt });
  return row?.welcomeDueAt === null;
}

/**
 * The leads as the founders read them: each one's hash, sealed email and dates, whether its welcome
 * note went or is due, and how its link stands: whether one is held open, when it runs out, who
 * invited, whether it is blocked, and the place it gave, with that place's market and whether it was
 * spent or taken back (WLA3). Never the name, and never the sealed code or the link's hash: only
 * whether one is held. Oldest first, or newest first for the console (WLM33).
 */
export async function listWaitlistLeads<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  order: "oldest" | "newest" = "oldest"
) {
  return database
    .select({
      leadHash: waitlistLeads.leadHash,
      sealedEmail: waitlistLeads.sealedEmail,
      consentedAt: waitlistLeads.consentedAt,
      expiresAt: waitlistLeads.expiresAt,
      welcomeDueAt: waitlistLeads.welcomeDueAt,
      welcomedAt: waitlistLeads.welcomedAt,
      inviteDueAt: waitlistLeads.inviteDueAt,
      invitedAt: waitlistLeads.invitedAt,
      holdsInvite: sql<boolean>`${waitlistLeads.sealedInvite} IS NOT NULL`,
      holdsLink: sql<boolean>`${waitlistLeads.inviteLinkHash} IS NOT NULL`,
      inviteExpiresAt: waitlistLeads.inviteExpiresAt,
      invitedBy: waitlistLeads.invitedBy,
      blockedAt: waitlistLeads.blockedAt,
      inviteId: waitlistLeads.inviteId,
      placeMarket: betaInvites.market,
      placeAcceptedAt: betaInvites.acceptedAt,
      placeRevokedAt: betaInvites.revokedAt,
      placeExpiresAt: betaInvites.expiresAt,
    })
    .from(waitlistLeads)
    .leftJoin(betaInvites, eq(betaInvites.id, waitlistLeads.inviteId))
    .orderBy(
      order === "newest"
        ? desc(waitlistLeads.consentedAt)
        : asc(waitlistLeads.consentedAt)
    );
}

/**
 * How a lead's invite stands at `now` (WLA3, WLA5): `placed` once its link gave a place nobody took
 * back and that was spent or is still open (a place never spent past its end reads `lapsed`,
 * WLA25); `sending` while a link is due; `sent` once it went and while it is open; `failed` once three
 * sends failed while it is open (its code still sealed, so a founder can send it again); `lapsed`
 * once a link went or failed and is no longer open (run out or taken back), or its place was taken
 * back, so a founder may invite again with a new link; else `none`.
 */
export function leadInviteState(
  lead: {
    readonly holdsLink: boolean;
    readonly inviteExpiresAt: Date | null;
    readonly inviteDueAt: Date | null;
    readonly invitedAt: Date | null;
    readonly inviteId: string | null;
    readonly placeRevokedAt: Date | null;
    readonly placeAcceptedAt?: Date | null;
    readonly placeExpiresAt?: Date | null;
  },
  now: number
) {
  if (lead.inviteId !== null) {
    const unspentPast =
      (lead.placeAcceptedAt ?? null) === null &&
      lead.placeExpiresAt !== undefined &&
      lead.placeExpiresAt !== null &&
      lead.placeExpiresAt.getTime() <= now;
    return lead.placeRevokedAt === null && !unspentPast
      ? ("placed" as const)
      : ("lapsed" as const);
  }
  const open =
    lead.holdsLink &&
    lead.inviteExpiresAt !== null &&
    lead.inviteExpiresAt.getTime() > now;
  if (!open) {
    return lead.inviteExpiresAt === null
      ? ("none" as const)
      : ("lapsed" as const);
  }
  if (lead.inviteDueAt !== null) return "sending" as const;
  return lead.invitedAt === null ? ("failed" as const) : ("sent" as const);
}

/**
 * The one lead a reference names (`l-` and at least 4 hex of its hash), on the list or with a block
 * kept since its entry went (WLA17), or nothing where it names none or more than one.
 */
export async function leadHashOfRef<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, ref: string) {
  const hex = /^l-([a-f0-9]{4,32})$/u.exec(ref)?.[1];
  if (hex === undefined) return undefined;
  const listed = await database
    .select({ leadHash: waitlistLeads.leadHash })
    .from(waitlistLeads)
    .where(like(waitlistLeads.leadHash, `${hex}%`))
    .limit(2);
  const kept = await database
    .select({ leadHash: waitlistBlockedLeads.leadHash })
    .from(waitlistBlockedLeads)
    .where(like(waitlistBlockedLeads.leadHash, `${hex}%`))
    .limit(2);
  const found = [
    ...new Set([...listed, ...kept].map(({ leadHash }) => leadHash)),
  ];
  return found.length === 1 ? found[0] : undefined;
}

/** A lead's email, opened again. */
export function openLeadEmail(
  row: { readonly leadHash: string; readonly sealedEmail: string },
  secretEncryptionKey: string
) {
  return openDetail(
    leadKey(secretEncryptionKey),
    `${row.leadHash}:email`,
    row.sealedEmail
  );
}

/**
 * A lead's email as a founder may see it: its first letter and its domain, or `•••` with no key or
 * under a key it was not sealed with, as after a rotation, so one lead cannot stop a whole list.
 */
export function maskedLeadEmail(
  row: { readonly leadHash: string; readonly sealedEmail: string },
  secretEncryptionKey: string | undefined
) {
  if (secretEncryptionKey === undefined) return "•••";
  try {
    return maskedEmail(openLeadEmail(row, secretEncryptionKey));
  } catch {
    return "•••";
  }
}

/** A lead's name, opened again. Only a reveal on the ledger reads it. */
export function openLeadName(
  row: { readonly leadHash: string; readonly sealedName: string },
  secretEncryptionKey: string
) {
  return openDetail(
    leadKey(secretEncryptionKey),
    `${row.leadHash}:name`,
    row.sealedName
  );
}

/**
 * One lead's name and email shown to a founder to write to them: the ledger row first, in the same
 * transaction as the read, as `revealWaitlistEntry` does. No subject: the row says a founder saw a
 * lead, never whose.
 */
export async function revealWaitlistLead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly leadHash: string;
    readonly by: string;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select()
      .from(waitlistLeads)
      .where(eq(waitlistLeads.leadHash, input.leadHash))
      .limit(1);
    if (!row) return undefined;
    await appendAuditEvent(
      transaction,
      {
        type: "waitlist.entry_revealed",
        actor: { kind: "operator", id: input.keyring ? input.by : undefined },
        channel: leadChannel,
        reasonCode: "founder_outreach",
      },
      { keyring: input.keyring, now: () => input.now }
    );
    return row;
  });
}

/** A count on `waitlist.lead`, by a closed result and nothing else. */
export async function countWaitlistLead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly result: "joined" | "left" | "failed" | "invalid" | "limited";
    readonly at: number;
  }
) {
  await writeMetricPoints(database, [
    {
      name: "waitlist.lead",
      value: 1,
      labels: { result: input.result },
      at: input.at,
    },
  ]);
}

/** A count on `waitlist.welcome` (WLM4), by a closed result and nothing else. */
export async function countWaitlistWelcome<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly result: "sent" | "failed" | "late" | "held" | "repeat" | "blocked";
    readonly at: number;
  }
) {
  await writeMetricPoints(database, [
    {
      name: "waitlist.welcome",
      value: 1,
      labels: { result: input.result },
      at: input.at,
    },
  ]);
}

/** A count on `waitlist.invite` (WLM31), by a closed result and nothing else. */
export async function countWaitlistInvite<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly result: "sent" | "failed" | "held" | "blocked";
    readonly at: number;
  }
) {
  await writeMetricPoints(database, [
    {
      name: "waitlist.invite",
      value: 1,
      labels: { result: input.result },
      at: input.at,
    },
  ]);
}

/**
 * A refused post to the landing site's form counted (WLA12), as `invalid` or `limited`, only while
 * this hour's allowance for that result holds: at most `perHour` counts and one window row a result
 * an hour, and past the allowance the window row is no longer updated (WLA22), though each post
 * still runs the window's statements. Whether it was counted. The caller never lets this stand in
 * the way of its answer.
 */
export async function countRefusedLeadPost<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly result: "invalid" | "limited";
    readonly at: number;
    readonly perHour: number;
  }
) {
  // The two results are a closed set, so a cap on each is the whole cap; no 'everyone' row.
  const room = await takeAmount(database, {
    door: "waitlist_lead_refused",
    source: input.result,
    windowStart: new Date(Math.floor(input.at / hourMs) * hourMs),
    amount: 1,
    ceiling: input.perHour,
  });
  if (!room) return false;
  await countWaitlistLead(database, { result: input.result, at: input.at });
  return true;
}

/** The email domains a founder blocked (WLA9), in order. */
export async function listBlockedDomains<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>) {
  const rows = await database
    .select({ domain: waitlistBlockedDomains.domain })
    .from(waitlistBlockedDomains)
    .orderBy(asc(waitlistBlockedDomains.domain));
  return rows.map(({ domain }) => domain);
}

/** Whether an address is at, or under, one of these blocked domains (WLA9). */
export function emailUnderBlocked(
  email: string | undefined,
  blockedDomains: readonly string[]
) {
  const domain = email === undefined ? undefined : domainOfEmail(email);
  return (
    domain !== undefined &&
    blockedDomains.some((blocked) => isUnderDomain(domain, blocked))
  );
}

/**
 * Why a lead reads blocked (WLA8, WLA9): `entry` where a founder blocked it, `domain` where its
 * email is at or under a blocked domain, or nothing. `email` is the opened address, or nothing where
 * it could not be opened.
 */
export function leadBlocked(
  lead: { readonly blockedAt: Date | null },
  email: string | undefined,
  blockedDomains: readonly string[]
) {
  if (lead.blockedAt !== null) return "entry" as const;
  return emailUnderBlocked(email, blockedDomains)
    ? ("domain" as const)
    : undefined;
}

/** A lead's email opened where it can be; nothing under a key it was not sealed with. */
function emailOrNothing(
  row: { readonly leadHash: string; readonly sealedEmail: string },
  secretEncryptionKey: string
) {
  try {
    return openLeadEmail(row, secretEncryptionKey);
  } catch {
    return undefined;
  }
}

/**
 * Whether a lead's email is at or under a blocked domain now (WLA10, WLA23): its email opened for
 * the domain alone. With no key, true wherever any domain is blocked, since it cannot be read.
 */
export async function leadUnderBlockedDomain<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  lead: { readonly leadHash: string; readonly sealedEmail: string },
  secretEncryptionKey: string | undefined
) {
  const domains = await listBlockedDomains(database);
  if (domains.length === 0) return false;
  if (secretEncryptionKey === undefined) return true;
  // One that will not open under this key reads as under a blocked domain too (WLA27).
  const email = emailOrNothing(lead, secretEncryptionKey);
  return email === undefined || emailUnderBlocked(email, domains);
}

/** Why a founder's invite of a lead changed nothing (WLA1 to WLA5). */
export type LeadInviteRefusal =
  /** No lead is that reference. */
  | "lead.unknown"
  /** It is blocked, by its own mark or its email's domain (WLA8, WLA9). */
  | "lead.blocked"
  /** Its link is already waiting for the sweep. */
  | "lead.due"
  /** Its link went and is still open. */
  | "lead.invited"
  /** Its link gave a place, which nobody took back: they are in. */
  | "lead.spent"
  /** Every place the founders may give, open links counted, is taken (WLA4, CBA8). */
  | "beta.ceiling_reached"
  | "beta.hours_out_of_range";

const refused = (why: LeadInviteRefusal) =>
  ({ outcome: "refused", refused: why }) as const;

/** Leads whose link is open now, not blocked and with no place yet: each holds a place (WLA4). */
async function openLeadLinks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: number) {
  const [row] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(waitlistLeads)
    .where(
      and(
        isNotNull(waitlistLeads.inviteLinkHash),
        gt(waitlistLeads.inviteExpiresAt, new Date(now)),
        isNull(waitlistLeads.blockedAt),
        isNull(waitlistLeads.inviteId)
      )
    );
  return row?.count ?? 0;
}

/**
 * A founder invites a lead (WLA1): a single-use link of its own, `inv-` and twelve letters as an
 * invite code is, stored on the lead's row by its hash with when it runs out and who invited, its
 * code sealed under the lead's own key, due now with no tries, and one ledger row naming the founder
 * as operator and the lead's hash as subject (`beta.lead_invited`, `hours_<n>`). No place is made:
 * the person's own message proving their number on the sign-up page's visit that carried the link
 * gives one (WLA2). The sweep mails it (WLA3). Refused, changing nothing, for a lead unknown,
 * blocked (WLA8, WLA9, WLA10), due, sent and still open, or placed; or where the live places and the
 * leads' open links already reach the file's one ceiling, counted under the lock every place is
 * given under (WLA4). A lead whose three sends failed while its link is still open is sent the same
 * link again (`again`, `lead_resend`); one whose link ran out or was taken back, with no live place,
 * gets a new one (WLA5). The lead's row is held for the whole change, so two posts at once for one
 * lead make one link (WLM38).
 */
export async function inviteWaitlistLead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly leadHash: string;
    /** How long the link lasts: 1 to `inviteHours.most`. */
    readonly hours: number;
    /** A founder's console name (`consoleActorOf`), or a command's actor name. */
    readonly by: string;
    /** The file's one ceiling on every live place (`closedBeta.placesCeiling`, CBA8). */
    readonly ceiling: number;
    readonly now: number;
    readonly secretEncryptionKey: string;
    readonly keyring: AuditKeyring | undefined;
  }
) {
  const { hours, now } = input;
  if (!Number.isInteger(hours) || hours < 1 || hours > inviteHours.most) {
    return refused("beta.hours_out_of_range");
  }
  return database.transaction(async (transaction) => {
    // Held until this change is written, so a second post for this lead waits and reads it after.
    const [lead] = await transaction
      .select({
        sealedEmail: waitlistLeads.sealedEmail,
        blockedAt: waitlistLeads.blockedAt,
        inviteDueAt: waitlistLeads.inviteDueAt,
        invitedAt: waitlistLeads.invitedAt,
        inviteId: waitlistLeads.inviteId,
        inviteLinkHash: waitlistLeads.inviteLinkHash,
        inviteExpiresAt: waitlistLeads.inviteExpiresAt,
        holdsInvite: sql<boolean>`${waitlistLeads.sealedInvite} IS NOT NULL`,
      })
      .from(waitlistLeads)
      .where(eq(waitlistLeads.leadHash, input.leadHash))
      .limit(1)
      .for("update");
    if (!lead) return refused("lead.unknown");
    if (lead.blockedAt !== null) return refused("lead.blocked");
    const domains = await listBlockedDomains(transaction);
    if (domains.length > 0) {
      // An email that will not open under this key (one sealed before a rotation) cannot be shown
      // to be outside every blocked domain, so it reads as under one: the check fails closed (WLA27).
      const email = emailOrNothing(
        { leadHash: input.leadHash, sealedEmail: lead.sealedEmail },
        input.secretEncryptionKey
      );
      if (email === undefined || emailUnderBlocked(email, domains)) {
        return refused("lead.blocked");
      }
    }
    const open =
      lead.inviteLinkHash !== null &&
      lead.inviteExpiresAt !== null &&
      lead.inviteExpiresAt.getTime() > now;
    // Due only holds while its link is open: one that ran out before any sweep sent it gets a new
    // link (WLA28); a sweep still holding the old row matches on the old link's hash and does nothing.
    if (lead.inviteDueAt !== null && open) return refused("lead.due");
    if (lead.inviteId !== null) {
      const [place] = await transaction
        .select({
          revokedAt: betaInvites.revokedAt,
          acceptedAt: betaInvites.acceptedAt,
          expiresAt: betaInvites.expiresAt,
        })
        .from(betaInvites)
        .where(eq(betaInvites.id, lead.inviteId))
        .limit(1);
      // A place never spent and past its end gave nobody anything: a new link may follow (WLA25).
      if (
        place?.revokedAt === null &&
        (place.acceptedAt !== null || place.expiresAt.getTime() > now)
      ) {
        return refused("lead.spent");
      }
    }
    const ledger = { keyring: input.keyring, now: () => now };
    const actor = {
      kind: "operator" as const,
      id: input.keyring ? input.by : undefined,
    };
    if (open && lead.invitedAt !== null) return refused("lead.invited");
    if (open && lead.holdsInvite && lead.inviteExpiresAt !== null) {
      // Not sent and not due: its sends failed, and its code is still sealed. The same link again.
      await transaction
        .update(waitlistLeads)
        .set({ inviteDueAt: new Date(now), inviteTries: 0 })
        .where(eq(waitlistLeads.leadHash, input.leadHash));
      await appendAuditEvent(
        transaction,
        {
          type: "beta.lead_invited",
          actor,
          subject: input.keyring ? input.leadHash : undefined,
          channel: leadChannel,
          reasonCode: "lead_resend",
        },
        ledger
      );
      return {
        outcome: "again",
        expiresAt: lead.inviteExpiresAt.getTime(),
      } as const;
    }
    // A new link holds a place until it runs out or gives one: inside the one ceiling (WLA4), under
    // the lock every place is given under, so two invites at once cannot both pass.
    await lockEveryPlace(transaction);
    const taken =
      (await placesEverywhere(transaction, now)) +
      (await openLeadLinks(transaction, now));
    if (taken >= input.ceiling) return refused("beta.ceiling_reached");
    const code = newCode();
    const expiresAt = now + hours * hourMs;
    await transaction
      .update(waitlistLeads)
      .set({
        inviteLinkHash: inviteCodeHash(code),
        inviteExpiresAt: new Date(expiresAt),
        invitedBy: input.by,
        sealedInvite: sealDetail(
          leadKey(input.secretEncryptionKey),
          `${input.leadHash}:invite`,
          code
        ),
        inviteDueAt: new Date(now),
        inviteTries: 0,
        invitedAt: null,
        inviteId: null,
      })
      .where(eq(waitlistLeads.leadHash, input.leadHash));
    await appendAuditEvent(
      transaction,
      {
        type: "beta.lead_invited",
        actor,
        subject: input.keyring ? input.leadHash : undefined,
        channel: leadChannel,
        reasonCode: `hours_${String(hours)}`,
      },
      ledger
    );
    return { outcome: "invited", expiresAt } as const;
  });
}

/**
 * The leads whose link is due, oldest first, as the sweep reads them (WLM31, WLA3): the hash, the
 * sealed email, the sealed code, the link's hash, when it fell due and runs out, whether the lead is
 * blocked by its own mark, and whether the link is still open at `now`, read from the row: not run
 * out and not taken back (WLM37). Never the name.
 */
export async function dueWaitlistInvites<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, limit: number, now: number) {
  const rows = await database
    .select({
      leadHash: waitlistLeads.leadHash,
      sealedEmail: waitlistLeads.sealedEmail,
      sealedInvite: waitlistLeads.sealedInvite,
      linkHash: waitlistLeads.inviteLinkHash,
      inviteDueAt: waitlistLeads.inviteDueAt,
      expiresAt: waitlistLeads.inviteExpiresAt,
      blockedAt: waitlistLeads.blockedAt,
    })
    .from(waitlistLeads)
    .where(
      and(
        isNotNull(waitlistLeads.inviteDueAt),
        isNotNull(waitlistLeads.sealedInvite),
        isNotNull(waitlistLeads.inviteLinkHash)
      )
    )
    .orderBy(asc(waitlistLeads.inviteDueAt))
    .limit(limit);
  return rows.flatMap(
    ({ sealedInvite, linkHash, inviteDueAt, expiresAt, blockedAt, ...row }) =>
      sealedInvite === null ||
      linkHash === null ||
      inviteDueAt === null ||
      expiresAt === null
        ? []
        : [
            {
              ...row,
              sealedInvite,
              linkHash,
              inviteDueAt,
              expiresAt,
              blocked: blockedAt !== null,
              open: expiresAt.getTime() > now,
            },
          ]
  );
}

/**
 * The sweep's hold on one due link before it sends (WLM36), as `claimWaitlistWelcome` holds a
 * welcome note: the due mark taken off in one statement, only where it still stands on that same
 * link and the note has not gone, so a second sweep at the same moment finds nothing to send. The
 * claim also marks it sent (WLA18): a mark that fails after a send leaves the row reading `sent`,
 * never `failed`, so a founder's 'send it again' is refused (`lead.invited`) and nobody is mailed
 * twice; a failed send puts it back (`inviteFailed`). A crash between this and the send leaves a
 * row reading sent that went nowhere, which a new invite fixes once its link runs out: better than
 * a second letter. Whether this sweep holds it.
 */
export async function claimWaitlistInvite<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  row: { readonly leadHash: string; readonly linkHash: string },
  now: number
) {
  const claimed = await database
    .update(waitlistLeads)
    .set({ inviteDueAt: null, invitedAt: new Date(now) })
    .where(
      and(
        eq(waitlistLeads.leadHash, row.leadHash),
        eq(waitlistLeads.inviteLinkHash, row.linkHash),
        isNotNull(waitlistLeads.inviteDueAt),
        isNull(waitlistLeads.invitedAt)
      )
    )
    .returning({ leadHash: waitlistLeads.leadHash });
  return claimed.length > 0;
}

/**
 * A due link the sweep found blocked (WLA10): mailed nothing, the link taken back and the due mark
 * and the sealed code cleared in one statement, only where it still stands on that same link.
 * Whether it was.
 */
export async function inviteBlockedAtSend<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  row: { readonly leadHash: string; readonly linkHash: string }
) {
  const cleared = await database
    .update(waitlistLeads)
    .set({ inviteLinkHash: null, inviteDueAt: null, sealedInvite: null })
    .where(
      and(
        eq(waitlistLeads.leadHash, row.leadHash),
        eq(waitlistLeads.inviteLinkHash, row.linkHash),
        isNotNull(waitlistLeads.inviteDueAt)
      )
    )
    .returning({ leadHash: waitlistLeads.leadHash });
  return cleared.length > 0;
}

/** A lead's invite code, opened again. Only the sweep's invite step reads it, to mail it. */
export function openLeadInvite(
  row: { readonly leadHash: string; readonly sealedInvite: string },
  secretEncryptionKey: string
) {
  return openDetail(
    leadKey(secretEncryptionKey),
    `${row.leadHash}:invite`,
    row.sealedInvite
  );
}

/**
 * A link that went: when, its code no longer kept, and nothing due any more. The link stays open.
 * Only on that same link (WLA18): a new link made while this one's send was in flight stays due.
 */
export async function inviteSent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  row: { readonly leadHash: string; readonly linkHash: string },
  now: number
) {
  await database
    .update(waitlistLeads)
    .set({ invitedAt: new Date(now), inviteDueAt: null, sealedInvite: null })
    .where(
      and(
        eq(waitlistLeads.leadHash, row.leadHash),
        eq(waitlistLeads.inviteLinkHash, row.linkHash)
      )
    );
}

/**
 * A failed send of a link the sweep held, counted: due again from when it first fell due, and at
 * `maxTries` no longer due, so it shows as failed, its code still sealed so a founder can send it
 * again while the link is open (WLM36). Only on that same link, and its claim's sent mark taken
 * off (WLA18). Whether it stopped.
 */
export async function inviteFailed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  failed: {
    readonly leadHash: string;
    readonly linkHash: string;
    readonly dueAt: Date;
    readonly maxTries: number;
  }
) {
  const [row] = await database
    .update(waitlistLeads)
    .set({
      inviteTries: sql`${waitlistLeads.inviteTries} + 1`,
      inviteDueAt: sql`CASE WHEN ${waitlistLeads.inviteTries} + 1 >= ${failed.maxTries} THEN NULL ELSE COALESCE(${waitlistLeads.inviteDueAt}, ${failed.dueAt.toISOString()}::timestamptz) END`,
      invitedAt: null,
    })
    .where(
      and(
        eq(waitlistLeads.leadHash, failed.leadHash),
        eq(waitlistLeads.inviteLinkHash, failed.linkHash)
      )
    )
    .returning({ inviteDueAt: waitlistLeads.inviteDueAt });
  return row?.inviteDueAt === null;
}

/**
 * The lead whose open link a sign-up page's visit carried, by the hash the visit kept of its code
 * (WLA2): read and never written, for the page as the person types and for the proof's first look.
 * Nothing for a hash of no lead's link, one run out, taken back or that gave a place already.
 */
export async function leadOfOpenLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly linkHash: string; readonly now: number }
) {
  if (!/^[a-f0-9]{64}$/u.test(input.linkHash)) return undefined;
  const [lead] = await database
    .select({
      leadHash: waitlistLeads.leadHash,
      sealedEmail: waitlistLeads.sealedEmail,
      invitedBy: waitlistLeads.invitedBy,
      blockedAt: waitlistLeads.blockedAt,
    })
    .from(waitlistLeads)
    .where(
      and(
        eq(waitlistLeads.inviteLinkHash, input.linkHash),
        gt(waitlistLeads.inviteExpiresAt, new Date(input.now)),
        isNull(waitlistLeads.inviteId)
      )
    )
    .limit(1);
  return lead;
}

/**
 * The place a lead's own link gives at proof (WLA2): the lead's row held for the whole change, its
 * link still open, not blocked (WLA10) and with no place yet; then one place bound to the proven
 * number by `grantFromInviteLink`'s own body, from issuer `lead:` and the first sixteen of the lead's
 * hash with one place each, so one link gives one place under the issuer's lock, inside the file's
 * one ceiling, never where a rail that moves money is on, on the ledger as the founders' place for
 * a lead (`beta.waitlist_accepted`, `lead_link`), the inviter as operator and the lead's hash as
 * subject; and the lead marked in the same transaction: its place kept and its link closed. A number
 * that already holds a live place takes nothing new, and the link is closed so nobody else can use
 * it. The caller spends the place in the same step (`joinWithGrant`). Where any domain is blocked,
 * the lead's email is opened, for its domain alone, and read against them first (WLA10, WLA23),
 * under `secretEncryptionKey`, which the caller passes since `db/` reads no secret; a caller that
 * passes none gives no place while a domain is blocked.
 */
export async function placeThroughLeadLink<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly linkHash: string;
    /** The waitlist's own keyed hash of the proven number. */
    readonly numberHash: string;
    readonly market: string;
    readonly days: number;
    readonly ceiling: number;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
    readonly refusal: (taken: number) => InviteRefusal | undefined;
    /** Whether the actor who invited may still give a place (a listed founder, or a command's). */
    readonly inviterHolds: (invitedBy: string | null) => boolean;
    /** The installation's key, to open the lead's email for its domain alone (WLA23). */
    readonly secretEncryptionKey?: string;
  }
) {
  return database.transaction(async (transaction) => {
    const [lead] = await transaction
      .select({
        leadHash: waitlistLeads.leadHash,
        sealedEmail: waitlistLeads.sealedEmail,
        invitedBy: waitlistLeads.invitedBy,
        blockedAt: waitlistLeads.blockedAt,
        inviteId: waitlistLeads.inviteId,
        inviteExpiresAt: waitlistLeads.inviteExpiresAt,
      })
      .from(waitlistLeads)
      .where(eq(waitlistLeads.inviteLinkHash, input.linkHash))
      .limit(1)
      .for("update");
    if (
      lead === undefined ||
      lead.inviteId !== null ||
      lead.inviteExpiresAt === null ||
      lead.inviteExpiresAt.getTime() <= input.now
    ) {
      return { outcome: "none" } as const;
    }
    if (lead.blockedAt !== null) {
      return { outcome: "refused", refused: "lead.blocked" } as const;
    }
    // A domain blocked after the link was made, or while it was being made, is read here too, so a
    // block that raced an invite never lets its link place (WLA23).
    if (
      await leadUnderBlockedDomain(transaction, lead, input.secretEncryptionKey)
    ) {
      return { outcome: "refused", refused: "lead.blocked" } as const;
    }
    if (!input.inviterHolds(lead.invitedBy)) {
      return { outcome: "refused", refused: "lead.inviter_gone" } as const;
    }
    const result = await grantFromInviteLink(transaction, {
      numberHash: input.numberHash,
      market: input.market,
      issuedBy: leadIssuer(lead.leadHash),
      inviterSubject: lead.leadHash,
      each: 1,
      days: input.days,
      now: input.now,
      keyring: input.keyring,
      ceiling: input.ceiling,
      refusal: input.refusal,
      ledger: {
        type: "beta.waitlist_accepted",
        actor: { kind: "operator", id: lead.invitedBy ?? undefined },
        subject: lead.leadHash,
        reasonCode: "lead_link",
      },
    });
    if (result.granted !== undefined) {
      await transaction
        .update(waitlistLeads)
        .set({
          inviteId: result.granted.id,
          inviteLinkHash: null,
          inviteDueAt: null,
          sealedInvite: null,
        })
        .where(eq(waitlistLeads.leadHash, lead.leadHash));
      return { outcome: "granted", id: result.granted.id } as const;
    }
    if (result.already !== undefined) {
      // Closed now, so the founders read it as run out when it was, not later (WLA26).
      await transaction
        .update(waitlistLeads)
        .set({
          inviteLinkHash: null,
          inviteDueAt: null,
          sealedInvite: null,
          inviteExpiresAt: new Date(input.now),
        })
        .where(eq(waitlistLeads.leadHash, lead.leadHash));
      return { outcome: "already" } as const;
    }
    return { outcome: "refused", refused: result.refused } as const;
  });
}

/** Why a block or unblock changed nothing (WLA8, WLA9). */
export type LeadBlockRefusal =
  | "lead.unknown"
  | "lead.blocked"
  | "lead.not_blocked"
  | "domain.invalid"
  | "domain.suffix"
  | "domain.personal"
  | "domain.blocked"
  | "domain.unknown";

const blockRefused = (why: LeadBlockRefusal) =>
  ({ outcome: "refused", refused: why }) as const;

/**
 * A short keyed hash a domain is named by on the ledger, never the domain in the clear (WLA9), under
 * a key for this purpose alone (WLA19): an unkeyed digest of a domain, a small space, is a
 * dictionary away from it, and a one-person domain says whose.
 */
function domainTarget(domain: string) {
  return createHmac("sha256", purposeKeyOf("waitlist.blocked-domain"))
    .update(domain)
    .digest("hex")
    .slice(0, 16);
}

/**
 * A lead's open link and any place it gave that nobody spent, taken back in the caller's transaction
 * (WLA8, WLA9): the link, its due mark and its sealed code cleared, and the place revoked, unspent so
 * no tester comes off a list. A spent place is the person's own, and stays.
 */
async function takeBackLead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: AuditDatabase<TQuery, TSchema>,
  lead: { readonly leadHash: string; readonly inviteId: string | null },
  input: {
    readonly by: string;
    readonly reason: string;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
  },
  blocked?: Date
) {
  const cleared: Partial<typeof waitlistLeads.$inferInsert> = {
    inviteLinkHash: null,
    inviteDueAt: null,
    sealedInvite: null,
  };
  if (blocked !== undefined) {
    // A block takes back a welcome still due with the link (WLA29).
    cleared.blockedAt = blocked;
    cleared.welcomeDueAt = null;
  }
  await transaction
    .update(waitlistLeads)
    .set(cleared)
    .where(eq(waitlistLeads.leadHash, lead.leadHash));
  if (lead.inviteId !== null) {
    await revokeUnsent(transaction, { id: lead.inviteId, ...input });
  }
}

/**
 * A founder blocks a lead (WLA8): it stays on the list, is never invited while blocked, and an open
 * link or an unspent place it holds is taken back in the same transaction, on the ledger as the
 * founder with the lead's hash as subject. The lead's row is held for the whole change.
 */
export async function blockWaitlistLead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly leadHash: string;
    readonly by: string;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    const [lead] = await transaction
      .select({
        inviteId: waitlistLeads.inviteId,
        blockedAt: waitlistLeads.blockedAt,
      })
      .from(waitlistLeads)
      .where(eq(waitlistLeads.leadHash, input.leadHash))
      .limit(1)
      .for("update");
    if (!lead) return blockRefused("lead.unknown");
    if (lead.blockedAt !== null) return blockRefused("lead.blocked");
    await takeBackLead(
      transaction,
      { leadHash: input.leadHash, inviteId: lead.inviteId },
      {
        by: input.by,
        reason: "A founder blocked the waitlist lead.",
        now: input.now,
        keyring: input.keyring,
      },
      new Date(input.now)
    );
    await appendAuditEvent(
      transaction,
      {
        type: "waitlist.lead_blocked",
        actor: { kind: "operator", id: input.keyring ? input.by : undefined },
        subject: input.keyring ? input.leadHash : undefined,
        channel: leadChannel,
        reasonCode: "founder_block",
      },
      { keyring: input.keyring, now: () => input.now }
    );
    return { outcome: "blocked" } as const;
  });
}

/**
 * A founder unblocks a lead (WLA8): its mark cleared, on the ledger. Nothing is given back. A lead
 * whose entry went with its block kept (WLA17) is unblocked by deleting that kept block, with the
 * same outcome and ledger row.
 */
export async function unblockWaitlistLead<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly leadHash: string;
    readonly by: string;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    const [lead] = await transaction
      .select({ blockedAt: waitlistLeads.blockedAt })
      .from(waitlistLeads)
      .where(eq(waitlistLeads.leadHash, input.leadHash))
      .limit(1)
      .for("update");
    if (!lead) {
      const lifted = await transaction
        .delete(waitlistBlockedLeads)
        .where(eq(waitlistBlockedLeads.leadHash, input.leadHash))
        .returning({ leadHash: waitlistBlockedLeads.leadHash });
      if (lifted.length === 0) return blockRefused("lead.unknown");
    } else {
      if (lead.blockedAt === null) return blockRefused("lead.not_blocked");
      await transaction
        .update(waitlistLeads)
        .set({ blockedAt: null })
        .where(eq(waitlistLeads.leadHash, input.leadHash));
    }
    await appendAuditEvent(
      transaction,
      {
        type: "waitlist.lead_unblocked",
        actor: { kind: "operator", id: input.keyring ? input.by : undefined },
        subject: input.keyring ? input.leadHash : undefined,
        channel: leadChannel,
        reasonCode: "founder_unblock",
      },
      { keyring: input.keyring, now: () => input.now }
    );
    return { outcome: "unblocked" } as const;
  });
}

/** A domain as typed, made into the form it is stored and compared in. */
export function blockedDomainOf(typed: string) {
  return typed.trim().toLowerCase().replace(/\.$/u, "");
}

/**
 * A founder blocks an email domain (WLA9): every lead at it or under it reads blocked, and each one
 * holding an open link or an unspent place has it taken back in the same transaction, all those
 * rows held first in one statement. Refused, changing nothing, for a domain that is not a hostname
 * with a dot, one at, under or above a personal-mail domain (`personal`, from the settings: `db/`
 * reads no config, WLA21), or one blocked already. On the ledger as the founder, the domain by a short hash of it
 * alone, with how many leads were taken back as its count.
 */
export async function blockWaitlistDomain<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly domain: string;
    readonly by: string;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
    readonly secretEncryptionKey: string;
    readonly personal: readonly string[];
  }
) {
  const domain = blockedDomainOf(input.domain);
  if (!isBlockableDomain(domain)) return blockRefused("domain.invalid");
  // At or under a personal-mail domain, or above one (`co.uk` holds `yahoo.co.uk`): either blocks a
  // mail provider's every user (WLA21).
  if (
    input.personal.some(
      (personal) =>
        isUnderDomain(domain, personal) || isUnderDomain(personal, domain)
    )
  ) {
    return blockRefused("domain.personal");
  }
  // A public suffix such as `org.uk` holds every organisation registered under it (WLA30).
  if (isPublicSuffix(domain)) return blockRefused("domain.suffix");
  return database.transaction(async (transaction) => {
    const added = await transaction
      .insert(waitlistBlockedDomains)
      .values({ domain, createdAt: new Date(input.now) })
      .onConflictDoNothing()
      .returning({ domain: waitlistBlockedDomains.domain });
    if (added.length === 0) return blockRefused("domain.blocked");
    const holding = await transaction
      .select({
        leadHash: waitlistLeads.leadHash,
        sealedEmail: waitlistLeads.sealedEmail,
        inviteId: waitlistLeads.inviteId,
        inviteLinkHash: waitlistLeads.inviteLinkHash,
      })
      .from(waitlistLeads)
      .where(
        or(
          isNotNull(waitlistLeads.inviteLinkHash),
          isNotNull(waitlistLeads.inviteId)
        )
      )
      .orderBy(asc(waitlistLeads.leadHash))
      .for("update");
    let takenBack = 0;
    /* oxlint-disable eslint/no-await-in-loop -- One lead at a time, in this one transaction. */
    for (const lead of holding) {
      // One whose email will not open under this key cannot be shown outside the domain, so its
      // link or unspent place is taken back too (WLA27).
      const email = emailOrNothing(lead, input.secretEncryptionKey);
      if (email !== undefined && !emailUnderBlocked(email, [domain])) continue;
      await takeBackLead(transaction, lead, {
        by: input.by,
        reason: "A founder blocked the waitlist lead's email domain.",
        now: input.now,
        keyring: input.keyring,
      });
      takenBack += 1;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    await appendAuditEvent(
      transaction,
      {
        type: "waitlist.domain_blocked",
        actor: { kind: "operator", id: input.keyring ? input.by : undefined },
        channel: leadChannel,
        target: { kind: "waitlist_domain", id: domainTarget(domain) },
        reasonCode: "founder_block",
        itemCount: takenBack,
      },
      { keyring: input.keyring, now: () => input.now }
    );
    return { outcome: "blocked", domain, takenBack } as const;
  });
}

/** A founder unblocks an email domain (WLA9): it goes from the list, on the ledger by its hash. */
export async function unblockWaitlistDomain<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly domain: string;
    readonly by: string;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
  }
) {
  const domain = blockedDomainOf(input.domain);
  return database.transaction(async (transaction) => {
    const removed = await transaction
      .delete(waitlistBlockedDomains)
      .where(eq(waitlistBlockedDomains.domain, domain))
      .returning({ domain: waitlistBlockedDomains.domain });
    if (removed.length === 0) return blockRefused("domain.unknown");
    await appendAuditEvent(
      transaction,
      {
        type: "waitlist.domain_unblocked",
        actor: { kind: "operator", id: input.keyring ? input.by : undefined },
        channel: leadChannel,
        target: { kind: "waitlist_domain", id: domainTarget(domain) },
        reasonCode: "founder_unblock",
      },
      { keyring: input.keyring, now: () => input.now }
    );
    return { outcome: "unblocked", domain } as const;
  });
}
