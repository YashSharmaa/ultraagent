/**
 * The booking lifecycle's pure parts (decisions BKR2, BKR3, BKR7, BKR8): which booking "move it
 * to 8" and "cancel my table" mean, what a change asks for, the reminder before a booking, the
 * readers a proof stands on, the order of routes, and a call that proves a booking only by what
 * the place said.
 */
import { describe, expect, it } from "vitest";
import type { BookingPartnerPort } from "../../ports/booking-partner";
import type { CallsPort } from "../../ports/calls";
import type { Ctl } from "../../ports/common";
import { localInstant } from "../../monitors/chase";
import { BookingDesk, wireKey } from "../desk";
import { changeAsked, findBooking, timeNamed } from "../find";
import { MemoryBookingLedger } from "../ledger";
import type { BookingRecord } from "../model";
import { proofOfCall, proofOfPage } from "../proof";
import { datesIn, partiesIn, timesIn } from "../reading";
import { receiptFor } from "../receipts";
import { planReminders } from "../reminders";
import { routesFor } from "../routes";
import { profileById } from "../sites/profiles";

const now = Date.parse("2026-11-14T10:00:00Z"); // a Saturday
const zone = "America/New_York";

function record(
  over: Partial<BookingRecord> & Pick<BookingRecord, "id">
): BookingRecord {
  return {
    ownerRef: "p1",
    vertical: "table",
    venue: { name: "Lupa Osteria", timeZone: zone },
    at: "2026-11-20T19:00",
    partySize: 2,
    status: "confirmed",
    route: "site",
    via: "opentable",
    confirmationCode: "104201",
    policy: {},
    howToChange: { route: "site", changeInPlace: true },
    receipts: [],
    history: [],
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

describe("which booking they mean", () => {
  const dinner = record({ id: "a" });
  const lunch = record({
    id: "b",
    venue: { name: "Via Carota", timeZone: zone },
    at: "2026-11-21T12:30",
    confirmationCode: "104202",
  });
  const flight = record({
    id: "c",
    vertical: "flight",
    venue: { name: "Delta 404", timeZone: zone },
    at: "2026-11-22T08:00",
  });
  const past = record({ id: "d", at: "2026-11-10T19:00" });
  const gone = record({ id: "e", status: "cancelled", at: "2026-11-25T19:00" });
  const all = [dinner, lunch, flight, past, gone];
  const find = (
    words: string,
    intent: "change" | "cancel" = "cancel",
    recentId?: string
  ) => findBooking({ ownerRef: "p1", words, intent, now, recentId }, all);

  it("'cancel my table' with two tables ahead asks which, by name, day and time", () => {
    const found = find("cancel my table");
    if (found.kind !== "ask")
      throw new Error(`expected a question, got ${found.kind}`);
    expect(found.lines).toEqual([
      "Lupa Osteria, Fri 20 Nov, 7:00 pm, 2 people",
      "Via Carota, Sat 21 Nov, 12:30 pm, 2 people",
    ]);
  });

  it("a place's name, a day or a code settles it; a past or cancelled booking never counts", () => {
    expect(find("cancel lupa")).toMatchObject({
      kind: "one",
      record: { id: "a" },
    });
    expect(find("cancel saturday's lunch")).toMatchObject({
      kind: "one",
      record: { id: "b" },
    });
    expect(find("cancel 104202 please")).toMatchObject({
      kind: "one",
      record: { id: "b" },
    });
    expect(find("cancel my flight")).toMatchObject({
      kind: "one",
      record: { id: "c" },
    });
    expect(find("cancel my hotel")).toEqual({ kind: "none" });
    expect(
      findBooking(
        { ownerRef: "p1", words: "cancel my table", intent: "cancel", now },
        [past, gone, dinner]
      )
    ).toMatchObject({ kind: "one", record: { id: "a" } });
    expect(
      findBooking(
        { ownerRef: "p2", words: "cancel my table", intent: "cancel", now },
        all
      )
    ).toEqual({ kind: "none" });
  });

  it("'move it to 8' takes the booking the conversation was about, and 8 is 8 pm for a dinner", () => {
    const found = find("move it to 8", "change", "a");
    expect(found).toMatchObject({ kind: "one", record: { id: "a" } });
    expect(changeAsked("move it to 8", dinner, now)).toEqual({
      at: "2026-11-20T20:00",
      partySize: undefined,
    });
    // The new day is the new value, not a clue to which booking.
    expect(find("move dinner to saturday", "change")).toMatchObject({
      kind: "one",
      record: { id: "a" },
    });
    expect(changeAsked("move dinner to saturday", dinner, now)).toEqual({
      at: "2026-11-21T19:00",
      partySize: undefined,
    });
  });

  it("reads the times, parties and shifts a change names", () => {
    expect(timeNamed("to 8", "12:30")).toBe("08:00");
    expect(timeNamed("to 8", "19:00")).toBe("20:00");
    expect(timeNamed("at 8:30pm", "12:00")).toBe("20:30");
    expect(timeNamed("to 20:15", "19:00")).toBe("20:15");
    expect(timeNamed("half 7", "19:00")).toBe("19:30");
    expect(timeNamed("make it 8", "19:00")).toBe("20:00");
    expect(timeNamed("for 4 people", "19:00")).toBeUndefined();
    expect(changeAsked("make it 4 people", dinner, now)).toEqual({
      at: undefined,
      partySize: 4,
    });
    expect(changeAsked("push it an hour later", dinner, now)).toEqual({
      at: "2026-11-20T20:00",
    });
    expect(changeAsked("half an hour earlier", dinner, now)).toEqual({
      at: "2026-11-20T18:30",
    });
    expect(changeAsked("move it", dinner, now)).toBeUndefined();
  });
});

describe("the reminder before it", () => {
  it("goes three hours before a dinner, and the cancel-by one only where missing it costs money", () => {
    const plain = planReminders(record({ id: "a" }), now);
    expect(plain.map((one) => one.kind)).toEqual(["before"]);
    expect(plain[0]?.dueAt).toBe(
      (localInstant("2026-11-20T19:00", zone) ?? 0) - 3 * 3_600_000
    );
    expect(plain[0]?.lines[0]).toBe(
      "Reminder: Lupa Osteria, Fri 20 Nov, 7:00 pm, 2 people."
    );
    const costly = planReminders(
      record({
        id: "a",
        policy: {
          noShowFee: { amountMinor: 2500, currency: "USD" },
          cancelBy: "2026-11-19T19:00:00-05:00",
        },
      }),
      now
    );
    expect(costly.map((one) => one.kind)).toEqual(["cancel_by", "before"]);
  });

  it("never in their night: a 9 am breakfast is reminded the evening before", () => {
    const [breakfast] = planReminders(
      record({ id: "a", at: "2026-11-20T09:00" }),
      now
    );
    expect(breakfast?.dueAt).toBe(localInstant("2026-11-19T19:00", zone));
  });

  it("none for an unclear, cancelled or imminent booking", () => {
    expect(planReminders(record({ id: "a", status: "unclear" }), now)).toEqual(
      []
    );
    expect(
      planReminders(record({ id: "a", status: "cancelled" }), now)
    ).toEqual([]);
    const soon = Date.parse("2026-11-20T23:40:00Z");
    expect(planReminders(record({ id: "a" }), soon)).toEqual([]);
  });
});

describe("the receipt's cancel-by line", () => {
  it("prints an instant on the venue's clock (cold audit 98)", () => {
    const lines = receiptFor(
      "booked",
      record({
        id: "a",
        at: "2026-12-04T19:00",
        policy: { cancelBy: "2026-12-04T12:00:00.000Z" },
      }),
      now
    ).lines;
    expect(lines).toContain("Free to cancel until Fri 4 Dec, 7:00 am.");
    const offset = receiptFor(
      "booked",
      record({
        id: "b",
        policy: { cancelBy: "2026-11-19T19:00:00-05:00" },
      }),
      now
    ).lines;
    expect(offset).toContain("Free to cancel until Thu 19 Nov, 7:00 pm.");
  });
});

describe("the readers a proof stands on", () => {
  it("reads times, days and parties as sites and people write them", () => {
    expect([...timesIn("Fri, Nov 20 at 7:30 PM")]).toEqual(["19:30"]);
    expect([...timesIn("20:00 · 2 guests")]).toEqual(["20:00"]);
    expect([...timesIn("08:00 PM")]).toEqual(["20:00"]);
    expect([...datesIn("Friday, 20 November 2026", 2026)]).toEqual([
      "2026-11-20",
    ]);
    expect([...datesIn("Nov 20", 2026)]).toEqual(["2026-11-20"]);
    expect([...partiesIn("party of 2 people")]).toEqual([2]);
    expect([...partiesIn("Table for six")]).toEqual([6]);
  });

  it("a page proves only with the code, the day, the time, the party and the place together", () => {
    const rules = profileById("opentable")?.proof;
    if (!rules) throw new Error("no profile");
    const ask = {
      at: "2026-11-20T19:30",
      partySize: 2,
      venueName: "Lupa Osteria",
    };
    const page =
      "Reservation confirmed. Confirmation # 104201\nLupa Osteria, Friday, 20 November 2026 at 7:30 PM, party of 2 people.";
    expect(proofOfPage(ask, page, rules)).toEqual({
      kind: "proved",
      code: "104201",
    });
    expect(
      proofOfPage(ask, page.replace("7:30 PM", "8:00 PM"), rules)
    ).toMatchObject({ kind: "mismatch", differs: ["time"] });
    expect(
      proofOfPage(ask, page.replace("Confirmation # 104201", ""), rules)
    ).toMatchObject({ kind: "unproved", reason: "no_code" });
    expect(proofOfPage(ask, "Lupa Osteria. Your details", rules).kind).toBe(
      "unproved"
    );
    expect(
      proofOfPage(
        ask,
        "Sorry, this time is no longer available. Please select another time.",
        rules
      )
    ).toMatchObject({ kind: "refuted" });
  });

  it("a call proves only by the place's own words, saying the time and the party back", () => {
    const ask = { at: "2026-11-20T19:30", partySize: 4 };
    expect(
      proofOfCall(ask, [
        "Sure, that's booked for 4 people at 7:30 pm Friday. Your reference is AB1234.",
      ])
    ).toEqual({ kind: "proved", code: "AB1234" });
    expect(
      proofOfCall(ask, ["You're all set, table for four at 7:30 pm."])
    ).toEqual({ kind: "proved", code: "by-phone" });
    expect(
      proofOfCall(ask, ["Sorry, we're fully booked that night."])
    ).toMatchObject({ kind: "refuted" });
    expect(proofOfCall(ask, ["Okay, we'll see."])).toMatchObject({
      kind: "unproved",
    });
    expect(
      proofOfCall(ask, ["You're booked for 4 people at 8:00 pm."])
    ).toMatchObject({ kind: "mismatch", differs: ["time"] });
  });
});

const refuse = () => Promise.reject(new Error("not in this test"));

describe("the route", () => {
  const profile = profileById("thefork");
  it("a partner first, then the site, a call only with nothing online, and a link last", () => {
    const venue = {
      name: "Le Comptoir",
      page: "https://www.thefork.fr/restaurant/x",
      phone: "+33100000000",
      timeZone: "Europe/Paris",
    };
    const partner: BookingPartnerPort = {
      partner: "thefork-api",
      supplier: "TheFork",
      can: {
        availability: true,
        book: true,
        change: true,
        cancel: true,
        lookup: true,
        idempotentBook: false,
      },
      availability: refuse,
      book: refuse,
      lookup: refuse,
      change: refuse,
      cancel: refuse,
    };
    const facts = {
      partners: [{ port: partner, venueId: "v1" }],
      profile,
      siteAllowed: true,
      callsOn: true,
      onlineBooking: true,
      country: "FR",
    };
    expect(routesFor(venue, facts).map((one) => one.route)).toEqual([
      "partner",
      "site",
      "link",
    ]);
    expect(
      routesFor(venue, { ...facts, partners: [], siteAllowed: false }).map(
        (one) => one.route
      )
    ).toEqual(["link"]);
    expect(
      routesFor(
        { ...venue, page: undefined },
        { ...facts, partners: [], profile: undefined, onlineBooking: false }
      ).map((one) => one.route)
    ).toEqual(["call", "link"]);
    expect(
      routesFor(venue, { ...facts, partners: [], country: "IN" }).map(
        (one) => one.route
      )
    ).toEqual(["link"]);
  });

  it("asks the place's own AI agent first, where one verified, before a partner, the site, a call or a link (AGR-s2-1)", () => {
    const venue = {
      name: "Thai Garden",
      page: "https://thaigarden.example/book",
      phone: "+61200000000",
      timeZone: "Australia/Sydney",
    };
    const facts = {
      partners: [],
      profile: undefined,
      siteAllowed: false,
      callsOn: true,
      onlineBooking: false,
      country: "AU",
    };
    const routes = routesFor(venue, {
      ...facts,
      businessAgent: { domain: "thaigarden.example", via: "card" },
    });
    expect(routes.map((one) => one.route)).toEqual(["agent", "call", "link"]);
    expect(routes[0]).toEqual({
      route: "agent",
      domain: "thaigarden.example",
      via: "card",
    });
    // A card a UCP profile named is the same first route; with none, the routes are as before.
    expect(
      routesFor(venue, {
        ...facts,
        businessAgent: { domain: "agents.thaigarden.example", via: "ucp" },
      })[0]
    ).toMatchObject({ route: "agent", via: "ucp" });
    expect(routesFor(venue, facts).map((one) => one.route)).toEqual([
      "call",
      "link",
    ]);
  });
});

describe("a booking by phone, through the voice builder's calls port", () => {
  const ctl: Ctl = { market: "us", signal: new AbortController().signal };
  function desk(theySay: readonly string[] | undefined) {
    const placed: {
      purpose: string;
      limits: readonly string[];
      key: string;
      opening: string;
    }[] = [];
    const calls: CallsPort = {
      place: (request) => {
        placed.push({
          purpose: request.purpose,
          limits: request.limits,
          key: request.idempotencyKey,
          opening: request.opening,
        });
        return Promise.resolve({ callId: "call-1" });
      },
      report: () =>
        Promise.resolve(
          theySay === undefined
            ? { status: "completed" as const }
            : {
                status: "completed" as const,
                transcript: theySay.map((text) => ({
                  speaker: "other" as const,
                  text,
                })),
              }
        ),
      hangUp: () => Promise.resolve(),
    };
    const booking = new BookingDesk({
      ledger: new MemoryBookingLedger(),
      now: () => now,
      newId: () => "bk1",
      reminders: () => Promise.resolve(),
      calls,
      partners: [],
      agentName: "Agent",
      currency: "USD",
    });
    return { booking, placed };
  }
  const venue = {
    name: "Nonna's Kitchen",
    phone: "+12125550100",
    timeZone: zone,
  };
  const ask = {
    vertical: "table" as const,
    venue,
    at: "2026-11-20T19:30",
    partySize: 4,
  };
  const yes = {
    action: "book" as const,
    venueName: venue.name,
    at: ask.at,
    partySize: 4,
    approvalId: "y1",
  };
  const guest = {
    givenName: "Standin",
    familyName: "Placeholder",
    phone: "+12025550100",
  };
  const routes = routesFor(venue, {
    partners: [],
    profile: undefined,
    siteAllowed: false,
    callsOn: true,
    onlineBooking: false,
    country: "US",
  });

  it("says who it is first, agrees to nothing else, and proves the booking by what the place said", async () => {
    const run = desk([
      "Yes, you're all set for 4 people at 7:30 pm on Friday. Reference NK2291.",
    ]);
    const result = await run.booking.book({
      ownerRef: "p1",
      ask,
      yes,
      guest,
      routes,
      ctl,
    });
    expect(result).toMatchObject({
      kind: "booked",
      record: {
        route: "call",
        confirmationCode: "NK2291",
        status: "confirmed",
      },
    });
    expect(run.placed[0]?.opening).toBe(
      "Hi, this is Agent, an AI assistant calling on behalf of Standin Placeholder."
    );
    expect(run.placed[0]?.limits).toContain("Agree to no payment or deposit");
    expect(run.placed[0]?.purpose).toContain("for 4 on Fri 20 Nov at 7:30 pm");
    // The key on the wire holds nothing of the person.
    expect(run.placed[0]?.key).toBe(
      wireKey("p1|book|nonna's kitchen|2026-11-20T19:30|4|y1|")
    );
    expect(run.placed[0]?.key).not.toContain("p1");
  });

  it("sends nothing to a place's AI agent itself, and books by the next route (AGR-s2-1)", async () => {
    const run = desk([
      "Yes, you're all set for 4 people at 7:30 pm on Friday. Reference NK2291.",
    ]);
    const result = await run.booking.book({
      ownerRef: "p1",
      ask,
      yes: { ...yes, approvalId: "y-agent" },
      guest,
      routes: [
        { route: "agent", domain: "nonna.example", via: "card" },
        ...routes,
      ],
      ctl,
    });
    expect(result).toMatchObject({ kind: "booked", record: { route: "call" } });
    expect(run.placed).toHaveLength(1);
  });

  it("a call with nothing kept, or a no, is never called booked", async () => {
    expect(
      (
        await desk(undefined).booking.book({
          ownerRef: "p1",
          ask,
          yes,
          guest,
          routes,
          ctl,
        })
      ).kind
    ).toBe("unclear");
    expect(
      await desk(["Sorry, we're fully booked."]).booking.book({
        ownerRef: "p1",
        ask,
        yes,
        guest,
        routes,
        ctl,
      })
    ).toMatchObject({ kind: "not_done", reason: "they_said_no" });
  });
});

describe("a route that is not built", () => {
  it("is never ready, whatever keys are set (cold audit 23)", async () => {
    const { bookingDoctor, partnerNeeds } = await import("../doctor");
    const partnerNeedsOf = (id: string) =>
      partnerNeeds.find((needs) => needs.adapterId === id);
    const lines = bookingDoctor(
      new Set(["TOCK_WEBHOOK_SECRET", "DUFFEL_API_TOKEN"]),
      { allowed: new Set(), realSiteBrowsing: false }
    );
    const tock = lines.find((line) => line.name.includes("tock-api"));
    expect(tock?.ready).toBe(false);
    expect(tock?.missing.join(" ")).toContain("R2X10");
    // Duffel's live switch reaches its adapter now (91): its key alone makes it ready, and the
    // limit names the switch a live token waits on.
    const duffel = lines.find((line) => line.name.includes("duffel-orders"));
    expect(duffel?.ready).toBe(true);
    expect(partnerNeedsOf("duffel-orders")?.limits).toContain(
      "until the live switch in config/settings.ts is on"
    );
  });
});

describe("what each route still needs", () => {
  it("names the agreement and every key by name for a partner, and the switches for a site", async () => {
    const { bookingDoctor } = await import("../doctor");
    const lines = bookingDoctor(
      new Set(["THEFORK_CLIENT_ID", "THEFORK_CLIENT_SECRET"]),
      { allowed: new Set(["thefork.com"]), realSiteBrowsing: true }
    );
    expect(
      lines.find((line) => line.name.includes("thefork-api"))
    ).toMatchObject({ ready: true, missing: [] });
    expect(
      lines.find((line) => line.name.includes("opentable-api"))?.missing
    ).toEqual([
      "signed: OpenTable API partner agreement, then OpenTable's QA sign-off of the integration",
      "key: OPENTABLE_CLIENT_ID",
      "key: OPENTABLE_CLIENT_SECRET",
    ]);
    const resy = lines.find((line) => line.name.includes("(resy)"));
    expect(resy?.ready).toBe(false);
    expect(resy?.missing.join(" ")).toContain("decision 14");
    expect(
      lines
        .filter((line) => line.name.includes("site"))
        .every((line) => !line.ready)
    ).toBe(true);
  });
});
