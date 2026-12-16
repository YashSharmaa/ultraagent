/**
 * The grocery replica's partner API mapped to the grocery port (decision GRQ9): items for a list
 * line, delivery slots and holds, a quote bound to a slot with each line's substitution rule, a
 * place with an idempotency key, tracking, the shopper's proposed swaps and the person's answers,
 * cancel and issues. A real grocery partner adapter keeps this shape and swaps the base, the auth
 * and the field names. Every answer is parsed at the boundary.
 */
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { buildDeepLink } from "@core/ports/booking/deep-link";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import type { LinkTarget } from "@core/ports/booking/on-demand";
import {
  SlotRefusedError,
  extrasOf,
  slotOf,
} from "@core/ports/booking/groceries";
import type { GroceryPort, GroceryQuote } from "@core/ports/booking/groceries";

const base = "https://grocer.replica.invalid";

type WireBody = Readonly<Record<string, JsonValue | undefined>>;

const money = z
  .object({ amount: z.number().int(), currency: z.string() })
  .transform((wire) => ({ amountMinor: wire.amount, currency: wire.currency }));
const fee = z.object({ label: z.string(), amount: money });

const refusals = z.enum([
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

const states = z
  .enum([
    "placed",
    "accepted",
    "preparing",
    "on_the_way",
    "delivered",
    "cancelled",
    "failed",
  ])
  .catch("failed");

const orderSchema = z
  .object({
    id: z.string(),
    reference: z.string(),
    state: states,
    total: money,
    eta_minutes: z.number().optional(),
    track_url: z.string().optional(),
    cancel: z.object({ possible: z.boolean() }),
  })
  .transform((wire) => ({
    orderId: wire.id,
    reference: wire.reference,
    state: wire.state,
    total: wire.total,
    etaMinutes: wire.eta_minutes,
    trackLink: wire.track_url,
    cancel: { possible: wire.cancel.possible },
  }));

const slotSchema = z.object({
  id: z.string(),
  start: z.string(),
  end: z.string(),
  fee: money.optional(),
  available: z.boolean(),
});

const quoteSchema = z.object({
  id: z.string(),
  store: z.object({ id: z.string(), name: z.string() }),
  slot: z.object({ id: z.string(), start: z.string(), end: z.string() }),
  lines: z.array(
    z.object({
      item_id: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      unit_price: money,
      total: money,
      substitution: z.string(),
    })
  ),
  subtotal: money,
  fees: z.array(fee),
  taxes: z.array(fee),
  total: money,
  expires_at: z.string(),
  cancel: z.object({ possible: z.boolean(), fee_after: money.optional() }),
});

const proposalsSchema = z.object({
  proposals: z.array(
    z.object({
      id: z.string(),
      item_id: z.string(),
      original: z.object({ name: z.string(), price: money }),
      replacement: z.object({ id: z.string(), name: z.string(), price: money }),
      quantity: z.number().int(),
      answer_by: z.string().optional(),
    })
  ),
});

const errorSchema = z.object({ error: z.object({ code: z.string() }) });

function link(target: LinkTarget) {
  if (target.kind === "search")
    return buildDeepLink(
      { origin: base, path: "/search", query: { q: "{text}" } },
      { text: target.text }
    );
  if (target.kind === "store" || target.kind === "reorder")
    return buildDeepLink(
      { origin: base, path: "/store/{id}" },
      { id: target.storeId }
    );
  if (target.kind === "order")
    return buildDeepLink(
      { origin: base, path: "/orders/{id}" },
      { id: target.orderId }
    );
  return null;
}

export function createSimulatedGrocerPort(deps: AdapterDeps): GroceryPort {
  async function call<TSchema extends z.ZodType>(
    schema: TSchema,
    request: {
      method: "GET" | "POST";
      path: string;
      body?: WireBody;
      key?: string;
      slotId?: string;
    },
    ctl: Ctl
  ): Promise<z.infer<TSchema>> {
    const headers = new Headers({ "content-type": "application/json" });
    if (request.key) headers.set("idempotency-key", request.key);
    const init: RequestInit = {
      method: request.method,
      headers,
      signal: ctl.signal,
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
    const code = errorSchema.safeParse(json).data?.error.code;
    if ((code === "slot_gone" || code === "slot_full") && request.slotId) {
      throw new SlotRefusedError(
        code === "slot_full" ? "full" : "gone",
        request.slotId
      );
    }
    const refusal = refusals.safeParse(code);
    if (refusal.success)
      throw new OrderRefusedError(refusal.data, `refused: ${refusal.data}`);
    throw new PortError(
      "on_demand.transport",
      `status ${String(response.status)}`,
      {
        retryable: response.status >= 500,
      }
    );
  }

  const order = (path: string, ctl: Ctl, body?: WireBody, key?: string) =>
    call(
      orderSchema,
      body === undefined
        ? { method: "GET", path }
        : { method: "POST", path, body, key },
      ctl
    );

  return {
    provider: "simulated-grocer",
    supplier: "Replica Grocer",
    vertical: "grocery",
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
      scheduled: true,
      tip: false,
      idempotentPlace: true,
    },
    groceryCan: {
      products: true,
      slots: true,
      holdSlot: true,
      substitutionRules: true,
      answerSubstitutions: true,
      listLink: false,
    },
    async search(_query, ctl) {
      const wire = await call(
        z.object({
          stores: z.array(
            z.object({
              id: z.string(),
              name: z.string(),
              open: z.boolean(),
              eta_minutes: z.number(),
              delivery_fee: money,
              minimum_order: money,
            })
          ),
        }),
        { method: "GET", path: "/v1/stores" },
        ctl
      );
      return wire.stores.map((store) => ({
        storeId: store.id,
        name: store.name,
        open: store.open,
        etaMinutes: store.eta_minutes,
        deliveryFee: store.delivery_fee,
        minimumOrder: store.minimum_order,
        link: link({ kind: "store", storeId: store.id }) ?? undefined,
      }));
    },
    menu(storeId, ctl) {
      return this.products(storeId, "", { address: "" }, ctl);
    },
    async products(storeId, text, _to, ctl) {
      const wire = await call(
        z.object({
          items: z.array(
            z.object({
              id: z.string(),
              name: z.string(),
              price: money,
              unit: z.string(),
              available: z.boolean(),
            })
          ),
        }),
        {
          method: "GET",
          path: `/v1/stores/${encodeURIComponent(storeId)}/items?q=${encodeURIComponent(text)}`,
        },
        ctl
      );
      return wire.items.map((item) => ({
        itemId: item.id,
        name: item.name,
        price: item.price,
        available: item.available,
        unit: item.unit,
      }));
    },
    async slots(query, ctl) {
      const wire = await call(
        z.object({ slots: z.array(slotSchema) }),
        {
          method: "GET",
          path: `/v1/stores/${encodeURIComponent(query.storeId)}/slots?days=${String(query.days)}`,
        },
        ctl
      );
      return wire.slots.map((slot) => ({
        slotId: slot.id,
        start: slot.start,
        end: slot.end,
        fee: slot.fee,
        available: slot.available,
      }));
    },
    async holdSlot(storeId, slotId, ctl) {
      const wire = await call(
        z.object({ slot_id: z.string(), held_until: z.string() }),
        {
          method: "POST",
          path: `/v1/stores/${encodeURIComponent(storeId)}/slots/${encodeURIComponent(slotId)}/hold`,
          body: {},
          slotId,
        },
        ctl
      );
      return { slotId: wire.slot_id, heldUntil: wire.held_until };
    },
    async quote(cart, ctl): Promise<GroceryQuote> {
      const extras = extrasOf(cart);
      if (!extras.slotId)
        throw new OrderRefusedError(
          "not_allowed",
          "A grocery order needs a delivery slot."
        );
      const wire = await call(
        quoteSchema,
        {
          method: "POST",
          path: "/v1/quotes",
          slotId: extras.slotId,
          body: {
            store_id: cart.storeId,
            slot_id: extras.slotId,
            address: cart.to.address,
            lines: cart.lines.map((line) => {
              const rule = extras.rules?.[line.itemId];
              return {
                item_id: line.itemId,
                quantity: line.quantity,
                substitution: {
                  mode:
                    rule?.mode ??
                    (line.substitution === "allow" ? "similar" : "none"),
                },
              };
            }),
          },
        },
        ctl
      );
      return {
        quoteId: wire.id,
        provider: "simulated-grocer",
        vertical: "grocery",
        storeId: wire.store.id,
        storeName: wire.store.name,
        lines: wire.lines.map((line) => ({
          itemId: line.item_id,
          name: line.name,
          quantity: line.quantity,
          unitPrice: line.unit_price,
          lineTotal: line.total,
          substitution: line.substitution === "none" ? "none" : "allow",
        })),
        subtotal: wire.subtotal,
        fees: wire.fees,
        taxes: wire.taxes,
        promotions: [],
        total: wire.total,
        expiresAt: wire.expires_at,
        cancel: {
          possible: wire.cancel.possible,
          feeAfter: wire.cancel.fee_after,
        },
        slot: {
          slotId: wire.slot.id,
          start: wire.slot.start,
          end: wire.slot.end,
          available: true,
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
      const slot = slotOf(quote);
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
          slotId: slot?.slotId,
        },
        ctl
      );
    },
    async track(orderId, ctl) {
      try {
        return await order(`/v1/orders/${encodeURIComponent(orderId)}`, ctl);
      } catch (error) {
        if (error instanceof OrderRefusedError && error.refusal === "not_found")
          return null;
        throw error;
      }
    },
    cancelQuote: (orderId, ctl) =>
      call(
        z.object({
          possible: z.boolean(),
          fee: money.optional(),
          why: z.string().optional(),
        }),
        {
          method: "GET",
          path: `/v1/orders/${encodeURIComponent(orderId)}/cancel-quote`,
        },
        ctl
      ),
    cancel: (orderId, key, ctl) =>
      order(`/v1/orders/${encodeURIComponent(orderId)}/cancel`, ctl, {}, key),
    async reportIssue(report, ctl) {
      const wire = await call(
        z.object({
          status: z.enum(["refunded", "credited", "open", "refused"]),
          amount: money.optional(),
          case_id: z.string().optional(),
        }),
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
    async proposedSubstitutions(orderId, ctl) {
      const wire = await call(
        proposalsSchema,
        {
          method: "GET",
          path: `/v1/orders/${encodeURIComponent(orderId)}/substitutions`,
        },
        ctl
      );
      return wire.proposals.map((proposal) => ({
        proposalId: proposal.id,
        itemId: proposal.item_id,
        originalName: proposal.original.name,
        originalPrice: proposal.original.price,
        replacementId: proposal.replacement.id,
        replacementName: proposal.replacement.name,
        replacementPrice: proposal.replacement.price,
        quantity: proposal.quantity,
        answerBy: proposal.answer_by,
      }));
    },
    async answerSubstitutions(orderId, answers, key, ctl) {
      await order(
        `/v1/orders/${encodeURIComponent(orderId)}/substitutions`,
        ctl,
        {
          answers: answers.map((answer) => ({
            id: answer.proposalId,
            accept: answer.accept,
          })),
        },
        key
      );
    },
    listLink: () =>
      Promise.reject(
        new OrderRefusedError("not_allowed", "No list pages here.")
      ),
    link,
  };
}
