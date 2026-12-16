/**
 * The durable record of chains (wave 8, 8A; decisions CH1 onwards): a chain and its steps written
 * with their errand in one step, claimed for a look under a lease as monitors are, each step's
 * end written by whatever ended it, the grants their yes made (N10), and a journal of codes. Every
 * function takes its database handle, and each step is one statement or one short transaction, so
 * every replica can run the conductor.
 */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT, PgUpdateSetSource } from "drizzle-orm/pg-core";
import { chainGrantSchema } from "@core/errands/grants";
import type { GrantDraft, GrantHeld } from "@core/errands/grants";
import {
  chainFindingsSchema,
  findingsText,
  owedDueAt,
  owedOf,
  shownPrice,
} from "@core/errands/machine";
import type {
  ChainItem,
  ChainOwedLine,
  ChainStatus,
} from "@core/errands/machine";
import { chainPlanSchema, wordsAreThePlans } from "@core/errands/plan";
import type { ChainPlan, ChainPlanWords, PlanWord } from "@core/errands/plan";
import { framedCut, isFramedWords } from "@core/control-plane/registry/framed";
import type {
  FramedWords,
  KeptKind,
} from "@core/control-plane/registry/framed";
import {
  keptCount,
  nothingKept,
  piecesOfKinds,
  piecesOfStored,
  storedOf,
  storedWordsSchema,
} from "@core/control-plane/registry/pieces";
import type { KeptWords, SeedPiece } from "@core/control-plane/registry/pieces";
import {
  jsonMentionsTerms,
  jsonStrings,
  jsonWithoutTerms,
  mentionsTerms,
} from "@core/memory/edits";
import {
  chainJournal,
  chainSteps,
  chains,
  errandGrants,
} from "../schema/chains";
import type { ChainJournalCode } from "../schema/chains";
import { offers } from "../schema/errands";
import { backgroundTasks } from "../schema/tasks";
import { createErrandIn } from "./errands";
import type { ErrandRow } from "./errands";
import { keepOffer } from "./offers";
import type { MessagingDatabase } from "./messaging";

export type ChainRow = typeof chains.$inferSelect;
export type ChainStepRow = typeof chainSteps.$inferSelect;

/** A chain's plan as stored, checked against its schema on every read: one this cannot read is not run. */
export function planOf(row: Pick<ChainRow, "plan">): ChainPlan | undefined {
  const parsed = chainPlanSchema.safeParse(row.plan);
  return parsed.success ? parsed.data : undefined;
}

/** A step's findings as stored, or none when they are in a shape this does not know. */
export function findingsOf(row: Pick<ChainStepRow, "findings">) {
  if (row.findings === null) return undefined;
  const parsed = chainFindingsSchema.safeParse(row.findings);
  return parsed.success ? parsed.data : undefined;
}

// A chain's words by their pieces (the cold check on batch 7b's fixes, R2) -----------------------

/**
 * One field of a chain's words: one model's piece, one of our seeds for a plan built in code (the
 * convergence cold check on batch 7b), or none.
 */
function keptPiece(word: PlanWord | undefined) {
  if (word === undefined) return nothingKept();
  return isFramedWords(word)
    ? storedOf([{ framed: word, read: "plan" }])
    : storedOf([{ seed: word.seed }]);
}

/**
 * A chain's words as this store keeps them, from what its writer was handed: their request, the
 * plan's name, and each step's name, what it is told and the page a checkout or a fare opens where
 * what it reads finds none of its own, each one piece of the kind it came in as.
 * A plan built in code comes with no words, and keeps none; words that are not the plan's own,
 * word for word, are refused, so what they said yes to is what its legs read.
 */
function keptWordsOf(input: {
  readonly plan: ChainPlan;
  readonly words: ChainPlanWords | undefined;
}) {
  const { plan, words } = input;
  if (words !== undefined && !wordsAreThePlans(plan, words)) {
    throw new Error("A chain keeps its plan's own words, word for word.");
  }
  return {
    named: keptPiece(words?.label),
    steps: plan.steps.map((_, index) => ({
      named: keptPiece(words?.steps[index]?.label),
      assigned: keptPiece(words?.steps[index]?.told),
      address: keptPiece(words?.steps[index]?.address),
      site: keptPiece(words?.steps[index]?.site),
    })),
  };
}

/**
 * One field of a chain's words, as this store kept it: one piece of its kind, one of our seeds (a
 * plan built in code), a legacy row's, or none.
 */
function fieldOf<TKind extends KeptKind>(kept: KeptWords, kind: TKind) {
  const pieces = piecesOfStored(kept);
  if (pieces === undefined) return { held: "none" } as const;
  if (pieces.some((piece) => "legacy" in piece)) {
    return { held: "legacy" } as const;
  }
  const [only, ...after] = pieces;
  if ("seed" in only && after.length === 0) {
    return { held: "seed", seed: only.seed } as const;
  }
  const [one, ...more] = piecesOfKinds(pieces, [kind]) ?? [];
  return one !== undefined && "framed" in one && more.length === 0
    ? ({ held: "words", words: one.framed } as const)
    : ({ held: "other" } as const);
}

/** A field's words as a step is worded from them: the model's own, or our seed, or none. */
function wordOfField(
  field: ReturnType<typeof fieldOf<"model">>
): FramedWords<"model"> | SeedPiece | undefined {
  if (field.held === "words") return field.words;
  return field.held === "seed" ? field.seed : undefined;
}

/**
 * What a step's leg, its reminder, its draft or its checkout is worded from, as this store kept the
 * chain (the cold check on batch 7b's fixes, R2): their request, the plan's and the step's names as
 * the model wrote them or as our seeds word a plan built in code (the convergence cold check), what
 * the step's leg is told, its reminder says or its draft says, and the page its checkout or fare
 * opens where what it reads found none (0106), each made again of the kind it was kept under. A
 * leg or a card is worded from these alone, never by framing the plan's text, which any file could
 * have written. `kept_before` where any is a legacy piece (a chain kept before 0104), and
 * `no_words` where the plan or the step keeps neither a model's words nor our seed, or a piece no
 * writer here writes (their request as a seed, a page as one): such a step starts nothing. Called
 * on the rows this store reads back (`readChain`, `chainStepAt`), as a step starts.
 */
export function stepWordsOf(
  chain: Pick<ChainRow, "asked" | "named">,
  step: Pick<ChainStepRow, "named" | "assigned" | "address" | "site">
):
  | {
      readonly outcome: "read";
      readonly request: FramedWords<"person"> | undefined;
      readonly planLabel: FramedWords<"model"> | SeedPiece;
      readonly stepLabel: FramedWords<"model"> | SeedPiece;
      readonly told: FramedWords<"model"> | SeedPiece | undefined;
      readonly address: FramedWords<"model"> | undefined;
      readonly site: FramedWords<"model"> | undefined;
    }
  | {
      readonly outcome: "unread";
      readonly reason: "kept_before" | "no_words";
    } {
  const request = fieldOf(chain.asked, "person");
  const planLabel = fieldOf(chain.named, "model");
  const stepLabel = fieldOf(step.named, "model");
  const told = fieldOf(step.assigned, "model");
  const address = fieldOf(step.address, "model");
  const site = fieldOf(step.site, "model");
  const fields = [request, planLabel, stepLabel, told, address, site];
  if (fields.some((field) => field.held === "legacy")) {
    return { outcome: "unread", reason: "kept_before" };
  }
  const planWord = wordOfField(planLabel);
  const stepWord = wordOfField(stepLabel);
  if (
    planWord === undefined ||
    stepWord === undefined ||
    fields.some((field) => field.held === "other") ||
    // Their own words and a page are never a seed of ours.
    [request, address, site].some((field) => field.held === "seed")
  ) {
    return { outcome: "unread", reason: "no_words" };
  }
  return {
    outcome: "read",
    request: request.held === "words" ? request.words : undefined,
    planLabel: planWord,
    stepLabel: stepWord,
    told: wordOfField(told),
    address: address.held === "words" ? address.words : undefined,
    site: site.held === "words" ? site.words : undefined,
  };
}

// Starting ----------------------------------------------------------------------------------------

export interface NewChain {
  readonly conversationId: string;
  readonly userId: string;
  readonly market: string;
  readonly channel: string;
  readonly subjectHash: string;
  readonly plan: ChainPlan;
  /**
   * The plan's words as the model wrote them, framed where `plan_errand`'s call was read, which its
   * legs are worded from; none for a plan built in code, whose job and page steps start no leg.
   */
  readonly words: ChainPlanWords | undefined;
  /**
   * What they asked, in their own words, framed where their turn's record was read, and the sites
   * they named (as `start_task` reads them).
   */
  readonly asked?: FramedWords<"person"> | undefined;
  readonly vouchedHosts?: readonly string[] | undefined;
  readonly estimateMicros: number;
  readonly endsAt: number;
  readonly zone: string | undefined;
  readonly originMessageId?: string | undefined;
  /** The line their [Start] answers, as it was said back. */
  readonly line: string;
  readonly turnKey?: string | undefined;
  readonly now: number;
}

/**
 * A planned chain, its errand with the next #n, its steps, and the offer their [Start] answers, in
 * one transaction. Nothing runs until that offer is taken.
 */
export async function createChain<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, input: NewChain) {
  const kept = keptWordsOf(input);
  // Their words as the leg reads them, cut where the text column always was.
  const asked =
    input.asked === undefined || input.asked.words === ""
      ? undefined
      : framedCut(input.asked, 4000);
  return database.transaction(async (transaction) => {
    const chainId = randomUUID();
    const errand: ErrandRow = await createErrandIn(transaction, {
      conversationId: input.conversationId,
      userId: input.userId,
      market: input.market,
      channel: input.channel,
      subjectHash: input.subjectHash,
      kind: "chain",
      sourceId: chainId,
      label: input.plan.label,
      originMessageId: input.originMessageId,
      now: input.now,
    });
    const at = new Date(input.now);
    const offer = await keepOffer(transaction, {
      conversationId: input.conversationId,
      userId: input.userId,
      market: input.market,
      channel: input.channel,
      errandId: errand.id,
      source: "turn",
      action: "chain",
      label: input.plan.label,
      line: input.line,
      slots: { chain: chainId, place: 0 },
      turnKey: input.turnKey,
      standsMs: 12 * 60 * 60_000,
      now: input.now,
    });
    const [row] = await transaction
      .insert(chains)
      .values({
        id: chainId,
        errandId: errand.id,
        conversationId: input.conversationId,
        userId: input.userId,
        market: input.market,
        channel: input.channel,
        subjectHash: input.subjectHash,
        plan: input.plan,
        named: kept.named,
        request: asked?.words.toWellFormed(),
        asked:
          asked === undefined
            ? nothingKept()
            : storedOf([{ framed: asked, read: "turn" }]),
        vouchedHosts: [...(input.vouchedHosts ?? [])].slice(0, 40),
        status: "planned",
        budgetMicros: 0,
        estimateMicros: input.estimateMicros,
        startOfferId: offer.id,
        zone: input.zone,
        endsAt: new Date(input.endsAt),
        createdAt: at,
        updatedAt: at,
      })
      .returning();
    if (!row) throw new Error("A chain was not written.");
    await transaction.insert(chainSteps).values(
      input.plan.steps.map((step, index) => ({
        chainId,
        place: index + 1,
        kind: step.kind,
        named: kept.steps[index]?.named ?? nothingKept(),
        assigned: kept.steps[index]?.assigned ?? nothingKept(),
        address: kept.steps[index]?.address ?? nothingKept(),
        site: kept.steps[index]?.site ?? nothingKept(),
        updatedAt: at,
      }))
    );
    await transaction.insert(chainJournal).values({
      chainId,
      conversationId: input.conversationId,
      code: "planned",
      count: input.plan.steps.length,
      minor: Math.ceil(input.estimateMicros / 10_000),
      currency: "USD",
      at,
    });
    return { chain: row, errand, offer };
  });
}

/**
 * A changed plan for a chain they already have, by its #n (`errand_update`): the new plan replaces
 * the old one, its steps start again, every grant the old yes made is taken back, and it waits on
 * a new [Start], so a change never runs on a yes to something else.
 */
export async function replaceChainPlan<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly chainId: string;
    readonly plan: ChainPlan;
    /** The new plan's words as the model wrote them (as `createChain` takes them). */
    readonly words: ChainPlanWords | undefined;
    readonly estimateMicros: number;
    readonly endsAt: number;
    readonly zone: string | undefined;
    readonly line: string;
    readonly turnKey?: string | undefined;
    readonly now: number;
  }
) {
  const kept = keptWordsOf(input);
  return database.transaction(async (transaction) => {
    const at = new Date(input.now);
    const [held] = await transaction
      .select()
      .from(chains)
      .where(eq(chains.id, input.chainId))
      .limit(1);
    if (held?.endedAt !== null) return undefined;
    const offer = await keepOffer(transaction, {
      conversationId: held.conversationId,
      userId: held.userId,
      market: held.market,
      channel: held.channel,
      errandId: held.errandId,
      source: "turn",
      action: "chain",
      label: input.plan.label,
      line: input.line,
      slots: { chain: held.id, place: 0 },
      turnKey: input.turnKey,
      standsMs: 12 * 60 * 60_000,
      now: input.now,
    });
    await transaction
      .update(errandGrants)
      .set({ revokedAt: at })
      .where(
        and(eq(errandGrants.chainId, held.id), isNull(errandGrants.revokedAt))
      );
    await transaction.delete(chainSteps).where(eq(chainSteps.chainId, held.id));
    await transaction.insert(chainSteps).values(
      input.plan.steps.map((step, index) => ({
        chainId: held.id,
        place: index + 1,
        kind: step.kind,
        named: kept.steps[index]?.named ?? nothingKept(),
        assigned: kept.steps[index]?.assigned ?? nothingKept(),
        address: kept.steps[index]?.address ?? nothingKept(),
        site: kept.steps[index]?.site ?? nothingKept(),
        updatedAt: at,
      }))
    );
    const [row] = await transaction
      .update(chains)
      .set({
        plan: input.plan,
        named: kept.named,
        status: "planned",
        cursor: 1,
        round: 1,
        wakeAt: null,
        leaseToken: null,
        leaseUntil: null,
        budgetMicros: 0,
        estimateMicros: input.estimateMicros,
        startOfferId: offer.id,
        budgetOfferId: null,
        zone: input.zone,
        endsAt: new Date(input.endsAt),
        updatedAt: at,
      })
      .where(eq(chains.id, held.id))
      .returning();
    await transaction.insert(chainJournal).values({
      chainId: held.id,
      conversationId: held.conversationId,
      code: "planned",
      count: input.plan.steps.length,
      at,
    });
    return row ? { chain: row, offer, steps: held } : undefined;
  });
}

/**
 * Their yes to a planned chain: it runs from now, with the budget they agreed and the grants their
 * yes made, once. A second yes, or one after it was cancelled, starts nothing.
 */
export async function startChain<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly chainId: string;
    readonly budgetMicros: number;
    readonly grants: readonly GrantDraft[];
    readonly offerId: string | undefined;
    readonly wakeAt: number;
    readonly status: "running" | "sleeping";
    readonly now: number;
  }
) {
  return database.transaction(async (transaction) => {
    const at = new Date(input.now);
    const [row] = await transaction
      .update(chains)
      .set({
        status: input.status,
        budgetMicros: input.budgetMicros,
        wakeAt: new Date(input.wakeAt),
        updatedAt: at,
      })
      .where(and(eq(chains.id, input.chainId), eq(chains.status, "planned")))
      .returning();
    if (!row) return undefined;
    if (input.grants.length > 0) {
      await transaction.insert(errandGrants).values(
        input.grants.map((grant) => ({
          chainId: row.id,
          conversationId: row.conversationId,
          userId: row.userId,
          place: grant.place,
          bounds: grant,
          usesLeft: grant.uses,
          offerId: input.offerId,
          expiresAt: new Date(grant.expiresAt),
          createdAt: at,
        }))
      );
    }
    await transaction.insert(chainJournal).values({
      chainId: row.id,
      conversationId: row.conversationId,
      code: "started",
      count: input.grants.length,
      minor: Math.ceil(input.budgetMicros / 10_000),
      currency: "USD",
      at,
    });
    return row;
  });
}

// Reading -------------------------------------------------------------------------------------------

export async function readChain<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, chainId: string) {
  const [row] = await database
    .select()
    .from(chains)
    .where(eq(chains.id, chainId))
    .limit(1);
  return row;
}

export async function chainOfErrand<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, errandId: string) {
  const [row] = await database
    .select()
    .from(chains)
    .where(eq(chains.errandId, errandId))
    .limit(1);
  return row;
}

/** Chains by their ids, with every step of each in order, for a conversation's errands. */
export async function chainsWithSteps<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, chainIds: readonly string[]) {
  if (chainIds.length === 0) return [];
  const [rows, steps] = await Promise.all([
    database
      .select()
      .from(chains)
      .where(inArray(chains.id, [...chainIds])),
    database
      .select()
      .from(chainSteps)
      .where(inArray(chainSteps.chainId, [...chainIds]))
      .orderBy(asc(chainSteps.chainId), asc(chainSteps.place)),
  ]);
  return rows.map((chain) => ({
    chain,
    steps: steps.filter((step) => step.chainId === chain.id),
  }));
}

export async function stepsOfChain<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, chainId: string) {
  return database
    .select()
    .from(chainSteps)
    .where(eq(chainSteps.chainId, chainId))
    .orderBy(asc(chainSteps.place));
}

/** One step of a chain, by its place, as its row stands now. */
export async function chainStepAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly chainId: string; readonly place: number }
) {
  const [step] = await database
    .select()
    .from(chainSteps)
    .where(
      and(
        eq(chainSteps.chainId, input.chainId),
        eq(chainSteps.place, input.place)
      )
    )
    .limit(1);
  return step;
}

/**
 * What a step found, as its row keeps it, read as a leg or an act starts (the cold check on batch
 * 7b's fixes): our record of what its watch or its job found, each item's price as a card shows
 * it, an item kept before its price was kept as shown shown from its figure as then. Nothing of
 * the plan's or the conductor's is in it, so what a card or a reminder is made of is the record's
 * own words.
 */
export async function findingsAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly chainId: string; readonly place: number }
) {
  const step = await chainStepAt(database, input);
  const findings = step === undefined ? undefined : findingsOf(step);
  if (findings === undefined) return undefined;
  return { ...findings, items: findings.items.map(withShownPrice) };
}

/** An item with its price as a card shows it, where only its figure was kept. */
function withShownPrice(item: ChainItem): ChainItem {
  if (item.price !== undefined || item.priceMinor === undefined) return item;
  const shown = shownPrice(item.priceMinor, item.currency);
  return shown === "" ? item : { ...item, price: shown };
}

/**
 * What a step found, laid out as data for the leg that reads it (`findingsText`), as its row keeps
 * it: our record of what was found, read as the leg starts.
 */
export async function foundDataAt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly chainId: string; readonly place: number }
) {
  const step = await chainStepAt(database, input);
  return step === undefined ? undefined : findingsText(findingsOf(step));
}

/** The chain step a task tree is a leg of, by its root. */
export async function stepOfTask<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, rootId: string) {
  const [step] = await database
    .select()
    .from(chainSteps)
    .where(eq(chainSteps.taskId, rootId))
    .limit(1);
  return step;
}

/** The chain step a monitor is the watch of. */
export async function stepOfMonitor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, monitorId: string) {
  const [step] = await database
    .select()
    .from(chainSteps)
    .where(eq(chainSteps.monitorId, monitorId))
    .limit(1);
  return step;
}

/**
 * The task tree a chain's leg started under this key, if one did: a look that died between making
 * the task and writing it on its step finds it here, and never starts a second (CH3).
 */
export async function taskOfOrigin<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, originTurnKey: string) {
  const [row] = await database
    .select()
    .from(backgroundTasks)
    .where(
      and(
        eq(backgroundTasks.originTurnKey, originTurnKey),
        eq(backgroundTasks.id, backgroundTasks.rootId)
      )
    )
    .limit(1);
  return row;
}

/** Of these monitors, those a chain holds as one of its steps: no errand of their own (CH3). */
export async function monitorsOfChains<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  monitorIds: readonly string[]
): Promise<ReadonlySet<string>> {
  if (monitorIds.length === 0) return new Set();
  const rows = await database
    .select({ monitorId: chainSteps.monitorId })
    .from(chainSteps)
    .where(inArray(chainSteps.monitorId, [...monitorIds]));
  return new Set(rows.flatMap(({ monitorId }) => monitorId ?? []));
}

// Leases ----------------------------------------------------------------------------------------------

const looked: readonly ChainStatus[] = ["running", "waiting", "sleeping"];

/** Due chains, each under a lease of its own; one whose replica died is free once its lease ends. */
export async function claimDueChains<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly now: number;
    readonly limit: number;
    readonly leaseMs: number;
  }
) {
  const now = new Date(input.now);
  const due = database
    .select({ id: chains.id })
    .from(chains)
    .where(
      and(
        or(
          and(
            inArray(chains.status, [...looked]),
            isNotNull(chains.wakeAt),
            lte(chains.wakeAt, now)
          ),
          // A line it owes them is due, whatever its own clock says, ended or not (CH16).
          and(isNotNull(chains.owedAt), lte(chains.owedAt, now))
        ),
        or(isNull(chains.leaseUntil), lt(chains.leaseUntil, now))
      )
    )
    .orderBy(sql`least(${chains.wakeAt}, ${chains.owedAt})`)
    .limit(input.limit)
    .for("update", { skipLocked: true });
  const token = randomUUID();
  const rows = await database
    .update(chains)
    .set({
      leaseToken: token,
      leaseUntil: new Date(input.now + input.leaseMs),
    })
    .where(inArray(chains.id, due))
    .returning();
  return rows.map((row) => ({ chain: row, token }));
}

/** Planned chains said back before this time, whose [Start] may have lapsed unanswered. */
export async function plannedBefore<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly before: Date; readonly limit: number }
) {
  return database
    .select()
    .from(chains)
    .where(
      and(eq(chains.status, "planned"), lt(chains.createdAt, input.before))
    )
    .orderBy(asc(chains.createdAt))
    .limit(input.limit);
}

/**
 * What a look came to, written only by the lease holder. A pause or a cancel they made while it
 * was being looked at stands: a status of theirs is never written over by the conductor.
 */
export async function releaseChain<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly chainId: string;
    readonly token: string;
    readonly now: number;
    readonly status?: ChainStatus | undefined;
    readonly cursor?: number | undefined;
    readonly round?: number | undefined;
    readonly wakeAt?: number | null | undefined;
    /** What it still owes them, as the look left it. */
    readonly owed?: readonly ChainOwedLine[] | undefined;
  }
) {
  const at = new Date(input.now);
  const change: PgUpdateSetSource<typeof chains> = {
    leaseToken: null,
    leaseUntil: null,
    updatedAt: at,
  };
  if (input.status !== undefined) {
    change.status = sql`case when ${chains.status} in ('paused', 'cancelled') then ${chains.status} else ${input.status}::text end`;
    if (
      input.status === "done" ||
      input.status === "failed" ||
      input.status === "cancelled"
    ) {
      change.endedAt = sql`coalesce(${chains.endedAt}, ${at.toISOString()}::timestamptz)`;
    }
  }
  if (input.cursor !== undefined) change.cursor = input.cursor;
  if (input.round !== undefined) change.round = input.round;
  if (input.wakeAt !== undefined) {
    change.wakeAt = input.wakeAt === null ? null : new Date(input.wakeAt);
  }
  if (input.owed !== undefined) {
    const due = owedDueAt(input.owed);
    change.owed = [...input.owed];
    // A chain they paused says nothing it owes until they resume it.
    change.owedAt =
      due === undefined
        ? null
        : sql`case when ${chains.status} = 'paused' then null else ${new Date(due).toISOString()}::timestamptz end`;
  }
  const rows = await database
    .update(chains)
    .set(change)
    .where(
      and(eq(chains.id, input.chainId), eq(chains.leaseToken, input.token))
    )
    .returning({ id: chains.id });
  return rows.length > 0;
}

/**
 * Wake a chain at once: an event happened that its next look should see. One asleep until a time
 * (a wait, its next round) keeps that time: no event moves a clock it set.
 */
export async function wakeChainRow<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly chainId: string; readonly now: number }
) {
  await database
    .update(chains)
    .set({ wakeAt: new Date(input.now), updatedAt: new Date(input.now) })
    .where(
      and(
        eq(chains.id, input.chainId),
        inArray(chains.status, ["running", "waiting"])
      )
    );
}

/** Their pause, resume or cancel, which wins over whatever the conductor is doing. */
export async function setChainStatusByThem<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly chainId: string;
    readonly from: readonly ChainStatus[];
    readonly to: ChainStatus;
    readonly wakeAt?: number | undefined;
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  const ends =
    input.to === "done" || input.to === "failed" || input.to === "cancelled";
  // Stopped by them, it owes nothing more; paused, what it owes waits for their resume (CH16).
  const owing = ends
    ? { owed: [], owedAt: null }
    : input.to === "paused"
      ? { owedAt: null }
      : {
          owedAt: sql`case when jsonb_array_length(${chains.owed}) > 0 then ${at.toISOString()}::timestamptz else null end`,
        };
  const [row] = await database
    .update(chains)
    .set({
      status: input.to,
      updatedAt: at,
      wakeAt: input.wakeAt === undefined ? undefined : new Date(input.wakeAt),
      endedAt: ends ? at : undefined,
      leaseToken: null,
      leaseUntil: null,
      ...owing,
    })
    .where(
      and(eq(chains.id, input.chainId), inArray(chains.status, [...input.from]))
    )
    .returning();
  return row;
}

/** A step's own record changed: its status, what holds it, what it found. */
export async function updateChainStep<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly chainId: string;
    readonly place: number;
    readonly set: Partial<
      Pick<
        ChainStepRow,
        | "status"
        | "outcome"
        | "legs"
        | "taskId"
        | "monitorId"
        | "offerId"
        | "scheduleId"
        | "findings"
        | "carry"
        | "told"
        | "toldMinor"
        | "wakeAt"
        | "startedAt"
        | "endedAt"
      >
    >;
    /** Only from these, so a step two looks race for is moved once. */
    readonly from?: readonly ChainStepRow["status"][] | undefined;
    readonly now: number;
  }
) {
  const rows = await database
    .update(chainSteps)
    .set({ ...input.set, updatedAt: new Date(input.now) })
    .where(
      and(
        eq(chainSteps.chainId, input.chainId),
        eq(chainSteps.place, input.place),
        input.from === undefined
          ? undefined
          : inArray(chainSteps.status, [...input.from])
      )
    )
    .returning();
  return rows[0];
}

/** A new round of a chain that repeats: every step back to the start, with what it told kept. */
export async function resetChainRound<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly chainId: string; readonly now: number }
) {
  await database
    .update(chainSteps)
    .set({
      status: "pending",
      outcome: null,
      legs: 0,
      taskId: null,
      offerId: null,
      findings: null,
      carry: null,
      wakeAt: null,
      startedAt: null,
      endedAt: null,
      updatedAt: new Date(input.now),
    })
    .where(eq(chainSteps.chainId, input.chainId));
}

/** What a leg spent, added to the errand's envelope (N11). */
export async function addChainSpend<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly chainId: string; readonly micros: number }
) {
  if (input.micros <= 0) return;
  await database
    .update(chains)
    .set({ spentMicros: sql`${chains.spentMicros} + ${input.micros}` })
    .where(eq(chains.id, input.chainId));
}

/** The question that asks to spend more, kept on the chain while it stands (N11). */
export async function setBudgetOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly chainId: string; readonly offerId: string | null }
) {
  await database
    .update(chains)
    .set({ budgetOfferId: input.offerId })
    .where(eq(chains.id, input.chainId));
}

/** Their yes to spend more: the envelope grows by this much (N11). */
export async function raiseChainBudget<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly chainId: string; readonly micros: number }
) {
  await database
    .update(chains)
    .set({ budgetMicros: sql`${chains.budgetMicros} + ${input.micros}` })
    .where(eq(chains.id, input.chainId));
}

// Grants (N10) --------------------------------------------------------------------------------------

export type GrantRow = typeof errandGrants.$inferSelect;

/** A grant as `grantCovers` reads it, or none when its row is in a shape this does not know. */
export function grantHeldOf(row: GrantRow): GrantHeld | undefined {
  const bounds = chainGrantSchema.safeParse(row.bounds);
  if (!bounds.success) return undefined;
  return {
    ...bounds.data,
    usesLeft: row.usesLeft,
    revokedAt: row.revokedAt?.getTime(),
  };
}

export async function grantsOfChain<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, chainId: string) {
  return database
    .select()
    .from(errandGrants)
    .where(eq(errandGrants.chainId, chainId))
    .orderBy(asc(errandGrants.place));
}

/** One use of a grant, taken once whoever reads it first. False when none was left. */
export async function takeGrantUse<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly grantId: string; readonly now: number }
) {
  const at = new Date(input.now);
  const rows = await database
    .update(errandGrants)
    .set({ usesLeft: sql`${errandGrants.usesLeft} - 1`, usedAt: at })
    .where(
      and(
        eq(errandGrants.id, input.grantId),
        isNull(errandGrants.revokedAt),
        sql`${errandGrants.usesLeft} > 0`,
        sql`${errandGrants.expiresAt} > ${at.toISOString()}::timestamptz`
      )
    )
    .returning({ id: errandGrants.id });
  return rows.length > 0;
}

/** Every grant of a chain taken back: a cancel, a change to its plan, "forget it". */
export async function revokeGrants<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly chainId: string; readonly now: number }
) {
  await database
    .update(errandGrants)
    .set({ revokedAt: new Date(input.now) })
    .where(
      and(
        eq(errandGrants.chainId, input.chainId),
        isNull(errandGrants.revokedAt)
      )
    );
}

// The journal ---------------------------------------------------------------------------------------

export async function noteChain<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly chainId: string;
    readonly conversationId: string;
    readonly code: ChainJournalCode;
    readonly place?: number | undefined;
    readonly count?: number | undefined;
    readonly minor?: number | undefined;
    readonly currency?: string | undefined;
    readonly said?: boolean | undefined;
    readonly now: number;
  }
) {
  await database.insert(chainJournal).values({
    chainId: input.chainId,
    conversationId: input.conversationId,
    code: input.code,
    place: input.place,
    count: input.count,
    minor: input.minor,
    currency: input.currency,
    said: input.said ?? false,
    at: new Date(input.now),
  });
}

/** A conversation's journal since a time, oldest first: what the morning digest reads. */
export async function journalSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly since: Date }
) {
  return database
    .select()
    .from(chainJournal)
    .where(
      and(
        eq(chainJournal.conversationId, input.conversationId),
        gte(chainJournal.at, input.since)
      )
    )
    .orderBy(asc(chainJournal.at));
}

// Rights: forgetting, export and retention ----------------------------------------------------------

/** A plan with no words in it at all, for one whose words could not be taken out one by one. */
const wordlessPlan: ChainPlan = {
  label: "…",
  steps: [{ kind: "tell", label: "…" }],
};

/**
 * A plan with these words taken out of every one of its own strings, its keys and form kept, then
 * read back by its schema; one that no longer reads keeps no words. Never a replace over its JSON
 * text, where a line break is "\" and "n" and the word after it was missed (H6).
 */
function planWithout(plan: ChainPlan, terms: readonly string[]): ChainPlan {
  const read = chainPlanSchema.safeParse(
    jsonWithoutTerms(JSON.stringify(plan), terms)
  );
  return read.success ? read.data : wordlessPlan;
}

/**
 * Whether a chain's own words name a term: its plan, their request, and every field it keeps by its
 * pieces (0104, 0106), its steps' among them, each read past its escapes (H6). The pieces are read
 * too, so a chain whose plan an older release scrubbed while its pieces stayed (a forget run by the
 * old image on the new schema, during a deploy or a rollback) is found when they say it again.
 */
function chainHolds(
  row: ChainRow,
  steps: readonly ChainStepRow[],
  terms: readonly string[]
) {
  return (
    jsonMentionsTerms(JSON.stringify(row.plan), terms) ||
    mentionsTerms(row.request ?? "", terms) ||
    jsonMentionsTerms(JSON.stringify(row.named), terms) ||
    jsonMentionsTerms(JSON.stringify(row.asked), terms) ||
    steps.some(
      (step) =>
        jsonMentionsTerms(JSON.stringify(step.named), terms) ||
        jsonMentionsTerms(JSON.stringify(step.assigned), terms) ||
        jsonMentionsTerms(JSON.stringify(step.address), terms) ||
        jsonMentionsTerms(JSON.stringify(step.site), terms)
    )
  );
}

/**
 * Whether a chain still keeps a word: its plan's own (one a forget left with none is `wordlessPlan`),
 * their request, a field it keeps by its pieces, or a step's pieces, findings or carried words. One
 * a forget already ended without words has none to lose (its cold check on registry 7b, PRG293).
 */
function keepsWords(row: ChainRow, steps: readonly ChainStepRow[]) {
  return (
    !isDeepStrictEqual(row.plan, wordlessPlan) ||
    row.request !== null ||
    keptCount(row.named) > 0 ||
    keptCount(row.asked) > 0 ||
    steps.some(
      (step) =>
        keptCount(step.named) > 0 ||
        keptCount(step.assigned) > 0 ||
        keptCount(step.address) > 0 ||
        keptCount(step.site) > 0 ||
        step.findings !== null ||
        step.carry !== null
    )
  );
}

/**
 * "Forget X" (rule 8; wave 6's `forgetting.ts`): a chain whose plan holds X ends, its grants are
 * taken back, and X comes out of its plan; a step's findings or carried words that hold X go, and
 * so does a line it still owes them that holds X. The
 * ids of the chains it ended, so the caller can stop their work and their watches.
 */
export async function forgetInChains<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly terms: readonly string[];
    readonly now: number;
  }
) {
  if (input.terms.length === 0) return [];
  const rows = await database
    .select()
    .from(chains)
    .where(eq(chains.userId, input.userId));
  const ended: ChainRow[] = [];
  const at = new Date(input.now);
  /* oxlint-disable eslint/no-await-in-loop -- One chain at a time, each in its own short steps. */
  for (const row of rows) {
    const steps = await stepsOfChain(database, row.id);
    // Their request is about it too, and so is every field the chain keeps by its pieces.
    const planHolds = chainHolds(row, steps, input.terms);
    for (const step of steps) {
      const holds =
        jsonMentionsTerms(JSON.stringify(step.findings), input.terms) ||
        mentionsTerms(step.carry ?? "", input.terms);
      // A chain about it has its steps' words go whole below; another loses what a step found.
      if (!planHolds && holds) {
        await database
          .update(chainSteps)
          .set({ findings: null, carry: null, updatedAt: at })
          .where(
            and(
              eq(chainSteps.chainId, row.id),
              eq(chainSteps.place, step.place)
            )
          );
      }
    }
    const owed = owedOf(row.owed);
    const keptOwed = owed.filter(
      ({ text }) => !mentionsTerms(text, input.terms)
    );
    if (!planHolds && keptOwed.length < owed.length) {
      const due = owedDueAt(keptOwed);
      await database
        .update(chains)
        .set({
          owed: keptOwed,
          owedAt: due === undefined ? null : new Date(due),
          updatedAt: at,
        })
        .where(eq(chains.id, row.id));
    }
    if (!planHolds) continue;
    const held = planOf(row);
    // Its errand's label is scrubbed with every other errand's (`forgetInErrandRows`).
    await endChainWithoutWords(database, {
      chainId: row.id,
      plan: held ? planWithout(held, input.terms) : wordlessPlan,
      // A grant whose bounds name it goes whole: revoked, it would still name the site in their
      // export (cold audit 318). The chain is cancelled, so nothing will look for it again.
      grantGoes: (bounds) =>
        jsonMentionsTerms(JSON.stringify(bounds), input.terms),
      now: input.now,
    });
    if (row.endedAt === null) ended.push(row);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return ended;
}

/**
 * A chain whose words went (a forget about it, or a stretch they were written in): it ends, its plan
 * keeps only what `plan` leaves, every field it keeps by its pieces and every word of its steps (what
 * they are told, what they found, what a leg carries) go, so no leg of it is worded again, and its
 * grants are taken back, those `grantGoes` names deleted whole.
 */
async function endChainWithoutWords<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly chainId: string;
    readonly plan: ChainPlan;
    readonly grantGoes: (
      bounds: (typeof errandGrants.$inferSelect)["bounds"]
    ) => boolean;
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  await database
    .update(chainSteps)
    .set({
      findings: null,
      carry: null,
      named: nothingKept(),
      assigned: nothingKept(),
      address: nothingKept(),
      site: nothingKept(),
      updatedAt: at,
    })
    .where(eq(chainSteps.chainId, input.chainId));
  await database
    .update(chains)
    .set({
      plan: input.plan,
      named: nothingKept(),
      request: null,
      asked: nothingKept(),
      owed: [],
      owedAt: null,
      status: sql`case when ${chains.status} in ('done', 'failed', 'cancelled') then ${chains.status} else 'cancelled' end`,
      endedAt: sql`coalesce(${chains.endedAt}, ${at.toISOString()}::timestamptz)`,
      wakeAt: null,
      updatedAt: at,
    })
    .where(eq(chains.id, input.chainId));
  await revokeGrants(database, { chainId: input.chainId, now: input.now });
  const going = (
    await database
      .select({ id: errandGrants.id, bounds: errandGrants.bounds })
      .from(errandGrants)
      .where(eq(errandGrants.chainId, input.chainId))
  ).flatMap((grant) => (input.grantGoes(grant.bounds) ? [grant.id] : []));
  if (going.length > 0) {
    await database.delete(errandGrants).where(inArray(errandGrants.id, going));
  }
}

/** Where a stretch's forget or incognito's end looks: whose, which chat, and when words were written. */
interface WrittenStretch {
  readonly userId: string;
  /** This conversation's alone, or every one of theirs. */
  readonly conversationId?: string | undefined;
  readonly from: Date;
  /** Where a held incognito window ended: nothing written after it goes (finding 120). */
  readonly until?: Date | undefined;
  /** Only rows made before this: incognito's end takes the rows made in its window whole. */
  readonly madeBefore?: Date | undefined;
}

/**
 * Their chains whose plan or request was written in a stretch (made in it, or a word written into it
 * in it, planned again; a forget writes none, PRG293), by `words_at` (0107), whichever image wrote
 * them.
 */
async function chainsWrittenSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, input: WrittenStretch) {
  return database
    .select()
    .from(chains)
    .where(
      and(
        eq(chains.userId, input.userId),
        input.conversationId === undefined
          ? undefined
          : eq(chains.conversationId, input.conversationId),
        input.madeBefore === undefined
          ? undefined
          : lt(chains.createdAt, input.madeBefore),
        gte(chains.wordsAt, input.from),
        input.until === undefined ? undefined : lte(chains.wordsAt, input.until)
      )
    );
}

/**
 * A stretch's forget ("since", "this conversation", "forget everything") and incognito's end in
 * their chains (the convergence cold check on registry 7b, item 4): a chain whose plan or their
 * request was written in the stretch ends with every word it keeps gone (`endChainWithoutWords`): its
 * plan keeps no words, or with terms only loses them, its grants are taken back and deleted, and with
 * terms only a chain whose words say one goes. A step of a chain that goes on, whose findings or
 * carried words were written in the stretch, loses those, as "forget X" takes a step's. The chains it
 * ended that were still going, for the caller to stop their watches and legs; how many chains lost
 * their words; and how many steps lost what they found.
 */
export async function forgetChainsWrittenSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: WrittenStretch & {
    readonly terms: readonly string[];
    readonly now: number;
  }
) {
  const { terms } = input;
  const ended: ChainRow[] = [];
  const gone = new Set<string>();
  /* oxlint-disable eslint/no-await-in-loop -- One chain at a time, each in its own short steps. */
  for (const row of await chainsWrittenSince(database, input)) {
    const steps = await stepsOfChain(database, row.id);
    if (terms.length > 0 && !chainHolds(row, steps, terms)) continue;
    // A chain a forget already ended without words has none to lose: it is not counted again.
    if (!keepsWords(row, steps)) continue;
    const held = planOf(row);
    await endChainWithoutWords(database, {
      chainId: row.id,
      plan:
        terms.length > 0 && held !== undefined
          ? planWithout(held, terms)
          : wordlessPlan,
      grantGoes: (bounds) =>
        terms.length === 0 || jsonMentionsTerms(JSON.stringify(bounds), terms),
      now: input.now,
    });
    gone.add(row.id);
    if (row.endedAt === null) ended.push(row);
  }
  const found = await database
    .select({
      chainId: chainSteps.chainId,
      place: chainSteps.place,
      findings: chainSteps.findings,
      carry: chainSteps.carry,
    })
    .from(chainSteps)
    .innerJoin(chains, eq(chains.id, chainSteps.chainId))
    .where(
      and(
        eq(chains.userId, input.userId),
        input.conversationId === undefined
          ? undefined
          : eq(chains.conversationId, input.conversationId),
        gte(chainSteps.wordsAt, input.from),
        input.until === undefined
          ? undefined
          : lte(chainSteps.wordsAt, input.until),
        or(isNotNull(chainSteps.findings), isNotNull(chainSteps.carry))
      )
    );
  let steps = 0;
  for (const step of found) {
    if (gone.has(step.chainId)) continue;
    if (
      terms.length > 0 &&
      !jsonMentionsTerms(JSON.stringify(step.findings), terms) &&
      !mentionsTerms(step.carry ?? "", terms)
    ) {
      continue;
    }
    await database
      .update(chainSteps)
      .set({ findings: null, carry: null, updatedAt: new Date(input.now) })
      .where(
        and(
          eq(chainSteps.chainId, step.chainId),
          eq(chainSteps.place, step.place)
        )
      );
    steps += 1;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { ended, cleared: gone.size, steps };
}

/** The fields a chain keeps by their pieces, as a pass that clears some of them sets them. */
type ChainFieldsKept = Partial<Pick<ChainRow, "named" | "asked">>;
type StepFieldsKept = Partial<
  Pick<ChainStepRow, "named" | "assigned" | "address" | "site">
>;

/**
 * Whether a field of a chain keeps only words its row's own text still holds: each piece's words, a
 * legacy row's, and the words a seed's slots keep, as the row stores them (read through the stored
 * schema, which makes no words again); a field in a shape this version does not read holds none.
 */
function heldBy(kept: KeptWords, text: string) {
  const raw: unknown = kept;
  if (JSON.stringify(raw) === "[]") return true;
  const read = storedWordsSchema.safeParse(raw);
  return (
    read.success &&
    read.data.every((piece) =>
      "words" in piece
        ? text.includes(piece.words)
        : "legacy" in piece
          ? text.includes(piece.legacy)
          : Object.values(piece.values).every(
              (value) =>
                !(value instanceof Object) || text.includes(value.words)
            )
    )
  );
}

/**
 * The second pass of a forget an older image ran on this schema, during a deploy or a rollback (the
 * convergence cold check on registry 7b, item 4): its forget scrubbed a chain's plan and nulled their
 * request, its replan wrote a new plan, and neither knew the fields kept by their pieces (0104,
 * 0106), which still held the words. Each field of a chain that words went out of since `since`
 * (`words_cut_at`, which the table stamps whoever writes: a forget writes no words, so `words_at`
 * never moves for one, PRG293) that keeps a word its row's own text no longer holds (their request
 * for theirs; the plan's own strings for the plan's name and every step's) is cleared whole, so it
 * words no leg and no export. The retention schedule runs it (`clearKeptWordsTheirTextLeft`). How
 * many fields it cleared.
 */
export async function clearChainWordsTheirTextLeft<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly since: Date;
    /** Whose rows counsel's hold keeps as they are. */
    readonly heldUsers: readonly string[];
  }
) {
  const rows = await database
    .select()
    .from(chains)
    .where(
      and(
        gte(chains.wordsCutAt, input.since),
        input.heldUsers.length === 0
          ? undefined
          : notInArray(chains.userId, [...input.heldUsers])
      )
    );
  let cleared = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A day's few chains, one after another. */
  for (const row of rows) {
    const planText = jsonStrings(JSON.stringify(row.plan)).join("\n");
    const set: ChainFieldsKept = {};
    if (!heldBy(row.asked, row.request ?? "")) set.asked = nothingKept();
    if (!heldBy(row.named, planText)) set.named = nothingKept();
    if (Object.keys(set).length > 0) {
      await database.update(chains).set(set).where(eq(chains.id, row.id));
      cleared += Object.keys(set).length;
    }
    for (const step of await stepsOfChain(database, row.id)) {
      const stale: StepFieldsKept = {};
      if (!heldBy(step.named, planText)) stale.named = nothingKept();
      if (!heldBy(step.assigned, planText)) stale.assigned = nothingKept();
      if (!heldBy(step.address, planText)) stale.address = nothingKept();
      if (!heldBy(step.site, planText)) stale.site = nothingKept();
      const fields = Object.keys(stale).length;
      if (fields === 0) continue;
      await database
        .update(chainSteps)
        .set(stale)
        .where(
          and(eq(chainSteps.chainId, row.id), eq(chainSteps.place, step.place))
        );
      cleared += fields;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return cleared;
}

/** What a person's export carries of their chains: plans, steps, grants and the journal. */
export async function chainsForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const rows = await database
    .select()
    .from(chains)
    .where(eq(chains.conversationId, conversationId))
    .orderBy(asc(chains.createdAt));
  const ids = rows.map(({ id }) => id);
  if (ids.length === 0) return [];
  const [steps, grants, journal] = await Promise.all([
    database
      .select()
      .from(chainSteps)
      .where(inArray(chainSteps.chainId, ids))
      .orderBy(asc(chainSteps.place)),
    database
      .select()
      .from(errandGrants)
      .where(inArray(errandGrants.chainId, ids)),
    database
      .select()
      .from(chainJournal)
      .where(inArray(chainJournal.chainId, ids))
      .orderBy(desc(chainJournal.at))
      .limit(500),
  ]);
  return rows.map((row) => ({
    id: row.id,
    errandId: row.errandId,
    status: row.status,
    plan: row.plan,
    createdAt: row.createdAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
    budgetMicros: row.budgetMicros,
    spentMicros: row.spentMicros,
    owed: owedOf(row.owed).map(({ text, at }) => ({
      text,
      at: new Date(at).toISOString(),
    })),
    steps: steps
      .filter((step) => step.chainId === row.id)
      .map((step) => ({
        place: step.place,
        kind: step.kind,
        status: step.status,
        outcome: step.outcome,
        findings: step.findings,
      })),
    grants: grants
      .filter((grant) => grant.chainId === row.id)
      .map((grant) => ({
        place: grant.place,
        bounds: grant.bounds,
        usesLeft: grant.usesLeft,
        expiresAt: grant.expiresAt.toISOString(),
        revokedAt: grant.revokedAt?.toISOString() ?? null,
      })),
    journal: journal
      .filter((entry) => entry.chainId === row.id)
      .map((entry) => ({
        code: entry.code,
        place: entry.place,
        count: entry.count,
        at: entry.at.toISOString(),
      })),
  }));
}

/** The offer a chain's step asked with, when it is still the step's. */
export async function offerStateOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, offerId: string) {
  const [row] = await database
    .select({
      state: offers.state,
      expiresAt: offers.expiresAt,
      answeredAt: offers.answeredAt,
    })
    .from(offers)
    .where(eq(offers.id, offerId))
    .limit(1);
  return row;
}
