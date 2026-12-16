import { openInteractions, reply, turns } from "eve/events";
import { defineHook } from "eve/hooks";
import type { HookContext } from "eve/hooks";
import { contentText } from "@agent/lib/content-text";
import { logFailure } from "@agent/lib/messaging/trace";
import { questionHeldNoteOf } from "@agent/lib/orchestration/approvals";
import { promptsFor } from "@agent/lib/registry/call";
import { continueTurn, workerTurn } from "@agent/lib/registry/eve-words";
import { scheduledRunIdentity } from "@agent/lib/schedules/identity";
import { reportOnMessagingNow } from "@agent/lib/schedules/report";
import {
  evidenceOfRun,
  judgedRoutineOutcome,
  reportedOutcomeOf,
  routineQuestionHeld,
} from "@agent/lib/schedules/outcome";
import { routineLeaseMs } from "@core/orchestration/routine";
import type { ScheduledRunOutcome } from "@shared/schedules/outcome";
import {
  completeScheduledAgentRun,
  jobOfRun,
  markScheduledAgentRunStarted,
  releaseScheduledAgentRun,
  waitForScheduledAgentRunInput,
} from "@db/services/scheduled-agent-jobs";
import { errorTagOf } from "@core/telemetry/sanitize";

/**
 * A routine's run holds its lease for its deadline and the time to write up after it (decision
 * NL11). It was 6 hours, so a run whose worker died was never taken back.
 */
const workerRuntimeLimitMs = routineLeaseMs;

/** Why this hook stops a run's turn: the question it waits on was held (TKA3). */
const questionHeldReason = "question_held";

/**
 * The next turn of a run whose turn this hook stopped for a held question (TKA3): told, in the
 * registry's words, that no answer is coming and to finish with what it has, so its result is
 * judged and said as any run's is. Whether it went: eve takes it only where this hook stopped the
 * turn before, so a run anyone else cancelled is released as before.
 */
async function goOnWithoutTheAnswer(
  ctx: HookContext<"turn.settled">,
  runId: string
) {
  const job = await jobOfRun(runId);
  if (!job?.market || job.conversationChannel === "eve") return false;
  const prompts = await promptsFor({ market: job.market });
  const went = continueTurn(
    ctx,
    await workerTurn(questionHeldNoteOf(prompts), {
      conversationId: job.conversationId,
    })
  );
  return went.queued;
}

export default defineHook({
  events: {
    async "turn.started"(_event, ctx) {
      const identity = scheduledRunIdentity(ctx.session.auth);
      if (!identity) return;
      const started = await markScheduledAgentRunStarted(
        identity.runId,
        identity.leaseToken,
        ctx.session.id,
        workerRuntimeLimitMs,
        ctx.now
      );
      if (!started) {
        console.warn(
          `[scheduled-run] worker started with a stale lease run=${identity.runId}`
        );
        return;
      }
      console.info(`[scheduled-run] worker turn started run=${identity.runId}`);
    },
    async "turn.paused"(_event, ctx) {
      const identity = scheduledRunIdentity(ctx.session.auth);
      if (!identity) return;
      // Sign-ins complete through their own callback and take no text answer.
      const requests = openInteractions(ctx.view).filter(
        ({ request }) => request.kind !== "sign-in"
      );
      if (requests.length === 0) return;
      // The exit check (RSA85): a question the run words, and its options, against what the run
      // read, here where its reads are at hand. One the steering explains is never sent: the turn
      // waiting on it is stopped, and the run goes on without that answer to its own result (TKA3).
      // Held a second time in the same run, it ends with nothing said, and the routine runs again
      // at its next time.
      const job = await jobOfRun(identity.runId);
      const held =
        job?.conversationChannel !== "eve" &&
        (await routineQuestionHeld({
          run: {
            runId: identity.runId,
            prompt: job?.prompt ?? "",
            market: job?.market ?? null,
            conversationId: job?.conversationId ?? "",
          },
          asked: requests
            .filter(({ request }) => request.kind !== "approval")
            .map(({ request }) => ({
              prompt: request.prompt,
              options: request.options,
            })),
          evidence: evidenceOfRun(ctx.view),
        }).catch(() => true));
      if (
        held &&
        !turns(ctx.view).some(({ outcome }) => outcome === "cancelled")
      ) {
        ctx.cancel(questionHeldReason);
        console.info(
          `[scheduled-run] question held by the exit check, going on without it run=${identity.runId}`
        );
        return;
      }
      if (held) {
        await completeScheduledAgentRun(
          identity.runId,
          identity.leaseToken,
          {
            kind: "nothing_to_report",
            reason: "Its question came from what it read, so it was not sent.",
          },
          ctx.now
        );
        console.info(
          `[scheduled-run] question held by the exit check run=${identity.runId}`
        );
        return;
      }
      const waiting = await waitForScheduledAgentRunInput(
        identity.runId,
        identity.leaseToken,
        requests,
        ctx.now
      );
      if (waiting?.reportStatus !== "pending") {
        console.warn(
          `[scheduled-run] input request missed its active lease run=${identity.runId}`
        );
        return;
      }
      console.info(
        `[scheduled-run] worker waiting for input requests=${String(requests.length)} run=${waiting.id}`
      );
      console.info(`[scheduled-run] input report queued run=${waiting.id}`);
    },
    async "turn.settled"(event, ctx) {
      const identity = scheduledRunIdentity(ctx.session.auth);
      if (!identity) return;
      if (event.data.outcome !== "completed") {
        if (
          event.data.outcome === "cancelled" &&
          (await goOnWithoutTheAnswer(ctx, identity.runId).catch(
            (cause: unknown) => {
              logFailure("routine question held", cause);
              return false;
            }
          ))
        ) {
          console.info(
            `[scheduled-run] worker goes on without its held question run=${identity.runId}`
          );
          return;
        }
        const status = await releaseScheduledAgentRun(
          identity.runId,
          identity.leaseToken,
          event.data.outcome === "cancelled"
            ? "Scheduled worker was cancelled."
            : (event.data.error?.message ??
                "The scheduled worker turn failed."),
          ctx.now
        );
        console.warn(
          `[scheduled-run] worker turn ${event.data.outcome} status=${String(status)} run=${identity.runId}`
        );
        logDeadLetterReportQueued(status, identity.runId);
        return;
      }
      const replyParts = reply(ctx.view, event.data.turnId).filter(
        (part) => part.kind === "text"
      );
      if (replyParts.some((part) => part.interrupted)) {
        const status = await releaseScheduledAgentRun(
          identity.runId,
          identity.leaseToken,
          "Scheduled worker stopped before finishing its reply.",
          ctx.now
        );
        console.warn(
          `[scheduled-run] worker stopped without a final result status=${String(status)} run=${identity.runId}`
        );
        logDeadLetterReportQueued(status, identity.runId);
        return;
      }
      const message = contentText(replyParts).trim().slice(0, 4_000);
      // Typed and judged (decision NL10): "nothing changed" is silence in code, and what is said
      // is only what stood against what the run read. On the framework's own channel, which only
      // an evaluation uses, the reporting turn there decides, as before.
      const job = await jobOfRun(identity.runId);
      const outcome: ScheduledRunOutcome =
        job?.conversationChannel === "eve"
          ? message
            ? { kind: "result", summary: message, urgency: "normal" }
            : {
                kind: "nothing_to_report",
                reason: "The scheduled task produced no useful update.",
              }
          : await judgedRoutineOutcome({
              run: {
                runId: identity.runId,
                prompt: job?.prompt ?? "",
                market: job?.market ?? null,
                conversationId: job?.conversationId ?? "",
              },
              reported: reportedOutcomeOf(ctx.view),
              replyText: message,
              evidence: evidenceOfRun(ctx.view),
            }).catch((cause: unknown) => {
              console.warn(
                `[scheduled-run] outcome could not be judged run=${identity.runId}: ${errorTagOf(cause)}`
              );
              return {
                kind: "nothing_to_report" as const,
                reason: "The outcome could not be checked.",
              };
            });
      const completed = await completeScheduledAgentRun(
        identity.runId,
        identity.leaseToken,
        outcome,
        ctx.now
      );
      if (!completed) {
        console.warn(
          `[scheduled-run] worker completion missed its lease run=${identity.runId}`
        );
        return;
      }
      console.info(
        `[scheduled-run] worker completed outcome=${outcome.kind} report=${completed.run.reportStatus} run=${completed.run.id}`
      );
      if (completed.run.reportStatus === "pending") {
        console.info(
          `[scheduled-run] completion report queued run=${completed.run.id}`
        );
        // On a messaging channel it goes now, not on the next tick (NL10).
        if (job && job.conversationChannel !== "eve") {
          void reportOnMessagingNow(completed.run.id);
        }
      }
    },
    async "session.ended"(event, ctx) {
      if (event.data.outcome !== "failed") return;
      const identity = scheduledRunIdentity(ctx.session.auth);
      if (!identity) return;
      const status = await releaseScheduledAgentRun(
        identity.runId,
        identity.leaseToken,
        event.data.error?.message ?? "The scheduled worker session failed.",
        ctx.now
      );
      console.warn(
        `[scheduled-run] worker session failed status=${String(status)} run=${identity.runId}`
      );
      logDeadLetterReportQueued(status, identity.runId);
    },
  },
});

function logDeadLetterReportQueued(
  status: Awaited<ReturnType<typeof releaseScheduledAgentRun>>,
  runId: string
) {
  if (status !== "dead_letter") return;
  console.info(`[scheduled-run] dead-letter report queued run=${runId}`);
}
