/**
 * Fare, slot and drawn-price watches on a fake clock (decisions WT1 to WT4). The fare page is a
 * results page in the shape Google Flights' text takes (read off a real one on 2026-11-09, every
 * fare and flight here made up), the booking page a snapshot's elements, and the store page the
 * words a browser draws for a shop with no price in its markup.
 */
import { describe, expect, it } from "vitest";
import { fareDatesFrom, judgeFare, nextWeekdays, readFarePage } from "../fare";
import type { FareRead } from "../fare";
import { alertButtons, monitorKey, readMonitorKey } from "../keys";
import { monitorCopySchema, monitorTargetSchema } from "../model";
import type { MonitorState, MonitorTarget } from "../model";
import { offerOfHit } from "../offer";
import { priceFromText } from "../price-text";
import { clockOfLabel, judgeSlot, openTimesOf } from "../slot";
import { alertText, everyShown, listText } from "../words";

const copy = monitorCopySchema.parse({});

function resultsPage(fares: readonly [string, string, string][]) {
  const rows = fares.flatMap(([airline, stops, price], index) => [
    `${String(9 + index)}:20 AM`,
    " – ",
    "7:35 AM+1",
    airline,
    "16 hr 45 min",
    "DEL–SYD",
    stops,
    "2 hr 55 min SIN",
    "682 kg CO2e",
    "Avg emissions",
    price,
  ]);
  const cheapest = fares
    .map(([, , price]) => Number(price.replaceAll(/\D/gu, "")))
    .reduce((low, each) => Math.min(low, each));
  return [
    "Skip to main content",
    "Flights",
    "New Delhi DEL",
    "Sydney SYD",
    "Search results",
    `${String(fares.length)} results returned.`,
    "Best",
    "Cheapest",
    `from ₹${cheapest.toLocaleString("en-US")}`,
    "Top flights",
    ...rows,
    "Price insights",
    "Prices are currently low",
    "Track prices",
  ].join("\n");
}

const fareTarget = (
  extra: Partial<Extract<MonitorTarget, { kind: "fare" }>> = {}
) => {
  const target = monitorTargetSchema.parse({
    kind: "fare",
    from: "del",
    to: "syd",
    dates: ["2026-12-04"],
    currency: "INR",
    ...extra,
  });
  if (target.kind !== "fare") throw new Error("not a fare");
  return target;
};

const read = (fares: readonly [string, string, string][]): FareRead =>
  readFarePage({
    text: resultsPage(fares),
    title: "New Delhi to Sydney | Google Flights",
    from: "DEL",
    to: "SYD",
    currency: "INR",
  });

describe("fare watches, on a Google Flights results page", () => {
  it("reads the cheapest, its airline and stops, the route and Google's own word on prices", () => {
    const results = read([
      ["IndiGo, Qantas", "1 stop", "₹42,021"],
      ["Air India", "Nonstop", "₹53,794"],
    ]);
    expect(results.outcome).toBe("read");
    if (results.outcome !== "read") return;
    expect(results.cheapestMinor).toBe(4_202_100);
    expect(results.route).toBe("New Delhi to Sydney");
    expect(results.insight).toBe("low");
    expect(results.rows[0]).toMatchObject({
      airline: "IndiGo, Qantas",
      stops: "1 stop",
    });
  });

  it("is never a fare when the page is not that search's results", () => {
    expect(
      readFarePage({
        text: "Oops, something went wrong.",
        from: "DEL",
        to: "SYD",
        currency: "INR",
      })
    ).toEqual({ outcome: "unreadable", reason: "not_results" });
    expect(
      readFarePage({
        text: resultsPage([["Qantas", "1 stop", "₹40,000"]]).replaceAll(
          "DEL–SYD",
          "BOM–SYD"
        ),
        from: "DEL",
        to: "SYD",
        currency: "INR",
      })
    ).toEqual({ outcome: "unreadable", reason: "wrong_route" });
  });

  it("is never a fare when the page shows another currency than the watch's", () => {
    expect(
      readFarePage({
        text: resultsPage([["Qantas", "1 stop", "₹40,000"]]),
        from: "DEL",
        to: "SYD",
        currency: "USD",
      })
    ).toEqual({ outcome: "unreadable", reason: "currency" });
  });

  it("starts from the first look, and tells them once when it goes under their line", () => {
    const target = fareTarget({ belowMinor: 4_500_000 });
    const first = judgeFare({
      target,
      state: {},
      watching: ["2026-12-04"],
      reads: [
        { date: "2026-12-04", read: read([["Qantas", "1 stop", "₹47,000"]]) },
      ],
    });
    expect(first.outcome).toBe("quiet");
    const state = first.outcome === "quiet" ? first.state : {};
    const under = judgeFare({
      target,
      state,
      watching: ["2026-12-04"],
      reads: [
        {
          date: "2026-12-04",
          read: read([["IndiGo, Qantas", "1 stop", "₹42,021"]]),
        },
      ],
    });
    expect(under.outcome).toBe("hit");
    if (under.outcome !== "hit") return;
    expect(
      alertText({
        hit: under.hit,
        target,
        copy,
        zone: "Asia/Kolkata",
        now: Date.parse("2026-11-10T04:00:00Z"),
        offer: "book",
        ends: true,
      })
    ).toBe(
      "New Delhi to Sydney on Fri, Dec 4 is ₹42,021.00 now (IndiGo, Qantas, 1 stop), under your ₹45,000.00. Want me to take it to the step before payment? I'll check the total with you first. I've stopped watching it now."
    );
    // Still under at the next look: it said so once.
    const again = judgeFare({
      target,
      state: under.state,
      watching: ["2026-12-04"],
      reads: [
        { date: "2026-12-04", read: read([["Qantas", "1 stop", "₹41,500"]]) },
      ],
    });
    expect(again.outcome).toBe("quiet");
  });

  it("with no line, says a drop of 5% or more, and not a small wobble", () => {
    const target = fareTarget();
    const start: MonitorState = {
      fare: {
        dates: [
          { date: "2026-12-04", firstMinor: 4_800_000, lastMinor: 4_800_000 },
        ],
        currency: "INR",
      },
    };
    const wobble = judgeFare({
      target,
      state: start,
      watching: ["2026-12-04"],
      reads: [
        { date: "2026-12-04", read: read([["Qantas", "1 stop", "₹46,900"]]) },
      ],
    });
    expect(wobble.outcome).toBe("quiet");
    const drop = judgeFare({
      target,
      state: start,
      watching: ["2026-12-04"],
      reads: [
        { date: "2026-12-04", read: read([["Qantas", "1 stop", "₹45,500"]]) },
      ],
    });
    expect(
      drop.outcome === "hit" && drop.hit.kind === "fare" && drop.hit.how
    ).toBe("drop");
  });

  it("watches the next Fridays as they come, and tells of the cheapest date that moved", () => {
    const target = fareTarget({
      dates: ["2026-11-13", "2026-11-20"],
      weekday: 5,
    });
    expect(nextWeekdays({ weekday: 5, from: "2026-11-10", count: 2 })).toEqual([
      "2026-11-13",
      "2026-11-20",
    ]);
    // A week on, the first Friday has gone and the next one comes in.
    expect(fareDatesFrom({ target, today: "2026-11-14", most: 4 })).toEqual([
      "2026-11-20",
      "2026-11-27",
    ]);
    const state: MonitorState = {
      fare: {
        dates: [
          { date: "2026-11-20", firstMinor: 5_000_000, lastMinor: 5_000_000 },
          { date: "2026-11-27", firstMinor: 5_000_000, lastMinor: 5_000_000 },
        ],
        currency: "INR",
      },
    };
    const both = judgeFare({
      target,
      state,
      watching: ["2026-11-20", "2026-11-27"],
      reads: [
        { date: "2026-11-20", read: read([["Qantas", "1 stop", "₹46,000"]]) },
        {
          date: "2026-11-27",
          read: read([["SriLankan", "1 stop", "₹44,000"]]),
        },
      ],
    });
    expect(
      both.outcome === "hit" && both.hit.kind === "fare" && both.hit.date
    ).toBe("2026-11-27");
  });

  it("offers to take the hit's own results page to the step before payment, bound to its price", () => {
    const target = fareTarget({ belowMinor: 4_500_000 });
    const offer = offerOfHit({
      hit: {
        kind: "fare",
        how: "under",
        date: "2026-12-04",
        route: "New Delhi to Sydney",
        nowMinor: 4_202_100,
        wasMinor: 4_700_000,
        belowMinor: 4_500_000,
        currency: "INR",
        airline: "IndiGo, Qantas",
        stops: "1 stop",
      },
      target,
      label: "Delhi to Sydney",
      offer: "book",
      link: "https://www.google.com/travel/flights/search?tfs=abc&hl=en",
    });
    expect(offer).toMatchObject({
      kind: "flight",
      pick: 1,
      picks: [{ number: 1, title: "IndiGo, Qantas, 1 stop", price: "₹42,021" }],
    });
    // Nothing is offered where they did not ask for it.
    expect(
      offerOfHit({
        hit: {
          kind: "fare",
          how: "under",
          date: "2026-12-04",
          route: "x",
          nowMinor: 1,
          wasMinor: 2,
          currency: "INR",
        },
        target,
        label: "x",
        offer: "none",
        link: "https://www.google.com/travel/flights/search?tfs=abc",
      })
    ).toBeUndefined();
  });
});

function slotTarget() {
  const target = monitorTargetSchema.parse({
    kind: "slot",
    url: "https://tables.example/tavo?date=2026-11-14&covers=2",
    times: ["20:00"],
    date: "2026-11-14",
    party: 2,
  });
  if (target.kind !== "slot") throw new Error("not a slot");
  return target;
}

/** A booking page's snapshot, its times as buttons, some of them disabled. */
function page(times: readonly [string, boolean?][]) {
  return {
    complete: true,
    text: "Book a table at Tavo",
    title: "Tavo | Book a table",
    elements: [
      { role: "button", name: "Find a table" },
      { role: "link", name: "Menu" },
      ...times.map(([name, disabled]) => ({
        role: "button",
        name,
        disabled,
      })),
    ],
  };
}

describe("slot watches, on a booking page", () => {
  it("reads the times a page offers to press, and never a disabled or full one", () => {
    expect(clockOfLabel("8:00 PM")).toBe("20:00");
    expect(clockOfLabel("8 pm")).toBe("20:00");
    expect(clockOfLabel("12:30 am")).toBe("00:30");
    expect(clockOfLabel("2 guests")).toBeUndefined();
    expect(
      openTimesOf([
        { role: "button", name: "7:30 PM" },
        { role: "button", name: "8:00 PM", disabled: true },
        { role: "button", name: "8:30 PM Sold out" },
        { role: "heading", name: "9:00 PM" },
      ])
    ).toEqual(["19:30"]);
  });

  it("starts from what is open, and tells them once when their time opens", () => {
    const target = slotTarget();
    const first = judgeSlot({
      target,
      state: {},
      page: page([["7:30 PM"], ["8:00 PM", true], ["10:15 PM"]]),
    });
    expect(first.outcome).toBe("quiet");
    const state = first.outcome === "quiet" ? first.state : {};
    const opened = judgeSlot({
      target,
      state,
      page: page([["7:30 PM"], ["8:00 PM"], ["10:15 PM"]]),
    });
    expect(opened.outcome).toBe("hit");
    if (opened.outcome !== "hit") return;
    expect(
      alertText({
        hit: opened.hit,
        target,
        copy,
        zone: "Asia/Kolkata",
        now: Date.parse("2026-11-12T06:00:00Z"),
        offer: "book",
        ends: true,
      })
    ).toBe(
      "8:00 pm just opened up on tables.example (Sat, Nov 14, for 2). Want me to book it? I'll check the details with you first. I've stopped watching it now.\nhttps://tables.example/tavo?date=2026-11-14&covers=2"
    );
  });

  it("calls a page that drew no times unreadable, unless it says it is full", () => {
    const target = slotTarget();
    expect(judgeSlot({ target, state: {}, page: page([]) }).outcome).toBe(
      "unreadable"
    );
    expect(
      judgeSlot({
        target,
        state: {},
        page: { ...page([]), text: "Fully booked for Saturday" },
      }).outcome
    ).toBe("quiet");
  });
});

describe("a price a browser draws (GAP-20)", () => {
  const amazonLike = [
    "Deliver to New Delhi 110060",
    "Under ₹500",
    "Quiet Comfort Headphones, Wireless Over Ear, Black",
    "4.4 out of 5 stars (17,426)",
    "Limited time deal",
    "₹19,989.00 with 43 percent savings",
    "-43%",
    "₹19,989",
    "M.R.P.: ₹34,990.00",
    "Inclusive of all taxes",
    "EMI starts at ₹703.",
    "1 Year Extended warranty for ₹1,599.00",
    "In stock",
    "Add to cart",
    "Other sellers on the store",
    "New (4) from ₹19,989.00",
    "Customers also viewed",
    "₹24,990",
  ].join("\n");

  it("reads the price written most, after the product's own name, and no M.R.P., EMI or plan", () => {
    expect(
      priceFromText({
        text: amazonLike,
        title:
          "Quiet Comfort Headphones, Wireless Over Ear, Black : Store.in: Electronics",
        currency: "INR",
      })
    ).toMatchObject({ amountMinor: 1_998_900, inStock: true });
  });

  it("counts only prices in the watch's own currency", () => {
    expect(
      priceFromText({
        text: "Headphones\n€199\n€199\n$249",
        title: "Headphones | Store",
        currency: "EUR",
      })
    ).toMatchObject({ amountMinor: 19_900 });
  });

  it("guesses nothing when no price stands out", () => {
    expect(
      priceFromText({
        text: "Plan A ₹999\nPlan B ₹1,499",
        title: "Pick a plan",
        currency: "INR",
      })
    ).toBeUndefined();
  });
});

describe("buttons and the list", () => {
  it("names a monitor and an action in a few bytes, and reads only its own keys back", () => {
    const id = "3f2a9c1b-0000-4000-8000-000000000000";
    expect(monitorKey(id, { kind: "send" })).toBe("m:3f2a9c1b:s");
    expect(readMonitorKey("m:3f2a9c1b:p2")).toEqual({
      monitor: "3f2a9c1b",
      action: { kind: "prep", meeting: 2 },
    });
    expect(readMonitorKey("m:3f2a9c1b:z")).toBeUndefined();
    expect(readMonitorKey("t:3f2a9c1b:stop")).toBeUndefined();
    expect(
      alertButtons({ monitorId: id, offerKey: "o:1", keeps: true, copy })
    ).toEqual([
      [
        { kind: "callback", label: "Yes, go ahead", value: "o:1" },
        { kind: "callback", label: "Stop watching", value: "m:3f2a9c1b:x" },
      ],
    ]);
    expect(
      alertButtons({ monitorId: id, offerKey: undefined, keeps: false, copy })
    ).toBeUndefined();
  });

  it("says a fare's pace in hours, a chaser waiting on them, and a brief's days", () => {
    expect(everyShown(120, copy)).toBe("every 2 hours");
    const brief = monitorTargetSchema.parse({
      kind: "brief",
      brief: "day",
      at: "08:00",
      days: [1, 2, 3, 4, 5],
    });
    expect(
      listText(
        [
          {
            label: "Delhi to Sydney",
            everyMinutes: 120,
            status: "active",
            kind: "fare",
          },
          {
            label: "Chase Neha",
            everyMinutes: 60,
            status: "waiting",
            kind: "reply",
          },
          {
            label: "Your work day",
            everyMinutes: 1440,
            status: "active",
            kind: "brief",
            target: brief,
          },
        ],
        copy
      )
    ).toContain(
      "1. Delhi to Sydney (every 2 hours)\n2. Chase Neha (waiting on you)\n3. Your work day (weekdays at 8:00 am)"
    );
  });
});
