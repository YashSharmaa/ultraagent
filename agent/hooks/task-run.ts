import { defineHook } from "eve/hooks";
import type { HookContext } from "eve/hooks";
import { call, interaction, openInteractions, turns } from "eve/events";
import type { Interaction } from "eve/events";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import {
  askAboutWorker,
  questionHeldNoteOf,
} from "@agent/lib/orchestration/approvals";
import {
  flightKey,
  inFlightSettled,
  inFlightStarted,
} from "@agent/lib/orchestration/liveness";
import { asWorkerSession } from "@agent/lib/orchestration/control";
import { concludeWorker, workerFailed } from "@agent/lib/orchestration/outcome";
import { promptsFor } from "@agent/lib/registry/call";
import { continueTurn, workerTurn } from "@agent/lib/registry/eve-words";
import { logFailure, withTrace } from "@agent/lib/messaging/trace";
import { db } from "@db";
import {
  noteTaskProgress,
  readTask,
  releaseRecordsCall,
  setTaskSession,
} from "@db/services/tasks";

/** Why this hook stops a worker's turn: the question it waits on was held (TKA2). */
const questionHeldReason = "question_held";

/**
 * Questions this process already held, by session and question, so the `turn.paused` that follows
 * the `interaction.opened` of the same question stops the turn again without a second exit check
 * (each up to 30 seconds, twice over). Bounded: the oldest goes first.
 */
const heldAsks = new Set<string>();
const heldAsksLimit = 500;

function noteHeld(key: string) {
  heldAsks.add(key);
  const oldest = heldAsks.values().next().value;
  if (heldAsks.size > heldAsksLimit && oldest !== undefined) {
    heldAsks.delete(oldest);
  }
}

/**
 * A question this worker is waiting on, put to the person through the coordinator. It is asked
 * at most once: a task already waiting on a person asks nothing more (`askAboutWorker`).
 *
 * One the exit check held (TKA2) is never sent, and nobody will answer it, so the turn waiting on
 * it is stopped here and the worker goes on without it (`goOnWithoutTheAnswer`): before, it sat
 * frozen until the sweep called it dead. A worker held a second time in the same session ends on
 * what it has, judged as any hand-back is, or with the plain line a job with nothing says.
 */
async function askAboutOpen(
  ctx: Pick<HookContext, "session" | "view" | "cancel">,
  wanted?: string
) {
  const worker = taskWorkerIdentity(ctx.session.auth);
  if (!worker) return;
  const named =
    wanted === undefined ? undefined : interaction(ctx.view, wanted);
  const asked: Interaction | undefined =
    named?.status === "open" && named.request.kind !== "sign-in"
      ? named
      : openInteractions(ctx.view).find(
          ({ request }) => request.kind !== "sign-in"
        );
  if (!asked) return;
  const heldKey = `${ctx.session.id}:${asked.interactionId}`;
  if (heldAsks.has(heldKey)) {
    ctx.cancel(questionHeldReason);
    return;
  }
  const { held } = await withTrace({ traceId: worker.traceId }, () =>
    askAboutWorker(worker, asked)
  ).catch((cause: unknown) => {
    logFailure("task ask", cause);
    return { held: false };
  });
  if (!held) return;
  noteHeld(heldKey);
  const heldBefore = turns(ctx.view).some(
    ({ outcome }) => outcome === "cancelled"
  );
  if (heldBefore) {
    await asWorkerSession(worker, () =>
      concludeWorker(worker.taskId, {
        canContinue: false,
        attempt: worker.attempt,
      })
    ).catch((cause: unknown) => {
      logFailure("task end", cause);
    });
  }
  ctx.cancel(questionHeldReason);
}

/**
 * The next turn of a worker whose turn this hook stopped for a held question (TKA2): told, in the
 * registry's words, that no answer is coming and to finish with what it has. Only while its row
 * still says it is running in this try; eve itself takes the turn only where this hook stopped the
 * one before (a cancel of anyone else's is `not-completed`), so a job someone cancelled stays so.
 */
async function goOnWithoutTheAnswer(
  ctx: HookContext<"turn.settled">,
  worker: { readonly taskId: string; readonly attempt: number }
) {
  const task = await readTask(db, worker.taskId);
  if (task?.status !== "running" || task.attempts !== worker.attempt) return;
  const prompts = await promptsFor({ market: task.market, taskId: task.id });
  continueTurn(
    ctx,
    await workerTurn(questionHeldNoteOf(prompts), {
      conversationId: task.conversationId,
    })
  );
}

/** Calls that last as long as a task does. Their liveness is the task's own (NL6). */
const waitsOnATask: ReadonlySet<string> = new Set([
  "run_browser",
  "eve__task_wait",
  "eve__task_cancel",
]);

/**
 * A worker's life as the framework tells it. This only ever runs for a worker's own session, whose
 * channel has no way to a person, and it runs in line, so it never throws: a hook that does fails
 * the turn it is watching. A process that dies in the middle of any of this leaves a row for the sweep.
 */
export default defineHook({
  events: {
    async "session.started"(_event, ctx) {
      const worker = taskWorkerIdentity(ctx.session.auth);
      if (!worker) return;
      await setTaskSession(db, {
        taskId: worker.taskId,
        sessionId: ctx.session.id,
      }).catch((cause: unknown) => {
        logFailure("task session", cause);
      });
    },
    "call.started"(event, ctx) {
      // A call a task serves, such as `run_browser`, or a wait on one, lasts as long as the task
      // does: its browser beats for it, and a wedged task must not be beaten for by its caller.
      const name = call(ctx.view, event.data.callId)?.name;
      if (
        event.data.taskId !== undefined ||
        name === undefined ||
        waitsOnATask.has(name)
      ) {
        return;
      }
      inFlightStarted(
        ctx.session.auth,
        flightKey(ctx.session.id, `call:${event.data.callId}`)
      );
    },
    async "call.settled"(event, ctx) {
      inFlightSettled(
        ctx.session.auth,
        flightKey(ctx.session.id, `call:${event.data.callId}`)
      );
      const worker = taskWorkerIdentity(ctx.session.auth);
      if (!worker) return;
      // A count whose process died while it read (RLY24): its step's recovery ends it abandoned,
      // here, before the model is asked again. The relayed calls it held and never began go back
      // to the job, and its death is kept: the same count is made once more, and refused after a
      // second death in the job (RLY58).
      if (
        event.data.outcome === "abandoned" &&
        call(ctx.view, event.data.callId)?.name === "tally"
      ) {
        await releaseRecordsCall(db, worker.taskId, event.data.callId).catch(
          (cause: unknown) => {
            logFailure("records relayed calls", cause);
          }
        );
      }
      await noteTaskProgress(db, {
        taskId: worker.taskId,
        now: Date.now(),
      }).catch((cause: unknown) => {
        logFailure("task progress", cause);
      });
    },
    "model.requested"(event, ctx) {
      inFlightStarted(
        ctx.session.auth,
        flightKey(ctx.session.id, `model:${event.data.runId}`)
      );
    },
    "model.settled"(event, ctx) {
      inFlightSettled(
        ctx.session.auth,
        flightKey(ctx.session.id, `model:${event.data.runId}`)
      );
    },
    /**
     * A question its browser asked, relayed up while this worker sat in `eve__task_wait`. The
     * framework announces `turn.paused` only when the turn was waiting on a question already, so a
     * question relayed into a turn parked on its task was never put to anyone, and the job sat
     * still until the stale sweep 10 minutes later (the wave 5 hang, NL7). Asked here as it opens.
     */
    async "interaction.opened"(event, ctx) {
      if (event.data.request.kind === "sign-in") return;
      await askAboutOpen(ctx, event.data.interactionId);
    },
    async "turn.paused"(_event, ctx) {
      await askAboutOpen(ctx);
    },
    async "turn.settled"(event, ctx) {
      const worker = taskWorkerIdentity(ctx.session.auth);
      if (!worker) return;
      // Whatever this ends, its own session is let go after the hook returns (OPS3-3).
      await asWorkerSession(worker, async () => {
        if (event.data.outcome === "completed") {
          const { gap } = await concludeWorker(worker.taskId, {
            canContinue: true,
            attempt: worker.attempt,
          });
          if (gap) {
            // The registry's words, their digest on the ledger first, for the conversation the
            // worker works for (registry batch 7b, PRG233).
            const task = await readTask(db, worker.taskId);
            continueTurn(
              ctx,
              await workerTurn(gap, {
                conversationId: task?.conversationId ?? null,
              })
            );
          }
          return;
        }
        // Cancelled is something this system did, and the row already says why; or this hook
        // stopped a turn waiting on a held question, and the worker goes on without it (TKA2).
        if (event.data.outcome === "cancelled") {
          await goOnWithoutTheAnswer(ctx, worker);
          return;
        }
        await workerFailed(worker.taskId, worker.attempt);
      }).catch((cause: unknown) => {
        logFailure("task end", cause);
      });
    },
    async "session.ended"(event, ctx) {
      if (event.data.outcome !== "failed") return;
      const worker = taskWorkerIdentity(ctx.session.auth);
      if (worker) {
        await asWorkerSession(worker, () =>
          workerFailed(worker.taskId, worker.attempt)
        );
      }
    },
  },
});
