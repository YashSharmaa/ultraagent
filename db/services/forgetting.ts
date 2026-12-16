/**
 * What "forget this" reaches beyond what is remembered: the words of it, wherever they sit where
 * a model could read them again. Our transcript, because a new session is told its last lines, and
 * triage and the next turn read it too, and a reply of ours still held to go, whose words its row
 * keeps a second time to send (SXR14): one that says it is dropped, never sent. Ongoing work and
 * the profile, because those are recalled. A reminder is something they asked for that still has
 * to go out, so it is named to them and left for them to say. The rows of what was made for them,
 * whose bytes the caller reads. Nothing here keeps what was forgotten.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { Column } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import {
  candidatePattern,
  jsonMentionsTerms,
  mentionsTerms,
  withoutTerms,
} from "@core/memory/edits";
import type { OwnIdentifiers } from "@core/memory/edits";
import { user } from "../schema/auth";
import { madeFiles } from "../schema/files";
import {
  channelIdentities,
  conversationMessages,
  conversations,
  conversationTurns,
  deferredWords,
} from "../schema/messaging";
import type { DeferredSend } from "../schema/messaging";
import { scheduledAgentJobs, scheduledAgentRuns } from "../schema/schedules";
import { userProfiles } from "../schema/workspaces";
import { workstreams } from "../schema/workstreams";
import { openedOrNot } from "../sealing/columns";
import type { WorkstreamContent } from "@shared/workstreams/schema";
import type { AuditDatabase } from "./audit/ledger";
import { holdOnEverything } from "./audit/retention";
import { clearChainWordsTheirTextLeft } from "./chains";
import { clearTaskWordsTheirTextLeft } from "./tasks";
import type { MadeFileRow } from "./files";

/** A long number is found however its digits are spaced, as `withoutTerms` matches it. */
const likePattern = candidatePattern;

/** A row can only hold one of these if this finds it. The exact match is ours to do afterwards. */
function mightHold(column: Column, terms: readonly string[]) {
  return or(...terms.map((term) => ilike(column, likePattern(term))));
}

/** How many of their messages a forget reads at a time, since their words are sealed (DAR3). */
const transcriptPage = 500;

/** One message of theirs as a forget reads it, its words opened. */
type TranscriptRow = Pick<
  typeof conversationMessages.$inferSelect,
  "id" | "body" | "cutAt" | "offer" | "deferred" | "claimKey" | "turnKey"
>;

/**
 * Every word in a JSON value, its strings and numbers, never its keys, as `textsIn` in
 * `core/safety/provenance.ts` reads one. A value's JSON text is never what is matched, since a word
 * just after a line break reads `\nGoa` there, which no word boundary finds.
 */
function wordsIn(value: JsonValue): readonly string[] {
  const word = z.union([z.string(), z.number()]).safeParse(value);
  if (word.success) return [String(word.data)];
  if (Array.isArray(value)) return value.flatMap(wordsIn);
  const fields = jsonObjectSchema.safeParse(value);
  return fields.success ? Object.values(fields.data).flatMap(wordsIn) : [];
}

/**
 * Whether a held send says one of these (SXR14): in what it still owes (its bubbles, a question
 * with its options, a link with its words, the buttons with what each says and holds) or in its
 * own words an answer by email carries (EMC16). Every part sealed as words (`deferredWords`) is
 * read, so a part a held send gains is read here the day it is said to be words (SXR5); its times
 * and codes are not. One that does not read as an object is taken to say it, failing closed.
 */
function heldSendSays(deferred: DeferredSend, terms: readonly string[]) {
  const parts = jsonObjectSchema.safeParse(deferred);
  if (!parts.success) return true;
  const words = Object.entries(parts.data)
    .filter(([key]) => deferredWords.includes(key))
    .flatMap(([, part]) => wordsIn(part));
  return mentionsTerms(words.join("\n"), terms);
}

/**
 * Where a held send stands while it can still go: waiting for its time (`deferred`), or in a
 * resend's hand (`sending`, its words kept until it lands). One a drop already ended
 * (`suppressed`, SXR6) can keep its words, which a forget still takes out of it.
 */
const heldStatuses = ["deferred", "sending"] as const;

/**
 * A held send dropped (SXR14), wherever it stands, so it never goes and keeps nothing to go later:
 * a resend that has it in hand asks right before the channel whether it was dropped
 * (`whileSending`), and a provider's wait or a ride finds no row to hold again. One that went
 * meanwhile has gone, and is left as it is. Whether it was dropped.
 */
async function dropHeldSend<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: bigint) {
  const dropped = await database
    .update(conversationMessages)
    .set({ status: "suppressed", deferred: null })
    .where(
      and(
        eq(conversationMessages.id, id),
        isNotNull(conversationMessages.deferred),
        inArray(conversationMessages.status, [...heldStatuses, "suppressed"])
      )
    )
    .returning({ id: conversationMessages.id });
  return dropped.length > 0;
}

/**
 * Under counsel's hold (SXR14): each held send of theirs a forget reaches is closed, never sent,
 * and keeps what it holds, as the record does, as a mail of theirs is closed and kept (SXR9). With
 * words given, each that says one; for a stretch with none, each of the stretch's but the asking
 * turn's own, as its lines stay. One whose words no key we hold opens can never go anyway (DAR13)
 * and stays as it is stored. In one conversation, or in every one of theirs. How many were closed.
 */
export async function closeHeldSends<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly terms: readonly string[];
    /** Where a stretch began; none for a forget of a thing. */
    readonly from?: Date | undefined;
    readonly conversationId?: string | undefined;
    readonly askingTurnKey?: string | undefined;
  }
) {
  const { terms } = input;
  if (terms.length === 0 && input.from === undefined) return 0;
  const rows = await database
    .select({
      id: conversationMessages.id,
      turnKey: conversationMessages.turnKey,
      deferred: openedOrNot(conversationMessages.deferred),
    })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        eq(conversations.userId, input.userId),
        isNotNull(conversationMessages.deferred),
        inArray(conversationMessages.status, [...heldStatuses]),
        input.from === undefined
          ? undefined
          : gte(conversationMessages.createdAt, input.from),
        input.conversationId === undefined
          ? undefined
          : eq(conversationMessages.conversationId, input.conversationId)
      )
    );
  const closing = rows.flatMap(({ id, turnKey, deferred }) => {
    if (deferred === null || !deferred.opened) return [];
    if (terms.length > 0) {
      return heldSendSays(deferred.words, terms) ? [id] : [];
    }
    return turnKey !== null && turnKey === input.askingTurnKey ? [] : [id];
  });
  if (closing.length === 0) return 0;
  const closed = await database
    .update(conversationMessages)
    .set({ status: "suppressed" })
    .where(
      and(
        inArray(conversationMessages.id, closing),
        inArray(conversationMessages.status, [...heldStatuses])
      )
    )
    .returning({ id: conversationMessages.id });
  return closed.length;
}

const profileFields = [
  "firstName",
  "lastName",
  "email",
  "phone",
  "dateOfBirth",
  "addressLine1",
  "addressLine2",
  "city",
  "region",
  "postalCode",
  "countryCode",
] as const;

function present(values: readonly (string | null | undefined)[]) {
  return values.filter(
    (value): value is string => value !== null && value !== undefined
  );
}

/**
 * The person's own identifiers (ON-FORGET-STORES): their profile's email and phone, their account's
 * email, and the number and id each of their channels knows them by. A forget of someone else
 * never takes these out of anything, even where a line about her held one of them.
 */
export async function ownIdentifiersOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly workspaceId: string }
): Promise<OwnIdentifiers> {
  const [profiles, identities, accounts] = await Promise.all([
    database
      .select({ email: userProfiles.email, phone: userProfiles.phone })
      .from(userProfiles)
      .where(eq(userProfiles.workspaceId, input.workspaceId))
      .limit(1),
    database
      .select({
        externalId: channelIdentities.externalId,
        phoneE164: channelIdentities.phoneE164,
      })
      .from(channelIdentities)
      .where(eq(channelIdentities.userId, input.userId)),
    database
      .select({ email: user.email })
      .from(user)
      .where(eq(user.id, input.userId))
      .limit(1),
  ]);
  return {
    emails: present([profiles[0]?.email, accounts[0]?.email]),
    phones: present([
      profiles[0]?.phone,
      ...identities.flatMap(({ externalId, phoneE164 }) => [
        phoneE164,
        /^\+?\d{9,}$/u.test(externalId) ? externalId : undefined,
      ]),
    ]),
    handles: [],
  };
}

export interface WordsForgotten {
  /**
   * Messages that went or lost its words: a held send of ours that says it, dropped so it never
   * goes, among them, once with its row (SXR14).
   */
  readonly messages: number;
  /**
   * Under counsel's hold, the held sends that say it, closed so they never go and kept as the
   * record keeps them (SXR14): counted on `forget.rows`, and on no receipt line, which says nothing
   * of the record went.
   */
  readonly heldClosed: number;
  /** The ongoing work that named it, as it now reads. */
  readonly work: readonly string[];
  readonly profileFields: number;
  /** What is scheduled to go out and names it, for them to say what happens to. */
  readonly reminders: readonly { readonly id: string; readonly says: string }[];
}

function maskedContent(
  content: WorkstreamContent,
  terms: readonly string[]
): WorkstreamContent {
  return {
    ...content,
    title: withoutTerms(content.title, terms),
    objective: withoutTerms(content.objective, terms),
    notes: withoutTerms(content.notes, terms),
    nextStep: withoutTerms(content.nextStep, terms),
    sources: content.sources.map((source) => ({
      ...source,
      reference: withoutTerms(source.reference, terms),
      observation: withoutTerms(source.observation, terms),
    })),
  };
}

export async function forgetWords<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly workspaceId: string;
    readonly terms: readonly string[];
    /** A legal hold keeps what was said, wherever it would otherwise go. */
    readonly keepTranscript: boolean;
    /**
     * Everything about it (B4's topic scope): a message that says it goes whole, not only its
     * words. The asking turn's own messages, which the turn still reads, lose the words instead.
     */
    readonly whole?: { readonly askingTurnKey: string } | undefined;
  }
): Promise<WordsForgotten> {
  const { userId, workspaceId, terms, keepTranscript, whole } = input;
  if (terms.length === 0) {
    return {
      messages: 0,
      heldClosed: 0,
      work: [],
      profileFields: 0,
      reminders: [],
    };
  }
  return database.transaction(async (transaction) => {
    let messages = 0;
    // Under counsel's hold the record stays as it is, and a held send that says it is closed, so
    // it never goes (SXR14).
    const heldClosed = keepTranscript
      ? await closeHeldSends(transaction, { userId, terms })
      : 0;
    if (!keepTranscript) {
      // The words are sealed at rest (DAR3), so no `ILIKE` can find the rows first: every message of
      // theirs is read a page at a time and `mentionsTerms` decides, as it did on what that found. An
      // offer kept on a message holds its picks' names and pages (decision CC1), and is read too,
      // and so are a held send's words, which its row keeps a second time to send them (SXR14).
      const pageAfter = (after: bigint) =>
        transaction
          .select({
            id: conversationMessages.id,
            body: openedOrNot(conversationMessages.body),
            cutAt: openedOrNot(conversationMessages.cutAt),
            offer: openedOrNot(conversationMessages.offer),
            deferred: openedOrNot(conversationMessages.deferred),
            claimKey: conversationMessages.claimKey,
            turnKey: conversationMessages.turnKey,
          })
          .from(conversationMessages)
          .innerJoin(
            conversations,
            eq(conversations.id, conversationMessages.conversationId)
          )
          .where(
            and(
              eq(conversations.userId, userId),
              gt(conversationMessages.id, after)
            )
          )
          .orderBy(asc(conversationMessages.id))
          .limit(transcriptPage);
      const rows: TranscriptRow[] = [];
      // A message of theirs whose words no key we hold opens goes whole (DAR13): nothing can tell
      // whether it says what they named, and one kept would read again if that key came back. A
      // held send among them too, which then never goes (SXR14).
      const unopened: bigint[] = [];
      /* oxlint-disable eslint/no-await-in-loop -- One transaction, so these run one after another. */
      for (let after = 0n; ;) {
        const page = await pageAfter(after);
        for (const each of page) {
          const { body, cutAt, offer, deferred } = each;
          if (
            !body.opened ||
            cutAt?.opened === false ||
            offer?.opened === false ||
            deferred?.opened === false
          ) {
            unopened.push(each.id);
            continue;
          }
          const row: TranscriptRow = {
            id: each.id,
            body: body.words,
            cutAt: cutAt === null ? null : cutAt.words,
            offer: offer === null ? null : offer.words,
            deferred: deferred === null ? null : deferred.words,
            claimKey: each.claimKey,
            turnKey: each.turnKey,
          };
          // Only a row that names one can change below: `withoutTerms` changes what `mentionsTerms`
          // finds, and a held send that says one is dropped. An offer is read as its own words, as
          // the steps below read it, a name after a line break among them (PRG280, PRG305).
          if (
            mentionsTerms(row.body, terms) ||
            (row.cutAt !== null && mentionsTerms(row.cutAt, terms)) ||
            (row.offer !== null &&
              jsonMentionsTerms(JSON.stringify(row.offer), terms)) ||
            (row.deferred !== null && heldSendSays(row.deferred, terms))
          ) {
            rows.push(row);
          }
        }
        const last = page.at(-1);
        if (!last || page.length < transcriptPage) break;
        after = last.id;
      }
      for (let at = 0; at < unopened.length; at += transcriptPage) {
        await transaction
          .delete(conversationMessages)
          .where(
            inArray(
              conversationMessages.id,
              unopened.slice(at, at + transcriptPage)
            )
          );
      }
      messages += unopened.length;
      for (const row of rows) {
        const asking =
          whole !== undefined &&
          (row.claimKey === whole.askingTurnKey ||
            row.turnKey === whole.askingTurnKey);
        // A reply still held to go that says it never goes: it would say it after they were told
        // it is forgotten, in their chat and in an answer by email (SXR14).
        const heldSays =
          row.deferred !== null && heldSendSays(row.deferred, terms);
        if (
          whole !== undefined &&
          !asking &&
          (mentionsTerms(row.body, terms) ||
            (row.cutAt !== null && mentionsTerms(row.cutAt, terms)) ||
            jsonMentionsTerms(JSON.stringify(row.offer), terms) ||
            heldSays)
        ) {
          await transaction
            .delete(conversationMessages)
            .where(eq(conversationMessages.id, row.id));
          messages += 1;
          continue;
        }
        const body = withoutTerms(row.body, terms);
        const cutAt = row.cutAt && withoutTerms(row.cutAt, terms);
        // The offer goes whole with any of it: a yes to an offer missing a word runs nothing.
        // Read as its own words, a name after a line break among them (PRG280).
        const offerHolds = jsonMentionsTerms(JSON.stringify(row.offer), terms);
        const lostWords =
          body !== row.body || cutAt !== row.cutAt || offerHolds;
        if (lostWords) {
          const offer = offerHolds || body !== row.body ? null : row.offer;
          await transaction
            .update(conversationMessages)
            .set({ body, cutAt, offer })
            .where(eq(conversationMessages.id, row.id));
        }
        // Dropped, not sent without the word: a reply missing a word reads as a different answer.
        const dropped = heldSays && (await dropHeldSend(transaction, row.id));
        // One message, however many of its parts lost it.
        if (lostWords || dropped) messages += 1;
      }
      /* oxlint-enable eslint/no-await-in-loop */
    }

    const workRows = await transaction
      .select()
      .from(workstreams)
      .where(
        and(
          eq(workstreams.workspaceId, workspaceId),
          isNotNull(workstreams.content),
          or(
            ...terms.map(
              (term) =>
                sql`${workstreams.content}::text ILIKE ${likePattern(term)}`
            )
          )
        )
      );
    const work: string[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- One transaction, so these run one after another. */
    for (const row of workRows) {
      if (row.content) {
        const content = maskedContent(row.content, terms);
        if (JSON.stringify(content) !== JSON.stringify(row.content)) {
          await transaction
            .update(workstreams)
            .set({
              content,
              revision: row.revision + 1,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(workstreams.workspaceId, row.workspaceId),
                eq(workstreams.scopeKey, row.scopeKey),
                eq(workstreams.id, row.id)
              )
            );
          work.push(content.title);
        }
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */

    const [profile] = await transaction
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.workspaceId, workspaceId))
      .limit(1);
    const held = profile
      ? profileFields.filter((field) => {
          const value = profile[field];
          return value !== null && mentionsTerms(value, terms);
        })
      : [];
    if (held.length > 0) {
      await transaction
        .update(userProfiles)
        .set(Object.fromEntries(held.map((field) => [field, null])))
        .where(eq(userProfiles.workspaceId, workspaceId));
    }

    const jobs = await transaction
      .select({
        id: scheduledAgentJobs.id,
        prompt: scheduledAgentJobs.prompt,
        say: scheduledAgentJobs.say,
      })
      .from(scheduledAgentJobs)
      .where(
        and(
          eq(scheduledAgentJobs.workspaceId, workspaceId),
          or(
            eq(scheduledAgentJobs.status, "active"),
            eq(scheduledAgentJobs.status, "paused")
          )
        )
      );
    const reminders = jobs.flatMap(({ id, prompt, say }) => {
      const says = say ?? prompt;
      return mentionsTerms(`${prompt}\n${say ?? ""}`, terms)
        ? [{ id, says: withoutTerms(says, terms).slice(0, 120) }]
        : [];
    });

    return {
      messages,
      heldClosed,
      work,
      profileFields: held.length,
      reminders,
    };
  });
}

/**
 * What was made for them that could say it, still kept (decision PR12): every page and file, whose
 * words only a read of its bytes can tell, and every picture whose title or name might, since a
 * picture's words are only those. Newest first. The exact match is the caller's.
 */
export async function madeFilesThatMightSay<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly terms: readonly string[];
    readonly now: Date;
  }
) {
  if (input.terms.length === 0) return [];
  return database
    .select({
      id: madeFiles.id,
      market: madeFiles.market,
      kind: madeFiles.kind,
      format: madeFiles.format,
      title: madeFiles.title,
      name: madeFiles.name,
      mediaType: madeFiles.mediaType,
      blobKey: madeFiles.blobKey,
      page: madeFiles.page,
    })
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.userId, input.userId),
        gt(madeFiles.expiresAt, input.now),
        or(
          ne(madeFiles.kind, "image"),
          mightHold(madeFiles.title, input.terms),
          mightHold(madeFiles.name, input.terms)
        )
      )
    )
    .orderBy(desc(madeFiles.createdAt));
}

function factsWithout(
  facts: MadeFileRow["page"],
  terms: readonly string[]
): MadeFileRow["page"] {
  if (facts === null) return null;
  return {
    ...facts,
    madeFor:
      facts.madeFor === undefined
        ? undefined
        : withoutTerms(facts.madeFor, terms),
    sources: facts.sources.filter(
      (source) => !mentionsTerms(`${source.title ?? ""}\n${source.url}`, terms)
    ),
  };
}

/**
 * What "forget X" leaves of a made file's row (decision PR12): its title, its name and a page's
 * facts without it, a source that named it gone whole, so an export or a list of their pages never
 * shows it. With `endAt`, it also stops opening then: every link to it goes, and retention takes
 * the row. The title as it now reads, to name it back by.
 */
export async function forgetInMadeFileRow<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly row: Pick<MadeFileRow, "id" | "title" | "name" | "page">;
    readonly terms: readonly string[];
    readonly endAt?: Date | undefined;
  }
) {
  const { row, terms, endAt } = input;
  const title = withoutTerms(row.title, terms);
  const words = {
    title,
    name: withoutTerms(row.name, terms),
    page: factsWithout(row.page, terms),
  };
  const ending =
    endAt === undefined
      ? words
      : {
          ...words,
          expiresAt: endAt,
          linkExpiresAt: endAt,
          shareTokenHash: null,
          shareExpiresAt: null,
        };
  await database.update(madeFiles).set(ending).where(eq(madeFiles.id, row.id));
  return title;
}

/**
 * A legal hold keeps what was made as it was, as it keeps what was said: nothing in it is
 * rewritten or deleted before its time, and only its links stop, so nobody opens what they asked
 * to forget (decision PR12).
 */
export async function closeMadeFileLinks<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string, now: Date) {
  await database
    .update(madeFiles)
    .set({
      linkExpiresAt: now,
      shareTokenHash: null,
      shareExpiresAt: null,
      // Kept for the hold, and forgotten for everything else: never listed, shared or drawn, except
      // in their own export, where it is marked as held (XA9, finding 322).
      forgottenAt: now,
    })
    .where(eq(madeFiles.id, id));
}

// A stretch of time (B4's time window and conversation scopes) ----------------------------------

/**
 * On a turn's row, written at its recall: how far the person's memory had got when the turn began,
 * as the document's highest line number. Line numbers only rise, so every line numbered above the
 * first mark inside a stretch of time came in during it, from whichever writer.
 */
export const memoryHighTag = "memory_high";

/** Turns looked at for a stretch's first mark. More than a person's turns since it began, by far. */
const turnsLookedAt = 500;

/**
 * How far someone's memory had got when a stretch began: the mark of its first marked turn. Not
 * `complete` where a turn of theirs in the stretch came before any mark was ever written, since
 * what that turn kept cannot be told apart; once marks were being written, a turn without one was
 * a turn with memory off, which keeps nothing.
 */
export async function memoryHighSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly from: Date;
    /** Only this conversation's turns, for "forget this conversation". */
    readonly conversationId?: string | undefined;
  }
) {
  const whose = and(
    eq(conversations.userId, input.userId),
    input.conversationId === undefined
      ? undefined
      : eq(conversationTurns.conversationId, input.conversationId)
  );
  const [inside, before] = await Promise.all([
    database
      .select({ tags: conversationTurns.tags })
      .from(conversationTurns)
      .innerJoin(
        conversations,
        eq(conversations.id, conversationTurns.conversationId)
      )
      .where(and(whose, gte(conversationTurns.createdAt, input.from)))
      .orderBy(asc(conversationTurns.createdAt))
      .limit(turnsLookedAt),
    database
      .select({ turnKey: conversationTurns.turnKey })
      .from(conversationTurns)
      .innerJoin(
        conversations,
        eq(conversations.id, conversationTurns.conversationId)
      )
      .where(
        and(
          whose,
          lt(conversationTurns.createdAt, input.from),
          sql`${conversationTurns.tags} ? ${memoryHighTag}`
        )
      )
      .limit(1),
  ]);
  const first = inside.findIndex(
    (row) => row.tags[memoryHighTag] !== undefined
  );
  const mark = first === -1 ? undefined : inside[first]?.tags[memoryHighTag];
  const high = mark === undefined ? undefined : Number(mark);
  const marking = before.length > 0;
  return {
    high: high !== undefined && Number.isInteger(high) ? high : undefined,
    complete: marking || inside.length === 0 || first === 0,
  };
}

/**
 * The start of the exchange in this conversation that is going on now: the first message after it
 * last went quiet for `gapMs`, or the first message it holds. "Forget this conversation" means what
 * was just talked about, and a chat runs in exchanges, not in sessions that can last for weeks.
 */
export async function exchangeStartOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly now: Date;
    readonly gapMs: number;
  }
) {
  const rows = await database
    .select({ createdAt: conversationMessages.createdAt })
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, input.conversationId))
    .orderBy(desc(conversationMessages.createdAt))
    .limit(2000);
  let start = input.now;
  for (const row of rows) {
    if (start.getTime() - row.createdAt.getTime() >= input.gapMs) break;
    start = row.createdAt;
  }
  return start;
}

/**
 * Every message of theirs and ours since a moment (B4): in one conversation, or in every one of
 * theirs. With terms, only those that say one as a word, a reply still held to go among them by
 * what it would send (SXR14), and one whose words no key we hold opens (DAR13). The asking turn's
 * own messages stay, since the turn still reads them, and so does a message of theirs no turn has
 * taken up yet, which came after the ask; a held send of the asking turn's that says one is
 * dropped, never sent, and its row stays. A legal hold keeps them all (`closeHeldSends` closes
 * what is held). The number gone or dropped.
 */
export async function forgetMessagesSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly from: Date;
    readonly conversationId?: string | undefined;
    readonly terms: readonly string[];
    readonly askingTurnKey: string | undefined;
  }
) {
  const rows = await database
    .select({
      id: conversationMessages.id,
      body: openedOrNot(conversationMessages.body),
      cutAt: openedOrNot(conversationMessages.cutAt),
      deferred: openedOrNot(conversationMessages.deferred),
      claimKey: conversationMessages.claimKey,
      turnKey: conversationMessages.turnKey,
      direction: conversationMessages.direction,
    })
    .from(conversationMessages)
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMessages.conversationId)
    )
    .where(
      and(
        eq(conversations.userId, input.userId),
        gte(conversationMessages.createdAt, input.from),
        input.conversationId === undefined
          ? undefined
          : eq(conversationMessages.conversationId, input.conversationId)
      )
    );
  const asking = (row: (typeof rows)[number]) =>
    input.askingTurnKey !== undefined &&
    (row.claimKey === input.askingTurnKey ||
      row.turnKey === input.askingTurnKey);
  // What a held send would say, where words were given and it can be read (SXR14).
  const heldSays = ({ deferred }: (typeof rows)[number]) =>
    input.terms.length > 0 &&
    deferred !== null &&
    deferred.opened &&
    heldSendSays(deferred.words, input.terms);
  const doomed = rows
    .filter((row) => {
      const waiting = row.direction === "in" && row.claimKey === null;
      if (asking(row) || waiting) return false;
      const { body, cutAt, deferred } = row;
      // Words no key we hold opens go whole, counted (DAR13, SXR9): nothing can tell whether they
      // say what was named, kept they would read again if that key came back, and one such
      // message never stops the rest of the stretch. A held send's too, which then never goes.
      if (
        !body.opened ||
        cutAt?.opened === false ||
        deferred?.opened === false
      ) {
        return true;
      }
      return (
        input.terms.length === 0 ||
        mentionsTerms(body.words, input.terms) ||
        (cutAt !== null && mentionsTerms(cutAt.words, input.terms)) ||
        heldSays(row)
      );
    })
    .map((row) => row.id);
  const droppable = rows.filter((row) => asking(row) && heldSays(row));
  if (doomed.length > 0) {
    await database
      .delete(conversationMessages)
      .where(inArray(conversationMessages.id, doomed));
  }
  let dropped = 0;
  /* oxlint-disable eslint/no-await-in-loop -- The asking turn's own held sends: one or two. */
  for (const row of droppable) {
    if (await dropHeldSend(database, row.id)) dropped += 1;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return doomed.length + dropped;
}

/**
 * What was made for them since a moment, still kept (B4): the rows the caller ends, as "forget X"
 * ends one about it. In one conversation, or in all of theirs. Newest first.
 */
export async function madeFilesMadeSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly from: Date;
    readonly now: Date;
    readonly conversationId?: string | undefined;
  }
) {
  return database
    .select({
      id: madeFiles.id,
      market: madeFiles.market,
      kind: madeFiles.kind,
      format: madeFiles.format,
      title: madeFiles.title,
      name: madeFiles.name,
      mediaType: madeFiles.mediaType,
      blobKey: madeFiles.blobKey,
      page: madeFiles.page,
    })
    .from(madeFiles)
    .where(
      and(
        eq(madeFiles.userId, input.userId),
        gt(madeFiles.expiresAt, input.now),
        gte(madeFiles.createdAt, input.from),
        input.conversationId === undefined
          ? undefined
          : eq(madeFiles.conversationId, input.conversationId)
      )
    )
    .orderBy(desc(madeFiles.createdAt));
}

/** How far back the retention schedule's second pass reads words written (it runs each night). */
const oldForgetSweepDays = 8;

/**
 * The second pass of a forget an older image ran on this schema, during a deploy or a rollback (the
 * convergence cold check on registry 7b, item 4): that forget knew only a chain's plan and their
 * request, and a job's text, so the fields this version keeps by their pieces still held the words
 * it took out. The retention schedule runs this each night, the first night after a deploy or a
 * rollback among them: every chain and job of anyone not under counsel's hold that words went out
 * of in the last days (`words_cut_at`, which the tables stamp whoever writes; a forget writes no
 * words, so `words_at` never moves for one, PRG293) loses each field kept by its pieces that holds a
 * word its own text no longer does. How many fields went.
 */
export async function clearKeptWordsTheirTextLeft<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly now: Date; readonly heldUsers: readonly string[] }
) {
  // A hold on everything keeps every row as it is.
  if (await holdOnEverything(database)) return 0;
  const since = new Date(
    input.now.getTime() - oldForgetSweepDays * 24 * 60 * 60_000
  );
  const chainFields = await clearChainWordsTheirTextLeft(database, {
    since,
    heldUsers: input.heldUsers,
  });
  const taskFields = await clearTaskWordsTheirTextLeft(database, {
    since,
    heldUsers: input.heldUsers,
  });
  return chainFields + taskFields;
}

/**
 * "Forget X" reaching what a routine carries from run to run (the forgetting sweep, research
 * item 3; arXiv 2609.04875's execution state): the state a run kept for the next one to compare
 * against loses the words, and each run's own outcome that says it goes. The routine itself, in their
 * words, is named back and waits for them (`forgetWords`' reminders); what it derived goes now,
 * so its next run cannot act on what was forgotten. Under a legal hold nothing here changes.
 * How many states and outcomes went.
 */
export async function forgetInRoutineState<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly workspaceId: string; readonly terms: readonly string[] }
) {
  const { terms } = input;
  if (terms.length === 0) return { states: 0, outcomes: 0 };
  return database.transaction(async (transaction) => {
    const jobs = await transaction
      .select({ id: scheduledAgentJobs.id, state: scheduledAgentJobs.state })
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.workspaceId, input.workspaceId));
    const stateGoes = jobs.filter(
      (job) => job.state !== null && mentionsTerms(job.state, terms)
    );
    // The state loses the words, as a message does, and keeps the rest it compares against.
    /* oxlint-disable eslint/no-await-in-loop -- One transaction, a few routines. */
    for (const job of stateGoes) {
      await transaction
        .update(scheduledAgentJobs)
        .set({ state: withoutTerms(job.state ?? "", terms) })
        .where(eq(scheduledAgentJobs.id, job.id));
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const jobIds = jobs.map((job) => job.id);
    const runs =
      jobIds.length === 0
        ? []
        : await transaction
            .select({
              id: scheduledAgentRuns.id,
              outcome: scheduledAgentRuns.outcome,
            })
            .from(scheduledAgentRuns)
            .where(
              and(
                inArray(scheduledAgentRuns.jobId, jobIds),
                isNotNull(scheduledAgentRuns.outcome)
              )
            );
    const outcomeGoes = runs.filter((run) =>
      jsonMentionsTerms(JSON.stringify(run.outcome), terms)
    );
    if (outcomeGoes.length > 0) {
      await transaction
        .update(scheduledAgentRuns)
        .set({ outcome: null, updatedAt: new Date() })
        .where(
          inArray(
            scheduledAgentRuns.id,
            outcomeGoes.map((run) => run.id)
          )
        );
    }
    return { states: stateGoes.length, outcomes: outcomeGoes.length };
  });
}
