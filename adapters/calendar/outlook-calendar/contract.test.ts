import { describe, expect, it } from "vitest";
import { z } from "zod";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { PortError } from "@core/ports/common";
import {
  everyCalendarCall,
  graphCalendar,
  recordingFetch,
  recordingRelay,
} from "@tests/helpers/outlook-calls";
import type { SeenRequest } from "@tests/helpers/outlook-calls";
import {
  outlookCalendarDefinition,
  outlookCalendarRelayDefinition,
} from "./definition";

const event = {
  id: "EV1",
  subject: "Dentist",
  start: { dateTime: "2026-11-10T15:00:00.0000000", timeZone: "UTC" },
  end: { dateTime: "2026-11-10T16:00:00.0000000", timeZone: "UTC" },
  isAllDay: false,
  location: { displayName: "Main St" },
  body: { content: "Bring the form" },
  attendees: [{ emailAddress: { address: "ana@example.com" } }],
  organizer: { emailAddress: { address: "me@example.com" } },
  showAs: "busy",
  isCancelled: false,
};

function respond(request: { url: string; method: string }) {
  const { pathname } = new URL(request.url);
  if (pathname.endsWith("/calendarView")) {
    return Response.json({
      value: [event, { ...event, id: "EV2", showAs: "free" }],
    });
  }
  if (pathname.endsWith("/getSchedule")) {
    return Response.json({
      value: [
        {
          scheduleId: "ben@example.com",
          scheduleItems: [
            {
              status: "busy",
              start: {
                dateTime: "2026-11-10T17:00:00.0000000",
                timeZone: "UTC",
              },
              end: { dateTime: "2026-11-10T18:00:00.0000000", timeZone: "UTC" },
            },
          ],
        },
      ],
    });
  }
  if (request.method === "DELETE") return new Response(null, { status: 404 });
  return Response.json(event);
}

const access = { accessToken: "eyJ.contract", provider: "microsoft" as const };
const range = {
  timeMin: "2026-11-10T00:00:00Z",
  timeMax: "2026-11-11T00:00:00Z",
};

describeAdapterContract("outlook-calendar", {
  definition: outlookCalendarDefinition,
  env: {
    MICROSOFT_OAUTH_CLIENT_ID: "contract-client",
    MICROSOFT_OAUTH_CLIENT_SECRET: "contract-secret",
  },
  expectedHost: "graph.microsoft.com",
  market: "us",
  respond,
  exercise: async (port, ctl) => {
    await port.listEvents(
      { access, calendarId: "primary", maxResults: 10, ...range },
      ctl
    );
    await port.createEvent(
      {
        access,
        calendarId: "primary",
        idempotencyId: "key-1",
        event: {
          summary: "Dentist",
          start: "2026-11-10T10:00:00-05:00",
          end: "2026-11-10T11:00:00-05:00",
          timeZone: "America/New_York",
          attendees: [],
        },
      },
      ctl
    );
    await port.deleteEvent(
      { access, calendarId: "primary", eventId: "EV1" },
      ctl
    );
  },
});

describe("outlook-calendar", () => {
  const ctl = { market: "us", signal: new AbortController().signal };
  const portWith = () => {
    const sent: { url: string; method: string; body: string }[] = [];
    const port = outlookCalendarDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const entry = {
          url: request.url,
          method: request.method,
          body: await request.text(),
        };
        sent.push(entry);
        return respond(entry);
      },
    });
    return { port, sent };
  };

  it("reads events in UTC as RFC 3339, and busy time without the free ones", async () => {
    const { port } = portWith();
    const events = await port.listEvents(
      { access, calendarId: "primary", maxResults: 10, ...range },
      ctl
    );
    expect(events[0]).toEqual(
      expect.objectContaining({
        summary: "Dentist",
        start: "2026-11-10T15:00:00.000Z",
        location: "Main St",
        attendees: ["ana@example.com"],
        status: "busy",
      })
    );
    const busy = await port.freeBusy(
      {
        access,
        calendars: ["primary", "ben@example.com"],
        timeZone: "UTC",
        ...range,
      },
      ctl
    );
    expect(busy).toEqual([
      {
        calendar: "primary",
        busy: [
          {
            start: "2026-11-10T15:00:00.000Z",
            end: "2026-11-10T16:00:00.000Z",
          },
        ],
      },
      {
        calendar: "ben@example.com",
        busy: [
          {
            start: "2026-11-10T17:00:00.000Z",
            end: "2026-11-10T18:00:00.000Z",
          },
        ],
      },
    ]);
  });

  it("makes an event once per approval, at the wall time in the zone asked for", async () => {
    const { port, sent } = portWith();
    await port.createEvent(
      {
        access,
        calendarId: "primary",
        idempotencyId: "key-1",
        event: {
          summary: "Dentist",
          start: "2026-11-10T10:00:00-05:00",
          end: "2026-11-10T11:00:00-05:00",
          timeZone: "America/New_York",
          attendees: ["ana@example.com"],
        },
      },
      ctl
    );
    const body = z
      .object({
        transactionId: z.string(),
        start: z.object({ dateTime: z.string(), timeZone: z.string() }),
        attendees: z.array(z.unknown()),
      })
      .parse(JSON.parse(sent[0]?.body ?? "{}"));
    expect(body.transactionId).toBe("key-1");
    expect(body.start).toEqual({
      dateTime: "2026-11-10T10:00:00",
      timeZone: "America/New_York",
    });
    expect(body.attendees).toHaveLength(1);
  });

  // Cold audit 14: a wall time with no offset was read on the server's own clock and re-expressed
  // in the zone, and a bare date became a timed event at midnight UTC. Chatham (+13:45) is no
  // server's zone, so the case holds wherever it runs.
  it("keeps a wall time with no offset as that wall time in its zone, and a bare date as all day", async () => {
    const { port, sent } = portWith();
    const timeSchema = z.object({ dateTime: z.string(), timeZone: z.string() });
    const bodySchema = z.object({
      start: timeSchema,
      end: timeSchema,
      isAllDay: z.boolean().optional(),
    });
    const sentBody = (index: number) =>
      bodySchema.parse(JSON.parse(sent[index]?.body ?? "{}"));
    await port.createEvent(
      {
        access,
        calendarId: "primary",
        idempotencyId: "key-wall",
        event: {
          summary: "Dentist",
          start: "2026-11-20T09:00:00",
          end: "2026-11-20T11:00",
          timeZone: "Pacific/Chatham",
          attendees: [],
        },
      },
      ctl
    );
    expect(sentBody(0)).toEqual({
      start: { dateTime: "2026-11-20T09:00:00", timeZone: "Pacific/Chatham" },
      end: { dateTime: "2026-11-20T11:00:00", timeZone: "Pacific/Chatham" },
      isAllDay: false,
    });
    await port.createEvent(
      {
        access,
        calendarId: "primary",
        idempotencyId: "key-day",
        event: {
          summary: "Conference",
          start: "2026-11-20",
          end: "2026-11-21",
          attendees: [],
        },
      },
      ctl
    );
    expect(sentBody(1)).toEqual({
      start: { dateTime: "2026-11-20T00:00:00", timeZone: "UTC" },
      end: { dateTime: "2026-11-21T00:00:00", timeZone: "UTC" },
      isAllDay: true,
    });
    await port.updateEvent(
      {
        access,
        calendarId: "primary",
        eventId: "EV1",
        changes: {
          start: "2026-11-20T09:30",
          end: "2026-11-20T10:30",
          timeZone: "Pacific/Chatham",
        },
      },
      ctl
    );
    const moved = sent.find((one) => one.method === "PATCH");
    expect(bodySchema.parse(JSON.parse(moved?.body ?? "{}"))).toEqual({
      start: { dateTime: "2026-11-20T09:30:00", timeZone: "Pacific/Chatham" },
      end: { dateTime: "2026-11-20T10:30:00", timeZone: "Pacific/Chatham" },
      isAllDay: false,
    });
  });

  it("refuses an impossible date or wall time before Graph sees it (cold audit 14, B2V18)", async () => {
    const { port, sent } = portWith();
    for (const start of [
      "2026-13-40",
      "2026-11-20T99:99",
      "2026-02-30T09:00",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One time after another.
      await expect(
        port.createEvent(
          {
            access,
            calendarId: "primary",
            idempotencyId: `key-bad-${start}`,
            event: {
              summary: "Dentist",
              start,
              end: "2026-11-21",
              timeZone: "Pacific/Chatham",
              attendees: [],
            },
          },
          ctl
        ),
        `${start} was sent to Graph instead of refused as a time that does not read`
      ).rejects.toMatchObject({ code: "calendar.bad_time" });
    }
    expect(sent).toEqual([]);
  });

  // Cold audit 74: "invite X" sent X alone, and Graph took everyone else off.
  it("adds the new guests to those already on it, and takes nobody off", async () => {
    const { port, sent } = portWith();
    await port.updateEvent(
      {
        access,
        calendarId: "primary",
        eventId: "EV1",
        changes: { attendees: ["cara@else.example", "ANA@example.com"] },
      },
      ctl
    );
    const patch = sent.find(({ method }) => method === "PATCH");
    expect(JSON.parse(patch?.body ?? "{}")).toEqual({
      attendees: [
        { emailAddress: { address: "ana@example.com" } },
        { emailAddress: { address: "cara@else.example" }, type: "required" },
      ],
    });
  });

  it("counts an event already gone as deleted", async () => {
    const { port } = portWith();
    await expect(
      port.deleteEvent({ access, calendarId: "primary", eventId: "gone" }, ctl)
    ).resolves.toBeUndefined();
  });
});

describe("outlook-calendar's fields for a follow-up (EQ41)", () => {
  it("reads their own answer, who made it, a series, its kind, a private mark and the event's zone", async () => {
    const value = [
      {
        ...event,
        id: "launch",
        responseStatus: { response: "organizer" },
        isOrganizer: true,
        type: "singleInstance",
        sensitivity: "normal",
        originalStartTimeZone: "Asia/Kolkata",
      },
      {
        ...event,
        id: "standup",
        responseStatus: { response: "notResponded" },
        isOrganizer: false,
        type: "occurrence",
        seriesMasterId: "series-1",
        originalStartTimeZone: "Pacific Standard Time",
      },
      { ...event, id: "away", showAs: "oof" },
      { ...event, id: "elsewhere", showAs: "workingElsewhere" },
      { ...event, id: "hidden", sensitivity: "private" },
      { ...event, id: "personal", sensitivity: "personal" },
      {
        ...event,
        id: "declined",
        responseStatus: { response: "declined" },
      },
      {
        ...event,
        id: "maybe",
        responseStatus: { response: "tentativelyAccepted" },
      },
    ];
    const port = outlookCalendarDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: () => Promise.resolve(Response.json({ value })),
    });
    const read = await port.listEvents(
      { access, calendarId: "primary", maxResults: 50, ...range },
      { market: "us", signal: new AbortController().signal }
    );
    const byId = new Map(read.map((each) => [each.id, each]));
    expect(byId.get("launch")).toMatchObject({
      selfResponse: "accepted",
      organizerIsSelf: true,
      recurring: false,
      kind: "event",
      isPrivate: false,
      timeZone: "Asia/Kolkata",
    });
    expect(byId.get("standup")).toMatchObject({
      selfResponse: "unanswered",
      organizerIsSelf: false,
      recurring: true,
    });
    // A Windows zone name is not one we can read a clock by, so it is not kept.
    expect(byId.get("standup")?.timeZone).toBeUndefined();
    expect(byId.get("away")?.kind).toBe("out_of_office");
    expect(byId.get("elsewhere")?.kind).toBe("working_location");
    expect(byId.get("hidden")?.isPrivate).toBe(true);
    expect(byId.get("personal")?.isPrivate).toBe(true);
    expect(byId.get("declined")?.selfResponse).toBe("declined");
    expect(byId.get("maybe")?.selfResponse).toBe("tentative");
  });
});

// OLK3: the same adapter on an Outlook the connection service holds, through the gate's relay.
const deps = (fetch: typeof globalThis.fetch) => ({
  env: {},
  now: () => 0,
  routeFor: () => ({ model: "none" as const }),
  fetch,
});

/** What reached Graph, as both paths must send it: all but the token and the body's type. */
const asSent = ({ method, url, body, headers }: SeenRequest) => ({
  method,
  url,
  body,
  prefer: headers.prefer,
});
const relayed = recordingRelay(graphCalendar);
describeAdapterContract("outlook-calendar-relay", {
  definition: outlookCalendarRelayDefinition,
  env: {},
  market: "us",
  respond: () => new Response(null, { status: 500 }),
  noVendor:
    "Every request goes through the relay the gate hands it, never its own fetch.",
  exercise: async (port, ctl) => {
    await everyCalendarCall(
      port,
      { accessToken: "", provider: "microsoft", relay: relayed.relay },
      ctl
    );
  },
});

describe("outlook-calendar through a relay", () => {
  const ctl = { market: "us", signal: new AbortController().signal };

  it("sends every request as the token path does, with no authorization and only accept and prefer", async () => {
    const byToken = recordingFetch(graphCalendar);
    await everyCalendarCall(
      outlookCalendarDefinition.create(deps(byToken.fetch)),
      access,
      ctl
    );
    const through = recordingRelay(graphCalendar);
    const own = recordingFetch(graphCalendar);
    await everyCalendarCall(
      outlookCalendarRelayDefinition.create(deps(own.fetch)),
      { accessToken: "", provider: "microsoft", relay: through.relay },
      ctl
    );
    expect(own.seen).toEqual([]);
    expect(through.seen.map(asSent)).toEqual(byToken.seen.map(asSent));
    for (const request of through.handed) {
      expect(Object.keys(request.headers).toSorted()).toEqual([
        "accept",
        "prefer",
      ]);
    }
  });

  it("passes a relay refusal on with its code, and never tries it again", async () => {
    let sends = 0;
    const port = outlookCalendarRelayDefinition.create(
      deps(() => Promise.reject(new TypeError("never")))
    );
    const relay = {
      send: () => {
        sends += 1;
        return Promise.reject(new PortError("apps.rate", "Slow down."));
      },
    };
    await expect(
      port.listEvents(
        {
          access: { accessToken: "", provider: "microsoft", relay },
          calendarId: "primary",
          maxResults: 10,
          ...range,
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) => error instanceof PortError && error.code === "apps.rate"
    );
    expect(sends).toBe(1);
  });
});
