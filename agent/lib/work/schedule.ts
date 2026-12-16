/**
 * A time across companies and zones (GAP-86, W-18 to W-20): the calendars the person can see are
 * read for busy times through their own grant, everyone else is held to working hours on their own
 * clock, and the slots are found and said in every zone by `core/work/slots.ts`. A time someone
 * proposed ("Thursday 9am your time") is said back on everyone's clock and checked the same way.
 * This only reads: the invite goes through the calendar tool's own yes, with a Meet or Teams link.
 */
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { findSlots, slotAt, stretchSaid } from "@core/work/slots";
import type { FoundSlot, SlotPerson } from "@core/work/slots";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { zoneFactsOf } from "@db/services/messaging";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { turnAttributes } from "@agent/lib/messaging/attributes";

type Ctx = Pick<ToolContext, "session" | "abortSignal" | "callId">;

/** Who a meeting is for, and how much of their calendar can be seen (GAP-86). */
export const meetingTimesSchema = z.object({
  durationMinutes: z.number().int().min(15).max(480),
  from: formats.isoDatetime({ offset: true }),
  to: formats.isoDatetime({ offset: true }),
  people: z
    .array(
      z.object({
        name: z.string().min(1).max(80),
        email: formats.email().optional(),
        zone: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe(
            "Their IANA time zone, such as America/Los_Angeles for San Francisco. Leave it out for the person themselves."
          ),
        calendar: z
          .enum(["mine", "shared", "unseen"])
          .describe(
            '"mine" for the person, "shared" for a calendar they can see by its email, "unseen" for anyone else, such as someone at another company.'
          ),
        hours: z
          .object({
            from: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u),
            to: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u),
          })
          .optional(),
      })
    )
    .min(1)
    .max(8),
  count: z.number().int().min(1).max(5).default(3),
  proposed: formats
    .isoDatetime({ offset: true })
    .optional()
    .describe(
      "A time someone proposed, as an instant with its offset: \"Thursday 9am your time\" in a mail to the person is 9:00 on the person's own clock. It is said back on everyone's clock and checked, instead of finding slots."
    ),
});

export interface MeetingPerson {
  readonly name: string;
  /** Their calendar's address, where the person can see it. */
  readonly email?: string | undefined;
  /** IANA. Left out for the person themselves, whose zone is known. */
  readonly zone?: string | undefined;
  /** "mine" for the person, "shared" for a calendar they can see, "unseen" for anyone else. */
  readonly calendar: "mine" | "shared" | "unseen";
  readonly hours?: { readonly from: string; readonly to: string } | undefined;
}

const minutesOf = (clock: string) => {
  const [hour, minute] = clock.split(":").map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
};

function shownSlot(slot: FoundSlot) {
  const stretches = slot.people.flatMap((view) => stretchSaid(view) ?? []);
  return {
    start: new Date(slot.start).toISOString(),
    end: new Date(slot.end).toISOString(),
    // Each person's own clock, with the day named there.
    clocks: slot.people.map((view) => ({ name: view.name, time: view.shown })),
    insideEveryonesHours: stretches.length === 0,
    stretches,
  };
}

/** Their own zone, as the chat knows it. */
async function ownZone(ctx: Ctx) {
  const turn = turnAttributes(ctx.session.auth);
  if (!turn) return undefined;
  const facts = await zoneFactsOf(db, turn.conversationId).catch(
    () => undefined
  );
  return facts ? personZone(facts, Date.now()).zone : undefined;
}

export async function findMeetingTimes(
  ctx: Ctx,
  provider: "google" | "microsoft",
  input: {
    readonly people: readonly MeetingPerson[];
    readonly from: string;
    readonly to: string;
    readonly minutes: number;
    readonly count: number;
    readonly proposed?: string | undefined;
  }
) {
  const zone = await ownZone(ctx);
  const people = input.people.map((person) => ({
    ...person,
    zone: person.zone ?? (person.calendar === "mine" ? zone : undefined),
  }));
  const missing = people.filter((person) => person.zone === undefined);
  if (missing.length > 0) {
    return {
      found: false as const,
      note: `Ask where ${missing.map(({ name }) => name).join(" and ")} ${missing.length === 1 ? "is" : "are"}, or which time zone, before finding a time.`,
    };
  }
  const seen = people.filter((person) => person.calendar !== "unseen");
  const calendars = seen.map((person) =>
    person.calendar === "mine" ? "primary" : (person.email ?? "")
  );
  const busy = await withConnectedAccount(
    ctx,
    provider,
    "calendar",
    "calendar.read",
    (stack, access, ctl) =>
      stack.calendar.freeBusy(
        {
          access,
          calendars,
          timeMin: new Date(input.from).toISOString(),
          timeMax: new Date(input.to).toISOString(),
          timeZone: "UTC",
        },
        ctl
      )
  );
  const busyOf = (person: (typeof people)[number]) => {
    if (person.calendar === "unseen") return undefined;
    const id = person.calendar === "mine" ? "primary" : (person.email ?? "");
    const found =
      busy.find((entry) => entry.calendar === id) ??
      (person.calendar === "mine" ? busy[0] : undefined);
    return (found?.busy ?? []).map((block) => ({
      start: Date.parse(block.start),
      end: Date.parse(block.end),
    }));
  };
  const slotPeople: SlotPerson[] = people.map((person) => ({
    name: person.name,
    zone: person.zone ?? "UTC",
    hours: person.hours
      ? { from: minutesOf(person.hours.from), to: minutesOf(person.hours.to) }
      : undefined,
    busy: busyOf(person),
  }));
  const unseen = people
    .filter((person) => person.calendar === "unseen")
    .map(({ name }) => name);
  if (input.proposed !== undefined) {
    const at = Date.parse(input.proposed);
    if (Number.isNaN(at)) {
      return {
        found: false as const,
        note: "That time did not read. Ask them which day and time they mean.",
      };
    }
    const slot = slotAt(slotPeople, at, input.minutes);
    return {
      found: true as const,
      proposed: { ...shownSlot(slot), freeOnCalendarsSeen: slot.free },
      unseenCalendars: unseen,
      note: slot.free
        ? "Say it back on everyone's clock as listed, then make the invite only after their yes."
        : "Something on a calendar you can see already sits at that time: say so, and offer to find another.",
    };
  }
  const search = findSlots({
    people: slotPeople,
    from: Date.parse(input.from),
    to: Date.parse(input.to),
    minutes: input.minutes,
    count: input.count,
    now: Date.now(),
  });
  return {
    found: search.slots.length > 0,
    slots: search.slots.map(shownSlot),
    insideEveryonesHours: search.everyoneInHours,
    unseenCalendars: unseen,
    note: [
      "Show each slot on everyone's clock as listed, with the day named in each zone.",
      search.everyoneInHours
        ? undefined
        : "No time sits inside everyone's working hours: say that plainly in one line, and name who each slot stretches.",
      unseen.length > 0
        ? `${unseen.join(" and ")}'s calendar can't be seen, so the slots only keep to their working hours: offer the times in a draft to them.`
        : undefined,
    ]
      .filter(Boolean)
      .join(" "),
  };
}
