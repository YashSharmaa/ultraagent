/**
 * Uber Guest Rides on its replica (round 2b, builder RD): request after a yes on the exact fare,
 * track with driver and ETA updates, cancel with the fee shown first, and every fault a ride can
 * meet, on the documented wire. Made-up places, people and cars; nothing reaches Uber.
 */
import { describe, expect, it } from "vitest";
import {
  afterRefusal,
  applyCancelled,
  applyLost,
  applyRefused,
  checkQuote,
  markApproved,
  mayPlace,
  mayResend,
  startOrder,
} from "@core/bookings/orders";
import type { OrderRecord } from "@core/bookings/orders";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import { rideCart } from "@core/ports/booking/rides";
import type { RideOption, RidePort } from "@core/ports/booking/rides";
import type { RideQuery } from "@core/ports/booking/verticals";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { rankRideOptions, rideOptionLines } from "@core/rides/fares";
import {
  applyRideReadBack,
  applyRidePlaced,
  applyRideStatus,
  cancelPlanLine,
  planRideCancel,
  stageOf,
} from "@core/rides/lifecycle";
import { RideReplica } from "@tests/helpers/ride-replica";
import type { RideFault } from "@tests/helpers/ride-replica";
import { createUberGuestRidesPort } from "../port";

const now = Date.parse("2026-11-14T12:00:00Z");
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const rider = { firstName: "Sam", lastName: "Sample", phone: "+15550100000" };
const query: RideQuery = {
  from: {
    address: "1 Sample Street",
    point: { latitude: 40.7, longitude: -74 },
  },
  to: {
    address: "2 Example Avenue",
    point: { latitude: 40.75, longitude: -73.98 },
  },
};

function setUp(faults: readonly RideFault[] = []) {
  const replica = new RideReplica({ now: () => now });
  replica.faults = new Set(faults);
  const port: RidePort = createUberGuestRidesPort({
    env: {
      UBER_GUEST_CLIENT_ID: "test-client",
      UBER_GUEST_CLIENT_SECRET: "test-secret",
      UBER_GUEST_ORG_UUID: "org-test",
    },
    fetch: replica.fetch,
    now: () => now,
    routeFor: () => ({ model: "unused" }),
  });
  return { replica, port };
}

async function quoted(port: RidePort, option: RideOption) {
  const quote = await port.quote(rideCart(query, option), ctl);
  return startOrder({
    id: "r1",
    ownerRef: "ref-a",
    supplier: port.supplier,
    route: port.route,
    quote,
    now,
  });
}

async function requested(
  port: RidePort,
  record: OrderRecord,
  option: RideOption
) {
  const approved = markApproved(record, record.quote.total, "k1", now);
  try {
    const order = await port.request(
      {
        quote: approved.quote,
        approved: record.quote.total,
        idempotencyKey: "k1",
        rider,
      },
      ctl
    );
    return applyRidePlaced(approved, order, option.fare, now);
  } catch (error) {
    if (error instanceof OrderRefusedError)
      return applyRefused(approved, error.refusal, now);
    return applyLost(approved, now);
  }
}

function optionNamed(options: readonly RideOption[], name: string) {
  const found = options.find((one) => one.product.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found;
}

describe("uber-guest-rides: request, track, cancel", () => {
  it("prices every ride type before the yes, requests once with the fare id, and tracks to the end", async () => {
    const { replica, port } = setUp();
    const options = await port.options(query, ctl);
    expect(options.map((one) => one.product.name)).toEqual([
      "UberX",
      "Comfort",
    ]);
    const x = optionNamed(options, "UberX");
    expect(rideOptionLines(x)).toEqual([
      "Uber UberX: USD 23.40",
      "Driver about 4 min away",
      "Trip about 18 min",
      "Free to cancel until a driver is assigned (and for 2 min after a driver is assigned)",
      "Cancelling once a driver is assigned: USD 5.00",
    ]);
    expect(rideOptionLines(optionNamed(options, "Comfort"))[0]).toBe(
      "Uber Comfort: about USD 28.00 to USD 34.00, you agree to up to USD 34.00"
    );
    expect(x.link).toContain("https://m.uber.com/ul/?action=setPickup");

    const record = await quoted(port, x);
    expect(checkQuote(record.quote)).toEqual([]);
    expect(mayPlace(record, record.quote.total, port.can, now)).toEqual({
      ok: true,
    });
    let placed = await requested(port, record, x);
    expect(placed.status).toBe("placed");
    expect(replica.trips).toHaveLength(1);
    const create = replica.seen.find(
      (one) => one.url.endsWith("/v1/guests/trips") && one.method === "POST"
    );
    expect(JSON.parse(create?.body ?? "{}")).toMatchObject({
      product_id: "prod-x",
      fare_id: "fare-x",
      call_enabled: true,
    });
    expect(create?.headers["x-uber-organizationuuid"]).toBe("org-test");
    expect(
      replica.seen.filter((one) => one.url.startsWith("https://auth.uber.com"))
    ).toHaveLength(1);

    const id = placed.orderId ?? "";
    const updates: (string | null)[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- Each read follows the stage it set, in order. */
    for (const stage of [
      "assigned",
      "en_route",
      "en_route",
      "arrived",
      "started",
      "ended",
    ] as const) {
      replica.advance(id, stage);
      const read = applyRideStatus(placed, await port.status(id, ctl), now);
      placed = read.record;
      updates.push(read.update);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(updates).toEqual([
      "Priya is coming in a White Toyota Camry, SMPL123, about 4 min",
      null,
      null,
      "Priya is here: White Toyota Camry, SMPL123",
      "You're on your way, about 12 min",
      "You've arrived. Fare USD 23.40",
    ]);
    expect(placed.status).toBe("completed");
    expect(placed.receipts.map((one) => one.kind)).toEqual([
      "booked",
      "delivered",
    ]);
  });

  it("shows the cancel fee for the stage before the yes, then cancels with it on the receipt", async () => {
    const { replica, port } = setUp();
    const x = optionNamed(await port.options(query, ctl), "UberX");
    let record = await requested(port, await quoted(port, x), x);
    const id = record.orderId ?? "";
    replica.advance(id, "en_route");
    const read = applyRideStatus(record, await port.status(id, ctl), now);
    record = read.record;
    const plan = planRideCancel({
      record,
      can: port.can,
      stage: stageOf(record.providerState),
      option: x,
      quoted: await port.cancelQuote(id, ctl),
    });
    expect(plan).toEqual({
      kind: "fee",
      fee: { amountMinor: 500, currency: "USD" },
    });
    expect(cancelPlanLine(plan, "Uber")).toBe(
      "Cancelling now costs USD 5.00. Cancel anyway?"
    );
    const after = await port.cancel(id, "c1", ctl);
    const cancelled = applyCancelled(
      record,
      after,
      now,
      plan.kind === "fee" ? plan.fee : undefined
    );
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.receipts.at(-1)?.lines).toContain(
      "Cancellation fee USD 5.00"
    );
    expect(replica.trips[0]?.stage).toBe("cancelled");
  });
});

describe("uber-guest-rides: faults", () => {
  it("surge is its own line before the yes, inside a quote that adds up", async () => {
    const { port } = setUp(["surge"]);
    const x = optionNamed(await port.options(query, ctl), "UberX");
    expect(rideOptionLines(x)[1]).toBe(
      "Busy-time price ×1.5, USD 11.70 of it, already in the fare"
    );
    const record = await quoted(port, x);
    expect(record.quote.fees).toEqual([
      {
        label: "Busy-time price",
        amount: { amountMinor: 1170, currency: "USD" },
      },
    ]);
    expect(checkQuote(record.quote)).toEqual([]);
    expect(
      rideOptionLines(optionNamed(await port.options(query, ctl), "Comfort"))[1]
    ).toBe("Busy-time price ×1.5, already in the fare");
  });

  it("a fare that expired is a new price for a new yes, and nothing is requested", async () => {
    const { replica, port } = setUp(["fare_expired"]);
    const x = optionNamed(await port.options(query, ctl), "UberX");
    const record = await requested(port, await quoted(port, x), x);
    expect(record.status).toBe("failed");
    expect(afterRefusal("price_changed")).toBe("requote");
    expect(replica.trips).toHaveLength(0);
  });

  it("no cars: shown, ranked out, and never requested", async () => {
    const { port } = setUp(["no_drivers"]);
    const options = await port.options(query, ctl);
    expect(options.every((one) => one.noCars)).toBe(true);
    expect(rideOptionLines(optionNamed(options, "UberX"))).toEqual([
      "Uber UberX: no cars near right now",
    ]);
    expect(rankRideOptions(options, "cheapest")).toEqual([]);
    await expect(
      port.quote(rideCart(query, optionNamed(options, "UberX")), ctl)
    ).rejects.toMatchObject({
      refusal: "store_closed",
    });
  });

  it("a place Uber does not serve has no options", async () => {
    const { port } = setUp(["out_of_range"]);
    expect(await port.options(query, ctl)).toEqual([]);
  });

  it("a lost answer is read back from the open trips, never sent again", async () => {
    const { replica, port } = setUp(["lost_answer", "duplicate_submit"]);
    const x = optionNamed(await port.options(query, ctl), "UberX");
    const record = await requested(port, await quoted(port, x), x);
    expect(record.status).toBe("unclear");
    expect(mayResend(record, port.can)).toBe(false);
    const open = await port.recent(ctl);
    expect(open).toHaveLength(1);
    const read = applyRideReadBack(record, open, now);
    expect(read.status).toBe("placed");
    expect(read.orderId).toBe(replica.trips[0]?.id);
    expect(replica.trips).toHaveLength(1);
  });

  it("a repeated request while a trip is open is refused as a duplicate", async () => {
    const { replica, port } = setUp();
    const x = optionNamed(await port.options(query, ctl), "UberX");
    await requested(port, await quoted(port, x), x);
    const second = await requested(port, await quoted(port, x), x);
    expect(second.status).toBe("unclear");
    expect(replica.trips).toHaveLength(1);
  });

  it("the driver cancelling says so and offers another", async () => {
    const { replica, port } = setUp(["driver_cancels"]);
    const x = optionNamed(await port.options(query, ctl), "UberX");
    const record = await requested(port, await quoted(port, x), x);
    replica.advance(record.orderId ?? "", "cancelled");
    const read = applyRideStatus(
      record,
      await port.status(record.orderId ?? "", ctl),
      now
    );
    expect(read.update).toBe("Your driver cancelled. Want me to find another?");
    expect(read.record.status).toBe("cancelled");
  });

  it("a ride that can no longer be cancelled is refused, and a final fare over the yes is chased", async () => {
    const { replica, port } = setUp(["no_cancel", "final_over"]);
    const x = optionNamed(await port.options(query, ctl), "UberX");
    const record = await requested(port, await quoted(port, x), x);
    await expect(
      port.cancel(record.orderId ?? "", "c1", ctl)
    ).rejects.toMatchObject({ refusal: "too_late" });
    replica.advance(record.orderId ?? "", "ended");
    const read = applyRideStatus(
      record,
      await port.status(record.orderId ?? "", ctl),
      now
    );
    expect(read.record.status).toBe("issue");
    expect(read.update).toBe(
      "You've arrived. Fare USD 32.40. That's more than the USD 23.40 you agreed to, so I'm taking it up with Uber"
    );
  });

  it("needs the rider's name and number, and both ends as points", async () => {
    const { port } = setUp();
    const x = optionNamed(await port.options(query, ctl), "UberX");
    const record = await quoted(port, x);
    await expect(
      port.request(
        {
          quote: record.quote,
          approved: record.quote.total,
          idempotencyKey: "k",
        },
        ctl
      )
    ).rejects.toMatchObject({
      refusal: "not_allowed",
    });
    await expect(
      port.options({ to: { address: "Somewhere" } }, ctl)
    ).rejects.toBeInstanceOf(PortError);
  });
});
