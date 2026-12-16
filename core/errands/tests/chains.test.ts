/**
 * Chains, pure (wave 8, 8A; decisions CH1 to CH8): a plan decided on in code and said back, the
 * grants a yes makes and what they cover (N10), the budget that needs a yes (N11), the machine's
 * next move from rows alone, and findings diffed in code ("only new", "only if it moved").
 */
import { describe, expect, it } from "vitest";
import { chainCopySchema, fillChain } from "../chain-copy";
import { grantCovers, grantOf } from "../grants";
import type { GrantHeld } from "../grants";
import {
  chainMoves,
  itemKey,
  movedEnough,
  newFindings,
  owedDueAt,
  owedOf,
  owing,
  refundableIn,
} from "../machine";
import type { ChainFacts, ChainItem } from "../machine";
import {
  budgetYesAboveMicros,
  chainPlanSchema,
  chainReadBack,
  doubleOptInPlan,
  grantsForPlan,
  notesToCrmPlan,
  validateChainPlan,
} from "../plan";
import type { ChainPlanInput } from "../plan";
import { envelopeReservation, legDeadlineMs } from "../../orchestration/limits";

const now = Date.parse("2026-11-10T06:00:00.000Z");
const legCost = () => 50_000;

function item(title: string, link: string, priceMinor?: number): ChainItem {
  return { key: itemKey({ title, link }), title, link, priceMinor };
}
const copy = chainCopySchema.parse({});

/** V-10: when the fare drops under ₹60k, take it to checkout, wait for the payment, calendar it. */
const fareChain: ChainPlanInput = {
  label: "Delhi to Sydney under ₹60k",
  steps: [
    {
      kind: "watch",
      label: "Delhi to Sydney fares on Fridays",
      target: {
        kind: "fare",
        from: "DEL",
        to: "SYD",
        dates: ["2026-12-11"],
        weekday: 5,
        belowMinor: 6_000_000,
        currency: "INR",
      },
    },
    { kind: "act", label: "Take it to checkout", action: "flight", from: 1 },
    { kind: "wait", label: "Wait for the payment", for: "paid" },
    {
      kind: "act",
      label: "Add the flight to the calendar",
      action: "calendar_add",
      title: "Flight Delhi to Sydney",
      from: 1,
    },
  ],
};

function decided(plan: ChainPlanInput, status = "internal") {
  const decision = validateChainPlan(plan, { now, status });
  if (!decision.ok) {
    throw new Error(decision.problems.map(({ line }) => line).join("\n"));
  }
  return decision;
}

describe("a plan, decided on in code before anything runs", () => {
  it("refuses a step on a site nothing automated opens or reads (XD3)", () => {
    const profile: ChainPlanInput = {
      label: "Watch a profile",
      steps: [
        {
          kind: "watch",
          label: "the page",
          target: {
            kind: "page",
            url: "https://www.linkedin.com/in/someone",
            watchFor: "open to work",
          },
        },
        { kind: "tell", label: "Tell me", from: 1 },
      ],
    };
    const refused = validateChainPlan(profile, { now, status: "internal" });
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.problems.map(({ code }) => code)).toEqual([
      "site_held_back",
    ]);
    const bank: ChainPlanInput = {
      label: "Rates",
      steps: [
        {
          kind: "watch",
          label: "the rates page",
          target: { kind: "page", url: "https://bank.example/rates" },
        },
        { kind: "tell", label: "Tell me", from: 1 },
      ],
    };
    const sites = {
      domains: { "bank.example": "blocked" as const },
      stops: [],
    };
    expect(validateChainPlan(bank, { now, status: "internal", sites }).ok).toBe(
      false
    );
    expect(validateChainPlan(bank, { now, status: "internal" }).ok).toBe(true);
  });

  it("takes the fare chain, bounds its grants to the fare's line, and says it back by number", () => {
    const decision = decided(fareChain);
    expect(decision.needsBudgetYes).toBe(false);
    expect(decision.grants).toEqual([
      expect.objectContaining({
        place: 2,
        action: "flight",
        site: "google.com",
        sellers: true,
        maxTotalMinor: 6_000_000,
        currency: "INR",
        refundableOnly: true,
        uses: 1,
      }),
      expect.objectContaining({ place: 4, action: "calendar_add", uses: 1 }),
    ]);
    const said = chainReadBack({
      plan: decision.plan,
      handle: "#4",
      estimateMicros: decision.estimateMicros,
      needsBudgetYes: decision.needsBudgetYes,
      now,
      zone: "Asia/Kolkata",
      copy,
    });
    expect(said.split("\n")).toEqual([
      "Delhi to Sydney under ₹60k, here's the plan:",
      "1. Watch Delhi to Sydney fares on Fridays, every 2 hours.",
      "2. Take the fare to the step before payment on Google Flights, within ₹60,000 with fees, refundable only. Paying stays with you.",
      "3. Wait for you to pay.",
      "4. Add Flight Delhi to Sydney to your calendar.",
    ]);
  });

  it("takes a fare on a site's own page to checkout there, where its grant covers it (XD7)", () => {
    const decision = decided({
      label: "Delhi to Sydney under US$600",
      steps: [
        {
          kind: "watch",
          label: "Watch the Delhi to Sydney fare",
          target: {
            kind: "price",
            url: "https://fares.example/del-syd-fri",
            belowMinor: 60_000,
            currency: "USD",
          },
        },
        {
          kind: "act",
          label: "Take it to the step before payment",
          action: "flight",
          site: "fares.example",
          url: "https://fares.example/del-syd-fri",
          from: 1,
          maxTotalMinor: 60_000,
        },
      ],
    });
    const act = decision.plan.steps[1];
    expect(act).toMatchObject({ kind: "act", action: "checkout" });
    expect(decision.grants).toEqual([
      expect.objectContaining({
        place: 2,
        action: "checkout",
        site: "fares.example",
        maxTotalMinor: 60_000,
        currency: "USD",
      }),
    ]);
    const said = chainReadBack({
      plan: decision.plan,
      handle: "#1",
      estimateMicros: decision.estimateMicros,
      needsBudgetYes: decision.needsBudgetYes,
      now,
      zone: "UTC",
      copy,
    }).split("\n");
    // The watch's label began with the verb its line says: it is said once.
    expect(said[1]).toBe("1. Watch the Delhi to Sydney fare, hourly.");
    expect(said[2]).toBe(
      "2. Take it to the step before payment on fares.example, within $600 with fees, refundable only. Paying stays with you."
    );
  });

  it("holds a fare after a fare watch, or with no site, to Google Flights", () => {
    const named = decided({
      ...fareChain,
      steps: fareChain.steps.map((step) =>
        step.kind === "act" && step.action === "flight"
          ? { ...step, site: "makemytrip.com" }
          : step
      ),
    });
    expect(named.grants[0]).toMatchObject({
      action: "flight",
      site: "google.com",
      sellers: true,
    });
  });

  it("refuses a step that reads one after it, a checkout with no total, and a send with no words", () => {
    const decision = validateChainPlan(
      {
        label: "Bad plan",
        steps: [
          { kind: "tell", label: "Say it", from: 2 },
          {
            kind: "act",
            label: "Buy it",
            action: "checkout",
            site: "cradleworks.example",
            currency: "INR",
          },
          {
            kind: "act",
            label: "Mail Neha",
            action: "mail_send",
            to: ["neha@northwind.example"],
          },
        ],
      },
      { now, status: "beta" }
    );
    expect(decision.ok).toBe(false);
    expect(
      decision.ok ? [] : decision.problems.map(({ code }) => code)
    ).toEqual(["points_forward", "needs_total", "mail_needs_words"]);
  });

  it("never knows a step that pays: an unknown action is a shape error", () => {
    expect(
      chainPlanSchema.safeParse({
        label: "Pay it",
        steps: [{ kind: "act", label: "Pay", action: "pay" }],
      }).success
    ).toBe(false);
  });

  it("needs a diff and a tell before it repeats, and names its money above the line (N11)", () => {
    const listings: ChainPlanInput = {
      label: "2BHKs in Indiranagar",
      repeat: { every: "day", at: "19:00", until: "2026-11-24" },
      steps: [
        {
          kind: "job",
          label: "Find 2BHKs under ₹45k",
          worker: "research",
          assignment: "Find 2BHK flats to rent in Indiranagar under ₹45,000.",
        },
      ],
    };
    const refused = validateChainPlan(listings, { now, status: "internal" });
    expect(refused.ok).toBe(false);
    expect(
      refused.ok ? [] : refused.problems.map(({ code }) => code)
    ).toContain("repeat_needs_diff");
    const decision = decided({
      ...listings,
      steps: [
        {
          kind: "job",
          label: "Find 2BHKs under ₹45k",
          worker: "research",
          only: "new",
          assignment: "Find 2BHK flats to rent in Indiranagar under ₹45,000.",
        },
        { kind: "tell", label: "the new ones" },
      ],
    });
    expect(decision.rounds).toBe(15);
    // 15 evenings of one research leg each, at 420k micros since AR7 (320k before): $6.30, above
    // the founders' $2.
    expect(decision.estimateMicros).toBe(15 * 420_000);
    expect(decision.needsBudgetYes).toBe(true);
    expect(budgetYesAboveMicros("internal")).toBe(2_000_000);
    expect(budgetYesAboveMicros("beta")).toBe(500_000);
    expect(budgetYesAboveMicros("live")).toBe(500_000);
  });

  it("refuses a chain that would cost more than $10 in all", () => {
    const decision = validateChainPlan(
      {
        label: "Too much",
        repeat: { every: "day", at: "08:00", until: "2026-12-09" },
        steps: [
          {
            kind: "job",
            label: "Read everything",
            worker: "browser",
            legs: 6,
            only: "new",
            assignment: "Read every site.",
          },
          { kind: "tell", label: "it" },
        ],
      },
      { now, status: "internal" }
    );
    expect(decision.ok).toBe(false);
    expect(
      decision.ok ? [] : decision.problems.map(({ code }) => code)
    ).toContain("too_costly");
  });

  it("gives a send and a CRM write no grant: each asks at the moment it acts", () => {
    const plan = notesToCrmPlan({
      label: "Northwind call notes",
      record: { kind: "deal", id: "901", name: "Northwind enterprise" },
      changes: [{ field: "Seats", value: "40" }],
      note: "Wants the enterprise tier, 40 seats, decision by 15 December.",
      mail: {
        to: ["neha@northwind.example"],
        subject: "Next steps",
        body: "Hi Neha,\nOur SOC 2 report this week, pricing by Friday.\nCheers, Yash",
      },
    });
    const decision = decided(plan);
    expect(decision.grants).toEqual([]);
    expect(decision.plan.steps.map((step) => step.kind)).toEqual([
      "act",
      "act",
    ]);
    const intro = decided(
      doubleOptInPlan({
        words: {
          label: "Intro to Stripe",
          ask: "Ask Raj for the intro",
          reply: "Raj's reply",
          make: "the thank-you to Raj and a first note",
          brief:
            "Thank Raj for the intro, and write a short first note to the person they introduced, partnerships at Stripe.",
        },
        introducer: { email: "raj@example.com" },
        subject: "Quick favour",
        body: "Hi Raj, would you intro me to Stripe's head of partnerships?",
      })
    );
    expect(intro.plan.steps.map((step) => step.kind)).toEqual([
      "act",
      "watch",
      "make",
    ]);
    expect(intro.grants).toEqual([]);
  });
});

describe("grants, checked in code (N10)", () => {
  const plan = decided(fareChain).plan;
  const [draft] = grantsForPlan(plan, { now, endsAt: now + 30 * 86_400_000 });
  if (!draft) throw new Error("A fare chain has a grant.");
  const held: GrantHeld = { ...draft, usesLeft: 1 };
  const start = { action: "flight" as const, stage: "start" as const, now };
  const final = {
    action: "flight" as const,
    stage: "final" as const,
    site: "google.com",
    viaSeller: true,
    currency: "INR",
    now,
  };

  it("covers the fare to the step before payment on Google Flights and its seller", () => {
    expect(grantCovers(held, { ...start, site: "google.com" })).toBe("covered");
    expect(
      grantCovers(held, {
        ...final,
        site: "airindia.com",
        totalMinor: 5_894_000,
        refundable: true,
      })
    ).toBe("covered");
  });

  it("refuses past the total with fees, an unread total, unrefundable terms or another site", () => {
    expect(
      grantCovers(held, { ...final, totalMinor: 6_130_000, refundable: true })
    ).toBe("total");
    expect(grantCovers(held, { ...final, refundable: true })).toBe(
      "unknown_total"
    );
    expect(
      grantCovers(held, { ...final, totalMinor: 5_894_000, refundable: false })
    ).toBe("refundable");
    expect(grantCovers(held, { ...final, totalMinor: 5_894_000 })).toBe(
      "refundable"
    );
    expect(
      grantCovers(
        { ...held, sellers: false },
        { ...final, site: "trip.com", viaSeller: false, totalMinor: 1 }
      )
    ).toBe("site");
    expect(
      grantCovers(held, {
        ...final,
        totalMinor: 5_894_000,
        currency: "AUD",
        refundable: true,
      })
    ).toBe("currency");
  });

  it("is used once, runs out, can be taken back, and covers nothing it was not made for", () => {
    expect(
      grantCovers({ ...held, usesLeft: 0 }, { ...start, site: "google.com" })
    ).toBe("used");
    expect(
      grantCovers(held, {
        ...start,
        site: "google.com",
        now: held.expiresAt,
      })
    ).toBe("expired");
    expect(
      grantCovers({ ...held, revokedAt: now }, { ...start, site: "google.com" })
    ).toBe("revoked");
    expect(
      grantCovers(held, {
        action: "checkout",
        stage: "start",
        site: "google.com",
        now,
      })
    ).toBe("action");
    expect(grantCovers(undefined, { ...start, site: "google.com" })).toBe(
      "action"
    );
    // A send is never covered, whatever a grant says.
    expect(
      grantCovers(held, { action: "mail_send", stage: "start", now })
    ).toBe("action");
  });

  it("is never made for a checkout without its site and its total", () => {
    expect(
      grantOf({
        place: 1,
        action: "checkout",
        site: undefined,
        maxTotalMinor: 100,
        currency: "INR",
        refundableOnly: true,
        now,
        endsAt: now + 1000,
        uses: 1,
      })
    ).toBeUndefined();
    expect(
      grantOf({
        place: 1,
        action: "mail_send",
        refundableOnly: false,
        now,
        endsAt: now + 1000,
        uses: 1,
      })
    ).toBeUndefined();
  });
});

describe("budgets and legs (N11, CH4)", () => {
  it("lets a leg take what its kind asks within what is left, and refuses a starved one", () => {
    expect(
      envelopeReservation({
        envelopeMicros: 500_000,
        spentMicros: 320_000,
        askedMicros: 320_000,
        minBudgetMicros: 50_000,
      })
    ).toEqual({ outcome: "granted", budgetMicros: 180_000 });
    expect(
      envelopeReservation({
        envelopeMicros: 500_000,
        spentMicros: 480_000,
        askedMicros: 320_000,
        minBudgetMicros: 50_000,
      })
    ).toEqual({ outcome: "refused", reason: "envelope" });
    expect(legDeadlineMs(15 * 60_000)).toBe(15 * 60_000);
    expect(legDeadlineMs(60 * 60_000)).toBe(15 * 60_000);
    expect(legDeadlineMs(6 * 60_000)).toBe(6 * 60_000);
  });
});

describe("the machine, from rows alone", () => {
  const plan = decided(fareChain).plan;
  const facts = (change: Partial<ChainFacts>): ChainFacts => ({
    status: "running",
    cursor: 1,
    round: 1,
    plan,
    steps: plan.steps.map((_, index) => ({
      place: index + 1,
      status: "pending",
      legs: 0,
    })),
    now,
    endsAt: now + 30 * 86_400_000,
    budgetLeftMicros: 1_000_000,
    ...change,
  });

  it("arms the watch, waits on its hit, then acts, waits for the payment and ends", () => {
    expect(chainMoves(facts({}), legCost)).toEqual({
      do: "arm_watch",
      place: 1,
    });
    const watching = facts({
      steps: [
        { place: 1, status: "running", legs: 0 },
        { place: 2, status: "pending", legs: 0 },
        { place: 3, status: "pending", legs: 0 },
        { place: 4, status: "pending", legs: 0 },
      ],
    });
    expect(chainMoves(watching, legCost)).toEqual({ do: "wait" });
    const hit = facts({
      steps: [
        { place: 1, status: "done", legs: 0, outcome: "hit" },
        { place: 2, status: "pending", legs: 0 },
        { place: 3, status: "pending", legs: 0 },
        { place: 4, status: "pending", legs: 0 },
      ],
    });
    expect(chainMoves(hit, legCost)).toEqual({ do: "advance", to: 2 });
    expect(chainMoves({ ...hit, cursor: 2 }, legCost)).toEqual({
      do: "act",
      place: 2,
    });
    expect(chainMoves({ ...hit, cursor: 3 }, legCost)).toEqual({
      do: "wait_paid",
      place: 3,
    });
    expect(chainMoves({ ...hit, cursor: 5 }, legCost)).toEqual({
      do: "finish",
      outcome: "done",
      why: "finished",
    });
  });

  it("stops on a no or a lapsed question, and when its time runs out", () => {
    const asked = facts({
      cursor: 2,
      steps: [
        { place: 1, status: "done", legs: 0, outcome: "hit" },
        { place: 2, status: "done", legs: 0, outcome: "no" },
      ],
    });
    expect(chainMoves(asked, legCost)).toEqual({
      do: "finish",
      outcome: "cancelled",
      why: "declined",
    });
    expect(
      chainMoves(
        {
          ...asked,
          steps: [
            { place: 1, status: "done", legs: 0, outcome: "hit" },
            { place: 2, status: "done", legs: 0, outcome: "lapsed" },
          ],
        },
        legCost
      )
    ).toEqual({ do: "finish", outcome: "cancelled", why: "lapsed" });
    expect(chainMoves(facts({ now: now + 31 * 86_400_000 }), legCost)).toEqual({
      do: "finish",
      outcome: "done",
      why: "expired",
    });
    expect(chainMoves(facts({ status: "paused" }), legCost)).toEqual({
      do: "wait",
    });
  });

  it("takes another leg of a long job while it has legs and money, and asks before it spends more", () => {
    const long = decided({
      label: "React developers",
      steps: [
        {
          kind: "job",
          label: "Find 10 React developers",
          worker: "research",
          legs: 3,
          assignment: "Find 10 freelance React developers in Bangalore.",
        },
        { kind: "tell", label: "the shortlist" },
      ],
    }).plan;
    const ran = (outcome: "limit" | "incomplete" | "done", legs: number) => ({
      status: "running" as const,
      cursor: 1,
      round: 1,
      plan: long,
      steps: [
        { place: 1, status: "done" as const, legs, outcome },
        { place: 2, status: "pending" as const, legs: 0 },
      ],
      now,
      endsAt: now + 86_400_000,
      budgetLeftMicros: 400_000,
    });
    expect(chainMoves(ran("limit", 1), legCost)).toEqual({
      do: "start_leg",
      place: 1,
      leg: 2,
    });
    expect(chainMoves(ran("incomplete", 2), legCost)).toEqual({
      do: "start_leg",
      place: 1,
      leg: 3,
    });
    expect(chainMoves(ran("limit", 3), legCost)).toEqual({
      do: "advance",
      to: 2,
    });
    expect(chainMoves(ran("done", 1), legCost)).toEqual({
      do: "advance",
      to: 2,
    });
    expect(
      chainMoves({ ...ran("limit", 1), budgetLeftMicros: 10_000 }, legCost)
    ).toEqual({ do: "ask_budget", place: 1 });
  });

  it("wakes a wait on its own clock, and starts the next round of a repeat", () => {
    const waiting = decided({
      label: "Wait then tell",
      steps: [
        { kind: "wait", label: "A day", hours: 24 },
        { kind: "tell", label: "it" },
      ],
    }).plan;
    const asleep = {
      status: "sleeping" as const,
      cursor: 1,
      round: 1,
      plan: waiting,
      steps: [
        { place: 1, status: "waiting" as const, legs: 0, wakeAt: now - 1 },
        { place: 2, status: "pending" as const, legs: 0 },
      ],
      now,
      endsAt: now + 3 * 86_400_000,
      budgetLeftMicros: 0,
    };
    expect(chainMoves(asleep, legCost)).toEqual({ do: "complete", place: 1 });
    expect(
      chainMoves(
        {
          ...asleep,
          steps: [
            { place: 1, status: "waiting", legs: 0, wakeAt: now + 1000 },
            { place: 2, status: "pending", legs: 0 },
          ],
        },
        legCost
      )
    ).toEqual({ do: "wait" });
    const repeating = decided({
      label: "Listings",
      repeat: { every: "day", at: "19:00", until: "2026-11-24" },
      steps: [
        {
          kind: "job",
          label: "Find listings",
          worker: "research",
          only: "new",
          assignment: "Find listings.",
        },
        { kind: "tell", label: "the new ones" },
      ],
    }).plan;
    expect(
      chainMoves(
        {
          status: "running",
          cursor: 3,
          round: 1,
          plan: repeating,
          steps: [],
          now,
          endsAt: Date.parse("2026-11-24T23:59:59Z"),
          budgetLeftMicros: 1_000_000,
          nextRoundAt: now + 86_400_000,
        },
        legCost
      )
    ).toEqual({ do: "next_round", at: now + 86_400_000 });
  });
});

describe("findings, diffed in code (CH5)", () => {
  it("tells only what is new, across rounds, and each listing once whatever its address carries", () => {
    const first = [
      item("2BHK 12th Main", "https://www.nobroker.example/flat/1?utm=x"),
      item("2BHK 80 Feet Road", "https://nobroker.example/flat/2"),
    ];
    const told = new Set(first.map(({ key }) => key));
    const second = [
      item("2BHK 12th Main", "https://nobroker.example/flat/1"),
      item("2BHK CMH Road", "https://nobroker.example/flat/3"),
      item("2BHK CMH Road", "https://nobroker.example/flat/3#photos"),
    ];
    expect(newFindings(second, told).map(({ title }) => title)).toEqual([
      "2BHK CMH Road",
    ]);
    expect(newFindings(first, told)).toEqual([]);
  });

  it("says a figure only when it moved by the share they set", () => {
    expect(movedEnough({ toldMinor: undefined, nowMinor: 100 })).toBe(true);
    expect(movedEnough({ toldMinor: 10_000, nowMinor: 10_040 })).toBe(false);
    expect(movedEnough({ toldMinor: 10_000, nowMinor: 10_060 })).toBe(true);
    expect(movedEnough({ toldMinor: 10_000, nowMinor: 9_950 })).toBe(true);
    expect(
      movedEnough({ toldMinor: 10_000, nowMinor: 10_090, percent: 1 })
    ).toBe(false);
  });

  it("reads a page's refund terms, and reads nothing into a page that says neither", () => {
    expect(refundableIn("Fare type: Refundable. Cancel for a fee.")).toBe(true);
    expect(refundableIn("Free cancellation until 48 hours before.")).toBe(true);
    expect(refundableIn("This fare is non-refundable.")).toBe(false);
    expect(refundableIn("Saver fare. No refunds.")).toBe(false);
    expect(refundableIn("Total ₹58,940. Continue to payment.")).toBeUndefined();
  });
});

/** A line a chain owes, due at this time. */
function owedLine(key: string, at: number) {
  return { key, text: `Line ${key}.`, at, since: 1000, named: false };
}

describe("lines a chain owes them (CH16)", () => {
  it("keeps one line a key, the newest in its place, and is due at the first of them", () => {
    const owed = owing(
      owing(owing([], owedLine("a", 5000)), owedLine("b", 3000)),
      owedLine("a", 9000)
    );
    expect(owed.map(({ key, at }) => [key, at])).toEqual([
      ["b", 3000],
      ["a", 9000],
    ]);
    expect(owedDueAt(owed)).toBe(3000);
    expect(owedDueAt([])).toBeUndefined();
  });

  it("reads only well-formed lines off a row, and says nothing it cannot read", () => {
    expect(
      owedOf([
        owedLine("a", 1),
        { ...owedLine("b", 2), key: "" },
        { ...owedLine("c", 3), at: -1 },
      ])
    ).toEqual([owedLine("a", 1)]);
    expect(owedOf(null)).toEqual([]);
    expect(owedOf(undefined)).toEqual([]);
  });
});

describe("a chain's lines name the job by what it is (PW9)", () => {
  /** Every value a line is filled with, as the conductor and its acts fill them. */
  const values = {
    handle: "#4",
    job: "Delhi to Sydney under ₹60k",
    label: "Delhi to Sydney under ₹60k",
    what: "the fare is ₹58,200",
    why: "it isn't refundable.",
    n: "2",
    site: "fares.example",
    total: ", ₹58,200 with fees",
    title: "Flight Delhi to Sydney",
    when: "Fri 13 Nov, 9:00 am",
    to: "priya@example.com",
    subject: "Trip",
    body: "Booked.",
    record: "Acme",
    value: "₹58,200",
    was: "₹61,000",
    amount: "$2.00",
    more: "$2.00",
    step: "2",
    steps: "4",
    doing: "watching",
  };

  it.each(Object.entries(copy).filter(([key]) => key !== "statusChain"))(
    "%s says no #n",
    (_key, template) => {
      expect(fillChain(template, values)).not.toMatch(/#\d/u);
    }
  );

  it("keeps the #n only in the status line, which answers their own status (ER2)", () => {
    expect(fillChain(copy.statusChain, values)).toMatch(/^#4 Delhi to Sydney/u);
  });

  it("names the job at the head of its plan and in its start, done and failed lines", () => {
    expect(fillChain(copy.chainPlanHead, values)).toBe(
      "Delhi to Sydney under ₹60k, here's the plan:"
    );
    expect(fillChain(copy.chainStarted, values)).toBe(
      "On it: Delhi to Sydney under ₹60k."
    );
    expect(fillChain(copy.chainDone, values)).toBe(
      "Delhi to Sydney under ₹60k is done."
    );
    expect(fillChain(copy.chainFailed, values)).toBe(
      "Delhi to Sydney under ₹60k couldn't finish: it isn't refundable."
    );
  });
});
