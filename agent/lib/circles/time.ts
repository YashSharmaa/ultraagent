/**
 * Finding a time between two of our people (wave 9, 9A; bet F8, GAP-52, MC-05, decision CR11). Each
 * calendar is read for busy times only, through its owner's own grant and their market's own gate,
 * and only where they let the other find times with them (`free_busy`). Only the slots both have free
 * are ever shown, never an event. The asker picks one; it is asked of the other in their own chat on
 * their own clock; their yes puts it in each calendar through each person's own grant, with one
 * video link between them. A calendar that cannot be read is held to working hours, and said so.
 */
import type { ToolContext } from "eve/tools";
import { productionComposition } from "@compose/production";
import { outcomeUnknown } from "@core/ports/acting";
import type { ChannelEvent } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { ConnectorProvider } from "@core/ports/connector";
import { circleKey } from "@core/circles/keys";
import type { CircleTap } from "@core/circles/keys";
import { circleLimits } from "@core/circles/model";
import { findSlots, shownIn } from "@core/work/slots";
import type { SlotPerson } from "@core/work/slots";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import {
  askByShort,
  createAsk,
  linksOf,
  liveScope,
  moveAsk,
} from "@db/services/circles";
import type { CircleAskRow } from "@db/services/circles";
import {
  onConnectedAccount,
  withConnectedAccount,
} from "../google-workspace/client";
import { noteMeetSent } from "../a2a/find-time";
import { auditLater, logFailure } from "../messaging/trace";
import type { Tapper } from "./invites";
import type { CirclePerson } from "./scopes";
import { chatOf, circleWords, homeChatOf, reachMember, sayIn } from "./reach";

type Ctx = Pick<ToolContext, "session" | "abortSignal" | "callId">;
type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;
type Busy = readonly { readonly start: number; readonly end: number }[];

const providers: readonly ConnectorProvider[] = ["google", "microsoft"];

function busyOf(
  found: readonly {
    readonly busy: readonly { readonly start: string; readonly end: string }[];
  }[]
): Busy {
  return (found[0]?.busy ?? []).map((block) => ({
    start: Date.parse(block.start),
    end: Date.parse(block.end),
  }));
}

/** Their own busy times, on the turn's own grant: Google first, then Outlook. */
async function myBusy(ctx: Ctx, from: string, to: string) {
  for (const provider of providers) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The second only when the first has none.
      const found = await withConnectedAccount(
        ctx,
        provider,
        "calendar",
        "calendar.read",
        (stack, access, ctl) =>
          stack.calendar.freeBusy(
            {
              access,
              calendars: ["primary"],
              timeMin: from,
              timeMax: to,
              timeZone: "UTC",
            },
            ctl
          )
      );
      return { busy: busyOf(found), provider };
    } catch (cause) {
      logFailure("circle my busy", cause);
    }
  }
  return undefined;
}

/** The other person's busy times, on their own grant, through their own market's gate. */
async function theirBusy(input: {
  readonly userId: string;
  readonly market: string;
  readonly subjectHash: string;
  readonly from: string;
  readonly to: string;
}) {
  const stack = productionComposition.stackFor(input.market);
  const ctl = (): Ctl => ({
    market: input.market,
    signal: AbortSignal.timeout(15_000),
    correlationHash: input.subjectHash,
  });
  for (const provider of providers) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The second only when the first has none.
      const found = await onConnectedAccount({
        userId: input.userId,
        provider,
        stack,
        ability: "calendar.read",
        ctl,
        execute: (gated, access, callCtl) =>
          gated.calendar.freeBusy(
            {
              access,
              calendars: ["primary"],
              timeMin: input.from,
              timeMax: input.to,
              timeZone: "UTC",
            },
            callCtl
          ),
      });
      return { busy: busyOf(found), provider };
    } catch (cause) {
      logFailure("circle their busy", cause);
    }
  }
  return undefined;
}

export type FindTimeOutcome =
  | {
      readonly found: true;
      readonly slots: readonly {
        readonly start: string;
        readonly end: string;
        readonly yours: string;
        readonly theirs: string;
        readonly insideBothDays: boolean;
      }[];
      /** Both calendars could be read, so each slot is free on both. */
      readonly bothSeen: boolean;
      readonly yourCalendarRead: boolean;
    }
  | {
      readonly found: false;
      readonly reason: "not_shared" | "no_zone" | "nothing_free" | "no_chat";
    };

/** Slots both have free, said on each one's clock. Never what either calendar holds. */
export async function findTimeWith(input: {
  readonly ctx: Ctx;
  readonly userId: string;
  readonly conversationId: string;
  readonly person: CirclePerson;
  readonly minutes: number;
  readonly from: string;
  readonly to: string;
  readonly count: number;
  readonly now: number;
}): Promise<FindTimeOutcome> {
  const { person, now } = input;
  if (
    !(await liveScope(db, {
      scope: "free_busy",
      subjectUserId: person.otherUserId,
      viewerUserId: input.userId,
    }))
  ) {
    return { found: false, reason: "not_shared" };
  }
  const mine = await chatOf(input.conversationId);
  const theirs = await homeChatOf(person.otherUserId);
  if (!mine || !theirs) return { found: false, reason: "no_chat" };
  const myZone = personZone(mine.row, now).zone;
  const theirZone = personZone(theirs.row, now).zone;
  if (myZone === undefined || theirZone === undefined) {
    return { found: false, reason: "no_zone" };
  }
  const from = new Date(input.from).toISOString();
  const to = new Date(input.to).toISOString();
  const [my, their] = await Promise.all([
    myBusy(input.ctx, from, to),
    theirBusy({
      userId: person.otherUserId,
      market: theirs.market,
      subjectHash: theirs.subjectHash,
      from,
      to,
    }),
  ]);
  const people: SlotPerson[] = [
    { name: "you", zone: myZone, busy: my?.busy },
    { name: person.called, zone: theirZone, busy: their?.busy },
  ];
  const search = findSlots({
    people,
    from: Date.parse(input.from),
    to: Date.parse(input.to),
    minutes: input.minutes,
    count: input.count,
    now,
  });
  if (search.slots.length === 0)
    return { found: false, reason: "nothing_free" };
  auditLater({
    type: "connector.read",
    actor: { kind: "user" },
    subject: mine.subjectHash,
    market: mine.market,
    target: { kind: "circle_free_busy", id: person.link.id },
    reasonCode: their === undefined ? "theirs_unseen" : "both_read",
  });
  // Theirs was read for someone else's ask, so it is on their own record too: busy times only.
  if (their !== undefined) {
    auditLater({
      type: "connector.read",
      actor: { kind: "agent" },
      subject: theirs.subjectHash,
      market: theirs.market,
      target: { kind: "circle_free_busy", id: person.link.id },
      reasonCode: "free_busy_for_circle",
    });
  }
  return {
    found: true,
    slots: search.slots.map((slot) => ({
      start: new Date(slot.start).toISOString(),
      end: new Date(slot.end).toISOString(),
      yours: shownIn(slot.start, myZone),
      theirs: shownIn(slot.start, theirZone),
      insideBothDays: slot.people.every((view) => view.inHours),
    })),
    bothSeen: my !== undefined && their !== undefined,
    yourCalendarRead: my !== undefined,
  };
}

export type OwnSlotsOutcome =
  | {
      readonly found: true;
      readonly slots: readonly {
        readonly start: number;
        readonly end: number;
        readonly yours: string;
      }[];
      /** Their own zone, which every slot is said in. */
      readonly zone: string;
    }
  | {
      readonly found: false;
      readonly reason: "no_chat" | "no_zone" | "no_calendar" | "nothing_free";
    };

/**
 * Times free on their own calendar alone, on their own clock: circle-find-time's own slot picker
 * (`myBusy`, then `findSlots`), for someone outside their circle, an agent's meeting request or
 * another person reached through their agent or by email (AGR-s1-1, AGR-s1-2). The other side is
 * offered these times and nothing else. A calendar that cannot be read offers nothing, since a time
 * offered from working hours alone may be one they are busy at.
 */
export async function ownFreeSlots(input: {
  readonly ctx: Ctx;
  readonly conversationId: string;
  readonly minutes: number;
  readonly from: string;
  readonly to: string;
  readonly count: number;
  readonly now: number;
}): Promise<OwnSlotsOutcome> {
  const mine = await chatOf(input.conversationId);
  if (!mine) return { found: false, reason: "no_chat" };
  const zone = personZone(mine.row, input.now).zone;
  if (zone === undefined) return { found: false, reason: "no_zone" };
  const from = new Date(input.from).toISOString();
  const to = new Date(input.to).toISOString();
  const my = await myBusy(input.ctx, from, to);
  if (my === undefined) return { found: false, reason: "no_calendar" };
  const search = findSlots({
    people: [{ name: "you", zone, busy: my.busy }],
    from: Date.parse(input.from),
    to: Date.parse(input.to),
    minutes: input.minutes,
    count: input.count,
    now: input.now,
  });
  if (search.slots.length === 0)
    return { found: false, reason: "nothing_free" };
  auditLater({
    type: "connector.read",
    actor: { kind: "user" },
    subject: mine.subjectHash,
    market: mine.market,
    target: { kind: "own_free_busy", id: input.conversationId },
    reasonCode: "free_times_offered",
  });
  return {
    found: true,
    zone,
    slots: search.slots.map((slot) => ({
      start: slot.start,
      end: slot.end,
      yours: shownIn(slot.start, zone),
    })),
  };
}

/** One time asked of the other person, in their own chat, on their own clock. */
export async function proposeTime(input: {
  readonly userId: string;
  readonly conversationId: string;
  readonly person: CirclePerson;
  readonly start: string;
  readonly minutes: number;
  readonly title: string | undefined;
  readonly bothSeen: boolean;
  readonly subjectHash: string;
  readonly market: string;
  readonly now: number;
}): Promise<
  | { readonly asked: true; readonly theirs: string }
  | {
      readonly asked: false;
      readonly reason: "not_shared" | "no_chat" | "past";
    }
> {
  const { person, now } = input;
  if (
    !(await liveScope(db, {
      scope: "free_busy",
      subjectUserId: person.otherUserId,
      viewerUserId: input.userId,
    }))
  ) {
    return { asked: false, reason: "not_shared" };
  }
  const startsAt = Date.parse(input.start);
  if (Number.isNaN(startsAt) || startsAt <= now) {
    return { asked: false, reason: "past" };
  }
  const theirs = await homeChatOf(person.otherUserId);
  if (!theirs) return { asked: false, reason: "no_chat" };
  const theirZone = personZone(theirs.row, now).zone ?? "UTC";
  const { copy, fill } = await circleWords();
  const ask = await createAsk(db, {
    kind: "time",
    linkId: person.link.id,
    askerUserId: input.userId,
    answererUserId: person.otherUserId,
    askerConversationId: input.conversationId,
    answererConversationId: theirs.conversationId,
    binding: `${new Date(startsAt).toISOString()}|${String(input.minutes)}`,
    startsAt: new Date(startsAt),
    minutes: input.minutes,
    title:
      input.title ?? `${person.calledBy} and ${person.called}`.slice(0, 120),
    bothSeen: input.bothSeen,
    expiresAt: new Date(now + circleLimits.timeAskMs),
    now,
  });
  const when = shownIn(startsAt, theirZone);
  await reachMember({
    userId: person.otherUserId,
    key: `circle-time:${ask.id}`,
    text: fill(input.bothSeen ? copy.timeAsk : copy.timeAskUnseen, {
      asker: person.calledBy,
      minutes: String(input.minutes),
      when,
    }),
    buttons: [
      [
        {
          kind: "callback",
          label: copy.timeYesButton,
          value: circleKey({ kind: "time_yes", id: ask.id }),
        },
      ],
      [
        {
          kind: "callback",
          label: copy.timeOtherButton,
          value: circleKey({ kind: "time_other", id: ask.id }),
        },
      ],
      [
        {
          kind: "callback",
          label: copy.timeNoButton,
          value: circleKey({ kind: "time_no", id: ask.id }),
        },
      ],
    ],
    about: input.userId,
    now,
  });
  auditLater({
    type: "circle.line_sent",
    actor: { kind: "user" },
    subject: input.subjectHash,
    market: input.market,
    target: { kind: "circle_ask", id: ask.id },
    reasonCode: "time_asked",
  });
  return { asked: true, theirs: when };
}

/**
 * An event on one person's own calendar, through their own grant. Undefined where it can't be, and
 * "unclear" where its answer was lost (ONP10): it may be there, so it is never made on their other
 * calendar too, and nothing of ours makes it again.
 */
async function eventOn(input: {
  readonly userId: string;
  readonly market: string;
  readonly subjectHash: string;
  readonly ask: CircleAskRow;
  readonly title: string;
  readonly videoLink: string | undefined;
  readonly makeVideoLink: boolean;
}) {
  const stack = productionComposition.stackFor(input.market);
  const ctl = (): Ctl => ({
    market: input.market,
    signal: AbortSignal.timeout(20_000),
    correlationHash: input.subjectHash,
  });
  const start = input.ask.startsAt?.getTime() ?? 0;
  const end = start + (input.ask.minutes ?? 30) * 60_000;
  for (const provider of providers) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The second only when the first has none.
      return await onConnectedAccount({
        userId: input.userId,
        provider,
        stack,
        ability: "calendar.write",
        ctl,
        execute: (gated, access, callCtl) =>
          gated.calendar.createEvent(
            {
              access,
              calendarId: "primary",
              event: {
                summary: input.title,
                start: new Date(start).toISOString(),
                end: new Date(end).toISOString(),
                attendees: [],
                location: input.videoLink,
                videoLink: input.makeVideoLink,
              },
              idempotencyId: `${input.ask.id}-${input.userId.slice(0, 8)}`,
            },
            callCtl
          ),
      });
    } catch (cause) {
      logFailure("circle event", cause);
      if (outcomeUnknown(cause)) return "unclear" as const;
    }
  }
  return undefined;
}

/** [Yes, that works], [Other times] or [No], from the person asked, while it is open. */
export async function tapTime(input: {
  readonly tap: Extract<
    CircleTap,
    { readonly kind: "time_yes" | "time_other" | "time_no" }
  >;
  readonly event: ChoiceEvent;
  readonly tapper: Tapper;
  readonly now: number;
}) {
  const { tap, event, tapper, now } = input;
  const ask = await askByShort(db, tap.id);
  if (ask?.kind !== "time" || ask.answererUserId !== tapper.userId) {
    return;
  }
  const here = await chatOf(tapper.conversationId);
  if (!here) return;
  const { copy, fill } = await circleWords();
  const key = `circle-time-tap:${event.eventId}`;
  const links = await linksOf(db, tapper.userId);
  const person = links.find((link) => link.link.id === ask.linkId);
  const asker = await chatOf(ask.askerConversationId);
  if (!person || !asker || ask.startsAt === null) return;
  const start = ask.startsAt.getTime();
  const theirWhen = shownIn(start, personZone(here.row, now).zone ?? "UTC");
  const askerWhen = shownIn(start, personZone(asker.row, now).zone ?? "UTC");
  if (tap.kind !== "time_yes") {
    const moved = await moveAsk(db, {
      id: ask.id,
      from: ["asked"],
      to: tap.kind === "time_other" ? "other" : "declined",
      byUserId: tapper.userId,
      now,
    });
    if (!moved) {
      await sayIn(here, key, copy.codeSpent);
      return;
    }
    await sayIn(here, key, fill(copy.timeToldAsker, { asker: person.called }));
    await noteMeetSent({
      userId: ask.askerUserId,
      route: "circle",
      target: ask.linkId,
      // "Other times" is an answer too; only a no ends it as declined.
      stage: tap.kind === "time_no" ? "declined" : "answered",
    });
    await reachMember({
      userId: ask.askerUserId,
      key: `circle-time-answer:${ask.id}`,
      text: fill(
        tap.kind === "time_other" ? copy.timeOtherAsker : copy.timeNoAsker,
        {
          other: person.calledBy,
          when: askerWhen,
        }
      ),
      about: tapper.userId,
      now,
    });
    return;
  }
  const approved = await moveAsk(db, {
    id: ask.id,
    from: ["asked"],
    to: "approved",
    byUserId: tapper.userId,
    now,
  });
  if (!approved) {
    await sayIn(here, key, copy.codeSpent);
    return;
  }
  // The asker's calendar first, with the video link; then theirs, with the same link.
  const title = approved.title ?? `${person.called} and ${person.calledBy}`;
  const madeOn = await eventOn({
    userId: ask.askerUserId,
    market: asker.market,
    subjectHash: asker.subjectHash,
    ask: approved,
    title,
    videoLink: undefined,
    makeVideoLink: true,
  });
  const made = madeOn === "unclear" ? undefined : madeOn;
  const theirsOn = await eventOn({
    userId: tapper.userId,
    market: here.market,
    subjectHash: here.subjectHash,
    ask: approved,
    title,
    videoLink: made?.videoLink,
    makeVideoLink: made === undefined,
  });
  const theirs = theirsOn === "unclear" ? undefined : theirsOn;
  await moveAsk(db, {
    id: ask.id,
    from: ["approved"],
    to: "booked",
    now,
    eventId: made?.id ?? theirs?.id,
  }).catch(() => undefined);
  await sayIn(
    here,
    key,
    fill(
      theirsOn === "unclear"
        ? copy.timeBookedOtherMaybeCalendar
        : theirs === undefined
          ? copy.timeBookedOtherNoCalendar
          : copy.timeBookedOther,
      { when: theirWhen, asker: person.called }
    )
  );
  await reachMember({
    userId: ask.askerUserId,
    key: `circle-time-answer:${ask.id}`,
    text:
      madeOn === "unclear"
        ? fill(copy.timeAgreedMaybeCalendar, {
            other: person.calledBy,
            when: askerWhen,
          })
        : made === undefined
          ? fill(copy.timeAgreedNoCalendar, {
              other: person.calledBy,
              when: askerWhen,
            })
          : fill(copy.timeBookedAsker, {
              other: person.calledBy,
              when: askerWhen,
            }),
    about: tapper.userId,
    now,
  });
  await noteMeetSent({
    userId: ask.askerUserId,
    route: "circle",
    target: ask.linkId,
    stage: "answered",
  });
  auditLater({
    type: "connector.write",
    actor: { kind: "user" },
    subject: tapper.subjectHash,
    market: tapper.market,
    target: { kind: "circle_ask", id: ask.id },
    reasonCode: made === undefined ? "time_agreed_unbooked" : "time_booked",
  });
}
