/**
 * ONDC, India's open commerce network, as a buyer app (BAP) on the Beckn protocol (decision GRQ11),
 * built from ONDC's public retail specification (v1.2.0) and its staging registry. One adapter for
 * groceries (`ONDC:RET10`) and food (`ONDC:RET11`): any seller app on the network answers.
 *
 * Each step sends a signed request and waits for the signed `on_<action>` answers in the inbox:
 * - search: to the gateway, which fans out; every seller's catalogue is gathered for the window;
 * - select: the cart to one seller app, answered with a quote whose breakup names every charge;
 * - init then confirm: the order with our own order id, cash on delivery only until we are a
 *   registered collector (GR-6). The order id is ours, so a lost confirm is read back by `status`
 *   with it, never sent blind;
 * - status and cancel by that id. Issues go through ONDC's IGM, not built yet: handed back.
 *
 * Nothing goes on the network until the founders register a subscriber with ONDC; staging is the
 * default and production hosts must be set by name. The buyer's name and phone go only into `init`
 * and `confirm`, after their yes and `share_details` for the seller (GR-5).
 *
 * Ids carry what Beckn's context needs: a store is `bppId|bppUri|providerId|locationId`, a quote
 * and an order carry their transaction and drop-off as base64url JSON.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import type {
  DropOff,
  OnDemandVertical,
  ProviderOrderState,
  QuotedLine,
} from "@core/ports/booking/on-demand";
import { createGroceryLinkPort } from "@core/ports/booking/groceries";
import type { GroceryPort, GroceryQuote } from "@core/ports/booking/groceries";
import type { FeeLine } from "@core/ports/booking/offers";
import type { OndcInbox } from "./inbox";
import { authorizationFor, privateKeyOf } from "./signing";
import type { Signer } from "./signing";

const ondcHosts = {
  staging: {
    registry: "https://staging.registry.ondc.org",
    gateway: "https://staging.gateway.proteantech.in",
  },
} as const;

const domains: Readonly<Record<"grocery" | "food", string>> = {
  grocery: "ONDC:RET10",
  food: "ONDC:RET11",
};
const searchWindowMs = 8000;
const answerWindowMs = 15_000;

export interface Contact {
  readonly name: string;
  readonly phone: string;
}

export interface OndcDeps extends AdapterDeps {
  readonly inbox: OndcInbox;
  /** The buyer's name and phone for this seller, after `share_details` (GR-5). Throws without it. */
  readonly contact: (ctl: Ctl) => Promise<Contact>;
  readonly vertical?: "grocery" | "food" | undefined;
  /** How long a search gathers catalogues, and how long any other answer may take. */
  readonly windowsMs?:
    | { readonly search: number; readonly answer: number }
    | undefined;
}

const money = z.looseObject({ currency: z.string(), value: z.string() });

const catalogSchema = z.looseObject({
  message: z.looseObject({
    catalog: z.looseObject({
      "bpp/providers": z.array(
        z.looseObject({
          id: z.string(),
          descriptor: z.looseObject({ name: z.string() }),
          locations: z.array(z.looseObject({ id: z.string() })).optional(),
          items: z
            .array(
              z.looseObject({
                id: z.string(),
                descriptor: z.looseObject({ name: z.string() }),
                price: money,
                quantity: z
                  .looseObject({
                    available: z.looseObject({ count: z.string() }).optional(),
                  })
                  .optional(),
                location_id: z.string().optional(),
                "@ondc/org/cancellable": z.boolean().optional(),
              })
            )
            .optional(),
        })
      ),
    }),
  }),
});

const rawQuoteSchema = z.looseObject({
  message: z.looseObject({ order: z.looseObject({ quote: jsonObjectSchema }) }),
});

const errorSchema = z.looseObject({
  error: z
    .looseObject({
      code: z.string().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

const quoteOrderSchema = z.looseObject({
  message: z.looseObject({
    order: z.looseObject({
      fulfillments: z
        .array(
          z.looseObject({
            id: z.string(),
            "@ondc/org/TAT": z.string().optional(),
          })
        )
        .optional(),
      quote: z.looseObject({
        price: money,
        breakup: z.array(
          z.looseObject({
            "@ondc/org/item_id": z.string(),
            "@ondc/org/item_quantity": z
              .looseObject({ count: z.number() })
              .optional(),
            "@ondc/org/title_type": z.string(),
            title: z.string(),
            price: money,
            item: z.looseObject({ price: money.optional() }).optional(),
          })
        ),
        ttl: z.string().optional(),
      }),
    }),
  }),
});

const orderSchema = z.looseObject({
  message: z.looseObject({
    order: z.looseObject({
      id: z.string(),
      state: z.string(),
      quote: z.looseObject({ price: money }).optional(),
      fulfillments: z
        .array(
          z.looseObject({
            state: z
              .looseObject({ descriptor: z.looseObject({ code: z.string() }) })
              .optional(),
          })
        )
        .optional(),
    }),
  }),
});

/** Rupees as ONDC writes them ("30.00") in paise; null when it is not money. */
function paise(value: string) {
  return /^-?\d+(?:\.\d{1,2})?$/u.test(value.trim())
    ? Math.round(Number(value) * 100)
    : null;
}

const quoteRef = z.object({
  t: z.string(),
  s: z.string(),
  f: z.string(),
  gps: z.string(),
  area: z.string(),
  addr: z.string(),
});
const orderRef = z.object({ t: z.string(), s: z.string(), o: z.string() });

const pack = (value: z.input<typeof quoteRef> | z.input<typeof orderRef>) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
function unpack<T extends z.ZodType>(schema: T, text: string): z.infer<T> {
  try {
    return schema.parse(
      JSON.parse(Buffer.from(text, "base64url").toString("utf8"))
    );
  } catch {
    throw new OrderRefusedError("not_found", "Not an ONDC id from here.");
  }
}

const storeOf = (id: string) => {
  const [bppId = "", bppUri = "", providerId = "", locationId = ""] =
    id.split("|");
  if (!bppId || !bppUri.startsWith("https://") || !providerId)
    throw new OrderRefusedError("not_found", "Not an ONDC store id.");
  return { bppId, bppUri, providerId, locationId };
};

/** Fulfilment and order words to the port's states. */
export function stateOf(
  orderState: string,
  fulfilment: string | undefined
): ProviderOrderState {
  const code = (fulfilment ?? "").toLowerCase();
  if (/cancel/u.test(orderState.toLowerCase()) || code === "cancelled")
    return "cancelled";
  if (code === "order-delivered" || orderState === "Completed")
    return "delivered";
  if (code === "out-for-delivery") return "on_the_way";
  if (code === "order-picked-up") return "picked_up";
  if (code === "agent-assigned") return "driver_assigned";
  if (code === "packed") return "preparing";
  return orderState === "Created" ? "placed" : "accepted";
}

/** The drop-off as Beckn wants it: a point and a PIN code. Both are needed. */
function whereOf(to: DropOff) {
  const pin = /\b(\d{6})\b(?!.*\b\d{6}\b)/u.exec(to.address)?.[1];
  if (!to.point || !pin)
    throw new OrderRefusedError(
      "out_of_range",
      "ONDC needs the drop-off's point and PIN code."
    );
  return {
    gps: `${to.point.latitude.toFixed(6)},${to.point.longitude.toFixed(6)}`,
    area: pin,
  };
}

export function createOndcPort(deps: OndcDeps): GroceryPort {
  const vertical: OnDemandVertical = deps.vertical ?? "grocery";
  const domain = domains[deps.vertical ?? "grocery"];
  const links = createGroceryLinkPort({
    provider: "ondc-link",
    supplier: "ONDC",
    hosts: ["ondc.org"],
    templates: {
      search: { origin: "https://ondc.org", path: "/ondc-buyer-apps/" },
    },
  });
  const gateway = deps.env.ONDC_GATEWAY_URL ?? ondcHosts.staging.gateway;
  const bapUri = deps.env.ONDC_BAP_URI ?? "";

  function signer(): Signer {
    const subscriberId = deps.env.ONDC_SUBSCRIBER_ID;
    const uniqueKeyId = deps.env.ONDC_UNIQUE_KEY_ID;
    const key = deps.env.ONDC_SIGNING_PRIVATE_KEY;
    if (
      !subscriberId ||
      !uniqueKeyId ||
      !key ||
      !bapUri.startsWith("https://")
    ) {
      throw new PortError(
        "on_demand.unconfigured",
        "ONDC is not registered here.",
        { retryable: false }
      );
    }
    return { subscriberId, uniqueKeyId, privateKey: privateKeyOf(key) };
  }

  function context(
    action: string,
    transactionId: string,
    subscriberId: string,
    bpp?: { bppId: string; bppUri: string }
  ) {
    const base = {
      domain,
      country: "IND",
      city: "*",
      action,
      core_version: "1.2.0",
      bap_id: subscriberId,
      bap_uri: bapUri,
      transaction_id: transactionId,
      message_id: randomUUID(),
      timestamp: new Date(deps.now()).toISOString(),
      ttl: "PT30S",
    };
    if (!bpp) return base;
    return { ...base, bpp_id: bpp.bppId, bpp_uri: bpp.bppUri };
  }

  /** Sends one signed request and waits for its answers. */
  async function exchange(
    target: string,
    action: string,
    transactionId: string,
    message: JsonObject,
    ctl: Ctl,
    bpp?: { bppId: string; bppUri: string }
  ) {
    const me = signer();
    const ctx = context(action, transactionId, me.subscriberId, bpp);
    if (!target.startsWith("https://"))
      throw new OrderRefusedError(
        "not_found",
        "A seller app must be on https."
      );
    const body = JSON.stringify({ context: ctx, message });
    const windowMs =
      action === "search"
        ? (deps.windowsMs?.search ?? searchWindowMs)
        : (deps.windowsMs?.answer ?? answerWindowMs);
    deps.inbox.expect(transactionId, ctx.message_id, `on_${action}`, windowMs);
    const response = await deps
      .fetch(`${target.replace(/\/$/u, "")}/${action}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: authorizationFor(me, body, deps.now() / 1000),
        },
        body,
        signal: ctl.signal,
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "on_demand.unreachable",
          "The ONDC network did not answer.",
          { retryable: true, cause }
        );
      });
    const acked = z
      .looseObject({
        message: z.looseObject({ ack: z.looseObject({ status: z.string() }) }),
      })
      .safeParse(await response.json().catch(() => null));
    if (!response.ok || acked.data?.message.ack.status !== "ACK") {
      throw new PortError("on_demand.nack", `ONDC refused the ${action}.`, {
        retryable: response.status >= 500,
      });
    }
    return deps.inbox.collect(transactionId, ctx.message_id, `on_${action}`, {
      windowMs,
      first: action !== "search",
      signal: ctl.signal,
    });
  }

  function only<T extends z.ZodType>(
    schema: T,
    answers: readonly unknown[],
    what: string
  ): z.infer<T> {
    const [first] = answers;
    if (first === undefined)
      throw new PortError(
        "on_demand.no_answer",
        `No seller answered the ${what}.`,
        { retryable: true }
      );
    const failed = errorSchema.safeParse(first).data?.error;
    if (failed?.code) {
      if (
        failed.code === "40002" ||
        /stock|unavailable/iu.test(failed.message ?? "")
      )
        throw new OrderRefusedError("item_unavailable", "Out of stock.");
      if (/servic|range|deliver/iu.test(failed.message ?? ""))
        throw new OrderRefusedError("out_of_range", "Not delivered there.");
      throw new PortError(
        "on_demand.seller_error",
        `The seller said no (${failed.code}).`,
        { retryable: false }
      );
    }
    const parsed = schema.safeParse(first);
    if (!parsed.success)
      throw new PortError(
        "on_demand.shape",
        `The ${what} answer did not parse.`,
        { retryable: false }
      );
    return parsed.data;
  }

  async function catalog(text: string, to: DropOff, ctl: Ctl) {
    const where = whereOf(to);
    const answers = await exchange(
      gateway,
      "search",
      randomUUID(),
      {
        intent: {
          item: { descriptor: { name: text } },
          fulfillment: {
            type: "Delivery",
            end: {
              location: { gps: where.gps, address: { area_code: where.area } },
            },
          },
          payment: {
            "@ondc/org/buyer_app_finder_fee_type": "percent",
            "@ondc/org/buyer_app_finder_fee_amount": "0",
          },
        },
      },
      ctl
    );
    return answers.flatMap((answer) => {
      const parsed = catalogSchema.safeParse(answer);
      const bppId = answer.context.bpp_id;
      const bppUri = answer.context.bpp_uri;
      if (!parsed.success || !bppId || !bppUri?.startsWith("https://"))
        return [];
      return parsed.data.message.catalog["bpp/providers"].map((provider) => ({
        bppId,
        bppUri,
        provider,
      }));
    });
  }

  return {
    ...links,
    provider: "ondc",
    supplier: "ONDC",
    vertical: "grocery",
    route: "partner",
    can: {
      search: true,
      menu: false,
      quote: true,
      place: true,
      track: true,
      cancel: true,
      cancelQuote: false,
      issue: false,
      scheduled: false,
      tip: false,
      idempotentPlace: false,
    },
    groceryCan: { ...links.groceryCan, products: true },
    async search(query, ctl) {
      const text =
        "items" in query
          ? (query.items[0] ?? "")
          : "text" in query
            ? query.text
            : "";
      const found = await catalog(text, query.to, ctl);
      const limit = "maxResults" in query ? query.maxResults : 5;
      return found.slice(0, limit).map(({ bppId, bppUri, provider }) => ({
        storeId: `${bppId}|${bppUri}|${provider.id}|${provider.locations?.[0]?.id ?? ""}`,
        name: provider.descriptor.name,
        open: true,
      }));
    },
    async products(storeId, text, to, ctl) {
      const store = storeOf(storeId);
      const found = await catalog(text, to, ctl);
      const mine = found.find(
        (row) =>
          row.bppId === store.bppId && row.provider.id === store.providerId
      );
      return (mine?.provider.items ?? []).map((item) => ({
        itemId: item.id,
        name: item.descriptor.name,
        price: {
          amountMinor: paise(item.price.value) ?? 0,
          currency: item.price.currency,
        },
        available: Number(item.quantity?.available?.count ?? "0") > 0,
      }));
    },
    async quote(cart, ctl): Promise<GroceryQuote> {
      const store = storeOf(cart.storeId);
      const where = whereOf(cart.to);
      const transactionId = randomUUID();
      const answers = await exchange(
        store.bppUri,
        "select",
        transactionId,
        {
          order: {
            provider: {
              id: store.providerId,
              locations: store.locationId ? [{ id: store.locationId }] : [],
            },
            items: cart.lines.map((line): JsonObject =>
              store.locationId
                ? {
                    id: line.itemId,
                    location_id: store.locationId,
                    quantity: { count: line.quantity },
                  }
                : { id: line.itemId, quantity: { count: line.quantity } }
            ),
            fulfillments: [
              {
                end: {
                  location: {
                    gps: where.gps,
                    address: { area_code: where.area },
                  },
                },
              },
            ],
          },
        },
        ctl,
        store
      );
      const { order } = only(quoteOrderSchema, answers, "select").message;
      const lines: QuotedLine[] = [];
      const fees: FeeLine[] = [];
      const taxes: FeeLine[] = [];
      const promotions: FeeLine[] = [];
      for (const row of order.quote.breakup) {
        const amount = paise(row.price.value);
        if (amount === null)
          throw new PortError(
            "on_demand.shape",
            "A breakup line is not money.",
            { retryable: false }
          );
        const at = {
          amountMinor: Math.abs(amount),
          currency: row.price.currency,
        };
        const type = row["@ondc/org/title_type"];
        if (type === "item") {
          const quantity = row["@ondc/org/item_quantity"]?.count ?? 1;
          const unit =
            paise(row.item?.price?.value ?? "") ??
            Math.round(amount / quantity);
          lines.push({
            itemId: row["@ondc/org/item_id"],
            name: row.title,
            quantity,
            unitPrice: { amountMinor: unit, currency: row.price.currency },
            lineTotal: at,
          });
        } else if (type === "tax") taxes.push({ label: row.title, amount: at });
        else if (type === "discount" || amount < 0)
          promotions.push({ label: row.title, amount: at });
        else if (amount > 0) fees.push({ label: row.title, amount: at });
      }
      const total = paise(order.quote.price.value);
      if (total === null)
        throw new PortError(
          "on_demand.shape",
          "The quote's total is not money.",
          { retryable: false }
        );
      const fulfillment = order.fulfillments?.[0]?.id ?? "1";
      const tat = /^PT(\d+)M$/u.exec(
        order.fulfillments?.[0]?.["@ondc/org/TAT"] ?? ""
      )?.[1];
      return {
        quoteId: pack({
          t: transactionId,
          s: cart.storeId,
          f: fulfillment,
          gps: where.gps,
          area: where.area,
          addr: cart.to.address,
        }),
        provider: "ondc",
        vertical,
        storeId: cart.storeId,
        storeName: store.providerId,
        lines,
        subtotal: {
          amountMinor: lines.reduce(
            (sum, line) => sum + line.lineTotal.amountMinor,
            0
          ),
          currency: order.quote.price.currency,
        },
        fees,
        taxes,
        promotions,
        total: { amountMinor: total, currency: order.quote.price.currency },
        etaMinutes: tat ? Number(tat) : undefined,
        expiresAt: new Date(deps.now() + 10 * 60_000).toISOString(),
        cancel: {
          possible: true,
          terms: "The seller's own cancellation terms apply.",
        },
      };
    },
    async place(request, ctl) {
      const { quote, approved } = request;
      if (request.paymentRef !== "cash") {
        throw new OrderRefusedError(
          "not_allowed",
          "On ONDC we take cash on delivery until we are a registered collector."
        );
      }
      if (
        approved.amountMinor !== quote.total.amountMinor ||
        approved.currency !== quote.total.currency
      ) {
        throw new OrderRefusedError(
          "price_changed",
          "The yes does not match the quote."
        );
      }
      const ref = unpack(quoteRef, quote.quoteId);
      const store = storeOf(ref.s);
      const contact = await deps.contact(ctl);
      const orderId =
        `${deps.env.ONDC_SUBSCRIBER_ID ?? "bap"}-${request.idempotencyKey}`.slice(
          0,
          64
        );
      const stamp = new Date(deps.now()).toISOString();
      const order = {
        provider: {
          id: store.providerId,
          locations: store.locationId ? [{ id: store.locationId }] : [],
        },
        items: quote.lines.map((line) => ({
          id: line.itemId,
          fulfillment_id: ref.f,
          quantity: { count: line.quantity },
        })),
        billing: {
          name: contact.name,
          phone: contact.phone,
          address: {
            name: contact.name,
            building: ref.addr,
            area_code: ref.area,
            country: "IND",
          },
          created_at: stamp,
          updated_at: stamp,
        },
        fulfillments: [
          {
            id: ref.f,
            type: "Delivery",
            end: {
              contact: { phone: contact.phone },
              location: {
                gps: ref.gps,
                address: {
                  name: contact.name,
                  building: ref.addr,
                  area_code: ref.area,
                  country: "IND",
                },
              },
            },
          },
        ],
      };
      const initAnswers = await exchange(
        store.bppUri,
        "init",
        ref.t,
        { order },
        ctl,
        store
      );
      const initAnswer = only(quoteOrderSchema, initAnswers, "init").message
        .order;
      // The seller's own quote goes back in `confirm` exactly as it came.
      const sellerQuote = rawQuoteSchema.parse(initAnswers[0]).message.order
        .quote;
      if (paise(initAnswer.quote.price.value) !== approved.amountMinor) {
        throw new OrderRefusedError(
          "price_changed",
          "The seller's total moved after the yes."
        );
      }
      const confirmed = only(
        orderSchema,
        await exchange(
          store.bppUri,
          "confirm",
          ref.t,
          {
            order: {
              ...order,
              id: orderId,
              state: "Created",
              quote: sellerQuote,
              payment: {
                type: "ON-FULFILLMENT",
                status: "NOT-PAID",
                collected_by: "BPP",
                params: {
                  amount: initAnswer.quote.price.value,
                  currency: approved.currency,
                },
              },
              created_at: stamp,
              updated_at: stamp,
            },
          },
          ctl,
          store
        ),
        "confirm"
      ).message.order;
      return {
        orderId: pack({ t: ref.t, s: ref.s, o: confirmed.id }),
        reference: confirmed.id,
        state: stateOf(
          confirmed.state,
          confirmed.fulfillments?.[0]?.state?.descriptor.code
        ),
        total: {
          amountMinor:
            paise(confirmed.quote?.price.value ?? "") ?? approved.amountMinor,
          currency: approved.currency,
        },
        cancel: { possible: true },
      };
    },
    async track(orderId, ctl) {
      const ref = unpack(orderRef, orderId);
      const store = storeOf(ref.s);
      const answers = await exchange(
        store.bppUri,
        "status",
        ref.t,
        { order_id: ref.o },
        ctl,
        store
      );
      if (answers.length === 0) return null;
      const order = only(orderSchema, answers, "status").message.order;
      return {
        orderId,
        reference: order.id,
        state: stateOf(
          order.state,
          order.fulfillments?.[0]?.state?.descriptor.code
        ),
        total: {
          amountMinor: paise(order.quote?.price.value ?? "") ?? 0,
          currency: order.quote?.price.currency ?? "INR",
        },
        cancel: { possible: !/completed|cancel/iu.test(order.state) },
      };
    },
    cancelQuote: () =>
      Promise.reject(
        new OrderRefusedError(
          "not_allowed",
          "ONDC states a cancel fee only on cancel."
        )
      ),
    async cancel(orderId, _key, ctl) {
      const ref = unpack(orderRef, orderId);
      const store = storeOf(ref.s);
      const order = only(
        orderSchema,
        await exchange(
          store.bppUri,
          "cancel",
          ref.t,
          { order_id: ref.o, cancellation_reason_id: "001" },
          ctl,
          store
        ),
        "cancel"
      ).message.order;
      return {
        orderId,
        reference: order.id,
        state: stateOf(
          order.state,
          order.fulfillments?.[0]?.state?.descriptor.code
        ),
        total: {
          amountMinor: paise(order.quote?.price.value ?? "") ?? 0,
          currency: order.quote?.price.currency ?? "INR",
        },
        cancel: { possible: false },
      };
    },
    reportIssue: () => Promise.resolve({ status: "handed_back" }),
    // ONDC is a network, not one app: the person's own buyer app is theirs to choose.
    link: () => null,
  };
}

/** The registry's key for a subscriber, asked with our own signature (lookup v2.0). */
export function registryLookup(deps: AdapterDeps) {
  return async (
    subscriberId: string,
    uniqueKeyId: string
  ): Promise<string | null> => {
    const id = deps.env.ONDC_SUBSCRIBER_ID;
    const ukid = deps.env.ONDC_UNIQUE_KEY_ID;
    const key = deps.env.ONDC_SIGNING_PRIVATE_KEY;
    if (!id || !ukid || !key) return null;
    const body = JSON.stringify({
      subscriber_id: subscriberId,
      ukId: uniqueKeyId,
    });
    const registry = deps.env.ONDC_REGISTRY_URL ?? ondcHosts.staging.registry;
    const response = await deps
      .fetch(`${registry}/v2.0/lookup`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: authorizationFor(
            {
              subscriberId: id,
              uniqueKeyId: ukid,
              privateKey: privateKeyOf(key),
            },
            body,
            deps.now() / 1000
          ),
        },
        body,
      })
      .catch(() => null);
    if (!response?.ok) return null;
    const rows = z
      .array(
        z.looseObject({
          subscriber_id: z.string(),
          ukId: z.string().optional(),
          signing_public_key: z.string(),
          valid_until: z.string().optional(),
        })
      )
      .safeParse(await response.json().catch(() => null));
    const row = rows.data?.find(
      (one) =>
        one.subscriber_id === subscriberId &&
        (one.ukId === undefined || one.ukId === uniqueKeyId) &&
        (one.valid_until === undefined ||
          Date.parse(one.valid_until) > deps.now())
    );
    return row?.signing_public_key ?? null;
  };
}
