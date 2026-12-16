/**
 * ONDC as a buyer app against a fake network built from ONDC's public specification (GRQ11): a
 * gateway, two seller apps and a registry, each signing with its own Ed25519 key. Our requests must
 * verify with our key; answers are kept only when they verify against the registry's key for the
 * seller the context names. Made-up sellers, items and people.
 */
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import {
  applyPlaced,
  applyTracked,
  checkQuote,
  markApproved,
  mayPlace,
  startOrder,
} from "@core/bookings/orders";
import type { Ctl } from "@core/ports/common";
import { ondcDefinition } from "../definition";
import { OndcInbox } from "../inbox";
import {
  authorizationFor,
  parseAuthorization,
  privateKeyOf,
  publicKeyOf,
  verifies,
} from "../signing";
import { stateOf } from "../port";

function keys() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const seed = Buffer.from(
    privateKey.export({ format: "jwk" }).d ?? "",
    "base64url"
  ).toString("base64");
  const pub = Buffer.from(
    publicKey.export({ format: "jwk" }).x ?? "",
    "base64url"
  ).toString("base64");
  return { seed, pub };
}

const now = Date.parse("2026-11-14T06:00:00Z");
const ctl: Ctl = { market: "in", signal: new AbortController().signal };
const to = {
  address: "Flat 2, 1 Sample Road, Bengaluru 560001",
  point: { latitude: 12.97, longitude: 77.59 },
};
const me = keys();
const sellerA = keys();
const sellerB = keys();
const env = {
  ONDC_SUBSCRIBER_ID: "buyer.example.invalid",
  ONDC_UNIQUE_KEY_ID: "uk-buyer",
  ONDC_SIGNING_PRIVATE_KEY: me.seed,
  ONDC_BAP_URI: "https://buyer.example.invalid/ondc",
};

const registry = new Map([
  ["buyer.example.invalid|uk-buyer", me.pub],
  ["seller-a.example.invalid|uk-a", sellerA.pub],
  ["seller-b.example.invalid|uk-b", sellerB.pub],
]);

const jsonValue: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValue),
    z.record(z.string(), jsonValue),
  ])
);
const lineSchema = z.object({
  id: z.string(),
  quantity: z.object({ count: z.number() }),
});
/** A request on the fake network, read as a seller app would. */
const becknRequest = z.object({
  context: z.looseObject({ action: z.string() }),
  message: z.looseObject({
    order: z
      .looseObject({
        id: z.string().optional(),
        items: z.array(z.looseObject(lineSchema.shape)).optional(),
        quote: jsonValue.optional(),
        payment: jsonValue.optional(),
      })
      .optional(),
    order_id: z.string().optional(),
  }),
});
type BecknRequest = z.infer<typeof becknRequest>;

const answerTo = (bpp: string) =>
  JSON.stringify({
    context: {
      action: "on_select",
      transaction_id: "t1",
      message_id: "m1",
      bpp_id: bpp,
    },
    message: {},
  });

function catalogOf(
  name: string,
  items: readonly [string, string, string, string][]
) {
  return {
    catalog: {
      "bpp/providers": [
        {
          id: `p-${name}`,
          descriptor: { name },
          locations: [{ id: "loc1" }],
          items: items.map(([id, label, price, count]) => ({
            id,
            descriptor: { name: label },
            price: { currency: "INR", value: price },
            quantity: { available: { count } },
            location_id: "loc1",
          })),
        },
      ],
    },
  };
}

function setUp(
  options: { forge?: boolean; outOfStock?: boolean; moveTotal?: boolean } = {}
) {
  const inbox = new OndcInbox({
    now: () => now,
    lookup: (subscriber, ukid) =>
      Promise.resolve(registry.get(`${subscriber}|${ukid}`) ?? null),
  });
  const wire: { url: string; body: BecknRequest; verified: boolean }[] = [];
  const orders = new Map<string, string>();
  const reply = (
    sellerId: string,
    seed: string,
    ukid: string,
    request: BecknRequest,
    answer: { message: JsonObject } | { error: JsonObject }
  ) => {
    const body = JSON.stringify({
      context: {
        ...request.context,
        action: `on_${request.context.action}`,
        bpp_id: sellerId,
        bpp_uri: `https://${sellerId}/bpp`,
      },
      ...answer,
    });
    const auth = authorizationFor(
      {
        subscriberId: sellerId,
        uniqueKeyId: ukid,
        privateKey: privateKeyOf(seed),
      },
      body,
      now / 1000
    );
    setTimeout(() => void inbox.receive(body, auth), 1);
  };
  const breakup = (
    lines: { id: string; name: string; count: number; unit: number }[]
  ) => {
    const items = lines.map((line) => ({
      "@ondc/org/item_id": line.id,
      "@ondc/org/item_quantity": { count: line.count },
      "@ondc/org/title_type": "item",
      title: line.name,
      price: { currency: "INR", value: (line.unit * line.count).toFixed(2) },
      item: { price: { currency: "INR", value: line.unit.toFixed(2) } },
    }));
    const subtotal = lines.reduce(
      (sum, line) => sum + line.unit * line.count,
      0
    );
    const total = subtotal + 25 + 3.6 - 5 + (options.moveTotal ? 10 : 0);
    return {
      price: { currency: "INR", value: total.toFixed(2) },
      breakup: [
        ...items,
        {
          "@ondc/org/item_id": "f1",
          "@ondc/org/title_type": "delivery",
          title: "Delivery charges",
          price: {
            currency: "INR",
            value: options.moveTotal ? "35.00" : "25.00",
          },
        },
        {
          "@ondc/org/item_id": "f1",
          "@ondc/org/title_type": "tax",
          title: "Tax",
          price: { currency: "INR", value: "3.60" },
        },
        {
          "@ondc/org/item_id": "x",
          "@ondc/org/title_type": "discount",
          title: "Offer",
          price: { currency: "INR", value: "-5.00" },
        },
      ],
    };
  };
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const raw = await request.text();
    const header = parseAuthorization(
      request.headers.get("authorization") ?? ""
    );
    const verified =
      header !== null && verifies(header, raw, publicKeyOf(me.pub), now / 1000);
    const body = becknRequest.parse(JSON.parse(raw));
    wire.push({ url: request.url, body, verified });
    if (!verified)
      return Response.json(
        { message: { ack: { status: "NACK" } } },
        { status: 401 }
      );
    const url = new URL(request.url);
    const { action } = body.context;
    const items = body.message.order?.items ?? [];
    if (url.host === "staging.gateway.proteantech.in" && action === "search") {
      reply("seller-a.example.invalid", sellerA.seed, "uk-a", body, {
        message: catalogOf("Sample Kirana", [
          ["i-milk", "Sample Toned Milk 500 ml", "29.00", "40"],
          ["i-ghee", "Sample Ghee 1 L", "650.00", "0"],
        ]),
      });
      // Seller B signs with the wrong key, or a forger claims to be seller B.
      reply(
        "seller-b.example.invalid",
        options.forge ? sellerA.seed : sellerB.seed,
        "uk-b",
        body,
        {
          message: catalogOf("Sample Mart", [
            ["b-milk", "Sample Milk 500 ml", "28.00", "9"],
          ]),
        }
      );
    } else if (action === "select") {
      if (options.outOfStock)
        reply("seller-a.example.invalid", sellerA.seed, "uk-a", body, {
          error: {
            type: "DOMAIN-ERROR",
            code: "40002",
            message: "Item out of stock",
          },
        });
      else
        reply("seller-a.example.invalid", sellerA.seed, "uk-a", body, {
          message: {
            order: {
              fulfillments: [{ id: "f1", "@ondc/org/TAT": "PT30M" }],
              quote: breakup(
                items.map((item) => ({
                  id: item.id,
                  name: "Sample Toned Milk 500 ml",
                  count: item.quantity.count,
                  unit: 29,
                }))
              ),
            },
          },
        });
    } else if (action === "init") {
      reply("seller-a.example.invalid", sellerA.seed, "uk-a", body, {
        message: {
          order: {
            quote: breakup(
              items.map((item) => ({
                id: item.id,
                name: "Sample Toned Milk 500 ml",
                count: item.quantity.count,
                unit: 29,
              }))
            ),
          },
        },
      });
    } else if (action === "confirm") {
      const id = body.message.order?.id ?? "";
      orders.set(id, "Accepted");
      reply("seller-a.example.invalid", sellerA.seed, "uk-a", body, {
        message: {
          order: {
            id,
            state: "Accepted",
            quote: body.message.order?.quote ?? null,
          },
        },
      });
    } else if (action === "status") {
      const id = body.message.order_id ?? "";
      reply("seller-a.example.invalid", sellerA.seed, "uk-a", body, {
        message: {
          order: {
            id,
            state: orders.get(id) ?? "Accepted",
            fulfillments: [
              {
                state: {
                  descriptor: {
                    code:
                      orders.get(id) === "Completed"
                        ? "Order-delivered"
                        : "Out-for-delivery",
                  },
                },
              },
            ],
          },
        },
      });
    } else if (action === "cancel") {
      const id = body.message.order_id ?? "";
      orders.set(id, "Cancelled");
      reply("seller-a.example.invalid", sellerA.seed, "uk-a", body, {
        message: { order: { id, state: "Cancelled" } },
      });
    }
    return Response.json({ message: { ack: { status: "ACK" } } });
  };
  const port = ondcDefinition({
    inbox,
    contact: () =>
      Promise.resolve({ name: "Sample Person", phone: "9000000000" }),
    windowsMs: { search: 30, answer: 500 },
  }).create({
    env,
    fetch,
    now: () => now,
    routeFor: () => ({ model: "unused" }),
  });
  return { port, wire, orders, inbox };
}

async function quoted(port: ReturnType<typeof setUp>["port"]) {
  const [store] = await port.search(
    { items: ["milk"], to, maxResults: 5 },
    ctl
  );
  if (!store) throw new Error("no store");
  const quote = await port.quote(
    {
      vertical: "grocery",
      storeId: store.storeId,
      lines: [{ itemId: "i-milk", name: "Milk", quantity: 2 }],
      to,
    },
    ctl
  );
  return startOrder({
    id: "o1",
    ownerRef: "ref",
    supplier: port.supplier,
    route: port.route,
    quote,
    now,
  });
}

describe("GR ONDC buyer app on a fake network", () => {
  it("signs every request so it verifies with our registered key, and keeps only verified catalogues", async () => {
    const { port, wire } = setUp({ forge: true });
    const stores = await port.search(
      { items: ["milk"], to, maxResults: 5 },
      ctl
    );
    expect(stores.map((store) => store.name)).toEqual(["Sample Kirana"]);
    expect(wire.every((call) => call.verified)).toBe(true);
    const context = wire[0]?.body.context;
    expect(context).toMatchObject({
      domain: "ONDC:RET10",
      action: "search",
      core_version: "1.2.0",
      country: "IND",
      bap_id: env.ONDC_SUBSCRIBER_ID,
    });
    expect(JSON.stringify(wire[0]?.body.message)).toContain(
      '"area_code":"560001"'
    );
  });

  it("gathers every honest seller's catalogue, with stock read as available or not", async () => {
    const { port } = setUp();
    const stores = await port.search(
      { items: ["milk"], to, maxResults: 5 },
      ctl
    );
    expect(stores.map((store) => store.name).toSorted()).toEqual([
      "Sample Kirana",
      "Sample Mart",
    ]);
    const items = await port.products(
      stores.find((store) => store.name === "Sample Kirana")?.storeId ?? "",
      "milk",
      to,
      ctl
    );
    expect(
      items.map((item) => [item.itemId, item.price.amountMinor, item.available])
    ).toEqual([
      ["i-milk", 2900, true],
      ["i-ghee", 65_000, false],
    ]);
  });

  it("selects into a quote that adds up from the seller's breakup", async () => {
    const { port } = setUp();
    const record = await quoted(port);
    expect(checkQuote(record.quote)).toEqual([]);
    expect(record.quote.total).toEqual({ amountMinor: 8160, currency: "INR" });
    expect(record.quote.fees.map((fee) => fee.label)).toEqual([
      "Delivery charges",
    ]);
    expect(record.quote.promotions).toEqual([
      { label: "Offer", amount: { amountMinor: 500, currency: "INR" } },
    ]);
    expect(record.quote.etaMinutes).toBe(30);
  });

  it("places cash on delivery once, with our own order id, tracks it and cancels it", async () => {
    const { port, wire, orders } = setUp();
    const record = await quoted(port);
    expect(mayPlace(record, record.quote.total, port.can, now)).toEqual({
      ok: true,
    });
    await expect(
      port.place(
        {
          quote: record.quote,
          approved: record.quote.total,
          idempotencyKey: "k1",
        },
        ctl
      )
    ).rejects.toMatchObject({ refusal: "not_allowed" });
    const order = await port.place(
      {
        quote: record.quote,
        approved: record.quote.total,
        idempotencyKey: "k1",
        paymentRef: "cash",
      },
      ctl
    );
    const placed = applyPlaced(
      markApproved(record, record.quote.total, "k1", now),
      order,
      now
    );
    expect(placed.status).toBe("placed");
    expect(placed.reference).toBe("buyer.example.invalid-k1");
    expect([...orders.keys()]).toEqual(["buyer.example.invalid-k1"]);
    const confirm = wire.find((call) => call.body.context.action === "confirm")
      ?.body.message.order;
    expect(confirm?.payment).toMatchObject({
      type: "ON-FULFILLMENT",
      collected_by: "BPP",
    });
    const tracked = applyTracked(
      placed,
      await port.track(placed.orderId ?? "", ctl),
      now
    );
    expect(tracked.record.providerState).toBe("on_the_way");
    const cancelled = await port.cancel(placed.orderId ?? "", "c1", ctl);
    expect(cancelled.state).toBe("cancelled");
  });

  it("an out-of-stock seller error and a total that moves after the yes place nothing", async () => {
    const stock = setUp({ outOfStock: true });
    await expect(quoted(stock.port)).rejects.toMatchObject({
      refusal: "item_unavailable",
    });
    const moved = setUp();
    const record = await quoted(moved.port);
    await expect(
      moved.port.place(
        {
          quote: record.quote,
          approved: { amountMinor: 1000, currency: "INR" },
          idempotencyKey: "k",
          paymentRef: "cash",
        },
        ctl
      )
    ).rejects.toMatchObject({ refusal: "price_changed" });
    expect(moved.orders.size).toBe(0);
  });

  it("the inbox NACKs an unsolicited answer, a forged one and one for another seller", async () => {
    const { inbox } = setUp();
    inbox.expect("t1", "m1", "on_select", 1000);
    const signed = (raw: string, seed: string, id: string, ukid: string) =>
      authorizationFor(
        { subscriberId: id, uniqueKeyId: ukid, privateKey: privateKeyOf(seed) },
        raw,
        now / 1000
      );
    const unsolicited = JSON.stringify({
      context: {
        action: "on_select",
        transaction_id: "t9",
        message_id: "m9",
        bpp_id: "seller-a.example.invalid",
      },
    });
    expect(
      (
        await inbox.receive(
          unsolicited,
          signed(unsolicited, sellerA.seed, "seller-a.example.invalid", "uk-a")
        )
      ).status
    ).toBe(400);
    const forged = answerTo("seller-b.example.invalid");
    expect(
      (
        await inbox.receive(
          forged,
          signed(forged, sellerA.seed, "seller-b.example.invalid", "uk-b")
        )
      ).status
    ).toBe(401);
    const other = answerTo("seller-b.example.invalid");
    expect(
      (
        await inbox.receive(
          other,
          signed(other, sellerA.seed, "seller-a.example.invalid", "uk-a")
        )
      ).status
    ).toBe(401);
    const good = answerTo("seller-a.example.invalid");
    expect(
      (
        await inbox.receive(
          good,
          signed(good, sellerA.seed, "seller-a.example.invalid", "uk-a")
        )
      ).status
    ).toBe(200);
    expect(
      await inbox.collect("t1", "m1", "on_select", {
        windowMs: 50,
        first: true,
        signal: ctl.signal,
      })
    ).toHaveLength(1);
  });

  // Cold audit 174: with no inbox on a callback route (GR-4, not built), no answer can ever arrive,
  // so the four keys alone must not switch the adapter on to wait out every window and find nothing.
  it("is off without an inbox on the callback route, even with its four keys set (cold audit 174)", () => {
    expect(ondcDefinition().availability(env)).toEqual({
      available: false,
      reason: "not_built",
      missingEnv: [],
    });
    expect(ondcDefinition().availability({})).toEqual({
      available: false,
      reason: "missing_env",
      missingEnv: [
        "ONDC_SUBSCRIBER_ID",
        "ONDC_UNIQUE_KEY_ID",
        "ONDC_SIGNING_PRIVATE_KEY",
        "ONDC_BAP_URI",
      ],
    });
    const inbox = new OndcInbox({
      lookup: () => Promise.resolve(null),
      now: () => now,
    });
    expect(ondcDefinition({ inbox }).availability(env)).toEqual({
      available: true,
    });
  });

  it("is off without registration, and reads fulfilment states", async () => {
    expect(ondcDefinition().availability({})).toMatchObject({
      available: false,
    });
    const bare = ondcDefinition({ windowsMs: { search: 1, answer: 1 } }).create(
      {
        env: {},
        fetch: () => Promise.reject(new Error("no call")),
        now: () => now,
        routeFor: () => ({ model: "unused" }),
      }
    );
    await expect(
      bare.search({ items: ["milk"], to, maxResults: 1 }, ctl)
    ).rejects.toMatchObject({ code: "on_demand.unconfigured" });
    expect(stateOf("In-progress", "Order-delivered")).toBe("delivered");
    expect(stateOf("Accepted", "Packed")).toBe("preparing");
    expect(stateOf("Created", undefined)).toBe("placed");
  });
});
