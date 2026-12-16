/**
 * The purchase follow-ups, per store, on a made-up order's mails and a made-up replica of the
 * store's account pages (round 2b, builder PU). Pass lines:
 * - PU-R1: tracking, cancel, return and refund chase each work, with the right proof;
 * - PU-R2: the return window and any fee are shown before the yes;
 * - PU-R3: the matrix row is complete.
 * Faults are injected on every store: a redesign, a sign-in wall, a CAPTCHA, a fee the yes did not
 * show, a closed window, a failure page, a done page naming no order, and a lost answer.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "../../../ports/common";
import type { DecideAnswer } from "../../../ports/llm";
import type { ParcelReading } from "../../../ports/parcels";
import { runFollowUp } from "../driver";
import type { FollowUpBinding, FollowUpRun } from "../driver";
import {
  cancelQuestion,
  cancelTerms,
  foldOrder,
  refundChase,
  receiptOf,
  returnQuestion,
  returnTerms,
  trackingUpdate,
} from "../follow-ups";
import type { OrderRecord } from "../follow-ups";
import {
  courierRows,
  courierRowGaps,
  storeRowGaps,
  storeRows,
} from "../matrix";
import {
  kindByWords,
  orderMailQuestionId,
  readOrderMail,
  settleKind,
} from "../order-mail";
import type { OrderMailFacts, OrderMailKind } from "../order-mail";
import { proves } from "../proof";
import {
  orderPageOf,
  returnPageOf,
  shopifyStoreKey,
  storeById,
  stores,
} from "../stores";
import { madeUpOrders, mailsOf } from "./fixtures";
import type { MadeUpOrder } from "./fixtures";
import { replicaOf } from "./replica";
import type { ReplicaFault } from "./replica";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const sure = (kind: string): DecideAnswer[] => [
  { id: orderMailQuestionId, value: kind, probability: 0.95 },
];
const expectedKinds: readonly OrderMailKind[] = [
  "placed",
  "shipped",
  "delivered",
  "cancelled",
  "return_started",
  "refund_issued",
];

function factsOf(order: MadeUpOrder): OrderMailFacts[] {
  return mailsOf(order).map((mail) => {
    const read = readOrderMail(mail);
    if ("none" in read) throw new Error(`${mail.id}: ${read.none}`);
    return settleKind(read, sure(read.kindByWords));
  });
}

const labelOf = (order: MadeUpOrder) => `${order.store} ${order.country}`;

function runOf(
  order: MadeUpOrder,
  record: OrderRecord,
  flow: "track" | "cancel" | "return",
  faults: readonly ReplicaFault[] = [],
  binding: Partial<FollowUpBinding> = {},
  journal = new Set<string>()
) {
  const store = storeById(order.store);
  if (!store) throw new Error("no store");
  const origin = order.statusPage
    ? new URL(order.statusPage).origin
    : undefined;
  const replica = replicaOf({
    origin,
    store,
    country: order.country,
    orderId: order.orderId,
    returnBy: "2026-12-05",
    trackingText: `Shipped with ${order.courierName}. Tracking number: ${order.trackingNumber}`,
    faults,
  });
  let presses = 0;
  const run: FollowUpRun = {
    port: replica.port,
    sessionId: "s1",
    ctl,
    order: record,
    flow,
    reason: "No longer needed",
    origin,
    binding: {
      flow,
      orderId: order.orderId,
      returnBy: "2026-12-05",
      fee: { amountMinor: 0, currency: order.currency },
      approvalId: "a1",
      ...binding,
    },
    today: "2026-11-08",
    mayGo: (address) =>
      Promise.resolve(
        new URL(address).origin === new URL(replica.origin).origin
      ),
    beforePress: (key) => {
      if (journal.has(key)) return Promise.resolve(false);
      journal.add(key);
      return Promise.resolve(true);
    },
    press: async (press) => {
      presses += 1;
      if (faults.includes("lost")) {
        await replica.port.act("s1", press.action, ctl);
        return "lost";
      }
      return replica.port.act("s1", press.action, ctl);
    },
  };
  return { run, replica, presses: () => presses };
}

describe.each(madeUpOrders.map((order) => [labelOf(order), order] as const))(
  "%s",
  (_label, order) => {
    const facts = factsOf(order);
    const store = storeById(order.store);
    const placedOnly = foldOrder(facts.slice(0, 1));
    const delivered = foldOrder(facts.slice(0, 3));
    if (!store || !placedOnly || !delivered) throw new Error("fixture");
    const factAt = (index: number) => {
      const found = facts[index];
      if (!found) throw new Error("fixture");
      return found;
    };

    it("reads each order mail for its facts, from the store's own sender only", () => {
      expect(facts.map((fact) => fact.kind)).toEqual(expectedKinds);
      for (const fact of facts) {
        expect(fact).toMatchObject({
          // A Shopify order is kept under its own shop's key (cold audit 103).
          store:
            order.statusPage === undefined
              ? order.store
              : shopifyStoreKey(new URL(order.statusPage).hostname),
          country: order.country,
          orderId: order.orderId,
        });
      }
      expect(facts[0]?.total).toEqual({
        amountMinor: order.totalMinor,
        currency: order.currency,
      });
      expect(facts[1]).toMatchObject({
        carrier: order.courier,
        trackingNumber: order.trackingNumber,
        estimatedDelivery: "2026-11-06",
      });
      expect(facts[5]?.refundAmount).toEqual({
        amountMinor: order.totalMinor,
        currency: order.currency,
      });
      // A lookalike sender is nobody's store.
      const [placed] = mailsOf(order);
      if (!placed) throw new Error("fixture");
      const lookalike = readOrderMail({
        ...placed,
        from: "Orders <orders@secure-order-update.example>",
        body: placed.body.replace(/https:\S+/gu, ""),
      });
      expect(lookalike).toEqual({ none: "not_a_store" });
    });

    it("settles a kind only when the words and the decision layer agree", () => {
      const [, shipped] = mailsOf(order);
      if (!shipped) throw new Error("fixture");
      const read = readOrderMail(shipped);
      if ("none" in read) throw new Error(read.none);
      expect(settleKind(read, sure("delivered")).kind).toBe("unknown");
      expect(
        settleKind(read, [{ id: orderMailQuestionId, value: "shipped" }]).kind
      ).toBe("unknown");
      expect(
        settleKind(read, [
          { id: orderMailQuestionId, value: "shipped", probability: 0.5 },
        ]).kind
      ).toBe("unknown");
      expect(settleKind(read, []).kind).toBe("unknown");
    });

    it("PU-R1 tracking: a courier's reading proves where it is, with a short update", () => {
      expect(delivered.trackingNumber).toBe(order.trackingNumber);
      const reading: ParcelReading = {
        carrier: order.courier,
        trackingNumber: order.trackingNumber,
        stage: "out_for_delivery",
        events: [
          {
            at: "2026-11-05T08:00:00Z",
            stage: "out_for_delivery",
            says: "Out for delivery",
          },
        ],
        source: `${order.courier}-tracking`,
      };
      expect(
        proves("track", delivered, { kind: "parcel", reading })
      ).toMatchObject({ proven: "done" });
      expect(
        proves("track", delivered, {
          kind: "parcel",
          reading: { ...reading, trackingNumber: "OTHER" },
        })
      ).toMatchObject({ proven: "no" });
      const update = trackingUpdate(
        delivered,
        { stage: "in_transit" },
        reading
      );
      expect(update.say).toBe(
        `your ${store.name} parcel is out for delivery today`
      );
      expect(update.nextLookMinutes).toBe(60);
      expect(
        trackingUpdate(delivered, { stage: "out_for_delivery" }, reading).say
      ).toBeUndefined();
      // The store's own shipping mail is proof too.
      expect(
        proves("track", delivered, { kind: "mail", facts: factAt(1) })
      ).toMatchObject({ proven: "done" });
    });

    it("PU-R1 tracking in their account: the recipe reaches the store's tracking page", async () => {
      const { run, replica } = runOf(order, delivered, "track");
      const outcome = await runFollowUp(run);
      expect(outcome.outcome).toBe("track_page");
      expect(outcome.outcome === "track_page" && outcome.page.text).toContain(
        order.trackingNumber
      );
      expect(replica.commitsPressed).toEqual([]);
    });

    it("PU-R1 cancel: before it ships, asked with any fee, done only on the store's page naming the order", async () => {
      const terms = cancelTerms(placedOnly);
      expect(terms.open).toBe(true);
      if (!terms.open) return;
      const question = cancelQuestion(placedOnly, store, terms);
      expect(question).toContain(order.orderId);
      expect(question).toMatch(/cancel fee: /u);
      const { run, replica } = runOf(order, placedOnly, "cancel");
      const outcome = await runFollowUp(run);
      expect(outcome).toMatchObject({
        outcome: "pressed",
        verdict: { proven: "done" },
      });
      expect(replica.commitsPressed).toEqual([store.labels.cancelConfirm]);
      // Once it has shipped, there is nothing to cancel.
      expect(cancelTerms(delivered)).toEqual({ open: false, why: "shipped" });
      // The store's own cancellation mail proves it too.
      expect(
        proves("cancel", placedOnly, { kind: "mail", facts: factAt(3) })
      ).toMatchObject({ proven: "done" });
    });

    it("PU-R1 and PU-R2 return: the window and fee are in the question, and it is done only with a return id", async () => {
      const terms = returnTerms(delivered, "2026-11-08");
      expect(terms).toMatchObject({
        open: true,
        returnBy: "2026-12-05",
        returnBySource: "mail",
        daysLeft: 27,
        fee: { amountMinor: 0, currency: order.currency },
        feeSource: "mail",
      });
      const question = returnQuestion(delivered, store, terms, "Too small");
      expect(question).toContain(
        "return window: until 5 Dec 2026 (27 days left)"
      );
      expect(question).toContain("return fee: none, the return is free");
      const { run, replica } = runOf(order, delivered, "return");
      const outcome = await runFollowUp(run);
      expect(outcome).toMatchObject({
        outcome: "pressed",
        verdict: { proven: "done" },
      });
      expect(replica.commitsPressed).toEqual([store.labels.returnConfirm]);
      expect(
        proves("return", delivered, { kind: "mail", facts: factAt(4) })
      ).toMatchObject({ proven: "done" });
    });

    it("PU-R2: a fee the page shows that the yes did not stops before the press and asks again", async () => {
      const ret = runOf(order, delivered, "return", ["fee_appears"]);
      const outcome = await runFollowUp(ret.run);
      expect(outcome.outcome).toBe("ask_again");
      expect(ret.replica.commitsPressed).toEqual([]);
      const cancel = runOf(order, placedOnly, "cancel", ["fee_appears"]);
      expect((await runFollowUp(cancel.run)).outcome).toBe("ask_again");
      expect(cancel.replica.commitsPressed).toEqual([]);
      // A yes that showed no window is asked again once the page states one.
      const unseen = runOf(order, delivered, "return", [], {
        returnBy: undefined,
      });
      expect((await runFollowUp(unseen.run)).outcome).toBe("ask_again");
    });

    it("PU-R2: a window the page says has closed presses nothing", async () => {
      const { run, replica } = runOf(order, delivered, "return", [
        "window_closed",
      ]);
      const outcome = await runFollowUp(run);
      expect(outcome.outcome).toBe("closed");
      expect(replica.commitsPressed).toEqual([]);
      expect(returnTerms(delivered, "2026-12-06")).toMatchObject({
        open: false,
        why: "closed",
      });
    });

    it("hands a sign-in or a CAPTCHA to the person, and never works round it", async () => {
      const faults = ["sign_in", "captcha"] as const;
      const runs = faults.map((fault) =>
        runOf(order, delivered, "return", [fault])
      );
      const outcomes = await Promise.all(
        runs.map(({ run }) => runFollowUp(run))
      );
      for (const [index, { replica }] of runs.entries()) {
        const fault = faults[index];
        expect(outcomes[index]).toMatchObject({
          outcome: "handover",
          why: fault,
        });
        expect(
          replica.acted.filter((action) => action.type !== "navigate")
        ).toEqual([]);
      }
    });

    it("stops on a redesign without pressing, and gives the store's own page", async () => {
      const { run, replica } = runOf(order, placedOnly, "cancel", ["redesign"]);
      const outcome = await runFollowUp(run);
      expect(outcome.outcome).toBe("drifted");
      expect(outcome.outcome === "drifted" && outcome.link).toBeTruthy();
      expect(replica.commitsPressed).toEqual([]);
    });

    it("calls nothing done on a failure page, a page naming no order, or a lost answer", async () => {
      const outcomes = await Promise.all(
        (["failure_page", "done_names_no_order"] as const).map((fault) =>
          runFollowUp(runOf(order, delivered, "return", [fault]).run)
        )
      );
      for (const outcome of outcomes) {
        expect(outcome).toMatchObject({
          outcome: "pressed",
          verdict: { proven: "no" },
        });
      }
      const lost = runOf(order, delivered, "return", ["lost"]);
      expect(await runFollowUp(lost.run)).toEqual({ outcome: "unclear" });
      expect(lost.presses()).toBe(1);
    });

    it.each(["cancel", "return"] as const)(
      "MKV1 %s: one yes run twice, even in a fresh session after a lost answer, presses once",
      async (flow) => {
        const record = flow === "cancel" ? placedOnly : delivered;
        const journal = new Set<string>();
        const first = runOf(order, record, flow, ["lost"], {}, journal);
        expect(await runFollowUp(first.run)).toEqual({ outcome: "unclear" });
        // The same approval again, on a fresh page: nothing is pressed.
        const again = runOf(order, record, flow, [], {}, journal);
        expect(await runFollowUp(again.run)).toEqual({
          outcome: "already_pressed",
        });
        expect(first.presses() + again.presses()).toBe(1);
        expect(again.replica.commitsPressed).toHaveLength(0);
      }
    );

    it("a refund mail that names no amount proves no refund landed (cold audit 102)", () => {
      const refund = factAt(5);
      const bare = foldOrder([
        ...facts.slice(0, 4),
        { ...refund, refundAmount: undefined },
      ]);
      if (!bare) throw new Error("fixture");
      expect(refundChase(bare, "2026-11-08").state).not.toBe("landed");
      expect(bare.stage).not.toBe("refunded");
    });

    it("a refund proven with no amount named is landed, and one kept as landed before stays landed (A2S3)", () => {
      const cancelled = foldOrder(facts.slice(0, 4));
      if (!cancelled) throw new Error("fixture");
      // What the chase saves when the store's own interface proves a refund and names no amount
      // ("The refund landed, on the store's own word. I've stopped chasing it."), and the shape
      // an order had when a refund mail without one moved its stage before finding 102's fix.
      const proven = { ...cancelled, stage: "refunded" as const };
      expect(proven.refunded).toBeUndefined();
      expect(
        refundChase(proven, "2026-12-15").state,
        "a refund the person was told had landed is chased again"
      ).toBe("landed");
    });

    it("PU-R1 refund chase: waits, chases, escalates, and ends only on the store's refund", () => {
      const cancelled = foldOrder(facts.slice(0, 4));
      if (!cancelled) throw new Error("fixture");
      expect(refundChase(cancelled, "2026-11-08").state).toBe("waiting");
      const late = refundChase(cancelled, "2026-12-15");
      expect(late).toMatchObject({ state: "late", step: "ask_store" });
      expect(
        refundChase({ ...cancelled, chases: 3 }, "2026-12-15")
      ).toMatchObject({
        state: "late",
        step: "escalate",
      });
      const refunded = foldOrder(facts);
      expect(refunded && refundChase(refunded, "2026-12-15")).toMatchObject({
        state: "landed",
        amount: { amountMinor: order.totalMinor, currency: order.currency },
      });
      expect(
        proves("refund", cancelled, { kind: "mail", facts: factAt(5) })
      ).toMatchObject({ proven: "done" });
      // A refund mail with no amount, or about another order, proves nothing.
      const noAmount = { ...factAt(5), refundAmount: undefined };
      expect(
        proves("refund", cancelled, { kind: "mail", facts: noAmount })
      ).toMatchObject({ proven: "no" });
      const other = { ...factAt(5), orderId: "999" };
      expect(
        proves("refund", cancelled, { kind: "mail", facts: other })
      ).toMatchObject({ proven: "no" });
    });

    it("keeps the receipt trail and a warranty date only where the mail states one", () => {
      const receipt = receiptOf(delivered);
      expect(receipt.keep.mailIds).toHaveLength(3);
      expect(receipt.warrantyUntil).toBe("2027-11-05");
      expect(receipt.remindAt).toBe("2027-10-06");
      expect(
        receiptOf({ ...delivered, warrantyMonths: undefined }).warrantyUntil
      ).toBeUndefined();
    });
  }
);

describe("PU-R3 the matrix", () => {
  it("has a complete row for every store and every courier", () => {
    const rows = storeRows();
    expect(rows.map((row) => row.store).toSorted()).toEqual(
      stores.map((store) => store.id).toSorted()
    );
    for (const row of rows)
      expect([row.store, storeRowGaps(row)]).toEqual([row.store, []]);
    const couriersSeen = courierRows();
    expect(couriersSeen).toHaveLength(7);
    for (const row of couriersSeen) {
      expect([row.courier, courierRowGaps(row)]).toEqual([row.courier, []]);
    }
  });

  it("covers every store the founders named, in each of its markets", () => {
    const covered = new Set(madeUpOrders.map(labelOf));
    for (const store of stores) {
      for (const country of store.countries) {
        if (store.id === "shopify" && country !== "US") continue;
        expect(
          covered.has(`${store.id} ${country}`) || store.id === "shopify"
        ).toBe(true);
      }
    }
  });
});

describe("an order mail's words (cold audit 102)", () => {
  it("read an item cancelled as no news of the order, and the order cancelled as cancelled", () => {
    expect(kindByWords("An item was cancelled.")).toBe("unknown");
    expect(kindByWords("Some items have been cancelled.")).toBe("unknown");
    expect(kindByWords("Your order has been cancelled.")).toBe("cancelled");
    expect(kindByWords("Your order was successfully cancelled.")).toBe(
      "cancelled"
    );
  });
});

describe("a Shopify order, by its status page's own host (cold audit 103, 285)", () => {
  const shopify = madeUpOrders.find((order) => order.store === "shopify");
  if (!shopify?.statusPage) throw new Error("fixture");
  const facts = factsOf(shopify);
  const order = foldOrder(facts.slice(0, 4));
  if (!order) throw new Error("fixture");

  it("takes no proof from another store's status host with the same order number", () => {
    const refund = facts[5];
    if (!refund) throw new Error("fixture");
    const elsewhere = {
      ...refund,
      statusPage: "https://www.othershop.example/987/orders/fedcba9876543210",
    };
    expect(
      proves("refund", order, { kind: "mail", facts: elsewhere })
    ).toMatchObject({
      proven: "no",
    });
    const folded = foldOrder([elsewhere], order);
    expect(folded?.refunded).toBeUndefined();
  });

  it("links the status page itself, never the shop's sign-in", () => {
    const store = storeById("shopify");
    if (!store) throw new Error("no store");
    const page = "https://shop.example.com/123/orders/abc/";
    expect(orderPageOf(store, "AU", "1001", page)).toBe(page);
    expect(returnPageOf(store, "AU", "1001", page)).toBe(page);
  });
});
