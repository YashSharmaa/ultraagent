/**
 * Automations, their runs and the weekly recap's choice, on any replica (decisions AT1 to AT14).
 * A spec is checked against `automationSpecSchema` on every read, and a row this code cannot read
 * is never run. Due ones are claimed under a lease, so every replica can sweep at once and none runs
 * twice; a lease whose replica died frees the row once it runs out. Ten live ones a person, counted
 * under an advisory lock on the person. Nothing here holds words a page or a mail wrote: a run's
 * line is code's own, from figures it read.
 */
import { randomUUID } from "node:crypto";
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
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT, PgUpdateSetSource } from "drizzle-orm/pg-core";
import {
  automationLimits,
  automationSpecSchema,
  automationStateSchema,
} from "@core/automations/model";
import type {
  AutomationSpec,
  AutomationState,
  AutomationStatus,
  RunOutcome,
  RunTrigger,
} from "@core/automations/model";
import { jsonMentionsTerms, mentionsTerms } from "@core/memory/edits";
import {
  automationRuns,
  automations,
  recapChoices,
} from "../schema/automations";
import { errands } from "../schema/errands";
import { liveLocations } from "../schema/living";
import { monitors } from "../schema/monitors";
import { userProfiles } from "../schema/workspaces";
import type { MessagingDatabase } from "./messaging";

type Database<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> = MessagingDatabase<TQuery, TSchema>;

type AutomationRow = typeof automations.$inferSelect;
export type AutomationRunRow = typeof automationRuns.$inferSelect;

/** A row as code reads it, or nothing when its spec is in a shape this does not know. */
function parseAutomation(row: AutomationRow) {
  const spec = automationSpecSchema.safeParse(row.spec);
  if (!spec.success) return undefined;
  const state = automationStateSchema.safeParse(row.state);
  return {
    ...row,
    spec: spec.data,
    state: state.success ? state.data : {},
  };
}
export type Automation = NonNullable<ReturnType<typeof parseAutomation>>;

const live: AutomationStatus[] = ["active", "paused"];

/** A next step a run waits on their tap for: exactly what it will add to their calendar. */
export interface RunStep {
  readonly kind: "calendar";
  readonly title: string;
  /** The day, YYYY-MM-DD. */
  readonly day: string;
  /** "HH:MM" where it starts, when the fare's page said. */
  readonly departs?: string | undefined;
  readonly zone: string;
}

export async function createAutomation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id?: string | undefined;
    readonly conversationId: string;
    readonly userId: string;
    readonly market: string;
    readonly channel: string;
    readonly subjectHash: string;
    readonly label: string;
    readonly spec: AutomationSpec;
    readonly state?: AutomationState | undefined;
    readonly nextRunAt: number | undefined;
    readonly expiresAt: number;
    readonly now: number;
  }
) {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`automations:${input.userId}`}))`
    );
    const [held] = await transaction
      .select({ count: sql<number>`count(*)::int` })
      .from(automations)
      .where(
        and(
          eq(automations.userId, input.userId),
          inArray(automations.status, live)
        )
      );
    const count = held?.count ?? 0;
    if (count >= automationLimits.perPerson) {
      return { outcome: "full" as const, count };
    }
    const at = new Date(input.now);
    const [row] = await transaction
      .insert(automations)
      .values({
        id: input.id ?? randomUUID(),
        conversationId: input.conversationId,
        userId: input.userId,
        market: input.market,
        channel: input.channel,
        subjectHash: input.subjectHash,
        kind: input.spec.kind,
        label: input.label,
        spec: input.spec,
        state: input.state ?? {},
        nextRunAt:
          input.nextRunAt === undefined ? null : new Date(input.nextRunAt),
        expiresAt: new Date(input.expiresAt),
        createdAt: at,
        updatedAt: at,
      })
      .returning();
    const automation = row ? parseAutomation(row) : undefined;
    if (!automation) throw new Error("The automation was not kept.");
    return { outcome: "made" as const, automation };
  });
}

export async function readAutomation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(automations)
    .where(eq(automations.id, id))
    .limit(1);
  return row ? parseAutomation(row) : undefined;
}

/** A conversation's automations, newest first: live ones, or those named. */
export async function automationsOfConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly ids?: readonly string[] | undefined;
    readonly liveOnly?: boolean | undefined;
  }
) {
  if (input.ids?.length === 0) return [];
  const rows = await database
    .select()
    .from(automations)
    .where(
      and(
        eq(automations.conversationId, input.conversationId),
        input.ids === undefined
          ? undefined
          : inArray(automations.id, [...input.ids]),
        input.liveOnly === true ? inArray(automations.status, live) : undefined
      )
    )
    .orderBy(desc(automations.createdAt));
  return rows.flatMap((row) => parseAutomation(row) ?? []);
}

/** The one an id's first eight characters name, in that conversation. */
export async function automationByShortId<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly short: string }
) {
  if (!/^[0-9a-f]{8}$/u.test(input.short)) return undefined;
  const [row] = await database
    .select()
    .from(automations)
    .where(
      and(
        eq(automations.conversationId, input.conversationId),
        sql`${automations.id}::text like ${`${input.short}%`}`
      )
    )
    .limit(1);
  return row ? parseAutomation(row) : undefined;
}

/**
 * Due automations, each claimed under a lease of its own, oldest due first. A claim whose replica
 * died is free again once its lease has run out.
 */
export async function claimDueAutomations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly now: number;
    readonly limit: number;
    readonly leaseMs: number;
    /**
     * Only those whose read step is a recipe (true), or only the rest (false). A recipe runs in a
     * machine for up to minutes, so its sweep is its own and never holds a fare check (HX83).
     */
    readonly codeReads?: boolean | undefined;
  }
) {
  const now = new Date(input.now);
  const readsCode = sql`coalesce(${automations.spec} -> 'read' ->> 'kind', '') = 'code'`;
  const due = database
    .select({ id: automations.id })
    .from(automations)
    .where(
      and(
        eq(automations.status, "active"),
        lte(automations.nextRunAt, now),
        or(isNull(automations.leaseUntil), lt(automations.leaseUntil, now)),
        input.codeReads === undefined
          ? undefined
          : input.codeReads
            ? readsCode
            : sql`not (${readsCode})`
      )
    )
    .orderBy(asc(automations.nextRunAt))
    .limit(input.limit)
    .for("update", { skipLocked: true });
  const token = randomUUID();
  const rows = await database
    .update(automations)
    .set({
      leaseToken: token,
      leaseUntil: new Date(input.now + input.leaseMs),
    })
    .where(inArray(automations.id, due))
    .returning();
  return rows.map((row) => ({ row, automation: parseAutomation(row), token }));
}

/**
 * One automation, claimed now whatever its time: a [Run now], or a place that a new point may have
 * moved. Undefined when another holds it, or it is not live.
 */
export async function claimAutomationNow<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly now: number;
    readonly leaseMs: number;
    /** A paused one may run when they ask it to, and only then. */
    readonly evenPaused?: boolean | undefined;
  }
) {
  const now = new Date(input.now);
  const token = randomUUID();
  const [row] = await database
    .update(automations)
    .set({
      leaseToken: token,
      leaseUntil: new Date(input.now + input.leaseMs),
    })
    .where(
      and(
        eq(automations.id, input.id),
        input.evenPaused === true
          ? inArray(automations.status, live)
          : eq(automations.status, "active"),
        or(isNull(automations.leaseUntil), lt(automations.leaseUntil, now))
      )
    )
    .returning();
  if (!row) return undefined;
  return { automation: parseAutomation(row), token, row };
}

/**
 * A sweep's claims, kept a while longer as each run starts (OR-WATCH-LEASES, decision RW8): every
 * automation this token still holds, whose lease has not run out, is held until `now + leaseMs`, so
 * the next minute's sweep never takes the tail of a slow one. Says which this sweep still holds.
 */
export async function renewAutomationLeases<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly token: string;
    readonly now: number;
    readonly leaseMs: number;
  }
) {
  const rows = await database
    .update(automations)
    .set({ leaseUntil: new Date(input.now + input.leaseMs) })
    .where(
      and(
        eq(automations.leaseToken, input.token),
        gt(automations.leaseUntil, new Date(input.now))
      )
    )
    .returning({ id: automations.id });
  return new Set(rows.map(({ id }) => id));
}

/**
 * What a run came to. Only the lease holder can write it, and one they paused or deleted while it
 * ran stays as they left it: its status is written only when it is still the one it ran under.
 */
export async function finishAutomationRun<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly token: string;
    readonly now: number;
    readonly state?: AutomationState | undefined;
    readonly nextRunAt: number | undefined;
    readonly status?: AutomationStatus | undefined;
    readonly failures?: number | undefined;
    /** It ran: count it, and mark when. */
    readonly ran: boolean;
  }
) {
  const at = new Date(input.now);
  const [current] = await database
    .select({ status: automations.status })
    .from(automations)
    .where(eq(automations.id, input.id))
    .limit(1);
  const change: PgUpdateSetSource<typeof automations> = {
    nextRunAt: input.nextRunAt === undefined ? null : new Date(input.nextRunAt),
    leaseToken: null,
    leaseUntil: null,
    updatedAt: at,
  };
  if (input.state !== undefined) change.state = input.state;
  // A status is written only over the active one it ran under, never over their pause or delete.
  if (input.status !== undefined && current?.status === "active") {
    change.status = input.status;
  }
  if (input.failures !== undefined) change.failures = input.failures;
  if (input.ran) {
    change.lastRunAt = at;
    change.runs = sql`${automations.runs} + 1`;
  }
  const rows = await database
    .update(automations)
    .set(change)
    .where(
      and(eq(automations.id, input.id), eq(automations.leaseToken, input.token))
    )
    .returning({ id: automations.id });
  return rows.length > 0;
}

/** Pause, resume, delete or end one of theirs, from where it is now. The row as it is after. */
export async function setAutomationStatus<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly conversationId: string;
    readonly status: AutomationStatus;
    readonly from?: readonly AutomationStatus[] | undefined;
    readonly nextRunAt?: number | undefined;
    readonly now: number;
  }
) {
  const change: PgUpdateSetSource<typeof automations> = {
    status: input.status,
    // A paused one keeps no claim: whatever ran it is done with it.
    leaseToken: null,
    leaseUntil: null,
    updatedAt: new Date(input.now),
  };
  if (input.nextRunAt !== undefined)
    change.nextRunAt = new Date(input.nextRunAt);
  const [row] = await database
    .update(automations)
    .set(change)
    .where(
      and(
        eq(automations.id, input.id),
        eq(automations.conversationId, input.conversationId),
        inArray(automations.status, [...(input.from ?? live)])
      )
    )
    .returning();
  return row ? parseAutomation(row) : undefined;
}

/** Pause every live one of theirs ("pause my automations"). Those it paused. */
export async function pauseAutomationsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly now: number }
) {
  const rows = await database
    .update(automations)
    .set({ status: "paused", updatedAt: new Date(input.now) })
    .where(
      and(
        eq(automations.conversationId, input.conversationId),
        eq(automations.status, "active")
      )
    )
    .returning();
  return rows.flatMap((row) => parseAutomation(row) ?? []);
}

/** A change they asked for: its label, its spec and when it runs next. */
export async function changeAutomation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly conversationId: string;
    readonly label?: string | undefined;
    readonly spec: AutomationSpec;
    readonly state?: AutomationState | undefined;
    readonly nextRunAt: number | undefined;
    readonly now: number;
  }
) {
  const change: PgUpdateSetSource<typeof automations> = {
    spec: input.spec,
    nextRunAt: input.nextRunAt === undefined ? null : new Date(input.nextRunAt),
    failures: 0,
    updatedAt: new Date(input.now),
  };
  if (input.label !== undefined) change.label = input.label;
  if (input.state !== undefined) change.state = input.state;
  const [row] = await database
    .update(automations)
    .set(change)
    .where(
      and(
        eq(automations.id, input.id),
        eq(automations.conversationId, input.conversationId),
        inArray(automations.status, live)
      )
    )
    .returning();
  return row ? parseAutomation(row) : undefined;
}

// Runs ------------------------------------------------------------------------------------------

/** A run, kept with its number; the oldest past `runsKept` go. */
export async function recordRun<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly automationId: string;
    readonly conversationId: string;
    readonly trigger: RunTrigger;
    readonly outcome: RunOutcome;
    readonly line: string;
    readonly offerId?: string | undefined;
    readonly messageKey?: string | undefined;
    readonly now: number;
  }
) {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`automation-runs:${input.automationId}`}))`
    );
    const [last] = await transaction
      .select({ n: sql<number>`coalesce(max(${automationRuns.n}), 0)::int` })
      .from(automationRuns)
      .where(eq(automationRuns.automationId, input.automationId));
    const n = (last?.n ?? 0) + 1;
    const [row] = await transaction
      .insert(automationRuns)
      .values({
        automationId: input.automationId,
        conversationId: input.conversationId,
        n,
        trigger: input.trigger,
        outcome: input.outcome,
        line: input.line.slice(0, 240) || "ran",
        offerId: input.offerId ?? null,
        messageKey: input.messageKey ?? null,
        at: new Date(input.now),
      })
      .returning();
    await transaction
      .delete(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, input.automationId),
          lte(automationRuns.n, n - automationLimits.runsKept)
        )
      );
    return row;
  });
}

/** The newest runs of each, newest first. */
export async function runsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly automationIds: readonly string[];
    readonly perEach?: number | undefined;
  }
) {
  if (input.automationIds.length === 0)
    return new Map<string, AutomationRunRow[]>();
  const rows = await database
    .select()
    .from(automationRuns)
    .where(inArray(automationRuns.automationId, [...input.automationIds]))
    .orderBy(desc(automationRuns.at), desc(automationRuns.n));
  const perEach = input.perEach ?? automationLimits.runsShown;
  const byAutomation = new Map<string, AutomationRunRow[]>();
  for (const row of rows) {
    const list = byAutomation.get(row.automationId) ?? [];
    if (list.length < perEach) list.push(row);
    byAutomation.set(row.automationId, list);
  }
  return byAutomation;
}

/** The run whose message carried this offer. */
export async function runOfOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, offerId: string) {
  const [row] = await database
    .select()
    .from(automationRuns)
    .where(eq(automationRuns.offerId, offerId))
    .limit(1);
  return row;
}

/** A run's offer, once the row that holds it is kept. */
export async function setRunOffer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly runId: string; readonly offerId: string }
) {
  await database
    .update(automationRuns)
    .set({ offerId: input.offerId })
    .where(eq(automationRuns.id, input.runId));
}

/** The run an id's first eight characters name, in that conversation. */
export async function runByShortId<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly short: string }
) {
  if (!/^[0-9a-f]{8}$/u.test(input.short)) return undefined;
  const [row] = await database
    .select()
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.conversationId, input.conversationId),
        sql`${automationRuns.id}::text like ${`${input.short}%`}`
      )
    )
    .limit(1);
  return row;
}

/** A next step asked about on this run: what it will do, kept until they answer. */
export async function askRunStep<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly runId: string; readonly step: RunStep }
) {
  const rows = await database
    .update(automationRuns)
    .set({ step: input.step, stepState: "asked" })
    .where(
      and(eq(automationRuns.id, input.runId), isNull(automationRuns.stepState))
    )
    .returning({ id: automationRuns.id });
  return rows.length > 0;
}

/**
 * Their answer to a run's next step, taken once: whoever settles it first does it, and a second
 * tap finds nothing asked. Undefined when it was not waiting.
 */
export async function settleRunStep<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly runId: string;
    readonly from: "asked" | "done";
    readonly to: "done" | "declined" | "failed" | "asked";
  }
) {
  const [row] = await database
    .update(automationRuns)
    .set({ stepState: input.to })
    .where(
      and(
        eq(automationRuns.id, input.runId),
        eq(automationRuns.stepState, input.from)
      )
    )
    .returning();
  return row;
}

// Places ----------------------------------------------------------------------------------------

/** Conversations whose live share moved since then, for the place triggers to look at at once. */
export async function movedSince<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, input: { readonly since: number }) {
  const rows = await database
    .selectDistinct({ conversationId: liveLocations.conversationId })
    .from(liveLocations)
    .where(gte(liveLocations.updatedAt, new Date(input.since)))
    .limit(500);
  return rows.map(({ conversationId }) => conversationId);
}

/** Place-triggered automations of these conversations that are live. */
export async function placeAutomationsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationIds: readonly string[]) {
  if (conversationIds.length === 0) return [];
  const rows = await database
    .select()
    .from(automations)
    .where(
      and(
        inArray(automations.conversationId, [...conversationIds]),
        eq(automations.status, "active"),
        eq(automations.kind, "standing"),
        sql`${automations.spec} -> 'trigger' ->> 'kind' = 'place'`
      )
    );
  return rows.flatMap((row) => parseAutomation(row) ?? []);
}

/** Live place reminders (monitors of kind `place`) of these conversations, by id. */
export async function placeMonitorsOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationIds: readonly string[]) {
  if (conversationIds.length === 0) return [];
  const rows = await database
    .select({ id: monitors.id })
    .from(monitors)
    .where(
      and(
        inArray(monitors.conversationId, [...conversationIds]),
        eq(monitors.kind, "place"),
        eq(monitors.status, "active")
      )
    );
  return rows.map(({ id }) => id);
}

/**
 * When a watch of theirs last told them something, in their conversation, leaving one out: the
 * person's newest standing news, which the cadence spaces at one every 2 minutes (AT14).
 */
export async function lastWatchAlertIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly except?: string | undefined;
  }
) {
  const [row] = await database
    .select({ at: sql<Date | null>`max(${monitors.lastHitAt})` })
    .from(monitors)
    .where(
      and(
        eq(monitors.conversationId, input.conversationId),
        input.except === undefined ? undefined : ne(monitors.id, input.except)
      )
    );
  return row?.at ?? undefined;
}

/** The city on their own profile, for the morning's weather (AT8). Undefined where none is. */
export async function profileCityOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, workspaceId: string) {
  const [row] = await database
    .select({ city: userProfiles.city })
    .from(userProfiles)
    .where(eq(userProfiles.workspaceId, workspaceId))
    .limit(1);
  const city = row?.city?.trim();
  return city === undefined || city === "" ? undefined : city;
}

// The weekly recap ------------------------------------------------------------------------------

/**
 * Conversations with standing work: an open watch, routine, reminder or automation, a page at a
 * time in the order of their ids, after `after` when given. The sweep carries the last one it read
 * to the next, so past one page each sweep reads the next one and every conversation comes round
 * (cold audit 136: one page of 500 in no order read the same 500 every time).
 */
export async function standingConversations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly limit: number; readonly after?: string | undefined }
) {
  const rows = await database
    .selectDistinct({ conversationId: errands.conversationId })
    .from(errands)
    .where(
      and(
        isNull(errands.endedAt),
        inArray(errands.kind, ["watch", "routine", "reminder", "automation"]),
        input.after === undefined
          ? undefined
          : gt(errands.conversationId, input.after)
      )
    )
    .orderBy(errands.conversationId)
    .limit(input.limit);
  return rows.map(({ conversationId }) => conversationId);
}

export async function recapChoiceOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationId: string) {
  const [row] = await database
    .select()
    .from(recapChoices)
    .where(eq(recapChoices.conversationId, conversationId))
    .limit(1);
  return row;
}

/** They said they want it, or not. */
export async function setRecapOff<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly off: boolean;
    readonly now: number;
  }
) {
  await database
    .insert(recapChoices)
    .values({
      conversationId: input.conversationId,
      off: input.off,
      updatedAt: new Date(input.now),
    })
    .onConflictDoUpdate({
      target: recapChoices.conversationId,
      set: { off: input.off, updatedAt: new Date(input.now) },
    });
}

/** This week's recap is theirs to send, once: false when it went already or they said no. */
export async function takeRecapWeek<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly conversationId: string;
    readonly week: string;
    readonly now: number;
  }
) {
  await database
    .insert(recapChoices)
    .values({
      conversationId: input.conversationId,
      updatedAt: new Date(input.now),
    })
    .onConflictDoNothing();
  const rows = await database
    .update(recapChoices)
    .set({ lastWeek: input.week, updatedAt: new Date(input.now) })
    .where(
      and(
        eq(recapChoices.conversationId, input.conversationId),
        eq(recapChoices.off, false),
        or(isNull(recapChoices.lastWeek), ne(recapChoices.lastWeek, input.week))
      )
    )
    .returning({ conversationId: recapChoices.conversationId });
  return rows.length > 0;
}

/** Gives a week back, when its recap could not go after all. */
export async function returnRecapWeek<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly week: string }
) {
  await database
    .update(recapChoices)
    .set({ lastWeek: null })
    .where(
      and(
        eq(recapChoices.conversationId, input.conversationId),
        eq(recapChoices.lastWeek, input.week)
      )
    );
}

// Rights ----------------------------------------------------------------------------------------

function likePattern(term: string) {
  return `%${term.replace(/[\\%_]/gu, "\\$&").replaceAll(/\s+/gu, "%")}%`;
}

/**
 * "Forget X" reaches their automations (the founders' rule that forgetting reaches every copy):
 * each whose label or spec names X stops at once and goes, its runs and card with it; under a legal
 * hold it only stops, and stays as it is. How many, never their labels, which would say X again.
 */
export async function forgetInAutomations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly terms: readonly string[];
    readonly held: boolean;
    readonly now: number;
  }
) {
  if (input.terms.length === 0) return { stopped: 0, removed: 0 };
  const candidates = await database
    .select({
      id: automations.id,
      label: automations.label,
      spec: automations.spec,
    })
    .from(automations)
    .where(
      and(
        eq(automations.userId, input.userId),
        or(
          ...input.terms.map((term) =>
            or(
              sql`${automations.label} ILIKE ${likePattern(term)}`,
              sql`${automations.spec}::text ILIKE ${likePattern(term)}`
            )
          )
        )
      )
    );
  const about = candidates.filter(
    (row) =>
      mentionsTerms(row.label, input.terms) ||
      jsonMentionsTerms(JSON.stringify(row.spec), input.terms)
  );
  if (about.length === 0) return { stopped: 0, removed: 0 };
  const ids = about.map(({ id }) => id);
  const stopped = await database
    .update(automations)
    .set({ status: "deleted", updatedAt: new Date(input.now) })
    .where(and(inArray(automations.id, ids), inArray(automations.status, live)))
    .returning({ id: automations.id });
  if (input.held) return { stopped: stopped.length, removed: 0, ids };
  // Their runs' lines can name what a run found about X: they go with the row.
  const removed = await database
    .delete(automations)
    .where(inArray(automations.id, ids))
    .returning({ id: automations.id });
  return { stopped: stopped.length, removed: removed.length, ids };
}

/** What an export carries of theirs: each automation's spec and state, and its runs' lines. */
export async function automationsForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: Database<TQuery, TSchema>, conversationIds: readonly string[]) {
  if (conversationIds.length === 0) return [];
  const rows = await database
    .select()
    .from(automations)
    .where(inArray(automations.conversationId, [...conversationIds]))
    .orderBy(asc(automations.createdAt));
  const runs = await runsOf(database, {
    automationIds: rows.map(({ id }) => id),
    perEach: automationLimits.runsKept,
  });
  const choices = await database
    .select()
    .from(recapChoices)
    .where(inArray(recapChoices.conversationId, [...conversationIds]));
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    status: row.status,
    spec: row.spec,
    createdAt: row.createdAt.toISOString(),
    nextRunAt: row.nextRunAt?.toISOString() ?? null,
    runs: (runs.get(row.id) ?? []).map((run) => ({
      n: run.n,
      at: run.at.toISOString(),
      trigger: run.trigger,
      outcome: run.outcome,
      line: run.line,
    })),
    weeklyRecapOff:
      choices.find((choice) => choice.conversationId === row.conversationId)
        ?.off ?? false,
  }));
}

/** Runs kept this long; an automation that ended goes this long after it did. */
const runsKeptMs = 30 * 24 * 60 * 60_000;
const endedKeptMs = 30 * 24 * 60 * 60_000;

/**
 * Retention: runs past their time, and automations that ended past theirs, except a person's under
 * a legal hold. How many went.
 */
export async function purgeAutomations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: Database<TQuery, TSchema>,
  input: { readonly now: number; readonly heldUsers: readonly string[] }
) {
  const held = await (input.heldUsers.length === 0
    ? Promise.resolve([])
    : database
        .select({ id: automations.id })
        .from(automations)
        .where(inArray(automations.userId, [...input.heldUsers])));
  const keep = held.map(({ id }) => id);
  const runs = await database
    .delete(automationRuns)
    .where(
      and(
        lt(automationRuns.at, new Date(input.now - runsKeptMs)),
        keep.length === 0
          ? undefined
          : notInArray(automationRuns.automationId, keep)
      )
    )
    .returning({ id: automationRuns.id });
  const ended = await database
    .delete(automations)
    .where(
      and(
        inArray(automations.status, ["done", "deleted", "expired", "failed"]),
        lt(automations.updatedAt, new Date(input.now - endedKeptMs)),
        keep.length === 0 ? undefined : notInArray(automations.id, keep)
      )
    )
    .returning({ id: automations.id });
  return runs.length + ended.length;
}
