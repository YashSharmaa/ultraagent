/**
 * A plain reminder set in code (GAP-31, decision FI13): read after the message has been read for
 * danger, and before any model, so "remind me in 2 minutes to stretch" is set and said back in
 * under 2 s, with no question, as a self-reminder needs none (decision Y1). It goes in their own
 * words at its time (`sendReminder`), the same as one a model sets. A clock time asked of someone
 * whose zone nobody knows is left to a model, which asks them once.
 */
import { z } from "zod";
import type { productionComposition } from "@compose/production";
import type { ConversationRef } from "@core/ports/channel";
import { framedFromPerson } from "@core/control-plane/registry/framed";
import { reminderTask } from "@core/orchestration/routine-words";
import type { Ctl } from "@core/ports/common";
import {
  readReminder,
  reminderAt,
  reminderSay,
  reminderSetLine,
} from "@core/turn/reminder-words";
import { personZone } from "@core/turn/timezone/person";
import type { ChannelId } from "@core/control-plane/types";
import { db } from "@db";
import {
  findChannelIdentity,
  markBurstDispatched,
  openConversationTurn,
  settleConversationTurn,
} from "@db/services/messaging";
import { scheduleConversationChannels } from "@db/schema/schedules";
import { createScheduledAgentJob } from "@db/services/scheduled-agent-jobs";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { armReminder } from "@agent/lib/schedules/exact";
import { toldKey } from "@agent/lib/schedules/tools";
import { promptsFor } from "@agent/lib/registry/call";
import { sendOwed, sendRiders } from "./delivery";
import { auditLater, logFailure } from "./trace";

type Stack = ReturnType<typeof productionComposition.stackFor>;

const conversationChannelSchema = z.enum(scheduleConversationChannels);

/** Older than this when read, a message was held somewhere, and its "in 2 minutes" has moved. */
const heldMs = 2 * 60_000;

/**
 * Set it, say it back, and close the turn, or nothing at all where a model should read it. Whether
 * it was set.
 */
export async function setPlainReminder(input: {
  readonly words: string;
  readonly channel: ChannelId;
  readonly senderId: string;
  readonly userId: string;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subject: string;
  readonly turnKey: string;
  readonly inboundId: bigint;
  readonly stages: Readonly<Record<string, number>>;
  readonly stack: Stack;
  readonly ctl: Ctl;
  /** When they sent it, by their channel's clock, where it said. */
  readonly sentAt?: Date | null | undefined;
}) {
  // A message held while we were down meant "in 2 minutes" from when it was sent: a model tells
  // them it is past, as it always has, and nothing is set from now (decision NL4).
  if (
    input.sentAt !== undefined &&
    input.sentAt !== null &&
    Date.now() - input.sentAt.getTime() > heldMs
  ) {
    return false;
  }
  const ask = readReminder(input.words);
  if (!ask) return false;
  // The framework's own channel has no reminders of this kind: only a person's chat app.
  const channel = conversationChannelSchema.safeParse(input.channel);
  if (!channel.success) return false;
  // The market has to serve reminders at all, as the model's tool would be refused.
  const allowed = await input.stack
    .authorize(
      { tool: "schedules-create", effectClass: "reversible" },
      input.ctl
    )
    // A rule that would ask first refuses the tool at the gate, so this does not set one (AF5).
    .then(({ outcome }) => outcome === "allow")
    .catch(() => false);
  if (!allowed) return false;
  const now = Date.now();
  const identity = await findChannelIdentity(
    db,
    input.channel,
    input.senderId
  ).catch(() => undefined);
  if (!identity) return false;
  const zone = personZone(identity, now).zone;
  const at = reminderAt(ask.when, now, zone);
  if (at === undefined) return false;
  let job: Awaited<ReturnType<typeof createScheduledAgentJob>>;
  try {
    job = await createScheduledAgentJob(
      accessScopeForUser(`better-auth:${input.userId}`),
      {
        conversationChannel: channel.data,
        conversationId: input.conversationId,
        market: input.market,
        missedRunPolicy: "run_latest",
        // What to be reminded of, in their words as their message holds them (PRG238, PRG239).
        prompt: reminderTask(framedFromPerson(ask.what)),
        prompts: await promptsFor({ market: input.market }),
        say: reminderSay(ask.what),
        timeNamed: true,
        timing: { kind: "once", at: new Date(at).toISOString() },
      }
    );
  } catch (cause) {
    // Over the routine limit, or anything else: a model hears it and says so in its own words.
    logFailure("plain reminder", cause);
    return false;
  }
  try {
    await openConversationTurn(db, {
      turnKey: input.turnKey,
      conversationId: input.conversationId,
      market: input.market,
      stages: input.stages,
      tags: { route: "reminder", triage: "words" },
    });
    // A reminder due within the minute goes at its own moment, not on the next tick (NL12).
    armReminder(job);
    // Their own instruction is the consent for it, kept with what it says.
    auditLater({
      type: "consent.recorded",
      actor: { kind: "user" },
      subject: input.subject,
      market: input.market,
      channel: input.channel,
      target: { kind: "schedule", id: job.id },
      reasonCode: "proactive_requested",
    });
    const line = reminderSetLine(ask, at, now, zone);
    await sendOwed({
      conversationId: input.conversationId,
      conversation: input.conversation,
      market: input.market,
      subjectHash: input.subject,
      turnKey: input.turnKey,
      inboundId: input.inboundId,
      // Keyed by the stored reminder, as the tool's own line is, so a "that" next names it (OG9).
      key: toldKey(input.turnKey, "set", job.id),
      body: line,
      bubbles: [line],
    });
    await markBurstDispatched(db, input.turnKey);
    await settleConversationTurn(db, {
      turnKey: input.turnKey,
      conversationId: input.conversationId,
      outcome: "answered",
      settledAt: Date.now(),
    }).catch((cause: unknown) => {
      logFailure("reminder turn", cause);
    });
    // What rode this turn while code answered it (a reminder that went off meanwhile) has no answer
    // left to go with, and nothing else ends this turn: it goes now, never dropped (RBC5, LNM3).
    await sendRiders({
      conversationId: input.conversationId,
      conversation: input.conversation,
      market: input.market,
      subjectHash: input.subject,
    }).catch((cause: unknown) => {
      logFailure("riders", cause);
    });
  } catch (cause) {
    // It is set. Saying so is what failed, and the sweep answers what was not answered.
    logFailure("plain reminder said", cause);
  }
  return true;
}
