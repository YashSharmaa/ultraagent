/**
 * The rows in `schema/work.ts`: the work desk's cards, the drafts it saved for someone, and how
 * they write. A card's change takes the row's lock, so two taps at once each see the other's
 * tick. What has run out is taken whenever this is next used for that person, and goes with its
 * conversation, its connection or its person by the database's own cascades.
 */
import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import { mentionsTerms, wordsOfJson } from "@core/memory/edits";
import { storePeriods } from "@core/rights/store-periods";
import { db } from "@db";
import { workCards, workDrafts, workStyleNotes } from "@db/schema/work";
import { openedOrNot } from "@db/sealing/columns";
import type { OpenedOrNot } from "@db/sealing/columns";

/** A card's buttons and a draft's yes last this long, and then the row goes. */
const workKeepMs = storePeriods.workCardHours * 3_600_000;

type CardKind = (typeof workCards.$inferSelect)["kind"];

export type WorkCardRow = typeof workCards.$inferSelect;
export type WorkDraftRow = typeof workDrafts.$inferSelect;

function newTag() {
  return [...randomBytes(6)].map((byte) => (byte % 36).toString(36)).join("");
}

/**
 * Takes what has run out, for everyone, so nothing outlives what it says it keeps: run by the
 * minute sweep, so a card or draft outlives its 48 hours by minutes and not until the next card
 * (finding 145). How many of each went.
 */
export async function purgeExpiredWork(now = new Date()) {
  const cards = await db
    .delete(workCards)
    .where(lt(workCards.expiresAt, now))
    .returning({ id: workCards.id });
  const drafts = await db
    .delete(workDrafts)
    .where(lt(workDrafts.expiresAt, now))
    .returning({ id: workDrafts.id });
  return { cards: cards.length, drafts: drafts.length };
}

export async function createWorkCard(input: {
  readonly kind: CardKind;
  readonly userId: string;
  readonly scopeUserId: string;
  readonly workspaceId: string;
  readonly conversationId: string;
  readonly market: string;
  readonly subjectHash: string;
  readonly provider: string;
  readonly card: (tag: string) => object;
  readonly now?: Date | undefined;
}) {
  const now = input.now ?? new Date();
  await purgeExpiredWork(now).catch(() => undefined);
  /* oxlint-disable eslint/no-await-in-loop -- A tag taken in this conversation is drawn again. */
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const tag = newTag();
    const [row] = await db
      .insert(workCards)
      .values({
        tag,
        kind: input.kind,
        userId: input.userId,
        scopeUserId: input.scopeUserId,
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
        market: input.market,
        subjectHash: input.subjectHash,
        provider: input.provider,
        card: input.card(tag),
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + workKeepMs),
      })
      .onConflictDoNothing()
      .returning();
    if (row) return row;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error("No free tag for a work card.");
}

export async function readWorkCard(conversationId: string, tag: string) {
  const [row] = await db
    .select()
    .from(workCards)
    .where(
      and(eq(workCards.conversationId, conversationId), eq(workCards.tag, tag))
    )
    .limit(1);
  return row;
}

/** The newest card of a kind in a conversation that has not run out. */
export async function latestWorkCard(
  conversationId: string,
  kind: CardKind,
  now = new Date()
) {
  const [row] = await db
    .select()
    .from(workCards)
    .where(
      and(
        eq(workCards.conversationId, conversationId),
        eq(workCards.kind, kind),
        sql`${workCards.expiresAt} > ${now}`
      )
    )
    .orderBy(desc(workCards.createdAt))
    .limit(1);
  return row;
}

/**
 * One change to a card under its lock: `change` gets the card as it now stands and gives back the
 * new one, or undefined to leave it. Undefined when there is no such card or nothing changed.
 */
export async function changeWorkCard(
  id: string,
  change: (row: WorkCardRow) => object | undefined
) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(workCards)
      .where(eq(workCards.id, id))
      .for("update");
    if (!row) return undefined;
    const next = change(row);
    if (next === undefined) return undefined;
    const [saved] = await tx
      .update(workCards)
      .set({ card: next, updatedAt: new Date() })
      .where(eq(workCards.id, id))
      .returning();
    return saved;
  });
}

export async function saveWorkDraft(input: {
  readonly userId: string;
  readonly provider: string;
  /**
   * The account at the connection service the draft was saved through, where their Outlook is
   * held there (OLK27): our copy goes with it. Left out, the grant of ours at `provider`.
   */
  readonly appConnectionId?: string | undefined;
  readonly conversationId: string;
  readonly providerDraftId: string | undefined;
  readonly threadId: string | undefined;
  readonly inReplyTo: string | undefined;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly body: string;
  readonly cardRow: string | undefined;
  readonly now?: Date | undefined;
}) {
  const now = input.now ?? new Date();
  const [row] = await db
    .insert(workDrafts)
    .values({
      userId: input.userId,
      provider: input.provider,
      appConnectionId: input.appConnectionId ?? null,
      conversationId: input.conversationId,
      providerDraftId: input.providerDraftId,
      threadId: input.threadId,
      inReplyTo: input.inReplyTo,
      to: [...input.to],
      cc: [...input.cc],
      subject: input.subject,
      body: input.body,
      cardRow: input.cardRow,
      createdAt: now,
      expiresAt: new Date(now.getTime() + workKeepMs),
    })
    .returning();
  if (!row) throw new Error("The draft was not kept.");
  return row;
}

/** Their unsent drafts in this conversation, by id, or every one since a time. */
export async function readWorkDrafts(input: {
  readonly userId: string;
  readonly conversationId: string;
  readonly ids?: readonly string[] | undefined;
  readonly since?: Date | undefined;
}) {
  const now = new Date();
  return db
    .select()
    .from(workDrafts)
    .where(
      and(
        eq(workDrafts.userId, input.userId),
        eq(workDrafts.conversationId, input.conversationId),
        isNull(workDrafts.sentAt),
        sql`${workDrafts.expiresAt} > ${now}`,
        input.ids === undefined
          ? sql`true`
          : inArray(
              workDrafts.id,
              input.ids.filter((id) => /^[0-9a-f-]{36}$/u.test(id))
            ),
        input.since === undefined
          ? sql`true`
          : sql`${workDrafts.createdAt} >= ${input.since}`
      )
    )
    .orderBy(workDrafts.createdAt);
}

/** Marks a draft sent, once: false when it already was. */
export async function markWorkDraftSent(id: string, at = new Date()) {
  const rows = await db
    .update(workDrafts)
    .set({ sentAt: at })
    .where(and(eq(workDrafts.id, id), isNull(workDrafts.sentAt)))
    .returning({ id: workDrafts.id });
  return rows.length > 0;
}

/** A send that did not go: the draft can be sent again. */
export async function unmarkWorkDraftSent(id: string) {
  await db
    .update(workDrafts)
    .set({ sentAt: null })
    .where(eq(workDrafts.id, id));
}

export async function readStyleNote(userId: string, provider: string) {
  const [row] = await db
    .select()
    .from(workStyleNotes)
    .where(
      and(
        eq(workStyleNotes.userId, userId),
        eq(workStyleNotes.provider, provider)
      )
    )
    .limit(1);
  return row;
}

export async function saveStyleNote(input: {
  readonly userId: string;
  readonly provider: string;
  /**
   * The account at the connection service it was learnt from, where their Outlook is held there
   * (OLK27). Left out, the grant of ours at `provider`. A note learnt again hangs off the
   * connection it was learnt from last.
   */
  readonly appConnectionId?: string | undefined;
  readonly note: object;
  readonly learntFrom: number;
}) {
  const now = new Date();
  const appConnectionId = input.appConnectionId ?? null;
  await db
    .insert(workStyleNotes)
    .values({
      userId: input.userId,
      provider: input.provider,
      appConnectionId,
      learning: "on",
      note: input.note,
      learntFrom: input.learntFrom,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [workStyleNotes.userId, workStyleNotes.provider],
      set: {
        appConnectionId,
        learning: "on",
        note: input.note,
        learntFrom: input.learntFrom,
        updatedAt: now,
      },
    });
}

/**
 * Forgets how they write. `stopLearning` also keeps that they said not to learn, and nothing else,
 * so a later ask to draft does not learn again without a new yes. `madeBy` takes only a note begun
 * at or before then (a hold's release: the request's time, S2); one begun since is the
 * connection's now. A note begun by then goes whole, though it learnt more after: what it learnt
 * then cannot be told from the rest.
 */
export async function forgetStyleNote(
  userId: string,
  provider: string | undefined,
  stopLearning: boolean,
  madeBy?: Date,
  /**
   * Where "don't learn from my mail" is said before any note was made: the account at the
   * connection service their mailbox is held at (OLK27), which that alone is kept on. Left out,
   * the grant of ours at `provider`.
   */
  appConnectionId?: string
) {
  const mine = and(
    eq(workStyleNotes.userId, userId),
    provider === undefined ? undefined : eq(workStyleNotes.provider, provider),
    madeBy === undefined ? undefined : lte(workStyleNotes.createdAt, madeBy)
  );
  if (!stopLearning) {
    const gone = await db.delete(workStyleNotes).where(mine).returning();
    return gone.length;
  }
  const changed = await db
    .update(workStyleNotes)
    .set({ learning: "off", note: null, learntFrom: 0, updatedAt: new Date() })
    .where(mine)
    .returning();
  if (changed.length > 0 || provider === undefined) return changed.length;
  // Said before any note was made: kept as that alone, on the connection it is about.
  const kept = await db
    .insert(workStyleNotes)
    .values({
      userId,
      provider,
      appConnectionId: appConnectionId ?? null,
      learning: "off",
      note: null,
      learntFrom: 0,
    })
    .onConflictDoNothing()
    .returning()
    .catch(() => []);
  return kept.length;
}

/**
 * "Forget X" on the work desk (ON-FORGET-STORES): a draft whose recipients, subject or words name
 * it, and a card whose lines do, go whole, where they waited two days for their expiry before. A
 * draft saved in their own mailbox stays there, theirs to delete; only our copy and its yes go.
 * One whose words no key we hold opens goes too (DAR13): nothing can tell whether it names it.
 */
export async function forgetInWorkDesk(
  userId: string,
  terms: readonly string[]
) {
  if (terms.length === 0) return { drafts: 0, cards: 0 };
  const names = (texts: readonly string[]) =>
    texts.some((text) => mentionsTerms(text, terms));
  const [cards, drafts] = await Promise.all([
    db
      .select({ id: workCards.id, card: openedOrNot(workCards.card) })
      .from(workCards)
      .where(eq(workCards.userId, userId)),
    db
      .select({
        id: workDrafts.id,
        to: openedOrNot(workDrafts.to),
        cc: openedOrNot(workDrafts.cc),
        subject: openedOrNot(workDrafts.subject),
        body: openedOrNot(workDrafts.body),
      })
      .from(workDrafts)
      .where(eq(workDrafts.userId, userId)),
  ]);
  const cardsGone = cards
    .filter(
      ({ card }) =>
        !card.opened || names([wordsOfJson(JSON.stringify(card.words))])
    )
    .map((row) => row.id);
  const draftsGone = drafts
    .filter(
      ({ to, cc, subject, body }) =>
        !to.opened ||
        !cc.opened ||
        !subject.opened ||
        !body.opened ||
        names([...to.words, ...cc.words, subject.words, body.words])
    )
    .map((row) => row.id);
  if (cardsGone.length > 0) {
    await db
      .delete(workCards)
      .where(
        and(eq(workCards.userId, userId), inArray(workCards.id, cardsGone))
      );
  }
  if (draftsGone.length > 0) {
    await db
      .delete(workDrafts)
      .where(
        and(eq(workDrafts.userId, userId), inArray(workDrafts.id, draftsGone))
      );
  }
  return { drafts: draftsGone.length, cards: cardsGone.length };
}

/**
 * What an export says of one sealed value: its words, or null where no key we hold opens them
 * (DAR13), which the row then says it is (`unreadable`), so an export is never refused for one.
 */
function exportedWords<TWords, TStored>(value: OpenedOrNot<TWords, TStored>) {
  return value.opened ? value.words : null;
}

/** Everything the work desk holds for one person, for an export: what it is, never a token. */
export async function workDeskForExport(userId: string, now = new Date()) {
  // Only what is still kept: a row past its time is as good as gone (finding 145).
  const [cards, drafts, notes] = await Promise.all([
    db
      .select({
        kind: workCards.kind,
        card: openedOrNot(workCards.card),
        createdAt: workCards.createdAt,
        expiresAt: workCards.expiresAt,
      })
      .from(workCards)
      .where(and(eq(workCards.userId, userId), gt(workCards.expiresAt, now))),
    db
      .select({
        to: openedOrNot(workDrafts.to),
        cc: openedOrNot(workDrafts.cc),
        subject: openedOrNot(workDrafts.subject),
        body: openedOrNot(workDrafts.body),
        createdAt: workDrafts.createdAt,
        sentAt: workDrafts.sentAt,
        expiresAt: workDrafts.expiresAt,
      })
      .from(workDrafts)
      .where(and(eq(workDrafts.userId, userId), gt(workDrafts.expiresAt, now))),
    db
      .select({
        provider: workStyleNotes.provider,
        learning: workStyleNotes.learning,
        note: openedOrNot(workStyleNotes.note),
        learntFrom: workStyleNotes.learntFrom,
      })
      .from(workStyleNotes)
      .where(eq(workStyleNotes.userId, userId)),
  ]);
  return {
    cards: cards.map((row) => {
      const card = {
        kind: row.kind,
        card: exportedWords(row.card),
        madeAt: row.createdAt,
        goesAt: row.expiresAt,
      };
      return row.card.opened ? card : Object.assign(card, { unreadable: true });
    }),
    drafts: drafts.map((row) => {
      const draft = {
        to: exportedWords(row.to),
        cc: exportedWords(row.cc),
        subject: exportedWords(row.subject),
        body: exportedWords(row.body),
        savedAt: row.createdAt,
        sentAt: row.sentAt,
        goesAt: row.expiresAt,
      };
      return [row.to, row.cc, row.subject, row.body].every(
        (value) => value.opened
      )
        ? draft
        : Object.assign(draft, { unreadable: true });
    }),
    howYouWrite: notes.map((row) => {
      const note = {
        mailbox: row.provider,
        learning: row.learning,
        note: row.note === null ? null : exportedWords(row.note),
        learntFrom: row.learntFrom,
      };
      return row.note?.opened === false
        ? Object.assign(note, { unreadable: true })
        : note;
    }),
  };
}
