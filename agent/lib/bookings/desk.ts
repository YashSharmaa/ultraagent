/**
 * The booking lifecycle as a turn holds it (round two, BK-1 to BK-3; decision R2X7). One desk per
 * call, built here from what this market may use now: the partners its reservations chain lists
 * and the gate lets through, the database ledger, and the person's own schedules for reminders. A
 * site's recipe and a phone call stay off: the real-site rule refuses a final press on any real
 * site (RV1), and calls wait for counsel and a number (VOX6), so a place no partner knows gets a
 * link it finishes itself.
 */
import { z } from "zod";
import { moneyDesk } from "@config/money";
import { BookingDesk } from "@core/bookings/desk";
import type { PlannedReminder } from "@core/bookings/reminders";
import { bookingReminderTask } from "@core/orchestration/routine-words";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import { scheduleConversationChannels } from "@db/schema/schedules";
import { DbBookingLedger } from "@db/services/bookings";
import { createScheduledAgentJob } from "@db/services/scheduled-agent-jobs";
import { deleteBookingReminders } from "@db/services/scheduled-jobs";
import controlPlane from "@config/control-plane";
import { promptsFor } from "@agent/lib/registry/call";
import { armReminder } from "@agent/lib/schedules/exact";
import type { scheduleOwner } from "@agent/lib/schedules/tools";
import type { turnStack } from "@agent/lib/turn-stack";
import { logFailure } from "@agent/lib/messaging/trace";

type TurnStack = Awaited<ReturnType<typeof turnStack>>;
type Owner = ReturnType<typeof scheduleOwner>;

/** A reminder's own words carry this mark in its prompt, so a change or a cancel finds it. */
const reminderMark = (key: string) => `booking-reminder ${key}`;

/**
 * Reminders as the person's own: words at a time, no model behind them, under the same quiet hours
 * and daily cap as any self-reminder (BK-3, the bot-voice rule). Dropped by key. Tickets and
 * appointments plan theirs through this same path (field round 2, TAT5).
 */
export function bookingReminders(owner: Owner, market: string) {
  return async (change: {
    readonly drop: readonly string[];
    readonly add: readonly PlannedReminder[];
  }) => {
    const channel = z
      .enum(scheduleConversationChannels)
      .exclude(["eve"])
      .safeParse(owner.conversation.conversationChannel);
    if (!channel.success) return;
    // Dropped across every conversation of theirs, not only this one: a change from another
    // chat takes back what the booking set here (cold audit 32).
    if (change.drop.length > 0) {
      await deleteBookingReminders(db, {
        workspaceId: owner.scope.workspaceId,
        createdByUserId: owner.scope.userId,
        prompts: change.drop.map(reminderMark),
      });
    }
    // The routines' words, as their rows keep them in plain text, from the market's view.
    const prompts = await promptsFor({ market });
    const made = await Promise.all(
      change.add.map((reminder) =>
        createScheduledAgentJob(owner.scope, {
          conversationChannel: channel.data,
          conversationId: owner.conversation.conversationId,
          market,
          missedRunPolicy: "run_latest",
          // Its mark and key, a seed's (PRG239): a change or a cancel finds it by this mark.
          prompt: bookingReminderTask(reminder.key),
          prompts,
          say: reminder.lines.join(" "),
          timeNamed: false,
          timing: { kind: "once", at: new Date(reminder.dueAt).toISOString() },
        })
      )
    );
    for (const job of made) armReminder(job);
  };
}

/** The desk for this call, with every partner the market may use now. */
export async function bookingDeskFor(input: {
  readonly turn: TurnStack;
  readonly owner: Owner;
  readonly ctl: Ctl;
}) {
  const { turn, owner, ctl } = input;
  const partners = await turn.stack.reservationPartners(ctl);
  const desk = new BookingDesk({
    ledger: new DbBookingLedger(db),
    now: Date.now,
    newId: () => crypto.randomUUID(),
    reminders: async (change) => {
      // A reminder that could not be set never undoes a booking that happened.
      await bookingReminders(
        owner,
        turn.routing.market
      )(change).catch((cause: unknown) => {
        logFailure("booking reminders", cause);
      });
    },
    partners,
    agentName: controlPlane.product.name,
    currency:
      Object.entries(moneyDesk.invoiceTax).find(
        ([market]) => market === turn.routing.market
      )?.[1].currency ?? "USD",
  });
  return { desk, partners };
}
