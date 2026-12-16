/**
 * Swiggy Instamart's MCP route against a fake of Swiggy's documented server (GRQ10): the session
 * handshake, the person's own address, products, a cart read back into an honest quote, a checkout
 * only with a named payment and only at the yes's total, a lost checkout never re-sent, tracking,
 * and the hand-backs for cancel and issues. Made-up items, addresses and tokens.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import {
  applyLost,
  applyPlaced,
  applyRefused,
  applyTracked,
  checkQuote,
  markApproved,
  mayPlace,
  mayResend,
  planCancel,
  startOrder,
} from "@core/bookings/orders";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { swiggyInstamartDefinition } from "../definition";
import { paise, stateOf } from "../port";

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
const rpcRequest = z.object({
  method: z.string(),
  id: z.number().optional(),
  params: z
    .looseObject({
      name: z.string().optional(),
      arguments: z.record(z.string(), jsonValue).optional(),
    })
    .optional(),
});

const ctl: Ctl = { market: "in", signal: new AbortController().signal };
const now = Date.parse("2026-11-14T06:00:00Z");
const token = "test-token-not-real";
const to = {
  address: "Flat 2, 1 Sample Road, Bengaluru",
  point: { latitude: 12.97, longitude: 77.59 },
};

interface Answer {
  readonly data?: JsonValue;
  readonly error?: string;
}

interface Fake {
  calls: {
    name: string;
    args: JsonObject;
    auth: string | null;
    session: string | null;
  }[];
  answers: Record<string, () => Answer>;
  sse: boolean;
  lose: Set<string>;
}

function setUp() {
  const fake: Fake = {
    calls: [],
    sse: false,
    lose: new Set(),
    answers: {
      get_addresses: () => ({
        data: {
          addresses: [
            {
              id: "addr_1",
              address: "Flat 2, 1 Sample Road, Bengaluru",
              annotation: "Home",
            },
            { id: "addr_2", address: "9 Other Lane, Pune", annotation: "Work" },
          ],
        },
      }),
      search_products: () => ({
        data: {
          products: [
            {
              displayName: "Sample Toned Milk",
              variations: [
                {
                  spinId: "sp1",
                  skuId: "sk1",
                  quantityDescription: "500 ml",
                  price: { mrp: 30, offerPrice: 29 },
                  isInStockAndAvailable: true,
                },
                {
                  spinId: "sp2",
                  skuId: "sk2",
                  quantityDescription: "1 L",
                  price: { mrp: 58, offerPrice: 56 },
                  isInStockAndAvailable: false,
                },
              ],
            },
          ],
        },
      }),
      update_cart: () => ({ data: {} }),
      get_cart: () => ({
        data: {
          cartId: "cart_9",
          items: [
            {
              spinId: "sp1",
              skuId: "sk1",
              itemName: "Sample Toned Milk 500 ml",
              quantity: 2,
              discountedFinalPrice: 29,
            },
          ],
          billBreakdown: {
            lineItems: [
              { label: "Item Total", value: "₹58" },
              { label: "Handling Fee", value: "₹9.50" },
              { label: "Delivery Fee", value: "FREE" },
              { label: "Item Discount", value: "-₹5" },
            ],
            toPay: { label: "To Pay", value: "₹62.50" },
          },
          removedOutOfStockItems: [
            { spinId: "sp2", itemName: "Sample Toned Milk 1 L", quantity: 1 },
          ],
        },
      }),
      checkout: () => ({
        data: {
          orderId: "ord_42",
          status: "CONFIRMED",
          paymentMethod: "SwiggyPay",
          cartTotal: 62.5,
        },
      }),
      track_order: () => ({
        data: {
          orderId: "ord_42",
          status: { statusMessage: "Out for delivery", etaMinutes: 6 },
          paymentInfo: { amount: "₹62.50" },
        },
      }),
      get_orders: () => ({
        data: { orders: [{ orderId: "ord_42", status: "Delivered" }] },
      }),
    },
  };
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    expect(request.url).toBe("https://mcp.swiggy.com/im");
    const body = rpcRequest.parse(JSON.parse(await request.text()));
    if (body.method === "initialize") {
      return Response.json(
        { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } },
        { headers: { "mcp-session-id": "sess-1" } }
      );
    }
    if (body.method === "notifications/initialized")
      return new Response(null, { status: 202 });
    const name = body.params?.name ?? "";
    const args = body.params?.arguments ?? {};
    fake.calls.push({
      name,
      args,
      auth: request.headers.get("authorization"),
      session: request.headers.get("mcp-session-id"),
    });
    if (fake.lose.has(name)) return new Response(null, { status: 504 });
    const made = fake.answers[name]?.();
    const result = made?.error
      ? {
          isError: true,
          content: [{ type: "text", text: made.error }],
          structuredContent: { success: false, error: { message: made.error } },
        }
      : {
          structuredContent: { success: true, data: made?.data },
          content: [{ type: "text", text: "ok" }],
        };
    const payload = { jsonrpc: "2.0", id: body.id, result };
    return fake.sse
      ? new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        })
      : Response.json(payload);
  };
  const port = swiggyInstamartDefinition(() => Promise.resolve(token)).create({
    env: { SWIGGY_MCP_CLIENT_ID: "test-client" },
    fetch,
    now: () => now,
    routeFor: () => ({ model: "unused" }),
  });
  return { port, fake };
}

async function quoted(port: ReturnType<typeof setUp>["port"]) {
  const [store] = await port.search(
    { items: ["milk"], to, maxResults: 1 },
    ctl
  );
  if (!store) throw new Error("no store");
  const [item] = await port.products(store.storeId, "milk", to, ctl);
  if (!item) throw new Error("no item");
  const quote = await port.quote(
    {
      vertical: "grocery",
      storeId: store.storeId,
      lines: [{ itemId: item.itemId, name: item.name, quantity: 2 }],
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

describe("GR Swiggy Instamart over MCP", () => {
  it("signs in as the person, finds their own address, and reads products with their variants", async () => {
    const { port, fake } = setUp();
    fake.sse = true;
    const [store] = await port.search(
      { items: ["milk"], to, maxResults: 1 },
      ctl
    );
    expect(store?.storeId).toBe("instamart@addr_1@12.97,77.59");
    const items = await port.products(store?.storeId ?? "", "milk", to, ctl);
    expect(
      items.map((item) => [
        item.itemId,
        item.name,
        item.price.amountMinor,
        item.available,
      ])
    ).toEqual([
      ["sp1|sk1", "Sample Toned Milk 500 ml", 2900, true],
      ["sp2|sk2", "Sample Toned Milk 1 L", 5600, false],
    ]);
    expect(
      fake.calls.every(
        (call) => call.auth === `Bearer ${token}` && call.session === "sess-1"
      )
    ).toBe(true);
    expect(fake.calls[1]?.args).toEqual({ query: "milk", addressId: "addr_1" });
  });

  it("refuses an address that is not saved in their Swiggy account", async () => {
    const { port } = setUp();
    await expect(
      port.search(
        {
          items: ["milk"],
          to: { address: "77 Unknown Street, Delhi" },
          maxResults: 1,
        },
        ctl
      )
    ).rejects.toMatchObject({ refusal: "not_found" });
  });

  it("never matches a saved address with no words of its own (cold audit 176)", async () => {
    const { port, fake } = setUp();
    fake.answers.get_addresses = () => ({
      data: {
        // A saved address Swiggy holds with no words: an empty one, as its app can save.
        addresses: [
          { id: "addr_blank", address: "" },
          { id: "addr_mg", address: "12 MG Road, Bengaluru" },
        ],
      },
    });
    const [store] = await port.search(
      { items: ["milk"], to: { address: "MG Road" }, maxResults: 1 },
      ctl
    );
    expect(store?.storeId).toBe("instamart@addr_mg");
  });

  it("reads a lost checkout back from their orders, and never sends it again (cold audit 175)", async () => {
    const { port, fake } = setUp();
    const record = await quoted(port);
    fake.answers.get_orders = () => ({
      data: { orders: [{ orderId: "ord_77", status: "Order confirmed" }] },
    });
    expect("readBack" in port).toBe(true);
    const found = await port.readBack?.(record.quote, ctl);
    expect(found).toMatchObject({ reference: "ord_77", state: "accepted" });
    expect(fake.calls.filter((call) => call.name === "checkout")).toHaveLength(
      0
    );
    fake.answers.get_orders = () => ({
      data: { orders: [{ orderId: "ord_42", status: "Delivered" }] },
    });
    expect(await port.readBack?.(record.quote, ctl)).toBeNull();
  });

  it("reads the cart back into a quote that adds up, naming every fee, discount and dropped item", async () => {
    const { port, fake } = setUp();
    const record = await quoted(port);
    expect(
      fake.calls.find((call) => call.name === "update_cart")?.args
    ).toEqual({
      items: [{ spinId: "sp1", skuId: "sk1", quantity: 2 }],
      selectedAddressId: "addr_1",
    });
    expect(checkQuote(record.quote)).toEqual([]);
    expect(record.quote.total).toEqual({ amountMinor: 6250, currency: "INR" });
    expect(record.quote.fees).toEqual([
      { label: "Handling Fee", amount: { amountMinor: 950, currency: "INR" } },
    ]);
    expect(record.quote.promotions).toEqual([
      { label: "Item Discount", amount: { amountMinor: 500, currency: "INR" } },
    ]);
    expect(record.quote.dropped).toEqual([
      { itemId: "Sample Toned Milk 1 L", why: "not available here now" },
    ]);
    expect(record.quote.cancel.possible).toBe(false);
  });

  it("checks out once, only with a named payment and only at the total they said yes to", async () => {
    const { port, fake } = setUp();
    const record = await quoted(port);
    expect(mayPlace(record, record.quote.total, port.can, now)).toEqual({
      ok: true,
    });
    await expect(
      port.place(
        {
          quote: record.quote,
          approved: record.quote.total,
          idempotencyKey: "k",
        },
        ctl
      )
    ).rejects.toMatchObject({ refusal: "not_allowed" });
    await expect(
      port.place(
        {
          quote: record.quote,
          approved: { amountMinor: 6000, currency: "INR" },
          idempotencyKey: "k",
          paymentRef: "swiggy-pay",
        },
        ctl
      )
    ).rejects.toMatchObject({ refusal: "price_changed" });
    expect(fake.calls.filter((call) => call.name === "checkout")).toHaveLength(
      0
    );
    const order = await port.place(
      {
        quote: record.quote,
        approved: record.quote.total,
        idempotencyKey: "k",
        paymentRef: "swiggy-pay",
      },
      ctl
    );
    const placed = applyPlaced(
      markApproved(record, record.quote.total, "k", now),
      order,
      now
    );
    expect(placed.status).toBe("placed");
    expect(placed.reference).toBe("ord_42");
    const checkout = fake.calls.filter((call) => call.name === "checkout");
    expect(checkout).toEqual([
      expect.objectContaining({
        args: { addressId: "addr_1", paymentMethod: "SwiggyPay" },
      }),
    ]);
    expect(checkout[0]?.args).not.toHaveProperty("confirmDuplicate");
    const tracked = applyTracked(
      placed,
      await port.track(placed.orderId ?? "", ctl),
      now
    );
    expect(tracked.update).toBe("On its way, about 6 min");
  });

  it("a duplicate refusal is read back, never confirmed by us; a lost checkout is never sent again", async () => {
    const { port, fake } = setUp();
    const record = await quoted(port);
    fake.answers.checkout = () => ({
      error: "Possible duplicate order. Set confirmDuplicate to proceed.",
    });
    const approved = markApproved(record, record.quote.total, "k", now);
    await expect(
      port.place(
        {
          quote: record.quote,
          approved: record.quote.total,
          idempotencyKey: "k",
          paymentRef: "cash",
        },
        ctl
      )
    ).rejects.toBeInstanceOf(OrderRefusedError);
    expect(applyRefused(approved, "duplicate", now).status).toBe("unclear");
    fake.lose.add("checkout");
    await expect(
      port.place(
        {
          quote: record.quote,
          approved: record.quote.total,
          idempotencyKey: "k2",
          paymentRef: "cash",
        },
        ctl
      )
    ).rejects.toBeInstanceOf(PortError);
    expect(mayResend(applyLost(approved, now), port.can)).toBe(false);
    const readBack = await port.track("ord_42", ctl);
    expect(readBack?.state).toBe("delivered");
  });

  it("hands cancel and issues to the Swiggy app, and turns down an out-of-area cart", async () => {
    const { port, fake } = setUp();
    const record = await quoted(port);
    const placed = applyPlaced(
      markApproved(record, record.quote.total, "k", now),
      await port.place(
        {
          quote: record.quote,
          approved: record.quote.total,
          idempotencyKey: "k",
          paymentRef: "cash",
        },
        ctl
      ),
      now
    );
    expect(
      planCancel(
        placed,
        port.can,
        null,
        port.link({ kind: "order", orderId: "ord_42" }) ?? undefined
      )
    ).toEqual({
      kind: "hand_back",
      link: "https://www.swiggy.com/my-account/orders",
    });
    expect(
      await port.reportIssue(
        { orderId: "ord_42", kind: "missing_item", idempotencyKey: "i" },
        ctl
      )
    ).toEqual({
      status: "handed_back",
      link: "https://www.swiggy.com/instamart",
    });
    fake.answers.update_cart = () => ({
      error: "Location is unserviceable right now",
    });
    await expect(quoted(port)).rejects.toMatchObject({
      refusal: "out_of_range",
    });
  });

  it("refuses with no token, and a lapsed sign-in is not retried", async () => {
    const none = swiggyInstamartDefinition().create({
      env: {},
      fetch: () => Promise.reject(new Error("no call")),
      now: () => now,
      routeFor: () => ({ model: "unused" }),
    });
    await expect(
      none.search({ items: ["x"], to, maxResults: 1 }, ctl)
    ).rejects.toMatchObject({ code: "on_demand.signed_out" });
    expect(swiggyInstamartDefinition().availability({})).toMatchObject({
      available: false,
      missingEnv: ["SWIGGY_MCP_CLIENT_ID"],
    });
  });

  it("reads rupees and Swiggy's status words strictly", () => {
    expect([
      paise("₹1,234.50"),
      paise("-₹20"),
      paise("FREE"),
      paise(62.5),
      paise("about ₹5"),
    ]).toEqual([123450, -2000, 0, 6250, null]);
    expect(stateOf("Delivered")).toBe("delivered");
    expect(stateOf("Will be delivered in 8 mins")).toBe("accepted");
    expect(stateOf("Packing your order")).toBe("preparing");
  });
});
