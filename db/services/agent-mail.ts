/**
 * The agent's own address in the database (decisions AM1 to AM8, AMH1 to AMH9). One address per
 * person, claimed by handle, with the one they changed away from still reaching them for 30 days,
 * a change at most every 30 days, and every address ever given retired for good as a keyed hash; an
 * allow list of their own addresses kept as keyed hashes, and what was filed from what they
 * forwarded. A redelivered webhook files once, and the sweep takes what is past its time.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import {
  handleChangeDays,
  handleRefusal,
  localPartOfHandle,
  numberedHandle,
  oldAddressDays,
  smallestFreeNumber,
} from "@core/agent-mail/handle";
import { mentionsTerms, wordsOfJson } from "@core/memory/edits";
import { subjectHash } from "@shared/identity/subject-hash";
import { jsonObjectSchema, jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { openedOrNot } from "../sealing/columns";
import { lookupHashOf } from "../sealing/lookup";
import {
  agentMailAddresses,
  agentMailMessages,
  agentMailOldAddresses,
  agentMailRetiredAddresses,
  agentMailSenders,
  agentMailSent,
  filedItems,
} from "../schema/agent-mail";
import type { filedKindValues } from "../schema/agent-mail";
import { groupChats } from "../schema/groups";
import {
  channelIdentities,
  conversationMessages,
  conversations,
} from "../schema/messaging";
import type { MessagingDatabase } from "./messaging";

type FiledKind = (typeof filedKindValues)[number];

const dayMs = 24 * 60 * 60 * 1000;

/** A filed item's reference, a string or a number as `facts->>'reference'` read either. */
const referenceSchema = z.object({
  reference: z.union([z.string(), z.number()]),
});

/** A filed item's reference as the database's `facts->>'reference'` gave it, or none. */
function referenceOf(facts: JsonValue) {
  const parsed = referenceSchema.safeParse(facts);
  return parsed.success ? String(parsed.data.reference) : undefined;
}

/**
 * The keyed hash a filed item keeps of its reference, compared without case as
 * `lower(facts->>'reference')` was (DAR4). Null where it has none.
 */
export function referenceHashOf(facts: JsonValue) {
  const reference = referenceOf(facts);
  return reference === undefined
    ? null
    : lookupHashOf("filed_items.reference", reference.toLowerCase());
}

/** A filed item's facts without a reply's words, which go once it is told (C3A3). */
function withoutWords(facts: JsonObject): JsonObject {
  return Object.fromEntries(
    Object.entries(facts).filter(([key]) => key !== "words")
  );
}

export async function addressOfUser<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  const [row] = await database
    .select()
    .from(agentMailAddresses)
    .where(eq(agentMailAddresses.userId, userId))
    .limit(1);
  return row;
}

/**
 * The keyed hash an address given out is retired under (AMH8), as the senders' and recipients'
 * lookups are kept: under the subject key, which the database does not hold.
 */
function retiredKeyOf(localPart: string) {
  return subjectHash("agent-mail-retired-address", localPart);
}

/** On the retired list for good, once given (AMH8). Idempotent. */
async function retire<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, localPart: string) {
  await database
    .insert(agentMailRetiredAddresses)
    .values({ localPartHash: retiredKeyOf(localPart) })
    .onConflictDoNothing();
}

export type AddressClaim =
  /** Theirs now, their first. */
  | { readonly outcome: "made"; readonly localPart: string }
  /** Theirs now in place of `previous`, which still reaches them until `receivesUntil` (AMH3). */
  | {
      readonly outcome: "changed";
      readonly localPart: string;
      readonly previous: string;
      readonly receivesUntil: Date;
    }
  /** Theirs already. */
  | { readonly outcome: "same"; readonly localPart: string }
  /** They changed it in the last 30 days, and may again from `changesFrom` (AMH9). */
  | { readonly outcome: "too_soon"; readonly changesFrom: Date }
  /** Someone holds it, or it was ever given to anyone and is not theirs to take back (AMH8). */
  | { readonly outcome: "taken" };

/**
 * One claim of one local part, for a first address or a change (AMH2, AMH3, AMH8, AMH9). Atomic:
 * under a lock on each local part it touches, taken in one order so two claims never wait on each
 * other, with the unique index behind it; a concurrent claim of the same one finds it taken and
 * goes on to the next. Any address ever given out is retired for good, so a claim of one finds it
 * taken unless it is their own old one still reaching them. A change waits 30 days from the last,
 * keeps the old one reaching them for 30 days, held from anyone else, and holds only that one: an
 * older one still receiving stops.
 */
export async function claimAddress<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly market: string;
    readonly localPart: string;
  }
): Promise<AddressClaim> {
  return database.transaction(async (transaction) => {
    const before = await addressOfUser(transaction, input.userId);
    const locked = [
      ...new Set([input.localPart, before?.localPart, `user:${input.userId}`]),
    ]
      .filter((each) => each !== undefined)
      .toSorted();
    for (const key of locked) {
      /* oxlint-disable-next-line eslint/no-await-in-loop -- Locks are taken one at a time, in order. */
      await transaction.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`agent-mail-address:${key}`}, 0))`
      );
    }
    // Read again under the locks: what this person holds now is what the change moves from.
    const current = await addressOfUser(transaction, input.userId);
    if (current?.localPart === input.localPart) {
      return { outcome: "same", localPart: input.localPart } as const;
    }
    if (current !== undefined && current.localPart !== before?.localPart) {
      // Changed under us by another claim of theirs: its old local part is not locked here.
      return { outcome: "taken" } as const;
    }
    if (current?.handleChangedAt) {
      const changesFrom = new Date(
        current.handleChangedAt.getTime() + handleChangeDays * dayMs
      );
      if (changesFrom.getTime() > Date.now()) {
        return { outcome: "too_soon", changesFrom } as const;
      }
    }
    const [holder] = await transaction
      .select({ userId: agentMailAddresses.userId })
      .from(agentMailAddresses)
      .where(eq(agentMailAddresses.localPart, input.localPart))
      .limit(1);
    if (holder) return { outcome: "taken" } as const;
    // An old address past its day holds nothing any more, and stays retired.
    await transaction
      .delete(agentMailOldAddresses)
      .where(
        and(
          eq(agentMailOldAddresses.localPart, input.localPart),
          lte(agentMailOldAddresses.receivesUntil, sql`now()`)
        )
      );
    const [old] = await transaction
      .select({ userId: agentMailOldAddresses.userId })
      .from(agentMailOldAddresses)
      .where(eq(agentMailOldAddresses.localPart, input.localPart))
      .limit(1);
    if (old && old.userId !== input.userId) {
      return { outcome: "taken" } as const;
    }
    if (!old) {
      // Given to anyone before, and not their own old one still reaching them: never again.
      const [retired] = await transaction
        .select({ hash: agentMailRetiredAddresses.localPartHash })
        .from(agentMailRetiredAddresses)
        .where(
          eq(
            agentMailRetiredAddresses.localPartHash,
            retiredKeyOf(input.localPart)
          )
        )
        .limit(1);
      if (retired) return { outcome: "taken" } as const;
    }
    await retire(transaction, input.localPart);
    if (current === undefined) {
      const [made] = await transaction
        .insert(agentMailAddresses)
        .values({
          userId: input.userId,
          market: input.market,
          localPart: input.localPart,
        })
        .onConflictDoNothing()
        .returning({ localPart: agentMailAddresses.localPart });
      return made
        ? ({ outcome: "made", localPart: made.localPart } as const)
        : ({ outcome: "taken" } as const);
    }
    // One made before the list existed is retired as it is left (AMH8).
    await retire(transaction, current.localPart);
    const receivesUntil = new Date(Date.now() + oldAddressDays * dayMs);
    await transaction
      .update(agentMailAddresses)
      .set({ localPart: input.localPart, handleChangedAt: sql`now()` })
      .where(eq(agentMailAddresses.userId, input.userId));
    // At most one old address at a time (AMH9): any other still receiving stops now.
    await transaction
      .delete(agentMailOldAddresses)
      .where(eq(agentMailOldAddresses.userId, input.userId));
    await transaction
      .insert(agentMailOldAddresses)
      .values({
        localPart: current.localPart,
        userId: input.userId,
        receivesUntil,
      })
      .onConflictDoUpdate({
        target: agentMailOldAddresses.localPart,
        set: { receivesUntil, userId: input.userId },
      });
    return {
      outcome: "changed",
      localPart: input.localPart,
      previous: current.localPart,
      receivesUntil,
    } as const;
  });
}

/**
 * Of these handles, the ones nobody may be given now: held, still receiving for someone, or ever
 * given out (AMH8). A reading, not a claim.
 */
async function handlesNotFree<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, handles: readonly string[]) {
  if (handles.length === 0) return new Set<string>();
  const handleOf = new Map(
    handles.map((handle) => [localPartOfHandle(handle), handle])
  );
  const localParts = [...handleOf.keys()];
  const handleOfKey = new Map(
    localParts.map((local) => [retiredKeyOf(local), handleOf.get(local)])
  );
  const [current, old, retired] = await Promise.all([
    database
      .select({ localPart: agentMailAddresses.localPart })
      .from(agentMailAddresses)
      .where(inArray(agentMailAddresses.localPart, localParts)),
    database
      .select({ localPart: agentMailOldAddresses.localPart })
      .from(agentMailOldAddresses)
      .where(
        and(
          inArray(agentMailOldAddresses.localPart, localParts),
          gt(agentMailOldAddresses.receivesUntil, sql`now()`)
        )
      ),
    database
      .select({ hash: agentMailRetiredAddresses.localPartHash })
      .from(agentMailRetiredAddresses)
      .where(
        inArray(agentMailRetiredAddresses.localPartHash, [
          ...handleOfKey.keys(),
        ])
      ),
  ]);
  return new Set(
    [
      ...[...current, ...old].map((row) => handleOf.get(row.localPart)),
      ...retired.map((row) => handleOfKey.get(row.hash)),
    ].filter((handle) => handle !== undefined)
  );
}

/** How many numbers one look at the database reads, and how many looks before it gives up. */
const numbersPerLook = 50;
const looksAtMost = 20;

/**
 * The handle with the smallest free number on it, `yash2`, then `yash3`, skipping any held, ever
 * given out (AMH8) or that the rules refuse once the number is read with it (AMH7).
 */
async function nextNumbered<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  base: string,
  productName: string
) {
  const taken = new Set<string>();
  for (let look = 0; look < looksAtMost; look += 1) {
    const from = 2 + look * numbersPerLook;
    const handles = Array.from({ length: numbersPerLook }, (_, offset) =>
      numberedHandle(base, from + offset)
    );
    for (const handle of handles) {
      if (handleRefusal(handle, productName) !== undefined) taken.add(handle);
    }
    /* oxlint-disable-next-line eslint/no-await-in-loop -- Each look reads the next numbers only when these are all taken. */
    for (const handle of await handlesNotFree(database, handles)) {
      taken.add(handle);
    }
    const number = smallestFreeNumber(base, taken);
    if (number < from + numbersPerLook) return numberedHandle(base, number);
  }
  throw new Error("No free number for that handle.");
}

/** How many numbers a claim tries when each it tries is taken by a claim at the same moment. */
const numberedTries = 5;

/**
 * Their address, made the first time (AMH1, AMH2, AMH11): `name.preferred`, the forms of their
 * own name the decision model read as theirs for sure (AMH12), in order, then the first of them
 * with the smallest free number, and only where none is sure a word pair, with a number if that
 * pair is taken. Never random characters, never free text, and never one ever given to anyone
 * else (AMH8). One made before is kept as it is (AMH6), and retired if it was made before the
 * list was.
 */
export async function ensureAddress<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly market: string;
    readonly name: {
      readonly preferred: readonly string[];
      readonly base: string | undefined;
    };
    readonly wordPair: () => string;
    /** The product's name, which no numbered handle may read as (AMH7). */
    readonly productName: string;
  }
) {
  const existing = await addressOfUser(database, input.userId);
  if (existing) {
    await retire(database, existing.localPart);
    return existing;
  }
  // Theirs after the claim, or made for them by a claim of theirs at the same moment; undefined
  // when someone else holds it.
  const claim = async (handle: string) => {
    await claimAddress(database, {
      userId: input.userId,
      market: input.market,
      localPart: localPartOfHandle(handle),
    });
    return addressOfUser(database, input.userId);
  };
  const numbered = async (base: string) => {
    for (let tries = 0; tries < numberedTries; tries += 1) {
      /* oxlint-disable-next-line eslint/no-await-in-loop -- Each try counts what the last left taken. */
      const next = await nextNumbered(database, base, input.productName);
      /* oxlint-disable-next-line eslint/no-await-in-loop -- Then claims it, before the next try. */
      const made = await claim(next);
      if (made) return made;
    }
    return undefined;
  };
  for (const handle of input.name.preferred) {
    /* oxlint-disable-next-line eslint/no-await-in-loop -- In order: the first free one is theirs. */
    const made = await claim(handle);
    if (made) return made;
  }
  if (input.name.base !== undefined) {
    const made = await numbered(input.name.base);
    if (made) return made;
  }
  for (let tries = 0; tries < numberedTries; tries += 1) {
    const pair = input.wordPair();
    /* oxlint-disable-next-line eslint/no-await-in-loop -- A pair, then that pair with a number. */
    const made = (await claim(pair)) ?? (await numbered(pair));
    if (made) return made;
  }
  throw new Error("Could not make an address.");
}

/**
 * What a change of handle may pick (AMH2, AMH11), in order: each of `forms` (the forms of their own
 * name already read as theirs) that is free and not the one they hold, and, where the first form
 * is someone else's, it with the smallest free number. Free is never held, still receiving, ever
 * given out (AMH8) or refused by the lists (AMH7). Free here is a reading, not a claim: the one they
 * pick is claimed again, atomically. Nothing else is ever offered, so free text never is.
 */
export async function handlesOnOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly forms: readonly string[];
    /** The local part they hold now, if any. */
    readonly current?: string | undefined;
    readonly productName: string;
  }
): Promise<readonly string[]> {
  const forms = input.forms.filter(
    (handle) => handleRefusal(handle, input.productName) === undefined
  );
  const theirs = (handle: string) =>
    localPartOfHandle(handle) === input.current;
  const notFree = await handlesNotFree(database, forms);
  const free = forms.filter(
    (handle) => !theirs(handle) && !notFree.has(handle)
  );
  const [first] = forms;
  if (first === undefined || theirs(first) || !notFree.has(first)) return free;
  return [...free, await nextNumbered(database, first, input.productName)];
}

/**
 * The address of the person whose chat this is, while they have not been told it (AMH19): who
 * they are and the local part they hold, or undefined where they hold none or were told it.
 */
export async function untoldAddressInConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select({
      userId: agentMailAddresses.userId,
      localPart: agentMailAddresses.localPart,
    })
    .from(conversations)
    .innerJoin(
      agentMailAddresses,
      eq(agentMailAddresses.userId, conversations.userId)
    )
    .where(
      and(
        eq(conversations.id, conversationId),
        isNull(agentMailAddresses.toldAt)
      )
    )
    .limit(1);
  return row;
}

/**
 * Marks their address told (AMH19), on its one proof: words delivered to them that say it. Only
 * the local part those words said, so a change in between marks nothing, and only once: true for
 * the one write that marked it.
 */
export async function markAddressTold<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly localPart: string }
) {
  const marked = await database
    .update(agentMailAddresses)
    .set({ toldAt: sql`now()` })
    .where(
      and(
        eq(agentMailAddresses.userId, input.userId),
        eq(agentMailAddresses.localPart, input.localPart),
        isNull(agentMailAddresses.toldAt)
      )
    )
    .returning({ localPart: agentMailAddresses.localPart });
  return marked.length > 0;
}

/**
 * Whose address this is: the one they hold, or one they changed away from that still reaches
 * them (AMH3). Undefined for one nobody holds.
 */
export async function ownerOfLocalPart<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, localPart: string) {
  const [row] = await database
    .select({
      userId: agentMailAddresses.userId,
      market: agentMailAddresses.market,
      localPart: agentMailAddresses.localPart,
    })
    .from(agentMailAddresses)
    .where(eq(agentMailAddresses.localPart, localPart))
    .limit(1);
  if (row) return row;
  const [old] = await database
    .select({
      userId: agentMailOldAddresses.userId,
      market: agentMailAddresses.market,
    })
    .from(agentMailOldAddresses)
    .innerJoin(
      agentMailAddresses,
      eq(agentMailAddresses.userId, agentMailOldAddresses.userId)
    )
    .where(
      and(
        eq(agentMailOldAddresses.localPart, localPart),
        gt(agentMailOldAddresses.receivesUntil, sql`now()`)
      )
    )
    .limit(1);
  return old ? { ...old, localPart } : undefined;
}

/** Mail turned away is counted against the address, and who sent it is not kept. */
export async function noteTurnedAway<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  await database
    .update(agentMailAddresses)
    .set({
      turnedAway: sql`${agentMailAddresses.turnedAway} + 1`,
      lastTurnedAwayAt: sql`now()`,
    })
    .where(eq(agentMailAddresses.userId, userId));
}

export async function senderIsListed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  userId: string,
  senderHash: string
) {
  const [row] = await database
    .select({ hash: agentMailSenders.senderHash })
    .from(agentMailSenders)
    .where(
      and(
        eq(agentMailSenders.userId, userId),
        eq(agentMailSenders.senderHash, senderHash)
      )
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Whether they said yes, in their own chat, to writing to their agent from this address of theirs
 * (EMC14): only then is a mail they write from it a message from them. An address listed only to
 * forward from, as every one listed before was, is not.
 */
export async function senderWrites<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  userId: string,
  senderHash: string
) {
  const [row] = await database
    .select({ writesAt: agentMailSenders.writesAt })
    .from(agentMailSenders)
    .where(
      and(
        eq(agentMailSenders.userId, userId),
        eq(agentMailSenders.senderHash, senderHash)
      )
    )
    .limit(1);
  return row?.writesAt !== null && row?.writesAt !== undefined;
}

export async function listSenders<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  return database
    .select({
      senderHash: agentMailSenders.senderHash,
      masked: agentMailSenders.masked,
      writesAt: agentMailSenders.writesAt,
    })
    .from(agentMailSenders)
    .where(eq(agentMailSenders.userId, userId))
    .orderBy(agentMailSenders.createdAt);
}

/** At most this many of their own addresses. Nobody forwards from more. */
const maxSenders = 10;

/**
 * One of their own addresses, on their yes in their own chat to what that grants (EMC14): what they
 * forward from it is filed, and what they write from it is a message from them. An address already
 * listed to forward from only is renewed, so it writes too from now on.
 */
export async function addSender<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly senderHash: string;
    readonly masked: string;
  }
) {
  const listed = await listSenders(database, input.userId);
  const held = listed.find((row) => row.senderHash === input.senderHash);
  if (held?.writesAt !== null && held?.writesAt !== undefined) {
    return "already" as const;
  }
  if (held !== undefined) {
    await database
      .update(agentMailSenders)
      .set({ writesAt: sql`now()` })
      .where(
        and(
          eq(agentMailSenders.userId, input.userId),
          eq(agentMailSenders.senderHash, input.senderHash)
        )
      );
    return "renewed" as const;
  }
  if (listed.length >= maxSenders) return "full" as const;
  await database
    .insert(agentMailSenders)
    .values({ ...input, writesAt: sql`now()` })
    .onConflictDoNothing();
  return "added" as const;
}

export async function removeSender<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  userId: string,
  senderHash: string
) {
  const gone = await database
    .delete(agentMailSenders)
    .where(
      and(
        eq(agentMailSenders.userId, userId),
        eq(agentMailSenders.senderHash, senderHash)
      )
    )
    .returning({ hash: agentMailSenders.senderHash });
  return gone.length > 0;
}

/** Filed once per mail. Undefined when this mail was filed already. */
export async function fileItem<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly kind: FiledKind;
    readonly sourceId: string;
    readonly facts: Readonly<Record<string, string | number | boolean>>;
    readonly receivedAt: Date;
    readonly expiresAt: Date;
  }
) {
  const [row] = await database
    .insert(filedItems)
    .values({ ...input, referenceHash: referenceHashOf(input.facts) })
    .onConflictDoNothing()
    .returning({ id: filedItems.id });
  return row;
}

/** Whether this mail was filed already, so a redelivery reads nothing again. */
export async function wasFiled<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  userId: string,
  sourceId: string
) {
  const [row] = await database
    .select({ id: filedItems.id })
    .from(filedItems)
    .where(
      and(eq(filedItems.userId, userId), eq(filedItems.sourceId, sourceId))
    )
    .limit(1);
  return row !== undefined;
}

export async function listFiled<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly kind?: FiledKind | undefined;
    readonly limit: number;
  }
) {
  return database
    .select({
      id: filedItems.id,
      kind: filedItems.kind,
      facts: filedItems.facts,
      receivedAt: filedItems.receivedAt,
      notifiedAt: filedItems.notifiedAt,
      // Whether a line about it is in their chat, sent or on its way, under the reply's key or the
      // old `filed:` one (C3V6). Marked told with none: it was dropped, as after a stop.
      relayed: sql<boolean>`EXISTS (SELECT 1 FROM conversation_messages m WHERE m.idempotency_key IN ('proactive:agent-mail:reply:' || "filed_items"."id"::text, 'proactive:filed:' || "filed_items"."id"::text) AND m.status IN ('sent', 'sending', 'deferred'))`,
    })
    .from(filedItems)
    .where(
      and(
        eq(filedItems.userId, input.userId),
        input.kind ? eq(filedItems.kind, input.kind) : undefined,
        sql`${filedItems.expiresAt} > now()`
      )
    )
    .orderBy(desc(filedItems.receivedAt))
    .limit(input.limit);
}

export async function deleteFiled<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string, id: string) {
  const gone = await database
    .delete(filedItems)
    .where(and(eq(filedItems.userId, userId), eq(filedItems.id, id)))
    .returning({ id: filedItems.id });
  return gone.length > 0;
}

/**
 * "Forget X" in what was filed from their mail (ON-FORGET-STORES): an item whose vendor, sender,
 * places, subject or words name it as a word goes whole, as a money row does. Before this nothing
 * reached these rows but their expiry and "delete everything". The number gone.
 */
export async function forgetInFiledItems<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly terms: readonly string[] }
) {
  if (input.terms.length === 0) return 0;
  const rows = await database
    .select({ id: filedItems.id, facts: openedOrNot(filedItems.facts) })
    .from(filedItems)
    .where(eq(filedItems.userId, input.userId));
  // A filing whose facts no key we hold opens goes too, counted (DAR13, SXR6): nothing can tell
  // whether it names what they asked to forget, and one kept would read again if the key came back.
  const doomed = rows
    .filter(
      ({ facts }) =>
        !facts.opened ||
        mentionsTerms(wordsOfJson(JSON.stringify(facts.words)), input.terms)
    )
    .map((row) => row.id);
  if (doomed.length === 0) return 0;
  await database
    .delete(filedItems)
    .where(
      and(eq(filedItems.userId, input.userId), inArray(filedItems.id, doomed))
    );
  return doomed.length;
}

/** Whether a line telling them of this filing is on record where `where` holds (`listFiled`'s keys). */
function told(where: SQL) {
  return sql`EXISTS (SELECT 1 FROM conversation_messages m WHERE m.idempotency_key IN ('proactive:agent-mail:reply:' || ${filedItems.id}::text, 'proactive:filed:' || ${filedItems.id}::text) AND ${where})`;
}

/**
 * A forget of a stretch in what their own address filed and sent for them (FGT4). Every chat of
 * theirs (no `conversationId`): each item received or filed from `from` on goes whole, and so does
 * the record of each mail sent for them from then on (its subject's words and who it went to), so
 * no reply to it is taken as theirs again. One chat: the items whose line was told in that chat,
 * and, where it is the direct chat items are told in (`toldHere`), those told nowhere yet; mail
 * sent stays, since nothing says which chat asked for it. With `terms`, only what names one of
 * them as a word, as "forget X" reads a filed item. Read before the stretch's messages go, as the
 * told line is one of them. The numbers gone.
 */
export async function forgetFiledSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly from: Date;
    readonly conversationId?: string | undefined;
    readonly toldHere?: boolean | undefined;
    readonly terms?: readonly string[] | undefined;
  }
) {
  const terms = input.terms ?? [];
  const says = (words: string) =>
    terms.length === 0 || mentionsTerms(words, terms);
  const chat =
    input.conversationId === undefined
      ? undefined
      : sql`(${told(sql`m.conversation_id = ${input.conversationId}`)}${
          input.toldHere === true ? sql` OR NOT ${told(sql`TRUE`)}` : sql``
        })`;
  const rows = await database
    .select({ id: filedItems.id, facts: openedOrNot(filedItems.facts) })
    .from(filedItems)
    .where(
      and(
        eq(filedItems.userId, input.userId),
        sql`(${filedItems.receivedAt} >= ${input.from} OR ${filedItems.createdAt} >= ${input.from})`,
        chat
      )
    );
  // Facts or a subject no key we hold opens go too, counted, as a forget takes a message no key
  // opens (DAR13, SXR6): one such row never stops the rest of the stretch.
  const doomed = rows
    .filter(
      ({ facts }) =>
        !facts.opened || says(wordsOfJson(JSON.stringify(facts.words)))
    )
    .map(({ id }) => id);
  if (doomed.length > 0) {
    await database
      .delete(filedItems)
      .where(
        and(eq(filedItems.userId, input.userId), inArray(filedItems.id, doomed))
      );
  }
  const sentRows =
    input.conversationId === undefined
      ? await database
          .select({
            id: agentMailSent.id,
            subject: openedOrNot(agentMailSent.subject),
          })
          .from(agentMailSent)
          .where(
            and(
              eq(agentMailSent.userId, input.userId),
              sql`${agentMailSent.createdAt} >= ${input.from}`
            )
          )
      : [];
  const sent = sentRows
    .filter(({ subject }) => !subject.opened || says(subject.words))
    .map(({ id }) => id);
  if (sent.length > 0) {
    await database
      .delete(agentMailSent)
      .where(
        and(
          eq(agentMailSent.userId, input.userId),
          inArray(agentMailSent.id, sent)
        )
      );
  }
  return { filed: doomed.length, sent: sent.length };
}

/**
 * What filed mail and sent mail have outlived, and an old address past its 30 days (AMH3), which
 * has stopped reaching them. The number of filed items gone.
 */
export async function purgeExpiredFiled<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>) {
  const gone = await database
    .delete(filedItems)
    .where(lte(filedItems.expiresAt, sql`now()`))
    .returning({ id: filedItems.id });
  await database
    .delete(agentMailSent)
    .where(lte(agentMailSent.expiresAt, sql`now()`));
  await database
    .delete(agentMailOldAddresses)
    .where(lte(agentMailOldAddresses.receivesUntil, sql`now()`));
  // A mail's message past its day: the address its answer would have gone to goes with it (EMC5).
  await database
    .delete(agentMailMessages)
    .where(lte(agentMailMessages.expiresAt, sql`now()`));
  return gone.length;
}

/**
 * A mail of theirs taken as a message (EMC1), once: undefined when this mail was taken already, so
 * a redelivery is one message.
 */
export async function keepMailMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly sourceId: string;
    readonly conversationId: string;
    readonly providerEventId: string;
    readonly replyTo: string;
    readonly messageId?: string | undefined;
    readonly references?: readonly string[] | undefined;
    /** What the proved mail is known by, keyed (EMC17): a second row with it is refused. */
    readonly messageKey?: string | undefined;
    readonly subject: string;
    readonly expiresAt: Date;
  }
) {
  const [row] = await database
    .insert(agentMailMessages)
    .values({
      ...input,
      messageId: input.messageId ?? null,
      references: input.references ? [...input.references] : null,
      messageKey: input.messageKey ?? null,
    })
    // A redelivery of the same mail (its vendor id), or the same proved mail sent again (its key).
    .onConflictDoNothing()
    .returning({ id: agentMailMessages.id });
  return row;
}

/**
 * Whether a proved mail of theirs with this key was taken as a message while its row is kept, a
 * day (EMC17): the same mail sent on again, by anyone it went to, is that one message again.
 */
export async function mailMessageKnown<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly known: string }
) {
  const [row] = await database
    .select({ id: agentMailMessages.id })
    .from(agentMailMessages)
    .where(
      and(
        eq(agentMailMessages.userId, input.userId),
        eq(agentMailMessages.messageKey, input.known)
      )
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Whether this mail of theirs was taken as a message already (EMC1), so a redelivery is no new one
 * and is never counted against its own limit (EMC7).
 */
export async function mailMessageKept<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly sourceId: string }
) {
  const [row] = await database
    .select({ id: agentMailMessages.id })
    .from(agentMailMessages)
    .where(
      and(
        eq(agentMailMessages.userId, input.userId),
        eq(agentMailMessages.sourceId, input.sourceId)
      )
    )
    .limit(1);
  return row !== undefined;
}

/** How many mails of theirs were taken as messages since then, for the rate limit (EMC7). */
export async function mailMessagesSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly since: Date }
) {
  const [row] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(agentMailMessages)
    .where(
      and(
        eq(agentMailMessages.userId, input.userId),
        gt(agentMailMessages.createdAt, input.since)
      )
    );
  return row?.count ?? 0;
}

/** A mail's line in their chat: the stored message its event id names (EMC1). */
function lineOfMail() {
  return and(
    eq(conversationMessages.conversationId, agentMailMessages.conversationId),
    eq(conversationMessages.providerEventId, agentMailMessages.providerEventId)
  );
}

/** The `References` a mail's row keeps, as ids, or none. */
const referencesSchema = z.array(z.string()).catch([]);

/**
 * The mail a turn's answer goes back to (EMC5), claimed once: one taken as a message in this
 * conversation since `answerableSince`, not answered and not past its row's day, whose stored line
 * this turn claimed. Claiming forgets the address, the mail's ids and its subject in the same
 * write, so none is kept past the one answer. The row is locked while it is read, so a forget that
 * reaches it at the same moment either waits for this claim or is what this claim reads (SXR11):
 * an answer never goes with a subject or an address a forget had already taken out. The lock is
 * the forget's last step alone: a reply that lands while a forget is still running, before that
 * step, is an answer already on its way, as a chat message sent a moment before a forget is. A
 * reply still held to go when a forget names what it says never lands (SXR14). Undefined when the
 * turn answers no mail, or another answer, or a forget, took it first.
 */
export async function claimMailAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly answerableSince: Date;
  }
) {
  return database.transaction(async (transaction) => {
    const [open] = await transaction
      .select({
        id: agentMailMessages.id,
        replyTo: agentMailMessages.replyTo,
        messageId: agentMailMessages.messageId,
        references: agentMailMessages.references,
        subject: agentMailMessages.subject,
      })
      .from(agentMailMessages)
      .innerJoin(conversationMessages, lineOfMail())
      .where(
        and(
          eq(agentMailMessages.conversationId, input.conversationId),
          isNull(agentMailMessages.answeredAt),
          isNotNull(agentMailMessages.replyTo),
          gt(agentMailMessages.expiresAt, sql`now()`),
          gt(agentMailMessages.createdAt, input.answerableSince),
          eq(conversationMessages.claimKey, input.turnKey)
        )
      )
      .orderBy(asc(agentMailMessages.createdAt))
      .limit(1)
      .for("update", { of: agentMailMessages });
    if (!open) return undefined;
    const [claimed] = await transaction
      .update(agentMailMessages)
      .set({
        answeredAt: sql`now()`,
        replyTo: null,
        messageId: null,
        references: null,
        subject: "",
      })
      .where(
        and(
          eq(agentMailMessages.id, open.id),
          isNull(agentMailMessages.answeredAt)
        )
      )
      .returning({
        id: agentMailMessages.id,
        userId: agentMailMessages.userId,
      });
    if (!claimed || open.replyTo === null) return undefined;
    return {
      /** The mail's own row, so the answer's send is keyed to the one mail it answers. */
      id: claimed.id,
      userId: claimed.userId,
      replyTo: open.replyTo,
      messageId: open.messageId ?? undefined,
      references: referencesSchema.parse(open.references),
      subject: open.subject,
    };
  });
}

/**
 * The mail they wrote to their agent as a forget finds it (SXR9), read before the transcript's own
 * forget runs, since a row goes with its line: each row that still keeps its subject, the address
 * its answer goes back to or the mail's ids, or is still open, with when its line came into their
 * chat (`lineAt`), undefined where no line of it is on record. In one chat, or in every chat.
 */
export async function mailMessagesBeforeForget<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly conversationId?: string | undefined;
  }
) {
  const rows = await database
    .select({
      id: agentMailMessages.id,
      createdAt: agentMailMessages.createdAt,
      lineAt: conversationMessages.createdAt,
    })
    .from(agentMailMessages)
    .leftJoin(conversationMessages, lineOfMail())
    .where(
      and(
        eq(agentMailMessages.userId, input.userId),
        input.conversationId === undefined
          ? undefined
          : eq(agentMailMessages.conversationId, input.conversationId),
        or(
          isNull(agentMailMessages.answeredAt),
          ne(agentMailMessages.subject, ""),
          isNotNull(agentMailMessages.replyTo),
          isNotNull(agentMailMessages.messageId),
          isNotNull(agentMailMessages.references)
        )
      )
    );
  return rows.map(({ id, createdAt, lineAt }) => ({
    id,
    createdAt,
    lineAt: lineAt ?? undefined,
  }));
}

/**
 * A forget's reach into the mail they wrote to their agent (SXR9), after the transcript's own forget
 * has run, from the rows `mailMessagesBeforeForget` read before it. A row goes with its line: one
 * whose line that forget took whole (everything about it, a stretch's, or one no key opens, DAR13)
 * keeps nothing after it, and no answer can come of it; so does one in a stretch with no words
 * given that had no line on record. And it never keeps what they named: with words given, a
 * subject or a mail id that names one is taken out, so the answer, if still due, goes under our own
 * subject or unthreaded (EMC5), and an address it would go back to that names one takes the row
 * whole, since no answer can go there without it. A stretch (`from`) reaches only a row whose line
 * came from its start on, or with no line, one kept from then; with no words given it leaves a row
 * whose line is still on its way into their chat (kept since `noLineYetSince`, or whose line came
 * while this forget ran), since that line comes after the ask, as a message no turn has taken up
 * yet does, and its answer by email goes as its chat's does (SXR15). Under counsel's hold the row
 * keeps what it holds, as the record does, and is closed, so no answer carries what they named.
 * The row itself stays for its day (EMC11), holding ids, a keyed hash and times alone, so the same
 * mail coming again is still the one message it was (EMC7, EMC17), never taken or filed a second
 * time. The number of rows reached.
 */
export async function forgetInMailMessages<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly before: Awaited<ReturnType<typeof mailMessagesBeforeForget>>;
    /** What they named; none for a stretch with no words given. */
    readonly terms: readonly string[];
    /** Where a stretch began; none for a forget of a thing. */
    readonly from?: Date | undefined;
    /**
     * A stretch's: a row kept since then with no line on record may still have its line on the
     * way, after the ask, so a stretch with no words given leaves it (SXR15).
     */
    readonly noLineYetSince?: Date | undefined;
    readonly held: boolean;
  }
) {
  const { from, terms } = input;
  const hadLine = new Map(
    input.before
      .filter(
        ({ createdAt, lineAt }) =>
          from === undefined || (lineAt ?? createdAt) >= from
      )
      .map(({ id, lineAt }) => [id, lineAt !== undefined])
  );
  if (hadLine.size === 0) return 0;
  const says = (text: string | null) =>
    text !== null && terms.length > 0 && mentionsTerms(text, terms);
  return database.transaction(async (transaction) => {
    // Locked as the answer's claim locks it, so no answer reads what this takes out.
    const rows = await transaction
      .select({
        id: agentMailMessages.id,
        subject: agentMailMessages.subject,
        replyTo: agentMailMessages.replyTo,
        messageId: agentMailMessages.messageId,
        references: agentMailMessages.references,
        answeredAt: agentMailMessages.answeredAt,
        createdAt: agentMailMessages.createdAt,
        line: conversationMessages.id,
      })
      .from(agentMailMessages)
      .leftJoin(conversationMessages, lineOfMail())
      .where(
        and(
          eq(agentMailMessages.userId, input.userId),
          inArray(agentMailMessages.id, [...hadLine.keys()])
        )
      )
      // In one order, so two forgets at once (two chats of theirs) never deadlock: the second
      // waits for the first's rows, never the other way round as well.
      .orderBy(asc(agentMailMessages.id))
      .for("update", { of: agentMailMessages });
    let reached = 0;
    /* oxlint-disable eslint/no-await-in-loop -- One transaction, so these run one after another. */
    for (const row of rows) {
      const lined = hadLine.get(row.id) === true;
      // Its line came while this forget ran, or may still come: after the ask (SXR15).
      const lineAfterTheAsk =
        !lined &&
        (row.line !== null ||
          (input.noLineYetSince !== undefined &&
            row.createdAt >= input.noLineYetSince));
      const whole =
        (lined && row.line === null) ||
        (!lined &&
          !lineAfterTheAsk &&
          from !== undefined &&
          terms.length === 0) ||
        says(row.replyTo);
      const subjectSays = says(row.subject);
      const idsSay =
        says(row.messageId) ||
        referencesSchema.parse(row.references).some(says);
      if (!whole && !subjectSays && !idsSay) continue;
      if (input.held) {
        // The record stays as it is, and nothing is answered from it.
        if (row.answeredAt !== null) continue;
        await transaction
          .update(agentMailMessages)
          .set({ answeredAt: sql`now()` })
          .where(eq(agentMailMessages.id, row.id));
        reached += 1;
        continue;
      }
      const keptNothing =
        row.subject === "" &&
        row.replyTo === null &&
        row.messageId === null &&
        row.references === null &&
        row.answeredAt !== null;
      if (whole && keptNothing) continue;
      // Only what names it goes; the row stays open, so an answer still due goes without it.
      const parts: Partial<typeof agentMailMessages.$inferInsert> = {};
      if (subjectSays) parts.subject = "";
      if (idsSay) {
        parts.messageId = null;
        parts.references = null;
      }
      await transaction
        .update(agentMailMessages)
        .set(
          whole
            ? {
                subject: "",
                replyTo: null,
                messageId: null,
                references: null,
                answeredAt: row.answeredAt ?? sql`now()`,
              }
            : parts
        )
        .where(eq(agentMailMessages.id, row.id));
      reached += 1;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return reached;
  });
}

/** One of theirs, by id, while it is kept. */
export async function filedItemOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly id: string }
) {
  const [row] = await database
    .select({
      id: filedItems.id,
      kind: filedItems.kind,
      facts: filedItems.facts,
      receivedAt: filedItems.receivedAt,
    })
    .from(filedItems)
    .where(
      and(
        eq(filedItems.userId, input.userId),
        eq(filedItems.id, input.id),
        sql`${filedItems.expiresAt} > now()`
      )
    )
    .limit(1);
  return row;
}

/**
 * Their other filed items of one kind under one reference, newest first: a booking's later mail,
 * or a bill sent again (decision AM14). A reference is compared without case. The facts are
 * sealed at rest, so the database finds them by the keyed hash kept beside them (DAR4), and by
 * none for a row the pass has not yet sealed; the opened reference decides. One whose facts no
 * key we hold opens cannot be that reference, and is passed over (DAR13).
 */
export async function filedUnderReference<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly kind: FiledKind;
    readonly reference: string;
    readonly except?: string | undefined;
  }
) {
  const wanted = input.reference.toLowerCase();
  const read = await database
    .select({
      id: filedItems.id,
      kind: filedItems.kind,
      facts: openedOrNot(filedItems.facts),
      receivedAt: filedItems.receivedAt,
    })
    .from(filedItems)
    .where(
      and(
        eq(filedItems.userId, input.userId),
        eq(filedItems.kind, input.kind),
        or(
          eq(
            filedItems.referenceHash,
            lookupHashOf("filed_items.reference", wanted)
          ),
          isNull(filedItems.referenceHash)
        ),
        input.except ? ne(filedItems.id, input.except) : undefined,
        sql`${filedItems.expiresAt} > now()`
      )
    )
    .orderBy(desc(filedItems.receivedAt));
  const rows = read.flatMap(({ facts, ...row }) =>
    facts.opened ? [{ ...row, facts: facts.words }] : []
  );
  return rows
    .filter((row) => {
      const facts = jsonValueSchema.safeParse(row.facts);
      return facts.success && referenceOf(facts.data)?.toLowerCase() === wanted;
    })
    .slice(0, 20);
}

/** A mail sent for them, kept so a reply to it can come back to them (decision AM12). */
export async function recordSent<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly tag: string;
    readonly recipients: readonly string[];
    readonly subject: string;
    readonly expiresAt: Date;
  }
) {
  await database
    .insert(agentMailSent)
    .values({ ...input, recipients: [...input.recipients] })
    .onConflictDoNothing();
}

/** The mail a reply address names, while a reply to it is still taken. */
export async function sentWithTag<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly tag: string }
) {
  const [row] = await database
    .select({
      recipients: agentMailSent.recipients,
      subject: agentMailSent.subject,
    })
    .from(agentMailSent)
    .where(
      and(
        eq(agentMailSent.userId, input.userId),
        eq(agentMailSent.tag, input.tag),
        gt(agentMailSent.expiresAt, sql`now()`)
      )
    )
    .limit(1);
  return row;
}

/**
 * Where to tell them something was filed: their own direct chat, the one they wrote in last,
 * and never a group. With it, the key their channel knows them by, for the market's gates.
 */
export async function directChatOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  const [row] = await database
    .select({
      conversationId: conversations.id,
      channel: conversations.channel,
      market: conversations.market,
      externalId: channelIdentities.externalId,
      providerConversationId: conversations.providerConversationId,
      deliveryHint: conversations.deliveryHint,
    })
    .from(conversations)
    .innerJoin(
      channelIdentities,
      and(
        eq(channelIdentities.userId, conversations.userId),
        eq(channelIdentities.channel, conversations.channel)
      )
    )
    .leftJoin(
      groupChats,
      and(
        eq(groupChats.channel, conversations.channel),
        eq(
          groupChats.providerConversationId,
          conversations.providerConversationId
        )
      )
    )
    .where(and(eq(conversations.userId, userId), isNull(groupChats.id)))
    .orderBy(
      desc(
        sql`coalesce(${conversations.lastInboundAt}, ${conversations.createdAt})`
      )
    )
    .limit(1);
  return row;
}

/**
 * The person heard about this one, or never will (a drop). A reply's words are kept only until
 * then (C3A3, ruling R2), so the write that marks it told is the write that lets them go: there is
 * no moment a told reply still holds them. Only a reply has `words`.
 */
export async function markFiledNotified<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: string) {
  // The facts are sealed at rest (DAR3), so the words come out here, under the row's lock. Facts
  // no key we hold opens cannot lose their words alone, so the row goes whole (DAR13): nothing of
  // it could be read again, and a reply's words never outlive this write.
  await database.transaction(async (transaction) => {
    const [row] = await transaction
      .select({ facts: openedOrNot(filedItems.facts) })
      .from(filedItems)
      .where(eq(filedItems.id, id))
      .for("update");
    if (!row) return;
    if (!row.facts.opened) {
      await transaction.delete(filedItems).where(eq(filedItems.id, id));
      return;
    }
    const facts = jsonObjectSchema.safeParse(row.facts.words);
    await transaction
      .update(filedItems)
      .set(
        facts.success
          ? {
              notifiedAt: sql`now()`,
              facts: withoutWords(facts.data),
              referenceHash: referenceHashOf(facts.data),
            }
          : { notifiedAt: sql`now()` }
      )
      .where(eq(filedItems.id, id));
  });
}

/**
 * A reply's words left untold past the sweep's edge (C3A3): the sweep no longer says it, so they
 * have nothing left to wait for. Who wrote and the subject stay, as for any filing. Bounded to
 * replies created before `before` that still hold words, which is what one pass at that edge
 * would have found; a rerun finds none of them again. A reply whose facts no key we hold opens
 * goes whole, since its words could not be taken out alone (DAR13). The number of replies whose
 * words went.
 */
export async function stripUntoldReplyWords<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly before: Date }
) {
  // The facts are sealed at rest (DAR3), so which still hold words is read here, under the rows'
  // locks, and each is written back without them.
  return database.transaction(async (transaction) => {
    const rows = await transaction
      .select({ id: filedItems.id, facts: openedOrNot(filedItems.facts) })
      .from(filedItems)
      .where(
        and(
          eq(filedItems.kind, "reply"),
          isNull(filedItems.notifiedAt),
          lte(filedItems.createdAt, input.before)
        )
      )
      .for("update");
    const lost = rows.flatMap((row) => (row.facts.opened ? [] : [row.id]));
    if (lost.length > 0) {
      await transaction.delete(filedItems).where(inArray(filedItems.id, lost));
    }
    const holding = rows.flatMap((row) => {
      if (!row.facts.opened) return [];
      const facts = jsonObjectSchema.safeParse(row.facts.words);
      return facts.success && Object.hasOwn(facts.data, "words")
        ? [{ id: row.id, facts: facts.data }]
        : [];
    });
    /* oxlint-disable eslint/no-await-in-loop -- One transaction, so these run one after another. */
    for (const row of holding) {
      await transaction
        .update(filedItems)
        .set({
          facts: withoutWords(row.facts),
          referenceHash: referenceHashOf(row.facts),
        })
        .where(eq(filedItems.id, row.id));
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return holding.length + lost.length;
  });
}

/**
 * Filed and not yet told, oldest first: quiet hours or the day's cap held the line back. Past
 * `since` it is not worth saying any more, and the person can still ask for what was filed. One
 * whose facts no key we hold opens can never be told, and comes back apart, in `lost` (DAR13), so
 * it never holds up anyone else's.
 */
export async function listUnnotifiedFiled<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly since: Date; readonly limit: number }
) {
  const rows = await database
    .select({
      id: filedItems.id,
      userId: filedItems.userId,
      kind: filedItems.kind,
      facts: openedOrNot(filedItems.facts),
    })
    .from(filedItems)
    .where(
      and(isNull(filedItems.notifiedAt), gt(filedItems.createdAt, input.since))
    )
    .orderBy(asc(filedItems.createdAt))
    .limit(input.limit);
  return {
    filed: rows.flatMap(({ facts, ...row }) =>
      facts.opened ? [{ ...row, facts: facts.words }] : []
    ),
    lost: rows.flatMap(({ facts, ...row }) =>
      facts.opened ? [] : [{ id: row.id, why: facts.why }]
    ),
  };
}
