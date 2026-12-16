/**
 * Rides on ONDC (TRV10) on the replica of our buyer-app client (round 2b, builder RD): search,
 * select and init for the seller's own price and cancel terms, confirm after a yes on the top of
 * the range, status and track with the driver, the auto's registration and the start code, a soft
 * cancel that prices it before the confirm cancel, and the faults. Made-up places, people and
 * vehicles; nothing reaches ONDC.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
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
import type { RideOption, RidePort } from "@core/ports/booking/rides";
import type { RideQuery } from "@core/ports/booking/verticals";
import type { Ctl } from "@core/ports/common";
import { rideOptionLines } from "@core/rides/fares";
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
import { cityCodeFor, createOndcMobilityPort } from "../port";

const now = Date.parse("2026-11-14T12:00:00Z");
const ctl: Ctl = { market: "in", signal: new AbortController().signal };
const rider = { firstName: "Asha", phone: "+919800000000" };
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
  const port: RidePort = createOndcMobilityPort({
    env: {
      ONDC_BAP_CLIENT_URL: "https://bap.replica.invalid/",
      ONDC_BAP_ID: "bap.example.invalid",
      ONDC_BAP_URI: "https://bap.example.invalid/beckn",
    },
    fetch: replica.fetch,
    now: () => now,
    routeFor: () => ({ model: "unused" }),
  });
  return { replica, port };
}

async function firstOption(port: RidePort) {
  const [option] = await port.options(query, ctl);
  if (!option) throw new Error("no option");
  return option;
}

async function requested(port: RidePort, option: RideOption) {
  const quote = await port.quote(rideCart(query, option), ctl);
  const record = startOrder({
    id: "r1",
    ownerRef: "ref-a",
    supplier: option.supplier,
    route: port.route,
    quote,
    now,
  });
  const approved = markApproved(record, quote.total, "k1", now);
  try {
    const order = await port.request(
      { quote, approved: quote.total, idempotencyKey: "k1", rider },
      ctl
    );
    return applyRidePlaced(approved, order, option.fare, now);
  } catch (error) {
    if (error instanceof OrderRefusedError)
      return applyRefused(approved, error.refusal, now);
    return applyLost(approved, now);
  }
}

describe("ondc-mobility: request, track, cancel", () => {
  it("prices the range and the cancel fees by stage, confirms once, and tracks to the end", async () => {
    const { replica, port } = setUp();
    const option = await firstOption(port);
    expect(option.supplier).toBe("Replica Yatri");
    expect(rideOptionLines(option)).toEqual([
      "Replica Yatri Auto Ride: about INR 136.00 to INR 176.00, you agree to up to INR 176.00",
      "Free to cancel until the driver is on the way",
      "Cancelling once the driver is on the way: INR 30.00",
      "Cancelling once the driver has arrived: INR 50.00",
      "Cancelling once the ride starts: 100% of the fare (up to INR 176.00)",
    ]);
    const search = z
      .object({
        context: z.object({
          domain: z.string(),
          location: z.object({ city: z.object({ code: z.string() }) }),
        }),
      })
      .parse(JSON.parse(replica.seen[0]?.body ?? "{}"));
    expect(search.context.domain).toBe("ONDC:TRV10");
    expect(search.context.location.city.code).toBe("std:080");

    let record: OrderRecord = await requested(port, option);
    expect(checkQuote(record.quote)).toEqual([]);
    expect(record.quote.total).toEqual({
      amountMinor: 17_600,
      currency: "INR",
    });
    expect(record.status).toBe("placed");
    expect(replica.seen.map((one) => new URL(one.url).pathname)).toEqual([
      "/search",
      "/select",
      "/init",
      "/confirm",
    ]);
    const confirm = z
      .object({
        message: z.object({
          order: z.object({
            fulfillments: z.array(z.object({ customer: z.json() })),
          }),
        }),
      })
      .parse(JSON.parse(replica.seen[3]?.body ?? "{}"));
    expect(confirm.message.order.fulfillments[0]?.customer).toEqual({
      person: { name: "Asha" },
      contact: { phone: "+919800000000" },
    });

    const id = record.orderId ?? "";
    const seller = replica.trips[0]?.id ?? "";
    const updates: (string | null)[] = [];
    const links: (string | undefined)[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- Each read follows the stage it set, in order. */
    for (const stage of [
      "assigned",
      "en_route",
      "arrived",
      "started",
      "ended",
    ] as const) {
      replica.advance(seller, stage);
      const status = await port.status(id, ctl);
      links.push(status?.shareLink);
      const read = applyRideStatus(record, status, now);
      record = read.record;
      updates.push(read.update);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(updates).toEqual([
      "Ravi is coming in a Bajaj RE, KA-01-SM-0001. Your code for the driver is 4821",
      null,
      "Ravi is here: Bajaj RE, KA-01-SM-0001. Your code for the driver is 4821",
      "You're on your way",
      "You've arrived. Fare INR 146.00",
    ]);
    expect(record.status).toBe("completed");
    expect(links[0]).toBe(`https://bpp.replica.invalid/track/${seller}`);
  });

  it("prices a cancel with a soft cancel first, and cancels only on the confirm", async () => {
    const { replica, port } = setUp();
    const option = await firstOption(port);
    let record = await requested(port, option);
    const id = record.orderId ?? "";
    replica.advance(replica.trips[0]?.id ?? "", "en_route");
    record = applyRideStatus(record, await port.status(id, ctl), now).record;
    const quoted = await port.cancelQuote(id, ctl);
    expect(replica.trips[0]?.stage).toBe("en_route");
    const plan = planRideCancel({
      record,
      can: port.can,
      stage: stageOf(record.providerState),
      option,
      quoted,
    });
    expect(cancelPlanLine(plan, "Replica Yatri")).toBe(
      "Cancelling now costs INR 30.00. Cancel anyway?"
    );
    const after = await port.cancel(id, "c1", ctl);
    const cancelled = applyCancelled(
      record,
      after,
      now,
      plan.kind === "fee" ? plan.fee : undefined
    );
    expect(cancelled.status).toBe("cancelled");
    expect(replica.trips[0]?.stage).toBe("cancelled");
  });
});

describe("ondc-mobility: faults", () => {
  it("a place no seller serves is refused as out of range", async () => {
    const { port } = setUp(["out_of_range"]);
    await expect(port.options(query, ctl)).rejects.toMatchObject({
      refusal: "out_of_range",
    });
  });

  it("no driver at select refuses the quote, and nothing is confirmed", async () => {
    const { replica, port } = setUp(["no_drivers"]);
    const option = await firstOption(port);
    await expect(
      port.quote(rideCart(query, option), ctl)
    ).rejects.toMatchObject({ refusal: "store_closed" });
    expect(replica.trips).toHaveLength(0);
  });

  it("night fare is named before the yes", async () => {
    const { port } = setUp(["surge"]);
    const option = await firstOption(port);
    expect(rideOptionLines(option).slice(0, 2)).toEqual([
      "Replica Yatri Auto Ride: about INR 204.00 to INR 264.00, you agree to up to INR 264.00",
      "Busy-time price ×1.5, already in the fare",
    ]);
  });

  it("a lost confirm is never sent again, and with nothing to list it is handed back", async () => {
    const { replica, port } = setUp(["lost_answer"]);
    const record = await requested(port, await firstOption(port));
    expect(record.status).toBe("unclear");
    expect(mayResend(record, port.can)).toBe(false);
    expect(await port.recent(ctl)).toEqual([]);
    // An empty list from a provider that cannot list proves nothing: the desk hands it back
    // (cold audit 24) and never reads it as below.
    expect(port.listsRecent).toBe(false);
    expect(applyRideReadBack(record, [], now).status).toBe("failed");
    expect(replica.trips).toHaveLength(1);
  });

  it("the driver cancelling says so, and a final fare above the range is chased", async () => {
    const one = setUp(["driver_cancels"]);
    const record = await requested(one.port, await firstOption(one.port));
    one.replica.advance(one.replica.trips[0]?.id ?? "", "cancelled");
    const read = applyRideStatus(
      record,
      await one.port.status(record.orderId ?? "", ctl),
      now
    );
    expect(read.update).toBe("Your driver cancelled. Want me to find another?");

    const two = setUp(["final_over", "no_cancel"]);
    const other = await requested(two.port, await firstOption(two.port));
    expect(await two.port.cancelQuote(other.orderId ?? "", ctl)).toEqual({
      possible: false,
      why: "too_late",
    });
    two.replica.advance(two.replica.trips[0]?.id ?? "", "ended");
    const end = applyRideStatus(
      other,
      await two.port.status(other.orderId ?? "", ctl),
      now
    );
    expect(end.record.status).toBe("issue");
  });

  it("knows the city codes it serves, and asks every city elsewhere", () => {
    expect(cityCodeFor({ latitude: 28.6, longitude: 77.2 })).toBe("std:011");
    expect(cityCodeFor({ latitude: 9.93, longitude: 76.27 })).toBe("std:0484");
    expect(cityCodeFor({ latitude: 26.9, longitude: 75.8 })).toBe("*");
  });
});
