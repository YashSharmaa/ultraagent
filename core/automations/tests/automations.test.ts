/**
 * Automations on a fake clock (decisions AT1 to AT11): conditions compiled to code, the checks a
 * spec passes before it is kept, the next run and the dates a fare read looks at, countdowns, the
 * scarce-stock rule, the weather read and the card. Fares are results pages in Google Flights' text
 * shape, as the fare watch's tests write them, with every fare made up.
 */
import { describe, expect, it } from "vitest";
import { automationCard } from "../../living/automation";
import { readFarePage } from "../../monitors/fare";
import { checkSpec, judgeRun } from "../condition";
import type { AutomationReading } from "../condition";
import { automationCopySchema } from "../copy";
import {
  cardButtons,
  commitStepKey,
  readAutomationKey,
  readCommitStepKey,
} from "../keys";
import { automationSpecSchema, standingSpecSchema } from "../model";
import type { AutomationState, StandingSpec } from "../model";
import { isScarceSite, namesScarceThing } from "../scarce";
import {
  fareDatesOf,
  nextCountdownAt,
  nextScheduleAt,
  timeLeftText,
} from "../timing";
import { rainLikely, readWeather, weatherLine } from "../weather";
import { foundText, quietShort, whenText } from "../words";

const copy = automationCopySchema.parse({});
const zone = "Asia/Kolkata";
/** Friday 13 November 2026, 18:00 in India. */
const fridayEvening = Date.parse("2026-11-13T12:30:00Z");

function resultsPage(fares: readonly [string, string, string][]) {
  const rows = fares.flatMap(([airline, stops, price], index) => [
    `${String(6 + index)}:05 AM`,
    " – ",
    "8:40 AM",
    airline,
    "2 hr 35 min",
    "DEL–GOI",
    stops,
    price,
  ]);
  return [
    "Delhi to Goa",
    "Search results",
    "4 results returned.",
    ...rows,
  ].join("\n");
}

function fareLook(date: string, fares: readonly [string, string, string][]) {
  return {
    date,
    returnOn: undefined,
    read: readFarePage({
      text: resultsPage(fares),
      from: "DEL",
      to: "GOI",
      currency: "INR",
    }),
    link: `https://www.google.com/travel/flights?q=DEL+GOI+${date}`,
  };
}

/** A product page's price, as its markup says it. */
function at(amount: number): AutomationReading {
  return {
    kind: "price",
    seen: { complete: true, amount, currency: "INR", name: "Sony WH-1000XM5" },
  };
}

/** A booking page whose open times are these buttons. */
function page(open: readonly string[]) {
  return {
    complete: true,
    text: "Choose a time",
    title: "Tavo, Saturday",
    elements: open.map((name) => ({ role: "button", name, disabled: false })),
  };
}

const goaFares: StandingSpec = standingSpecSchema.parse({
  kind: "standing",
  trigger: { kind: "schedule", days: [5], at: "18:00" },
  read: {
    kind: "fare",
    from: "del",
    to: "goi",
    dates: { kind: "next_weekend" },
    currency: "INR",
  },
  condition: { kind: "under", minor: 600_000 },
  commit: [{ kind: "flight" }, { kind: "calendar" }],
});

describe("conditions compiled to code", () => {
  it("shows the fares under the line and is quiet when none is", () => {
    const under: AutomationReading = {
      kind: "fare",
      currency: "INR",
      looks: [
        fareLook("2026-11-20", [
          ["IndiGo", "Nonstop", "₹5,412"],
          ["Air India", "Nonstop", "₹6,890"],
        ]),
      ],
    };
    const verdict = judgeRun({ spec: goaFares, reading: under, state: {} });
    expect(verdict.outcome).toBe("holds");
    if (verdict.outcome !== "holds" || verdict.found.kind !== "fare") return;
    expect(verdict.found.options[0]?.priceMinor).toBe(541_200);
    expect(verdict.found.options[0]?.airline).toBe("IndiGo");
    expect(verdict.state.lastMinor).toBe(541_200);
    const text = foundText({
      label: "Goa fares",
      spec: goaFares,
      found: verdict.found,
      copy,
      offers: true,
    });
    expect(text).toContain("₹5,412");
    expect(text).toContain("Under your ₹6,000.");
    expect(text).toContain("step before payment");

    const over: AutomationReading = {
      kind: "fare",
      currency: "INR",
      looks: [fareLook("2026-11-20", [["IndiGo", "Nonstop", "₹7,240"]])],
    };
    const quiet = judgeRun({ spec: goaFares, reading: over, state: {} });
    expect(quiet.outcome).toBe("quiet");
    if (quiet.outcome !== "quiet") return;
    expect(quietShort(quiet.quiet, copy, true)).toBe(
      "cheapest ₹7,240, not under ₹6,000"
    );
  });

  it("is unreadable when the page is not that search's results", () => {
    const wrong: AutomationReading = {
      kind: "fare",
      currency: "INR",
      looks: [
        {
          date: "2026-11-20",
          read: readFarePage({
            text: "Oops, something went wrong.",
            from: "DEL",
            to: "GOI",
            currency: "INR",
          }),
        },
      ],
    };
    expect(judgeRun({ spec: goaFares, reading: wrong, state: {} })).toEqual({
      outcome: "unreadable",
      reason: "fare_not_results",
    });
  });

  it("compares a price with the last run's for a drop or a move, never the first run", () => {
    const spec = standingSpecSchema.parse({
      kind: "standing",
      trigger: { kind: "schedule", days: [1, 2, 3, 4, 5], at: "09:00" },
      read: { kind: "price", url: "https://shop.example/xm5", currency: "INR" },
      condition: { kind: "moved", percent: 0.5 },
    });
    const first = judgeRun({ spec, reading: at(24_990), state: {} });
    expect(first.outcome).toBe("quiet");
    const state: AutomationState =
      first.outcome === "unreadable" ? {} : first.state;
    expect(judgeRun({ spec, reading: at(25_050), state }).outcome).toBe(
      "quiet"
    );
    const moved = judgeRun({ spec, reading: at(24_800), state });
    expect(moved.outcome).toBe("holds");
    // A price in another currency is never a move.
    expect(
      judgeRun({
        spec,
        reading: {
          kind: "price",
          seen: { complete: true, amount: 300, currency: "USD" },
        },
        state,
      }).outcome
    ).toBe("unreadable");
  });

  it("reads only new times on a booking page, or every open one", () => {
    const fresh = standingSpecSchema.parse({
      kind: "standing",
      trigger: { kind: "schedule", days: [6], at: "10:00" },
      read: {
        kind: "slot",
        url: "https://tavo.example/book",
        from: "19:30",
        until: "21:00",
      },
      condition: { kind: "new" },
    });
    const first = judgeRun({
      spec: fresh,
      reading: { kind: "slot", page: page(["7:00 PM", "7:30 PM"]) },
      state: {},
    });
    expect(first.outcome).toBe("quiet");
    const state = first.outcome === "unreadable" ? {} : first.state;
    const opened = judgeRun({
      spec: fresh,
      reading: { kind: "slot", page: page(["7:30 PM", "8:00 PM"]) },
      state,
    });
    expect(opened).toMatchObject({
      outcome: "holds",
      found: { kind: "slot", times: ["20:00"] },
    });
    const every = standingSpecSchema.parse({
      ...fresh,
      condition: { kind: "always" },
    });
    const level = judgeRun({
      spec: every,
      reading: { kind: "slot", page: page(["7:30 PM", "8:00 PM"]) },
      state,
    });
    expect(level.outcome).toBe("holds");
  });

  it("reads rain and temperatures from a weather line, and never fills one in", () => {
    const reading = readWeather(
      "Gurugram today: light rain, high of 31°C and a low of 22°C. 70% chance of rain."
    );
    expect(reading).toMatchObject({
      highC: 31,
      lowC: 22,
      rainChance: 70,
      sky: "light rain",
    });
    if (!reading) return;
    expect(rainLikely(reading, 50)).toBe(true);
    expect(weatherLine(reading)).toBe(
      "31° high, 22° low, light rain, 70% chance of rain"
    );
    expect(readWeather("Nothing about the sky here at all")).toBeUndefined();
    const dry = readWeather("Sunny and dry, high 88°F");
    expect(dry?.highC).toBe(31);
    expect(dry && rainLikely(dry, 50)).toBe(false);
  });
});

describe("what is checked before it is kept", () => {
  it("refuses to read a page nothing automated reads: LinkedIn, whatever the table, and a held-back site (XD3)", () => {
    for (const read of [
      { kind: "page", url: "https://www.linkedin.com/in/someone" },
      { kind: "price", url: "https://www.linkedin.com/jobs/view/1" },
      { kind: "slot", url: "https://lnkd.in/abc" },
    ] as const) {
      const spec = automationSpecSchema.parse({
        kind: "standing",
        trigger: { kind: "schedule", days: [1], at: "09:00" },
        read,
      });
      expect(
        checkSpec({ spec, label: "A profile", zone, now: fridayEvening })
      ).toEqual({ ok: false, why: "site_held_back" });
    }
    const bank = automationSpecSchema.parse({
      kind: "standing",
      trigger: { kind: "schedule", days: [1], at: "09:00" },
      read: { kind: "page", url: "https://bank.example/rates" },
    });
    const sites = {
      domains: { "bank.example": "blocked" as const },
      stops: [],
    };
    expect(
      checkSpec({ spec: bank, label: "Rates", zone, now: fridayEvening, sites })
    ).toEqual({ ok: false, why: "site_held_back" });
    expect(
      checkSpec({ spec: bank, label: "Rates", zone, now: fridayEvening }).ok
    ).toBe(true);
  });

  it("refuses a condition that cannot be read off what it reads", () => {
    const spec = automationSpecSchema.parse({
      kind: "standing",
      trigger: { kind: "schedule", days: [1], at: "09:00" },
      read: { kind: "page", url: "https://news.example" },
      condition: { kind: "under", minor: 100 },
    });
    expect(
      checkSpec({ spec, label: "News", zone, now: fridayEvening })
    ).toEqual({
      ok: false,
      why: "condition_for_read",
    });
  });

  it("never books scarce stock, by its site or by its words", () => {
    const tatkal = automationSpecSchema.parse({
      kind: "standing",
      trigger: { kind: "schedule", days: [3], at: "09:58" },
      read: { kind: "slot", url: "https://www.irctc.co.in/nget/train-search" },
      commit: [{ kind: "book" }],
    });
    expect(
      checkSpec({ spec: tatkal, label: "Rajdhani", zone, now: fridayEvening })
    ).toEqual({ ok: false, why: "scarce" });
    expect(isScarceSite("https://in.ticketmaster.com/event/1")).toBe(true);
    expect(isScarceSite("https://shop.example")).toBe(false);
    expect(namesScarceThing("Tatkal for the Rajdhani on the 14th")).toBe(true);
    expect(namesScarceThing("Goa fares")).toBe(false);
    // Watching it is fine: only booking is refused.
    const watch = automationSpecSchema.parse({ ...tatkal, commit: [] });
    expect(
      checkSpec({ spec: watch, label: "Rajdhani", zone, now: fridayEvening }).ok
    ).toBe(true);
  });

  it("keeps each step to what it can follow, and books before the calendar", () => {
    const wrong = automationSpecSchema.parse({
      ...goaFares,
      commit: [{ kind: "checkout" }],
    });
    expect(
      checkSpec({ spec: wrong, label: "Goa", zone, now: fridayEvening })
    ).toEqual({
      ok: false,
      why: "commit_for_read",
    });
    const swapped = automationSpecSchema.parse({
      ...goaFares,
      commit: [{ kind: "calendar" }, { kind: "flight" }],
    });
    const checked = checkSpec({
      spec: swapped,
      label: "Goa",
      zone,
      now: fridayEvening,
    });
    expect(checked).toMatchObject({
      ok: true,
      spec: { commit: [{ kind: "flight" }, { kind: "calendar" }] },
    });
  });

  it("sends a line at a time to reminders, and wants words for a place reminder", () => {
    const line = automationSpecSchema.parse({
      kind: "standing",
      trigger: { kind: "schedule", days: [1], at: "09:00" },
      read: { kind: "none" },
    });
    expect(
      checkSpec({ spec: line, label: "x", zone, now: fridayEvening })
    ).toEqual({
      ok: false,
      why: "use_reminder",
    });
    const place = automationSpecSchema.parse({
      kind: "standing",
      trigger: {
        kind: "place",
        place: { name: "work", latitude: 28.49, longitude: 77.08 },
        on: "leave",
      },
      read: { kind: "none" },
    });
    expect(
      checkSpec({ spec: place, label: "x", zone, now: fridayEvening })
    ).toEqual({
      ok: false,
      why: "say_needed",
    });
  });
});

describe("when it runs", () => {
  it("runs on its day at its time where they are, a week apart", () => {
    const trigger = { kind: "schedule" as const, days: [5], at: "18:00" };
    const before = Date.parse("2026-11-13T10:00:00Z");
    expect(
      new Date(nextScheduleAt({ trigger, zone, now: before })).toISOString()
    ).toBe("2026-11-13T12:30:00.000Z");
    expect(
      new Date(
        nextScheduleAt({ trigger, zone, now: fridayEvening })
      ).toISOString()
    ).toBe("2026-11-20T12:30:00.000Z");
    expect(whenText(trigger, copy)).toBe("every Friday at 6:00 pm");
    expect(
      whenText({ ...trigger, days: [1, 2, 3, 4, 5], at: "08:00" }, copy)
    ).toBe("weekdays at 8:00 am");
  });

  it("reads the weekend after the one starting, from a Friday evening", () => {
    expect(
      fareDatesOf({
        dates: { kind: "next_weekend", outDay: 5, back: true },
        zone,
        now: fridayEvening,
      })
    ).toEqual([{ date: "2026-11-20", returnOn: "2026-11-22" }]);
    const monday = Date.parse("2026-11-09T04:00:00Z");
    expect(
      fareDatesOf({
        dates: { kind: "next_weekend", outDay: 5, back: false },
        zone,
        now: monday,
      })
    ).toEqual([{ date: "2026-11-13", returnOn: undefined }]);
  });

  it("rings a countdown's alarms in order, then opens, and never after", () => {
    const opensAt = Date.parse("2026-11-13T04:30:00Z");
    const spec = automationSpecSchema.parse({
      kind: "countdown",
      what: "Tatkal for the Rajdhani on 14 Nov",
      opensAt,
      link: "https://www.irctc.co.in/nget/train-search",
    });
    if (spec.kind !== "countdown") throw new Error("A countdown.");
    const now = opensAt - 3 * 24 * 60 * 60_000;
    expect(nextCountdownAt({ spec, rung: [], now })).toEqual({
      at: opensAt - 24 * 60 * 60_000,
      alarm: 1440,
    });
    expect(nextCountdownAt({ spec, rung: [1440, 30], now })).toEqual({
      at: opensAt - 2 * 60_000,
      alarm: 2,
    });
    expect(nextCountdownAt({ spec, rung: [1440, 30, 2], now })).toEqual({
      at: opensAt,
      alarm: undefined,
    });
    expect(
      nextCountdownAt({ spec, rung: [1440, 30, 2], now: opensAt + 120_000 })
    ).toBeUndefined();
    expect(timeLeftText(2 * 60_000)).toBe("2 min");
    expect(timeLeftText(26 * 60 * 60_000)).toBe("1 day 2 hours");
    const card = automationCard({
      id: "7f0c2a91-3b8e-4c55-9a10-2d6e8f4b1c3a",
      handle: 4,
      label: "Rajdhani Tatkal",
      spec,
      status: "active",
      runs: [],
      zone,
      now,
      copy,
    });
    expect(card.text).toContain("Opens Fri 13 Nov, 10:00 am");
    expect(card.text).toContain("In 3 days");
    expect(card.text).toContain("I won't book it for you");
    expect(card.content).not.toContain("In 3 days");
    expect(card.buttons?.[0]?.[0]).toMatchObject({
      kind: "url",
      label: "Open irctc.co.in",
    });
  });
});

describe("its card", () => {
  it("says what it is in four lines, with its runs and its buttons", () => {
    const card = automationCard({
      id: "1a2b3c4d-0000-4000-8000-000000000001",
      handle: 3,
      label: "Goa fares, Fridays",
      spec: goaFares,
      status: "active",
      nextRunAt: Date.parse("2026-11-20T12:30:00Z"),
      runs: [{ at: fridayEvening, line: "cheapest ₹7,240, not under ₹6,000" }],
      zone,
      now: fridayEvening,
      copy,
    });
    expect(card.text).toContain("#3 Goa fares, Fridays");
    expect(card.text).toContain("When: every Friday at 6:00 pm");
    expect(card.text).toContain(
      "Looks at: Google Flights, DEL to GOI, the next weekend"
    );
    expect(card.text).toContain(
      "Tells you: if one is under ₹6,000, with the card"
    );
    expect(card.text).toContain(
      "Asks you first: taking the fare to the step before payment, then putting it on your calendar"
    );
    expect(card.text).toContain("Next: Fri 20 Nov, 6:00 pm");
    expect(card.text).toContain(
      "• Fri 13 Nov, 6:00 pm: cheapest ₹7,240, not under ₹6,000"
    );
    const labels = card.buttons?.flat().map((button) => button.label);
    expect(labels).toEqual(["Run now", "Pause", "Edit", "Delete"]);
    const paused = automationCard({
      id: "1a2b3c4d-0000-4000-8000-000000000001",
      label: "Goa fares",
      spec: goaFares,
      status: "paused",
      runs: [],
      zone,
      now: fridayEvening,
      copy,
    });
    expect(paused.buttons?.flat().map((button) => button.label)).toContain(
      "Resume"
    );
    const deleted = automationCard({
      id: "1a2b3c4d-0000-4000-8000-000000000001",
      label: "Goa fares",
      spec: goaFares,
      status: "deleted",
      runs: [],
      zone,
      now: fridayEvening,
      copy,
    });
    expect(deleted.settled).toBe(true);
    expect(deleted.buttons).toBeUndefined();
  });

  it("carries keys every channel can, and reads them back", () => {
    const id = "1a2b3c4d-0000-4000-8000-000000000001";
    const rows = cardButtons({
      id,
      kind: "standing",
      paused: false,
      settled: false,
      copy,
    });
    const values = rows?.flat().map((button) => button.value) ?? [];
    for (const value of values) {
      expect(value).toMatch(/^[a-z]:[\x21-\x7e]+$/u);
      expect(new TextEncoder().encode(value).byteLength).toBeLessThanOrEqual(
        62
      );
    }
    expect(readAutomationKey(values[0] ?? "")).toEqual({
      automation: "1a2b3c4d",
      tap: "run",
    });
    expect(readCommitStepKey(commitStepKey(id, "y"))).toEqual({
      run: "1a2b3c4d",
      yes: true,
    });
    expect(readAutomationKey(commitStepKey(id, "y"))).toBeUndefined();
  });
});
