/**
 * What is due, each minute. A schedule on a messaging channel with words of its own goes out
 * through the one path that starts a conversation, with no model and no worker, so it cannot be
 * late because a vendor is having a bad moment. Anything else starts a worker, whose result
 * comes back as a report. This runs from `agent/schedules/dynamic.ts`, and from the sweep's
 * route on a host with no schedule runner. Every step is an atomic claim, so replicas can all
 * run it, and everything it needs is a row, so a restart loses nothing.
 */
import type { ScheduleToFn } from "eve/schedules";
import scheduledRunChannel from "@agent/channels/scheduled-run";
import { mayWorkFor, reachPerson } from "@agent/lib/messaging/proactive";
import { traceMetric } from "@agent/lib/messaging/trace";
import { mayRunFor } from "@agent/lib/rights/may-run";
import { recoverIfDown } from "@agent/lib/orchestration/recovery";
import { tellOperators } from "@agent/lib/proactive/operators";
import { armRemindersDueSoon, noteDispatcher } from "./exact";
import { routinePerson } from "./person";
import { postScheduledReport } from "@agent/lib/schedules/request";
import { dispatchScheduledReport } from "@agent/lib/schedules/report";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { resolveMarketForPhone } from "@core/control-plane/market-resolution";
import { framedFromRecord } from "@core/control-plane/registry/framed";
import { joinRegistered } from "@core/control-plane/registry/join";
import { askedKinds, piecesOfKinds } from "@core/control-plane/registry/pieces";
import { slotFromStore } from "@core/control-plane/registry/slot-text";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { RegisteredText } from "@core/ports/registered-text";
import { decideReservation } from "@core/orchestration/limits";
import {
  appErrandTaskLines,
  routineFromApp,
  routineTaskLines,
} from "@core/orchestration/routine";
import { errorTagOf } from "@core/telemetry/sanitize";
import { reminderFramed } from "@core/turn/reminder-words";
import {
  decideSpend,
  spendWindowEnd,
  spendWindowStart,
} from "@core/telemetry/spend";
import { db } from "@db";
import { readSpendWindow } from "@db/services/cost";
import { phoneOfUser } from "@db/services/messaging";
import {
  listSchedulesWithNoMarket,
  pauseScheduleWithNoMarket,
  setScheduleMarket,
} from "@db/services/proactive";
import {
  appErrandHostOf,
  claimReadyScheduledAgentRuns,
  completeScheduledAgentRun,
  holdScheduledRun,
  listRecoverableScheduledReports,
  materializeDueScheduledAgentRuns,
  releaseScheduledAgentRun,
  routineTaskOf,
  scheduledJobStatus,
  setScheduledRunSession,
} from "@db/services/scheduled-agent-jobs";
import type { ScheduledRunOutcome } from "@shared/schedules/outcome";
import { passedBackgroundRead } from "@agent/lib/messaging/screen";
import { personStack } from "@agent/lib/person-stack";
import { promptsFor } from "@agent/lib/registry/call";
import { sendThrough, workerTurn } from "@agent/lib/registry/eve-words";

const workerStartupLimitMs = 5 * 60_000;
const batch = 25;

type ClaimedRun = Awaited<
  ReturnType<typeof claimReadyScheduledAgentRuns>
>[number];

/**
 * Schedules from before markets were stored with them. Whoever made one has a verified number,
 * or nothing can say where it is for, and then it does not run, and says why.
 */
async function placeSchedulesWithNoMarket() {
  const unplaced = await listSchedulesWithNoMarket(db, batch);
  if (unplaced.length === 0) return;
  const { plane } = await productionComposition.source.effective();
  await Promise.all(
    unplaced.map(async ({ id, userId }) => {
      const phone = await phoneOfUser(db, userId);
      const resolved = phone ? resolveMarketForPhone(plane, phone) : undefined;
      if (resolved?.outcome === "market") {
        await setScheduleMarket(db, { id, market: resolved.market });
      } else {
        await pauseScheduleWithNoMarket(db, id);
      }
    })
  );
}

/**
 * Whether a person named when this goes, as it was recorded when it was made. A fixed interval is
 * a rhythm and not a time, and a time a model picked is not theirs, so either waits for daytime.
 */
function namedATime(claim: ClaimedRun) {
  return claim.job.timeNamed && claim.job.timing.kind !== "interval";
}

/** A paused one is looked at again this much later, since nothing else wakes it. */
const pausedRecheckMs = 5 * 60 * 1000;

/** Fired with no worker. It either goes, waits for a better moment, or is not to go at all. */
async function sendReminder(
  claim: ClaimedRun,
  leaseToken: string,
  say: string
) {
  const reached = await reachPerson({
    kind: "reminder",
    conversationId: claim.job.conversationId,
    key: `reminder:${claim.run.id}`,
    text: say,
    askedForThisTime: namedATime(claim),
    requestedAt: claim.job.createdAt.getTime(),
    dueAt: claim.run.scheduledFor.getTime(),
  });
  if ("action" in reached && reached.action === "hold") {
    await holdScheduledRun(claim.run.id, leaseToken, new Date(reached.until));
    return;
  }
  if ("outcome" in reached && reached.outcome === "refused") {
    await releaseScheduledAgentRun(
      claim.run.id,
      leaseToken,
      "The channel would not carry this reminder."
    );
    return;
  }
  await completeScheduledAgentRun(claim.run.id, leaseToken, {
    kind: "nothing_to_report",
    reason:
      "action" in reached
        ? `Not sent: ${reached.reason}.`
        : "The reminder went out.",
  });
}

/** How long the screen may take over an app's errand's words as its run goes. */
const appErrandScreenMs = 20_000;

/**
 * The switch an app's errand came in under: our MCP server's (`mcpServerFeature`, named here
 * rather than imported, as `agent/channels/oauth.ts` names it, so the dispatcher does not load the
 * server's whole module).
 */
const appErrandFeature = "mcpServer";

/**
 * An app's errand's words as its run goes, read through the screen as the person it is for
 * (AGB-gate-6): the schedule's own conversation names them (`routinePerson`), the gate must still
 * serve them its switch (`mcpServer`) as them, at `internal` a founder or an accepted tester (FD2,
 * CBT1), and the screen is asked as them, so a read can never go as nobody. A gate that refuses
 * the screen reads as a screen that is off, words handed on unread, so serving them is asked
 * first. Undefined where nobody can be named, the gate does not serve them, or the screen held the
 * words or could not read them: such a run does not go (fail closed).
 */
async function appErrandWords(job: ClaimedRun["job"]) {
  const person = await routinePerson(job.conversationId);
  if (!person || !job.market) return undefined;
  const asThem = personStack({ market: job.market, subject: person.subject });
  if (!(await asThem.serves(appErrandFeature))) return undefined;
  return passedBackgroundRead(
    asThem.stack.contentScreen,
    job.prompt,
    "tool_result",
    asThem.ctl(AbortSignal.timeout(appErrandScreenMs))
  ).catch(() => undefined);
}

/** What an app's errand that did not pass the screen as it went ends in: told, and nothing run. */
const appErrandHeldOutcome = {
  kind: "blocked",
  summary:
    "An errand an app you connected handed me couldn't be checked safely just now, so I didn't start it.",
  userActionNeeded: "Ask the app to hand it over again.",
} satisfies ScheduledRunOutcome;

/**
 * What a routine of theirs whose row holds no task this version reads ends in: nothing run, and
 * nothing said, as its report says nothing for such a row (`dispatchScheduledReport`, PRG238), its
 * record saying why. Never the app's line: no app handed them anything (the registry release's
 * gate, PRG317).
 */
const unreadTaskOutcome = {
  kind: "nothing_to_report",
  reason: "Not run: its task could not be read back.",
} satisfies ScheduledRunOutcome;

/**
 * What a run is told: the task, when it was for, and what the last run kept to compare against
 * (decision NL10), so "only if it moved 0.5%" and "only new ones" have something to go by. An app's
 * errand is told as the app's words, not theirs (AGB-p3-4), read through the screen again as the
 * run goes, as its person (`appErrandWords`), so they reach its model only as a `Screened` value
 * (SCV1, PRG25). Where a run does not go (fail closed), the outcome it ends in instead, by why: an
 * app's words that did not pass that read, or a routine of theirs whose row holds no task it can
 * read (PRG238, PRG317).
 */
async function scheduledRunPrompt(
  prompts: RegistryView,
  claim: ClaimedRun
): Promise<
  { readonly prompt: RegisteredText } | { readonly held: ScheduledRunOutcome }
> {
  const { job } = claim;
  let lines: {
    readonly opening: RegisteredText;
    readonly task: readonly RegisteredText[];
  };
  if (routineFromApp(job)) {
    const words = await appErrandWords(job);
    if (words === undefined) return { held: appErrandHeldOutcome };
    // The app's host as the job's record holds it, made slot text where it is read (PRG214).
    const host = await appErrandHostOf(job.id);
    lines = appErrandTaskLines(prompts, {
      app: host === undefined ? undefined : slotFromStore(host),
      words,
    });
  } else {
    // Its task as its row keeps it, one piece of theirs, a model's or ours (registry batch 7b,
    // PRG238); a row that holds none, or an app's words on a routine of theirs, does not run.
    const [task] = piecesOfKinds(kept(job), askedKinds) ?? [];
    if (task === undefined) return { held: unreadTaskOutcome };
    lines = routineTaskLines(prompts, {
      task,
      // What the last run kept, as the routine's row holds it: the record's words, read here.
      state: job.state === null ? undefined : framedFromRecord(job.state),
      remembers: job.conversationChannel !== "eve",
    });
  }
  return {
    prompt: scheduledRunMessage(prompts, lines, claim.run.scheduledFor),
  };
}

/** A routine's task as its row keeps it, read back by its piece. */
function kept(job: ClaimedRun["job"]) {
  const task = routineTaskOf(job);
  return task === undefined ? undefined : ([task] as const);
}

/**
 * A run's message: its opening, when it was for, and its task's lines, a blank line apart, every
 * line a seed's (registry batch 7, decision PRG221), the time as the run's record holds it.
 */
export function scheduledRunMessage(
  prompts: RegistryView,
  lines: {
    readonly opening: RegisteredText;
    readonly task: readonly RegisteredText[];
  },
  scheduledFor: Date
): RegisteredText {
  return joinRegistered(
    [
      lines.opening,
      prompts.text("message/schedule.at", { at: scheduledFor.toISOString() }),
      ...lines.task,
    ],
    "\n\n"
  );
}

function scheduledWorkerAuth(claim: ClaimedRun) {
  const leaseToken = claim.run.leaseToken;
  if (!leaseToken) throw new Error("A scheduled run claim requires a lease.");
  return {
    attributes: {
      conversationChannel: claim.job.conversationChannel,
      conversationId: claim.job.conversationId,
      market: claim.job.market ?? "",
      scheduleId: claim.job.id,
      scheduledRunLeaseToken: leaseToken,
      scheduledRunId: claim.run.id,
      workspaceId: claim.job.workspaceId,
    },
    authenticator: "scheduled-worker",
    principalId: claim.job.createdByUserId,
    principalType: "user" as const,
  };
}

/**
 * Someone who has said stop, or who is in a crisis pause, is not worked for. A model run costs
 * money and has effects, and what it found could not be sent anyway.
 */
async function heldBackFromWork(claim: ClaimedRun, leaseToken: string) {
  const standing = await mayWorkFor({
    conversationId: claim.job.conversationId,
    requestedAt: claim.job.createdAt.getTime(),
  });
  if (standing.action === "send") return false;
  if (standing.action === "hold") {
    await holdScheduledRun(claim.run.id, leaseToken, new Date(standing.until));
    return true;
  }
  await completeScheduledAgentRun(claim.run.id, leaseToken, {
    kind: "nothing_to_report",
    reason: `Not run: ${standing.reason}.`,
  });
  return true;
}

/** A routine that waits at its person's ceiling, or runs near it on the cheaper route (CS3). */
function countRoutineHeld(market: string, outcome: "ceiling" | "degrade") {
  traceMetric("routine.held", 1, { market, outcome });
}

/**
 * A routine spends its person's money (decision CS3), so one their window cannot fund waits, as a
 * job that asks for more than is left is refused: the same line a new job meets, chat's share of
 * the ceiling kept (`decideReservation`), on the same window the meter reads. A routine that will
 * come round again lets this run go, so a day at the ceiling does not pile up runs that would all
 * start at once when the window turns over; a run with no next one waits for that turn. Nothing is
 * said to them either way. Each is counted, and a run under the line goes on, on the cheaper route
 * near the ceiling, as a turn of theirs would (`routineRouting`).
 */
async function heldAtTheirCeiling(claim: ClaimedRun, leaseToken: string) {
  const market = claim.job.market;
  if (!market) return false;
  const person = await routinePerson(claim.job.conversationId);
  if (!person) return false;
  const { plane } = await productionComposition.source.effective();
  const entry = ownEntry(plane.markets, market);
  // The person's own day, as the meter holds them to it (a tester's at `internal`, CBT4), so a
  // run is never funded past what the meter would let it spend (PRG212).
  const ceiling = productionComposition.spendFor(market, person.subject);
  if (!entry || !ceiling) return false;
  // What this process has billed is on its way to the window, so the read waits for that first.
  await productionComposition.meter.flush();
  const now = Date.now();
  const spent = await readSpendWindow(db, {
    subjectRef: person.subject,
    market,
    windowStart: spendWindowStart(now, ceiling.window),
  });
  const funded = decideReservation({
    askedMicros: entry.tasks.minBudgetMicros,
    ceiling,
    spent,
    spokenForMicros: 0,
    limits: entry.tasks,
  });
  if (funded.outcome === "granted") {
    if (decideSpend(spent, ceiling) === "degrade") {
      countRoutineHeld(market, "degrade");
    }
    return false;
  }
  countRoutineHeld(market, "ceiling");
  if (claim.job.status === "active" && claim.job.nextRunAt !== null) {
    await completeScheduledAgentRun(claim.run.id, leaseToken, {
      kind: "nothing_to_report",
      reason: "Not run: their spend for this window is used up.",
    });
  } else {
    await holdScheduledRun(
      claim.run.id,
      leaseToken,
      new Date(spendWindowEnd(now, ceiling.window))
    );
  }
  return true;
}

async function executeScheduledRun(to: ScheduleToFn, claim: ClaimedRun) {
  const leaseToken = claim.run.leaseToken;
  if (!leaseToken) throw new Error("A scheduled run claim requires a lease.");
  console.info(
    `[scheduled-run] dispatching worker run=${claim.run.id} attempt=${String(claim.run.attempts)}`
  );
  try {
    // Read again at the moment it would go. A claim can be minutes old by the time it gets here.
    const status = await scheduledJobStatus(claim.job.id);
    if (status === "deleted" || status === undefined) {
      await completeScheduledAgentRun(claim.run.id, leaseToken, {
        kind: "nothing_to_report",
        reason: "Cancelled before it went.",
      });
      return;
    }
    if (status === "paused") {
      await holdScheduledRun(
        claim.run.id,
        leaseToken,
        new Date(Date.now() + pausedRecheckMs)
      );
      return;
    }
    // Their account paused (F51), or a pause nobody could read: neither a reminder nor a
    // routine's run goes, and it is looked at again a little later, so it goes once they resume,
    // late and never dropped (SAF42). Before, the reach dropped a reminder as if they had said stop.
    const standing = await mayRunFor([claim.job.createdByUserId]);
    if (!standing.runs) {
      await holdScheduledRun(
        claim.run.id,
        leaseToken,
        new Date(standing.until)
      );
      return;
    }
    if (claim.job.conversationChannel !== "eve") {
      if (claim.job.say) {
        // A model's words carry the reminder's frame too, never bare (05, 2026-11-26).
        await sendReminder(claim, leaseToken, reminderFramed(claim.job.say));
        return;
      }
      if (await heldBackFromWork(claim, leaseToken)) return;
      if (await heldAtTheirCeiling(claim, leaseToken)) return;
    }
    // The run's words: the current view in its market, or the deployed seeds where the registry
    // cannot be read (PRG47).
    const prompts = await promptsFor({ market: claim.job.market ?? "" });
    const told = await scheduledRunPrompt(prompts, claim);
    if ("held" in told) {
      await completeScheduledAgentRun(claim.run.id, leaseToken, told.held);
      return;
    }
    const session = await sendThrough(
      to,
      scheduledRunChannel,
      {
        restart: claim.run.workerSessionId !== null,
        runId: claim.run.id,
      },
      // The registry's words, their digest on the ledger first: no person writes in a scheduled
      // run's session (registry batch 7b, PRG233). The ledger keeps a conversation row of ours,
      // which an evaluation's routine on the framework's own channel does not have (its id is the
      // framework's session), so its digests go with none (batch 7b's integration, PRG250).
      await workerTurn(told.prompt, {
        conversationId:
          claim.job.conversationChannel === "eve"
            ? null
            : claim.job.conversationId,
      }),
      { auth: scheduledWorkerAuth(claim) }
    );
    const persisted = await setScheduledRunSession(
      claim.run.id,
      leaseToken,
      session.sessionId
    );
    if (!persisted) {
      throw new Error("The scheduled run lease expired during dispatch.");
    }
    console.info(`[scheduled-run] worker session accepted run=${claim.run.id}`);
  } catch (error) {
    // A code and our own id: a raw error carries a failed query's parameters (F54, SFC4).
    console.warn(
      `[scheduled-run] worker dispatch failed run=${claim.run.id}: ${errorTagOf(error)}`
    );
    const status = await releaseScheduledAgentRun(
      claim.run.id,
      leaseToken,
      error instanceof Error ? error.message : String(error)
    );
    if (status === "dead_letter") {
      await postScheduledReport(claim.run.id);
    }
  }
}

/** On a messaging channel this needs no route of the framework's, so it needs no way in. */
function reportOn(report: {
  readonly conversationChannel: string;
  readonly runId: string;
}) {
  return report.conversationChannel === "eve"
    ? postScheduledReport(report.runId)
    : dispatchScheduledReport(
        { attachSession: unusableAttachSession },
        report.runId
      );
}

function unusableAttachSession(): never {
  throw new Error("A messaging report does not attach to a session.");
}

/** Everything due at this moment. What fails here is tried again on the next tick. */
export async function dispatchDueWork(to: ScheduleToFn) {
  // A timer at a reminder's exact moment runs this the same way (decision NL12).
  noteDispatcher(to, dispatchDueWork);
  // A reminder that came due while the deployment was down is said in its person's one offline
  // line, so whatever an outage left is dealt with before anything here goes (decision NL1).
  await recoverIfDown();
  const now = new Date();
  // A code, never the error itself: a database error carries its query's parameters (OV14, A1).
  await placeSchedulesWithNoMarket().catch((cause: unknown) => {
    console.warn(
      `[scheduled-run] could not place a schedule: ${errorTagOf(cause)}`
    );
  });
  const materializedRunIds = await materializeDueScheduledAgentRuns({
    limit: batch,
    now,
  });
  const runs = await claimReadyScheduledAgentRuns({
    leaseForMs: workerStartupLimitMs,
    limit: batch,
    now,
  });
  const reports = await listRecoverableScheduledReports(now, batch);
  if (materializedRunIds.length > 0 || runs.length > 0 || reports.length > 0) {
    console.info(
      `[scheduled-run] schedule tick found work claimed=${String(runs.length)} materialized=${String(materializedRunIds.length)} reports=${String(reports.length)}`
    );
  }
  await Promise.all([
    ...runs.map((claim) => executeScheduledRun(to, claim)),
    ...reports.map((report) => reportOn(report)),
  ]);
  // Whatever is due before the next tick goes at its own moment, not up to a minute late.
  const armed = await armRemindersDueSoon();
  // The founders, told as operators within two minutes of a vendor refusing the account, of a
  // burst of failures, and each morning in a digest (GAP-71, GAP-82, decision WT14).
  await tellOperators().catch((cause: unknown) => {
    console.warn(`[scheduled-run] operator lines failed: ${errorTagOf(cause)}`);
  });
  return { runs: runs.length, reports: reports.length, armed };
}
