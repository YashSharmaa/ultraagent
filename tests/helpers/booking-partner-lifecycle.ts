/**
 * The booking lifecycle run against a fake of one partner's documented interface (decisions BKR1,
 * BKR6): book, prove, change ("move it to 8"), cancel, and the faults that must never book twice
 * or wrongly. Each partner's `tests/lifecycle.test.ts` calls this with its own fake.
 */
import { describe, expect, it } from "vitest";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { BookingPartnerPort } from "@core/ports/booking-partner";
import { BookingDesk } from "@core/bookings/desk";
import type { BookingYes } from "@core/bookings/desk";
import { MemoryBookingLedger } from "@core/bookings/ledger";
import type { BookingAsk } from "@core/bookings/model";
import { routesFor } from "@core/bookings/routes";

interface PartnerFake {
  readonly fetch: typeof fetch;
  /** Bookings standing at the partner now. */
  readonly live: () => number;
  /** Every booking the partner ever made, cancelled ones included. */
  readonly made: () => number;
}

export interface PartnerLifecycleOptions {
  readonly create: (deps: AdapterDeps) => {
    readonly partner: BookingPartnerPort;
  };
  readonly env: Readonly<Record<string, string>>;
  /** A fresh fake, open every half hour 17:00 to 22:30, with these faults and an optional deposit. */
  readonly fake: (faults: Set<string>, deposit?: number) => PartnerFake;
  readonly venueId: string;
  readonly currency: string;
  /** The faults this fake can inject. */
  readonly faults: readonly ("taken_after_lock" | "answer_lost")[];
  readonly deposits: boolean;
}

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const now = Date.parse("2026-11-14T10:00:00Z");
const guest = {
  givenName: "Standin",
  familyName: "Placeholder",
  email: "stand-in@example.com",
  phone: "+12025550100",
};

export function describePartnerLifecycle(
  name: string,
  options: PartnerLifecycleOptions
) {
  function harness(faults: readonly string[] = [], deposit?: number) {
    const fake = options.fake(new Set(faults), deposit);
    const { partner } = options.create({
      env: options.env,
      fetch: fake.fetch,
      routeFor: () => {
        throw new Error("no model here");
      },
      now: () => now,
    });
    let serial = 0;
    const desk = new BookingDesk({
      ledger: new MemoryBookingLedger(),
      now: () => now,
      newId: () => `bk${String((serial += 1))}`,
      reminders: () => Promise.resolve(),
      partners: [partner],
      agentName: "Agent",
      currency: options.currency,
    });
    const ask: BookingAsk = {
      vertical: "table",
      venue: {
        name: "Lupa Osteria",
        partnerVenueId: options.venueId,
        timeZone: "America/New_York",
      },
      at: "2026-11-20T19:30",
      partySize: 2,
    };
    const routes = routesFor(ask.venue, {
      partners: [{ port: partner, venueId: options.venueId }],
      profile: undefined,
      siteAllowed: false,
      callsOn: false,
      onlineBooking: true,
      country: "US",
    });
    let yeses = 0;
    const yes = (over: Partial<BookingYes> = {}): BookingYes => ({
      action: "book",
      venueName: ask.venue.name,
      at: ask.at,
      partySize: 2,
      approvalId: `y${String((yeses += 1))}`,
      ...over,
    });
    return { fake, desk, ask, routes, yes, partner };
  }

  describe(`${name}: the booking lifecycle on a fake of its documented interface`, () => {
    it("books with the partner's own confirmation as proof, then moves it to 8 and cancels it", async () => {
      const run = harness();
      const booked = await run.desk.book({
        ownerRef: "p1",
        ask: run.ask,
        yes: run.yes(),
        guest,
        routes: run.routes,
        ctl,
      });
      expect(booked.kind).toBe("booked");
      if (booked.kind !== "booked") return;
      expect(booked.record).toMatchObject({
        status: "confirmed",
        route: "partner",
        via: run.partner.partner,
        at: "2026-11-20T19:30",
        partySize: 2,
      });
      expect(booked.record.confirmationCode).toMatch(/\d/u);
      expect(run.fake.live()).toBe(1);

      const changed = await run.desk.change({
        record: booked.record,
        to: { at: "2026-11-20T20:00", partySize: 2 },
        yes: run.yes({
          action: "change",
          bookingId: booked.record.id,
          at: "2026-11-20T20:00",
        }),
        guest,
        ctl,
      });
      expect(changed.kind).toBe("changed");
      if (changed.kind !== "changed") return;
      expect(changed.record.at).toBe("2026-11-20T20:00");
      expect(changed.warnings ?? []).toEqual([]);
      // In place or new-then-old, exactly one booking stands afterwards.
      expect(run.fake.live()).toBe(1);

      const cancelled = await run.desk.cancel({
        record: changed.record,
        yes: run.yes({
          action: "cancel",
          bookingId: changed.record.id,
          at: "2026-11-20T20:00",
        }),
        guest,
        ctl,
      });
      expect(cancelled.kind).toBe("cancelled");
      expect(run.fake.live()).toBe(0);
    });

    it("a time with no slot books nothing and offers the nearest", async () => {
      const run = harness();
      const result = await run.desk.book({
        ownerRef: "p1",
        ask: { ...run.ask, at: "2026-11-20T23:45" },
        yes: run.yes({ at: "2026-11-20T23:45" }),
        guest,
        routes: run.routes,
        ctl,
      });
      if (result.kind !== "not_done")
        throw new Error(`expected not_done, got ${result.kind}`);
      expect(result.reason).toBe("slot_gone");
      expect(result.alternatives?.[0]).toBe("22:30");
      expect(run.fake.made()).toBe(0);
    });

    it("the same yes twice books once", async () => {
      const run = harness();
      const given = run.yes();
      await run.desk.book({
        ownerRef: "p1",
        ask: run.ask,
        yes: given,
        guest,
        routes: run.routes,
        ctl,
      });
      const again = await run.desk.book({
        ownerRef: "p1",
        ask: run.ask,
        yes: given,
        guest,
        routes: run.routes,
        ctl,
      });
      expect(again.kind).toBe("booked");
      expect(run.fake.made()).toBe(1);
    });

    it.runIf(options.faults.includes("taken_after_lock"))(
      "a slot taken at the last moment books nothing",
      async () => {
        const run = harness(["taken_after_lock"]);
        const result = await run.desk.book({
          ownerRef: "p1",
          ask: run.ask,
          yes: run.yes(),
          guest,
          routes: run.routes,
          ctl,
        });
        expect(result).toMatchObject({ kind: "not_done", reason: "slot_gone" });
        expect(run.fake.live()).toBe(0);
      }
    );

    it.runIf(options.faults.includes("answer_lost"))(
      "an answer lost after the partner booked never books twice",
      async () => {
        const run = harness(["answer_lost"]);
        const given = run.yes();
        const first = await run.desk.book({
          ownerRef: "p1",
          ask: run.ask,
          yes: given,
          guest,
          routes: run.routes,
          ctl,
        });
        const second = await run.desk.book({
          ownerRef: "p1",
          ask: run.ask,
          yes: given,
          guest,
          routes: run.routes,
          ctl,
        });
        expect(run.fake.made()).toBe(1);
        // A partner that honours the key is asked again and answers with the one it made; any other
        // is left unclear, read back and never sent again.
        const expected = run.partner.can.idempotentBook
          ? ["booked", "booked"]
          : ["unclear", "unclear"];
        expect([first.kind, second.kind]).toEqual(expected);
      }
    );

    it.runIf(options.deposits)(
      "a deposit they did not agree to stops before booking, and books once they do",
      async () => {
        const run = harness([], 5000);
        const first = await run.desk.book({
          ownerRef: "p1",
          ask: run.ask,
          yes: run.yes(),
          guest,
          routes: run.routes,
          ctl,
        });
        if (first.kind !== "needs_yes")
          throw new Error(`expected needs_yes, got ${first.kind}`);
        expect(first.reason).toBe("deposit_asked");
        expect(run.fake.made()).toBe(0);
        const { deposit } = first;
        const second = await run.desk.book({
          ownerRef: "p1",
          ask: { ...run.ask, deposit },
          yes: run.yes({ deposit }),
          guest,
          routes: run.routes,
          ctl,
        });
        if (second.kind !== "booked")
          throw new Error(`expected booked, got ${second.kind}`);
        expect(second.record.policy.deposit?.amountMinor).toBe(5000);
      }
    );
  });
}
