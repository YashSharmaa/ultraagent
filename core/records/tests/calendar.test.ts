import { describe, expect, it } from "vitest";
import type { CalendarEvent } from "../../ports/calendar";
import { taskCopySchema } from "../../control-plane/types";
import { dayOnTheirClock, rosterLine } from "../lines";
import { meetingRowOf } from "../normalize";
import { rosterOf } from "../roster";

const own = "pat@ourco.example";
const day = 86_400_000;
const lastQuarter = {
  label: "last quarter",
  from: Date.UTC(2026, 3, 1),
  until: Date.UTC(2026, 5, 30, 23, 59),
};
const thisQuarter = {
  label: "this quarter",
  from: Date.UTC(2026, 6, 1),
  until: Date.UTC(2026, 8, 30, 23, 59),
};

function event(
  id: string,
  at: number,
  attendees: readonly string[],
  extra: Partial<CalendarEvent> = {}
): CalendarEvent {
  return {
    id,
    summary: "",
    start: new Date(at).toISOString(),
    end: new Date(at + 3_600_000).toISOString(),
    location: undefined,
    description: undefined,
    attendees: [own, ...attendees],
    organizer: own,
    status: "confirmed",
    ...extra,
  };
}

function calendar() {
  const events: CalendarEvent[] = [];
  // A customer met 7 times last quarter and once this quarter: the one neglected.
  for (let at = 0; at < 7; at += 1) {
    events.push(
      event(`fall-${String(at)}`, lastQuarter.from + at * 10 * day, [
        "ops@fallow-foods.example",
      ])
    );
  }
  events.push(
    event("fall-late", thisQuarter.from + 5 * day, ["ops@fallow-foods.example"])
  );
  // A weekly series with another, each occurrence its own meeting held, twice for two attendees.
  for (let at = 0; at < 6; at += 1) {
    events.push(
      event(
        `series_${String(at)}`,
        thisQuarter.from + at * 7 * day,
        ["a@steady-co.example", "b@steady-co.example"],
        { recurring: true }
      )
    );
  }
  // What was never held with them: cancelled, declined and all-day entries.
  events.push(
    event("gone", thisQuarter.from + 2 * day, ["ops@fallow-foods.example"], {
      status: "cancelled",
    })
  );
  events.push(
    event("no", thisQuarter.from + 3 * day, ["ops@fallow-foods.example"], {
      selfResponse: "declined",
    })
  );
  events.push({
    ...event("offsite", thisQuarter.from, ["ops@fallow-foods.example"]),
    start: "2026-07-10",
    end: "2026-07-11",
  });
  // Their own colleagues only.
  events.push(event("team", thisQuarter.from + day, ["mate@ourco.example"]));
  return events;
}

describe("who they meet and how often, counted per company and per quarter (OWN2)", () => {
  it("counts each meeting held per domain in each window, and finds the customer that fell from 7 to 1", () => {
    const meetings = calendar().flatMap((each) => meetingRowOf(each) ?? []);
    const roster = rosterOf({
      meetings,
      own: [own],
      // Their own domain, as their account's own sign-in proves it (OWN98).
      ownDomains: ["ourco.example"],
      liveFrom: undefined,
      group: "domain",
      windows: [lastQuarter, thisQuarter],
    });
    const fallow = roster.rows.find(
      ({ key }) => key === "fallow-foods.example"
    );
    expect(fallow?.windows.map(({ meetings: count }) => count)).toEqual([7, 1]);
    const steady = roster.rows.find(({ key }) => key === "steady-co.example");
    expect(steady?.meetings).toBe(6);
    expect(steady?.windows.map(({ meetings: count }) => count)).toEqual([0, 6]);
    expect(roster.leftOut).toMatchObject({
      cancelled: 1,
      declined: 1,
      all_day: 1,
    });
    expect(roster.rows.some(({ key }) => key === "ourco.example")).toBe(false);
    expect(roster.totals.meetings).toBe(15);
  });

  it("counts a meeting someone else organised with only them invited, as Outlook lists it (the step's cold check)", () => {
    const theirs: CalendarEvent = {
      ...event("by-them", thisQuarter.from + 9 * day, []),
      attendees: [own],
      organizer: "lead@bayside-clinic.example",
      organizerIsSelf: false,
    };
    const roster = rosterOf({
      meetings: [meetingRowOf(theirs)].flatMap((row) => row ?? []),
      own: [own],
      // Their own domain, as their account's own sign-in proves it (OWN98).
      ownDomains: ["ourco.example"],
      liveFrom: undefined,
      group: "domain",
    });
    expect(
      roster.rows.find(({ key }) => key === "bayside-clinic.example")?.meetings
    ).toBe(1);
  });
});

// The held-out check (H02): a meeting row kept no end, place or video link, and every address on
// their own domain was left out, so time in meetings, time with their own team and meetings in a
// place against on video could not be counted by code (OWN59).
const onTheirClock = (at: number) => dayOnTheirClock(at, "UTC", "au");

describe("how long they meet, where, and with their own team (OWN59)", () => {
  const copy = taskCopySchema.parse({});
  const hour = 3_600_000;
  const at = thisQuarter.from + 3 * 86_400_000;
  const events: CalendarEvent[] = [
    event("call", at, ["ops@fallow-foods.example"], {
      videoLink: "https://meet.example/abc",
    }),
    {
      ...event("visit", at + 86_400_000, ["ops@fallow-foods.example"], {
        location: "Their office, level 3",
      }),
      end: new Date(at + 86_400_000 + 2.5 * hour).toISOString(),
    },
    event("standup", at, ["mate@ourco.example"]),
    {
      ...event("planning", at + 2 * 86_400_000, [
        "mate@ourco.example",
        "lead@ourco.example",
      ]),
      end: new Date(at + 2 * 86_400_000 + 0.5 * hour).toISOString(),
    },
  ];
  const meetings = events.flatMap((each) => meetingRowOf(each) ?? []);

  it("keeps a meeting's minutes and its form, and none of its place's words", () => {
    const visit = meetings.find(({ id }) => id === "visit");
    expect(visit).toMatchObject({ minutes: 150, mode: "place" });
    expect(meetings.find(({ id }) => id === "call")).toMatchObject({
      minutes: 60,
      mode: "video",
    });
    expect(meetings.find(({ id }) => id === "standup")?.mode).toBe("none");
    expect(JSON.stringify(meetings)).not.toContain("level 3");
  });

  it("counts their own team's meetings in a row of its own, and says hours and forms per window", () => {
    const roster = rosterOf({
      meetings,
      own: [own],
      // Their own domain, as their account's own sign-in proves it (OWN98).
      ownDomains: ["ourco.example"],
      liveFrom: undefined,
      group: "domain",
      windows: [thisQuarter],
    });
    const fallow = roster.rows.find(
      ({ key }) => key === "fallow-foods.example"
    );
    expect(fallow).toMatchObject({ minutes: 210, video: 1, place: 1 });
    const team = roster.rows.find(({ internal }) => internal === true);
    expect(team).toMatchObject({ meetings: 2, minutes: 90 });
    // Their own team is no company they deal with: it is counted apart, last, and as no one.
    expect(roster.rows.at(-1)?.internal).toBe(true);
    expect(roster.rows.some(({ key }) => key === "ourco.example")).toBe(false);
    expect(roster.people).toBe(1);
    if (fallow === undefined || team === undefined) throw new Error("no rows");
    const said = (row: typeof fallow) =>
      rosterLine({
        row,
        words: copy.recordsRow,
        name: undefined,
        day: onTheirClock,
        windows: [thisQuarter],
        liveFrom: undefined,
      });
    expect(said(fallow)).toBe(
      "fallow-foods.example: 2 meetings (3.5 hours; 1 with a video link; 1 at a place set on the invite) from 1 July 2026 to 30 September 2026."
    );
    expect(said(team)).toBe(
      "Your own team at ourco.example: 2 meetings (1.5 hours) from 1 July 2026 to 30 September 2026."
    );
  });
});
