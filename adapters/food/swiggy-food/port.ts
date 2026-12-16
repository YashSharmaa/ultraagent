/**
 * Swiggy Food on the on-demand port (decision FDL2): search, a menu, a priced cart, a place after
 * a yes, and tracking, through Swiggy's own Food MCP server with the person's own sign-in.
 *
 * What Swiggy does not offer, this does not pretend to: it has no cancel tool and no issue tool for
 * outside agents (cancelling is Swiggy's customer care, 080-67466729, or its app), so both hand
 * back to the app, which the lifecycle tells them. Swiggy does not de-duplicate a place, so before
 * each place this reads the cart and the active orders: a cart already ordered from is that order,
 * returned, never placed again; a cart whose total is not their yes is refused as a changed price.
 *
 * Amounts: Swiggy's reference does not state the unit of its cart amounts (read 2026-11-14). They
 * are read here as rupees, two decimals at most, and a quote whose lines and bill do not add up is
 * never put to a yes (`checkQuote`), so a wrong reading fails closed; the first staging response
 * settles it (decision FDL2).
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { Money } from "@core/ports/booking/offers";
import { buildDeepLink } from "@core/ports/booking/deep-link";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import type {
  Cart,
  LinkTarget,
  OnDemandPort,
  ProviderOrder,
  ProviderOrderState,
  Quote,
} from "@core/ports/booking/on-demand";
import { createSwiggyMcp } from "./mcp";
import type { SwiggyMcpDeps } from "./mcp";

/** The site the browser route orders on, for the food site driver (FD-6). */
export const site = "https://www.swiggy.com";
const currency = "INR";

/** A payment method the person chose in Swiggy, carried in `paymentRef` as `swiggy:<group>`. */
const paymentPrefix = "swiggy:";

const rupees = z.union([
  z.number(),
  z
    .string()
    .regex(/^\d+(?:\.\d{1,2})?$/u)
    .transform(Number),
]);
const inr = (value: number): Money => ({
  amountMinor: Math.round(value * 100),
  currency,
});

/** A write's answer, which nothing here reads: Swiggy's cart is read back on its own. */
const anySchema = z.looseObject({}).nullish();

const addressesSchema = z.looseObject({
  addresses: z.array(
    z.looseObject({
      id: z.string(),
      addressLine: z.string().optional(),
      addressTag: z.string().optional(),
    })
  ),
});

const searchSchema = z.looseObject({
  restaurants: z
    .array(
      z.looseObject({
        id: z.string().optional(),
        name: z.string(),
        avgRating: z.number().optional(),
        deliveryTimeMinutes: z.number().optional(),
        availabilityStatus: z.string().optional(),
      })
    )
    .default([]),
});

const menuSchema = z.looseObject({
  categories: z
    .array(
      z.looseObject({
        items: z
          .array(
            z.looseObject({
              id: z.string(),
              name: z.string(),
              price: rupees.optional(),
              inStock: z.number().optional(),
            })
          )
          .default([]),
      })
    )
    .default([]),
});

const cartSchema = z.looseObject({
  data: z
    .looseObject({
      cart_id: z.string().optional(),
      restaurant: z
        .looseObject({ id: z.string().optional(), name: z.string().optional() })
        .nullish(),
      items: z
        .array(
          z.looseObject({
            menu_item_id: z.string(),
            name: z.string(),
            quantity: z.number().int(),
            total: rupees,
            in_stock: z.boolean().optional(),
          })
        )
        .default([]),
      pricing: z
        .looseObject({
          item_total: rupees,
          delivery_charge: rupees,
          taxes_and_charges: rupees,
          to_pay: rupees,
        })
        .optional(),
      offers: z
        .looseObject({
          coupon_applied: z.string().nullish(),
          coupon_discount: rupees.optional(),
        })
        .optional(),
    })
    .optional(),
  availablePaymentMethods: z.array(z.string()).optional(),
});

const placedSchema = z.looseObject({
  orderId: z
    .union([z.string(), z.number()])
    .nullish()
    .transform((v) => (v === null || v === undefined ? "" : String(v))),
  status: z.string().optional(),
  totalAmount: rupees.nullish(),
  estimatedDelivery: z.string().nullish(),
  upiIntentUrl: z.string().optional(),
  bridgeUrl: z.string().optional(),
});

const detailsSchema = z.looseObject({
  order: z.looseObject({
    order_id: z.union([z.string(), z.number()]).transform(String).optional(),
    order_total: rupees,
    order_status: z.string().default(""),
    post_status: z.string().default(""),
    restaurant_name: z.string().optional(),
    is_cancellable: z.boolean().optional(),
  }),
  statusMessage: z.string().optional(),
});

const trackSchema = z.looseObject({
  orders: z
    .array(
      z.looseObject({
        orderId: z.union([z.string(), z.number()]).transform(String),
        title: z.string().default(""),
        subtitle: z.string().default(""),
        etaText: z.string().optional(),
        orderStatus: z.string().default(""),
      })
    )
    .default([]),
});

/**
 * An order Swiggy left waiting for a UPI payment: not placed until the person pays in their UPI
 * app. Handed back with Swiggy's own payment link, never announced as ordered.
 */
export class SwiggyPaymentPendingError extends OrderRefusedError {
  readonly orderId: string;
  readonly payLink: string | undefined;
  constructor(orderId: string, payLink: string | undefined) {
    super(
      "not_allowed",
      "Swiggy is waiting for a UPI payment in their own app."
    );
    this.name = "SwiggyPaymentPendingError";
    this.orderId = orderId;
    this.payLink = payLink;
  }
}

/** Swiggy's status words as the port's states; the newest word wins. */
export function stateOf(words: string): ProviderOrderState {
  const said = words.toLowerCase().replaceAll("_", " ");
  if (/cancel/u.test(said)) return "cancelled";
  if (/deliver(?:ed|y complete)/u.test(said)) return "delivered";
  if (/arriv|nearby|reached/u.test(said)) return "arriving";
  if (/picked|on the way|out for delivery|on its way/u.test(said))
    return "on_the_way";
  if (/assign|partner|valet/u.test(said)) return "driver_assigned";
  if (/prepar|cooking|kitchen/u.test(said)) return "preparing";
  if (/confirm|accept/u.test(said)) return "accepted";
  if (/fail|reject/u.test(said)) return "failed";
  return "placed";
}

const minutesOf = (text: string | null | undefined) => {
  const match = /(\d{1,3})\s*(?:-\s*\d{1,3}\s*)?min/iu.exec(text ?? "");
  return match?.[1] === undefined ? undefined : Number(match[1]);
};

function link(target: LinkTarget) {
  switch (target.kind) {
    case "search":
      return buildDeepLink(
        { origin: site, path: "/search", query: { query: "{text}" } },
        { text: target.text }
      );
    case "store":
    case "reorder":
      return buildDeepLink(
        { origin: site, path: "/restaurants/{id}" },
        { id: target.storeId }
      );
    case "order":
      return buildDeepLink({ origin: site, path: "/my-account/orders" }, {});
    default:
      return null;
  }
}

/**
 * The port, with the read-back a provider without idempotency keys needs after a lost answer: the
 * person's active orders, for one from this store (integration request FD-4 adds it to the port).
 */
export type SwiggyFoodPort = OnDemandPort & {
  readBack(quote: Quote, ctl: Ctl): Promise<ProviderOrder | null>;
};

export function createSwiggyFoodPartner(deps: SwiggyMcpDeps): SwiggyFoodPort {
  const tool = createSwiggyMcp(deps);
  /** Each approval's key and the order it made, so a repeat of that key never orders again. */
  const placedByKey = new Map<string, ProviderOrder>();

  /** Their saved Swiggy address for a drop-off: by its id, or by its words. Swiggy delivers only to one. */
  async function addressFor(address: string, ctl: Ctl) {
    const read = await tool("get_addresses", {}, addressesSchema, ctl);
    const want = address.trim().toLowerCase();
    const found = read.addresses.find(
      (one) =>
        one.id === address ||
        one.addressTag?.toLowerCase() === want ||
        one.addressLine?.toLowerCase().includes(want) === true
    );
    if (!found)
      throw new OrderRefusedError(
        "not_allowed",
        "That address is not saved in their Swiggy account."
      );
    return found.id;
  }

  async function readCart(addressId: string, ctl: Ctl) {
    return tool("get_food_cart", { addressId }, cartSchema, ctl);
  }

  async function active(orderId: string | undefined, ctl: Ctl) {
    const read = await tool(
      "track_food_order",
      orderId === undefined ? {} : { orderId },
      trackSchema,
      ctl
    );
    return read.orders;
  }

  function orderOf(
    row: z.infer<typeof trackSchema>["orders"][number],
    total: Money
  ): ProviderOrder {
    const state = stateOf(`${row.orderStatus} ${row.title}`);
    return {
      orderId: row.orderId,
      reference: row.orderId,
      state,
      total,
      etaMinutes: minutesOf(row.etaText),
      trackLink: link({ kind: "order", orderId: row.orderId }) ?? undefined,
      cancel: {
        possible: false,
        terms: "Cancel in the Swiggy app or through Swiggy's customer care",
      },
    };
  }

  async function trackOrder(
    orderId: string,
    ctl: Ctl
  ): Promise<ProviderOrder | null> {
    let details: z.infer<typeof detailsSchema>;
    try {
      details = await tool(
        "get_food_order_details",
        { orderId },
        detailsSchema,
        ctl
      );
    } catch (error) {
      if (error instanceof OrderRefusedError && error.refusal === "not_found")
        return null;
      throw error;
    }
    const { order } = details;
    const eta = (await active(orderId, ctl)).find(
      (one) => one.orderId === orderId
    )?.etaText;
    return {
      orderId,
      reference: orderId,
      state: stateOf(`${order.order_status} ${order.post_status}`),
      total: inr(order.order_total),
      etaMinutes: minutesOf(eta),
      trackLink: link({ kind: "order", orderId }) ?? undefined,
      cancel: {
        possible: false,
        terms: "Cancel in the Swiggy app or through Swiggy's customer care",
      },
    };
  }

  return {
    provider: "swiggy-food",
    supplier: "Swiggy",
    vertical: "food",
    route: "partner",
    can: {
      search: true,
      menu: true,
      quote: true,
      place: true,
      track: true,
      cancel: false,
      cancelQuote: false,
      issue: false,
      scheduled: false,
      tip: false,
      idempotentPlace: false,
    },
    async search(query, ctl) {
      if (!("text" in query)) return [];
      const point = query.to.point;
      // One literal per branch, so each is a plain JSON object on the wire.
      const read = point
        ? await tool(
            "search_restaurants",
            {
              query: query.text,
              latitude: point.latitude,
              longitude: point.longitude,
            },
            searchSchema,
            ctl
          )
        : await tool(
            "search_restaurants",
            {
              query: query.text,
              addressId: await addressFor(query.to.address, ctl),
            },
            searchSchema,
            ctl
          );
      return read.restaurants
        .filter((one) => one.id !== undefined)
        .slice(0, query.maxResults)
        .map((one) => ({
          storeId: one.id ?? "",
          name: one.name,
          open:
            one.availabilityStatus === undefined ||
            one.availabilityStatus === "OPEN",
          etaMinutes: one.deliveryTimeMinutes,
          rating: one.avgRating,
          link: link({ kind: "store", storeId: one.id ?? "" }) ?? undefined,
        }));
    },
    async menu(storeId, ctl) {
      // A menu needs a place: their first saved address stands in, as Swiggy's own app does.
      const addresses = await tool("get_addresses", {}, addressesSchema, ctl);
      const addressId = addresses.addresses[0]?.id;
      if (!addressId)
        throw new OrderRefusedError(
          "not_allowed",
          "No address saved in their Swiggy account."
        );
      const read = await tool(
        "get_restaurant_menu",
        { restaurantId: storeId, addressId },
        menuSchema,
        ctl
      );
      return read.categories.flatMap((category) =>
        category.items.map((item) => ({
          itemId: item.id,
          name: item.name,
          price: inr(item.price ?? 0),
          available: item.inStock === undefined || item.inStock > 0,
        }))
      );
    },
    async quote(cart: Cart, ctl): Promise<Quote> {
      const addressId = await addressFor(cart.to.address, ctl);
      await tool("flush_food_cart", {}, anySchema, ctl);
      await tool(
        "update_food_cart",
        {
          restaurantId: cart.storeId,
          addressId,
          cartItems: cart.lines.map((line) => ({
            menu_item_id: line.itemId,
            quantity: line.quantity,
          })),
        },
        anySchema,
        ctl
      );
      if (cart.promoCode)
        await tool(
          "apply_food_coupon",
          { couponCode: cart.promoCode, addressId },
          anySchema,
          ctl
        );
      const read = await readCart(addressId, ctl);
      const data = read.data;
      if (!data?.pricing || data.items.length === 0) {
        throw new OrderRefusedError(
          "item_unavailable",
          "Swiggy priced no items for this cart."
        );
      }
      const gone = data.items.filter((item) => item.in_stock === false);
      if (gone.length > 0)
        throw new OrderRefusedError(
          "item_unavailable",
          "An item is out of stock."
        );
      const discount = data.offers?.coupon_discount ?? 0;
      return {
        // The address goes with the quote: Swiggy prices and places a cart for one saved address.
        quoteId: `${data.cart_id ?? "cart"}@${addressId}`,
        provider: "swiggy-food",
        vertical: "food",
        storeId: data.restaurant?.id ?? cart.storeId,
        storeName: data.restaurant?.name ?? cart.storeId,
        lines: data.items.map((item) => ({
          itemId: item.menu_item_id,
          name: item.name,
          quantity: item.quantity,
          unitPrice: inr(item.total / item.quantity),
          lineTotal: inr(item.total),
        })),
        subtotal: inr(data.pricing.item_total),
        fees:
          data.pricing.delivery_charge > 0
            ? [
                {
                  label: "Delivery fee",
                  amount: inr(data.pricing.delivery_charge),
                },
              ]
            : [],
        taxes: [
          {
            label: "Taxes and charges",
            amount: inr(data.pricing.taxes_and_charges),
          },
        ],
        promotions:
          discount > 0
            ? [
                {
                  label: `Coupon ${data.offers?.coupon_applied ?? ""}`.trim(),
                  amount: inr(discount),
                },
              ]
            : [],
        total: inr(data.pricing.to_pay),
        cancel: {
          possible: false,
          terms: "Swiggy cancels only through its app or customer care",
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
          "The yes does not match the quote."
        );
      }
      const earlier = placedByKey.get(request.idempotencyKey);
      if (earlier) return earlier;
      const method = request.paymentRef?.startsWith(paymentPrefix)
        ? request.paymentRef.slice(paymentPrefix.length)
        : undefined;
      if (!method)
        throw new OrderRefusedError(
          "not_allowed",
          "No Swiggy payment method was chosen."
        );
      // The address the quote was priced for.
      const addressId = quote.quoteId.split("@").at(-1);
      if (!addressId || !quote.quoteId.includes("@"))
        throw new OrderRefusedError("quote_expired", "Price it again.");
      const cart = await readCart(addressId, ctl);
      if (!cart.data?.pricing || cart.data.items.length === 0) {
        // Swiggy empties the cart once it orders: an order from this store since is that order.
        const mine = (await active(undefined, ctl)).find((row) =>
          `${row.title} ${row.subtitle}`
            .toLowerCase()
            .includes(quote.storeName.toLowerCase())
        );
        if (mine) return orderOf(mine, approved);
        throw new OrderRefusedError(
          "quote_expired",
          "The cart is gone; price it again."
        );
      }
      const now = inr(cart.data.pricing.to_pay);
      if (now.amountMinor !== approved.amountMinor) {
        throw new OrderRefusedError(
          "price_changed",
          "Swiggy's total changed after the quote."
        );
      }
      const placed = await tool(
        "place_food_order",
        { addressId, paymentMethod: method },
        placedSchema,
        ctl
      );
      if (placed.status === "PENDING_PAYMENT") {
        const payLink = [placed.bridgeUrl, placed.upiIntentUrl].find((one) =>
          one?.startsWith("https://")
        );
        throw new SwiggyPaymentPendingError(placed.orderId, payLink);
      }
      if (!placed.orderId)
        throw new PortError("on_demand.shape", "Swiggy gave no order id.", {
          retryable: false,
        });
      const order: ProviderOrder = {
        orderId: placed.orderId,
        reference: placed.orderId,
        state: "placed",
        total:
          placed.totalAmount === null || placed.totalAmount === undefined
            ? approved
            : inr(placed.totalAmount),
        etaMinutes: minutesOf(placed.estimatedDelivery),
        trackLink:
          link({ kind: "order", orderId: placed.orderId }) ?? undefined,
        cancel: {
          possible: false,
          terms: "Cancel in the Swiggy app or through Swiggy's customer care",
        },
      };
      placedByKey.set(request.idempotencyKey, order);
      return order;
    },
    async readBack(quote, ctl) {
      const mine = (await active(undefined, ctl)).find((row) =>
        `${row.title} ${row.subtitle}`
          .toLowerCase()
          .includes(quote.storeName.toLowerCase())
      );
      return mine ? trackOrder(mine.orderId, ctl) : null;
    },
    track: trackOrder,
    cancelQuote: () =>
      Promise.resolve({
        possible: false,
        why: "Swiggy cancels only in its app or through its customer care",
      }),
    cancel: () =>
      Promise.reject(
        new OrderRefusedError(
          "not_allowed",
          "Swiggy has no cancel for outside agents."
        )
      ),
    reportIssue: () =>
      Promise.resolve({
        status: "handed_back" as const,
        link: `${site}/support`,
      }),
    link,
  };
}

/**
 * The port compose builds. The person's own Swiggy token comes from the connector for each call
 * (integration request FD-2); until it is wired, every call says their sign-in is missing, so
 * nothing reaches Swiggy on anyone else's account.
 */
export function createSwiggyFoodPort(deps: {
  readonly fetch: typeof fetch;
}): OnDemandPort {
  return createSwiggyFoodPartner({
    fetch: deps.fetch,
    token: () =>
      Promise.reject(
        new PortError(
          "on_demand.signed_out",
          "They have not signed in to Swiggy here.",
          { retryable: false }
        )
      ),
  });
}
