/**
 * The recipe sweep (workspace round, HX-F; decision HX83, review SR17), run beside the automation
 * sweep every minute: automations whose read step is a recipe are claimed on their own, under a
 * lease as long as a run's longest, and run a few at a time, so a recipe's minutes in a machine never
 * hold a fare check or a place reminder behind it. A run a [Run now] in a turn started on a replica
 * that died before it finished is run again here, under its own key, and its answer goes as before.
 * The rows are the truth: a claim whose replica died frees itself when its lease runs out.
 */
import { automationLimits } from "@core/automations/model";
import type { RunTrigger } from "@core/automations/model";
import { recipeLimits } from "@core/compute/recipes";
import { db } from "@db";
import {
  claimDueAutomations,
  finishAutomationRun,
} from "@db/services/automations";
import type { Automation } from "@db/services/automations";
import { strandedRecipeRuns } from "@db/services/code-recipes";
import { deliverWorkResult } from "@agent/lib/messaging/proactive";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { runClaimed } from "@agent/lib/automations/run";
import { deliverRecipeMade } from "./recipe-delivery";
import { recipeMachine, runRecipeOnce } from "./recipe-runs";

const minuteMs = 60_000;
/** Recipe automations claimed in one sweep, and how many run at once on this replica. */
const perSweep = 8;
const atOnce = 4;
/** A claim lasts a run's longest, and the time to keep and send what it made. */
const leaseMs = (recipeLimits.maxWallSeconds + 180) * 1000;

function triggerOf(automation: Automation): RunTrigger {
  return automation.spec.kind === "standing" &&
    automation.spec.trigger.kind === "place"
    ? "place"
    : "schedule";
}

/** Runs each, a few at a time. */
async function inTurns<T>(
  items: readonly T[],
  run: (item: T) => Promise<void>
) {
  let next = 0;
  const lanes = Array.from(
    { length: Math.min(atOnce, items.length) },
    async () => {
      while (next < items.length) {
        const item = items[next];
        next += 1;
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each lane runs one at a time.
        if (item !== undefined) await run(item);
      }
    }
  );
  await Promise.all(lanes);
}

async function runDueRecipeAutomations(now: number) {
  const claims = await claimDueAutomations(db, {
    now,
    limit: perSweep,
    leaseMs: Math.max(leaseMs, automationLimits.leaseMs),
    codeReads: true,
  });
  let ran = 0;
  await inTurns(claims, async ({ automation, token, row }) => {
    if (!automation) {
      await finishAutomationRun(db, {
        id: row.id,
        token,
        now,
        nextRunAt: undefined,
        status: "failed",
        ran: false,
      }).catch(() => false);
      return;
    }
    await runClaimed({
      claim: { automation, token },
      trigger: triggerOf(automation),
      now: Date.now(),
    }).catch(async (cause: unknown) => {
      logFailure("recipe automation run", cause);
      await finishAutomationRun(db, {
        id: automation.id,
        token,
        now: Date.now(),
        nextRunAt: Date.now() + 60 * minuteMs,
        ran: false,
      }).catch(() => false);
    });
    ran += 1;
  });
  return ran;
}

/** A [Run now] from a turn whose replica died mid-run: run again under its key, and answered. */
async function rerunStranded(now: number) {
  const stranded = await strandedRecipeRuns(db, { now, limit: atOnce });
  await inTurns(stranded, async (run) => {
    const again = await runRecipeOnce({
      recipeId: run.recipeId,
      conversationId: run.conversationId,
      runKey: run.runKey,
      trigger: run.trigger,
      now: Date.now(),
      evenPaused: run.trigger === "manual",
      machineOf: recipeMachine,
    });
    if (run.trigger !== "manual") return;
    const reached = await deliverWorkResult({
      conversationId: run.conversationId,
      key: run.runKey,
      text: again.line,
      requestedAt: run.createdAt.getTime(),
    });
    if (
      again.outcome === "done" &&
      "outcome" in reached &&
      reached.outcome === "sent"
    ) {
      await deliverRecipeMade({
        conversationId: run.conversationId,
        made: again.made,
        key: run.runKey,
        subjectHash: again.recipe.subjectHash,
        now: Date.now(),
      });
    }
  });
  return stranded.length;
}

/** One sweep of recipes: what is due, and what a dead replica left. Counts only. */
export async function sweepRecipes(now = Date.now()) {
  const [due, stranded] = await Promise.all([
    runDueRecipeAutomations(now).catch((cause: unknown) => {
      logFailure("recipe sweep", cause);
      return 0;
    }),
    rerunStranded(now).catch((cause: unknown) => {
      logFailure("recipe stranded", cause);
      return 0;
    }),
  ]);
  if (due > 0) traceMetric("automation.sweep", due, { outcome: "code" });
  return { due, stranded };
}
