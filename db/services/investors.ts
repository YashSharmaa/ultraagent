/**
 * The rows in `schema/investors.ts` (8G). A deck is claimed by one job at a time under a lease, so
 * two replicas, or a restart, never read it twice at once, and a job that died leaves it to be
 * taken up again once its lease runs out. Nothing here holds a deck or a mail: only where each is
 * in the person's own mailbox, and what stood up against its own words.
 */
import { randomBytes } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import { deckFailures } from "@core/investors/decks";
import { forgetMatch } from "@core/memory/edits";
import type { DeskForgotten } from "@core/memory/edits";
import type {
  DeckFacts,
  DeckOutcome,
  DeckRow,
  DeckState,
} from "@core/investors/decks";
import type {
  PortfolioCompany,
  UpdateNumbers,
} from "@core/investors/portfolio";
import type { ThesisCriteria } from "@core/investors/thesis";
import { db } from "@db";
import {
  dealFlowDecks,
  dealFlowRuns,
  investorTheses,
  portfolioChaseRows,
  portfolioChases,
  portfolioCompanies,
} from "@db/schema/investors";

const dayMs = 86_400_000;
/** A run's card and its decks, for the week's buttons and the ones after. */
const runDays = 14;
/** A chase, so next month's sheet can say what changed. */
const chaseDays = 45;
/** How long one deck's job holds it before another may take it up. */
const deckLeaseMs = 3 * 60_000;
/** A deck tried this many times and still not read is said as unreadable, never tried for ever. */
const mostAttempts = 3;

export type DealFlowRunRow = typeof dealFlowRuns.$inferSelect;
export type DealFlowDeckRow = typeof dealFlowDecks.$inferSelect;
export type PortfolioChaseRow = typeof portfolioChases.$inferSelect;
export type PortfolioChaseLine = typeof portfolioChaseRows.$inferSelect;

const tagOf = () => randomBytes(6).toString("base64url");

// The thesis and the portfolio ---------------------------------------------------------------

export async function readThesis(userId: string) {
  const [row] = await db
    .select()
    .from(investorTheses)
    .where(eq(investorTheses.userId, userId));
  return row;
}

export async function saveThesis(input: {
  readonly userId: string;
  readonly subjectHash: string;
  readonly words: string;
  readonly criteria: ThesisCriteria;
}) {
  const values = {
    subjectHash: input.subjectHash,
    words: input.words,
    criteria: input.criteria,
    updatedAt: new Date(),
  };
  await db
    .insert(investorTheses)
    .values({ ...values, userId: input.userId })
    .onConflictDoUpdate({ target: investorTheses.userId, set: values });
}

export async function forgetThesis(userId: string) {
  const gone = await db
    .delete(investorTheses)
    .where(eq(investorTheses.userId, userId))
    .returning({ userId: investorTheses.userId });
  return gone.length;
}

export async function readPortfolio(
  userId: string
): Promise<PortfolioCompany[]> {
  const rows = await db
    .select()
    .from(portfolioCompanies)
    .where(eq(portfolioCompanies.userId, userId))
    .orderBy(asc(portfolioCompanies.name));
  return rows.map((row) => ({
    name: row.name,
    domain: row.domain,
    contact: row.contact ?? undefined,
  }));
}

/** Their portfolio, as they last said it: the whole list, replacing what was held. */
export async function savePortfolio(
  userId: string,
  companies: readonly PortfolioCompany[]
) {
  await db.transaction(async (transaction) => {
    await transaction
      .delete(portfolioCompanies)
      .where(eq(portfolioCompanies.userId, userId));
    if (companies.length === 0) return;
    await transaction
      .insert(portfolioCompanies)
      .values(
        companies.map((company) => ({
          userId,
          name: company.name,
          domain: company.domain,
          contact: company.contact ?? null,
        }))
      )
      .onConflictDoNothing();
  });
}

export async function forgetPortfolio(userId: string) {
  const gone = await db
    .delete(portfolioCompanies)
    .where(eq(portfolioCompanies.userId, userId))
    .returning({ domain: portfolioCompanies.domain });
  return gone.length;
}

// Deal flow ----------------------------------------------------------------------------------------

export interface NewDeck {
  readonly messageId: string;
  readonly threadId: string;
  readonly attachmentId: string | undefined;
  readonly fileName: string;
  readonly sender: string;
  readonly senderAddress: string | undefined;
  readonly subject: string;
  readonly receivedAt: number;
  readonly docsendUrl: string | undefined;
}

/** A run and every deck it found, at once, so every one is accounted for from the start. */
export async function createDealFlowRun(input: {
  readonly userId: string;
  readonly conversationId: string;
  readonly market: string;
  readonly subjectHash: string;
  readonly provider: string;
  readonly since: number;
  readonly decks: readonly NewDeck[];
  readonly now: number;
}) {
  return db.transaction(async (transaction) => {
    const [run] = await transaction
      .insert(dealFlowRuns)
      .values({
        tag: tagOf(),
        userId: input.userId,
        conversationId: input.conversationId,
        market: input.market,
        subjectHash: input.subjectHash,
        provider: input.provider,
        since: new Date(input.since),
        status: input.decks.every((deck) => deck.docsendUrl !== undefined)
          ? "done"
          : "reading",
        expiresAt: new Date(input.now + runDays * dayMs),
      })
      .returning();
    if (!run) throw new Error("The run was not made.");
    if (input.decks.length > 0) {
      await transaction
        .insert(dealFlowDecks)
        .values(
          input.decks.map((deck) => ({
            runId: run.id,
            messageId: deck.messageId,
            threadId: deck.threadId,
            attachmentId: deck.attachmentId ?? null,
            fileName: deck.fileName,
            sender: deck.sender,
            senderAddress: deck.senderAddress ?? null,
            subject: deck.subject,
            receivedAt: new Date(deck.receivedAt),
            docsendUrl: deck.docsendUrl ?? null,
            state:
              deck.docsendUrl === undefined
                ? ("queued" as const)
                : ("link" as const),
          }))
        )
        .onConflictDoNothing();
    }
    return run;
  });
}

export async function readDealFlowRun(runId: string) {
  const [row] = await db
    .select()
    .from(dealFlowRuns)
    .where(eq(dealFlowRuns.id, runId));
  return row;
}

export async function dealFlowRunByTag(conversationId: string, tag: string) {
  const [row] = await db
    .select()
    .from(dealFlowRuns)
    .where(
      and(
        eq(dealFlowRuns.conversationId, conversationId),
        eq(dealFlowRuns.tag, tag)
      )
    );
  return row;
}

export async function latestDealFlowRun(conversationId: string) {
  const [row] = await db
    .select()
    .from(dealFlowRuns)
    .where(eq(dealFlowRuns.conversationId, conversationId))
    .orderBy(desc(dealFlowRuns.createdAt))
    .limit(1);
  return row;
}

export async function decksOfRun(runId: string) {
  return db
    .select()
    .from(dealFlowDecks)
    .where(eq(dealFlowDecks.runId, runId))
    .orderBy(asc(dealFlowDecks.receivedAt));
}

/** A deck as the card draws it. */
export function deckRowOf(row: DealFlowDeckRow): DeckRow {
  const failure = row.failure;
  return {
    deckId: row.id,
    state: row.state,
    receivedAt: row.receivedAt.getTime(),
    fileName: row.fileName,
    sender: row.sender,
    facts: row.facts ?? undefined,
    failure: deckFailures.find((code) => code === failure),
    outcome: row.outcome ?? undefined,
  };
}

/**
 * One deck for one job: a queued one, or one whose job let its lease run out, never past its tries.
 * Of two jobs asking at once, one gets it.
 */
export async function claimDeck(runId: string, now: number) {
  const [row] = await db
    .update(dealFlowDecks)
    .set({
      state: "reading",
      attempts: sql`${dealFlowDecks.attempts} + 1`,
      leaseUntil: new Date(now + deckLeaseMs),
    })
    .where(
      inArray(
        dealFlowDecks.id,
        db
          .select({ id: dealFlowDecks.id })
          .from(dealFlowDecks)
          .where(
            and(
              eq(dealFlowDecks.runId, runId),
              lt(dealFlowDecks.attempts, mostAttempts),
              or(
                eq(dealFlowDecks.state, "queued"),
                and(
                  eq(dealFlowDecks.state, "reading"),
                  lte(dealFlowDecks.leaseUntil, new Date(now))
                )
              )
            )
          )
          .orderBy(asc(dealFlowDecks.receivedAt))
          .limit(1)
          .for("update", { skipLocked: true })
      )
    )
    .returning();
  return row;
}

/** A deck its job finished, read or not. */
export async function finishDeck(
  deckId: string,
  outcome:
    | { readonly state: "read"; readonly facts: DeckFacts }
    | { readonly state: "failed"; readonly failure: string }
) {
  await db
    .update(dealFlowDecks)
    .set({
      state: outcome.state,
      facts: outcome.state === "read" ? outcome.facts : null,
      failure: outcome.state === "failed" ? outcome.failure : null,
      leaseUntil: null,
      readAt: new Date(),
    })
    .where(eq(dealFlowDecks.id, deckId));
}

/** Decks that ran out of tries while reading: said as unreadable, so the run can end. */
export async function giveUpDecks(runId: string, now: number) {
  await db
    .update(dealFlowDecks)
    .set({ state: "failed", failure: "unreadable", leaseUntil: null })
    .where(
      and(
        eq(dealFlowDecks.runId, runId),
        eq(dealFlowDecks.state, "reading"),
        lte(dealFlowDecks.leaseUntil, new Date(now)),
        sql`${dealFlowDecks.attempts} >= ${mostAttempts}`
      )
    );
}

export async function setDeckOutcome(deckId: string, outcome: DeckOutcome) {
  const [row] = await db
    .update(dealFlowDecks)
    .set({ outcome })
    .where(and(eq(dealFlowDecks.id, deckId), isNull(dealFlowDecks.outcome)))
    .returning({ id: dealFlowDecks.id });
  return row !== undefined;
}

/** A run with nothing left to read is done; one they stopped stays stopped. */
export async function settleDealFlowRun(runId: string) {
  const open = await db
    .select({ id: dealFlowDecks.id })
    .from(dealFlowDecks)
    .where(
      and(
        eq(dealFlowDecks.runId, runId),
        inArray(dealFlowDecks.state, [
          "queued",
          "reading",
        ] satisfies DeckState[])
      )
    )
    .limit(1);
  if (open.length > 0) return false;
  await db
    .update(dealFlowRuns)
    .set({ status: "done", endedAt: new Date() })
    .where(and(eq(dealFlowRuns.id, runId), eq(dealFlowRuns.status, "reading")));
  return true;
}

/** "Cancel the deck triage": what was read stays on the card, and nothing more is read. */
export async function stopDealFlowRun(runId: string) {
  return db.transaction(async (transaction) => {
    const [run] = await transaction
      .update(dealFlowRuns)
      .set({ status: "stopped", endedAt: new Date() })
      .where(
        and(eq(dealFlowRuns.id, runId), eq(dealFlowRuns.status, "reading"))
      )
      .returning();
    if (!run) return undefined;
    // What it never read stays on the card, said for what it is: every deck is accounted for.
    const left = await transaction
      .update(dealFlowDecks)
      .set({ state: "failed", failure: "stopped", leaseUntil: null })
      .where(
        and(
          eq(dealFlowDecks.runId, runId),
          inArray(dealFlowDecks.state, [
            "queued",
            "reading",
          ] satisfies DeckState[])
        )
      )
      .returning({ id: dealFlowDecks.id });
    return { run, unread: left.length };
  });
}

/** Runs still reading, for the minute's look after a restart. */
export async function dealFlowRunsReading() {
  return db
    .select()
    .from(dealFlowRuns)
    .where(eq(dealFlowRuns.status, "reading"))
    .limit(50);
}

// Portfolio chases -------------------------------------------------------------------------------

export async function createChase(input: {
  readonly userId: string;
  readonly conversationId: string;
  readonly market: string;
  readonly subjectHash: string;
  readonly provider: string;
  readonly month: string;
  readonly since: number;
  readonly rows: readonly {
    readonly company: PortfolioCompany;
    readonly update:
      | {
          readonly messageId: string;
          readonly threadId: string;
          readonly subject: string | undefined;
          readonly at: number;
        }
      | undefined;
  }[];
  readonly now: number;
}) {
  return db.transaction(async (transaction) => {
    const [chase] = await transaction
      .insert(portfolioChases)
      .values({
        tag: tagOf(),
        userId: input.userId,
        conversationId: input.conversationId,
        market: input.market,
        subjectHash: input.subjectHash,
        provider: input.provider,
        month: input.month,
        since: new Date(input.since),
        lookedAt: new Date(input.now),
        expiresAt: new Date(input.now + chaseDays * dayMs),
      })
      .returning();
    if (!chase) throw new Error("The chase was not made.");
    if (input.rows.length > 0) {
      await transaction.insert(portfolioChaseRows).values(
        input.rows.map((row, index) => ({
          chaseId: chase.id,
          place: index + 1,
          company: row.company.name,
          domain: row.company.domain,
          contact: row.company.contact ?? null,
          messageId: row.update?.messageId ?? null,
          threadId: row.update?.threadId ?? null,
          subject: row.update?.subject ?? null,
          receivedAt: row.update ? new Date(row.update.at) : null,
        }))
      );
    }
    return chase;
  });
}

export async function latestChase(conversationId: string) {
  const [row] = await db
    .select()
    .from(portfolioChases)
    .where(eq(portfolioChases.conversationId, conversationId))
    .orderBy(desc(portfolioChases.createdAt))
    .limit(1);
  return row;
}

export async function chaseByTag(conversationId: string, tag: string) {
  const [row] = await db
    .select()
    .from(portfolioChases)
    .where(
      and(
        eq(portfolioChases.conversationId, conversationId),
        eq(portfolioChases.tag, tag)
      )
    );
  return row;
}

export async function rowsOfChase(chaseId: string) {
  return db
    .select()
    .from(portfolioChaseRows)
    .where(eq(portfolioChaseRows.chaseId, chaseId))
    .orderBy(asc(portfolioChaseRows.place));
}

/** An update that came after the card went: the row ticks off. Only a row still waiting. */
export async function updateArrived(input: {
  readonly chaseId: string;
  readonly place: number;
  readonly messageId: string;
  readonly threadId: string;
  readonly subject: string | undefined;
  readonly at: number;
}) {
  const [row] = await db
    .update(portfolioChaseRows)
    .set({
      messageId: input.messageId,
      threadId: input.threadId,
      subject: input.subject ?? null,
      receivedAt: new Date(input.at),
    })
    .where(
      and(
        eq(portfolioChaseRows.chaseId, input.chaseId),
        eq(portfolioChaseRows.place, input.place),
        isNull(portfolioChaseRows.messageId)
      )
    )
    .returning({ place: portfolioChaseRows.place });
  return row !== undefined;
}

export async function keepNumbers(
  chaseId: string,
  place: number,
  numbers: UpdateNumbers
) {
  await db
    .update(portfolioChaseRows)
    .set({ numbers })
    .where(
      and(
        eq(portfolioChaseRows.chaseId, chaseId),
        eq(portfolioChaseRows.place, place)
      )
    );
}

export async function markNudged(
  chaseId: string,
  places: readonly number[],
  at = new Date()
) {
  if (places.length === 0) return;
  await db
    .update(portfolioChaseRows)
    .set({ nudgedAt: at })
    .where(
      and(
        eq(portfolioChaseRows.chaseId, chaseId),
        inArray(portfolioChaseRows.place, [...places])
      )
    );
}

/** Chases with a company still to send, that have not been looked at for a while. */
export async function chasesToWatch(now: number, everyMs: number) {
  return db
    .select()
    .from(portfolioChases)
    .where(
      and(
        lt(portfolioChases.lookedAt, new Date(now - everyMs)),
        gt(portfolioChases.expiresAt, new Date(now)),
        sql`exists (select 1 from ${portfolioChaseRows} where ${portfolioChaseRows.chaseId} = ${portfolioChases.id} and ${portfolioChaseRows.messageId} is null)`
      )
    )
    .limit(50);
}

/**
 * Every open chase of these accounts or chats ended now, for a stop of everything, an age stop or
 * a deletion (finding 42, A2B5): a chase nobody may work for is not looked at again. A pause or a
 * crisis pause only holds a chase, at run time, since either can end.
 */
export async function expireChasesOf(
  input: {
    readonly userIds?: readonly string[] | undefined;
    readonly conversationIds?: readonly string[] | undefined;
  },
  now: number
) {
  const userIds = [...(input.userIds ?? [])];
  const conversationIds = [...(input.conversationIds ?? [])];
  if (userIds.length === 0 && conversationIds.length === 0) return 0;
  const ended = await db
    .update(portfolioChases)
    .set({ expiresAt: new Date(now) })
    .where(
      and(
        or(
          userIds.length > 0
            ? inArray(portfolioChases.userId, userIds)
            : undefined,
          conversationIds.length > 0
            ? inArray(portfolioChases.conversationId, conversationIds)
            : undefined
        ),
        gt(portfolioChases.expiresAt, new Date(now))
      )
    )
    .returning({ id: portfolioChases.id });
  return ended.length;
}

export async function chaseLooked(chaseId: string, at: number) {
  await db
    .update(portfolioChases)
    .set({ lookedAt: new Date(at) })
    .where(eq(portfolioChases.id, chaseId));
}

// Rights -------------------------------------------------------------------------------------------

/** Everything the investor desk holds of theirs, for "download everything". */
export async function investorDeskForExport(userId: string) {
  const [thesis, portfolio, runs, chases] = await Promise.all([
    readThesis(userId),
    readPortfolio(userId),
    db.select().from(dealFlowRuns).where(eq(dealFlowRuns.userId, userId)),
    db.select().from(portfolioChases).where(eq(portfolioChases.userId, userId)),
  ]);
  return {
    thesis: thesis
      ? {
          words: thesis.words,
          criteria: thesis.criteria,
          updatedAt: thesis.updatedAt,
        }
      : null,
    portfolio,
    dealFlow: await Promise.all(
      runs.map(async (run) => ({
        createdAt: run.createdAt,
        status: run.status,
        decks: (await decksOfRun(run.id)).map((deck) => ({
          fileName: deck.fileName,
          sender: deck.sender,
          subject: deck.subject,
          receivedAt: deck.receivedAt,
          state: deck.state,
          facts: deck.facts,
          outcome: deck.outcome,
        })),
      }))
    ),
    portfolioChases: await Promise.all(
      chases.map(async (chase) => ({
        month: chase.month,
        createdAt: chase.createdAt,
        rows: (await rowsOfChase(chase.id)).map((row) => ({
          company: row.company,
          domain: row.domain,
          subject: row.subject,
          receivedAt: row.receivedAt,
          numbers: row.numbers,
          nudgedAt: row.nudgedAt,
        })),
      }))
    ),
  };
}

/**
 * "Forget X": a deck whose company, sender, file or subject names it goes, and so does a chase's
 * row for a company of that name, a portfolio company, and a thesis that names it. Counted back.
 */
export async function forgetInInvestorDesk(
  userId: string,
  words: readonly string[]
): Promise<DeskForgotten> {
  if (words.length === 0) return { deleted: 0, substringOnly: 0 };
  // A row goes when it names it as a word, never for its letters inside another (ON-FORGET-STORES).
  let substringOnly = 0;
  const names = (...texts: (string | null | undefined)[]) => {
    const match = forgetMatch(texts, words);
    if (match === "substring") substringOnly += 1;
    return match === "word";
  };
  let gone = 0;
  const runs = await db
    .select({ id: dealFlowRuns.id })
    .from(dealFlowRuns)
    .where(eq(dealFlowRuns.userId, userId));
  for (const run of runs) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A person's runs, a handful at most.
    const decks = await decksOfRun(run.id);
    const doomed = decks
      .filter((deck) =>
        names(
          deck.fileName,
          deck.sender,
          deck.subject,
          deck.facts?.company,
          deck.facts?.oneLine
        )
      )
      .map((deck) => deck.id);
    if (doomed.length > 0) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await db.delete(dealFlowDecks).where(inArray(dealFlowDecks.id, doomed));
      gone += doomed.length;
    }
  }
  const chases = await db
    .select({ id: portfolioChases.id })
    .from(portfolioChases)
    .where(eq(portfolioChases.userId, userId));
  for (const chase of chases) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A person's chases, a handful at most.
    const rows = await rowsOfChase(chase.id);
    const doomed = rows
      .filter((row) => names(row.company, row.domain, row.subject))
      .map((row) => row.place);
    if (doomed.length > 0) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await db
        .delete(portfolioChaseRows)
        .where(
          and(
            eq(portfolioChaseRows.chaseId, chase.id),
            inArray(portfolioChaseRows.place, doomed)
          )
        );
      gone += doomed.length;
    }
  }
  const portfolio = await readPortfolio(userId);
  const kept = portfolio.filter(
    (company) => !names(company.name, company.domain)
  );
  if (kept.length !== portfolio.length) {
    gone += portfolio.length - kept.length;
    await savePortfolio(userId, kept);
  }
  const thesis = await readThesis(userId);
  if (thesis && names(thesis.words)) gone += await forgetThesis(userId);
  return { deleted: gone, substringOnly };
}
