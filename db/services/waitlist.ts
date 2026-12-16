/**
 * The waitlist a decline links to. Joining and its row on the ledger stand or fall together,
 * so nobody is on the list with no record of what they agreed to, and no record says they
 * agreed to something that did not stick. Nothing here is reached for a place that keeps no
 * list: the route answers those before it touches a table. Research readings for counsel.
 */
import { createHash, createHmac } from "node:crypto";
import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { betaInvites } from "../schema/beta";
import { channelDoorEvents } from "../schema/messaging";
import { waitlistEntries } from "../schema/waitlist";
import type { AuditKeyring } from "./audit/keys";
import { openDetail, sealDetail } from "./audit/keys";
import { appendAuditEvent } from "./audit/ledger";
import type { AuditDatabase } from "./audit/ledger";

/** Section 13's 12 months without launch. */
export const waitlistKeptDays = 365;
const dayMs = 24 * 60 * 60 * 1000;

/** Under this deployment's encryption secret, on a key used for nothing else. */
function numberKey(secretEncryptionKey: string) {
  return createHmac("sha256", Buffer.from(secretEncryptionKey, "base64"))
    .update("waitlist-number-v1")
    .digest();
}

/** An email they chose to add (CBT8), on a key used for nothing else, as the number's is. */
function emailKey(secretEncryptionKey: string) {
  return createHmac("sha256", Buffer.from(secretEncryptionKey, "base64"))
    .update("waitlist-email-v1")
    .digest();
}

/** What says which words someone agreed to, while the words stay in versioned config. */
export function consentWordingDigest(words: string) {
  return createHash("sha256").update(words).digest("hex").slice(0, 16);
}

/**
 * The chat a place was held from (C3A1, ruling R8), so the notice can go where it was asked for
 * and a stop said there finds the row. Only a hold in a chat gives one.
 */
export interface WaitlistChat {
  readonly channel: "telegram" | "imessage";
  /** What the channel port needs to reach that thread: its conversation id, and any hint. Sealed. */
  readonly address: {
    readonly conversationId: string;
    readonly deliveryHint?: string | undefined;
  };
  /** `subjectHash(channel, senderId)`, the decline's own subject for that chat. */
  readonly chatHash: string;
}

export interface WaitlistJoin {
  readonly numberHash: string;
  /** The number in E.164. Sealed before it is stored, and in no log or ledger row. */
  readonly number: string;
  readonly country: string;
  readonly market: string;
  readonly consentWording: string;
  readonly now: number;
  readonly secretEncryptionKey: string;
  readonly keyring: AuditKeyring | undefined;
  /**
   * Only a hold in a chat gives one. A page join leaves a row's chat as it was, so someone who
   * held a place by chat and later also joined on the page is still told on that chat (R8).
   */
  readonly chat?: WaitlistChat | undefined;
  /**
   * An email they added on the page (CBT8), kept only so the founders can write once a place is
   * given. Left out, a row keeps the email it had, so joining again with the field blank never
   * takes it away; given, it replaces the one kept, since nothing is mailed by itself and the
   * founders confirm an address with the person before they write (CBT20). While the number holds
   * a place none is kept: that place already took the row's email, and this one would never be
   * used.
   */
  readonly email?: string | undefined;
}

/** The chat a held row was kept from, opened again. Only the notice reads it. */
export function openWaitlistAddress(
  row: { readonly numberHash: string; readonly sealedAddress: string },
  secretEncryptionKey: string
) {
  return addressSchema.parse(
    JSON.parse(
      openDetail(
        numberKey(secretEncryptionKey),
        `${row.numberHash}:address`,
        row.sealedAddress
      )
    )
  );
}

const addressSchema = z.strictObject({
  conversationId: z.string().min(1),
  deliveryHint: z.string().min(1).optional(),
});

/** What a hold in a chat adds to its row, the address sealed like the number and bound to it. */
function chatColumns(join: WaitlistJoin, chat: WaitlistChat) {
  return {
    channel: chat.channel,
    sealedAddress: sealDetail(
      numberKey(join.secretEncryptionKey),
      `${join.numberHash}:address`,
      JSON.stringify(addressSchema.parse(chat.address))
    ),
    chatHash: chat.chatHash,
  };
}

/**
 * Joining again renews the consent and its 12 months, on the words they have just agreed to.
 * With no ledger key this refuses, as anything else that has to name a person on it does.
 */
export async function joinWaitlist<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, join: WaitlistJoin) {
  const values = {
    sealedNumber: sealDetail(
      numberKey(join.secretEncryptionKey),
      join.numberHash,
      join.number
    ),
    country: join.country,
    market: join.market,
    consentWording: join.consentWording,
    consentedAt: new Date(join.now),
    expiresAt: new Date(join.now + waitlistKeptDays * dayMs),
  };
  // A page join's write names no chat column, so the row keeps the chat a hold gave it (R8).
  const withChat =
    join.chat === undefined
      ? values
      : { ...values, ...chatColumns(join, join.chat) };
  await database.transaction(async (transaction) => {
    // While the number holds a place (open or spent), `acceptFromWaitlist` has already taken the
    // row's email, so one this join brings would never be used: none is kept (CBT20).
    const [placed] =
      join.email === undefined
        ? []
        : await transaction
            .select({ id: betaInvites.id })
            .from(betaInvites)
            .where(
              and(
                eq(betaInvites.numberHash, join.numberHash),
                isNull(betaInvites.revokedAt),
                or(
                  isNotNull(betaInvites.acceptedAt),
                  gt(betaInvites.expiresAt, new Date(join.now))
                )
              )
            )
            .limit(1);
    const set =
      join.email === undefined || placed !== undefined
        ? withChat
        : {
            ...withChat,
            sealedEmail: sealDetail(
              emailKey(join.secretEncryptionKey),
              `${join.numberHash}:email`,
              join.email
            ),
          };
    // The address is bound when the entry is made (OBR5): a join again renews the consent and its
    // chat, and never adds or replaces an address, since neither form proves the number is theirs.
    await transaction
      .insert(waitlistEntries)
      .values({ numberHash: join.numberHash, ...set })
      .onConflictDoUpdate({
        target: waitlistEntries.numberHash,
        set: withChat,
      });
    const fields = {
      actor: { kind: "user" as const },
      subject: join.numberHash,
      market: join.market,
      channel: join.chat?.channel ?? "waitlist_page",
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
      { ...fields, type: "gate.waitlist_joined" },
      options
    );
  });
}

/**
 * Taking a number back off. Whether it was on the list changes nothing a caller can see, and
 * the ledger keeps that consent ended, which is the record a dispute would ask for.
 */
export async function leaveWaitlist<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  leave: {
    /** Every form the number may have been kept under: the canonical one first. */
    readonly numberHashes: readonly string[];
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
  }
) {
  const hashes = [...new Set(leave.numberHashes)];
  if (hashes.length === 0) return;
  await database.transaction(async (transaction) => {
    const removed = await transaction
      .delete(waitlistEntries)
      .where(inArray(waitlistEntries.numberHash, hashes))
      .returning({
        market: waitlistEntries.market,
        numberHash: waitlistEntries.numberHash,
      });
    /* oxlint-disable eslint/no-await-in-loop -- One chain, in order. */
    for (const row of removed) {
      await appendAuditEvent(
        transaction,
        {
          type: "consent.revoked",
          actor: { kind: "user" },
          subject: row.numberHash,
          market: row.market,
          channel: "waitlist_page",
        },
        { keyring: leave.keyring, now: () => leave.now }
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
  });
}

/**
 * "stop", said in the chat a place was held from (C3A1, the founders' answer F13): that place goes
 * at once, found by the chat itself (a Telegram stop carries no number) or by the number's forms
 * where the chat's sender is the number (iMessage). One transaction, and the ledger keeps that the
 * consent ended, on that chat's channel, as `leaveWaitlist` does for the page. The message that
 * asked is marked answered in the same transaction (R14, C3V23): a key, a delete or that mark failing
 * keeps the place and the message unanswered, so the provider's retry of it does the stop again
 * and never finds the place gone with nothing said. The markets of the rows that went (none, and
 * nothing was on the list for this chat), and whether this delivery of the message was the first.
 */
export async function leaveWaitlistByChat<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  leave: {
    readonly chatHash: string;
    /** The page's forms of the number, where the chat's sender is one. May be empty. */
    readonly numberHashes: readonly string[];
    readonly channel: WaitlistChat["channel"];
    readonly now: number;
    /**
     * Read only once a row went (C3V1): a stop from anyone with no place, the common case, needs
     * no key and must never fail for want of one.
     */
    readonly keyring: () => AuditKeyring | undefined;
    /** The message that said stop, as the door claims it (`claimDoorEvent`). */
    readonly event?: { readonly channel: string; readonly eventId: string };
  }
) {
  const hashes = [...new Set(leave.numberHashes)];
  const { event } = leave;
  return database.transaction(async (transaction) => {
    const removed = await transaction
      .delete(waitlistEntries)
      .where(
        or(
          eq(waitlistEntries.chatHash, leave.chatHash),
          hashes.length > 0
            ? inArray(waitlistEntries.numberHash, hashes)
            : undefined
        )
      )
      .returning({
        market: waitlistEntries.market,
        numberHash: waitlistEntries.numberHash,
      });
    const keyring = removed.length > 0 ? leave.keyring() : undefined;
    /* oxlint-disable eslint/no-await-in-loop -- One chain, in order. */
    for (const row of removed) {
      await appendAuditEvent(
        transaction,
        {
          type: "consent.revoked",
          actor: { kind: "user" },
          subject: row.numberHash,
          market: row.market,
          channel: leave.channel,
        },
        { keyring, now: () => leave.now }
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const first =
      removed.length === 0 || event === undefined
        ? true
        : (
            await transaction
              .insert(channelDoorEvents)
              .values({ channel: event.channel, eventId: event.eventId })
              .onConflictDoNothing()
              .returning({ eventId: channelDoorEvents.eventId })
          ).length > 0;
    return { markets: removed.map((row) => row.market), first };
  });
}

/**
 * A market's list as the notice command reads it (C3A2). Only a row held from a chat can be told;
 * a row with no `channel` (a page join, or a chat hold from before migration 0073) is counted as
 * having no way to reach it yet, and nothing here sends to it or deletes it.
 */
export async function waitlistForNotice<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, market: string) {
  return database
    .select({
      numberHash: waitlistEntries.numberHash,
      channel: waitlistEntries.channel,
      sealedAddress: waitlistEntries.sealedAddress,
      noticeClaimedAt: waitlistEntries.noticeClaimedAt,
    })
    .from(waitlistEntries)
    .where(eq(waitlistEntries.market, market));
}

/**
 * The notice takes a row before its ledger row and its send (C3A2): only one run can, and a row
 * already taken is never sent to again. Only a row held from a chat, in that market, can be taken.
 * Whether this run took it.
 */
export async function claimWaitlistNotice<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  claim: {
    readonly numberHash: string;
    readonly market: string;
    readonly now: number;
  }
) {
  const taken = await database
    .update(waitlistEntries)
    .set({ noticeClaimedAt: new Date(claim.now) })
    .where(
      and(
        eq(waitlistEntries.numberHash, claim.numberHash),
        eq(waitlistEntries.market, claim.market),
        isNull(waitlistEntries.noticeClaimedAt),
        sql`${waitlistEntries.channel} IS NOT NULL`
      )
    )
    .returning({ numberHash: waitlistEntries.numberHash });
  return taken.length === 1;
}

/**
 * A claim let go, for a notice that provably never went (C3V11): the market's own kill switch held
 * it, or the ledger refused its row before it. The place is kept for a later run, as placeHeld
 * promised. Never for a notice that may have gone: that row goes, and is not tried again (R3).
 */
export async function releaseWaitlistClaim<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, numberHash: string) {
  await database
    .update(waitlistEntries)
    .set({ noticeClaimedAt: null })
    .where(eq(waitlistEntries.numberHash, numberHash));
}

/** A row whose notice was taken goes, sent or not: it is never sent to again. */
export async function deleteClaimedWaitlistRow<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, numberHash: string) {
  const gone = await database
    .delete(waitlistEntries)
    .where(
      and(
        eq(waitlistEntries.numberHash, numberHash),
        sql`${waitlistEntries.noticeClaimedAt} IS NOT NULL`
      )
    )
    .returning({ numberHash: waitlistEntries.numberHash });
  return gone.length === 1;
}

/** The number a row was kept under, opened again. Nothing sends to it: no path texts a number. */
export function openWaitlistNumber(
  row: { readonly numberHash: string; readonly sealedNumber: string },
  secretEncryptionKey: string
) {
  return openDetail(
    numberKey(secretEncryptionKey),
    row.numberHash,
    row.sealedNumber
  );
}

/**
 * What the sweep clears: anything past its 12 months, and everything for a place that keeps no
 * list any more, because a market that goes on hold should not leave numbers behind it.
 */
export async function purgeWaitlist<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly closedMarkets: readonly string[]; readonly now: number }
) {
  const removed = await database
    .delete(waitlistEntries)
    .where(
      or(
        lt(waitlistEntries.expiresAt, new Date(input.now)),
        input.closedMarkets.length > 0
          ? inArray(waitlistEntries.market, [...input.closedMarkets])
          : undefined
      )
    )
    .returning({ numberHash: waitlistEntries.numberHash });
  return removed.length;
}

/** A waitlist entry's short reference (CBT7): `w-` and the first hex of its keyed hash. */
export function waitlistRef(numberHash: string, length: number) {
  return `w-${numberHash.slice(0, length)}`;
}

/**
 * The list as the founders choose from it (`pnpm ctl beta waitlist`, CBT7): each entry's keyed
 * hash, market, the day it joined, whether it has an email and a held chat. Its number stays
 * sealed; only `openWaitlistEntry` opens one, for one entry, on the ledger.
 */
export async function listWaitlist<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, market?: string) {
  const rows = await database
    .select({
      numberHash: waitlistEntries.numberHash,
      sealedNumber: waitlistEntries.sealedNumber,
      market: waitlistEntries.market,
      country: waitlistEntries.country,
      consentedAt: waitlistEntries.consentedAt,
      sealedEmail: waitlistEntries.sealedEmail,
      channel: waitlistEntries.channel,
    })
    .from(waitlistEntries)
    .where(
      market === undefined ? undefined : eq(waitlistEntries.market, market)
    )
    .orderBy(waitlistEntries.consentedAt);
  return rows.map((row) => ({
    numberHash: row.numberHash,
    sealedNumber: row.sealedNumber,
    market: row.market,
    country: row.country,
    joinedAt: row.consentedAt,
    hasEmail: row.sealedEmail !== null,
    heldChat: row.channel !== null,
    sealedEmail: row.sealedEmail,
  }));
}

/**
 * The email a row was kept with, opened again, for `beta accept` to print once to the founders
 * (CBT20), from the sealed value the accept took off the row. Undefined: none.
 */
export function openWaitlistEmail(
  row: { readonly numberHash: string; readonly sealedEmail: string | null },
  secretEncryptionKey: string
) {
  return row.sealedEmail === null
    ? undefined
    : openDetail(
        emailKey(secretEncryptionKey),
        `${row.numberHash}:email`,
        row.sealedEmail
      );
}

/**
 * One entry's number shown to a founder to reach out (CBT7): the ledger row first, in the same
 * transaction as the read, so no number is shown with no record that it was. No subject: the row
 * says a founder saw an entry, never whose.
 */
export async function revealWaitlistEntry<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly numberHash: string;
    readonly by: string;
    readonly now: number;
    readonly keyring: AuditKeyring | undefined;
  }
) {
  return database.transaction(async (transaction) => {
    const [row] = await transaction
      .select()
      .from(waitlistEntries)
      .where(eq(waitlistEntries.numberHash, input.numberHash))
      .limit(1);
    if (!row) return undefined;
    await appendAuditEvent(
      transaction,
      {
        type: "waitlist.entry_revealed",
        actor: { kind: "operator", id: input.keyring ? input.by : undefined },
        market: row.market,
        reasonCode: "founder_outreach",
      },
      { keyring: input.keyring, now: () => input.now }
    );
    return row;
  });
}
