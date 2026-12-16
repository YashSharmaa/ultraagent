/**
 * Google Calendar API v3 over REST, read from its reference: `events.list`, `.get`, `.insert`, `.patch`
 * and `.delete`, and `freebusy.query`. Each call carries the person's own access token. A change
 * that has guests sends them Google's own update, because that is what they would expect of
 * their calendar. Nothing read is kept here.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { answerCapOf, readAllText } from "@core/ports/read-body";
import {
  vendorFailureOf,
  vendorLimitError,
  withVendorRetries,
} from "@core/ports/pacing";
import type { RepeatSafety } from "@core/ports/pacing";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject } from "@core/control-plane/types";
import type { ConnectorAccess } from "@core/ports/connector";
import { addedGuests } from "@core/ports/calendar";
import type {
  CalendarEvent,
  CalendarEventInput,
  CalendarEventKind,
  CalendarPort,
  CalendarSelfResponse,
} from "@core/ports/calendar";

const apiRoot = "https://www.googleapis.com/calendar/v3";
const callLimitMs = 10_000;

/**
 * A listing asks for the fields `eventOf` and `everyGuestListed` read and no others (RLY59), and
 * for at most `listGuestsMost` guests an event: past that Google returns the person alone and sets
 * `attendeesOmitted`, which `everyGuestListed` already reads as a list not whole. Whole events
 * carry reminders, creator, attachments, extended properties and every guest's name and comment,
 * and a listing had no bound but the 8 MiB read cap, past which nothing outside a count asked
 * again smaller. The arithmetic: a guest as asked is about 100 bytes (an address of 60 at most,
 * `self`, `responseStatus`, `resource`), so 100 guests are 10 KB; the rest of an event without its
 * description is under 2 KB. At the most any caller lists, 250 events, that is 3 MB, which leaves
 * 5 MiB, about 20 KB an event, for descriptions, the one field the person writes freely (a call's
 * invitation text is 1 to 4 KB). An event of more than 100 guests is an all-hands, not a meeting a
 * count of whom they met stands on, and it is said as not whole.
 */
const listGuestsMost = 100;
const listFields =
  "nextPageToken,items(id,summary,start,end,location,description,status,attendees(email,self,responseStatus,resource),organizer(email,self),attendeesOmitted,guestsCanSeeOtherGuests,recurringEventId,eventType,visibility,hangoutLink,htmlLink,conferenceData(entryPoints(entryPointType,uri)))";

const timeSchema = z.looseObject({
  dateTime: z.string().optional(),
  date: z.string().optional(),
  timeZone: z.string().optional(),
});

const eventSchema = z.looseObject({
  id: z.string(),
  summary: z.string().default(""),
  start: timeSchema.default({}),
  end: timeSchema.default({}),
  location: z.string().optional(),
  description: z.string().optional(),
  status: z.string().optional(),
  attendees: z
    .array(
      z.looseObject({
        email: z.string().optional(),
        self: z.boolean().optional(),
        responseStatus: z.string().optional(),
        // A room or a piece of equipment booked as a guest, with an address of its own (OWN239).
        resource: z.boolean().optional(),
      })
    )
    .default([]),
  organizer: z
    .looseObject({
      email: z.string().optional(),
      self: z.boolean().optional(),
    })
    .optional(),
  // Google's own word that guests were left out of this event's representation (OWN217).
  attendeesOmitted: z.boolean().optional(),
  guestsCanSeeOtherGuests: z.boolean().optional(),
  recurringEventId: z.string().optional(),
  eventType: z.string().optional(),
  visibility: z.string().optional(),
  hangoutLink: z.string().optional(),
  // The event's own page in Google Calendar, for "Open event" in the reply (SXS2-C2-6).
  htmlLink: z.string().optional(),
  conferenceData: z
    .looseObject({
      entryPoints: z
        .array(
          z.looseObject({
            entryPointType: z.string().optional(),
            uri: z.string().optional(),
          })
        )
        .default([]),
    })
    .optional(),
});

const listSchema = z.looseObject({
  items: z.array(eventSchema).default([]),
  // Google writes a next page's token only where more events follow (OWN217).
  nextPageToken: z.string().optional(),
});

const freeBusySchema = z.looseObject({
  calendars: z
    .record(
      z.string(),
      z.looseObject({
        busy: z
          .array(z.looseObject({ start: z.string(), end: z.string() }))
          .default([]),
      })
    )
    .default({}),
});

/**
 * What a status means to the caller. A 429, a 403 that names a rate or a quota (Calendar's error
 * guide: a 403 and a 429 `rateLimitExceeded` are the same), and a 5xx carry Google's reason as a
 * closed code and its named wait, and no word of the body (GRL3).
 */
async function errorOf(response: Response, now: number) {
  const failure = await vendorFailureOf(response, now);
  const limit = vendorLimitError(failure, "Google");
  if (limit) return limit;
  const { status } = failure;
  if (status === 401) {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  if (status === 403) {
    return new PortError(
      "connector.forbidden",
      "The account has not allowed this."
    );
  }
  if (status === 404 || status === 410) {
    return new PortError("connector.not_found", "Nothing by that id.");
  }
  if (status === 409) {
    return new PortError("connector.conflict", "That id is taken.");
  }
  return new PortError(
    "connector.status",
    `Google answered ${String(status)}.`
  );
}

/** What answers a call that has nothing to say, such as a delete. */
const nothingSchema = z.unknown().transform(() => undefined);

/**
 * One request, tried again as `safety` allows (GRL2). A read, a free-busy ask, a create under our
 * own event id (a second one is a 409, read as the first) and a delete (a second is a 410) land
 * once however often they run. A change goes again only after a limit, since a second one that
 * went through would send every attendee another update.
 */
async function call<T>(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  init: {
    readonly method?: string;
    readonly body?: JsonObject;
    readonly safety?: RepeatSafety;
  } = {}
): Promise<T> {
  return withVendorRetries(
    () => callOnce(deps, access, path, ctl, schema, init),
    {
      ctl,
      now: deps.now,
      safety: init.safety ?? "safe",
      policy: deps.vendorCalls,
    }
  );
}

async function callOnce<T>(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  init: { readonly method?: string; readonly body?: JsonObject }
): Promise<T> {
  const response = await deps
    .fetch(`${apiRoot}${path}`, {
      method: init.method ?? "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${access.accessToken}`,
        "content-type": "application/json",
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
    })
    .catch((cause: unknown) => {
      throw new PortError("connector.unreachable", "Calendar did not answer.", {
        cause,
        retryable: true,
      });
    });
  if (!response.ok) throw await errorOf(response, deps.now());
  // Read whole or not at all, never past the cap (RLY9).
  const text = await readAllText(
    response,
    answerCapOf(deps.vendorCalls),
    {
      code: "connector.too_large",
      message: "Calendar's answer was more than one read takes.",
    },
    ctl.noteAnswerBytes
  );
  const result = schema.safeParse(text === "" ? undefined : JSON.parse(text));
  if (!result.success) {
    throw new PortError(
      "connector.unreadable",
      "Calendar's answer did not parse."
    );
  }
  return result.data;
}

/** Google's `attendees[].responseStatus` for the attendee marked `self`. */
const responses: ReadonlyMap<string, CalendarSelfResponse> = new Map([
  ["accepted", "accepted"],
  ["tentative", "tentative"],
  ["declined", "declined"],
  ["needsAction", "unanswered"],
]);

/** Google's `eventType`. One it adds later reads as an ordinary event, and the finders read on. */
const kinds: ReadonlyMap<string, CalendarEventKind> = new Map([
  ["default", "event"],
  ["focusTime", "focus"],
  ["outOfOffice", "out_of_office"],
  ["workingLocation", "working_location"],
  ["fromGmail", "from_mail"],
  ["birthday", "birthday"],
]);

function eventOf(event: z.infer<typeof eventSchema>): CalendarEvent {
  const self = event.attendees.find((attendee) => attendee.self === true);
  return {
    id: event.id,
    summary: event.summary,
    start: event.start.dateTime ?? event.start.date ?? "",
    end: event.end.dateTime ?? event.end.date ?? "",
    location: event.location,
    description: event.description,
    attendees: event.attendees.flatMap(({ email }) => email ?? []),
    organizer: event.organizer?.email,
    status: event.status,
    videoLink:
      event.conferenceData?.entryPoints.find(
        (entry) => entry.entryPointType === "video"
      )?.uri ?? event.hangoutLink,
    // What a follow-up needs to tell an occasion they went to from one they did not (EQ41).
    selfResponse: self?.responseStatus
      ? responses.get(self.responseStatus)
      : undefined,
    organizerIsSelf: event.organizer?.self,
    recurring: event.recurringEventId !== undefined,
    kind: event.eventType ? (kinds.get(event.eventType) ?? "event") : undefined,
    isPrivate:
      event.visibility === "private" || event.visibility === "confidential",
    timeZone: event.start.timeZone ?? event.end.timeZone,
    // Only a Google Calendar address of the event's own, never a link the event's text holds.
    link: eventPageOf(event.htmlLink),
    attendeesWhole: everyGuestListed(event),
  };
}

/**
 * Whether Google's own answer says an event's guests are all listed (nx-figures, OWN217): it set
 * no `attendeesOmitted` (false by Google's own default, set where guests were left out), guests
 * may see one another or they organised it (otherwise Google may list only themselves), and every
 * guest has an address, so none was dropped on the way. A room or equipment booked as a guest is
 * no guest, and the list shows addresses alone, so a count of its guests would count the room
 * (OWN239): such a list is not whole either. Anything else is not whole.
 */
function everyGuestListed(event: z.infer<typeof eventSchema>) {
  return (
    event.attendeesOmitted !== true &&
    (event.guestsCanSeeOtherGuests !== false ||
      event.organizer?.self === true) &&
    event.attendees.every(
      ({ email, resource }) =>
        email !== undefined && email !== "" && resource !== true
    )
  );
}

/** The event's page as Google gave it, where it is a page of Google Calendar's own. */
function eventPageOf(link: string | undefined) {
  if (link === undefined) return undefined;
  try {
    const parsed = new URL(link);
    return parsed.protocol === "https:" &&
      parsed.hostname === "www.google.com" &&
      parsed.pathname.startsWith("/calendar/")
      ? parsed.href
      : undefined;
  } catch {
    return undefined;
  }
}

/** A date alone is an all-day event, and anything else is a time. Undefined is left off the wire. */
function timeOf(value: string | undefined, timeZone: string | undefined) {
  if (value === undefined) return undefined;
  return /^\d{4}-\d{2}-\d{2}$/u.test(value)
    ? { date: value }
    : { dateTime: value, timeZone };
}

/** As Google takes an event. A field left undefined is not sent, so a change sends only what changes. */
function bodyOf(event: Partial<CalendarEventInput>): JsonObject {
  return jsonObjectSchema.parse(
    JSON.parse(
      JSON.stringify({
        summary: event.summary,
        start: timeOf(event.start, event.timeZone),
        end: timeOf(event.end, event.timeZone),
        location: event.location,
        description: event.description,
        attendees: event.attendees?.map((address) => ({ email: address })),
      })
    )
  );
}

/** A new event as Google takes it: our own id, its fields, and a Meet call when asked. */
function createBody(
  id: string,
  event: CalendarEventInput,
  meet: boolean,
  idempotencyId: string
): JsonObject {
  const body: JsonObject = { id, ...bodyOf(event) };
  if (meet) Object.assign(body, meetRequest(idempotencyId));
  return body;
}

/**
 * A Meet call Google makes for the event (`conferenceData.createRequest`, which needs
 * `conferenceDataVersion=1`), under a request id of the approved call, so a retry asks once.
 */
function meetRequest(idempotencyId: string): JsonObject {
  return {
    conferenceData: {
      createRequest: {
        requestId: `meet-${idempotencyId.slice(0, 40)}`,
        conferenceSolutionKey: { type: "hangoutsMeet" },
      },
    },
  };
}

/** Google takes an event id of our own in base32hex, which lower-case hex already is. */
function eventIdFor(idempotencyId: string) {
  return idempotencyId
    .toLowerCase()
    .replace(/[^0-9a-v]/gu, "")
    .slice(0, 64);
}

function eventsPath(calendarId: string, eventId?: string) {
  const base = `/calendars/${encodeURIComponent(calendarId)}/events`;
  return eventId === undefined
    ? base
    : `${base}/${encodeURIComponent(eventId)}`;
}

export function createGoogleCalendarPort(deps: AdapterDeps): CalendarPort {
  return {
    async listEvents(
      { access, calendarId, timeMin, timeMax, maxResults },
      ctl
    ) {
      const query = new URLSearchParams({
        timeMin,
        timeMax,
        maxResults: String(maxResults),
        singleEvents: "true",
        orderBy: "startTime",
        maxAttendees: String(listGuestsMost),
        fields: listFields,
      });
      const listed = await call(
        deps,
        access,
        `${eventsPath(calendarId)}?${query.toString()}`,
        ctl,
        listSchema
      );
      // Google's own word on whether more events followed this page (OWN217).
      return Object.assign(listed.items.map(eventOf), {
        more: listed.nextPageToken !== undefined && listed.nextPageToken !== "",
      });
    },
    async freeBusy({ access, calendars, timeMin, timeMax, timeZone }, ctl) {
      const answer = await call(
        deps,
        access,
        "/freeBusy",
        ctl,
        freeBusySchema,
        {
          method: "POST",
          body: {
            timeMin,
            timeMax,
            timeZone,
            items: calendars.map((id) => ({ id })),
          },
        }
      );
      return Object.entries(answer.calendars).map(([calendar, { busy }]) => ({
        calendar,
        busy: busy.map(({ start, end }) => ({ start, end })),
      }));
    },
    async createEvent({ access, calendarId, event, idempotencyId }, ctl) {
      const id = eventIdFor(idempotencyId);
      const meet = event.videoLink === true;
      try {
        return eventOf(
          await call(
            deps,
            access,
            `${eventsPath(calendarId)}?sendUpdates=all${meet ? "&conferenceDataVersion=1" : ""}`,
            ctl,
            eventSchema,
            { method: "POST", body: createBody(id, event, meet, idempotencyId) }
          )
        );
      } catch (cause) {
        // A retry of a create that already went through: that event is the answer.
        if (cause instanceof PortError && cause.code === "connector.conflict") {
          return eventOf(
            await call(
              deps,
              access,
              eventsPath(calendarId, id),
              ctl,
              eventSchema
            )
          );
        }
        throw cause;
      }
    },
    async updateEvent({ access, calendarId, eventId, changes }, ctl) {
      let body = bodyOf(changes);
      // Guests in a change are added to those already on it, sent back as Google gave them, so an
      // invite never takes anyone off nor resets their answers (cold audit 74).
      if (changes.attendees !== undefined) {
        const current = await call(
          deps,
          access,
          eventsPath(calendarId, eventId),
          ctl,
          eventSchema
        );
        const added = addedGuests(
          current.attendees.flatMap(({ email }) => email ?? []),
          changes.attendees
        );
        body = jsonObjectSchema.parse(
          JSON.parse(
            JSON.stringify({
              ...body,
              attendees: [
                ...current.attendees,
                ...added.map((email) => ({ email })),
              ],
            })
          )
        );
      }
      return eventOf(
        await call(
          deps,
          access,
          `${eventsPath(calendarId, eventId)}?sendUpdates=all`,
          ctl,
          eventSchema,
          { method: "PATCH", body, safety: "refused_only" }
        )
      );
    },
    async deleteEvent({ access, calendarId, eventId }, ctl) {
      try {
        await call(
          deps,
          access,
          `${eventsPath(calendarId, eventId)}?sendUpdates=all`,
          ctl,
          nothingSchema,
          { method: "DELETE" }
        );
      } catch (cause) {
        // Already gone is what was asked for.
        if (
          cause instanceof PortError &&
          cause.code === "connector.not_found"
        ) {
          return;
        }
        throw cause;
      }
    },
  };
}
