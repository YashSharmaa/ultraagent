/**
 * Ola's partner API on its replica (round 2b, builder RD): on the person's own Ola sign-in, the
 * upfront fare before the yes, one booking, tracking with the driver, the cab, the start code and
 * Ola's share link, a cancel that is free before a driver and charged after, and the faults.
 * Made-up places, people and cabs; nothing reaches Ola.
 */
import { describe, expect, it } from "vitest";
import {
  applyCancelled,
  applyLost,
  applyRefused,
  checkQuote,
  markApproved,
  mayResend,
  startOrder,
} from "@core/bookings/orders";
import type { OrderRecord } from "@core/bookings/orders";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import { rideCart } from "@core/ports/booking/rides";
import type { RideCtl, RideOption, RidePort } from "@core/ports/booking/rides";
import type { RideQuery } from "@core/ports/booking/verticals";
import { rideOptionLines } from "@core/rides/fares";
import {
  applyRidePlaced,
  applyRideStatus,
  cancelPlanLine,
  planRideCancel,
  stageOf,
} from "@core/rides/lifecycle";
import { RideReplica } from "@tests/helpers/ride-replica";
import type { RideFault } from "@tests/helpers/ride-replica";
import { createOlaPartnerPort } from "../port";

const now = Date.parse("2026-11-14T12:00:00Z");
const signedIn: RideCtl = {
  market: "in",
  signal: new AbortController().signal,
  accountToken: () => Promise.resolve("replica-user"),
};
const signedOut: RideCtl = {
  market: "in",
  signal: new AbortController().signal,
};
const query: RideQuery = {
  from: {
    address: "1 Sample Road, Bengaluru",
    point: { latitude: 12.97, longitude: 77.59 },
  },
  to: {
    address: "2 Example Road, Bengaluru",
    point: { latitude: 12.93, longitude: 77.61 },
  },
};

function setUp(faults: readonly RideFault[] = []) {
  const replica = new RideReplica({ now: () => now });
  replica.faults = new Set(faults);
  const port: RidePort = createOlaPartnerPort({
    env: { OLA_APP_TOKEN: "replica-app" },
    fetch: replica.fetch,
    now: () => now,
    routeFor: () => ({ model: "unused" }),
  });
  return { replica, port };
}

async function auto(port: RidePort, ctl: RideCtl = signedIn) {
  const found = (await port.options(query, ctl)).find(
    (one) => one.product.productId === "auto"
  );
  if (!found) throw new Error("no auto");
  return found;
}

async function requested(
  port: RidePort,
  option: RideOption
): Promise<OrderRecord> {
  const quote = await port.quote(rideCart(query, option), signedIn);
  const record = startOrder({
    id: "r1",
    ownerRef: "ref-a",
    supplier: "Ola",
    route: port.route,
    quote,
    now,
  });
  const approved = markApproved(record, quote.total, "k-1", now);
  try {
    const order = await port.request(
      { quote, approved: quote.total, idempotencyKey: "k-1" },
      signedIn
    );
    return applyRidePlaced(approved, order, option.fare, now);
  } catch (error) {
    if (error instanceof OrderRefusedError)
      return applyRefused(approved, error.refusal, now);
    return applyLost(approved, now);
  }
}

describe("ola-partner: request, track, cancel", () => {
  it("an upfront fare on their own account, one booking, and the trip tracked with Ola's share link", async () => {
    const { replica, port } = setUp();
    const option = await auto(port);
    expect(rideOptionLines(option)).toEqual([
      "Ola Auto: INR 195.00",
      "Driver about 3 min away",
      "Trip about 22 min",
      "Free to cancel until a driver is assigned (and for 3 min after a driver is assigned)",
      "Cancelling once a driver is assigned: INR 50.00",
    ]);
    expect(option.link).toContain(
      "https://olawebcdn.com/assets/ola-universal-link.html?"
    );
    let record = await requested(port, option);
    expect(checkQuote(record.quote)).toEqual([]);
    expect(record.status).toBe("placed");
    const create = replica.seen.find((one) =>
      one.url.endsWith("/v1.5/bookings/create")
    );
    expect(JSON.parse(create?.body ?? "{}")).toMatchObject({
      category: "auto",
      fare_id: "ola-fare-auto",
      pickup_mode: "now",
    });
    expect(create?.headers.authorization).toBe("Bearer replica-user");
    const id = record.orderId ?? "";
    const updates: (string | null)[] = [];
    const links: (string | undefined)[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- Each read follows the stage it set, in order. */
    for (const stage of ["assigned", "arrived", "started", "ended"] as const) {
      replica.advance(id, stage);
      const status = await port.status(id, signedIn);
      links.push(status?.shareLink);
      const read = applyRideStatus(record, status, now);
      record = read.record;
      updates.push(read.update);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(updates).toEqual([
      "Kiran is coming in a Green Bajaj RE, KA 01 SM 0002, about 4 min. Your code for the driver is 7314",
      "Kiran is here: Green Bajaj RE, KA 01 SM 0002. Your code for the driver is 7314",
      "You're on your way, about 4 min",
      "You've arrived. Fare INR 195.00",
    ]);
    expect(record.status).toBe("completed");
    expect(links[0]).toBe(`https://www.olacabs.com/track/${id}`);
  });

  it("cancels free before a driver (abort), and with the fee shown first after", async () => {
    const free = setUp();
    const first = await requested(free.port, await auto(free.port));
    expect(await free.port.cancelQuote(first.orderId ?? "", signedIn)).toEqual({
      possible: true,
      fee: { amountMinor: 0, currency: "INR" },
    });
    const aborted = await free.port.cancel(first.orderId ?? "", "c", signedIn);
    expect(aborted.state).toBe("cancelled");
    expect(
      free.replica.seen.some((one) => one.url.endsWith("/v1/bookings/abort"))
    ).toBe(true);

    const paid = setUp();
    const option = await auto(paid.port);
    let record = await requested(paid.port, option);
    const id = record.orderId ?? "";
    paid.replica.advance(id, "en_route");
    record = applyRideStatus(
      record,
      await paid.port.status(id, signedIn),
      now
    ).record;
    const plan = planRideCancel({
      record,
      can: paid.port.can,
      stage: stageOf(record.providerState),
      option,
      quoted: await paid.port.cancelQuote(id, signedIn),
    });
    expect(cancelPlanLine(plan, "Ola")).toBe(
      "Cancelling now costs INR 50.00. Cancel anyway?"
    );
    const after = await paid.port.cancel(id, "c", signedIn);
    expect(
      applyCancelled(
        record,
        after,
        now,
        plan.kind === "fee" ? plan.fee : undefined
      ).status
    ).toBe("cancelled");
    const sent = paid.replica.seen.find((one) =>
      one.url.endsWith("/v1/bookings/cancel")
    );
    expect(JSON.parse(sent?.body ?? "{}")).toEqual({
      booking_id: id,
      reason: "Changed my plans",
    });
  });
});

describe("ola-partner: faults", () => {
  it("without their Ola sign-in it shows ranges and never books", async () => {
    const { replica, port } = setUp();
    const option = await auto(port, signedOut);
    expect(option.fare).toEqual({
      kind: "range",
      low: { amountMinor: 18_000, currency: "INR" },
      high: { amountMinor: 21_000, currency: "INR" },
    });
    const quote = await port.quote(rideCart(query, option), signedOut);
    await expect(
      port.request(
        { quote, approved: quote.total, idempotencyKey: "k" },
        signedOut
      )
    ).rejects.toMatchObject({ refusal: "not_allowed" });
    expect(replica.trips).toHaveLength(0);
  });

  it("peak pricing is named before the yes; no cabs is shown and not booked", async () => {
    expect(rideOptionLines(await auto(setUp(["surge"]).port))[1]).toBe(
      "Busy-time price, already in the fare"
    );
    const none = setUp(["no_drivers"]);
    const option = await auto(none.port);
    expect(option.noCars).toBe(true);
    await expect(
      none.port.quote(rideCart(query, option), signedIn)
    ).rejects.toMatchObject({ refusal: "store_closed" });
  });

  it("an expired fare is a requote with nothing booked; a lost answer is never resent", async () => {
    const expired = setUp(["fare_expired"]);
    expect(
      (await requested(expired.port, await auto(expired.port))).status
    ).toBe("failed");
    expect(expired.replica.trips).toHaveLength(0);
    const lost = setUp(["lost_answer"]);
    const record = await requested(lost.port, await auto(lost.port));
    expect(record.status).toBe("unclear");
    expect(mayResend(record, lost.port.can)).toBe(false);
    expect(lost.replica.trips).toHaveLength(1);
  });

  it("a ride under way cannot be cancelled, a second booking is a duplicate, and a bill over the yes is chased", async () => {
    const { replica, port } = setUp(["final_over"]);
    const option = await auto(port);
    const record = await requested(port, option);
    expect((await requested(port, option)).status).toBe("unclear");
    expect(replica.trips).toHaveLength(1);
    const id = record.orderId ?? "";
    replica.advance(id, "started");
    await expect(port.cancel(id, "c", signedIn)).rejects.toMatchObject({
      refusal: "too_late",
    });
    replica.advance(id, "ended");
    expect(
      applyRideStatus(record, await port.status(id, signedIn), now).record
        .status
    ).toBe("issue");
  });
});
