/**
 * A made-up grocery provider with delivery slots and a shopper who proposes substitutions (round
 * 2b, builder GR, decision GRQ9). It speaks the JSON partner API the dev-only `simulated-grocer`
 * adapter maps, through `fetch` with no socket. Stores, items, prices and people are invented.
 *
 * Faults, switched on by name:
 * - the on-demand core's: `item_unavailable`, `price_changed` (after the quote), `store_closed`,
 *   `out_of_range`, `payment_declined`, `duplicate_submit`, `lost_answer`, `no_cancel`,
 *   `cancel_fee`;
 * - grocery ones: `slot_full` (every slot shows taken), `slot_taken` (the chosen slot goes between
 *   the quote and the place), `out_at_pick` (the first line is out when the shopper picks).
 *
 * The shopper honours each line's rule: a line whose rule is `none` is refunded, never swapped; a
 * line with a rule gets one proposal through `propose`, which a test drives.
 */
import { z } from "zod";

export type GroceryFault =
  | "item_unavailable"
  | "price_changed"
  | "store_closed"
  | "out_of_range"
  | "payment_declined"
  | "duplicate_submit"
  | "lost_answer"
  | "no_cancel"
  | "cancel_fee"
  | "slot_full"
  | "slot_taken"
  | "out_at_pick";

interface Item {
  readonly id: string;
  readonly name: string;
  readonly priceMinor: number;
  readonly unit: string;
}

interface StoreRow {
  readonly id: string;
  readonly name: string;
  readonly deliveryFeeMinor: number;
  readonly minimumMinor: number;
  readonly items: readonly Item[];
}

const stores: readonly StoreRow[] = [
  {
    id: "st-fresh",
    name: "Sample Fresh Market",
    deliveryFeeMinor: 499,
    minimumMinor: 3000,
    items: [
      { id: "fm-milk", name: "Dairyfarm Milk", priceMinor: 249, unit: "2 L" },
      {
        id: "fm-milk-oat",
        name: "Dairyfarm Oat Milk",
        priceMinor: 399,
        unit: "1 L",
      },
      {
        id: "fm-bread",
        name: "Sunloaf Wholemeal Bread",
        priceMinor: 350,
        unit: "700 g",
      },
      {
        id: "fm-bread-white",
        name: "Sunloaf White Bread",
        priceMinor: 330,
        unit: "700 g",
      },
      {
        id: "fm-bread-other",
        name: "Crumbco Wholemeal Bread",
        priceMinor: 520,
        unit: "700 g",
      },
      {
        id: "fm-eggs",
        name: "Free Range Eggs",
        priceMinor: 620,
        unit: "12 pack",
      },
      { id: "fm-banana", name: "Bananas", priceMinor: 199, unit: "per kg" },
      {
        id: "fm-peanut",
        name: "Nutty Peanut Butter",
        priceMinor: 450,
        unit: "375 g",
      },
    ],
  },
  {
    id: "st-quick",
    name: "Sample Quick Mart",
    deliveryFeeMinor: 0,
    minimumMinor: 0,
    items: [
      { id: "qm-milk", name: "Dairyfarm Milk", priceMinor: 269, unit: "2 L" },
      {
        id: "qm-coffee",
        name: "Roastco Ground Coffee",
        priceMinor: 899,
        unit: "250 g",
      },
    ],
  },
];

interface Line {
  readonly itemId: string;
  readonly name: string;
  readonly quantity: number;
  readonly unitMinor: number;
  readonly rule: string;
}

interface QuoteRow {
  readonly id: string;
  readonly storeId: string;
  readonly lines: readonly Line[];
  readonly slotId: string;
  readonly totalMinor: number;
  readonly expiresAt: number;
}

export interface Proposal {
  readonly id: string;
  readonly itemId: string;
  readonly replacementId: string;
  answer?: boolean;
}

export interface GroceryOrder {
  readonly id: string;
  readonly reference: string;
  readonly quote: QuoteRow;
  readonly key: string | null;
  state: string;
  totalMinor: number;
  readonly proposals: Proposal[];
  readonly refunded: string[];
}

const quoteBody = z.object({
  store_id: z.string(),
  slot_id: z.string(),
  address: z.string(),
  lines: z.array(
    z.object({
      item_id: z.string(),
      quantity: z.number().int().positive(),
      substitution: z.object({ mode: z.string() }).optional(),
    })
  ),
});

export class GroceryReplica {
  readonly faults = new Set<GroceryFault>();
  readonly orders: GroceryOrder[] = [];
  readonly holds = new Map<string, string>();
  readonly seen: {
    method: string;
    path: string;
    body: string;
    headers: Record<string, string>;
  }[] = [];
  readonly currency: string;
  readonly #quotes = new Map<string, QuoteRow>();
  readonly #now: () => number;
  #counter = 0;

  constructor(options: { currency?: string; now?: () => number } = {}) {
    this.currency = options.currency ?? "AUD";
    this.#now = options.now ?? Date.now;
  }

  #id(prefix: string) {
    this.#counter += 1;
    return `${prefix}-${String(this.#counter)}`;
  }

  #money(amount: number) {
    return { amount, currency: this.currency };
  }

  /** Four windows tomorrow on the store's clock (+10:00), the evening one dearer. */
  slots() {
    const day = new Date(this.#now() + 86_400_000).toISOString().slice(0, 10);
    const windows = [
      ["sl-0800", "08:00", "09:00", 0],
      ["sl-1200", "12:00", "13:00", 0],
      ["sl-1800", "18:00", "19:00", 300],
      ["sl-2000", "20:00", "21:00", 0],
    ] as const;
    return windows.map(([id, start, end, fee]) => ({
      id,
      start: `${day}T${start}:00+10:00`,
      end: `${day}T${end}:00+10:00`,
      fee: this.#money(fee),
      available:
        !this.faults.has("slot_full") &&
        !(this.faults.has("slot_taken") && this.holds.get(id) === "taken"),
    }));
  }

  readonly fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body = request.method === "GET" ? "" : await request.text();
    const headers: Record<string, string> = {};
    request.headers.forEach((value, name) => {
      headers[name] = value;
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
    const [, version, resource, id, action, sub, subAction] =
      url.pathname.split("/");
    if (version !== "v1") return this.#error(404, "not_found");
    if (resource === "stores") {
      if (method === "GET" && !id) {
        return Response.json({
          stores: stores.map((store) => ({
            id: store.id,
            name: store.name,
            open: !this.faults.has("store_closed"),
            eta_minutes: 90,
            delivery_fee: this.#money(store.deliveryFeeMinor),
            minimum_order: this.#money(store.minimumMinor),
          })),
        });
      }
      const store = stores.find((row) => row.id === id);
      if (!store) return this.#error(404, "not_found");
      if (method === "GET" && action === "items") {
        const q = (url.searchParams.get("q") ?? "").toLowerCase();
        return Response.json({
          items: store.items
            .filter(
              (item) =>
                !q ||
                q
                  .split(/\s+/u)
                  .every((word) =>
                    item.name.toLowerCase().includes(word.replace(/s$/u, ""))
                  )
            )
            .map((item) => ({
              id: item.id,
              name: item.name,
              price: this.#money(item.priceMinor),
              unit: item.unit,
              available: !(
                this.faults.has("item_unavailable") &&
                item.id === store.items[0]?.id
              ),
            })),
        });
      }
      if (method === "GET" && action === "slots")
        return Response.json({ slots: this.slots() });
      if (
        method === "POST" &&
        action === "slots" &&
        sub &&
        subAction === "hold"
      ) {
        const slot = this.slots().find((row) => row.id === sub);
        if (!slot) return this.#error(404, "not_found");
        if (!slot.available) return this.#error(409, "slot_full");
        this.holds.set(sub, "held");
        return Response.json({
          slot_id: sub,
          held_until: new Date(this.#now() + 15 * 60_000).toISOString(),
        });
      }
    }
    if (method === "POST" && resource === "quotes") return this.#quote(body);
    if (method === "POST" && resource === "orders" && !id)
      return this.#place(body, key);
    const order = this.orders.find((row) => row.id === id);
    if (resource !== "orders" || !order) return this.#error(404, "not_found");
    if (method === "GET" && !action)
      return Response.json(this.#orderJson(order));
    if (method === "GET" && action === "substitutions") {
      return Response.json({
        proposals: order.proposals
          .filter((proposal) => proposal.answer === undefined)
          .map((proposal) => this.#proposalJson(order, proposal)),
      });
    }
    if (method === "POST" && action === "substitutions") {
      const answers = z
        .object({
          answers: z.array(z.object({ id: z.string(), accept: z.boolean() })),
        })
        .parse(JSON.parse(body));
      for (const answer of answers.answers) {
        const proposal = order.proposals.find((row) => row.id === answer.id);
        if (!proposal || proposal.answer !== undefined) continue;
        proposal.answer = answer.accept;
        const line = order.quote.lines.find(
          (row) => row.itemId === proposal.itemId
        );
        const replacement = stores
          .flatMap((store) => store.items)
          .find((item) => item.id === proposal.replacementId);
        if (!line || !replacement) continue;
        order.totalMinor += answer.accept
          ? (replacement.priceMinor - line.unitMinor) * line.quantity
          : -line.unitMinor * line.quantity;
        if (!answer.accept) order.refunded.push(line.itemId);
      }
      return Response.json(this.#orderJson(order));
    }
    if (method === "GET" && action === "cancel-quote")
      return Response.json(this.#cancelQuote(order));
    if (method === "POST" && action === "cancel") {
      if (!this.#cancelQuote(order).possible)
        return this.#error(409, "too_late");
      order.state = "cancelled";
      return Response.json(this.#orderJson(order));
    }
    if (method === "POST" && action === "issues") {
      return Response.json({
        status: "refunded",
        amount: this.#money(249),
        case_id: this.#id("case"),
      });
    }
    return this.#error(404, "not_found");
  }

  #quote(body: string): Response {
    const cart = quoteBody.parse(JSON.parse(body));
    const store = stores.find((row) => row.id === cart.store_id);
    if (!store) return this.#error(404, "not_found");
    if (this.faults.has("store_closed"))
      return this.#error(409, "store_closed");
    if (this.faults.has("out_of_range"))
      return this.#error(422, "out_of_range");
    const slot = this.slots().find((row) => row.id === cart.slot_id);
    if (!slot) return this.#error(404, "slot_gone");
    if (!slot.available)
      return this.#error(
        409,
        this.faults.has("slot_full") ? "slot_full" : "slot_gone"
      );
    const lines: Line[] = [];
    for (const wanted of cart.lines) {
      const item = store.items.find((row) => row.id === wanted.item_id);
      if (!item) return this.#error(422, "item_unavailable");
      if (this.faults.has("item_unavailable") && item.id === store.items[0]?.id)
        return this.#error(409, "item_unavailable");
      lines.push({
        itemId: item.id,
        name: item.name,
        quantity: wanted.quantity,
        unitMinor: item.priceMinor,
        rule: wanted.substitution?.mode ?? "none",
      });
    }
    const subtotal = lines.reduce(
      (total, line) => total + line.unitMinor * line.quantity,
      0
    );
    const shortfall = Math.max(0, store.minimumMinor - subtotal);
    const fees = [
      { label: "Delivery fee", amount: store.deliveryFeeMinor },
      ...(slot.fee.amount > 0
        ? [{ label: "Evening slot", amount: slot.fee.amount }]
        : []),
      ...(shortfall > 0
        ? [{ label: "Small order fee", amount: shortfall }]
        : []),
    ];
    const tax = Math.round(subtotal * 0.1);
    const totalMinor =
      subtotal + fees.reduce((total, fee) => total + fee.amount, 0) + tax;
    const quote: QuoteRow = {
      id: this.#id("qt"),
      storeId: store.id,
      lines,
      slotId: slot.id,
      totalMinor,
      expiresAt: this.#now() + 15 * 60_000,
    };
    this.#quotes.set(quote.id, quote);
    if (this.faults.has("slot_taken")) this.holds.set(slot.id, "taken");
    return Response.json({
      id: quote.id,
      store: { id: store.id, name: store.name },
      slot: { id: slot.id, start: slot.start, end: slot.end },
      lines: lines.map((line) => ({
        item_id: line.itemId,
        name: line.name,
        quantity: line.quantity,
        unit_price: this.#money(line.unitMinor),
        total: this.#money(line.unitMinor * line.quantity),
        substitution: line.rule,
      })),
      subtotal: this.#money(subtotal),
      fees: fees.map((fee) => ({
        label: fee.label,
        amount: this.#money(fee.amount),
      })),
      taxes: [{ label: "GST", amount: this.#money(tax) }],
      total: this.#money(totalMinor),
      expires_at: new Date(quote.expiresAt).toISOString(),
      cancel: { possible: true, fee_after: this.#money(500) },
    });
  }

  #place(body: string, key: string | null): Response {
    const request = z
      .object({
        quote_id: z.string(),
        approved_total: z.object({ amount: z.number(), currency: z.string() }),
      })
      .parse(JSON.parse(body));
    const quote = this.#quotes.get(request.quote_id);
    if (!quote) return this.#error(404, "quote_expired");
    if (quote.expiresAt <= this.#now())
      return this.#error(409, "quote_expired");
    if (key) {
      const earlier = this.orders.find((row) => row.key === key);
      if (earlier)
        return earlier.quote.id === quote.id
          ? Response.json(this.#orderJson(earlier))
          : this.#error(409, "duplicate");
    } else if (
      !this.faults.has("duplicate_submit") &&
      this.orders.some((row) => row.quote.id === quote.id)
    ) {
      return this.#error(409, "duplicate");
    }
    if (this.holds.get(quote.slotId) === "taken")
      return this.#error(409, "slot_gone");
    const total = this.faults.has("price_changed")
      ? quote.totalMinor + 120
      : quote.totalMinor;
    if (
      request.approved_total.amount !== total ||
      request.approved_total.currency !== this.currency
    ) {
      return this.#error(409, "price_changed");
    }
    if (this.faults.has("payment_declined"))
      return this.#error(402, "payment_declined");
    const order: GroceryOrder = {
      id: this.#id("ord"),
      reference: `G${String(this.#counter).padStart(4, "0")}`,
      quote,
      key,
      state: "placed",
      totalMinor: total,
      proposals: [],
      refunded: [],
    };
    this.orders.push(order);
    if (this.faults.has("lost_answer"))
      return this.#error(504, "gateway_timeout");
    return Response.json(this.#orderJson(order));
  }

  /**
   * The shopper picks: a line that is out (the first, under `out_at_pick`) is refunded if its rule
   * is `none`, or gets one proposed replacement otherwise.
   */
  pick(orderId: string, replacementId: string) {
    const order = this.orders.find((row) => row.id === orderId);
    if (!order) throw new Error(`no order ${orderId}`);
    order.state = "preparing";
    const line = order.quote.lines[0];
    if (!this.faults.has("out_at_pick") || !line) return;
    if (line.rule === "none") {
      order.refunded.push(line.itemId);
      order.totalMinor -= line.unitMinor * line.quantity;
      return;
    }
    order.proposals.push({
      id: this.#id("sub"),
      itemId: line.itemId,
      replacementId,
    });
  }

  advance(orderId: string, state: string) {
    const order = this.orders.find((row) => row.id === orderId);
    if (!order) throw new Error(`no order ${orderId}`);
    order.state = state;
  }

  #proposalJson(order: GroceryOrder, proposal: Proposal) {
    const line = order.quote.lines.find(
      (row) => row.itemId === proposal.itemId
    );
    const replacement = stores
      .flatMap((store) => store.items)
      .find((item) => item.id === proposal.replacementId);
    return {
      id: proposal.id,
      item_id: proposal.itemId,
      original: {
        name: line?.name ?? "",
        price: this.#money(line?.unitMinor ?? 0),
      },
      replacement: {
        id: proposal.replacementId,
        name: replacement?.name ?? "",
        price: this.#money(replacement?.priceMinor ?? 0),
      },
      quantity: line?.quantity ?? 1,
      answer_by: new Date(this.#now() + 10 * 60_000).toISOString(),
    };
  }

  #cancelQuote(order: GroceryOrder) {
    if (
      this.faults.has("no_cancel") ||
      order.state === "delivered" ||
      order.state === "cancelled"
    ) {
      return { possible: false, why: "too_late" };
    }
    const fee =
      this.faults.has("cancel_fee") || order.state !== "placed" ? 500 : 0;
    return { possible: true, fee: this.#money(fee) };
  }

  #orderJson(order: GroceryOrder) {
    return {
      id: order.id,
      reference: order.reference,
      state: order.state,
      total: this.#money(order.totalMinor),
      eta_minutes: order.state === "delivered" ? 0 : 60,
      track_url: `https://grocer.replica.invalid/orders/${order.id}`,
      cancel: { possible: order.state === "placed" },
      refunded: order.refunded,
    };
  }
}
