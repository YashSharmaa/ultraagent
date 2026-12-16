/**
 * What the founders' own view counts (GAP-82, decision WT14): failed jobs and their trace ids,
 * turns that ended in "Something broke" by code, jobs' stop reasons, the judge's refusals, the
 * plain reply's p90, turns and tool calls, spend in all and by work family, and how many accounts
 * spent past a mark. Counts, codes and ids only, never a word anyone wrote, read from rows that
 * hold no words. No stored hash leaves here, whole or in part (decision OV23): the digest goes
 * through Telegram or Linq, so who spent the most is for `/ops/cost?by=user` alone.
 */
import { and, desc, eq, gte, isNotNull, sql } from "drizzle-orm";
import type { AnyColumn } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { costLedger, telemetryPoints, telemetrySpans } from "../schema/audit";
import { conversationTurns } from "../schema/messaging";
import { backgroundTasks } from "../schema/tasks";
import type { MessagingDatabase } from "./messaging";

/** Everything the digest says, for one window. */
export interface FoundersCounts {
  readonly failedJobs: number;
  readonly failedTraces: readonly string[];
  readonly brokenTurns: readonly {
    readonly code: string;
    readonly count: number;
  }[];
  readonly stopReasons: readonly {
    readonly reason: string;
    readonly count: number;
  }[];
  readonly judgeRefused: number;
  readonly replyP90Ms: number | undefined;
  readonly replies: number;
  readonly spentMicros: number;
  /** Accounts that spent past `spendAboveMicros` in the window: how many, never who. */
  readonly accountsOverSpend: number;
  readonly spendAboveMicros: number;
  readonly unpricedCalls: number;
  readonly turns: number;
  readonly toolCalls: number;
  readonly topWork: readonly {
    readonly family: string;
    readonly micros: number;
  }[];
}

const most = 5;

/**
 * Only real turns count (decision DOP4): the founders', testers' and the public's, never a
 * synthetic run's. A lane drives made-up people through the simulator, and its deliberate failures
 * (a scripted `MODEL_CALL_FAILED`) were counted as "Something broke" in the digest and in AL4's
 * P0 arm wherever it shared a database. Every span and point inside a trace carries its population
 * (OV26), so what is left out is what a row proves synthetic, and a row that says nothing still
 * counts: a real failure must never go uncounted for want of a label.
 */
const syntheticPopulation = "synthetic";

/** No span of this trace says a synthetic run made it. */
export function notSyntheticTrace(traceId: AnyColumn) {
  return sql`NOT EXISTS (SELECT 1 FROM ${telemetrySpans} AS synthetic_span WHERE synthetic_span.trace_id = ${traceId} AND synthetic_span.attributes ->> 'population' = ${syntheticPopulation})`;
}

/** A span that is not a synthetic run's own. */
export const spanNotSynthetic = sql`coalesce(${telemetrySpans.attributes} ->> 'population', '') <> ${syntheticPopulation}`;

/** A point that is not a synthetic run's own. */
export const pointNotSynthetic = sql`coalesce(${telemetryPoints.labels} ->> 'population', '') <> ${syntheticPopulation}`;

/** A billed call that is not a synthetic run's own. */
const costNotSynthetic = sql`coalesce(${costLedger.population}, '') <> ${syntheticPopulation}`;

export async function foundersCounts<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly since: Date;
    readonly spendAboveMicros?: number | undefined;
  }
): Promise<FoundersCounts> {
  const spendAboveMicros = input.spendAboveMicros ?? 500_000;
  const failedWhere = and(
    eq(backgroundTasks.status, "failed"),
    gte(backgroundTasks.updatedAt, input.since),
    notSyntheticTrace(backgroundTasks.traceId)
  );
  // The count is counted, never the length of a capped read (cold audit 323); the read is for the
  // newest trace ids alone.
  const [failedCount] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(backgroundTasks)
    .where(failedWhere);
  const failed = await database
    .select({ traceId: backgroundTasks.traceId })
    .from(backgroundTasks)
    .where(and(failedWhere, isNotNull(backgroundTasks.traceId)))
    .orderBy(desc(backgroundTasks.updatedAt))
    .limit(most);
  const broken = await database
    .select({
      code: conversationTurns.errorCode,
      count: sql<number>`count(*)::int`,
    })
    .from(conversationTurns)
    .where(
      and(
        isNotNull(conversationTurns.errorCode),
        gte(conversationTurns.createdAt, input.since),
        // The turn's own spans say whose it was (its `turn_key`, OV26).
        sql`NOT EXISTS (SELECT 1 FROM ${telemetrySpans} AS synthetic_span WHERE synthetic_span.attributes ->> 'turn_key' = ${conversationTurns.turnKey} AND synthetic_span.attributes ->> 'population' = ${syntheticPopulation} AND synthetic_span.started_at >= ${new Date(input.since.getTime() - 24 * 60 * 60 * 1000)})`
      )
    )
    .groupBy(conversationTurns.errorCode)
    .orderBy(desc(sql`count(*)`))
    .limit(most);
  const stops = await database
    .select({
      reason: sql<string>`coalesce(${telemetryPoints.labels}->>'id', 'none')`,
      count: sql<number>`count(*)::int`,
    })
    .from(telemetryPoints)
    .where(
      and(
        eq(telemetryPoints.name, "task.ended"),
        gte(telemetryPoints.at, input.since),
        pointNotSynthetic,
        sql`${telemetryPoints.labels}->>'outcome' <> 'done'`
      )
    )
    .groupBy(sql`coalesce(${telemetryPoints.labels}->>'id', 'none')`)
    .orderBy(desc(sql`count(*)`))
    .limit(most);
  const [judged] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(telemetryPoints)
    .where(
      and(
        eq(telemetryPoints.name, "judge.verdict"),
        gte(telemetryPoints.at, input.since),
        pointNotSynthetic,
        sql`${telemetryPoints.labels}->>'outcome' <> 'deliver'`
      )
    );
  const [replies] = await database
    .select({
      p90: sql<
        number | null
      >`percentile_cont(0.9) within group (order by ${telemetryPoints.value})`,
      count: sql<number>`count(*)::int`,
    })
    .from(telemetryPoints)
    .where(
      and(
        eq(telemetryPoints.name, "turn.delivered"),
        gte(telemetryPoints.at, input.since),
        pointNotSynthetic
      )
    );
  const [spent] = await database
    .select({
      micros: sql<number>`coalesce(sum(${costLedger.costMicros}), 0)::float8`,
      unpriced: sql<number>`count(*) filter (where ${costLedger.costMicros} is null)::int`,
    })
    .from(costLedger)
    .where(and(gte(costLedger.at, input.since), costNotSynthetic));
  const [over] = await database
    .select({ accounts: sql<number>`count(*)::int` })
    .from(
      database
        .select({ subject: costLedger.subjectRef })
        .from(costLedger)
        .where(
          and(
            gte(costLedger.at, input.since),
            isNotNull(costLedger.subjectRef),
            costNotSynthetic
          )
        )
        .groupBy(costLedger.subjectRef)
        .having(
          sql`coalesce(sum(${costLedger.costMicros}), 0) > ${spendAboveMicros}`
        )
        .as("over")
    );
  const [activity] = await database
    .select({
      turns: sql<number>`count(*) FILTER (WHERE ${telemetrySpans.name} = 'turn')::int`,
      toolCalls: sql<number>`count(*) FILTER (WHERE ${telemetrySpans.name} = 'tool.execute')::int`,
    })
    .from(telemetrySpans)
    .where(
      and(
        gte(telemetrySpans.startedAt, input.since),
        sql`${telemetrySpans.name} IN ('turn', 'tool.execute')`,
        spanNotSynthetic
      )
    );
  const family = sql<string>`split_part(coalesce(${costLedger.work}, 'unattributed'), '.', 1)`;
  const work = await database
    .select({
      family,
      micros: sql<number>`coalesce(sum(${costLedger.costMicros}), 0)::float8`,
    })
    .from(costLedger)
    .where(and(gte(costLedger.at, input.since), costNotSynthetic))
    .groupBy(family)
    .orderBy(desc(sql`coalesce(sum(${costLedger.costMicros}), 0)`))
    .limit(3);
  return {
    failedJobs: failedCount?.count ?? 0,
    failedTraces: failed.flatMap(({ traceId }) => (traceId ? [traceId] : [])),
    brokenTurns: broken.flatMap(({ code, count }) =>
      code ? [{ code, count }] : []
    ),
    stopReasons: stops.map(({ reason, count }) => ({ reason, count })),
    judgeRefused: judged?.count ?? 0,
    replyP90Ms: replies?.p90 ?? undefined,
    replies: replies?.count ?? 0,
    spentMicros: spent?.micros ?? 0,
    accountsOverSpend: over?.accounts ?? 0,
    spendAboveMicros,
    unpricedCalls: spent?.unpriced ?? 0,
    turns: activity?.turns ?? 0,
    toolCalls: activity?.toolCalls ?? 0,
    topWork: work.map((row) => ({
      family: row.family,
      micros: row.micros,
    })),
  };
}
