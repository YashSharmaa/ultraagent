/**
 * Offers as rows (decisions CC1 and ER6): what we said we could do next, from any source, so a yes,
 * a number, a button or a reaction takes it up in code. The offer a person may be answering is read
 * three ways: the one on the message they swiped to reply to or tapped; the one on the last thing we
 * said, while nothing of theirs has been answered since (a job's picture or status line, the
 * answer said again as a voice note, and a thank-you that got only a reaction, leave it where it
 * was); or one a watch, help or a job's ending made that still stands, when what we said last asked
 * nothing of its own.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { answeredLate, offerStandsMs, shortOfferId } from "@core/errands/model";
import type { OfferDraft, OfferView } from "@core/errands/model";
import { toolNameOf } from "@core/turn/stored-forms";
import { mentionsTerms, wordsOfJson } from "@core/memory/edits";
import { conversationMessages, conversationTurns } from "../schema/messaging";
import { offers } from "../schema/errands";
import { backgroundTasks } from "../schema/tasks";
import { inboundRefsFrom, linksOf } from "./errands";
import { quietPrefix, steeredBurstOf } from "./messaging";
import type { MessagingDatabase } from "./messaging";

export type OfferRow = typeof offers.$inferSelect;

/** How far back to look: an offer under more than this many messages is not the last thing said. */
const lookBack = 12;

/** A message of a job's own, its picture or a status line, which says nothing new to answer. */
const jobsOwn = /^task:[^:]+:(?:picture|status):/u;

/** The row as the rest of the system reads an offer. */
export function offerViewOf(row: OfferRow): OfferView {
  return {
    id: row.id,
    source: row.source,
    action: row.action,
    label: row.label,
    line: row.line,
    tool: row.tool ?? undefined,
    slots: row.slots,
    picks: row.picks,
    pick: row.pick ?? undefined,
    errandId: row.errandId ?? undefined,
    state: row.state,
    expiresAt: row.expiresAt.getTime(),
    createdAt: row.createdAt.getTime(),
  };
}

/**
 * An offer, as a row. A model's own (`turnKey`) is open as soon as its reply is on the record; one
 * that rides on a message we send is keyed to that message (`messageKey`).
 */
export async function keepOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: OfferDraft & {
    readonly conversationId: string;
    readonly userId: string;
    readonly market: string;
    readonly channel: string;
    readonly turnKey?: string | undefined;
    readonly messageKey?: string | undefined;
    readonly now: number;
  }
) {
  const [row] = await database
    .insert(offers)
    .values({
      conversationId: input.conversationId,
      userId: input.userId,
      market: input.market,
      channel: input.channel,
      errandId: input.errandId,
      source: input.source,
      action: input.action,
      label:
        input.label.replaceAll(/\s+/gu, " ").trim().slice(0, 120) || "that",
      line: input.line.trim().slice(0, 600),
      tool: input.tool,
      slots: input.slots ?? {},
      picks: input.picks ?? [],
      pick: input.pick,
      turnKey: input.turnKey,
      messageKey: input.messageKey,
      createdAt: new Date(input.now),
      expiresAt: new Date(input.now + (input.standsMs ?? offerStandsMs)),
    })
    .returning();
  if (!row) throw new Error("An offer was not written.");
  return row;
}

/**
 * An offer still open and inside its time; or, where the reader takes a yes however late, open with
 * an action whose yes is answered after its time (`answeredLate`, IMO12).
 */
function stands(row: OfferRow, now: number, late = false) {
  return (
    row.state === "open" &&
    (row.expiresAt.getTime() > now || (late && answeredLate.has(row.action)))
  );
}

/**
 * The answer said again as a voice note (`<turn>:voice`, VR1), or the line before a first one where
 * the channel cannot caption it (`voice:first`, VR3), as `agent/lib/messaging/voice-reply.ts` keys
 * them: neither says anything new to answer, so an offer the reply carried is still the last thing
 * said under them.
 */
function spokenCopy(row: {
  readonly idempotencyKey: string | null;
  readonly turnKey: string | null;
}) {
  return (
    row.idempotencyKey === "voice:first" ||
    (row.turnKey !== null && row.idempotencyKey === `${row.turnKey}:voice`)
  );
}

/**
 * Whether a tap or a swipe on an offer's own message still names it (QCN63): open and inside its
 * time, or past it for an action whose yes is answered late (`answeredLate`, IMO12); and the question
 * of whom to count while a button of ours stands (`offerStandsMs`), past its own few minutes, which
 * keep only a typed reply from being read as its answer much later (QCN59). A tap or a swipe names
 * that question and that choice by itself, whenever it comes.
 */
export function namedOfferStands(
  row: Pick<
    OfferRow,
    "state" | "expiresAt" | "createdAt" | "action" | "tool" | "slots"
  >,
  now: number
) {
  return (
    row.state === "open" &&
    (row.expiresAt.getTime() > now ||
      answeredLate.has(row.action) ||
      (isQuietScopeOffer(row) && row.createdAt.getTime() + offerStandsMs > now))
  );
}

/** The same, in SQL, for the question of whom to count: open while a button of ours stands. */
const quietNamedInTime = (now: number) =>
  and(
    eq(offers.state, "open"),
    sql`${offers.slots} ->> 'scope' = 'quiet'`,
    gt(offers.createdAt, new Date(now - offerStandsMs))
  );

/** An offer a yes took, still inside its time. */
function takenInTime(row: OfferRow, now: number) {
  return row.state === "taken" && row.expiresAt.getTime() > now;
}

/**
 * The tool an offer the store kept names, by the offer's own id, in the one form a tool's name takes
 * (`toolNameOf`): a read of the store for the trusted slot of `note/offer.tool*` (the registry
 * release's fix, decision PRG214), so whatever the id, nothing but a tool's name as the row holds it
 * comes out, never a word of code's own. Undefined for an offer that names none, or no offer.
 */
export async function offeredToolOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, offerId: string) {
  const [row] = await database
    .select({ tool: offers.tool })
    .from(offers)
    .where(eq(offers.id, offerId))
    .limit(1);
  return row === undefined ? undefined : toolNameOf(row);
}

/** The newest messages either way before the first one being answered now, newest first. */
function saidBefore<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly beforeId: bigint }
) {
  return database
    .select({
      direction: conversationMessages.direction,
      status: conversationMessages.status,
      idempotencyKey: conversationMessages.idempotencyKey,
      turnKey: conversationMessages.turnKey,
      claimKey: conversationMessages.claimKey,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        lt(conversationMessages.id, input.beforeId)
      )
    )
    .orderBy(desc(conversationMessages.id))
    .limit(lookBack);
}

/**
 * The offer on the last thing we said, read back over the conversation from just before the
 * messages being answered now (CC1's rule): open only while it is still the last thing we said.
 * With `alsoTaken`, one a yes of this same turn already took is read back too, still in its time.
 */
export async function openOfferBefore<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    /** The first message being answered now. The offer is before it. */
    readonly beforeId: bigint;
    readonly now: number;
    /** With "whenever", one taken is read back past its time too (QCN58). */
    readonly alsoTaken?: boolean | "whenever" | undefined;
    /**
     * A yes is being read, which takes up an offer `answeredLate` names past its time (IMO12).
     * Left out, an offer stands only inside its time, as it does for whatever asks whether one is
     * open in the chat.
     */
    readonly late?: boolean | undefined;
    /**
     * Their own messages between it and now leave it where it was: it is the last thing WE said
     * (the question of whom to count, QCN67, whose tap sits between it and a typed "1" a second
     * later). Left out, anything of theirs since ends it, as CC1 reads every other offer.
     */
    readonly throughTheirs?: boolean | undefined;
  }
): Promise<OfferRow | undefined> {
  const rows = await saidBefore(database, input);
  const keys = rows.flatMap(({ direction, idempotencyKey }) =>
    direction === "out" && idempotencyKey ? [idempotencyKey] : []
  );
  const turns = rows.flatMap(({ direction, turnKey }) =>
    direction === "out" && turnKey ? [turnKey] : []
  );
  if (keys.length === 0 && turns.length === 0) return undefined;
  const offered = await database
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.conversationId, input.conversationId),
        or(
          keys.length > 0 ? inArray(offers.messageKey, keys) : undefined,
          turns.length > 0
            ? and(isNull(offers.messageKey), inArray(offers.turnKey, turns))
            : undefined
        )
      )
    )
    .orderBy(desc(offers.createdAt));
  for (const row of rows) {
    if (row.direction === "in") {
      // Something of theirs that got only a reaction or nothing leaves the offer where it was.
      if (row.claimKey?.startsWith(quietPrefix) === true) continue;
      if (input.throughTheirs === true) continue;
      return undefined;
    }
    if (row.status === "failed" || row.status === "suppressed") continue;
    const offer = offered.find(
      (candidate) =>
        (candidate.messageKey !== null &&
          candidate.messageKey === row.idempotencyKey) ||
        (candidate.messageKey === null &&
          candidate.turnKey !== null &&
          candidate.turnKey === row.turnKey)
    );
    if (offer) {
      return stands(offer, input.now, input.late) ||
        (input.alsoTaken === true && takenInTime(offer, input.now)) ||
        (input.alsoTaken === "whenever" && offer.state === "taken")
        ? offer
        : undefined;
    }
    if (row.idempotencyKey !== null && jobsOwn.test(row.idempotencyKey)) {
      continue;
    }
    if (spokenCopy(row)) continue;
    return undefined;
  }
  return undefined;
}

/**
 * Whether the message that carried `messageKey` is still the last thing we said before the messages
 * being answered now (SAF30, F1): read back as `openOfferBefore` reads, so a job's own picture or
 * status line, a voice copy, a send that failed and a message of theirs that got only a reaction
 * leave it last, and anything else of ours since, or anything of theirs we answered, does not.
 */
export async function lastSaidCarries<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    /** The first message being answered now. */
    readonly beforeId: bigint;
    readonly messageKey: string;
  }
): Promise<boolean> {
  const rows = await saidBefore(database, input);
  for (const row of rows) {
    if (row.direction === "in") {
      if (row.claimKey?.startsWith(quietPrefix) === true) continue;
      return false;
    }
    if (row.status === "failed" || row.status === "suppressed") continue;
    if (row.idempotencyKey === input.messageKey) return true;
    if (row.idempotencyKey !== null && jobsOwn.test(row.idempotencyKey)) {
      continue;
    }
    if (spokenCopy(row)) continue;
    return false;
  }
  return false;
}

/** The offer a message carries, by its key in the transcript or the turn that said it. */
export async function offerOnMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly messageKey: string | null;
    readonly turnKey?: string | null | undefined;
    readonly now: number;
  }
) {
  const rows = await database
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.conversationId, input.conversationId),
        or(
          input.messageKey === null
            ? undefined
            : eq(offers.messageKey, input.messageKey),
          input.turnKey === null || input.turnKey === undefined
            ? undefined
            : and(isNull(offers.messageKey), eq(offers.turnKey, input.turnKey))
        )
      )
    )
    .orderBy(desc(offers.createdAt))
    .limit(1);
  const [row] = rows;
  // A tap, a swipe or a reaction on the question of whom to count names it while a button of ours
  // stands, past its own few minutes, as the offer readers then read it (QCN63), and one a yes or a
  // choice already took, however late, so the start reads it as a second answer that starts
  // nothing and never puts the question again (QCN58): the door links it (QCN65).
  return row &&
    (stands(row, input.now) ||
      (isQuietScopeOffer(row) &&
        (namedOfferStands(row, input.now) || row.state === "taken")))
    ? row
    : undefined;
}

/** Offers a watch, help or a job's ending made that still stand, newest first. */
export async function standingOffers<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly now: number;
    readonly sources?: readonly OfferRow["source"][] | undefined;
  }
) {
  return database
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.conversationId, input.conversationId),
        eq(offers.state, "open"),
        gt(offers.expiresAt, new Date(input.now)),
        input.sources === undefined
          ? undefined
          : inArray(offers.source, [...input.sources])
      )
    )
    .orderBy(desc(offers.createdAt))
    .limit(5);
}

export async function readOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, offerId: string) {
  const [row] = await database
    .select()
    .from(offers)
    .where(eq(offers.id, offerId))
    .limit(1);
  return row;
}

/** A comparison's plan put to them (SXSY2-10): one `start_task` offer of ours its slots mark so. */
export function isPlanOffer(
  row: Pick<OfferRow, "action" | "tool" | "slots">
): boolean {
  return (
    row.action === "tool" &&
    row.tool === "start_task" &&
    row.slots.scope === "plan"
  );
}

/**
 * Whether a plan put to them in this conversation still keeps a second one away (decisions SXSY2-10
 * and SXSY2-15): one put within `withinMs`, whatever came of it; one still open in its time, which
 * their Start, an answer or a change may yet take up, however long ago it went (an offer stands
 * 12 hours, and a Start an hour on met the same plan and question again where this was 30 minutes
 * only); or one answered within `withinMs`, as a Start that took it is. So their answer, a Start or
 * a change never meets a second plan.
 */
export async function planPutLately<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly now: number;
    readonly withinMs: number;
  }
) {
  const since = new Date(input.now - input.withinMs);
  const [row] = await database
    .select({ id: offers.id })
    .from(offers)
    .where(
      and(
        eq(offers.conversationId, input.conversationId),
        eq(offers.action, "tool"),
        eq(offers.tool, "start_task"),
        sql`${offers.slots} ->> 'scope' = 'plan'`,
        or(
          gt(offers.createdAt, since),
          and(
            eq(offers.state, "open"),
            gt(offers.expiresAt, new Date(input.now))
          ),
          gt(offers.answeredAt, since)
        )
      )
    )
    .limit(1);
  return row !== undefined;
}

/**
 * The plan put to them that this turn answers, open or taken by a yes of this turn, still in its
 * time (decision SXSY2-15), read as an offer's reader reads what is answered: the offer on a
 * message they tapped in this turn, else the one on the last thing we said before it. A tap on
 * another offer's button answers that one, and is none. So their Start, a choice, an answer or a
 * typed yes binds the plan they were shown; a turn that comes after anything else we said does not.
 */
export async function planOfferAnswered<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly now: number;
  }
): Promise<OfferRow | undefined> {
  return (await startOfferAnswered(database, input, isPlanOffer))?.offer;
}

/**
 * The question of whom a count of who went quiet includes (decision QCN51): a start's offer, bound
 * to the job, whose choices are its picks.
 */
export function isQuietScopeOffer(
  row: Pick<OfferRow, "action" | "tool" | "slots">
): boolean {
  return (
    row.action === "tool" &&
    row.tool === "start_task" &&
    row.slots.scope === "quiet"
  );
}

/**
 * The question of whom to count that this turn answers (QCN51, QCN58, QCN67), read over the turn's
 * whole steered burst: this turn's messages and those of every open turn it steered into
 * (`steeredBurstOf`), whose turns' keys are `takers`, the takes this turn may bind as its own. The
 * one a take of any of them won (`runOffer` took it before the model called `start_task`, or an
 * earlier `start_task` did), else the offer on a message they tapped in that burst, else the one on
 * the last thing WE said before it, their own messages between passed over (a tap's message between
 * the question and a typed "1" never hides it), open, or taken by any turn at any time. A taken one
 * no turn of the burst took is a second answer to a question that already started its job, or one
 * another turn is starting, which the start reads as such. A tap on another offer's button, or a
 * turn after anything else we said, answers none. `named` where a tap or a swipe on the question
 * named it, which holds while a button of ours stands, past the question's own few minutes (QCN63).
 */
export async function quietOfferAnswered<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly now: number;
  }
): Promise<{
  readonly answered:
    | { readonly offer: OfferRow; readonly named: boolean }
    | undefined;
  /** This turn's key and those of the open turns it steered into. */
  readonly takers: readonly string[];
}> {
  const burst = await steeredBurstOf(database, input);
  const takers = [
    ...new Set([
      input.turnKey,
      ...burst.flatMap(({ claimKey }) =>
        claimKey === undefined ? [] : [claimKey]
      ),
    ]),
  ];
  const taken = await quietOfferTakenBy(database, {
    conversationId: input.conversationId,
    takers,
  });
  if (taken !== undefined) {
    return { answered: { offer: taken, named: false }, takers };
  }
  const [first] = burst;
  if (first === undefined) return { answered: undefined, takers };
  const answered = await offerAnsweredFrom(
    database,
    { ...input, firstId: BigInt(first.id) },
    isQuietScopeOffer,
    { takenWhenever: true, throughTheirs: true }
  );
  return { answered, takers };
}

/**
 * The question of whom to count whose take a turn of this burst won (QCN58, QCN67): `taken_by` is
 * written by the very update that moved it from open to taken, so two turns, or two server
 * processes, never both hold it.
 */
async function quietOfferTakenBy<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly takers: readonly string[] }
): Promise<OfferRow | undefined> {
  const [row] = await database
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.conversationId, input.conversationId),
        eq(offers.action, "tool"),
        eq(offers.tool, "start_task"),
        sql`${offers.slots} ->> 'scope' = 'quiet'`,
        eq(offers.state, "taken"),
        inArray(sql`${offers.slots} ->> 'taken_by'`, [...input.takers])
      )
    )
    .orderBy(desc(offers.answeredAt))
    .limit(1);
  return row;
}

/**
 * The question of whom to count claimed for the choice a job starts on (QCN58): the one update that
 * gates its job, so two answers, two turns or two server processes start one job between them. It
 * claims only a question no job has claimed yet, open in its time or taken by any turn's yes, and
 * keeps the choice and this turn beside it, so a second answer of the same choice starts nothing.
 * Whether this update made the claim.
 */
export async function quietOfferChosen<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly offerId: string;
    readonly turnKey: string;
    readonly scope: string;
    readonly now: number;
    /**
     * A tap or a swipe on the question named it (QCN63): claimed while a button of ours stands, past
     * the question's own few minutes, as long as no job has claimed it.
     */
    readonly named?: boolean | undefined;
    /**
     * The turns whose take this claim binds as its own (QCN67): this turn and the open turns it
     * steered into. A question another turn took is then claimed only once that turn can no longer
     * bind it (its turn is no longer open), so a start never takes the question from under the turn
     * whose take is about to start its job. Left out, a take by any turn is claimed, as before.
     */
    readonly takers?: readonly string[] | undefined;
  }
): Promise<boolean> {
  const takenBy = sql`${offers.slots} ->> 'taken_by'`;
  const bindable =
    input.takers === undefined
      ? undefined
      : or(
          sql`${takenBy} IS NULL`,
          inArray(takenBy, [...input.takers]),
          sql`NOT EXISTS (SELECT 1 FROM ${conversationTurns} WHERE ${conversationTurns.turnKey} = ${takenBy} AND ${conversationTurns.outcome} IS NULL)`
        );
  const [row] = await database
    .update(offers)
    .set({
      state: "taken",
      answeredAt: sql`coalesce(${offers.answeredAt}, ${new Date(input.now)})`,
      slots: sql`${offers.slots} || jsonb_build_object('taken_by', ${input.turnKey}::text, 'chose', ${input.scope}::text)`,
    })
    .where(
      and(
        eq(offers.id, input.offerId),
        sql`${offers.slots} ->> 'scope' = 'quiet'`,
        sql`${offers.slots} ->> 'chose' IS NULL`,
        or(
          and(
            eq(offers.state, "open"),
            gt(offers.expiresAt, new Date(input.now))
          ),
          and(eq(offers.state, "taken"), bindable),
          input.named === true ? quietNamedInTime(input.now) : undefined
        )
      )
    )
    .returning({ id: offers.id });
  return row !== undefined;
}

/**
 * A claim this turn made whose job was refused (QCN58): the question stands open again, unclaimed,
 * for whatever reads it next. Another turn's claim is left as it is.
 */
export async function quietOfferReleased<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly offerId: string; readonly turnKey: string }
) {
  await database
    .update(offers)
    .set({
      state: "open",
      answeredAt: null,
      slots: sql`${offers.slots} - 'chose' - 'taken_by'`,
    })
    .where(
      and(
        eq(offers.id, input.offerId),
        eq(offers.state, "taken"),
        sql`${offers.slots} ->> 'taken_by' = ${input.turnKey}`
      )
    );
}

/**
 * The question of whom to count in this conversation that a job was started on, still in its time
 * (QCN58): a second answer of the same choice, typed after something else we said, starts nothing.
 */
export async function quietOfferChosenLately<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly now: number }
): Promise<OfferRow | undefined> {
  const [row] = await database
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.conversationId, input.conversationId),
        eq(offers.action, "tool"),
        eq(offers.tool, "start_task"),
        sql`${offers.slots} ->> 'scope' = 'quiet'`,
        eq(offers.state, "taken"),
        sql`${offers.slots} ->> 'chose' IS NOT NULL`,
        gt(offers.expiresAt, new Date(input.now))
      )
    )
    .orderBy(desc(offers.answeredAt))
    .limit(1);
  return row;
}

/**
 * A question of whom to count in this conversation, in its time, that no job is bound to yet
 * (QCN53, QCN67): open, or taken by a yes of any turn with no choice claimed, within `takenWithinMs`
 * of that take (a tap may take it past its own minutes, QCN63). While one does, the question is
 * never put again for the same ask, which then counts the first choice, the one most meant, through
 * the same claim a tap's start makes.
 */
export async function quietOfferStanding<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly now: number;
    readonly takenWithinMs: number;
  }
): Promise<OfferRow | undefined> {
  const [row] = await database
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.conversationId, input.conversationId),
        eq(offers.action, "tool"),
        eq(offers.tool, "start_task"),
        sql`${offers.slots} ->> 'scope' = 'quiet'`,
        sql`${offers.slots} ->> 'chose' IS NULL`,
        or(
          and(
            eq(offers.state, "open"),
            gt(offers.expiresAt, new Date(input.now))
          ),
          and(
            eq(offers.state, "taken"),
            or(
              gt(offers.expiresAt, new Date(input.now)),
              gt(offers.answeredAt, new Date(input.now - input.takenWithinMs))
            )
          )
        )
      )
    )
    .orderBy(desc(offers.createdAt))
    .limit(1);
  return row;
}

/**
 * The start's offer this turn answers, of the kind `isKind` names (SXSY2-15, QCN51), and whether a
 * tap or a swipe on it named it, which reads it as such a tap reads any offer (`namedOfferStands`).
 */
async function startOfferAnswered<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly now: number;
  },
  isKind: (row: OfferRow) => boolean
): Promise<{ readonly offer: OfferRow; readonly named: boolean } | undefined> {
  const [first] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, input.conversationId),
        eq(conversationMessages.claimKey, input.turnKey),
        eq(conversationMessages.direction, "in")
      )
    )
    .orderBy(asc(conversationMessages.id))
    .limit(1);
  if (!first) return undefined;
  return offerAnsweredFrom(database, { ...input, firstId: first.id }, isKind);
}

/** The same, from the first message being answered now, `firstId`. */
async function offerAnsweredFrom<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly now: number;
    readonly firstId: bigint;
  },
  isKind: (row: OfferRow) => boolean,
  options?: {
    /** One taken is read back past its time too, as a second answer to it (QCN58). */
    readonly takenWhenever?: boolean | undefined;
    /** Their own messages since the last thing we said leave it last (`openOfferBefore`, QCN67). */
    readonly throughTheirs?: boolean | undefined;
  }
): Promise<{ readonly offer: OfferRow; readonly named: boolean } | undefined> {
  const whenever = options?.takenWhenever === true;
  const refs = await inboundRefsFrom(database, {
    conversationId: input.conversationId,
    fromId: input.firstId,
  });
  const tapped = (
    await linksOf(database, { conversationId: input.conversationId, refs })
  ).findLast(({ offerId }) => offerId !== null)?.offerId;
  const named = tapped !== undefined && tapped !== null;
  const offer = named
    ? await readOffer(database, tapped)
    : await openOfferBefore(database, {
        conversationId: input.conversationId,
        beforeId: input.firstId,
        now: input.now,
        alsoTaken: whenever ? "whenever" : true,
        throughTheirs: options?.throughTheirs,
      });
  // A link names an offer of this conversation only: never another chat's (QCN65).
  return offer !== undefined &&
    offer.conversationId === input.conversationId &&
    isKind(offer) &&
    ((named ? namedOfferStands(offer, input.now) : stands(offer, input.now)) ||
      takenInTime(offer, input.now) ||
      (whenever && offer.state === "taken"))
    ? { offer, named }
    : undefined;
}

/** The offer a button's short id names, in this conversation. */
export async function offerByShortId<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly shortId: string }
) {
  const rows = await database
    .select()
    .from(offers)
    .where(eq(offers.conversationId, input.conversationId))
    .orderBy(desc(offers.createdAt))
    .limit(50);
  return rows.find((row) => shortOfferId(row.id) === input.shortId);
}

/** A model's offer, now that its reply carries it, keyed to that message. */
export async function attachTurnOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly turnKey: string; readonly messageKey: string }
) {
  await database
    .update(offers)
    .set({ messageKey: input.messageKey })
    .where(and(eq(offers.turnKey, input.turnKey), isNull(offers.messageKey)));
}

/** The open offer of a turn, for the buttons its reply goes with. */
export async function offerOfTurn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly turnKey: string; readonly now: number }
) {
  const [row] = await database
    .select()
    .from(offers)
    .where(and(eq(offers.turnKey, input.turnKey), eq(offers.state, "open")))
    .orderBy(desc(offers.createdAt))
    .limit(1);
  return row && stands(row, input.now) ? row : undefined;
}

/**
 * Whether this person holds an offer naming this tool that still stands, open or taken: what a
 * follow-up tool acts on (F2X3), such as a note to our team they were offered (FBK5). A declined,
 * withdrawn or lapsed one holds nothing.
 */
export async function holdsToolOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly tool: string;
    readonly now: number;
  }
) {
  const [row] = await database
    .select({ id: offers.id })
    .from(offers)
    .where(
      and(
        eq(offers.userId, input.userId),
        eq(offers.tool, input.tool),
        inArray(offers.state, ["open", "taken"]),
        gt(offers.expiresAt, new Date(input.now))
      )
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Every offer of theirs naming this tool emptied of its slots, and those that still stand, open or
 * taken, ended: once a note to our team is stored, its words no longer sit beside their account and
 * chat (FBK18), and the follow-up tool is no longer carried (F2X3).
 */
export async function endToolOffers<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly tool: string;
    readonly now: number;
  }
) {
  await database.transaction(async (tx) => {
    await tx
      .update(offers)
      .set({ state: "withdrawn", answeredAt: new Date(input.now) })
      .where(
        and(
          eq(offers.userId, input.userId),
          eq(offers.tool, input.tool),
          inArray(offers.state, ["open", "taken"])
        )
      );
    await tx
      .update(offers)
      .set({ slots: {} })
      .where(and(eq(offers.userId, input.userId), eq(offers.tool, input.tool)));
  });
}

/**
 * The yes that takes it, once: a yes read twice, by a retry, a tap and a word, or two replicas,
 * starts one thing (CC1's `jobStartedBy` holds the same for a turn). Inside its time, or past it
 * for an action whose yes is answered late (`answeredLate`, IMO12).
 */
export async function takeOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly offerId: string;
    readonly now: number;
    /**
     * The turn whose take this is, kept on the offer by the same update that takes it, where a later
     * start must know whether its own turn won the take (the question of whom to count, QCN58).
     */
    readonly takenBy?: string | undefined;
    /**
     * A tap or a swipe on the offer's own message named it: the question of whom to count is then
     * taken while a button of ours stands, past its own few minutes (QCN63).
     */
    readonly named?: boolean | undefined;
  }
) {
  const [row] = await database
    .update(offers)
    .set({
      state: "taken",
      answeredAt: new Date(input.now),
      slots:
        input.takenBy === undefined
          ? sql`${offers.slots}`
          : sql`${offers.slots} || jsonb_build_object('taken_by', ${input.takenBy}::text)`,
    })
    .where(
      and(
        eq(offers.id, input.offerId),
        eq(offers.state, "open"),
        or(
          gt(offers.expiresAt, new Date(input.now)),
          inArray(offers.action, [...answeredLate]),
          input.named === true ? quietNamedInTime(input.now) : undefined
        )
      )
    )
    .returning();
  return row;
}

/** Taken, but nothing could start on it: it stands again as it did. */
export async function reopenOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, offerId: string) {
  await database
    .update(offers)
    .set({ state: "open", answeredAt: null })
    .where(and(eq(offers.id, offerId), eq(offers.state, "taken")));
}

/** A no, or a newer offer about the same errand in its place. */
export async function closeOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly offerId: string;
    readonly state: "declined" | "withdrawn";
    readonly now: number;
  }
) {
  const [row] = await database
    .update(offers)
    .set({ state: input.state, answeredAt: new Date(input.now) })
    .where(and(eq(offers.id, input.offerId), eq(offers.state, "open")))
    .returning();
  return row;
}

/** What an errand offered goes once the errand is under way again or has gone. */
export async function withdrawOffersOfErrand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly errandId: string; readonly now: number }
) {
  return database
    .update(offers)
    .set({ state: "withdrawn", answeredAt: new Date(input.now) })
    .where(and(eq(offers.errandId, input.errandId), eq(offers.state, "open")))
    .returning({ id: offers.id });
}

/**
 * Every word an offer holds: its label, its line, what a yes to it is bound to, and its picks. A
 * bound value read as its own words, each JSON escape as the space it stands for, so a comparison's
 * plan kept as JSON (SXSY2-15) gives up a name right after a line break too (PRG280, PRG297).
 */
function wordsOfOffer(
  row: Pick<OfferRow, "label" | "line" | "slots" | "picks">
) {
  return [
    row.label,
    row.line,
    ...Object.values(row.slots).map((value) => wordsOfJson(String(value))),
    ...row.picks.flatMap((pick) => [
      pick.title,
      pick.site,
      pick.link,
      pick.price ?? "",
      pick.facts ?? "",
    ]),
  ];
}

/**
 * What a forget reaches of their offers (B4). An offer's words copy theirs now: x2's reminder
 * before a day they told us of binds the note it was made from (SXS2-5), and y2's plan holds their
 * job and its options (SXSY2-10). One stands 12 hours and each next turn is handed it, however the
 * message that carried it went. A stretch reaches every offer made from its start on, in this
 * conversation or in every one of theirs, as incognito's end does, and with words given only one
 * that says one of them, as its messages go. Any forget reaches an offer that holds, word for word,
 * a wording of a line of what was remembered that went, where their words may not say it, as when
 * the line went by its number. Each goes whole, as "forget X" takes one that says X, and a tap on
 * its button is told it has closed. Under counsel's hold each still open is withdrawn instead, so
 * no yes takes one up, as a held send is closed (SXR14), and its row is kept as the record is. How
 * many it reached.
 */
export async function forgetOffersOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly stretch?:
      | {
          readonly from: Date;
          /** A forget of this conversation: only its offers. */
          readonly conversationId?: string | undefined;
          readonly terms: readonly string[];
        }
      | undefined;
    /** Every wording of every line of what was remembered that the forget took. */
    readonly remembered: readonly string[];
    readonly held: boolean;
    readonly now: number;
  }
): Promise<number> {
  const { stretch, remembered } = input;
  if (stretch === undefined && remembered.length === 0) return 0;
  const rows = await database
    .select({
      id: offers.id,
      conversationId: offers.conversationId,
      createdAt: offers.createdAt,
      label: offers.label,
      line: offers.line,
      slots: offers.slots,
      picks: offers.picks,
    })
    .from(offers)
    .where(
      and(
        eq(offers.userId, input.userId),
        // With no line to look for, only what the stretch made is read.
        stretch !== undefined && remembered.length === 0
          ? gte(offers.createdAt, stretch.from)
          : undefined
      )
    );
  const madeInIt = (row: (typeof rows)[number]) =>
    stretch !== undefined &&
    row.createdAt.getTime() >= stretch.from.getTime() &&
    (stretch.conversationId === undefined ||
      row.conversationId === stretch.conversationId) &&
    (stretch.terms.length === 0 ||
      wordsOfOffer(row).some((text) => mentionsTerms(text, stretch.terms)));
  // Each wording on its own: one pattern takes only a forget's few terms, and many lines may go.
  const holdsALine = (row: (typeof rows)[number]) =>
    wordsOfOffer(row).some((text) =>
      remembered.some((wording) => mentionsTerms(text, [wording]))
    );
  const reached = rows
    .filter((row) => madeInIt(row) || holdsALine(row))
    .map(({ id }) => id);
  if (reached.length === 0) return 0;
  const ended = input.held
    ? await database
        .update(offers)
        .set({ state: "withdrawn", answeredAt: new Date(input.now) })
        .where(and(inArray(offers.id, reached), eq(offers.state, "open")))
        .returning({ id: offers.id })
    : await database
        .delete(offers)
        .where(inArray(offers.id, reached))
        .returning({ id: offers.id });
  return ended.length;
}

/**
 * The job a turn already started, if it did: a yes read twice, by a retry or a sweep, starts one
 * job and not two (decision CC1).
 */
export async function jobStartedBy<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly turnKey: string }
) {
  const [row] = await database
    .select({ id: backgroundTasks.id })
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.conversationId, input.conversationId),
        eq(backgroundTasks.originTurnKey, input.turnKey),
        isNull(backgroundTasks.parentId)
      )
    )
    .limit(1);
  return row?.id;
}

/**
 * A chain's questions still open (decision PO4): each step's, its [Start] and its ask to spend
 * more, by the chain they are bound to. A twin asked again in another chat is not one of them.
 */
export async function openOffersOfChain<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly chainId: string; readonly now: number }
) {
  return database
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.action, "chain"),
        eq(offers.state, "open"),
        gt(offers.expiresAt, new Date(input.now)),
        sql`${offers.slots} ->> 'chain' = ${input.chainId}`,
        sql`${offers.slots} ->> 'twin' IS NULL`
      )
    )
    .orderBy(offers.createdAt)
    .limit(10);
}

/** The twins of a chain's question asked again in the chat it moved to, still open (PO4). */
export async function openTwinsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, offerId: string) {
  return database
    .select({ id: offers.id, conversationId: offers.conversationId })
    .from(offers)
    .where(
      and(
        eq(offers.state, "open"),
        sql`${offers.slots} ->> 'twin' = ${offerId}`
      )
    );
}
