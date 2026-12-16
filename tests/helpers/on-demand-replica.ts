/**
 * A made-up on-demand provider, for food, groceries and rides alike (round 2b, ODC9), with every
 * fault an order can meet switched on by name. Nothing here reaches a real provider: the stores,
 * items, prices and people are invented.
 *
 * It answers two ways from one state:
 * - a JSON partner API (`/v1/...`), the shape the simulated partner adapter speaks, for a partner
 *   route's tests through `fetch` with no socket;
 * - HTML pages with stable `data-anchor` attributes (search, store, cart, checkout, order), served
 *   on a loopback port for a browser recipe's tests and a scripted anchor check.
 *
 * Faults: `item_unavailable`, `price_changed` (after the quote), `store_closed`,
 * `out_of_range`, `surge`, `payment_declined`, `duplicate_submit` (it creates a second order
 * for a repeated submit that carries no key, as a careless site would), `lost_answer` (the order
 * is made and the answer never arrives), `no_cancel` (the window has closed), `cancel_fee`.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import { z } from "zod";

export type ReplicaFault =
  | "item_unavailable"
  | "price_changed"
  | "store_closed"
  | "out_of_range"
  | "surge"
  | "payment_declined"
  | "duplicate_submit"
  | "lost_answer"
  | "no_cancel"
  | "cancel_fee";

interface ReplicaItem {
  readonly itemId: string;
  readonly name: string;
  readonly priceMinor: number;
  readonly unit?: string;
}

export interface ReplicaStore {
  readonly storeId: string;
  readonly name: string;
  readonly items: readonly ReplicaItem[];
  readonly deliveryFeeMinor: number;
  readonly etaMinutes: number;
}

export interface ReplicaOrder {
  readonly orderId: string;
  readonly reference: string;
  readonly quoteId: string;
  readonly totalMinor: number;
  state: string;
  readonly key: string | null;
}

interface ReplicaQuote {
  readonly quoteId: string;
  readonly storeId: string;
  readonly lines: readonly {
    itemId: string;
    name: string;
    quantity: number;
    unitMinor: number;
  }[];
  readonly subtotalMinor: number;
  readonly fees: readonly { label: string; amountMinor: number }[];
  readonly taxMinor: number;
  readonly tipMinor: number;
  readonly promoMinor: number;
  readonly surge: { multiplier: number; amountMinor: number } | null;
  readonly totalMinor: number;
  readonly expiresAt: string;
}

const cartSchema = z.object({
  store_id: z.string(),
  lines: z.array(z.object({ item_id: z.string(), quantity: z.number().int() })),
  tip: z.number().int().optional(),
  promo_code: z.string().optional(),
  address: z.string().optional(),
});

const placeSchema = z.object({
  quote_id: z.string(),
  approved_total: z
    .object({ amount: z.number().int(), currency: z.string() })
    .optional(),
});

/** One page of the replica's site. */
export interface ReplicaPage {
  readonly status: number;
  readonly html: string;
}

function wrap(title: string, inner: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${inner}</body></html>`;
}

const defaultStores: readonly ReplicaStore[] = [
  {
    storeId: "st-curry",
    name: "Sample Curry House",
    deliveryFeeMinor: 299,
    etaMinutes: 30,
    items: [
      { itemId: "it-paneer", name: "Paneer tikka", priceMinor: 1150 },
      { itemId: "it-naan", name: "Garlic naan", priceMinor: 350 },
      { itemId: "it-dal", name: "Dal makhani", priceMinor: 990 },
    ],
  },
  {
    storeId: "st-mart",
    name: "Sample Quick Mart",
    deliveryFeeMinor: 0,
    etaMinutes: 12,
    items: [
      { itemId: "it-milk", name: "Milk", priceMinor: 249, unit: "1 L" },
      { itemId: "it-banana", name: "Bananas", priceMinor: 199, unit: "6 pack" },
    ],
  },
];

export class OnDemandReplica {
  readonly faults = new Set<ReplicaFault>();
  readonly orders: ReplicaOrder[] = [];
  readonly quotes = new Map<string, ReplicaQuote>();
  readonly currency: string;
  readonly stores: readonly ReplicaStore[];
  /** Every request that reached it, for a test to read the wire. */
  readonly seen: {
    method: string;
    path: string;
    body: string;
    headers: Record<string, string>;
  }[] = [];
  #counter = 0;
  #server: Server | null = null;
  readonly #now: () => number;

  constructor(
    options: {
      currency?: string;
      stores?: readonly ReplicaStore[];
      now?: () => number;
    } = {}
  ) {
    this.currency = options.currency ?? "USD";
    this.stores = options.stores ?? defaultStores;
    this.#now = options.now ?? Date.now;
  }

  #id(prefix: string) {
    this.#counter += 1;
    return `${prefix}-${String(this.#counter)}`;
  }

  #store(storeId: string) {
    return this.stores.find((store) => store.storeId === storeId);
  }

  /** A fetch, so an adapter's `deps.fetch` can be this with no socket. */
  readonly fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body = request.method === "GET" ? "" : await request.text();
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    this.seen.push({
      method: request.method,
      path: url.pathname + url.search,
      body,
      headers,
    });
    return this.#api(
      request.method,
      url,
      body,
      request.headers.get("idempotency-key")
    );
  };

  #error(status: number, code: string) {
    return Response.json({ error: { code } }, { status });
  }

  #api(method: string, url: URL, body: string, key: string | null): Response {
    const [, version, resource, id, action] = url.pathname.split("/");
    if (version !== "v1") return this.#error(404, "not_found");
    if (method === "GET" && resource === "stores" && !id) {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      return Response.json({
        stores: this.stores
          .filter(
            (store) =>
              !q ||
              store.name.toLowerCase().includes(q) ||
              store.items.some((item) => item.name.toLowerCase().includes(q))
          )
          .map((store) => ({
            id: store.storeId,
            name: store.name,
            open: !this.faults.has("store_closed"),
            eta_minutes: store.etaMinutes,
            delivery_fee: {
              amount: store.deliveryFeeMinor,
              currency: this.currency,
            },
          })),
      });
    }
    if (method === "GET" && resource === "stores" && id && action === "items") {
      const store = this.#store(id);
      if (!store) return this.#error(404, "not_found");
      return Response.json({
        items: store.items.map((item, index) => ({
          id: item.itemId,
          name: item.name,
          price: { amount: item.priceMinor, currency: this.currency },
          available: !(this.faults.has("item_unavailable") && index === 0),
          unit: item.unit,
        })),
      });
    }
    if (method === "POST" && resource === "quotes") return this.#quote(body);
    if (method === "POST" && resource === "orders" && !id)
      return this.#place(body, key);
    const order = this.orders.find((o) => o.orderId === id);
    if (resource === "orders" && id && !order)
      return this.#error(404, "not_found");
    if (method === "GET" && resource === "orders" && order && !action)
      return Response.json(this.#orderJson(order));
    if (
      method === "GET" &&
      resource === "orders" &&
      order &&
      action === "cancel-quote"
    ) {
      return Response.json(this.#cancelQuote(order));
    }
    if (
      method === "POST" &&
      resource === "orders" &&
      order &&
      action === "cancel"
    ) {
      const terms = this.#cancelQuote(order);
      if (!terms.possible) return this.#error(409, "too_late");
      order.state = "cancelled";
      return Response.json(this.#orderJson(order));
    }
    if (
      method === "POST" &&
      resource === "orders" &&
      order &&
      action === "issues"
    ) {
      const issue = z.object({ kind: z.string() }).parse(JSON.parse(body));
      if (issue.kind === "missing_item" || issue.kind === "wrong_item") {
        return Response.json({
          status: "refunded",
          amount: { amount: 350, currency: this.currency },
          case_id: this.#id("case"),
        });
      }
      return Response.json({ status: "open", case_id: this.#id("case") });
    }
    return this.#error(404, "not_found");
  }

  #quote(body: string): Response {
    const cart = cartSchema.parse(JSON.parse(body));
    const store = this.#store(cart.store_id);
    if (!store) return this.#error(404, "not_found");
    if (this.faults.has("store_closed"))
      return this.#error(409, "store_closed");
    if (this.faults.has("out_of_range"))
      return this.#error(422, "out_of_range");
    const lines = [];
    for (const line of cart.lines) {
      const index = store.items.findIndex(
        (item) => item.itemId === line.item_id
      );
      const item = store.items[index];
      if (!item) return this.#error(422, "item_unavailable");
      if (this.faults.has("item_unavailable") && index === 0)
        return this.#error(409, "item_unavailable");
      lines.push({
        itemId: item.itemId,
        name: item.name,
        quantity: line.quantity,
        unitMinor: item.priceMinor,
      });
    }
    const subtotalMinor = lines.reduce(
      (total, line) => total + line.unitMinor * line.quantity,
      0
    );
    const surge = this.faults.has("surge")
      ? {
          multiplier: 1.5,
          amountMinor: Math.round(store.deliveryFeeMinor * 0.5) || 150,
        }
      : null;
    const fees = [
      { label: "Delivery fee", amountMinor: store.deliveryFeeMinor },
      { label: "Service fee", amountMinor: Math.round(subtotalMinor * 0.05) },
      ...(surge
        ? [{ label: "Busy-time fee", amountMinor: surge.amountMinor }]
        : []),
    ];
    const taxMinor = Math.round(subtotalMinor * 0.08);
    const tipMinor = cart.tip ?? 0;
    const promoMinor = cart.promo_code === "SAMPLE5" ? 500 : 0;
    const totalMinor =
      subtotalMinor +
      fees.reduce((t, f) => t + f.amountMinor, 0) +
      taxMinor +
      tipMinor -
      promoMinor;
    const quote: ReplicaQuote = {
      quoteId: this.#id("qt"),
      storeId: store.storeId,
      lines,
      subtotalMinor,
      fees,
      taxMinor,
      tipMinor,
      promoMinor,
      surge,
      totalMinor,
      expiresAt: new Date(this.#now() + 10 * 60_000).toISOString(),
    };
    this.quotes.set(quote.quoteId, quote);
    const money = (amount: number) => ({ amount, currency: this.currency });
    return Response.json({
      id: quote.quoteId,
      store: { id: store.storeId, name: store.name },
      lines: lines.map((line) => ({
        item_id: line.itemId,
        name: line.name,
        quantity: line.quantity,
        unit_price: money(line.unitMinor),
        total: money(line.unitMinor * line.quantity),
      })),
      subtotal: money(subtotalMinor),
      fees: fees.map((fee) => ({
        label: fee.label,
        amount: money(fee.amountMinor),
      })),
      taxes: [{ label: "Tax", amount: money(taxMinor) }],
      tip: tipMinor ? money(tipMinor) : null,
      promotions: promoMinor
        ? [{ label: "Promo SAMPLE5", amount: money(promoMinor) }]
        : [],
      surge: surge
        ? { multiplier: surge.multiplier, amount: money(surge.amountMinor) }
        : null,
      total: money(totalMinor),
      eta_minutes: store.etaMinutes,
      expires_at: quote.expiresAt,
      cancel: { possible: true, free_until: "accepted", fee_after: money(300) },
    });
  }

  #place(body: string, key: string | null): Response {
    const request = placeSchema.parse(JSON.parse(body));
    const quote = this.quotes.get(request.quote_id);
    if (!quote) return this.#error(404, "quote_expired");
    if (Date.parse(quote.expiresAt) <= this.#now())
      return this.#error(409, "quote_expired");
    if (key) {
      const earlier = this.orders.find((order) => order.key === key);
      if (earlier) {
        return earlier.quoteId === quote.quoteId
          ? Response.json(this.#orderJson(earlier))
          : this.#error(409, "duplicate");
      }
    } else if (!this.faults.has("duplicate_submit")) {
      const earlier = this.orders.find(
        (order) => order.quoteId === quote.quoteId
      );
      if (earlier) return this.#error(409, "duplicate");
    }
    const total = this.faults.has("price_changed")
      ? quote.totalMinor + 125
      : quote.totalMinor;
    if (
      request.approved_total &&
      (request.approved_total.amount !== total ||
        request.approved_total.currency !== this.currency)
    ) {
      return this.#error(409, "price_changed");
    }
    if (this.faults.has("payment_declined"))
      return this.#error(402, "payment_declined");
    const order: ReplicaOrder = {
      orderId: this.#id("ord"),
      reference: `R${String(this.#counter).padStart(4, "0")}`,
      quoteId: quote.quoteId,
      totalMinor: total,
      state: "placed",
      key,
    };
    this.orders.push(order);
    if (this.faults.has("lost_answer"))
      return this.#error(504, "gateway_timeout");
    return Response.json(this.#orderJson(order));
  }

  #cancelQuote(order: ReplicaOrder) {
    if (
      this.faults.has("no_cancel") ||
      order.state === "delivered" ||
      order.state === "cancelled"
    ) {
      return { possible: false, why: "too_late" };
    }
    const fee =
      this.faults.has("cancel_fee") || order.state !== "placed" ? 300 : 0;
    return { possible: true, fee: { amount: fee, currency: this.currency } };
  }

  #orderJson(order: ReplicaOrder) {
    return {
      id: order.orderId,
      reference: order.reference,
      state: order.state,
      total: { amount: order.totalMinor, currency: this.currency },
      eta_minutes: order.state === "delivered" ? 0 : 20,
      courier:
        order.state === "on_the_way" ? { name: "Sam", vehicle: "bike" } : null,
      track_url: `https://replica.invalid/orders/${order.orderId}`,
      cancel: {
        possible: order.state === "placed" || order.state === "accepted",
      },
    };
  }

  /** Moves an order on, as the provider's kitchen and courier would. */
  advance(orderId: string, state: string) {
    const order = this.orders.find((o) => o.orderId === orderId);
    if (!order) throw new Error(`no order ${orderId}`);
    order.state = state;
  }

  // HTML, for a browser recipe ------------------------------------------------

  /** The site's pages, each with stable anchors a recipe and the scripted check look for. */
  page(path: string): ReplicaPage {
    const [, first = "", id = ""] = (path.split("?")[0] ?? "").split("/");
    const store = this.#store(id);
    if (!first) {
      return {
        status: 200,
        html: wrap(
          "Replica",
          `<form data-anchor="search" action="/search"><input name="q" data-anchor="search-input"><input data-anchor="address" name="address"><button>Search</button></form>`
        ),
      };
    }
    if (first === "search") {
      return {
        status: 200,
        html: wrap(
          "Results",
          this.stores
            .map(
              (s) =>
                `<a data-anchor="store-link" href="/store/${s.storeId}">${s.name}</a>`
            )
            .join("")
        ),
      };
    }
    if (first === "store" && store) return this.#storePage(store);
    if (first === "checkout") return this.#checkoutPage();
    return { status: 404, html: wrap("Not found", "Not found") };
  }

  #storePage(store: ReplicaStore): ReplicaPage {
    if (this.faults.has("store_closed")) {
      return {
        status: 200,
        html: wrap(store.name, `<p data-anchor="store-closed">Closed now</p>`),
      };
    }
    const items = store.items.map((item, index) => {
      const soldOut = this.faults.has("item_unavailable") && index === 0;
      const action = soldOut
        ? `<span data-anchor="sold-out">Sold out</span>`
        : `<button data-anchor="add">Add</button>`;
      return `<div data-anchor="item" data-item="${item.itemId}"><span data-anchor="item-name">${item.name}</span><span data-anchor="item-price">${(item.priceMinor / 100).toFixed(2)}</span>${action}</div>`;
    });
    return {
      status: 200,
      html: wrap(
        store.name,
        `${items.join("")}<a data-anchor="cart" href="/checkout">Cart</a>`
      ),
    };
  }

  #checkoutPage(): ReplicaPage {
    const parts = [
      `<div data-anchor="fees">Delivery fee</div>`,
      `<div data-anchor="total">Total</div>`,
    ];
    if (this.faults.has("surge"))
      parts.push(`<div data-anchor="surge">Busy-time fee</div>`);
    if (this.faults.has("out_of_range"))
      parts.push(`<p data-anchor="out-of-range">We don't deliver there</p>`);
    if (this.faults.has("payment_declined"))
      parts.push(`<p data-anchor="payment-error">Your card was declined</p>`);
    parts.push(
      `<button data-anchor="place-order" data-commit="true">Place order</button>`
    );
    return { status: 200, html: wrap("Checkout", parts.join("")) };
  }

  /** Serves the pages on a loopback port in ODC's range (66700 to 66799), or any free one. */
  async serve(port = 0): Promise<string> {
    const server = createServer((req, res) => {
      const page = this.page(req.url ?? "/");
      res.writeHead(page.status, {
        "content-type": "text/html; charset=utf-8",
      });
      res.end(page.html);
    });
    await new Promise<void>((resolve) => {
      server.listen(port, "127.0.0.1", resolve);
    });
    this.#server = server;
    const { port: bound } = z
      .object({ port: z.number() })
      .parse(server.address());
    return `http://127.0.0.1:${String(bound)}`;
  }

  async close() {
    const server = this.#server;
    if (!server) return;
    this.#server = null;
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}

/** The anchors a recipe's page needs that this HTML lacks: a scripted, model-free check. */
export function missingAnchors(html: string, anchors: readonly string[]) {
  return anchors.filter((anchor) => !html.includes(`data-anchor="${anchor}"`));
}
