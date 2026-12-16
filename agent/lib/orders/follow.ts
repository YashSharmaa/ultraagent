/**
 * Tracking in chat at a pace that never nags (field round 2, C1; decision ORT6). After a place,
 * and after each look, one routine run is set for the next look on the vertical's cadence: it
 * calls `order_track`, sends the update line when there is one, and ends silent when there is
 * none (`report_outcome` no_update, NL10). The desk tells each piece of news once, claimed on the
 * ledger, so a run that overlaps a look the person asked for says nothing twice. One run per
 * order is waiting at a time; once the order is over, or past its follow window, none is set.
 */
import { z } from "zod";
import { nextCheckAt } from "@core/bookings/order-pace";
import type { OrderRecord } from "@core/bookings/orders";
import { orderTrackTask } from "@core/orchestration/routine-words";
import { scheduleConversationChannels } from "@db/schema/schedules";
import {
  createScheduledAgentJob,
  keepsTask,
  listScheduledAgentJobs,
} from "@db/services/scheduled-agent-jobs";
import { onDemandOrders } from "@config/settings";
import { logFailure } from "@agent/lib/messaging/trace";
import { promptsFor } from "@agent/lib/registry/call";
import { armReminder } from "@agent/lib/schedules/exact";
import { scheduleOwner } from "@agent/lib/schedules/tools";

export async function followOrder(
  context: Parameters<typeof scheduleOwner>[0],
  market: string,
  record: OrderRecord,
  now: number,
  nextAt: number | null = nextCheckAt(record, now, onDemandOrders)
) {
  if (nextAt === null) return;
  try {
    const owner = scheduleOwner(context);
    const channel = z
      .enum(scheduleConversationChannels)
      .exclude(["eve"])
      .safeParse(owner.conversation.conversationChannel);
    if (!channel.success) return;
    const jobs = await listScheduledAgentJobs(owner.scope, owner.conversation);
    // The routine's own words, a seed's (registry batch 7b, PRG239): what to call, and to say
    // nothing when nothing changed, with the order's id.
    const task = orderTrackTask(record.id);
    // One look waiting per order: the run that is looking now sets the next one, by the piece
    // its row keeps, whatever the view words it.
    if (
      jobs.some(
        (job) =>
          keepsTask(job, task) &&
          job.status === "active" &&
          job.nextRunAt !== null &&
          job.nextRunAt.getTime() > now
      )
    )
      return;
    const job = await createScheduledAgentJob(owner.scope, {
      conversationChannel: channel.data,
      conversationId: owner.conversation.conversationId,
      market,
      missedRunPolicy: "run_latest",
      prompt: task,
      prompts: await promptsFor({ market }),
      timeNamed: false,
      timing: { kind: "once", at: new Date(nextAt).toISOString() },
    });
    armReminder(job);
  } catch (cause) {
    // A look that could not be set never undoes an order that happened; they can still ask.
    logFailure("order follow-up", cause);
  }
}
