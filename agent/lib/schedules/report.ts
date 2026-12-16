import type { AttachSessionFn } from "eve/channels";
import { SessionNotActiveError } from "eve/sessions";
import {
  claimScheduledReport,
  finalizeScheduledReport,
  releaseScheduledReport,
  routineTaskOf,
} from "@db/services/scheduled-agent-jobs";
import { reachFailed, reachPerson } from "@agent/lib/messaging/proactive";
import { standingNewsWaits } from "@agent/lib/automations/cadence";
import { runReportKeyPrefix } from "@agent/lib/schedules/identity";
import {
  questionFromRead,
  routineLabelOf,
  routineOwnWords,
  routineRunTainted,
} from "@core/orchestration/routine";
import { errorTagOf } from "@core/telemetry/sanitize";
import { framedFromRecord } from "@core/control-plane/registry/framed";
import { joinRegistered } from "@core/control-plane/registry/join";
import { askedKinds, piecesOfKinds } from "@core/control-plane/registry/pieces";
import type { Piece } from "@core/control-plane/registry/pieces";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import { reportTaskWords } from "@core/orchestration/job-words";
import type { RegisteredText } from "@core/ports/registered-text";
import { promptsFor } from "@agent/lib/registry/call";
import { sendSession, theirTurn } from "@agent/lib/registry/eve-words";

type ClaimedScheduledReport = NonNullable<
  Awaited<ReturnType<typeof claimScheduledReport>>
>;

export async function dispatchScheduledReport(
  delivery: { readonly attachSession: AttachSessionFn },
  runId: string
) {
  const claimed = await claimScheduledReport(runId);
  const leaseToken = claimed?.run.reportLeaseToken;
  if (!claimed || !leaseToken) return;
  console.info(
    `[scheduled-run] dispatching report run=${claimed.run.id} channel=${claimed.job.conversationChannel} status=${claimed.run.status}`
  );
  try {
    // On a messaging channel a report is something we start, so it takes that one path, and
    // what it says is what the worker found. On the framework's channel, which only an evaluation
    // uses, it is a turn in that session.
    if (claimed.job.conversationChannel !== "eve") {
      await reportOnMessaging(claimed, leaseToken);
      return;
    }
    const options = {
      auth: {
        attributes: scheduledReportAttributes(claimed, leaseToken),
        authenticator: "scheduled-result",
        issuer: "agent",
        principalId: claimed.job.createdByUserId,
        principalType: "user" as const,
      },
      turnPolicy: "queue" as const,
    };
    // Its task as its row keeps it, by its piece (PRG238): a row that holds none says nothing.
    const [task] = piecesOfKinds(keptTask(claimed.job), askedKinds) ?? [];
    if (task === undefined) {
      await finalizeScheduledReport(claimed.run.id, leaseToken, "suppressed");
      return;
    }
    let accepted;
    try {
      accepted = await sendSession(
        delivery.attachSession(claimed.job.conversationId),
        // On the ledger first (PRG257), under no conversation: a routine on the framework's own
        // channel, an evaluation's, keeps that channel's session id, no chat of ours (PRG250).
        await theirTurn(
          scheduledReportPrompt(
            // The current view in the job's market, or the deployed seeds where the registry
            // cannot be read (PRG47).
            await promptsFor({ market: claimed.job.market ?? "" }),
            { task, run: claimed.run }
          ),
          { conversationId: null }
        ),
        options
      );
    } catch (error) {
      if (
        !SessionNotActiveError.is(error) ||
        error.code !== "session_not_active"
      ) {
        throw error;
      }
      await finalizeScheduledReport(claimed.run.id, leaseToken, "suppressed");
      console.info(
        `[scheduled-run] report session is no longer active run=${claimed.run.id}`
      );
      return;
    }
    console.info(
      `[scheduled-run] report turn accepted run=${claimed.run.id} delivery=${accepted.deliveryId}`
    );
  } catch (error) {
    const released = await releaseScheduledReport(
      claimed.run.id,
      leaseToken,
      error instanceof Error ? error.message : String(error)
    );
    // A code and our own id: a raw error carries a failed query's parameters (F54, SFC4).
    console.warn(
      `[scheduled-run] report dispatch failed run=${claimed.run.id} released=${String(released)}: ${errorTagOf(error)}`
    );
  }
}

/**
 * A run on a messaging channel that has something to say says it now, not on the next tick
 * (decision NL10): a routine's update, or the question it waits on. Never throws: the tick that
 * comes after picks up whatever this could not send.
 */
export async function reportOnMessagingNow(runId: string) {
  await dispatchScheduledReport(
    { attachSession: noSessionToAttach },
    runId
  ).catch((cause: unknown) => {
    console.warn(
      `[scheduled-run] report right away failed run=${runId}: ${errorTagOf(cause)}`
    );
  });
}

function noSessionToAttach(): never {
  throw new Error("A messaging report does not attach to a session.");
}

/**
 * A run's question, said as its routine's: which routine asks, by the start of its own words, so a
 * question they did not see coming is never read as one from us about something else. On a run that
 * read something, an address in it that is not in the routine's own words goes as its host and "…"
 * (decision FC4); an app's errand has no words of theirs, so every one does (AGB-p3-4). The words
 * around it are copy (section 5).
 */
function questionWords(claimed: ClaimedScheduledReport, asked: string) {
  const tainted = routineRunTainted({
    tainted: claimed.run.tainted,
    stateTainted: claimed.job.stateTainted,
    state: claimed.job.state,
    fromApp: claimed.job.fromApp,
  });
  const question = tainted
    ? questionFromRead(asked, routineOwnWords(claimed.job))
    : asked;
  return `About "${routineLabelOf(claimed.job.prompt)}": ${question}`;
}

/** What a person reads when a job of theirs has something to say. */
function reportWords(claimed: ClaimedScheduledReport) {
  const asked = claimed.run.pendingInputRequests?.[0]?.request.prompt;
  if (asked) return { text: questionWords(claimed, asked), urgent: false };
  const { outcome } = claimed.run;
  if (!outcome || outcome.kind === "nothing_to_report") return undefined;
  return outcome.kind === "blocked"
    ? {
        text: `${outcome.summary}\n${outcome.userActionNeeded}`,
        urgent: false,
      }
    : { text: outcome.summary, urgent: outcome.urgency === "time_sensitive" };
}

async function reportOnMessaging(
  claimed: ClaimedScheduledReport,
  leaseToken: string
) {
  const words = reportWords(claimed);
  if (!words) {
    await finalizeScheduledReport(claimed.run.id, leaseToken, "suppressed");
    return;
  }
  // A routine on a rhythm is standing news: it tells them only as often as the cadence lets one
  // person have a new message (BD2; AT14). One at a time they named, or one that asks, always goes.
  const rhythm =
    claimed.job.timing.kind === "interval" || !claimed.job.timeNamed;
  if (rhythm && !claimed.run.pendingInputRequests?.length) {
    const waits = await standingNewsWaits({
      conversationId: claimed.job.conversationId,
      now: Date.now(),
    });
    if (waits !== undefined) {
      // It waits as it is, and the next tick asks again, as a hold for quiet hours does.
      await releaseScheduledReport(claimed.run.id, leaseToken, "Held: cadence");
      return;
    }
  }
  const key = `${runReportKeyPrefix(claimed.run.id)}${String(claimed.run.reportSequence)}`;
  const reached = await reachPerson({
    kind: "report",
    conversationId: claimed.job.conversationId,
    key,
    text: words.text,
    // A report at a time they named goes at that time, through quiet hours and the day's cap,
    // as a reminder they named does (N12, decision NL13). A rhythm is not a time they named.
    askedForThisTime:
      claimed.job.timeNamed && claimed.job.timing.kind !== "interval",
    urgent: words.urgent,
    requestedAt: claimed.job.createdAt.getTime(),
    dueAt: claimed.run.scheduledFor.getTime(),
  });
  if ("action" in reached && reached.action === "hold") {
    // It waits as it is, and the next tick asks again. A hold is not a failure of anything.
    await releaseScheduledReport(
      claimed.run.id,
      leaseToken,
      `Held: ${reached.reason}`
    );
    return;
  }
  // A send that failed is not a no: nothing of it landed, so it waits for the next tick, which
  // sends it again, for as long as the report is still news (KX7). Only a refusal is suppressed.
  if (
    "outcome" in reached &&
    reached.outcome === "refused" &&
    Date.now() - claimed.run.scheduledFor.getTime() < reportRetryMs &&
    (await reachFailed({ conversationId: claimed.job.conversationId, key }))
  ) {
    await releaseScheduledReport(claimed.run.id, leaseToken, "Send failed");
    return;
  }
  await finalizeScheduledReport(
    claimed.run.id,
    leaseToken,
    "outcome" in reached && reached.outcome !== "refused"
      ? "delivered"
      : "suppressed"
  );
}

/** A routine's task as its row keeps it, read back by its piece. */
function keptTask(job: Parameters<typeof routineTaskOf>[0]) {
  const task = routineTaskOf(job);
  return task === undefined ? undefined : ([task] as const);
}

/** How long after it was due a report whose send failed is tried again: past this it is old news. */
const reportRetryMs = 6 * 60 * 60 * 1000;

/**
 * What their conversation's model is told of a scheduled run: waiting on them, or done. Every line
 * is a seed's (registry batch 7, decision PRG221), a blank line apart: the routine's task by its
 * piece, as its row keeps it (registry batch 7b, PRG238), and the run's record and its outcome as
 * the record's framed words, read here; its id and its time each of a form with no words in it.
 */
export function scheduledReportPrompt(
  prompts: RegistryView,
  claimed: {
    /** The routine's task, one piece, as `routineTaskOf` reads it back. */
    readonly task: Piece;
    readonly run: Pick<
      ClaimedScheduledReport["run"],
      "pendingInputRequests" | "scheduledFor" | "id" | "outcome"
    >;
  }
): RegisteredText {
  if (claimed.run.pendingInputRequests) {
    return joinRegistered(
      [
        prompts.text("message/schedule.report.waiting"),
        reportTaskWords(prompts, claimed.task),
        prompts.text("message/schedule.at", {
          at: claimed.run.scheduledFor.toISOString(),
        }),
        prompts.text("message/schedule.report.run-id", { run: claimed.run.id }),
        prompts.text("message/schedule.report.pending", {
          pending: framedFromRecord(
            JSON.stringify(claimed.run.pendingInputRequests)
          ),
        }),
        prompts.text("message/schedule.report.answer-first"),
      ],
      "\n\n"
    );
  }
  if (!claimed.run.outcome) {
    throw new Error("A completed scheduled run requires an outcome.");
  }
  return joinRegistered(
    [
      prompts.text("message/schedule.report.done"),
      reportTaskWords(prompts, claimed.task),
      prompts.text("message/schedule.at", {
        at: claimed.run.scheduledFor.toISOString(),
      }),
      prompts.text("message/schedule.report.outcome", {
        outcome: framedFromRecord(JSON.stringify(claimed.run.outcome)),
      }),
    ],
    "\n\n"
  );
}

function scheduledReportAttributes(
  claimed: ClaimedScheduledReport,
  leaseToken: string
) {
  const attributes = new Map<string, string>([
    ["conversationChannel", claimed.job.conversationChannel],
    ["conversationId", claimed.job.conversationId],
    ["scheduleId", claimed.job.id],
    ["scheduledReportLeaseToken", leaseToken],
    ["scheduledReportSequence", String(claimed.run.reportSequence)],
    ["scheduledRunId", claimed.run.id],
    ["workspaceId", claimed.job.workspaceId],
  ]);
  if (claimed.job.market) attributes.set("market", claimed.job.market);
  if (claimed.run.workerSessionId) {
    attributes.set("scheduledRunSessionId", claimed.run.workerSessionId);
  }
  return Object.fromEntries(attributes);
}
