/**
 * An automation whose read step is a recipe of theirs (workspace round, HX-F; HX83 and review
 * SR17): "every Monday at 9, put last week's payouts in my sheet", "tell me if fees go over 3%".
 * The automation keeps everything that makes it one (its #n, its card with [Run now] [Pause] [Edit]
 * [Delete], their stop and pause, its 90 days); this is only how one run of it goes:
 *
 * - it starts inside a window before the time they named, at a point of its own (`nextRunOf`), so a
 *   Monday 9:00 herd spreads out, and what it found waits for 9:00 as `state.owed`, said then;
 * - the run is the recipe's, once per window by its key (`automation:<id>:<moment>`), so a lease
 *   that ran out and a replica that died never run it twice, and it is checked against their yes;
 * - its reading is judged in code (`judgeRun`): its figures are numbers, a money one stands only
 *   once our own count agrees (HX20), and a condition is a comparison, never a model's call;
 * - its line is code's words, and its made files and page go after it, to them alone.
 *
 * A run that could not start because every machine was busy tries again inside its window, and a
 * run that failed counts toward the automation's own pause (AT2).
 */
import { judgeRun } from "@core/automations/condition";
import type { AutomationCopy } from "@core/automations/copy";
import { automationLimits } from "@core/automations/model";
import type {
  AutomationState,
  RunOutcome,
  RunTrigger,
  StandingSpec,
} from "@core/automations/model";
import { codeDeliveryAt, nextRunOf } from "@core/automations/timing";
import { runWindow } from "@core/compute/run-window";
import { fill, foundText, quietShort, readSite } from "@core/automations/words";
import type { ControlPlane } from "@core/control-plane/types";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { finishAutomationRun, recordRun } from "@db/services/automations";
import type { Automation } from "@db/services/automations";
import { recipeById, recipeRunById } from "@db/services/code-recipes";
import { proactiveKeyPrefix } from "@db/services/proactive";
import { reachPerson } from "@agent/lib/messaging/proactive";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { refreshAutomationCardSoon } from "@agent/lib/automations/card";
import { deliverRecipeMade } from "./recipe-delivery";
import { runRecipeOnce } from "./recipe-runs";
import type { RecipeMachineOf, RecipeRunOutcome } from "./recipe-runs";

const minuteMs = 60_000;
/** A run every machine was too busy for tries again this soon, while its moment is still ahead. */
const retryMs = 2 * minuteMs;
/** Past its moment by this much, a busy run stops trying and the run counts as unreadable. */
const latestMs = 30 * minuteMs;

/** How a [Run now]'s answer goes, as the automation's run hands it over. */
export type CodeAnswer = (input: {
  readonly key: string;
  readonly text: string;
}) => Promise<boolean>;

/** The reading the judge reads, from a recipe's run: its line, the compared figure, what it made. */
function readingOf(
  read: Extract<StandingSpec["read"], { kind: "code" }>,
  run: RecipeRunOutcome
) {
  return {
    kind: "code" as const,
    run:
      run.outcome === "done"
        ? {
            outcome: "done" as const,
            runId: run.runId,
            line: run.line,
            value:
              read.figure === undefined ? undefined : run.figures[read.figure],
            held: read.figure !== undefined && run.held.includes(read.figure),
            made: run.made.length,
          }
        : { outcome: "failed" as const, failure: run.stop },
  };
}

/** Says what a run owes them, and sends what it made after. Whether the words went. */
async function tell(input: {
  readonly automation: Automation;
  readonly key: string;
  readonly text: string;
  readonly runId: string;
  readonly dueAt: number | undefined;
  readonly now: number;
}) {
  const { automation } = input;
  const reached = await reachPerson({
    kind: "report",
    conversationId: automation.conversationId,
    key: input.key,
    text: input.text,
    // The time they named, so the day's cap and quiet hours never hold it (NL13, AT2).
    askedForThisTime: true,
    requestedAt: automation.createdAt.getTime(),
    dueAt: input.dueAt,
    whole: true,
  }).catch((cause: unknown) => {
    logFailure("recipe automation", cause);
    return undefined;
  });
  const went =
    reached !== undefined &&
    "outcome" in reached &&
    (reached.outcome === "sent" || reached.outcome === "deferred");
  if (went) {
    const run = await recipeRunById(db, {
      id: input.runId,
      conversationId: automation.conversationId,
    });
    await deliverRecipeMade({
      conversationId: automation.conversationId,
      made: run?.made ?? [],
      key: input.key,
      subjectHash: automation.subjectHash,
      now: input.now,
    }).catch((cause: unknown) => {
      logFailure("recipe automation files", cause);
    });
  }
  return { went, reached };
}

/**
 * One run of an automation whose read step is a recipe. Called by the automation's own run once
 * its market, their standing and its days have been checked, as for any automation.
 */
export async function runCodeAutomation(input: {
  readonly automation: Automation;
  readonly token: string;
  readonly spec: StandingSpec;
  readonly trigger: RunTrigger;
  readonly now: number;
  readonly zone: string;
  readonly plane: ControlPlane;
  readonly copy: AutomationCopy;
  readonly machineOf: RecipeMachineOf;
  readonly answer?: CodeAnswer | undefined;
}): Promise<RunOutcome> {
  const { automation, spec, now, copy, plane, token } = input;
  const read = spec.read;
  if (read.kind !== "code" || spec.trigger.kind !== "schedule")
    return "skipped";
  const manual = input.trigger === "manual";
  const finish = (
    change: Omit<
      Parameters<typeof finishAutomationRun>[1],
      "id" | "token" | "now"
    >
  ) => finishAutomationRun(db, { id: automation.id, token, now, ...change });
  const nextAfter = (state: AutomationState, after: number) =>
    nextRunOf({
      spec,
      state,
      zone: input.zone,
      now: after,
      expiresAt: automation.expiresAt.getTime(),
    });
  const state = automation.state;

  // What an earlier run found, owed at the time they named: said now, and nothing run again.
  if (!manual && state.owed !== undefined && now >= state.owed.at) {
    const { owed } = state;
    const rest: AutomationState = { ...state, owed: undefined };
    // A recipe forgotten or deleted since its run says nothing of what that run found.
    const recipe = await recipeById(db, {
      id: read.recipe,
      conversationId: automation.conversationId,
    });
    if (!recipe || recipe.status === "ended") {
      await finish({
        state: rest,
        nextRunAt: nextAfter(rest, now),
        ran: false,
      });
      return "skipped";
    }
    const key = `automation:${automation.id}:owed:${String(owed.at)}`;
    const told = await tell({
      automation,
      key,
      text: owed.text,
      runId: owed.runId,
      dueAt: owed.at,
      now,
    });
    if (
      !told.went &&
      told.reached !== undefined &&
      "action" in told.reached &&
      told.reached.action === "hold"
    ) {
      await finish({ state, nextRunAt: told.reached.until, ran: false });
      return "held";
    }
    await recordRun(db, {
      automationId: automation.id,
      conversationId: automation.conversationId,
      trigger: "schedule",
      outcome: told.went ? "told" : "skipped",
      line: fill(told.went ? copy.runTold : copy.runSkipped, {
        what: owed.text.split("\n")[0]?.slice(0, 80) ?? "",
      }),
      messageKey: `${proactiveKeyPrefix}${key}`,
      now,
    });
    await finish({
      state: rest,
      nextRunAt: nextAfter(rest, now),
      failures: 0,
      ran: true,
    });
    traceMetric("automation.run", 1, {
      market: automation.market,
      outcome: told.went ? "told" : "skipped",
      kind: "code",
    });
    refreshAutomationCardSoon(automation.id);
    return told.went ? "told" : "skipped";
  }

  // This run's moment: the first of their times after its window could open, which a retry up to
  // half an hour late still finds, or now for [Run now]. Their times are a day or more apart.
  const startedFor = automation.nextRunAt?.getTime() ?? now;
  const deliverAt = manual
    ? now
    : codeDeliveryAt({
        trigger: spec.trigger,
        zone: input.zone,
        startedAt: startedFor - runWindow.windowMs - latestMs,
      });
  const runKey = manual
    ? `automation:${automation.id}:manual:${String(now)}`
    : `automation:${automation.id}:${String(deliverAt)}`;
  const run = await runRecipeOnce({
    recipeId: read.recipe,
    conversationId: automation.conversationId,
    runKey,
    trigger: "automation",
    now,
    evenPaused: manual,
    machineOf: input.machineOf,
  });
  if (
    !manual &&
    run.outcome === "stopped" &&
    (run.stop === "busy" || run.stop === "queued") &&
    now + retryMs < deliverAt + latestMs
  ) {
    // Every machine is taken, or another replica holds this window's run: try again in it (SR2).
    await finish({ nextRunAt: now + retryMs, ran: false });
    return "held";
  }
  const verdict = judgeRun({ spec, reading: readingOf(read, run), state });
  const answerKey = `automation:${automation.id}:run:${String(now)}`;

  if (verdict.outcome === "unreadable") {
    const failures = automation.failures + 1;
    const pausing = !manual && failures >= automationLimits.failuresBeforePause;
    const line = fill(copy.runUnreadable, { site: readSite(read) });
    await recordRun(db, {
      automationId: automation.id,
      conversationId: automation.conversationId,
      trigger: input.trigger,
      outcome: "unreadable",
      line,
      now,
    });
    await finish({
      nextRunAt: pausing
        ? undefined
        : nextAfter(state, Math.max(now, deliverAt)),
      failures,
      status: pausing ? "paused" : undefined,
      ran: true,
    });
    traceMetric("automation.run", 1, {
      market: automation.market,
      outcome: "unreadable",
      kind: "code",
      id: verdict.reason,
    });
    // A run that could not run says why where they tapped, or once it pauses for good.
    const paused = fill(copy.failedPause, {
      site: readSite(read),
      count: String(failures),
      label: automation.label,
    });
    // A file the check refused is refused the same way each run: the pause says which and why (B2S1).
    const said = pausing
      ? run.outcome === "stopped" && run.stop === "made_refused"
        ? `${paused} ${run.line}`
        : paused
      : manual
        ? run.line
        : undefined;
    if (said !== undefined) {
      if (manual)
        await input.answer?.({ key: answerKey, text: fillName(plane, said) });
      else {
        await reachPerson({
          kind: "report",
          conversationId: automation.conversationId,
          key: `automation:${automation.id}:paused:${String(now)}`,
          text: fillName(plane, said),
          askedForThisTime: false,
          requestedAt: automation.createdAt.getTime(),
        }).catch((cause: unknown) => {
          logFailure("recipe automation paused", cause);
        });
      }
    }
    refreshAutomationCardSoon(automation.id);
    return "unreadable";
  }

  if (verdict.outcome === "quiet") {
    const line = quietShort(verdict.quiet, copy, false);
    await recordRun(db, {
      automationId: automation.id,
      conversationId: automation.conversationId,
      trigger: input.trigger,
      outcome: "quiet",
      line,
      now,
    });
    await finish({
      state: verdict.state,
      nextRunAt: nextAfter(verdict.state, Math.max(now, deliverAt)),
      failures: 0,
      ran: true,
    });
    traceMetric("automation.run", 1, {
      market: automation.market,
      outcome: "quiet",
      kind: "code",
    });
    if (manual) {
      await input.answer?.({
        key: answerKey,
        text: fillName(plane, `${automation.label}: ${line}.`),
      });
    }
    refreshAutomationCardSoon(automation.id);
    return "quiet";
  }

  const { found } = verdict;
  const runId = found.kind === "code" ? found.runId : "";
  const text = fillName(
    plane,
    foundText({ label: automation.label, spec, found, copy, offers: false })
  );
  if (manual) {
    const landed = (await input.answer?.({ key: answerKey, text })) ?? false;
    if (landed) {
      const kept = await recipeRunById(db, {
        id: runId,
        conversationId: automation.conversationId,
      });
      await deliverRecipeMade({
        conversationId: automation.conversationId,
        made: kept?.made ?? [],
        key: answerKey,
        subjectHash: automation.subjectHash,
        now,
      }).catch((cause: unknown) => {
        logFailure("recipe automation files", cause);
      });
    }
    await recordRun(db, {
      automationId: automation.id,
      conversationId: automation.conversationId,
      trigger: "manual",
      outcome: landed ? "told" : "skipped",
      line: fill(landed ? copy.runTold : copy.runSkipped, {
        what: text.split("\n")[0]?.slice(0, 80) ?? "",
      }),
      messageKey: answerKey,
      now,
    });
    // A [Run now] leaves its schedule as it was, and what an earlier run owes still goes.
    await finish({
      state: { ...verdict.state, owed: state.owed },
      nextRunAt:
        automation.nextRunAt?.getTime() ?? nextAfter(verdict.state, now),
      failures: 0,
      ran: true,
    });
    refreshAutomationCardSoon(automation.id);
    return landed ? "told" : "skipped";
  }
  if (now < deliverAt) {
    // Ready before the time they named: it waits for that time, kept on the row (SR17).
    await finish({
      state: { ...verdict.state, owed: { at: deliverAt, runId, text } },
      nextRunAt: deliverAt,
      failures: 0,
      ran: false,
    });
    traceMetric("automation.run", 1, {
      market: automation.market,
      outcome: "held",
      kind: "code",
    });
    return "held";
  }
  // Its time has come (or gone: a run an outage held says it was late).
  const key = `automation:${automation.id}:owed:${String(deliverAt)}`;
  const told = await tell({
    automation,
    key,
    text,
    runId,
    dueAt: deliverAt,
    now,
  });
  await recordRun(db, {
    automationId: automation.id,
    conversationId: automation.conversationId,
    trigger: input.trigger,
    outcome: told.went ? "told" : "skipped",
    line: fill(told.went ? copy.runTold : copy.runSkipped, {
      what: text.split("\n")[0]?.slice(0, 80) ?? "",
    }),
    messageKey: `${proactiveKeyPrefix}${key}`,
    now,
  });
  await finish({
    state: verdict.state,
    nextRunAt: nextAfter(verdict.state, now),
    failures: 0,
    ran: true,
  });
  traceMetric("automation.run", 1, {
    market: automation.market,
    outcome: told.went ? "told" : "skipped",
    kind: "code",
  });
  refreshAutomationCardSoon(automation.id);
  return told.went ? "told" : "skipped";
}
