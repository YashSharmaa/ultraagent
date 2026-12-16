/**
 * What a routine's run has read, for the gates that decide what it may do next (decisions FC1 to
 * FC5). A run has nobody to ask, so it reads as a background task's worker does: what its own search
 * listed, the links on those pages by ref, and what its own prompt names. Its reading reaches
 * whoever hears about it, the next run through its state, and the chat through its report. Booleans
 * and addresses only, never what a page said.
 */
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  routineOwnWords,
  routineRunTainted,
} from "@core/orchestration/routine";
import { db } from "@db";
import { scheduledAgentJobs, scheduledAgentRuns } from "../schema/schedules";
import type { MessagingDatabase } from "./messaging";

/** The most a run's read set holds, as a task's does (`readSetLimits`): its results and their links. */
const readableLimit = 400;

/** A run as its gates read it, or undefined once it is gone. */
export async function scheduledRunReads(runId: string) {
  const [row] = await db
    .select({
      tainted: scheduledAgentRuns.tainted,
      readableAddresses: scheduledAgentRuns.readableAddresses,
      prompt: scheduledAgentJobs.prompt,
      state: scheduledAgentJobs.state,
      stateTainted: scheduledAgentJobs.stateTainted,
      fromApp: scheduledAgentJobs.fromApp,
    })
    .from(scheduledAgentRuns)
    .innerJoin(
      scheduledAgentJobs,
      eq(scheduledAgentRuns.jobId, scheduledAgentJobs.id)
    )
    .where(eq(scheduledAgentRuns.id, runId))
    .limit(1);
  if (!row) return undefined;
  return {
    // What the last run kept was written by a model that read what it read, and an app's errand is
    // words nobody here wrote (FC3, AGB-p3-4).
    tainted: routineRunTainted(row),
    readableAddresses: row.readableAddresses,
    // Only the person's own words name a host or write an address for it; an app's errand has none.
    ownWords: routineOwnWords(row),
  };
}

/**
 * This run has read something nobody here wrote, and what that listed may be read next. Each entry
 * once, and no more than the limit: a page cannot grow it without end.
 */
export async function noteScheduledRunRead(
  runId: string,
  readable: readonly string[] = []
) {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ readableAddresses: scheduledAgentRuns.readableAddresses })
      .from(scheduledAgentRuns)
      .where(eq(scheduledAgentRuns.id, runId))
      .for("update")
      .limit(1);
    if (!row) return;
    const held = new Set(row.readableAddresses);
    const added = readable.filter((entry) => !held.has(entry));
    await tx
      .update(scheduledAgentRuns)
      .set({
        tainted: true,
        readableAddresses: [...row.readableAddresses, ...added].slice(
          0,
          readableLimit
        ),
        updatedAt: new Date(),
      })
      .where(eq(scheduledAgentRuns.id, runId));
  });
}

/** The most connector tools a run's row names: there are fewer than this in all. */
const readToolsLimit = 40;

/**
 * This run read a connected account, through this tool (F49): its name goes on the run's row, so a
 * disconnect of that account finds the run. `*` is a read that could not say which tool.
 */
export async function noteScheduledRunTool(runId: string, tool: string) {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ readTools: scheduledAgentRuns.readTools })
      .from(scheduledAgentRuns)
      .where(eq(scheduledAgentRuns.id, runId))
      .for("update")
      .limit(1);
    if (!row || row.readTools.includes(tool)) return;
    await tx
      .update(scheduledAgentRuns)
      .set({
        readTools: [...row.readTools, tool].slice(0, readToolsLimit),
        updatedAt: new Date(),
      })
      .where(eq(scheduledAgentRuns.id, runId));
  });
}

/**
 * What a run keeps for the next one, with whether a model that read something wrote it: its own
 * reading, or a state it was given that already carried some (FC3).
 */
export async function keepRunState(runId: string, state: string) {
  const [run] = await db
    .select({
      jobId: scheduledAgentRuns.jobId,
      tainted: scheduledAgentRuns.tainted,
    })
    .from(scheduledAgentRuns)
    .where(eq(scheduledAgentRuns.id, runId))
    .limit(1);
  if (!run) return;
  await db
    .update(scheduledAgentJobs)
    .set({
      state,
      // An app's errand keeps what it was told as tainted, whatever it read (AGB-p3-4).
      stateTainted: run.tainted
        ? true
        : sql`coalesce(trim(${scheduledAgentJobs.fromApp}), '') <> '' OR (${scheduledAgentJobs.stateTainted} AND coalesce(trim(${scheduledAgentJobs.state}), '') <> '')`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(scheduledAgentJobs.id, run.jobId),
        ne(scheduledAgentJobs.status, "deleted"),
        ne(scheduledAgentJobs.status, "completed")
      )
    );
}

/**
 * A routine that read something told them what it found, and this turn is the first to hear of it,
 * so its session holds those words from now on, as a delivered job's does. Once, by whoever gets it.
 */
export async function takeTaintFromScheduledRuns<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, conversationId: string) {
  const rows = await database
    .update(scheduledAgentRuns)
    .set({ taintTaken: true })
    .where(
      and(
        // A run that read something, or any run of an app's errand, whose words nobody here wrote.
        or(
          eq(scheduledAgentRuns.tainted, true),
          inArray(
            scheduledAgentRuns.jobId,
            database
              .select({ id: scheduledAgentJobs.id })
              .from(scheduledAgentJobs)
              .where(
                sql`coalesce(trim(${scheduledAgentJobs.fromApp}), '') <> ''`
              )
          )
        ),
        eq(scheduledAgentRuns.taintTaken, false),
        eq(scheduledAgentRuns.reportStatus, "delivered"),
        inArray(
          scheduledAgentRuns.jobId,
          database
            .select({ id: scheduledAgentJobs.id })
            .from(scheduledAgentJobs)
            .where(
              and(
                eq(scheduledAgentJobs.conversationId, conversationId),
                ne(scheduledAgentJobs.conversationChannel, "eve")
              )
            )
        )
      )
    )
    .returning({ id: scheduledAgentRuns.id });
  return rows.length > 0;
}
