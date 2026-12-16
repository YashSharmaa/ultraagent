/**
 * Reactions as shortcuts (decision BD4, bet B5, NT-01 and NT-02): a reaction that asks for something
 * gets one question with buttons, and nothing is ever committed by the reaction itself. An alarm
 * clock (Telegram's writing hand or sleeping face) on any message of theirs or ours asks when to
 * remind them, and a tap sets the reminder in code with no approval, because it goes only to them.
 * Eyes on a message with a page in it offer to watch it, and a tap says so as words for the turn that
 * sets the watch with its first look. A cross on a job's card asks whether to stop that job. A thumbs
 * down on "Sending in 20 s." takes the send back (BD3). Only the person whose chat it is, on a way of
 * reaching them that proves it, where the market has shortcuts on.
 */
import type { ScheduleToFn } from "eve/schedules";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import type { ChannelDoor } from "@compose/door";
import { ownEntry } from "@core/control-plane/decide";
import { framedFromRecord } from "@core/control-plane/registry/framed";
import { reactionReminderTask } from "@core/orchestration/routine-words";
import { boardWhen, localDay, localHour } from "@core/living/board";
import { shortTaskId } from "@core/orchestration/task";
import type {
  ButtonRows,
  ChannelEvent,
  ConversationRef,
} from "@core/ports/channel";
import { scanForCards } from "@core/safety/card-guard";
import { senderIsProven } from "@core/turn/entry";
import { decideReaction } from "@core/turn/reaction";
import { timeAt } from "@core/turn/timezone/clock";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { inboundByProviderId, messageById } from "@db/services/board";
import {
  findChannelIdentity,
  findOutboundByProviderId,
} from "@db/services/messaging";
import { offerOnMessage } from "@db/services/offers";
import { claimDoorEvent } from "@db/services/onboarding";
import { readConversationForProactive } from "@db/services/proactive";
import { createScheduledAgentJob } from "@db/services/scheduled-agent-jobs";
import { scheduleConversationChannels } from "@db/schema/schedules";
import { conversationIdFor, openTasksOfConversation } from "@db/services/tasks";
import { ensureScope } from "@db/services/scope";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { armReminder } from "../schedules/exact";
import { promptsFor } from "../registry/call";
import { cancelTasks } from "../orchestration/start";
import { boardSoon, provenOwnerOf } from "./board";
import { sendOwed } from "./delivery";
import { logFailure, traceMetric } from "./trace";
import { undoFromReaction } from "./undo";

type ReactionEvent = Extract<ChannelEvent, { readonly type: "reaction.in" }>;
type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

/** A reminder's words, at most this long: what it was on, said back to them. */
const reminderWordsChars = 120;
/** "Tonight 8 pm" is offered only before this hour, so it is never already past. */
const tonightUntilHour = 19;

/** The first page in some words, for a watch. Only http or https. */
function firstLinkIn(text: string) {
  const match = /https?:\/\/[^\s<>"“”]+/u.exec(text);
  return match?.[0]?.replace(/[).,;!?]+$/u, "");
}

/** What a reminder says when it goes: the words it was on, short, never a card number. */
function reminderWords(body: string) {
  const plain = scanForCards(body)
    .scrubbed.replaceAll(/https?:\/\/\S+/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (plain === "") return undefined;
  return plain.length > reminderWordsChars
    ? `${plain.slice(0, reminderWordsChars - 1).trimEnd()}…`
    : plain;
}

type MessageRow = NonNullable<Awaited<ReturnType<typeof messageById>>>;

/** The pick a card of ours offered, where the message is one (CC1's offer, 7A's rows). */
async function pickOnMessage(conversationId: string, message: MessageRow) {
  if (message.direction !== "out") return undefined;
  const offer = await offerOnMessage(db, {
    conversationId,
    messageKey: message.idempotencyKey,
    turnKey: message.turnKey,
    now: Date.now(),
  }).catch(() => undefined);
  return (
    offer?.picks.find(({ number }) => number === offer.pick) ?? offer?.picks[0]
  );
}

/** What a watch on this message would read: its card's pick's page, or the first page in it. */
async function watchedLinkOf(conversationId: string, message: MessageRow) {
  const pick = await pickOnMessage(conversationId, message);
  return pick?.link ?? firstLinkIn(message.body);
}

// The keys a shortcut's question carries ------------------------------------------------------------

/** `r:m:<row>:<1|2|3>` remind, `r:w:<row>:<p|c|n>` watch, `r:x:<task>:<y|n>` stop. */
const shortcutTap =
  /^r:(?:(?<remind>m):(?<remindRow>\d{1,19}):(?<when>[123])|(?<watch>w):(?<watchRow>\d{1,19}):(?<how>[pcn])|(?<stop>x):(?<task>[0-9a-f-]{8}):(?<yes>[yn]))$/u;

/** When a reminder from a shortcut goes, by its button: an hour, tonight at 8, tomorrow at 9. */
function remindAt(choice: string, now: number, zone: string | undefined) {
  if (choice === "1" || zone === undefined) return now + 60 * 60_000;
  const today = localDay(now, zone);
  const day =
    choice === "2"
      ? today
      : localDay(now + 24 * 60 * 60_000, zone) === today
        ? localDay(now + 30 * 60 * 60_000, zone)
        : localDay(now + 24 * 60 * 60_000, zone);
  const answer = timeAt({
    now,
    zone,
    at: `${day}T${choice === "2" ? "20:00" : "09:00"}`,
  });
  const at = "instant" in answer ? Date.parse(answer.instant) : Number.NaN;
  return Number.isNaN(at) || at <= now ? now + 60 * 60_000 : at;
}

interface Owner {
  readonly conversationId: string;
  readonly market: string;
  readonly userId: string;
  readonly subjectHash: string;
}

async function ask(input: {
  readonly owner: Owner;
  readonly conversation: ConversationRef;
  readonly key: string;
  readonly text: string;
  readonly buttons?: ButtonRows | undefined;
}) {
  await sendOwed({
    conversationId: input.owner.conversationId,
    conversation: input.conversation,
    market: input.owner.market,
    subjectHash: input.owner.subjectHash,
    key: input.key,
    body: input.text,
    bubbles: [input.text],
    buttons: input.buttons,
  });
}

/**
 * A reaction that asks for something, answered with its one question; an undo on a countdown; or
 * nothing, and the reaction goes on to be the signal it always was.
 */
export async function passReactionShortcut(input: {
  readonly door: ChannelDoor;
  readonly event: ReactionEvent;
}): Promise<"handled" | "not_ours"> {
  const { door, event } = input;
  if (event.op !== "add") return "not_ours";
  const channel = event.conversation.channel;
  const where = {
    channel,
    providerConversationId: event.conversation.conversationId,
    providerMessageId: event.message.messageId,
  };
  const ours = await findOutboundByProviderId(db, where);
  const theirs = ours ? undefined : await inboundByProviderId(db, where);
  const target = ours ?? theirs;
  if (!target) return "not_ours";
  const identity = await findChannelIdentity(db, channel, event.senderId);
  const { plane } = await productionComposition.source.effective();
  const decision = decideReaction({
    op: event.op,
    emoji: event.emoji,
    senderProven:
      event.transport !== undefined &&
      senderIsProven(plane, {
        channel,
        transport: event.transport,
        verifiedPhone: identity?.phoneE164 ?? undefined,
      }),
    senderIsOwner: identity !== undefined && identity.userId === target.userId,
    target: ours
      ? {
          idempotencyKey: ours.idempotencyKey,
          sentAt: ours.createdAt.getTime(),
        }
      : undefined,
    theirs: theirs ? { sentAt: theirs.createdAt.getTime() } : undefined,
    shortcuts:
      ownEntry(plane.markets, target.market)?.features.reactionShortcuts ===
      true,
    now: Date.now(),
  });
  if (decision.action !== "shortcut" && decision.action !== "undo") {
    return "not_ours";
  }
  const owner = await provenOwnerOf(door, event);
  if (!owner || owner.conversationId !== target.conversationId) {
    return "not_ours";
  }
  if (!(await claimDoorEvent(db, channel, event.eventId))) return "handled";
  const copy = plane.copy.touches;
  const conversation = event.conversation;
  traceMetric("reaction.shortcut", 1, {
    channel,
    kind: decision.action === "undo" ? "undo" : decision.shortcut,
  });
  if (decision.action === "undo") {
    await undoFromReaction({
      holdId: decision.holdId,
      owner,
      conversation,
      eventId: event.eventId,
    });
    return "handled";
  }
  const key = `shortcut:${event.eventId}`;
  const capabilities = await productionComposition
    .stackFor(owner.market)
    .channel.capabilities(conversation, {
      market: owner.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: owner.subjectHash,
    })
    .catch(() => undefined);
  const taps = capabilities?.buttons.callback === "native";
  if (decision.shortcut === "stop") {
    const open = await openTasksOfConversation(db, owner.conversationId);
    const task = open.find(({ id }) => id === decision.taskId);
    if (!task) {
      await ask({ owner, conversation, key, text: copy.tapClosed });
      return "handled";
    }
    const short = shortTaskId(task.id);
    await ask({
      owner,
      conversation,
      key,
      text: copy.stopAsk.replaceAll("{{label}}", task.label),
      buttons: taps
        ? [
            [
              {
                kind: "callback",
                label: copy.stopYes,
                value: `r:x:${short}:y`,
              },
              { kind: "callback", label: copy.stopNo, value: `r:x:${short}:n` },
            ],
          ]
        : undefined,
    });
    return "handled";
  }
  if (decision.shortcut === "watch") {
    const message = await messageById(db, {
      conversationId: owner.conversationId,
      id: target.id,
    });
    const pick = message
      ? await pickOnMessage(owner.conversationId, message)
      : undefined;
    const link =
      message === undefined
        ? undefined
        : await watchedLinkOf(owner.conversationId, message);
    if (link === undefined) {
      await ask({ owner, conversation, key, text: copy.watchNoLink });
      return "handled";
    }
    const row = String(target.id);
    await ask({
      owner,
      conversation,
      key,
      text: pick ? `${copy.watchAsk} ${pick.title}` : copy.watchAsk,
      buttons: taps
        ? [
            [
              {
                kind: "callback",
                label: copy.watchDrop,
                value: `r:w:${row}:p`,
              },
              {
                kind: "callback",
                label: copy.watchChange,
                value: `r:w:${row}:c`,
              },
              { kind: "callback", label: copy.watchNo, value: `r:w:${row}:n` },
            ],
          ]
        : undefined,
    });
    return "handled";
  }
  // When should I remind you?
  const person = await readConversationForProactive(db, owner.conversationId);
  const zone = person ? personZone(person, Date.now()).zone : undefined;
  const row = String(target.id);
  const tonight =
    zone !== undefined && localHour(Date.now(), zone) < tonightUntilHour;
  await ask({
    owner,
    conversation,
    key,
    text: copy.remindAsk,
    buttons: taps
      ? [
          [
            { kind: "callback", label: copy.remindHour, value: `r:m:${row}:1` },
            ...(tonight
              ? [
                  {
                    kind: "callback" as const,
                    label: copy.remindTonight,
                    value: `r:m:${row}:2`,
                  },
                ]
              : []),
            {
              kind: "callback",
              label: copy.remindTomorrow,
              value: `r:m:${row}:3`,
            },
          ],
        ]
      : undefined,
  });
  return "handled";
}

/** What a shortcut's tap came to: done here, words for a turn to act on, or not ours. */
export type ShortcutTap =
  | { readonly outcome: "handled" }
  | { readonly outcome: "words"; readonly text: string }
  | { readonly outcome: "not_ours" };

/**
 * A tap on a shortcut's question. A reminder is set in code with no approval, since it goes only to
 * them; a stop stops that job; a watch becomes their words for the turn that sets it with its first
 * look, as a tap on any button says what it shows.
 */
export async function passShortcutTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
  readonly to: ScheduleToFn;
}): Promise<ShortcutTap> {
  const { door, event, to } = input;
  const groups = shortcutTap.exec(event.optionId)?.groups;
  if (!groups) return { outcome: "not_ours" };
  const owner = await provenOwnerOf(door, event);
  if (!owner) return { outcome: "not_ours" };
  const channel = event.conversation.channel;
  const conversationId = await conversationIdFor(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
  });
  if (conversationId !== owner.conversationId) return { outcome: "not_ours" };
  const { plane } = await productionComposition.source.effective();
  const copy = plane.copy.touches;
  const conversation = event.conversation;
  const key = `shortcut-tap:${event.eventId}`;
  if (groups.watch !== undefined) {
    if (groups.how === "n") {
      if (await claimDoorEvent(db, channel, event.eventId)) {
        await ask({ owner, conversation, key, text: copy.watchOff });
      }
      return { outcome: "handled" };
    }
    const message = await messageById(db, {
      conversationId,
      id: BigInt(groups.watchRow ?? "0"),
    });
    const link =
      message === undefined
        ? undefined
        : await watchedLinkOf(conversationId, message);
    if (!message || link === undefined) {
      if (await claimDoorEvent(db, channel, event.eventId)) {
        await ask({ owner, conversation, key, text: copy.watchNoLink });
      }
      return { outcome: "handled" };
    }
    // Their choice, said in their words, for the watch's own tool and its first look.
    return {
      outcome: "words",
      text:
        groups.how === "p"
          ? `Watch this for a price drop: ${link}`
          : `Watch this page and tell me when it changes: ${link}`,
    };
  }
  if (!(await claimDoorEvent(db, channel, event.eventId))) {
    return { outcome: "handled" };
  }
  if (groups.stop !== undefined) {
    if (groups.yes === "n") {
      await ask({ owner, conversation, key, text: copy.stopKept });
      return { outcome: "handled" };
    }
    const open = await openTasksOfConversation(db, conversationId);
    const task = open.find(
      (row) =>
        row.id.startsWith(groups.task ?? "-") && row.userId === owner.userId
    );
    if (!task) {
      await ask({ owner, conversation, key, text: copy.tapClosed });
      return { outcome: "handled" };
    }
    await cancelTasks(to, [task.id], "asked");
    boardSoon(conversationId);
    await ask({
      owner,
      conversation,
      key,
      text: copy.stopDone.replaceAll("{{label}}", task.label),
    });
    return { outcome: "handled" };
  }
  // A reminder, set with no approval: it goes only to them, in their own words or ours.
  const message = await messageById(db, {
    conversationId,
    id: BigInt(groups.remindRow ?? "0"),
  });
  if (!message) {
    await ask({ owner, conversation, key, text: copy.tapClosed });
    return { outcome: "handled" };
  }
  const person = await readConversationForProactive(db, conversationId);
  const now = Date.now();
  const zone = person ? personZone(person, now).zone : undefined;
  const at = remindAt(groups.when ?? "1", now, zone);
  const { words, task } = reactionReminderOf(message.body);
  const say =
    words === undefined
      ? copy.remindSayPlain
      : copy.remindSay.replaceAll("{{words}}", words);
  try {
    const scope = accessScopeForUser(`better-auth:${owner.userId}`);
    await ensureScope(scope);
    const job = await createScheduledAgentJob(scope, {
      conversationChannel: z.enum(scheduleConversationChannels).parse(channel),
      conversationId,
      market: owner.market,
      missedRunPolicy: "run_latest",
      prompt: task,
      prompts: await promptsFor({ market: owner.market }),
      say,
      // They picked the time on the button, so it is theirs, as a time they typed is.
      timeNamed: true,
      timing: { kind: "once", at: new Date(at).toISOString() },
    });
    armReminder(job);
    boardSoon(conversationId);
  } catch (cause) {
    logFailure("reaction reminder", cause);
    await ask({ owner, conversation, key, text: copy.tapClosed });
    return { outcome: "handled" };
  }
  await ask({
    owner,
    conversation,
    key,
    text: copy.remindSet.replaceAll("{{when}}", boardWhen(at, now, zone)),
  });
  return { outcome: "handled" };
}

/**
 * A reaction's reminder, from the message they reacted to as our record of the conversation holds
 * it: the words it goes with, short and never a card number, and its task, a seed's with those
 * words as the record's (registry batch 7b, decision PRG239).
 */
export function reactionReminderOf(body: string) {
  const words = reminderWords(body);
  return {
    words,
    task: reactionReminderTask(
      words === undefined ? undefined : framedFromRecord(words)
    ),
  };
}
