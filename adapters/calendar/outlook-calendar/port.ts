/**
 * Outlook calendar through Microsoft Graph v1.0, read from its reference: `calendarView`,
 * `get event`, `create event` (with `transactionId`), `update event`, `delete event` and `getSchedule`
 * (retrieved 2026-11-08). Each call carries the person's own access token. Times come back in
 * UTC (`Prefer: outlook.timezone="UTC"`) and go out as the wall time in the zone asked for, with
 * that zone's name, which Graph takes in IANA form. Guests get Outlook's own invitation or
 * update. Nothing read is kept here.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { answerCapOf, readAllText } from "@core/ports/read-body";
import {
  boundedAll,
  vendorCallDefaults,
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
  CalendarBusy,
  CalendarEvent,
  CalendarEventInput,
  CalendarPort,
  CalendarSelfResponse,
} from "@core/ports/calendar";

const apiRoot = "https://graph.microsoft.com/v1.0/me";
const callLimitMs = 10_000;

const eventFields =
  "id,subject,start,end,isAllDay,location,body,bodyPreview,attendees,organizer,showAs,isCancelled,onlineMeeting,responseStatus,isOrganizer,type,seriesMasterId,sensitivity,originalStartTimeZone";

const timeSchema = z.looseObject({
  dateTime: z.string(),
  timeZone: z.string().nullish(),
});

const addressSchema = z.looseObject({
  emailAddress: z.looseObject({ address: z.string().nullish() }).nullish(),
});

const eventSchema = z.looseObject({
  id: z.string(),
  subject: z.string().nullish(),
  start: timeSchema.nullish(),
  end: timeSchema.nullish(),
  isAllDay: z.boolean().nullish(),
  location: z.looseObject({ displayName: z.string().nullish() }).nullish(),
  body: z.looseObject({ content: z.string().nullish() }).nullish(),
  bodyPreview: z.string().nullish(),
  attendees: z.array(addressSchema).nullish(),
  organizer: addressSchema.nullish(),
  showAs: z.string().nullish(),
  isCancelled: z.boolean().nullish(),
  onlineMeeting: z.looseObject({ joinUrl: z.string().nullish() }).nullish(),
  responseStatus: z.looseObject({ response: z.string().nullish() }).nullish(),
  isOrganizer: z.boolean().nullish(),
  type: z.string().nullish(),
  seriesMasterId: z.string().nullish(),
  sensitivity: z.string().nullish(),
  originalStartTimeZone: z.string().nullish(),
});

const listSchema = z.looseObject({
  value: z.array(eventSchema).default([]),
  // Graph writes a next page's link only where more of the view follows (OWN217).
  "@odata.nextLink": z.string().optional(),
});

const scheduleSchema = z.looseObject({
  value: z
    .array(
      z.looseObject({
        scheduleId: z.string(),
        scheduleItems: z
          .array(
            z.looseObject({
              status: z.string().nullish(),
              start: timeSchema,
              end: timeSchema,
            })
          )
          .default([]),
      })
    )
    .default([]),
});

/** A 429 and a 5xx carry Graph's reason as a closed code and its `Retry-After`, no word (GRL3). */
async function errorOf(response: Response, now: number) {
  const failure = await vendorFailureOf(response, now);
  const limit = vendorLimitError(failure, "Microsoft Graph");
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
  return new PortError(
    "connector.status",
    `Microsoft Graph answered ${String(status)}.`
  );
}

/**
 * One request, tried again as `safety` allows (GRL2): a read, a schedule asked for, a create under
 * its transaction id (Graph makes one event per id) and a delete land once however often they run;
 * a change goes again only after a 429, since a second one would send attendees another update.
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
      safety:
        init.safety ??
        ((init.method ?? "GET") === "PATCH" ? "refused_only" : "safe"),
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
  const method = init.method ?? "GET";
  const prefer = 'outlook.timezone="UTC", outlook.body-content-type="text"';
  const signal = AbortSignal.any([
    ctl.signal,
    AbortSignal.timeout(callLimitMs),
  ]);
  // On an account the app-connection service holds, the same request goes through the gate's
  // relay, with no token of ours (OLK3): its own refusal is a closed code, passed on as it is.
  const sent = access.relay
    ? access.relay.send(
        {
          method,
          url: `${apiRoot}${path}`,
          headers: { accept: "application/json", prefer },
          body: init.body,
        },
        signal
      )
    : deps.fetch(`${apiRoot}${path}`, {
        method,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${access.accessToken}`,
          "content-type": "application/json",
          prefer,
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal,
      });
  const response = await sent.catch((cause: unknown) => {
    // The relay's own refusal keeps its code and is not retried; a bearer call is as before.
    if (access.relay && cause instanceof PortError) throw cause;
    throw new PortError(
      "connector.unreachable",
      "Outlook calendar did not answer.",
      { cause, retryable: true }
    );
  });
  if (!response.ok) throw await errorOf(response, deps.now());
  // Read whole or not at all, never past the cap (RLY9).
  const text = await readAllText(
    response,
    answerCapOf(deps.vendorCalls),
    {
      code: "connector.too_large",
      message: "Outlook calendar's answer was more than one read takes.",
    },
    ctl.noteAnswerBytes
  );
  const result = schema.safeParse(text === "" ? undefined : JSON.parse(text));
  if (!result.success) {
    throw new PortError(
      "connector.unreadable",
      "Outlook's answer did not parse."
    );
  }
  return result.data;
}

/** Graph's UTC wall time, with its seven fractional digits, as RFC 3339. */
function rfc3339(time: z.infer<typeof timeSchema> | null | undefined) {
  if (!time) return "";
  const trimmed = time.dateTime.replace(/(\.\d{3})\d*$/u, "$1");
  const zone = time.timeZone?.toUpperCase();
  return zone === "UTC" || zone === undefined ? `${trimmed}Z` : trimmed;
}

/** Graph's `responseStatus.response`. The organizer's own event is one they took part in. */
const responses: ReadonlyMap<string, CalendarSelfResponse> = new Map([
  ["organizer", "accepted"],
  ["accepted", "accepted"],
  ["tentativelyAccepted", "tentative"],
  ["declined", "declined"],
  ["notResponded", "unanswered"],
]);

/** Graph names a zone the Windows way as often as not, and only an IANA name is kept. */
function ianaZone(name: string | null | undefined) {
  if (!name || !name.includes("/")) return undefined;
  try {
    // A name the clock cannot read throws here. One it can is kept as it was given.
    new Intl.DateTimeFormat("en-US", { timeZone: name }).format(0);
    return name;
  } catch {
    return undefined;
  }
}

/** What a follow-up needs to tell an occasion they went to from one they did not (EQ41). */
function followUpFieldsOf(event: z.infer<typeof eventSchema>) {
  const response = event.responseStatus?.response ?? undefined;
  return {
    selfResponse:
      response === undefined || response === "none"
        ? event.isOrganizer === true
          ? ("accepted" as const)
          : undefined
        : responses.get(response),
    organizerIsSelf: event.isOrganizer ?? undefined,
    recurring:
      (event.seriesMasterId ?? undefined) !== undefined ||
      event.type === "occurrence" ||
      event.type === "exception" ||
      event.type === "seriesMaster",
    kind:
      event.showAs === "oof"
        ? ("out_of_office" as const)
        : event.showAs === "workingElsewhere"
          ? ("working_location" as const)
          : ("event" as const),
    // Outlook's "personal" is a mark of the same kind, and a line about it can wait to be asked for.
    isPrivate:
      event.sensitivity === "private" ||
      event.sensitivity === "confidential" ||
      event.sensitivity === "personal",
    timeZone: ianaZone(event.originalStartTimeZone),
  };
}

function eventOf(event: z.infer<typeof eventSchema>): CalendarEvent {
  const start = rfc3339(event.start);
  const end = rfc3339(event.end);
  return {
    id: event.id,
    summary: event.subject ?? "",
    start: event.isAllDay ? start.slice(0, 10) : start,
    end: event.isAllDay ? end.slice(0, 10) : end,
    location: event.location?.displayName ?? undefined,
    description: event.body?.content ?? event.bodyPreview ?? undefined,
    attendees: (event.attendees ?? []).flatMap(
      (attendee) => attendee.emailAddress?.address ?? []
    ),
    organizer: event.organizer?.emailAddress?.address ?? undefined,
    status: event.isCancelled ? "cancelled" : (event.showAs ?? undefined),
    videoLink: event.onlineMeeting?.joinUrl ?? undefined,
    ...followUpFieldsOf(event),
  };
}

const bareDate = /^\d{4}-\d{2}-\d{2}$/u;
const wallTime = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2})?(\.\d+)?$/u;

/**
 * A wall time that is one on a calendar, as given: "2026-13-40" or "25:99" is refused here, as a
 * time with an offset that does not read is, never sent on to Graph (B2V18). Read as UTC only to
 * check its fields, which a real date and time keep.
 */
function realWallTime(dateTime: string) {
  const at = new Date(`${dateTime}Z`);
  if (
    Number.isNaN(at.getTime()) ||
    at.toISOString().slice(0, 19) !== dateTime
  ) {
    throw new PortError("calendar.bad_time", "A time did not read.");
  }
  return dateTime;
}

/**
 * The wall time in a zone, as Graph's `dateTime` with that zone's name beside it. A bare date is
 * that day's midnight (an all-day event's edge), and a wall time with no offset is that wall time
 * in the zone given, never read on this server's own clock (cold audit 14). Only a time with an
 * offset or Z is an instant, re-expressed in the zone.
 */
function graphTime(value: string, timeZone: string | undefined) {
  const zone = timeZone && timeZone.toUpperCase() !== "UTC" ? timeZone : "UTC";
  if (bareDate.test(value)) {
    return { dateTime: realWallTime(`${value}T00:00:00`), timeZone: zone };
  }
  const wall = wallTime.exec(value);
  if (wall) {
    return {
      dateTime: realWallTime(`${wall[1] ?? ""}${wall[2] ?? ":00"}`),
      timeZone: zone,
    };
  }
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) {
    throw new PortError("calendar.bad_time", "A time did not read.");
  }
  if (!timeZone || timeZone.toUpperCase() === "UTC") {
    return { dateTime: at.toISOString().slice(0, 19), timeZone: "UTC" };
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value])
  );
  return {
    dateTime: `${parts.year ?? ""}-${parts.month ?? ""}-${parts.day ?? ""}T${parts.hour ?? ""}:${parts.minute ?? ""}:${parts.second ?? ""}`,
    timeZone,
  };
}

function eventBody(event: Partial<CalendarEventInput>): JsonObject {
  const body: JsonObject = {};
  if (event.summary !== undefined) body.subject = event.summary;
  if (event.start !== undefined) {
    body.start = graphTime(event.start, event.timeZone);
    // A bare date is an all-day event, which Graph makes only when told (cold audit 14).
    body.isAllDay = bareDate.test(event.start);
  }
  if (event.end !== undefined) body.end = graphTime(event.end, event.timeZone);
  if (event.location !== undefined) {
    body.location = { displayName: event.location };
  }
  if (event.description !== undefined) {
    body.body = { contentType: "text", content: event.description };
  }
  if (event.attendees !== undefined) {
    body.attendees = event.attendees.map((address) => ({
      emailAddress: { address },
      type: "required",
    }));
  }
  // A Teams call Outlook makes for the event, on the account's own Teams (7G).
  if (event.videoLink === true) {
    body.isOnlineMeeting = true;
    body.onlineMeetingProvider = "teamsForBusiness";
  }
  return body;
}

const viewOf = (calendarId: string) =>
  calendarId === "primary"
    ? "/calendarView"
    : `/calendars/${encodeURIComponent(calendarId)}/calendarView`;

const eventsOf = (calendarId: string) =>
  calendarId === "primary"
    ? "/events"
    : `/calendars/${encodeURIComponent(calendarId)}/events`;

const nothingSchema = z.unknown().transform(() => undefined);

export function createOutlookCalendarPort(deps: AdapterDeps): CalendarPort {
  const view = async (
    access: ConnectorAccess,
    calendarId: string,
    timeMin: string,
    timeMax: string,
    top: number,
    ctl: Ctl
  ) => {
    const query = new URLSearchParams({
      startDateTime: new Date(timeMin).toISOString(),
      endDateTime: new Date(timeMax).toISOString(),
      $top: String(top),
      $select: eventFields,
      $orderby: "start/dateTime",
    });
    const listed = await call(
      deps,
      access,
      `${viewOf(calendarId)}?${query.toString()}`,
      ctl,
      listSchema
    );
    return Object.assign(listed.value, {
      more:
        listed["@odata.nextLink"] !== undefined &&
        listed["@odata.nextLink"] !== "",
    });
  };

  return {
    async listEvents(
      { access, calendarId, timeMin, timeMax, maxResults },
      ctl
    ) {
      const viewed = await view(
        access,
        calendarId,
        timeMin,
        timeMax,
        maxResults,
        ctl
      );
      // Graph's own word on whether more of the view followed (OWN217). Its guests carry no such
      // word, so an Outlook event's guests are never read as all of them.
      return Object.assign(viewed.map(eventOf), { more: viewed.more });
    },
    async freeBusy({ access, calendars, timeMin, timeMax }, ctl) {
      // Someone else's calendar is asked of by address; their own is read from its events.
      const others = calendars.filter((id) => id.includes("@"));
      const own = calendars.filter((id) => !id.includes("@"));
      // A few calendars at a time for one mailbox (GRL1).
      const fromOwn = await boundedAll(
        own,
        (deps.vendorCalls ?? vendorCallDefaults).inFlight,
        async (calendar): Promise<CalendarBusy> => {
          const events = await view(
            access,
            calendar,
            timeMin,
            timeMax,
            250,
            ctl
          );
          return {
            calendar,
            busy: events
              .filter(
                (event) =>
                  event.isCancelled !== true &&
                  event.showAs !== "free" &&
                  event.showAs !== "workingElsewhere"
              )
              .map((event) => ({
                start: rfc3339(event.start),
                end: rfc3339(event.end),
              })),
          };
        }
      );
      if (others.length === 0) return fromOwn;
      const schedule = await call(
        deps,
        access,
        "/calendar/getSchedule",
        ctl,
        scheduleSchema,
        {
          method: "POST",
          body: {
            schedules: others,
            startTime: graphTime(timeMin, "UTC"),
            endTime: graphTime(timeMax, "UTC"),
            availabilityViewInterval: 15,
          },
        }
      );
      return [
        ...fromOwn,
        ...schedule.value.map((entry) => ({
          calendar: entry.scheduleId,
          busy: entry.scheduleItems
            .filter((item) => item.status !== "free")
            .map((item) => ({
              start: rfc3339(item.start),
              end: rfc3339(item.end),
            })),
        })),
      ];
    },
    async createEvent({ access, calendarId, event, idempotencyId }, ctl) {
      const made = await call(
        deps,
        access,
        eventsOf(calendarId),
        ctl,
        eventSchema,
        {
          method: "POST",
          // Graph makes one event per transaction id, so a retry makes none.
          body: { ...eventBody(event), transactionId: idempotencyId },
        }
      );
      return eventOf(made);
    },
    async updateEvent({ access, eventId, changes }, ctl) {
      let body = eventBody(changes);
      // Guests in a change are added to those already on it, sent back as Graph gave them, since
      // Graph takes a change's attendees as the whole list (cold audit 74).
      if (changes.attendees !== undefined) {
        const current = await call(
          deps,
          access,
          `/events/${encodeURIComponent(eventId)}?$select=attendees`,
          ctl,
          eventSchema
        );
        const there = current.attendees ?? [];
        const added = addedGuests(
          there.flatMap((guest) => guest.emailAddress?.address ?? []),
          changes.attendees
        );
        body = jsonObjectSchema.parse(
          JSON.parse(
            JSON.stringify({
              ...body,
              attendees: [
                ...there,
                ...added.map((address) => ({
                  emailAddress: { address },
                  type: "required",
                })),
              ],
            })
          )
        );
      }
      const changed = await call(
        deps,
        access,
        `/events/${encodeURIComponent(eventId)}`,
        ctl,
        eventSchema,
        { method: "PATCH", body }
      );
      return eventOf(changed);
    },
    async deleteEvent({ access, eventId }, ctl) {
      try {
        await call(
          deps,
          access,
          `/events/${encodeURIComponent(eventId)}`,
          ctl,
          nothingSchema,
          { method: "DELETE" }
        );
      } catch (cause) {
        // Already gone is what was wanted.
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
