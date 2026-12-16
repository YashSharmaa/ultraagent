/**
 * Swiggy Instamart through Swiggy's own MCP server (decision GRQ10), from Swiggy's builder reference
 * read 2026-11-14 (mcp.swiggy.com/builders/docs/reference/instamart): `get_addresses`,
 * `search_products`, `update_cart` (replaces the whole cart), `get_cart` (bill breakdown and
 * `toPay`), `checkout`, `track_order`, `get_orders`. As the person themselves, with their own
 * Swiggy sign-in.
 *
 * What Swiggy does not offer, this does not pretend to:
 * - no cancel tool and no issue tool: both are the Swiggy app's, and the lifecycle hands back;
 * - no idempotency key: a lost checkout is read back through `get_orders`, never sent again, and
 *   `confirmDuplicate` is never set by us (Swiggy's rule too);
 * - quick commerce has no delivery slots or substitutions: out-of-stock items leave the cart, and
 *   the quote names each one dropped;
 * - payment: only Swiggy Money (debited at once) or cash on delivery, named by the person's yes; a
 *   UPI payment is finished in the Swiggy app (the payments builder's rail, GR-6).
 *
 * Ids carry what Swiggy's tools need and our port does not pass: a store id is
 * `instamart@<addressId>[@lat,lng]`, an order id `<orderId>[@lat,lng]`.
 */
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import type {
  OrderRefusal,
  ProviderOrderState,
  QuotedLine,
} from "@core/ports/booking/on-demand";
import { createGroceryLinkPort } from "@core/ports/booking/groceries";
import type { GroceryPort } from "@core/ports/booking/groceries";
import type { FeeLine } from "@core/ports/booking/offers";
import { ToolRefusal, mcpClient } from "./mcp";

const instamartHosts = ["swiggy.com"] as const;
const appLink = "https://www.swiggy.com/instamart";
const quoteHoldsMs = 5 * 60_000;

export function instamartLinkPort() {
  return createGroceryLinkPort({
    provider: "swiggy-instamart-link",
    supplier: "Swiggy Instamart",
    hosts: instamartHosts,
    templates: {
      search: {
        origin: "https://www.swiggy.com",
        path: "/instamart/search",
        query: { query: "{text}" },
      },
      orders: { origin: "https://www.swiggy.com", path: "/my-account/orders" },
    },
  });
}

/** Rupees as a number or "₹1,234.50" or "-₹20" or "FREE", in paise. */
export function paise(value: string | number | undefined): number | null {
  if (value === undefined) return null;
  const text = String(value).trim();
  if (/^free$/iu.test(text)) return 0;
  const match =
    /^(-|−)?\s*(?:₹|rs\.?|inr)?\s*(-)?\s*([\d,]+(?:\.\d{1,2})?)$/iu.exec(text);
  if (!match?.[3]) return null;
  const amount = Math.round(Number(match[3].replaceAll(",", "")) * 100);
  return match[1] || match[2] ? -amount : amount;
}

const inr = (amountMinor: number) => ({ amountMinor, currency: "INR" });

const addressesSchema = z.looseObject({
  addresses: z.array(
    z.looseObject({
      id: z.string(),
      address: z.string().optional(),
      annotation: z.string().optional(),
    })
  ),
});

const productsSchema = z.looseObject({
  products: z.array(
    z.looseObject({
      displayName: z.string(),
      variations: z.array(
        z.looseObject({
          spinId: z.string(),
          skuId: z.string(),
          displayName: z.string().optional(),
          quantityDescription: z.string().optional(),
          price: z.looseObject({
            offerPrice: z.number().optional(),
            mrp: z.number().optional(),
          }),
          isInStockAndAvailable: z.boolean(),
        })
      ),
    })
  ),
});

const cartItem = z.looseObject({
  spinId: z.string(),
  skuId: z.string().optional(),
  itemName: z.string(),
  quantity: z.number(),
  discountedFinalPrice: z.number().optional(),
  mrp: z.number().optional(),
});

const cartSchema = z.looseObject({
  cartId: z.union([z.string(), z.number()]).transform(String).optional(),
  items: z.array(cartItem),
  billBreakdown: z.looseObject({
    lineItems: z.array(z.looseObject({ label: z.string(), value: z.string() })),
    toPay: z.looseObject({ label: z.string().optional(), value: z.string() }),
  }),
  unserviceableItems: z.array(cartItem).optional(),
  removedOutOfStockItems: z.array(cartItem).optional(),
  addressWarning: z.unknown().optional(),
  cartAbsent: z.boolean().optional(),
});

const checkoutSchema = z.union([
  z.object({
    orders: z.array(
      z.object({
        orderId: z.union([z.string(), z.number()]).transform(String).optional(),
      })
    ),
    allSucceeded: z.boolean(),
    cartTotal: z.union([z.string(), z.number()]).optional(),
  }),
  z.object({
    orderId: z.union([z.string(), z.number()]).transform(String),
    status: z.string(),
    cartTotal: z.union([z.string(), z.number()]).optional(),
  }),
]);

const trackSchema = z.looseObject({
  orderId: z.union([z.string(), z.number()]).transform(String),
  status: z.looseObject({
    statusMessage: z.string(),
    etaMinutes: z.number().optional(),
  }),
  paymentInfo: z
    .looseObject({ amount: z.union([z.string(), z.number()]).optional() })
    .optional(),
});

const ordersSchema = z.looseObject({
  orders: z.array(
    z.looseObject({
      orderId: z.union([z.string(), z.number()]).transform(String),
      status: z.string().optional(),
    })
  ),
});

/** Swiggy's status words to the port's states. Delivered and cancelled only on plain words. */
export function stateOf(words: string): ProviderOrderState {
  const said = words.toLowerCase();
  if (/^(?:order\s+)?delivered\b|\bhas been delivered\b/u.test(said))
    return "delivered";
  if (/\bcancel+ed\b/u.test(said)) return "cancelled";
  if (/out for delivery|on the way|on its way|arriving/u.test(said))
    return "on_the_way";
  if (/pack|picking|preparing/u.test(said)) return "preparing";
  return "accepted";
}

/** A tool's no, by its words, as a refusal the lifecycle answers. Anything else is a fault. */
function refusalOf(words: string): OrderRefusal | null {
  if (/duplicate/iu.test(words)) return "duplicate";
  if (/insufficient|balance|payment (?:failed|declined)/iu.test(words))
    return "payment_declined";
  if (/unserviceable|not deliver|out of (?:range|area)/iu.test(words))
    return "out_of_range";
  if (/out of stock|unavailable|sold out/iu.test(words))
    return "item_unavailable";
  if (/store (?:is )?closed|closed now/iu.test(words)) return "store_closed";
  return null;
}

function split(id: string) {
  const [head = "", ...rest] = id.split("@");
  const point = rest.at(-1)?.split(",");
  const lat = Number(point?.[0]);
  const lng = Number(point?.[1]);
  const hasPoint =
    point?.length === 2 && Number.isFinite(lat) && Number.isFinite(lng);
  return { head, parts: rest, point: hasPoint ? { lat, lng } : undefined };
}

const norm = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export interface InstamartDeps extends AdapterDeps {
  /** The person's own Swiggy access token, from the connector (GR-5). Throws when they have none. */
  readonly token: (ctl: Ctl) => Promise<string>;
}

export function createSwiggyInstamartPort(deps: InstamartDeps): GroceryPort {
  const links = instamartLinkPort();
  const callTool = mcpClient({ fetch: deps.fetch, token: deps.token });

  async function tool<TSchema extends z.ZodType>(
    name: string,
    args: JsonObject,
    schema: TSchema,
    ctl: Ctl
  ): Promise<z.infer<TSchema>> {
    try {
      return await callTool(name, args, schema, ctl);
    } catch (error) {
      if (error instanceof ToolRefusal) {
        const refusal = refusalOf(error.words);
        if (refusal) throw new OrderRefusedError(refusal, `Swiggy: ${refusal}`);
        throw new PortError("on_demand.tool_error", "Swiggy's tool said no.", {
          retryable: false,
        });
      }
      throw error;
    }
  }

  /** The person's saved Swiggy address that is this drop-off, by its words. One, or a refusal. */
  async function addressIdFor(address: string, ctl: Ctl) {
    const saved = (await tool("get_addresses", {}, addressesSchema, ctl))
      .addresses;
    const wanted = norm(address);
    const same = saved.filter((row) => {
      const words = norm(`${row.annotation ?? ""} ${row.address ?? ""}`);
      // A saved address with no words of its own matches nothing: "" is in every drop-off
      // (cold audit 176).
      const own = norm(row.address ?? "");
      return (
        wanted.length > 3 &&
        (words.includes(wanted) ||
          (own.length > 3 && (own.includes(wanted) || wanted.includes(own))))
      );
    });
    const [only] = same;
    if (!only || same.length > 1) {
      throw new OrderRefusedError(
        "not_found",
        "That address is not one saved in their Swiggy account, or matches more than one."
      );
    }
    return only.id;
  }

  async function readCart(ctl: Ctl) {
    return tool("get_cart", {}, cartSchema, ctl);
  }

  return {
    ...links,
    provider: "swiggy-instamart",
    route: "partner",
    can: {
      search: true,
      menu: false,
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
    groceryCan: { ...links.groceryCan, products: true },
    async search(query, ctl) {
      const addressId = await addressIdFor(query.to.address, ctl);
      const point = query.to.point
        ? `@${String(query.to.point.latitude)},${String(query.to.point.longitude)}`
        : "";
      return [
        {
          storeId: `instamart@${addressId}${point}`,
          name: "Swiggy Instamart",
          open: true,
          link: appLink,
        },
      ];
    },
    async products(storeId, text, _to, ctl) {
      const { parts } = split(storeId);
      const data = await tool(
        "search_products",
        { query: text, addressId: parts[0] ?? "" },
        productsSchema,
        ctl
      );
      return data.products.flatMap((product) =>
        product.variations.map((variant) => ({
          itemId: `${variant.spinId}|${variant.skuId}`,
          name: [
            variant.displayName ?? product.displayName,
            variant.quantityDescription,
          ]
            .filter(Boolean)
            .join(" "),
          price: inr(paise(variant.price.offerPrice ?? variant.price.mrp) ?? 0),
          available: variant.isInStockAndAvailable,
          unit: variant.quantityDescription,
        }))
      );
    },
    async quote(cart, ctl) {
      const { parts } = split(cart.storeId);
      const addressId = parts[0];
      if (!addressId)
        throw new OrderRefusedError(
          "not_found",
          "No Swiggy address for this order."
        );
      const items = cart.lines.map((line): JsonObject => {
        const [spinId = "", skuId] = line.itemId.split("|");
        return skuId
          ? { spinId, skuId, quantity: line.quantity }
          : { spinId, quantity: line.quantity };
      });
      await tool(
        "update_cart",
        { items, selectedAddressId: addressId },
        z.unknown(),
        ctl
      );
      const read = await readCart(ctl);
      if (read.cartAbsent)
        throw new OrderRefusedError("not_found", "Swiggy has no cart.");
      if (read.addressWarning)
        throw new OrderRefusedError(
          "out_of_range",
          "Swiggy does not deliver there now."
        );
      const lines: QuotedLine[] = read.items.map((item) => {
        const unit = inr(paise(item.discountedFinalPrice ?? item.mrp) ?? 0);
        return {
          itemId: item.skuId ? `${item.spinId}|${item.skuId}` : item.spinId,
          name: item.itemName,
          quantity: item.quantity,
          unitPrice: unit,
          lineTotal: inr(unit.amountMinor * item.quantity),
        };
      });
      const fees: FeeLine[] = [];
      const taxes: FeeLine[] = [];
      const promotions: FeeLine[] = [];
      for (const line of read.billBreakdown.lineItems) {
        const amount = paise(line.value);
        if (amount === null)
          throw new PortError(
            "on_demand.shape",
            "A bill line did not read as money.",
            { retryable: false }
          );
        if (/item total|items total|subtotal/iu.test(line.label)) continue;
        if (amount < 0)
          promotions.push({ label: line.label, amount: inr(-amount) });
        else if (/gst|tax/iu.test(line.label))
          taxes.push({ label: line.label, amount: inr(amount) });
        else if (amount > 0)
          fees.push({ label: line.label, amount: inr(amount) });
      }
      const total = paise(read.billBreakdown.toPay.value);
      if (total === null)
        throw new PortError(
          "on_demand.shape",
          "The amount to pay did not read as money.",
          { retryable: false }
        );
      const subtotal = lines.reduce(
        (sum, line) => sum + line.lineTotal.amountMinor,
        0
      );
      const dropped = [
        ...(read.removedOutOfStockItems ?? []),
        ...(read.unserviceableItems ?? []),
      ].map((item) => ({
        itemId: item.itemName,
        why: "not available here now",
      }));
      return {
        quoteId: read.cartId ?? `${addressId}-${String(deps.now())}`,
        provider: "swiggy-instamart",
        vertical: "grocery",
        storeId: cart.storeId,
        storeName: "Swiggy Instamart",
        lines,
        subtotal: inr(subtotal),
        fees,
        taxes,
        promotions,
        total: inr(total),
        expiresAt: new Date(deps.now() + quoteHoldsMs).toISOString(),
        cancel: {
          possible: false,
          terms: "Cancelling is only in the Swiggy app.",
        },
        dropped: dropped.length ? dropped : undefined,
      };
    },
    async place(request, ctl) {
      const { quote, approved } = request;
      const payment =
        request.paymentRef === "swiggy-pay"
          ? "SwiggyPay"
          : request.paymentRef === "cash"
            ? "COD"
            : undefined;
      if (!payment) {
        throw new OrderRefusedError(
          "not_allowed",
          "Pay with Swiggy Money or cash here; UPI is finished in the Swiggy app."
        );
      }
      const { parts, point } = split(quote.storeId);
      // Totals are live: the cart is read again, and anything but the yes is refused before checkout.
      const now = await readCart(ctl);
      const toPay = paise(now.billBreakdown.toPay.value);
      if (toPay !== approved.amountMinor || approved.currency !== "INR") {
        throw new OrderRefusedError(
          "price_changed",
          "Swiggy's total is not the one they said yes to."
        );
      }
      const placed = await tool(
        "checkout",
        { addressId: parts[0] ?? "", paymentMethod: payment },
        checkoutSchema,
        ctl
      );
      const tail = point ? `@${String(point.lat)},${String(point.lng)}` : "";
      if ("orders" in placed) {
        const ids = placed.orders
          .map((row) => row.orderId)
          .filter((id) => id !== undefined);
        if (!placed.allSucceeded || ids.length !== placed.orders.length) {
          throw new PortError(
            "on_demand.partial",
            "Swiggy placed part of a split order.",
            { retryable: false }
          );
        }
        return {
          orderId: `${ids.join("+")}${tail}`,
          reference: ids.join(", "),
          state: "placed",
          total: inr(paise(placed.cartTotal) ?? approved.amountMinor),
          cancel: { possible: false },
        };
      }
      if (/pending/iu.test(placed.status)) {
        throw new PortError(
          "on_demand.pending_payment",
          "Swiggy is waiting for a payment.",
          { retryable: false }
        );
      }
      return {
        orderId: `${placed.orderId}${tail}`,
        reference: placed.orderId,
        state: "placed",
        total: inr(paise(placed.cartTotal) ?? approved.amountMinor),
        trackLink: appLink,
        cancel: { possible: false },
      };
    },
    /**
     * A checkout whose answer was lost, read back from their Swiggy orders and never sent again
     * (the header's promise; cold audit 175): the one order still on its way is this one. None on
     * its way is never made; more than one is not guessed at, and stays unclear.
     */
    async readBack(quote, ctl) {
      const listed = await tool("get_orders", {}, ordersSchema, ctl);
      const live = listed.orders.filter((row) => {
        const state = stateOf(row.status ?? "");
        return state !== "delivered" && state !== "cancelled";
      });
      const [only] = live;
      if (!only) return null;
      if (live.length > 1) {
        throw new PortError(
          "on_demand.unclear",
          "More than one Swiggy order is on its way, so which is this one is not guessed.",
          { retryable: true }
        );
      }
      const { point } = split(quote.storeId);
      const tail = point ? `@${String(point.lat)},${String(point.lng)}` : "";
      return {
        orderId: `${only.orderId}${tail}`,
        reference: only.orderId,
        state: stateOf(only.status ?? ""),
        total: quote.total,
        cancel: { possible: false },
      };
    },
    async track(orderId, ctl) {
      const { head, point } = split(orderId);
      const first = head.split("+")[0] ?? head;
      if (!point) {
        // Without the drop-off's point, Swiggy's order list is read instead.
        const listed = await tool("get_orders", {}, ordersSchema, ctl);
        const found = listed.orders.find((row) => row.orderId === first);
        if (!found) return null;
        return {
          orderId,
          reference: first,
          state: stateOf(found.status ?? ""),
          total: inr(0),
          cancel: { possible: false },
        };
      }
      const read = await tool(
        "track_order",
        { orderId: first, lat: point.lat, lng: point.lng },
        trackSchema,
        ctl
      );
      return {
        orderId,
        reference: read.orderId,
        state: stateOf(read.status.statusMessage),
        total: inr(paise(read.paymentInfo?.amount) ?? 0),
        etaMinutes: read.status.etaMinutes,
        trackLink: appLink,
        cancel: { possible: false },
      };
    },
    cancelQuote: () =>
      Promise.resolve({
        possible: false,
        why: "Swiggy cancels only in its app.",
      }),
    cancel: () =>
      Promise.reject(
        new OrderRefusedError("not_allowed", "Cancel in the Swiggy app.")
      ),
    reportIssue: () =>
      Promise.resolve({ status: "handed_back", link: appLink }),
    link: (target) => links.link(target),
  };
}
