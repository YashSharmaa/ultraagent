/**
 * The day of a flight, in code with no model (decisions TR4 to TR7): a status page read for this
 * flight alone, a delay said once and again only when it moves, a card of other flights for a long
 * delay or a cancellation, a connection at risk, check-in once a journey, and a leave-by time that
 * is always "about".
 */
import { describe, expect, it } from "vitest";
import { airportOf } from "../airports";
import { checkInDue, journeyStarts } from "../checkin";
import { itineraryOf, readTripKey, tripKey } from "../itinerary";
import { judgeStatus } from "../judge";
import { leaveByFor } from "../leave-by";
import { tripStateSchema } from "../model";
import type { TripLeg } from "../model";
import { readStatusPage } from "../status";
import { departsAt } from "../time";
import { legListed, newsLines } from "../words";

const sydney = "Australia/Sydney";
const outbound: TripLeg = {
  carrier: "QF",
  number: "401",
  from: "SYD",
  to: "MEL",
  departs: "2026-11-12T09:15",
  arrives: "2026-11-12T10:45",
};
const connection: TripLeg = {
  carrier: "SQ",
  number: "238",
  from: "MEL",
  to: "SIN",
  departs: "2026-11-12T11:50",
  arrives: "2026-11-12T17:05",
};
const back: TripLeg = {
  carrier: "QF",
  number: "432",
  from: "MEL",
  to: "SYD",
  departs: "2026-11-15T18:00",
  arrives: "2026-11-15T19:25",
};

const page = (state: string, extra = "") =>
  [
    "Flight status",
    "QF 401 Sydney to Melbourne",
    "Thursday 12 November",
    `Status: ${state}`,
    "Scheduled departure 09:15",
    extra,
    "Terminal 3",
  ].join("\n");

describe("a status page, read for one flight (TR5)", () => {
  it("reads a delay from its labelled times, with its gate and terminal", () => {
    expect(
      readStatusPage({
        text: page("Delayed", "Estimated departure 11:25\nGate 9"),
        leg: outbound,
      })
    ).toEqual({
      outcome: "read",
      state: "delayed",
      departs: "11:25",
      delayMinutes: 130,
      gate: "9",
      terminal: "3",
    });
  });

  it("reads a delay as written, and on time as on time", () => {
    const written = readStatusPage({
      text: page("Delayed 2h 10m"),
      leg: outbound,
    });
    expect(written).toMatchObject({ state: "delayed", delayMinutes: 130 });
    expect(
      readStatusPage({ text: page("On time"), leg: outbound })
    ).toMatchObject({
      state: "on_time",
      delayMinutes: undefined,
    });
  });

  it("reads a board around this flight only, and never a page that does not name it", () => {
    const board = [
      "Departures",
      "QF400 Melbourne 08:30 Departed",
      "QF401 Melbourne 09:15 Cancelled",
      "VA812 Melbourne 09:40 Delayed 3h",
    ].join("\n");
    expect(readStatusPage({ text: board, leg: outbound })).toMatchObject({
      outcome: "read",
      state: "cancelled",
    });
    expect(
      readStatusPage({
        text: "Flight status\nSearch by flight number",
        leg: outbound,
      })
    ).toEqual({
      outcome: "unreadable",
      reason: "no_flight",
    });
    expect(
      readStatusPage({ text: "QF401\nSydney to Melbourne", leg: outbound })
    ).toEqual({
      outcome: "unreadable",
      reason: "no_state",
    });
  });
});

const read = (
  delayMinutes: number | undefined,
  state: "delayed" | "on_time" | "cancelled" = "delayed"
) => ({ outcome: "read", state, delayMinutes, departs: undefined }) as const;

describe("what a read is worth saying (TR5, TR6)", () => {
  it("says a delay once, again only when it moves, and brings the card at two hours", () => {
    const first = judgeStatus({
      legs: [outbound],
      index: 0,
      read: read(40),
      told: undefined,
      site: "qantas.com",
      now: 0,
      zone: sydney,
    });
    expect(first?.news).toEqual([
      { kind: "delayed", delayMinutes: 40, departs: undefined },
    ]);
    expect(first?.card).toBe(false);
    const same = judgeStatus({
      legs: [outbound],
      index: 0,
      read: read(45),
      told: first?.told,
      site: "qantas.com",
      now: 0,
      zone: sydney,
    });
    expect(same?.news).toEqual([]);
    const long = judgeStatus({
      legs: [outbound],
      index: 0,
      read: read(130),
      told: same?.told,
      site: "qantas.com",
      now: 0,
      zone: sydney,
    });
    expect(long?.news.map(({ kind }) => kind)).toEqual(["delayed"]);
    expect(long?.card).toBe(true);
    const again = judgeStatus({
      legs: [outbound],
      index: 0,
      read: read(135),
      told: long?.told,
      site: "qantas.com",
      now: 0,
      zone: sydney,
    });
    expect(again?.card).toBe(false);
    const cancelled = judgeStatus({
      legs: [outbound],
      index: 0,
      read: read(undefined, "cancelled"),
      told: again?.told,
      site: "qantas.com",
      now: 0,
      zone: sydney,
    });
    expect(cancelled?.news).toEqual([{ kind: "cancelled" }]);
    // The card went with the delay: one card a leg.
    expect(cancelled?.card).toBe(false);
  });

  it("says when a connection is at risk, and when a delay has gone", () => {
    const late = judgeStatus({
      legs: [outbound, connection],
      index: 0,
      read: read(40),
      told: undefined,
      site: "qantas.com",
      now: 0,
      zone: sydney,
    });
    expect(late?.news).toContainEqual({
      kind: "connection",
      next: 1,
      minutes: 25,
    });
    const lines = newsLines({
      legs: [outbound, connection],
      index: 0,
      news: late?.news ?? [],
      status: {
        state: "delayed",
        delayMinutes: 40,
        readAt: Date.parse("2026-11-11T21:02:00Z"),
        site: "qantas.com",
      },
      zone: sydney,
    });
    expect(lines).toEqual([
      "QF401 to Melbourne is delayed 40 min, per qantas.com at 8:02 am.",
      "Your Singapore connection (SQ238 at 11:50 am) is at risk.",
    ]);
    const onTime = judgeStatus({
      legs: [outbound],
      index: 0,
      read: read(undefined, "on_time"),
      told: late?.told,
      site: "qantas.com",
      now: 0,
      zone: sydney,
    });
    expect(onTime?.news.map(({ kind }) => kind)).toEqual(["back_on_time"]);
  });
});

describe("check-in and leaving (TR4, TR7)", () => {
  it("says check-in once a journey, from a day before, and never for a connection", () => {
    expect(journeyStarts([outbound, connection, back], sydney)).toEqual([0, 2]);
    const leaves = departsAt(outbound, sydney) ?? 0;
    const hour = 60 * 60_000;
    expect(
      checkInDue({
        legs: [outbound, back],
        said: [],
        now: leaves - 25 * hour,
        zone: sydney,
      })
    ).toBeUndefined();
    expect(
      checkInDue({
        legs: [outbound, back],
        said: [],
        now: leaves - 23 * hour,
        zone: sydney,
      })
    ).toBe(0);
    expect(
      checkInDue({
        legs: [outbound, back],
        said: [0],
        now: leaves - 23 * hour,
        zone: sydney,
      })
    ).toBeUndefined();
    expect(
      checkInDue({
        legs: [outbound],
        said: [],
        now: leaves - 30 * 60_000,
        zone: sydney,
      })
    ).toBeUndefined();
  });

  it("works out a leave-by time from a fresh point, always rounded down", () => {
    const airport = airportOf("SYD");
    if (!airport) throw new Error("SYD is known");
    const leaves = departsAt(outbound, sydney) ?? 0;
    const now = leaves - 3 * 60 * 60_000;
    // About 18 km north of the airport.
    const point = {
      latitude: -33.78,
      longitude: 151.17,
      at: now - 60_000,
      until: now + 60 * 60_000,
    };
    const leaveBy = leaveByFor({
      point,
      airport,
      departsAt: leaves,
      abroad: false,
      now,
    });
    expect(leaveBy).toBeDefined();
    expect(leaveBy?.leaveAt).toBe(leaves - (90 + 55) * 60_000);
    expect(leaveBy?.late).toBe(false);
    expect(
      leaveByFor({
        point: { ...point, at: now - 20 * 60_000 },
        airport,
        departsAt: leaves,
        abroad: false,
        now,
      })
    ).toBeUndefined();
  });
});

describe("the pinned itinerary (TR3, TR9)", () => {
  const trip = {
    id: "0f6c7a2e-55aa-4a0e-9a59-7b3c2e1d4f00",
    title: "Trip to Melbourne",
    reference: "QX7K2P",
    airline: "Qantas",
    legs: [outbound, back],
    status: "active" as const,
    everyMinutes: 15,
    state: tripStateSchema.parse({
      status: {
        "0": {
          state: "delayed",
          delayMinutes: 40,
          departs: "09:55",
          readAt: Date.parse("2026-11-11T21:02:00Z"),
          site: "qantas.com",
        },
      },
    }),
  };
  const morning = Date.parse("2026-11-11T20:00:00Z");

  it("says the next flight and how it stands first, and its booking only in their own chat", () => {
    const own = itineraryOf({
      trip,
      handle: 4,
      now: morning,
      zone: sydney,
      expenses: { count: 2, totals: "A$61.50" },
    });
    expect(own.firstLine).toBe(
      "Trip to Melbourne: QF401 Thu 9:15 am, delayed 40 min"
    );
    expect(own.text).toContain("Booking QX7K2P · Qantas");
    expect(own.text).toContain(
      "Delayed 40 min, leaves 9:55 am (qantas.com, 8:02 am)"
    );
    expect(own.text).toContain("Expenses: 2 receipts, A$61.50");
    expect(own.buttons?.[0]?.map(({ value }) => value)).toEqual([
      tripKey(trip.id, "expenses"),
      "e:4:c",
    ]);
    const room = itineraryOf({
      trip,
      now: morning,
      zone: sydney,
      group: { held: false, owner: "Asha" },
    });
    expect(room.text).not.toContain("QX7K2P");
    expect(room.text).not.toContain("Expenses");
    // The owner's own Leave-by is from where they are: never in a room (cold audit 68).
    const roomWithLeave = itineraryOf({
      trip,
      now: morning,
      zone: sydney,
      leaveBy: { leaveAt: morning + 3_600_000, zone: sydney },
      group: { held: false, owner: "Asha" },
    });
    expect(roomWithLeave.text).not.toContain("Leave by");
    const held = itineraryOf({
      trip,
      now: morning,
      zone: sydney,
      group: { held: true, owner: "Asha" },
    });
    expect(held.text).not.toContain("QF401");
    expect(held.text).toContain("Asha can put them back");
  });

  it("does not count a later read with nothing new as news", () => {
    const later = {
      ...trip,
      state: tripStateSchema.parse({
        status: {
          "0": {
            ...trip.state.status["0"],
            readAt: Date.parse("2026-11-11T21:17:00Z"),
          },
        },
      }),
    };
    expect(
      itineraryOf({ trip: later, now: morning, zone: sydney }).content
    ).toBe(itineraryOf({ trip, now: morning, zone: sydney }).content);
  });

  it("carries its own button keys", () => {
    expect(readTripKey(tripKey(trip.id, "faster"))).toEqual({
      id: "0f6c7a2e",
      action: "faster",
    });
    expect(readTripKey("j:0f6c7a2e:z")).toBeUndefined();
  });
});

describe("a trip's flights, as their list gives them (XJ10)", () => {
  it("says the terminal and when it lands, where the ticket gave them", () => {
    const leg: TripLeg = {
      carrier: "BA",
      number: "1386",
      from: "LHR",
      to: "MAN",
      departs: "2026-11-12T10:15",
      arrives: "2026-11-12T11:20",
      terminal: "T5",
    };
    expect(legListed(leg)).toMatch(
      /^BA1386 Thu 12 Nov 10:15 am, .*\(LHR\) to .*\(MAN\), from T5, landing 11:20 am$/u
    );
    // Overnight, the day it lands too; with neither, just the flight.
    expect(legListed({ ...leg, arrives: "2026-11-13T06:05" })).toMatch(
      /, landing Fri 13 Nov, 6:05 am$/u
    );
    expect(
      legListed({ ...leg, arrives: undefined, terminal: undefined })
    ).toMatch(/\(MAN\)$/u);
  });
});
