/**
 * Two Shopify shops are two stores (cold audit 103, decision A2D6). Every Shopify shop numbers its
 * orders from #1001, and every one used to be kept as the store "shopify", so a second shop's #1001
 * folded into the first shop's order (pass 1 refused that fact, which left the second order not
 * followed at all). Now a Shopify order is kept under its shop's status host, `shopify:<host>`, and an
 * order already kept as "shopify" from before goes on taking its own shop's mail. Made-up shops.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "../../../ports/common";
import type { MailMessage } from "../../../ports/mail";
import { followFromMail } from "../desk";
import type { AfterSaleWorld, FollowedOrder } from "../desk";
import { foldOrder } from "../follow-ups";
import { kindByWords, orderMailQuestionId, readOrderMail } from "../order-mail";
import { proves } from "../proof";
import { storeById } from "../stores";
import { madeUpOrders, mailsOf } from "./fixtures";
import type { MadeUpOrder } from "./fixtures";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
/** The made-up Shopify shop, with its own status page. */
function shopifySample(): MadeUpOrder {
  const found = madeUpOrders.find((order) => order.store === "shopify");
  if (!found?.statusPage) throw new Error("fixture");
  return found;
}
const sample = shopifySample();

/** The same six mails from another shop with its own #1001. */
function otherShopMails(): MailMessage[] {
  return mailsOf({
    ...sample,
    sender: "Other Goods <store@othergoods.example>",
    statusPage: "https://www.othergoods.example/987654/orders/fedcba9876543210",
  }).map((mail) => Object.assign(mail, { id: `other-${mail.id}` }));
}

/** A world with their mailbox holding these mails, and a book in memory. */
function worldWith(mails: readonly MailMessage[], held: FollowedOrder[] = []) {
  const book = new Map(
    held.map((order) => [
      `${order.record.store}\n${order.record.orderId}`,
      order,
    ])
  );
  const world: AfterSaleWorld = {
    book: {
      find: (store, orderId) =>
        Promise.resolve(book.get(`${store}\n${orderId}`)),
      due: () => Promise.resolve([]),
      save: (order) => {
        book.set(`${order.record.store}\n${order.record.orderId}`, order);
        return Promise.resolve();
      },
      claim: () => Promise.resolve(true),
    },
    mailbox: {
      search: () => Promise.resolve(mails),
      read: (summary) =>
        Promise.resolve(mails.find((mail) => mail.id === summary.id)),
    },
    // The decision layer agrees with the words, sure enough to settle the kind.
    decide: (_questions, state) =>
      Promise.resolve([
        {
          id: orderMailQuestionId,
          value: kindByWords(state.mail ?? ""),
          probability: 0.95,
        },
      ]),
    parcels: { track: () => Promise.reject(new Error("no courier here")) },
    storeOrders: [],
    storeAccess: () => Promise.resolve(undefined),
    ctl,
    now: () => Date.parse("2026-11-08T10:00:00Z"),
    pacing: {
      mailsPerFollow: 20,
      lookFloorMinutes: 60,
      lookCeilingMinutes: 1440,
    },
  };
  return { world, book };
}

describe("a Shopify order, kept under its own shop (103)", () => {
  it("reads a shop's mail as that shop's, and resolves the key to the Shopify profile", () => {
    const [placed] = mailsOf(sample);
    if (!placed) throw new Error("fixture");
    const read = readOrderMail(placed);
    expect("none" in read ? read.none : read.store).toBe(
      "shopify:samplegoods.example"
    );
    expect(storeById("shopify:samplegoods.example")?.id).toBe("shopify");
    // A key that names no host is no store.
    expect(storeById("shopify:")).toBeUndefined();
    expect(storeById("shopify:not a host")).toBeUndefined();
    expect(storeById("shopify:x/../y")).toBeUndefined();
  });

  it("makes two records of two shops' #1001", async () => {
    const { world, book } = worldWith([
      ...mailsOf(sample),
      ...otherShopMails(),
    ]);
    const followed = await followFromMail(world, {});
    expect(followed.followed).toBe(true);
    expect([...book.keys()].toSorted()).toEqual([
      "shopify:othergoods.example\n1001",
      "shopify:samplegoods.example\n1001",
    ]);
    // Each holds its own shop's page, and the refund of the other shop proves nothing here.
    const other = book.get("shopify:othergoods.example\n1001")?.record;
    const own = book.get("shopify:samplegoods.example\n1001")?.record;
    expect(other?.statusPage).toContain("othergoods.example");
    expect(own?.statusPage).toContain("samplegoods.example");
  });

  it("follows one shop when asked for it by its key", async () => {
    const { world, book } = worldWith([
      ...mailsOf(sample),
      ...otherShopMails(),
    ]);
    await followFromMail(world, { store: "shopify:othergoods.example" });
    expect([...book.keys()]).toEqual(["shopify:othergoods.example\n1001"]);
  });

  it("goes on folding an order kept as 'shopify' from before, for its own shop only", async () => {
    const before = mailsOf(sample).slice(0, 2);
    const facts = before.map((mail) => {
      const read = readOrderMail(mail);
      if ("none" in read) throw new Error(read.none);
      // Kept as "shopify", as every Shopify order was before keys named the shop.
      return Object.assign(read, { kind: read.kindByWords, store: "shopify" });
    });
    const kept = foldOrder(facts);
    if (!kept) throw new Error("fixture");
    const { world, book } = worldWith(
      [...mailsOf(sample), ...otherShopMails()],
      [{ record: kept }]
    );
    const followed = await followFromMail(world, {});
    expect([...book.keys()].toSorted()).toEqual([
      "shopify\n1001",
      "shopify:othergoods.example\n1001",
    ]);
    // The old record took its own shop's later mails, the refund among them.
    const old = book.get("shopify\n1001")?.record;
    expect(old?.mailIds).toHaveLength(6);
    expect(old?.refunded).toBeDefined();
    // And a fact read now from its own shop still proves on it; the other shop's does not.
    const refundOwn = followed.followed
      ? followed.facts.find(
          (fact) =>
            fact.store === "shopify:samplegoods.example" &&
            fact.kind === "refund_issued"
        )
      : undefined;
    const refundOther = followed.followed
      ? followed.facts.find(
          (fact) =>
            fact.store === "shopify:othergoods.example" &&
            fact.kind === "refund_issued"
        )
      : undefined;
    if (!old || !refundOwn || !refundOther) throw new Error("fixture");
    expect(
      proves("refund", old, { kind: "mail", facts: refundOwn }).proven
    ).not.toBe("no");
    expect(
      proves("refund", old, { kind: "mail", facts: refundOther }).proven
    ).toBe("no");
  });
});
