/**
 * The order tools through chat's own calls (field round 2, C1; decisions ORT2, ORT3, ORT6): food on
 * the simulated provider's replica, priced, asked, placed, tracked and cancelled. What is under
 * test is the tool layer: every place, cancel and issue asks always, in words built from the call
 * (store, items, total, check; or the fee), a yes that does not cover the quote orders nothing, a
 * second yes orders nothing again, and each look tells a change once and sets one next look. Made
 * up stores and items; nothing reaches a provider.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MemoryBookingLedger } from "@core/bookings/ledger";
import type { db } from "@db";
import { OrderDesk } from "@core/bookings/order-desk";
import type { OrderRecord } from "@core/bookings/orders";
import type { OnDemandPort } from "@core/ports/booking/on-demand";
import { OnDemandReplica } from "@tests/helpers/on-demand-replica";
import { toolContextFor } from "@tests/helpers/tool-context";
import { simulatedOrdersDefinition } from "@adapters/food/simulated-orders/definition";
import { onDemandOrders } from "@config/settings";
import type { followOrder } from "@agent/lib/orders/follow";

interface World {
  replica?: OnDemandReplica;
  port?: OnDemandPort;
  ledger?: MemoryBookingLedger;
  follows: number[];
  /** A spend limit's stop, when the test sets one. */
  stop?: string | undefined;
  recorded: { amountMinor: number; currency: string; status: string }[];
}
const world = vi.hoisted((): World => ({ follows: [], recorded: [] }));

/** What a tool declares it asks, as `slotApproval` takes it. */
interface Asking {
  readonly always: boolean;
  readonly ask: (input: never, notes: string) => string;
}

function replica() {
  if (!world.replica) throw new Error("no replica");
  return world.replica;
}

vi.mock("@db", () => ({ db: {} }));
// The test's one ledger stands in for the database's.
vi.mock("@db/services/bookings", () => ({
  DbBookingLedger: vi.fn<() => MemoryBookingLedger | undefined>(
    function ledger() {
      return world.ledger;
    }
  ),
}));
vi.mock("@agent/lib/commerce/buyer", () => ({
  buyerOf: () => ({ turn: {}, userId: "person-1" }),
}));
// Their limits and a circle's cap, as one stop (`spendStops`); the cap itself is tested on real SQL
// in `tests/agent/circles/spend-cap-coverage.test.ts`.
vi.mock("@agent/lib/commerce/limits", () => ({
  spendLimitStop: () => Promise.resolve(world.stop),
  spendStops: (input: { readonly nothing: string }) =>
    Promise.resolve(
      world.stop === undefined
        ? undefined
        : { why: "spend_limit", say: `${world.stop}. ${input.nothing}` }
    ),
}));
vi.mock("@db/services/purchases", () => ({
  recordPurchase: (
    _database: typeof db,
    row: { amountMinor: number; currency: string; status: string }
  ) => {
    world.recorded.push({
      amountMinor: row.amountMinor,
      currency: row.currency,
      status: row.status,
    });
    return Promise.resolve(row);
  },
}));
vi.mock("@agent/lib/messaging/dataflow", () => ({
  noteFlowPartner: () => Promise.resolve(),
}));
// The tools table lists these rows only once the integrator lands them: the approval is
// read here as the tool declares it, always asking with words from the call.
vi.mock("@agent/lib/messaging/taint", () => ({
  slotApproval: (tool: string, asking: Asking) => ({ tool, ...asking }),
}));
vi.mock("@agent/lib/orders/follow", () => ({
  followOrder: (...args: Parameters<typeof followOrder>) => {
    const [, , , now, nextAt] = args;
    if (nextAt !== null) world.follows.push(nextAt ?? now);
    return Promise.resolve();
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        onDemand: (vertical: string) =>
          Promise.resolve(vertical === "food" ? [world.port] : []),
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
      routing: { market: "us" },
    }),
}));

const tools = await import("@agent/lib/orders/tools");
const { orderTools, placeQuestion, cancelQuestion } = tools;

const context = (callId: string) => toolContextFor({ callId });

beforeEach(() => {
  const made = new OnDemandReplica();
  world.replica = made;
  world.port = simulatedOrdersDefinition().create({
    env: {},
    fetch: made.fetch,
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
  world.ledger = new MemoryBookingLedger();
  world.follows = [];
  world.stop = undefined;
  world.recorded = [];
});

interface ForTheYes {
  order_id: string;
  store: string;
  items: string[];
  total_minor: number;
  currency: string;
  check: string;
}

async function quoteCurry(): Promise<ForTheYes> {
  const quoted = await tools.orderQuote.execute(
    {
      vertical: "food",
      provider: world.port?.provider ?? "",
      store_id: "st-curry",
      items: [
        { item_id: "it-paneer", name: "Paneer tikka", quantity: 1 },
        { item_id: "it-naan", name: "Garlic naan", quantity: 2 },
      ],
      address: "1 Sample Street",
    },
    context("quote-1")
  );
  if (!("for_the_yes" in quoted)) throw new Error("not quoted");
  return quoted.for_the_yes;
}

describe("ORT the commit gate on the order tools", () => {
  it("every tool that orders, cancels or reports asks, always, and nothing else does", () => {
    const asking = Object.entries(orderTools.interactive).filter(
      ([, tool]) => "approval" in tool && tool.approval !== undefined
    );
    expect(asking.map(([name]) => name).toSorted()).toEqual([
      "order_cancel",
      "order_issue",
      "order_place",
    ]);
    for (const [, tool] of asking) {
      expect(tool.approval).toMatchObject({ always: true });
    }
    expect(Object.keys(orderTools["scheduled-worker"])).toEqual([
      "order_track",
    ]);
  });

  it("the place question names the store, every item, the total and the check, from the call", async () => {
    const yes = await quoteCurry();
    const asked = placeQuestion(yes);
    expect(asked).toContain("Sample Curry House");
    expect(asked).toContain("1 × Paneer tikka, 2 × Garlic naan");
    expect(asked).toMatch(/Total USD \d+\.\d{2}/u);
    expect(asked).toContain(`check ${yes.check}`);
    expect(
      cancelQuestion({
        order_id: "o",
        store: "Sample Curry House",
        fee_minor: 300,
        currency: "USD",
      })
    ).toBe("Cancel Sample Curry House? It costs USD 3.00.");
    // Quoting ordered nothing.
    expect(replica().orders).toHaveLength(0);
  });

  it("0 orders on a yes that is not the quote's; one order on the yes that is, and never a second", async () => {
    const yes = await quoteCurry();
    for (const wrong of [
      { ...yes, total_minor: yes.total_minor - 1 },
      { ...yes, items: ["2 × Paneer tikka"] },
      { ...yes, check: "0000000000" },
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one wrong yes at a time.
      const result = await tools.orderPlace.execute(wrong, context("place-x"));
      expect(result).toMatchObject({ done: "not_yet" });
    }
    expect(replica().orders).toHaveLength(0);

    const placed = await tools.orderPlace.execute(yes, context("place-1"));
    expect(placed).toMatchObject({ done: "placed" });
    expect(world.follows).toHaveLength(1);
    const again = await tools.orderPlace.execute(yes, context("place-2"));
    expect(again).toMatchObject({ done: "already" });
    expect(replica().orders).toHaveLength(1);
  });

  // Finding 36 (cold audit, 2026-11-18): "A limit only ever stops a purchase" held for bookings and
  // mandates, not for an order, which neither checked their limits nor counted against them.
  it("orders nothing past their spend limit, and an order placed counts against it", async () => {
    const yes = await quoteCurry();
    world.stop = "That is over your daily limit";
    const stopped = await tools.orderPlace.execute(yes, context("place-1"));
    expect(stopped).toMatchObject({ done: "not_done" });
    expect(replica().orders).toHaveLength(0);
    expect(world.recorded).toEqual([]);
    world.stop = undefined;
    const placed = await tools.orderPlace.execute(yes, context("place-2"));
    expect(placed).toMatchObject({ done: "placed" });
    expect(world.recorded).toEqual([
      {
        amountMinor: yes.total_minor,
        currency: yes.currency,
        status: "placed",
      },
    ]);
  });

  // Finding 279 (cold audit, 2026-11-18): "I'm taking it up with them" when nothing reports or
  // follows an overcharge.
  it("says an overcharge plainly and offers to report it, promising nothing more", async () => {
    const yes = await quoteCurry();
    await tools.orderPlace.execute(yes, context("place-1"));
    const [record] = (await world.ledger?.recordsOf("person-1")) ?? [];
    if (!record) throw new Error("No order on the ledger.");
    const place = vi.spyOn(OrderDesk.prototype, "place").mockResolvedValue({
      kind: "overcharged",
      // SAFETY: the order this very test placed a moment ago, read back from the ledger.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- placed just above.
      record: record as OrderRecord,
    });
    try {
      const said = await tools.orderPlace.execute(yes, context("place-2"));
      const { done, say } = z
        .object({ done: z.string(), say: z.string() })
        .parse(said);
      expect(done).toBe("overcharged");
      expect(say).not.toMatch(/taking it up/iu);
      expect(say).toContain("offer to report it to the provider");
    } finally {
      place.mockRestore();
    }
  });

  it("tracks with one update per change, and cancels only on a yes to the fee", async () => {
    const yes = await quoteCurry();
    await tools.orderPlace.execute(yes, context("place-1"));
    const orderId = replica().orders[0]?.orderId ?? "";
    replica().advance(orderId, "accepted");
    const first = await tools.orderTrack.execute(
      { order_id: yes.order_id, cancel_terms: true },
      context("track-1")
    );
    const second = await tools.orderTrack.execute(
      { order_id: yes.order_id, cancel_terms: false },
      context("track-2")
    );
    expect(z.object({ update: z.string() }).parse(first).update).toMatch(
      /has your order/u
    );
    expect(second).toMatchObject({ update: null });
    // Each look sets the next one, on the food cadence.
    expect(world.follows.length).toBe(3);
    const cadence = (world.follows.at(-1) ?? 0) - Date.now();
    expect(cadence).toBeLessThanOrEqual(
      onDemandOrders.checkMinutes.food * 60_000
    );

    const terms = z
      .object({
        cancel: z.object({
          fee_minor: z.number(),
          currency: z.string().optional(),
        }),
      })
      .parse(first).cancel;
    const cancelled = await tools.orderCancel.execute(
      {
        order_id: yes.order_id,
        store: yes.store,
        fee_minor: terms.fee_minor,
        currency: terms.currency,
      },
      context("cancel-1")
    );
    expect(cancelled).toMatchObject({ done: "cancelled" });
    expect(replica().orders[0]?.state).toBe("cancelled");
  });
});
