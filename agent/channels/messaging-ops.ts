import { defineChannel, POST } from "eve/channels";
import type { ScheduleToFn } from "eve/schedules";
import { SessionNotActiveError } from "eve/sessions";
import { z } from "zod";
import {
  alertJobs,
  ledgerJobs,
  observabilityJobs,
  statusJobs,
  vendorItemJobs,
} from "@compose/production";
import { db } from "@db";
import { deploymentFieldKeys } from "@db/sealing/cipher";
import { eraseLateRows } from "@db/services/erasure";
import { sealFieldsAtRest } from "@db/services/fields-at-rest";
import { noteScheduleRun } from "@db/services/schedule-runs";
import { consolidateMemories } from "@agent/lib/memory/consolidate";
import { sweepMessaging } from "@agent/lib/messaging/sweep";
import { sweepBoards } from "@agent/lib/messaging/board";
import type { SessionEnder } from "@agent/lib/rights/erasure";
import { retentionHooks } from "@agent/lib/rights/retention-hooks";
import { holdsInternalSecret } from "@agent/lib/internal-secret";
import { dispatchDueWork } from "@agent/lib/schedules/dispatch";
import { sweepLiveHandoffs } from "@agent/lib/live/offer";
import { nudgeNewcomers, offerHelp } from "@agent/lib/proactive/help";
import { dispatchPrecall } from "@agent/lib/proactive/precall";
import { runComputeReaper } from "@agent/lib/compute/reaper";
import { checkMonitors } from "@agent/lib/monitors/sweep";
import { sweepMailPush } from "@agent/lib/mail-push/ping";
import { sweepMoney } from "@agent/lib/money/sweep";
import { sweepTrips } from "@agent/lib/trips/sweep";
import { conductChains } from "@agent/lib/errands/conductor";
import { sweepAutomations } from "@agent/lib/automations/sweep";
import { sweepTasks } from "@agent/lib/orchestration/sweep";
import { settleOpenPayments } from "@agent/lib/payments/settle";
import { sweepFollowedOrders } from "@agent/lib/commerce/after-sale-looks";
import { sendBetaNotices } from "@agent/lib/messaging/invites";
import { sweepTravelDesk } from "@agent/lib/travel/sweep";
import {
  heartbeatName,
  recoverIfDown,
} from "@agent/lib/orchestration/recovery";
import { logFailure } from "@agent/lib/messaging/trace";
import { turnSenderFor } from "@agent/lib/messaging/turn-sender";
import { sendThrough } from "@agent/lib/registry/eve-words";
import imessage from "./imessage";
import simulator from "./simulator";
import telegram from "./telegram";
import whatsapp from "./whatsapp";

/** Every channel a sweep can start a turn on. Each real channel adds itself here. */
const channels = { simulator, imessage, telegram, whatsapp } as const;

/** Ending a session, from a place that has no route's handle on its channel. */
export function sessionEnderWith(to: ScheduleToFn): SessionEnder {
  return async (channel, conversationId) => {
    if (
      channel !== "simulator" &&
      channel !== "imessage" &&
      channel !== "telegram" &&
      channel !== "whatsapp"
    ) {
      return;
    }
    await sendThrough(
      to,
      channels[channel],
      { conversationId, end: true },
      undefined,
      { auth: null }
    ).catch((cause: unknown) => {
      // Nothing open there is what this wanted anyway.
      if (!SessionNotActiveError.is(cause)) throw cause;
    });
  };
}

const sweepRequestSchema = z.strictObject({
  strandedAfterMs: z.number().int().nonnegative().optional(),
  silentAfterMs: z.number().int().nonnegative().optional(),
  taskStaleAfterMs: z.number().int().nonnegative().optional(),
  taskSilentAfterMs: z.number().int().nonnegative().optional(),
});

/** A job a route ran, answered with what it returned, or that it ran where it returns nothing. */
async function ranJob(run: Promise<unknown>) {
  return Response.json({ ran: true, result: (await run) ?? null });
}

export async function sweepWithTo(
  to: ScheduleToFn,
  limits: z.infer<typeof sweepRequestSchema> = {}
) {
  const { taskStaleAfterMs, taskSilentAfterMs, ...messaging } = limits;
  // Before the heartbeat: whether this process came back from an outage, which only the last
  // heartbeat can show, then what that outage left to do (decision NL1). A process that could not
  // tell writes no heartbeat, so the gap is still there for the next sweep to see.
  const recovery = await recoverIfDown();
  // So `pnpm ctl doctor --production` can tell that something runs the timers at all, whether
  // the schedule or the route a host with no schedule runner calls.
  if (recovery.noted) {
    await noteScheduleRun(db, heartbeatName, new Date()).catch(
      (cause: unknown) => {
        logFailure("schedule heartbeat", cause);
      }
    );
  }
  const swept = await sweepMessaging({
    ...messaging,
    senderFor: (channel) => turnSenderFor(to, channel),
    endSession: sessionEnderWith(to),
  });
  return {
    ...swept,
    recovery,
    tasks: await sweepTasks(to, {
      staleAfterMs: taskStaleAfterMs,
      silentAfterMs: taskSilentAfterMs,
    }),
  };
}

/** For a host with no schedule runner, and for a test that cannot wait for the cron. */
export default defineChannel({
  routes: [
    POST("/internal/messaging/sweep", async (request, { to }) => {
      if (!holdsInternalSecret(request)) {
        return new Response(null, { status: 401 });
      }
      const limits = sweepRequestSchema.safeParse(
        await request.json().catch(() => ({}))
      );
      if (!limits.success) return new Response(null, { status: 400 });
      return Response.json({
        ...(await sweepWithTo(to, limits.data)),
        // What the schedule runner does each minute, for a host that has none.
        due: await dispatchDueWork(to),
        // And the live links' timers and kill switch (CB1), which the schedule runs on its own.
        live: { ended: await sweepLiveHandoffs(to) },
      });
    }),
    // This server telling itself a worker has come free, from somewhere that holds no handle.
    POST("/internal/tasks/tick", async (request, { to }) => {
      if (!holdsInternalSecret(request)) {
        return new Response(null, { status: 401 });
      }
      return Response.json(await sweepTasks(to));
    }),
    // Help the agent thinks of itself and the one nudge, as `agent/schedules/proactive-help.ts`.
    POST("/internal/proactive/:job", async (request, { params }) => {
      if (!holdsInternalSecret(request)) {
        return new Response(null, { status: 401 });
      }
      switch (params.job) {
        case "help":
          return Response.json(await offerHelp());
        case "nudge":
          return Response.json(await nudgeNewcomers());
        // The nudge before a call, as `agent/schedules/precall.ts` (PCN2).
        case "precall":
          return Response.json(await dispatchPrecall());
        // Monitors, as `agent/schedules/monitors.ts` (decision MN1).
        case "monitors":
          return Response.json(await checkMonitors());
        // Automations, countdowns, place reminders and the weekly recap, as
        // `agent/schedules/automations.ts` (decision AT2).
        case "automations":
          return Response.json(await sweepAutomations());
        // Gmail's push watches and the safety read, as `agent/schedules/mail-push.ts` (decisions
        // GPU7, R7-6). Nothing speaks first about a connection any more: the reply that needs it
        // says so (GPU13).
        case "mail-push":
          return Response.json(await sweepMailPush());
        // The pinned boards and their morning editions, as `agent/schedules/board.ts` (BD1, BD2).
        case "board":
          return Response.json(await sweepBoards());
        // Chains, as `agent/schedules/chains.ts` (decision CH3).
        case "chains":
          return Response.json(await conductChains());
        // Trips: check-in, the day's status and leaving, as `agent/schedules/trips.ts` (TR4 to TR8).
        case "trips":
          return Response.json({ looked: await sweepTrips() });
        // The money desk's cards, payees, chasers and cancels, as `agent/schedules/money.ts` (MO1).
        case "money":
          return Response.json({ sent: await sweepMoney() });
        // The coding workspace's reaper and its long-job watch, as `agent/schedules/compute-reaper.ts`
        // (HX64, HX165): on a host with no schedule runner, a long job's card still moves (XH2).
        case "compute":
          return Response.json(await runComputeReaper());
        // The rest of `agent/schedules`, each its schedule's own call, so nothing stops on a host
        // with no runner (cold audit 29, A2V14).
        case "pay-settle":
          return ranJob(settleOpenPayments());
        case "ops-alerts":
          return ranJob(alertJobs.tick());
        case "status-checks":
          return ranJob(statusJobs.tick());
        case "travel-holds":
          return ranJob(sweepTravelDesk());
        case "followed-orders":
          return ranJob(sweepFollowedOrders());
        case "beta-notices":
          return ranJob(sendBetaNotices());
        default:
          return new Response(null, { status: 404 });
      }
    }),
    // The ledger's jobs, the same ones `agent/schedules` runs, for a host with no runner.
    POST("/internal/ledger/:job", async (request, { params, to }) => {
      if (!holdsInternalSecret(request)) {
        return new Response(null, { status: 401 });
      }
      switch (params.job) {
        case "checkpoint":
          return Response.json(await ledgerJobs.checkpoint());
        case "verify":
          return Response.json(await ledgerJobs.verify());
        case "retention":
          return Response.json(
            await ledgerJobs.retention(retentionHooks(sessionEnderWith(to)))
          );
        case "memory":
          return Response.json(await consolidateMemories());
        // Every deletion's second pass, as `agent/schedules/erasure-late-rows.ts` (D13, finding 29).
        case "erasure-late-rows":
          return Response.json({
            found: await eraseLateRows(db, { now: new Date() }),
          });
        // What we made at a vendor and keep there for a while, deleted on time (A2V14), and the
        // telemetry's own folds, as their schedules run them.
        case "vendor-items":
          return ranJob(vendorItemJobs.sweep(AbortSignal.timeout(9 * 60_000)));
        case "usage-fold":
          return ranJob(observabilityJobs.fold());
        case "telemetry-rollups":
          return ranJob(observabilityJobs.minute());
        // What was kept before sealing began, sealed in place, as `agent/schedules/fields-at-rest.ts`
        // (DAR6): counts only, never a value.
        case "fields-at-rest":
          return Response.json({
            passes: await sealFieldsAtRest(db, {
              keys: deploymentFieldKeys(),
              until: Date.now() + 5 * 60_000,
            }),
          });
        default:
          return new Response(null, { status: 404 });
      }
    }),
  ],
});
