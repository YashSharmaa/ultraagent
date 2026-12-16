/**
 * Care reminders and the escalation when nobody answers (wave 9, 9A; bet F4, CR-01, decisions CR5
 * to CR7). A reminder goes to the person at its time on their own clock, in their language, with
 * big [Done] and [In 10 minutes] buttons, and spoken too in simple mode. Someone in their circle may
 * set one only where they let them (`care_reminders`). Where they let someone be told
 * (`escalate`), each time it goes makes an `unconfirmed` watch of that person's, which, with no tap
 * within the window, tells them in one line. A tap later still settles it, and whoever was told
 * hears that too. Nothing here reads a model.
 */
import { randomUUID } from "node:crypto";
import { productionComposition } from "@compose/production";
import type { ChannelEvent } from "@core/ports/channel";
import {
  agoSaid,
  careClockShown,
  escalationDueAt,
  nextCareAt,
  offersSnooze,
  tapOnCare,
} from "@core/circles/care";
import { circleKey } from "@core/circles/keys";
import type { CircleTap } from "@core/circles/keys";
import { circleLimits } from "@core/circles/model";
import type { MonitorTarget } from "@core/monitors/model";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import {
  careReminderById,
  careReminderByShort,
  claimDueCare,
  createCareReminder,
  linkById,
  linksOf,
  liveScope,
  liveScopesOfSubject,
  markCareDone,
  noteCareEscalated,
  noteCareSent,
  releaseCare,
  snoozeCare,
  stopCareReminder,
} from "@db/services/circles";
import type { CareReminderRow } from "@db/services/circles";
import { outboundByKey } from "@db/services/living";
import { createMonitor } from "@db/services/monitors";
import { ensureScope } from "@db/services/scope";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { reachPerson } from "../messaging/proactive";
import { auditLater, logFailure } from "../messaging/trace";
import type { Tapper } from "./invites";
import { speakToo, simpleModeOf } from "./parent";
import {
  chatOf,
  circleWords,
  homeChatOf,
  inTheirLanguage,
  languageOf,
  reachMember,
  sayIn,
} from "./reach";
import type { Chat } from "./reach";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

const minuteMs = 60_000;

/** Their zone, as their own chat knows it, or the one the reminder was set with. */
function zoneOf(chat: Chat | undefined, fallback: string, now: number) {
  return (chat ? personZone(chat.row, now).zone : undefined) ?? fallback;
}

export type CareSetOutcome =
  | {
      readonly set: true;
      readonly id: string;
      readonly firstAt: number;
      readonly zone: string;
      /** Who is told of no tap, by the name the setter uses, where any is. */
      readonly toldIfNoTap: readonly string[];
    }
  | {
      readonly set: false;
      readonly reason:
        | "not_allowed"
        | "no_time"
        | "full"
        | "nobody_by_that_name"
        | "no_chat";
    };

/**
 * A reminder for themselves, or for someone in their circle who lets them set one. Whether anyone
 * is told of no tap is the person's own say (`escalate`), not the setter's.
 */
export async function setCareReminder(input: {
  readonly setterUserId: string;
  readonly forUserId: string;
  readonly linkId: string | undefined;
  readonly words: string;
  readonly at: string;
  readonly days: readonly number[];
  readonly subjectHash: string;
  readonly market: string;
  readonly now: number;
}): Promise<CareSetOutcome> {
  const forSomeoneElse = input.forUserId !== input.setterUserId;
  if (
    forSomeoneElse &&
    !(await liveScope(db, {
      scope: "care_reminders",
      subjectUserId: input.forUserId,
      viewerUserId: input.setterUserId,
    }))
  ) {
    return { set: false, reason: "not_allowed" };
  }
  const chat = await homeChatOf(input.forUserId);
  if (!chat) return { set: false, reason: "no_chat" };
  const zone = zoneOf(chat, "UTC", input.now);
  const firstAt = nextCareAt({
    at: input.at,
    days: input.days,
    zone,
    after: input.now,
  });
  if (firstAt === undefined) return { set: false, reason: "no_time" };
  const made = await createCareReminder(db, {
    userId: input.forUserId,
    setByUserId: input.setterUserId,
    linkId: forSomeoneElse ? input.linkId : undefined,
    words: input.words,
    at: input.at,
    days: input.days,
    zone,
    nextDueAt: firstAt,
    most: circleLimits.careRemindersPerPerson,
    now: input.now,
  });
  if (made.outcome === "full") return { set: false, reason: "full" };
  const escalations = await liveScopesOfSubject(db, {
    scope: "escalate",
    subjectUserId: input.forUserId,
  });
  const names = await linksOf(db, input.setterUserId);
  const toldIfNoTap = escalations.map((scope) =>
    scope.viewerUserId === input.setterUserId
      ? "you"
      : (names.find((link) => link.otherUserId === scope.viewerUserId)
          ?.called ?? "someone in their circle")
  );
  auditLater({
    type: "consent.recorded",
    actor: { kind: "user" },
    subject: input.subjectHash,
    market: input.market,
    target: { kind: "care_reminder", id: made.row.id },
    reasonCode: forSomeoneElse
      ? "care_reminder_for_circle"
      : "care_reminder_own",
  });
  return { set: true, id: made.row.id, firstAt, zone, toldIfNoTap };
}

/** What the person it goes to calls whoever set it, when that is someone else. */
async function setterNameFor(reminder: CareReminderRow) {
  if (reminder.setByUserId === reminder.userId) return undefined;
  const links = await linksOf(db, reminder.userId);
  return links.find((link) => link.otherUserId === reminder.setByUserId)
    ?.called;
}

/** The reminder's message and its buttons, in the language of whoever it goes to. */
async function careMessage(
  reminder: CareReminderRow,
  dueAt: number,
  snoozes: number
) {
  const { copy, fill } = await circleWords();
  const language = await languageOf(reminder.userId);
  const read = inTheirLanguage(copy, language);
  const setter = await setterNameFor(reminder);
  const text =
    setter === undefined
      ? fill(read.careAsk, { what: reminder.words })
      : fill(read.careAskSetBy, { what: reminder.words, setter });
  const buttons = [
    [
      {
        kind: "callback" as const,
        label: read.careDoneButton,
        value: circleKey({
          kind: "care_done",
          id: reminder.id,
          occurrence: dueAt,
        }),
      },
    ],
    ...(offersSnooze({ dueAt, snoozes })
      ? [
          [
            {
              kind: "callback" as const,
              label: read.careSnoozeButton,
              value: circleKey({
                kind: "care_snooze",
                id: reminder.id,
                occurrence: dueAt,
              }),
            },
          ],
        ]
      : []),
  ];
  return { text, buttons, language };
}

/** Each person this occurrence is to be escalated to: a watch of theirs, with its deadline. */
async function watchForTap(
  reminder: CareReminderRow,
  dueAt: number,
  sentAt: number
) {
  const escalations = await liveScopesOfSubject(db, {
    scope: "escalate",
    subjectUserId: reminder.userId,
  });
  const { copy, fill } = await circleWords();
  for (const scope of escalations) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One or two people at most, each a row.
      const chat = await homeChatOf(scope.viewerUserId);
      if (!chat) continue;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const links = await linksOf(db, scope.viewerUserId);
      const subject =
        links.find((link) => link.otherUserId === reminder.userId)?.called ??
        "Someone";
      const window = scope.windowMinutes ?? circleLimits.defaultWindowMinutes;
      const target: MonitorTarget = {
        kind: "unconfirmed",
        reminderId: reminder.id,
        dueAt,
        sentAt,
        by: escalationDueAt(sentAt, window),
        subjectUserId: reminder.userId,
      };
      const owner = accessScopeForUser(`better-auth:${scope.viewerUserId}`);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await ensureScope(owner);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await createMonitor(db, {
        id: randomUUID(),
        scope: owner,
        market: chat.market,
        conversationChannel: chat.conversation.channel,
        conversationId: chat.conversationId,
        label: fill(copy.unconfirmedLabel, {
          subject,
          time: careClockShown(reminder.at),
        }).slice(0, 120),
        target,
        state: {},
        host: undefined,
        everyMinutes: 60,
        fasterAgreed: false,
        atNight: false,
        afterHit: "stop",
        offer: "none",
        nextCheckAt: target.by,
        // It has said its piece, or has nothing to say, well within a day.
        expiresAt: target.by + 12 * 60 * minuteMs,
        now: sentAt,
      });
    } catch (cause) {
      logFailure("care watch", cause);
    }
  }
}

/**
 * Reminders whose time came, or whose snooze ran out, each sent once by whichever replica leased
 * it. A reminder someone else set goes only while they may still set it.
 */
export async function sweepCare(now = Date.now()) {
  const due = await claimDueCare(db, now);
  let sent = 0;
  /* oxlint-disable eslint/no-await-in-loop -- Each its own send and rows, a few a minute at most. */
  for (const reminder of due) {
    try {
      if (await sendCare(reminder, now)) sent += 1;
    } catch (cause) {
      logFailure("care sweep", cause);
      await releaseCare(db, { id: reminder.id }).catch(() => undefined);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { due: due.length, sent };
}

async function sendCare(reminder: CareReminderRow, now: number) {
  if (
    reminder.setByUserId !== reminder.userId &&
    !(await liveScope(db, {
      scope: "care_reminders",
      subjectUserId: reminder.userId,
      viewerUserId: reminder.setByUserId,
    }))
  ) {
    // They took back letting this person set reminders: what that person set stops with it.
    await stopCareReminder(db, { id: reminder.id, byUserId: reminder.userId });
    return false;
  }
  const chat = await homeChatOf(reminder.userId);
  const zone = zoneOf(chat, reminder.zone, now);
  const repeat =
    reminder.snoozedUntil !== null &&
    reminder.snoozedUntil.getTime() <= now &&
    reminder.occurrenceDueAt !== null &&
    reminder.occurrenceDoneAt === null;
  const dueAt = repeat
    ? (reminder.occurrenceDueAt?.getTime() ?? now)
    : reminder.nextDueAt.getTime();
  const nextDueAt =
    nextCareAt({
      at: reminder.at,
      days: reminder.days,
      zone,
      after: Math.max(dueAt, now),
    }) ?? now + 24 * 60 * minuteMs;
  if (!chat) {
    await releaseCare(db, { id: reminder.id, nextDueAt });
    return false;
  }
  const snoozes = repeat ? reminder.snoozes : 0;
  const message = await careMessage(reminder, dueAt, snoozes);
  const key = `care:${reminder.id}:${String(dueAt)}:${String(snoozes)}`;
  const reached = await reachPerson({
    kind: "reminder",
    conversationId: chat.conversationId,
    key,
    text: message.text,
    askedForThisTime: true,
    requestedAt: reminder.createdAt.getTime(),
    dueAt,
    buttons: message.buttons,
    whole: true,
  });
  if (!("outcome" in reached)) {
    // Held (a crisis pause, their quiet hours): try again then, a snooze's repeat as a snooze and
    // a new one at the time held. Dropped (they stopped us): this one is skipped, and the next
    // goes as usual.
    if (reached.action === "hold" && repeat) {
      await releaseCare(db, { id: reminder.id, snoozedUntil: reached.until });
      return false;
    }
    await releaseCare(db, {
      id: reminder.id,
      nextDueAt: reached.action === "hold" ? reached.until : nextDueAt,
    });
    return false;
  }
  if (reached.outcome !== "sent") {
    await releaseCare(db, { id: reminder.id });
    return false;
  }
  const shown = await outboundByKey(db, {
    conversationId: chat.conversationId,
    key: `proactive:${key}`,
  }).catch(() => undefined);
  await noteCareSent(db, {
    id: reminder.id,
    dueAt,
    sentAt: now,
    nextDueAt,
    providerMessageId: shown?.providerMessageId ?? undefined,
    repeat,
  });
  if ((await simpleModeOf(reminder.userId)).on) {
    await speakToo(chat, key, message.text);
  }
  if (!repeat) await watchForTap(reminder, dueAt, now);
  return true;
}

/** [Done] or [In 10 minutes], from the person it went to, for the occurrence it was under. */
export async function tapCare(input: {
  readonly tap: Extract<
    CircleTap,
    { readonly kind: "care_done" | "care_snooze" }
  >;
  readonly event: ChoiceEvent;
  readonly tapper: Tapper;
  readonly now: number;
}) {
  const { tap, event, tapper, now } = input;
  const reminder = await careReminderByShort(db, tap.id);
  if (!reminder || reminder.userId !== tapper.userId) return;
  const here = await chatOf(tapper.conversationId);
  if (!here) return;
  const { copy, fill } = await circleWords();
  const language = await languageOf(reminder.userId);
  const read = inTheirLanguage(copy, language);
  const key = `care-tap:${event.eventId}`;
  const outcome = tapOnCare({
    open:
      reminder.occurrenceDueAt === null
        ? undefined
        : {
            dueAt: reminder.occurrenceDueAt.getTime(),
            sentAt: reminder.occurrenceSentAt?.getTime(),
            doneAt: reminder.occurrenceDoneAt?.getTime(),
            snoozedUntil: reminder.snoozedUntil?.getTime(),
            snoozes: reminder.snoozes,
          },
    tapped: tap.occurrence,
    action: tap.kind === "care_done" ? "done" : "snooze",
    now,
  });
  if (outcome.outcome === "passed") {
    await sayIn(here, key, read.carePassed);
    return;
  }
  if (outcome.outcome === "already_done") return;
  if (outcome.outcome === "snoozed") {
    const snoozed = await snoozeCare(db, {
      id: reminder.id,
      dueAt: tap.occurrence,
      until: outcome.until,
      most: circleLimits.snoozesPerOccurrence,
      now,
    });
    if (snoozed) await sayIn(here, key, read.careSnoozedReply);
    return;
  }
  const done = await markCareDone(db, {
    id: reminder.id,
    dueAt: tap.occurrence,
    now,
  });
  if (!done) return;
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: zoneOf(here, reminder.zone, now),
    hour: "2-digit",
    minute: "2-digit",
  }).format(now);
  // The reminder itself ticks, in place, and its buttons go (chat-native rule 2).
  const ticked = fill(read.careDoneShown, { what: reminder.words, time });
  const edited = await productionComposition
    .stackFor(here.market)
    .channel.edit(
      event.message,
      ticked,
      { market: here.market, signal: AbortSignal.timeout(10_000) },
      { buttons: [] }
    )
    .then((shown) => shown.mode === "native" || shown.mode === "degraded")
    .catch(() => false);
  if (!edited) await sayIn(here, key, read.careDoneReply);
  // Whoever was already told it had no tap hears it was done after all.
  if (done.occurrenceEscalatedAt !== null) {
    const escalations = await liveScopesOfSubject(db, {
      scope: "escalate",
      subjectUserId: reminder.userId,
    });
    for (const scope of escalations) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One or two people at most.
      const links = await linksOf(db, scope.viewerUserId);
      const subject =
        links.find((link) => link.otherUserId === reminder.userId)?.called ??
        "Someone";
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await reachMember({
        userId: scope.viewerUserId,
        key: `care-done-after:${reminder.id}:${String(tap.occurrence)}`,
        text: fill(copy.escalatedLaterDone, {
          subject,
          time: careClockShown(reminder.at),
          what: reminder.words,
        }),
        about: reminder.userId,
        now,
      });
    }
  }
}

/**
 * The `unconfirmed` watch's look (CR7), for the monitor sweep: quiet until its deadline, ended once
 * the occurrence is done or has passed or they took back letting this person be told, and a line
 * to say once the deadline passes with no tap.
 */
export async function lookUnconfirmed(input: {
  readonly target: Extract<MonitorTarget, { readonly kind: "unconfirmed" }>;
  /** Whose watch: the person to be told. */
  readonly viewerUserId: string;
  readonly now: number;
}): Promise<
  | { readonly outcome: "quiet"; readonly nextAt: number }
  | { readonly outcome: "ended" }
  | { readonly outcome: "hit"; readonly text: string }
> {
  const { target, now } = input;
  const reminder = await careReminderById(db, target.reminderId);
  if (
    !reminder ||
    reminder.occurrenceDueAt?.getTime() !== target.dueAt ||
    reminder.occurrenceDoneAt !== null
  ) {
    return { outcome: "ended" };
  }
  if (now < target.by) return { outcome: "quiet", nextAt: target.by };
  const scope = await liveScope(db, {
    scope: "escalate",
    subjectUserId: reminder.userId,
    viewerUserId: input.viewerUserId,
  });
  if (!scope) return { outcome: "ended" };
  const link = await linkById(db, scope.linkId);
  const subject =
    link === undefined
      ? "Someone"
      : link.aUserId === input.viewerUserId
        ? link.aCallsB
        : link.bCallsA;
  const { copy, fill } = await circleWords();
  const language = await languageOf(input.viewerUserId);
  await noteCareEscalated(db, { id: reminder.id, dueAt: target.dueAt, now });
  auditLater({
    type: "circle.escalated",
    actor: { kind: "system" },
    target: { kind: "care_reminder", id: reminder.id },
    reasonCode: "no_tap",
  });
  return {
    outcome: "hit",
    text: fill(copy.escalated, {
      subject,
      time: careClockShown(reminder.at),
      what: reminder.words,
      ago: agoSaid(now - target.sentAt, language === "hi" ? "hi" : "en"),
    }),
  };
}
