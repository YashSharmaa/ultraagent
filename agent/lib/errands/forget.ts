/**
 * "Forget X" reaches errands (wave 6 leftover 2; the founders' rule that forgetting takes effect at
 * once everywhere). A job still running about X stops, so it cannot make a page about X afterwards;
 * labels and plans lose X; a result set or an offer that holds X goes whole. A legal hold keeps the
 * records as they are, and the running work still stops. Says how many jobs it stopped. Never throws.
 */
import type { ScheduleToFn } from "eve/schedules";
import { db } from "@db";
import {
  forgetErrandWordsWrittenSince,
  forgetInErrandRows,
} from "@db/services/errands";
import { kindsAStretchStops } from "@core/errands/model";
import { withoutTerms } from "@core/memory/edits";
import {
  forgetInTaskWords,
  forgetTaskWordsWrittenSince,
  openRootsMentioning,
} from "@db/services/tasks";
import { forgetChainsWrittenSince, forgetInChains } from "@db/services/chains";
import { cancelTasks } from "../orchestration/start";
import { stopSecondLooksFor } from "../orchestration/second-look";
import { stopChainWatches } from "./chain-events";
import { logFailure } from "../messaging/trace";

export async function forgetInErrands(input: {
  readonly userId: string;
  readonly terms: readonly string[];
  readonly held: boolean;
  readonly to?: ScheduleToFn | undefined;
}): Promise<{ readonly stoppedJobs: number; readonly scrubbed: number }> {
  if (input.terms.length === 0) return { stoppedJobs: 0, scrubbed: 0 };
  try {
    const roots = await openRootsMentioning(db, {
      userId: input.userId,
      terms: input.terms,
    });
    const stopped =
      roots.length === 0 ? [] : await cancelTasks(input.to, roots, "erased");
    // A second look that holds the words ends, unsaid, its words cleared (SLK12).
    await stopSecondLooksFor(
      { userIds: [input.userId], terms: input.terms, by: "forget" },
      input.to
    );
    const scrubbed = input.held
      ? { removed: 0 }
      : await forgetInErrandRows(db, {
          userId: input.userId,
          terms: input.terms,
        });
    // A chain about X ends, its grants go back and X leaves its plan; its watch stops and its
    // legs still running stop with the jobs (8A, CH11).
    if (!input.held) {
      const ended = await forgetInChains(db, {
        userId: input.userId,
        terms: input.terms,
        now: Date.now(),
      });
      const legs = (
        await Promise.all(
          ended.map((chain) => stopChainWatches(chain, Date.now()))
        )
      ).flat();
      if (legs.length > 0) await cancelTasks(input.to, legs, "erased");
    }
    if (!input.held) {
      await forgetInTaskWords(db, {
        userId: input.userId,
        terms: input.terms,
        without: (text) => withoutTerms(text, input.terms),
      });
    }
    return {
      stoppedJobs: new Set(stopped.map(({ rootId }) => rootId)).size,
      scrubbed: scrubbed.removed,
    };
  } catch (cause) {
    logFailure("forget errands", cause);
    return { stoppedJobs: 0, scrubbed: 0 };
  }
}

/**
 * A stretch's forget ("since", "this conversation", "forget everything") in their work (the
 * convergence cold check on registry 7b, item 4): every job and chain of theirs, and the errand that
 * carries each, whose words were written in the stretch, made in it or a word written into it in it
 * (an end, a press's flag or a forget writes none, PRG293), in this conversation or every one of
 * theirs, loses its words whole, and the work still going stops, so nothing worded from the stretch
 * runs on; with terms, only what says one. A standing thing set up then (a watch, a routine, a
 * reminder, a loose end, an automation, a trip) stays, its errand's words and name among them,
 * theirs to stop by name (B4, PRG294; `kindsAStretchStops`). Under counsel's hold the words stay and
 * the running work still stops, as "forget X" does. How many pieces of work lost their words, and
 * how many of those were still going and stopped. Throws, for the receipt to say what it could not
 * reach.
 */
export async function forgetErrandsInAStretch(input: {
  readonly userId: string;
  readonly from: Date;
  readonly conversationId?: string | undefined;
  readonly terms: readonly string[];
  readonly held: boolean;
  readonly to?: ScheduleToFn | undefined;
}): Promise<{
  readonly work: number;
  readonly stoppedJobs: number;
  /** Result sets and offers made in the stretch that went whole, counted on no receipt line. */
  readonly wentWhole: number;
}> {
  const scope = {
    userId: input.userId,
    conversationId: input.conversationId,
    from: input.from,
    terms: input.terms,
  };
  const now = Date.now();
  const jobs = await forgetTaskWordsWrittenSince(db, {
    ...scope,
    held: input.held,
    now,
  });
  const stopped =
    jobs.openRoots.length === 0
      ? []
      : await cancelTasks(input.to, jobs.openRoots, "erased");
  if (input.held) {
    return {
      work: 0,
      stoppedJobs: new Set(stopped.map(({ rootId }) => rootId)).size,
      wentWhole: 0,
    };
  }
  // A chain worded in the stretch ends, its grants go back and its words go; its watch stops and its
  // legs still running stop with the jobs (8A, CH11).
  const chains = await forgetChainsWrittenSince(db, { ...scope, now });
  const legs = (
    await Promise.all(
      chains.ended.map((chain) => stopChainWatches(chain, Date.now()))
    )
  ).flat();
  if (legs.length > 0) await cancelTasks(input.to, legs, "erased");
  // A job's and a chain's own errand loses its words with them, and is counted with them, once. A
  // result set or an offer made in the stretch goes whole here, before the offers' own forget reads
  // them, so each is counted here, on no line of the receipt, as that forget counted them (SXS2-5;
  // the registry release's second merge with v0.33.20, PRG312).
  const errandWords = await forgetErrandWordsWrittenSince(db, {
    ...scope,
    kinds: kindsAStretchStops(),
  });
  return {
    work: jobs.roots.length + chains.cleared,
    stoppedJobs:
      new Set(stopped.map(({ rootId }) => rootId)).size + chains.ended.length,
    wentWhole: errandWords.removed - errandWords.cleared.length,
  };
}
