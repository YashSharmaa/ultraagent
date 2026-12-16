/**
 * The ride rules on their own (round 2b, builder RD): saved places, the fare and cancel lines
 * before a yes, ranking across providers, cancel fees by stage, and sharing a trip with a contact.
 */
import { describe, expect, it } from "vitest";
import { checkQuote } from "../../bookings/orders";
import type { RideOption, RideStatus } from "../../ports/booking/rides";
import {
  cancelFeeAt,
  rankRideOptions,
  rideOptionLines,
  rideQuote,
} from "../fares";
import { ridePlaces, savedPlaceFor } from "../places";
import { shareUpdate, startTripShare, stopTripShare } from "../share";

const saved = [
  {
    label: "Home",
    address: "1 Sample Street",
    point: { latitude: 1, longitude: 2 },
  },
  { label: "Office", address: "9 Example Plaza" },
  { label: "Mum's", address: "3 Sample Lane" },
];

const usd = (amountMinor: number) => ({ amountMinor, currency: "USD" });

function option(over: Partial<RideOption> = {}): RideOption {
  return {
    provider: "p",
    supplier: "Ride Co",
    product: { productId: "x", name: "Standard" },
    fare: { kind: "upfront", total: usd(2000) },
    cancelSteps: [],
    ...over,
  };
}

describe("saved places", () => {
  it("finds a place by its label or a common word for it", () => {
    expect(savedPlaceFor("home", saved)?.address).toBe("1 Sample Street");
    expect(savedPlaceFor("the office", saved)?.address).toBe("9 Example Plaza");
    expect(savedPlaceFor("work", saved)?.address).toBe("9 Example Plaza");
    expect(savedPlaceFor("to mum's", saved)?.address).toBe("3 Sample Lane");
    expect(savedPlaceFor("the airport", saved)).toBeUndefined();
  });

  it("builds both ends, keeps unknown words as addresses, and asks when it must", () => {
    expect(ridePlaces({ from: "home", to: "the airport" }, saved)).toEqual({
      ok: true,
      query: {
        from: {
          address: "1 Sample Street",
          point: { latitude: 1, longitude: 2 },
        },
        to: { address: "the airport" },
      },
      used: ["Home"],
    });
    expect(ridePlaces({ to: "work" }, saved)).toMatchObject({
      ok: true,
      query: { from: undefined },
    });
    expect(ridePlaces({ from: "home" }, saved)).toEqual({
      ok: false,
      ask: "destination",
    });
    expect(ridePlaces({ from: "home", to: "my place" }, saved)).toEqual({
      ok: false,
      ask: "same_place",
    });
  });
});

describe("fares before the yes", () => {
  it("a quote from an option always adds up, surge named as a fee", () => {
    const quote = rideQuote({
      option: option({
        fare: { kind: "upfront", total: usd(3000) },
        surge: { multiplier: 1.5, amount: usd(1000) },
      }),
      quoteId: "q",
    });
    expect(checkQuote(quote)).toEqual([]);
    expect(quote.fees).toEqual([
      { label: "Busy-time price", amount: usd(1000) },
    ]);
    const range = rideQuote({
      option: option({
        fare: { kind: "range", low: usd(1500), high: usd(2500) },
      }),
      quoteId: "r",
    });
    expect(range.total).toEqual(usd(2500));
    expect(checkQuote(range)).toEqual([]);
  });

  it("says when the provider promises nothing on cancel fees", () => {
    expect(rideOptionLines(option()).at(-1)).toBe(
      "Cancel fees: the app shows them; none promised here"
    );
  });

  it("the fee by stage is the latest step passed, a percentage of the top", () => {
    const steps = [
      { from: "driver_en_route" as const, fee: { amount: usd(300) } },
      { from: "started" as const, fee: { percent: 50 } },
    ];
    const fare = { kind: "range" as const, low: usd(1000), high: usd(2000) };
    expect(cancelFeeAt(steps, "driver_assigned", fare)).toEqual({
      possible: true,
      fee: usd(0),
    });
    expect(cancelFeeAt(steps, "driver_arrived", fare)).toEqual({
      possible: true,
      fee: usd(300),
    });
    expect(cancelFeeAt(steps, "started", fare)).toEqual({
      possible: true,
      fee: usd(1000),
    });
    expect(cancelFeeAt(steps, "completed", fare).possible).toBe(false);
  });

  it("ranks across providers by the yes or by the wait, leaving out no cars", () => {
    const a = option({
      provider: "a",
      fare: { kind: "upfront", total: usd(2200) },
      pickupEtaMinutes: 3,
    });
    const b = option({
      provider: "b",
      fare: { kind: "range", low: usd(1500), high: usd(2100) },
      pickupEtaMinutes: 8,
    });
    const c = option({
      provider: "c",
      noCars: true,
      fare: { kind: "upfront", total: usd(100) },
    });
    expect(
      rankRideOptions([a, b, c], "cheapest").map((one) => one.provider)
    ).toEqual(["b", "a"]);
    expect(
      rankRideOptions([a, b, c], "soonest").map((one) => one.provider)
    ).toEqual(["a", "b"]);
  });
});

describe("sharing a trip with a contact", () => {
  const status = (stage: RideStatus["stage"]): RideStatus => ({
    order: {
      orderId: "o",
      reference: "o",
      state: "accepted",
      total: usd(0),
      cancel: { possible: true },
    },
    stage,
    driver: { name: "Priya", vehicle: "White Toyota Camry", plate: "SMPL123" },
    pickupCode: "4821",
    etaMinutes: 12,
    shareLink: "https://trip.example.invalid/t/1",
  });

  it("starts only on the person's own ask, and not for a ride that is over", () => {
    const base = {
      orderRecordId: "r1",
      contactRef: "c-ref",
      riderName: "Sam Sample",
      stage: "driver_assigned" as const,
    };
    expect(startTripShare({ ...base, askedByPerson: false })).toEqual({
      ok: false,
      reason: "not_asked",
    });
    expect(
      startTripShare({ ...base, askedByPerson: true, stage: "completed" })
    ).toEqual({ ok: false, reason: "ride_over" });
    expect(
      startTripShare({ ...base, askedByPerson: true, contactRef: " " })
    ).toEqual({ ok: false, reason: "no_contact" });
  });

  it("tells the contact a few things once each, never the code or the fare, and ends itself", () => {
    const started = startTripShare({
      orderRecordId: "r1",
      askedByPerson: true,
      contactRef: "c-ref",
      riderName: "Sam Sample",
      stage: "driver_assigned",
    });
    if (!started.ok) throw new Error("not started");
    let share = started.share;
    const said: (string | null)[] = [];
    for (const stage of [
      "driver_assigned",
      "driver_en_route",
      "driver_arrived",
      "started",
      "started",
      "completed",
      "completed",
    ] as const) {
      const next = shareUpdate(share, status(stage), "Ride Co");
      share = next.share;
      said.push(next.message);
    }
    expect(said).toEqual([
      "Sam booked a Ride Co ride. Driver Priya, White Toyota Camry, SMPL123. Follow the trip: https://trip.example.invalid/t/1",
      null,
      null,
      "Sam is in the Ride Co ride, about 12 min with Priya (White Toyota Camry, SMPL123). Follow the trip: https://trip.example.invalid/t/1",
      null,
      "Sam has arrived.",
      null,
    ]);
    expect(said.join(" ")).not.toContain("4821");
    expect(share.ended).toBe(true);
    expect(stopTripShare({ ...share, ended: false }).ended).toBe(true);
  });
});
