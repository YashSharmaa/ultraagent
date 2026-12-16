import { describe, expect, it } from "vitest";
import {
  approvalLapsed,
  approvalSubjectText,
  carriesIdentity,
  checkLimits,
  feesTotalMinor,
  planBookingRoute,
  receiptMismatches,
  travelVerdict,
} from "../rules";

const subject = {
  merchantOrigin: "https://store.example/cart?x=1",
  items: [{ name: "Sample mug", quantity: 2, unitMinor: 1200, sku: "mug-1" }],
  total: { amountMinor: 2400, currency: "USD" },
  rail: "link",
  userId: "u1",
  approvalId: "call-1",
};

describe("what a yes is bound to", () => {
  it("is the same for the same thing, whatever path the store's address had", () => {
    expect(approvalSubjectText(subject)).toBe(
      approvalSubjectText({
        ...subject,
        merchantOrigin: "https://store.example/",
      })
    );
  });

  it("changes with the person and the yes, so the same cart is a new approval each time", () => {
    const base = approvalSubjectText(subject);
    expect(approvalSubjectText({ ...subject, userId: "u2" })).not.toBe(base);
    expect(approvalSubjectText({ ...subject, approvalId: "call-2" })).not.toBe(
      base
    );
  });

  it("changes with the store, any item, the amount, the currency and the rail", () => {
    const base = approvalSubjectText(subject);
    for (const changed of [
      { ...subject, merchantOrigin: "https://other.example" },
      {
        ...subject,
        items: [
          { name: "Sample mug", quantity: 3, unitMinor: 1200, sku: "mug-1" },
        ],
      },
      { ...subject, total: { amountMinor: 2401, currency: "USD" } },
      { ...subject, total: { amountMinor: 2400, currency: "CAD" } },
      { ...subject, rail: "shopify-cart" },
      {
        ...subject,
        fees: [
          {
            label: "resort fee",
            amount: { amountMinor: 100, currency: "USD" },
          },
        ],
      },
      { ...subject, refundTerms: "No refunds." },
      { ...subject, cancelBy: "2026-12-01T23:59:00Z" },
      { ...subject, expiresAt: "2026-11-07T12:30:00Z" },
    ]) {
      expect(approvalSubjectText(changed)).not.toBe(base);
    }
  });
});

function usd(amountMinor: number) {
  return { amountMinor, currency: "USD" };
}

describe("the limits a person sets", () => {
  const spent = { dayMinor: 5000, thirtyDayMinor: 40_000 };

  it("stop nothing when none is set", () => {
    expect(checkLimits(undefined, spent, usd(10 ** 9))).toEqual({ ok: true });
    expect(checkLimits({ currency: "USD" }, spent, usd(10 ** 9))).toEqual({
      ok: true,
    });
  });

  it("stop a purchase over any of them, before anything is asked of a rail", () => {
    const limits = {
      currency: "USD",
      perPurchaseMinor: 10_000,
      dailyMinor: 12_000,
      thirtyDayMinor: 50_000,
    };
    expect(checkLimits(limits, spent, usd(10_001))).toMatchObject({
      ok: false,
      limit: "per_purchase",
    });
    expect(checkLimits(limits, spent, usd(7001))).toMatchObject({
      ok: false,
      limit: "daily",
    });
    expect(
      checkLimits(limits, { dayMinor: 0, thirtyDayMinor: 45_000 }, usd(6000))
    ).toMatchObject({ ok: false, limit: "thirty_day" });
    expect(checkLimits(limits, spent, usd(7000))).toEqual({ ok: true });
  });

  it("stop a spend in another currency rather than guess at it", () => {
    expect(
      checkLimits({ currency: "USD", perPurchaseMinor: 1 }, spent, {
        amountMinor: 1,
        currency: "EUR",
      })
    ).toEqual({ ok: false, limit: "currency" });
  });
});

describe("a receipt", () => {
  const approved = {
    total: { amountMinor: 2400, currency: "USD" },
    merchantOrigin: "https://store.example",
  };

  it("counts only for what was approved, to the cent, at that store", () => {
    expect(receiptMismatches(approved, approved)).toEqual([]);
    expect(
      receiptMismatches(approved, {
        total: { amountMinor: 2500, currency: "CAD" },
        merchantOrigin: "https://other.example",
      })
    ).toEqual(["amount", "currency", "merchant"]);
  });
});

describe("the routing rule", () => {
  const facts = {
    apiAvailable: true,
    partnerAvailable: false,
    deepLinkAvailable: true,
    sitePolicy: "browser_declared" as const,
    browserAllowed: true,
    consequential: true,
  };

  it("goes direct first, then a link, then a browser, then back to the person, and confirms first", () => {
    expect(planBookingRoute(facts)).toEqual({
      routes: ["direct_api", "deep_link", "browser", "handoff"],
      confirmFirst: true,
      why: [],
    });
  });

  it("never sends a browser to a site that bans agents, or for scarce stock", () => {
    expect(planBookingRoute({ ...facts, sitePolicy: "blocked" })).toEqual({
      routes: ["deep_link", "handoff"],
      confirmFirst: true,
      why: ["site_blocks_agents"],
    });
    expect(
      planBookingRoute({ ...facts, apiAvailable: false, scarce: true }).routes
    ).toEqual(["deep_link", "handoff"]);
    expect(
      planBookingRoute({ ...facts, apiAvailable: false, browserAllowed: false })
        .why
    ).toEqual(["browser_off"]);
  });
});

describe("the EU and UK travel guard", () => {
  const eu = { oneServicePerTrip: true, flightsBy: "any" as const };
  const uk = { oneServicePerTrip: true, flightsBy: "deep_link" as const };
  const flight = {
    kind: "flight" as const,
    from: "2026-12-04",
    to: "2026-12-04",
  };
  const stay = { kind: "stay" as const, from: "2026-12-04", to: "2026-12-07" };

  it("books one travel service for a trip, and sends a second for the same trip to its seller", () => {
    expect(travelVerdict(eu, [], stay)).toEqual({ ok: true });
    expect(travelVerdict(eu, [flight], stay)).toEqual({
      ok: false,
      reason: "second_service_same_trip",
    });
    expect(
      travelVerdict(
        eu,
        [{ kind: "flight", from: "2027-01-10", to: "2027-01-10" }],
        stay
      )
    ).toEqual({ ok: true });
  });

  it("books no flight where flights go by link, as in the UK", () => {
    expect(travelVerdict(uk, [], flight)).toEqual({
      ok: false,
      reason: "flights_by_link",
    });
    expect(
      travelVerdict(
        { oneServicePerTrip: false, flightsBy: "any" },
        [stay],
        flight
      )
    ).toEqual({
      ok: true,
    });
  });
});

describe("approval v2: fees, terms, cancel-by and the yes's own expiry", () => {
  it("binds a changed fee amount or a reworded term as a different yes", () => {
    const fees = [
      { label: "resort fee", amount: { amountMinor: 4500, currency: "USD" } },
    ];
    const base = approvalSubjectText({
      ...subject,
      fees,
      refundTerms: "Free cancellation until 1 Dec.",
    });
    expect(
      approvalSubjectText({
        ...subject,
        fees: [
          {
            label: "resort fee",
            amount: { amountMinor: 4501, currency: "USD" },
          },
        ],
        refundTerms: "Free cancellation until 1 Dec.",
      })
    ).not.toBe(base);
    expect(
      approvalSubjectText({
        ...subject,
        fees,
        refundTerms: "Free cancellation until 2 Dec.",
      })
    ).not.toBe(base);
    expect(feesTotalMinor(fees)).toBe(4500);
    expect(feesTotalMinor(undefined)).toBe(0);
  });

  it("lapses past its moment, holds before it, and an unreadable moment counts as lapsed", () => {
    const at = Date.parse("2026-11-07T12:30:00Z");
    expect(approvalLapsed("2026-11-07T12:30:00Z", at - 1)).toBe(false);
    expect(approvalLapsed("2026-11-07T12:30:00Z", at + 1)).toBe(true);
    expect(approvalLapsed("soon", at)).toBe(true);
    expect(approvalLapsed(undefined, at)).toBe(false);
  });
});

describe("a search before checkout", () => {
  it("carries no email address or phone number to a vendor", () => {
    expect(carriesIdentity(["italian near soho", "2026-12-04"])).toBe(false);
    expect(carriesIdentity(["hotels near 12 Harbour St"])).toBe(false);
    expect(carriesIdentity(["tables for sam@example.com"])).toBe(true);
    expect(carriesIdentity(["call +1 (202) 555-0147 about it"])).toBe(true);
    expect(carriesIdentity([undefined])).toBe(false);
  });
});
