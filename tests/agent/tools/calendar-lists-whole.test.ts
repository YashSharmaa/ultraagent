/**
 * nx-figures, OWN217: a count of a calendar's events or of an event's guests stands only where
 * the calendar's own answer proves the list whole, as Gmail's and Outlook mail's do. Google: no
 * next page's token for the events, and for an event's guests no `attendeesOmitted`, guests who may
 * see one another (or their own event) and an address for each. Outlook: no next link for the view;
 * Graph says nothing of an event's guests being all of them, so they are never counted as all.
 * Made-up events through each adapter's own code, with the vendor stood in for at fetch.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { calendarGoogleDefinition } from "@adapters/calendar/google-calendar/definition";
import { outlookCalendarDefinition } from "@adapters/calendar/outlook-calendar/definition";
import { wholeCalendarLists } from "@agent/lib/google-workspace/calendar";
import { countListed, withListedWhole } from "@core/compute/work-out";
import type { CalendarPort } from "@core/ports/calendar";

const ctl = { market: "au", signal: new AbortController().signal };
const range = {
  access: { accessToken: "a" },
  calendarId: "primary",
  timeMin: "2026-12-01T00:00:00Z",
  timeMax: "2026-12-08T00:00:00Z",
  maxResults: 10,
};

/** A calendar vendor's answer to a list, as Google or Graph writes one. */
type ListAnswer =
  | {
      readonly items: readonly object[];
      readonly nextPageToken?: string;
    }
  | {
      readonly value: readonly object[];
      readonly "@odata.nextLink"?: string;
    };

function portOf(
  definition: typeof calendarGoogleDefinition,
  answer: ListAnswer
): CalendarPort {
  return definition.create({
    env: {},
    now: () => 0,
    routeFor: () => ({ model: "none" }),
    fetch: () => Promise.resolve(Response.json(answer)),
  });
}

const guests = [
  { email: "ana@n.example", responseStatus: "accepted", self: true },
  { email: "ben@n.example", responseStatus: "declined" },
  { email: "cy@n.example", responseStatus: "needsAction" },
];
/** What a test changes of Google's event: the fields its own word on the guests rests on. */
interface EventOver {
  readonly attendeesOmitted?: boolean;
  readonly guestsCanSeeOtherGuests?: boolean;
  readonly organizer?: { readonly email: string; readonly self: boolean };
  readonly attendees?: readonly object[];
}

const googleEvent = (id: string, over: EventOver = {}) => ({
  id,
  summary: "Offsite",
  start: { date: "2026-12-04" },
  end: { date: "2026-12-05" },
  attendees: guests,
  ...over,
});

/**
 * The read as our connector door keeps it: the events as shown, parsed back from the JSON the tool
 * hands on, with our own word beside them.
 */
const kept = (events: Awaited<ReturnType<CalendarPort["listEvents"]>>) =>
  JSON.stringify(
    withListedWhole(
      z.json().parse(
        JSON.parse(
          JSON.stringify({
            events: events.map(({ attendeesWhole: _whole, ...event }) => event),
          })
        )
      ),
      wholeCalendarLists(events)
    )
  );

describe("Google Calendar's own answer proves its lists whole (OWN217)", () => {
  it("counts the events and an event's guests where Google gave no next page and left no guest out", async () => {
    const events = await portOf(calendarGoogleDefinition, {
      items: [googleEvent("e1")],
    }).listEvents(range, ctl);
    expect(events.more).toBe(false);
    expect(wholeCalendarLists(events)).toEqual([
      "events",
      "events.0.attendees",
    ]);
    const read = kept(events);
    expect(countListed(read, { path: ["events"] })).toMatchObject({
      worked: true,
      counted: 1,
    });
    expect(
      countListed(read, { path: ["events", "0", "attendees"] })
    ).toMatchObject({ worked: true, counted: 3 });
  });

  it("never counts a page of events, guests Google left out, or guests hidden from them", async () => {
    const events = await portOf(calendarGoogleDefinition, {
      items: [
        googleEvent("e1", { attendeesOmitted: true }),
        googleEvent("e2", { guestsCanSeeOtherGuests: false }),
        googleEvent("e3", {
          attendees: [...guests, { displayName: "Room 4", resource: true }],
        }),
        googleEvent("e4", {
          guestsCanSeeOtherGuests: false,
          organizer: { email: "ana@n.example", self: true },
        }),
      ],
      nextPageToken: "next",
    }).listEvents(range, ctl);
    expect(events.more).toBe(true);
    expect(events.map(({ attendeesWhole }) => attendeesWhole)).toEqual([
      false,
      false,
      false,
      true,
    ]);
    expect(wholeCalendarLists(events)).toEqual(["events.3.attendees"]);
    const read = kept(events);
    expect(countListed(read, { path: ["events"] })).toEqual({
      worked: false,
      why: "list_cut",
    });
    for (const at of ["0", "1", "2"]) {
      expect(countListed(read, { path: ["events", at, "attendees"] })).toEqual({
        worked: false,
        why: "list_cut",
      });
    }
    expect(
      countListed(read, { path: ["events", "3", "attendees"] })
    ).toMatchObject({ worked: true, counted: 3 });
  });
});

describe("a room booked as a guest is no guest to count (OWN239)", () => {
  it("never counts guests beside a room with an address of its own, and counts them without one", async () => {
    const events = await portOf(calendarGoogleDefinition, {
      items: [
        googleEvent("e1", {
          attendees: [
            ...guests,
            {
              email: "c_room4@resource.calendar.google.com",
              displayName: "Room 4",
              resource: true,
            },
          ],
        }),
        googleEvent("e2"),
      ],
    }).listEvents(range, ctl);
    expect(events.map(({ attendeesWhole }) => attendeesWhole)).toEqual([
      false,
      true,
    ]);
    const read = kept(events);
    expect(countListed(read, { path: ["events", "0", "attendees"] })).toEqual({
      worked: false,
      why: "list_cut",
    });
    expect(
      countListed(read, { path: ["events", "1", "attendees"] })
    ).toMatchObject({ worked: true, counted: 3 });
  });
});

describe("Outlook's view is whole on Graph's own word; its guests never are (OWN217)", () => {
  const outlookEvent = {
    id: "o1",
    subject: "Offsite",
    start: { dateTime: "2026-12-04T09:00:00", timeZone: "UTC" },
    end: { dateTime: "2026-12-04T17:00:00", timeZone: "UTC" },
    attendees: [
      { emailAddress: { address: "ana@n.example" } },
      { emailAddress: { address: "ben@n.example" } },
    ],
  };

  it("counts the view's events where Graph gave no next link", async () => {
    const events = await portOf(outlookCalendarDefinition, {
      value: [outlookEvent],
    }).listEvents(range, ctl);
    expect(events.more).toBe(false);
    expect(wholeCalendarLists(events)).toEqual(["events"]);
    expect(
      countListed(kept(events), { path: ["events", "0", "attendees"] })
    ).toEqual({ worked: false, why: "list_cut" });
  });

  it("never counts a view Graph says goes on", async () => {
    const events = await portOf(outlookCalendarDefinition, {
      value: [outlookEvent],
      "@odata.nextLink":
        "https://graph.microsoft.com/v1.0/me/calendarView?$skip=10",
    }).listEvents(range, ctl);
    expect(events.more).toBe(true);
    expect(wholeCalendarLists(events)).toEqual([]);
  });
});
