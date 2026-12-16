/**
 * The replica's partner API, in its own wire format, mapped to the on-demand port. A real partner
 * adapter keeps this shape and swaps the base, the auth header and the field names. Every answer
 * is parsed at the boundary; an answer that does not parse is a transport fault, never an order.
 */
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { buildDeepLink } from "@core/ports/booking/deep-link";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import type {
  LinkTarget,
  OnDemandPort,
  Quote,
} from "@core/ports/booking/on-demand";

const base = "https://replica.invalid";

/** A request body; an undefined field is left off the wire. */
type WireBody = Readonly<Record<string, JsonValue | undefined>>;

const moneySchema = z
  .object({ amount: z.number().int(), currency: z.string() })
  .transform((wire) => ({ amountMinor: wire.amount, currency: wire.currency }));

const feeSchema = z
  .object({ label: z.string(), amount: moneySchema })
  .transform((wire) => ({ label: wire.label, amount: wire.amount }));

const refusalSchema = z.enum([
  "item_unavailable",
  "price_changed",
  "store_closed",
  "out_of_range",
  "payment_declined",
  "duplicate",
  "quote_expired",
  "too_late",
  "not_allowed",
  "not_found",
]);

const stateSchema = z
  .enum([
    "placed",
    "accepted",
    "preparing",
    "driver_assigned",
    "picked_up",
    "on_the_way",
    "arriving",
    "delivered",
    "completed",
    "cancelled",
    "failed",
  ])
  .catch("failed");

const orderSchema = z
  .object({
    id: z.string(),
    reference: z.string(),
    state: stateSchema,
    total: moneySchema,
    eta_minutes: z.number().optional(),
    courier: z
      .object({ name: z.string().optional(), vehicle: z.string().optional() })
      .nullish(),
    track_url: z.string().optional(),
    cancel: z.object({ possible: z.boolean() }).optional(),
  })
  .transform((wire) => ({
    orderId: wire.id,
    reference: wire.reference,
    state: wire.state,
    total: wire.total,
    etaMinutes: wire.eta_minutes,
    courier: wire.courier ?? undefined,
    trackLink: wire.track_url,
    cancel: { possible: wire.cancel?.possible ?? false },
  }));

const storesSchema = z.object({
  stores: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      open: z.boolean(),
      eta_minutes: z.number(),
      delivery_fee: moneySchema,
    })
  ),
});

const itemsSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      price: moneySchema,
      available: z.boolean(),
      unit: z.string().optional(),
    })
  ),
});

const quoteSchema = z.object({
  id: z.string(),
  store: z.object({ id: z.string(), name: z.string() }),
  lines: z.array(
    z.object({
      item_id: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      unit_price: moneySchema,
      total: moneySchema,
    })
  ),
  subtotal: moneySchema,
  fees: z.array(feeSchema),
  taxes: z.array(feeSchema),
  tip: moneySchema.nullable(),
  promotions: z.array(feeSchema),
  surge: z.object({ multiplier: z.number(), amount: moneySchema }).nullable(),
  total: moneySchema,
  eta_minutes: z.number(),
  expires_at: z.string(),
  cancel: z.object({
    possible: z.boolean(),
    fee_after: moneySchema.optional(),
  }),
});

const cancelQuoteSchema = z.object({
  possible: z.boolean(),
  fee: moneySchema.optional(),
  why: z.string().optional(),
});

const issueSchema = z.object({
  status: z.enum(["refunded", "credited", "open", "refused"]),
  amount: moneySchema.optional(),
  case_id: z.string().optional(),
});

const errorSchema = z.object({ error: z.object({ code: z.string() }) });

function link(target: LinkTarget) {
  if (target.kind === "search") {
    return buildDeepLink(
      { origin: base, path: "/search", query: { q: "{text}" } },
      { text: target.text }
    );
  }
  if (target.kind === "store" || target.kind === "reorder") {
    return buildDeepLink(
      { origin: base, path: "/store/{id}" },
      { id: target.storeId }
    );
  }
  if (target.kind === "order") {
    return buildDeepLink(
      { origin: base, path: "/orders/{id}" },
      { id: target.orderId }
    );
  }
  return null;
}

export function createSimulatedOrdersPort(deps: AdapterDeps): OnDemandPort {
  async function call<TSchema extends z.ZodType>(
    schema: TSchema,
    request: {
      readonly method: "GET" | "POST";
      readonly path: string;
      readonly body?: WireBody;
      readonly key?: string;
    },
    ctl: Ctl
  ): Promise<z.infer<TSchema>> {
    const headers = new Headers({ "content-type": "application/json" });
    if (request.key) headers.set("idempotency-key", request.key);
    const init: RequestInit = {
      method: request.method,
      signal: ctl.signal,
      headers,
    };
    if (request.body !== undefined) init.body = JSON.stringify(request.body);
    const response = await deps.fetch(`${base}${request.path}`, init);
    const json: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const parsed = schema.safeParse(json);
      if (parsed.success) return parsed.data;
      throw new PortError("on_demand.shape", "an answer that does not parse", {
        retryable: false,
      });
    }
    const code = refusalSchema.safeParse(
      errorSchema.safeParse(json).data?.error.code
    );
    if (code.success)
      throw new OrderRefusedError(code.data, `refused: ${code.data}`);
    throw new PortError(
      "on_demand.transport",
      `status ${String(response.status)}`,
      {
        retryable: response.status >= 500,
      }
    );
  }

  return {
    provider: "simulated-orders",
    supplier: "Replica Eats",
    vertical: "food",
    route: "partner",
    can: {
      search: true,
      menu: true,
      quote: true,
      place: true,
      track: true,
      cancel: true,
      cancelQuote: true,
      issue: true,
      scheduled: false,
      tip: true,
      idempotentPlace: true,
    },
    async search(query, ctl) {
      const text =
        "text" in query
          ? query.text
          : "items" in query
            ? (query.items[0] ?? "")
            : query.to.address;
      const found = await call(
        storesSchema,
        { method: "GET", path: `/v1/stores?q=${encodeURIComponent(text)}` },
        ctl
      );
      return found.stores.map((store) => ({
        storeId: store.id,
        name: store.name,
        open: store.open,
        etaMinutes: store.eta_minutes,
        deliveryFee: store.delivery_fee,
        link: link({ kind: "store", storeId: store.id }) ?? undefined,
      }));
    },
    async menu(storeId, ctl) {
      const found = await call(
        itemsSchema,
        {
          method: "GET",
          path: `/v1/stores/${encodeURIComponent(storeId)}/items`,
        },
        ctl
      );
      return found.items.map((item) => ({
        itemId: item.id,
        name: item.name,
        price: item.price,
        available: item.available,
        unit: item.unit,
      }));
    },
    async quote(cart, ctl): Promise<Quote> {
      const body = {
        store_id: cart.storeId,
        lines: cart.lines.map((line) => ({
          item_id: line.itemId,
          quantity: line.quantity,
        })),
        address: cart.to.address,
        tip: cart.tip?.amountMinor,
        promo_code: cart.promoCode,
      };
      const wire = await call(
        quoteSchema,
        { method: "POST", path: "/v1/quotes", body },
        ctl
      );
      return {
        quoteId: wire.id,
        provider: "simulated-orders",
        vertical: cart.vertical,
        storeId: wire.store.id,
        storeName: wire.store.name,
        lines: wire.lines.map((line) => ({
          itemId: line.item_id,
          name: line.name,
          quantity: line.quantity,
          unitPrice: line.unit_price,
          lineTotal: line.total,
        })),
        subtotal: wire.subtotal,
        fees: wire.fees,
        taxes: wire.taxes,
        tip: wire.tip ?? undefined,
        promotions: wire.promotions,
        surge: wire.surge ?? undefined,
        total: wire.total,
        etaMinutes: wire.eta_minutes,
        expiresAt: wire.expires_at,
        cancel: {
          possible: wire.cancel.possible,
          feeAfter: wire.cancel.fee_after,
        },
      };
    },
    async place(request, ctl) {
      const { approved, quote } = request;
      if (
        approved.currency !== quote.total.currency ||
        approved.amountMinor !== quote.total.amountMinor
      ) {
        throw new OrderRefusedError(
          "price_changed",
          "the yes does not match the quote"
        );
      }
      return call(
        orderSchema,
        {
          method: "POST",
          path: "/v1/orders",
          body: {
            quote_id: quote.quoteId,
            approved_total: {
              amount: approved.amountMinor,
              currency: approved.currency,
            },
          },
          key: request.idempotencyKey,
        },
        ctl
      );
    },
    async track(orderId, ctl) {
      try {
        return await call(
          orderSchema,
          { method: "GET", path: `/v1/orders/${encodeURIComponent(orderId)}` },
          ctl
        );
      } catch (error) {
        if (error instanceof OrderRefusedError && error.refusal === "not_found")
          return null;
        throw error;
      }
    },
    cancelQuote: (orderId, ctl) =>
      call(
        cancelQuoteSchema,
        {
          method: "GET",
          path: `/v1/orders/${encodeURIComponent(orderId)}/cancel-quote`,
        },
        ctl
      ),
    cancel: (orderId, idempotencyKey, ctl) =>
      call(
        orderSchema,
        {
          method: "POST",
          path: `/v1/orders/${encodeURIComponent(orderId)}/cancel`,
          body: {},
          key: idempotencyKey,
        },
        ctl
      ),
    async reportIssue(report, ctl) {
      const wire = await call(
        issueSchema,
        {
          method: "POST",
          path: `/v1/orders/${encodeURIComponent(report.orderId)}/issues`,
          body: { kind: report.kind, item_ids: [...(report.itemIds ?? [])] },
          key: report.idempotencyKey,
        },
        ctl
      );
      return { status: wire.status, amount: wire.amount, caseId: wire.case_id };
    },
    link,
  };
}
