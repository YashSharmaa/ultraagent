/**
 * Google Calendar for the tools, through the calendar port. What an event says was written by
 * whoever made it, so the tool hands it on through `read.ts`. A create, a change and a delete
 * each ask first, in the tool, and reach guests through Google's own update.
 */
import { createHash } from "node:crypto";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { connectorTextShown } from "@core/safety/connector-text";
import type { CalendarEvent, CalendarEventsListed } from "@core/ports/calendar";
import type { ConnectorProvider } from "@core/ports/connector";
import { withConnectedAccount } from "./client";

/** Whose calendar: Google's unless a tool says otherwise (Outlook's on a Microsoft account). */
type CalendarProvider = Extract<ConnectorProvider, "google" | "microsoft">;

type Ctx = Pick<ToolContext, "session" | "abortSignal" | "callId">;

export const calendarEventSchema = z.object({
  attendees: z.array(formats.email()).max(50).default([]),
  calendarId: z.string().default("primary"),
  description: z.string().max(8_000).optional(),
  end: formats.isoDatetime({ offset: true }),
  location: z.string().max(1_000).optional(),
  start: formats.isoDatetime({ offset: true }),
  summary: z.string().min(1).max(1_000),
  timezone: z.string().min(1).default("UTC"),
  videoLink: z
    .boolean()
    .default(false)
    .describe(
      "True to give it a video call the calendar makes itself: a Google Meet link on Google, a Teams link on Outlook. Say so in the invite."
    ),
});

export const calendarUpdateSchema = z.object({
  calendarId: z.string().default("primary"),
  eventId: z.string().min(1).max(1_024),
  summary: z.string().min(1).max(1_000).optional(),
  start: formats.isoDatetime({ offset: true }).optional(),
  end: formats.isoDatetime({ offset: true }).optional(),
  location: z.string().max(1_000).optional(),
  description: z.string().max(8_000).optional(),
  // Guests to add: each calendar adapter keeps everyone already on it (cold audit 74). No describe
  // here, since every word of a schema costs each turn's room (tool-chokepoints).
  attendees: z.array(formats.email()).max(50).optional(),
  timezone: z.string().min(1).optional(),
});

export const calendarDeleteSchema = z.object({
  calendarId: z.string().default("primary"),
  eventId: z.string().min(1).max(1_024),
});

function shown({ attendeesWhole: _whole, ...event }: CalendarEvent) {
  return {
    ...event,
    summary: connectorTextShown(event.summary, 1_000),
    description:
      event.description === undefined
        ? null
        : connectorTextShown(event.description, 4_000),
    location: event.location ?? null,
    organizer: event.organizer ?? null,
    status: event.status ?? null,
    videoLink: event.videoLink ?? null,
  };
}

/**
 * The paths of a calendar read's lists the calendar's own answer proves whole (nx-figures,
 * OWN217), for `asConnectorRead`: `events` where it gave no next page, and an event's
 * `attendees` where it says every guest is listed. Nothing else, and never on our own guess.
 */
export function wholeCalendarLists(events: CalendarEventsListed) {
  return [
    ...(events.more === false ? ["events"] : []),
    ...events.flatMap((event, at) =>
      event.attendeesWhole === true ? [`events.${String(at)}.attendees`] : []
    ),
  ];
}

/** A calendar read as the tools hand it on, with the paths of its lists proved whole (OWN217). */
export async function listCalendarRead(
  ctx: Ctx,
  input: {
    calendarId: string;
    maxResults: number;
    timeMax: string;
    timeMin: string;
  },
  provider: CalendarProvider = "google"
) {
  const events = await withConnectedAccount(
    ctx,
    provider,
    "calendar",
    "calendar.read",
    (stack, access, ctl) => stack.calendar.listEvents({ access, ...input }, ctl)
  );
  return {
    read: { events: events.map(shown) },
    whole: wholeCalendarLists(events),
  };
}

export async function checkCalendarAvailability(
  ctx: Ctx,
  input: {
    calendars: string[];
    timeMax: string;
    timeMin: string;
    timezone: string;
  },
  provider: CalendarProvider = "google"
) {
  const calendars = await withConnectedAccount(
    ctx,
    provider,
    "calendar",
    "calendar.read",
    (stack, access, ctl) =>
      stack.calendar.freeBusy(
        {
          access,
          calendars: input.calendars,
          timeMin: input.timeMin,
          timeMax: input.timeMax,
          timeZone: input.timezone,
        },
        ctl
      )
  );
  return { calendars };
}

export async function createCalendarEvent(
  ctx: Ctx,
  payload: z.infer<typeof calendarEventSchema>,
  provider: CalendarProvider = "google"
) {
  const idempotencyId = createHash("sha256")
    .update(`${ctx.session.id}:${ctx.callId}`)
    .digest("hex")
    .slice(0, 32);
  const event = await withConnectedAccount(
    ctx,
    provider,
    "calendar",
    "calendar.write",
    (stack, access, ctl) =>
      stack.calendar.createEvent(
        {
          access,
          calendarId: payload.calendarId,
          idempotencyId,
          event: {
            summary: payload.summary,
            start: payload.start,
            end: payload.end,
            timeZone: payload.timezone,
            location: payload.location,
            description: payload.description,
            attendees: payload.attendees,
            videoLink: payload.videoLink,
          },
        },
        ctl
      )
  );
  return shown(event);
}

export async function updateCalendarEvent(
  ctx: Ctx,
  payload: z.infer<typeof calendarUpdateSchema>,
  provider: CalendarProvider = "google"
) {
  const { calendarId, eventId, timezone, ...changes } = payload;
  const event = await withConnectedAccount(
    ctx,
    provider,
    "calendar",
    "calendar.write",
    (stack, access, ctl) =>
      stack.calendar.updateEvent(
        {
          access,
          calendarId,
          eventId,
          changes: { ...changes, timeZone: timezone },
        },
        ctl
      )
  );
  return shown(event);
}

export async function deleteCalendarEvent(
  ctx: Ctx,
  payload: z.infer<typeof calendarDeleteSchema>,
  provider: CalendarProvider = "google"
) {
  await withConnectedAccount(
    ctx,
    provider,
    "calendar",
    "calendar.write",
    (stack, access, ctl) =>
      stack.calendar.deleteEvent({ access, ...payload }, ctl)
  );
  return { deleted: true };
}
