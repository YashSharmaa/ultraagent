import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { calendarGoogleDefinition } from "./definition";

const event = {
  id: "e1",
  summary: "Dentist",
  start: { dateTime: "2026-12-01T10:00:00-05:00" },
  end: { dateTime: "2026-12-01T11:00:00-05:00" },
};

describeAdapterContract("google-calendar", {
  definition: calendarGoogleDefinition,
  env: {
    GOOGLE_OAUTH_CLIENT_ID: "contract-client",
    GOOGLE_OAUTH_CLIENT_SECRET: "contract-secret",
  },
  expectedHost: "www.googleapis.com",
  market: "us",
  respond: (request) =>
    new URL(request.url).pathname.endsWith("/freeBusy")
      ? Response.json({ calendars: { primary: { busy: [] } } })
      : Response.json({ items: [event] }),
  exercise: async (port, ctl) => {
    const access = { accessToken: "ya29.contract" };
    await port.listEvents(
      {
        access,
        calendarId: "primary",
        timeMin: "2026-12-01T00:00:00Z",
        timeMax: "2026-12-02T00:00:00Z",
        maxResults: 10,
      },
      ctl
    );
    await port.freeBusy(
      {
        access,
        calendars: ["primary"],
        timeMin: "2026-12-01T00:00:00Z",
        timeMax: "2026-12-02T00:00:00Z",
        timeZone: "UTC",
      },
      ctl
    );
  },
});

describe("google-calendar", () => {
  // RLY59: a whole event carries far more than the port maps, and a listing had no bound but the
  // read cap. It asks for the mapped fields alone and for at most 100 guests an event.
  it("lists only the fields it maps, with a bound on each event's guests", async () => {
    const asked: URL[] = [];
    const port = calendarGoogleDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) => {
        asked.push(new URL(new Request(input, init).url));
        return Promise.resolve(
          Response.json({
            items: [{ ...event, attendeesOmitted: true }],
          })
        );
      },
    });
    const listed = await port.listEvents(
      {
        access: { accessToken: "ya29.list" },
        calendarId: "primary",
        timeMin: "2026-12-01T00:00:00Z",
        timeMax: "2026-12-02T00:00:00Z",
        maxResults: 250,
      },
      { market: "us", signal: new AbortController().signal }
    );
    expect(asked[0]?.searchParams.get("maxAttendees")).toBe("100");
    const fields = asked[0]?.searchParams.get("fields") ?? "";
    expect(fields).toMatch(/^nextPageToken,items\(id,summary,start,end,/u);
    for (const read of [
      "attendees(email,self,responseStatus,resource)",
      "attendeesOmitted",
      "guestsCanSeeOtherGuests",
      "htmlLink",
      "conferenceData(entryPoints(entryPointType,uri))",
    ]) {
      expect(fields).toContain(read);
    }
    // Guests Google left out past the bound are said as not whole.
    expect(listed[0]?.attendeesWhole).toBe(false);
  });

  it("makes one event for one approved call, and a delete of what is gone is done", async () => {
    const calls: { method: string; url: string }[] = [];
    let created = false;
    const port = calendarGoogleDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) => {
        const request = new Request(input, init);
        calls.push({ method: request.method, url: request.url });
        if (request.method === "POST") {
          if (created)
            return Promise.resolve(new Response(null, { status: 409 }));
          created = true;
        }
        if (request.method === "DELETE") {
          return Promise.resolve(new Response(null, { status: 410 }));
        }
        return Promise.resolve(Response.json(event));
      },
    });
    const ctl = { market: "us", signal: new AbortController().signal };
    const request = {
      access: { accessToken: "a" },
      calendarId: "primary",
      event: {
        summary: "Dentist",
        start: "2026-12-01T10:00:00-05:00",
        end: "2026-12-01T11:00:00-05:00",
        attendees: [],
      },
      idempotencyId: "0a1b2c3d4e5f",
    };
    await port.createEvent(request, ctl);
    const again = await port.createEvent(request, ctl);
    expect(again.id).toBe("e1");
    expect(calls.at(-1)?.url).toContain("/events/0a1b2c3d4e5f");
    await expect(
      port.deleteEvent(
        { access: request.access, calendarId: "primary", eventId: "e1" },
        ctl
      )
    ).resolves.toBeUndefined();
  });
});

// Acceptance scenario 17: a made event is answered with a link to open it, which needs
// `htmlLink`; before this, it was never read and there was no link to give.
describe("google-calendar's link to the event itself (SXS2-C2-6)", () => {
  it("hands on the event's own Google Calendar page, and never a link of any other kind", async () => {
    const page =
      "https://www.google.com/calendar/event?eid=ZTEgbWVAYWNtZS5leGFtcGxl";
    const items = [
      { ...event, id: "hold", htmlLink: page },
      {
        ...event,
        id: "elsewhere",
        htmlLink: "https://evil.example/calendar/x",
      },
      { ...event, id: "plain", htmlLink: page.replace("https:", "http:") },
      { ...event, id: "none" },
    ];
    const port = calendarGoogleDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) =>
        Promise.resolve(
          new Request(input, init).method === "POST"
            ? Response.json(items[0])
            : Response.json({ items })
        ),
    });
    const ctl = { market: "us", signal: new AbortController().signal };
    const read = await port.listEvents(
      {
        access: { accessToken: "a" },
        calendarId: "primary",
        timeMin: "2026-12-01T00:00:00Z",
        timeMax: "2026-12-02T00:00:00Z",
        maxResults: 10,
      },
      ctl
    );
    expect(read.map((each) => each.link)).toEqual([
      page,
      undefined,
      undefined,
      undefined,
    ]);
    const made = await port.createEvent(
      {
        access: { accessToken: "a" },
        calendarId: "primary",
        event: {
          summary: "Prep for Series A call",
          start: "2026-11-27T15:00:00+05:30",
          end: "2026-11-27T16:00:00+05:30",
          attendees: [],
        },
        idempotencyId: "0a1b2c3d4e5f",
      },
      ctl
    );
    expect(made.link).toBe(page);
  });
});

describe("google-calendar's fields for a follow-up (EQ41)", () => {
  it("reads their own answer, who made it, a series, its kind, a private mark and the event's zone", async () => {
    const items = [
      {
        ...event,
        id: "launch",
        summary: "Launch event",
        start: {
          dateTime: "2026-12-01T19:00:00+05:30",
          timeZone: "Asia/Kolkata",
        },
        end: { dateTime: "2026-12-01T21:30:00+05:30" },
        organizer: { email: "me@acme.example", self: true },
        attendees: [
          { email: "me@acme.example", self: true, responseStatus: "accepted" },
          { email: "guest@else.example", responseStatus: "needsAction" },
        ],
      },
      {
        ...event,
        id: "standup",
        recurringEventId: "standup-series",
        organizer: { email: "boss@acme.example" },
        attendees: [
          {
            email: "me@acme.example",
            self: true,
            responseStatus: "needsAction",
          },
        ],
      },
      { ...event, id: "focus", eventType: "focusTime" },
      { ...event, id: "away", eventType: "outOfOffice" },
      { ...event, id: "booked", eventType: "fromGmail" },
      { ...event, id: "hidden", visibility: "private" },
      { ...event, id: "secret", visibility: "confidential" },
      {
        ...event,
        id: "declined",
        attendees: [
          { email: "me@acme.example", self: true, responseStatus: "declined" },
        ],
      },
    ];
    const port = calendarGoogleDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: () => Promise.resolve(Response.json({ items })),
    });
    const read = await port.listEvents(
      {
        access: { accessToken: "a" },
        calendarId: "primary",
        timeMin: "2026-12-01T00:00:00Z",
        timeMax: "2026-12-02T00:00:00Z",
        maxResults: 50,
      },
      { market: "us", signal: new AbortController().signal }
    );
    const byId = new Map(read.map((each) => [each.id, each]));
    expect(byId.get("launch")).toMatchObject({
      selfResponse: "accepted",
      organizerIsSelf: true,
      recurring: false,
      isPrivate: false,
      timeZone: "Asia/Kolkata",
    });
    expect(byId.get("standup")).toMatchObject({
      selfResponse: "unanswered",
      recurring: true,
    });
    expect(byId.get("focus")?.kind).toBe("focus");
    expect(byId.get("away")?.kind).toBe("out_of_office");
    expect(byId.get("booked")?.kind).toBe("from_mail");
    expect(byId.get("hidden")?.isPrivate).toBe(true);
    expect(byId.get("secret")?.isPrivate).toBe(true);
    expect(byId.get("declined")?.selfResponse).toBe("declined");
    // An event they made alone says nothing of an answer, and that is not a "no".
    expect(byId.get("focus")?.selfResponse).toBeUndefined();
  });
});

describe("google-calendar's invite on a change (cold audit 74)", () => {
  it("adds the new guests to those already on it, and takes nobody off", async () => {
    const patched: unknown[] = [];
    const port = calendarGoogleDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (request.method === "PATCH") patched.push(await request.json());
        return Response.json({
          ...event,
          attendees: [
            { email: "ana@acme.example", responseStatus: "accepted" },
            { email: "Ben@Acme.example", responseStatus: "needsAction" },
          ],
        });
      },
    });
    await port.updateEvent(
      {
        access: { accessToken: "a" },
        calendarId: "primary",
        eventId: "e1",
        changes: { attendees: ["ben@acme.example", "cara@else.example"] },
      },
      { market: "us", signal: new AbortController().signal }
    );
    expect(patched).toEqual([
      {
        attendees: [
          { email: "ana@acme.example", responseStatus: "accepted" },
          { email: "Ben@Acme.example", responseStatus: "needsAction" },
          { email: "cara@else.example" },
        ],
      },
    ]);
  });
});
