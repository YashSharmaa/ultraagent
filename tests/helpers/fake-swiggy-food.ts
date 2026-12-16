/**
 * A fake of Swiggy's Food MCP server (round 2b, builder FD), from Swiggy's builder reference read
 * 2026-11-14: JSON-RPC 2.0 over HTTP, a session id from `initialize`, tools answered in
 * `structuredContent` with `success` and `data`, failures as `isError` with a message. The
 * restaurants, dishes, addresses and amounts are invented; it opens no socket.
 *
 * Faults: `item_unavailable`, `price_changed` (after the first priced cart), `store_closed`,
 * `out_of_range`, `payment_declined` (a Swiggy Money debit that failed), `no_dedupe` (a second
 * place with a full cart orders again, as Swiggy warns), `lost_answer` (ordered, answer lost),
 * `upi_pending`, `signed_out`.
 */
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";

export type FakeSwiggyFault =
  | "item_unavailable"
  | "price_changed"
  | "store_closed"
  | "out_of_range"
  | "payment_declined"
  | "no_dedupe"
  | "lost_answer"
  | "upi_pending"
  | "signed_out";

interface FakeSwiggyOrder {
  readonly orderId: string;
  readonly total: number;
  status: string;
  readonly restaurant: string;
}

const dishes = [
  { id: "m-biryani", name: "Chicken biryani", price: 349 },
  { id: "m-raita", name: "Raita", price: 59 },
  { id: "m-kebab", name: "Seekh kebab", price: 279.5 },
];
const restaurant = { id: "r-1001", name: "Sample Biryani House" };

const argsSchema = z.looseObject({
  query: z.string().optional(),
  orderId: z.string().optional(),
  addressId: z.string().optional(),
  cartItems: z
    .array(z.object({ menu_item_id: z.string(), quantity: z.number() }))
    .optional(),
});
type ToolArgs = z.infer<typeof argsSchema>;

const rpcSchema = z.object({
  id: z.number().optional(),
  method: z.string(),
  params: z
    .object({ name: z.string().optional(), arguments: argsSchema.optional() })
    .optional(),
});

const ok = (id: number | undefined, data: JsonValue) =>
  Response.json({
    jsonrpc: "2.0",
    id,
    result: { structuredContent: { success: true, data }, content: [] },
  });
const fail = (id: number | undefined, message: string) =>
  Response.json({
    jsonrpc: "2.0",
    id,
    result: {
      isError: true,
      structuredContent: { success: false, error: { message } },
      content: [{ type: "text", text: message }],
    },
  });

export function fakeSwiggyFood() {
  const faults = new Set<FakeSwiggyFault>();
  const orders: FakeSwiggyOrder[] = [];
  const calls: { name: string; args: ToolArgs; auth: string | null }[] = [];
  let cart = new Map<string, number>();
  let priced = 0;
  let next = 0;

  const bill = () => {
    const items = dishes
      .filter((dish) => (cart.get(dish.id) ?? 0) > 0)
      .map((dish, index) => {
        const quantity = cart.get(dish.id) ?? 0;
        return {
          menu_item_id: dish.id,
          name: dish.name,
          quantity,
          subtotal: dish.price * quantity,
          total: dish.price * quantity,
          final_price: dish.price * quantity,
          in_stock: !(faults.has("item_unavailable") && index === 0),
        };
      });
    const itemTotal = items.reduce((sum, item) => sum + item.total, 0);
    const delivery = 35;
    const taxes =
      Math.round(itemTotal * 0.05 * 100) / 100 +
      (faults.has("price_changed") && priced > 1 ? 25 : 0);
    return {
      cart_id: "cart-77",
      restaurant: { id: restaurant.id, name: restaurant.name },
      items,
      item_count: items.length,
      pricing: {
        item_total: itemTotal,
        delivery_charge: delivery,
        taxes_and_charges: taxes,
        to_pay: Math.round((itemTotal + delivery + taxes) * 100) / 100,
      },
      offers: { coupon_applied: null, coupon_discount: 0 },
    };
  };

  function tool(
    id: number | undefined,
    name: string,
    args: ToolArgs
  ): Response {
    switch (name) {
      case "get_addresses":
        return ok(id, {
          addresses: [
            {
              id: "addr-1",
              addressLine: "1 Sample Road, Indiranagar, Bengaluru",
              addressTag: "Home",
              phoneNumber: "redacted",
            },
          ],
          pagination: {
            page: 1,
            pageSize: 10,
            total: 1,
            totalPages: 1,
            hasMore: false,
          },
        });
      case "search_restaurants":
        return ok(id, {
          restaurants: [
            {
              ...restaurant,
              avgRating: 4.3,
              deliveryTimeMinutes: 32,
              availabilityStatus: faults.has("store_closed")
                ? "CLOSED"
                : "OPEN",
            },
          ],
          dishes: [],
          query: args.query ?? "",
        });
      case "get_restaurant_menu":
        return ok(id, {
          restaurant: { ...restaurant, isOpen: !faults.has("store_closed") },
          categories: [
            {
              title: "Mains",
              items: dishes.map((dish, index) => ({
                id: dish.id,
                name: dish.name,
                price: dish.price,
                inStock: faults.has("item_unavailable") && index === 0 ? 0 : 1,
              })),
            },
          ],
        });
      case "flush_food_cart":
        cart = new Map();
        return ok(id, { result: "flushed" });
      case "update_food_cart": {
        if (faults.has("store_closed"))
          return fail(id, "Restaurant is closed right now");
        if (faults.has("out_of_range"))
          return fail(id, "Location is unserviceable for this restaurant");
        for (const item of args.cartItems ?? [])
          cart.set(
            item.menu_item_id,
            (cart.get(item.menu_item_id) ?? 0) + item.quantity
          );
        return ok(id, { data: bill() });
      }
      case "get_food_cart":
        priced += 1;
        if (cart.size === 0)
          return ok(id, {
            data: { items: [] },
            addressId: args.addressId ?? "",
            availablePaymentMethods: ["SwiggyPay", "UPI", "Cash"],
          });
        return ok(id, {
          data: bill(),
          addressId: args.addressId ?? "",
          availablePaymentMethods: ["SwiggyPay", "UPI", "Cash"],
        });
      case "place_food_order": {
        if (cart.size === 0) return fail(id, "Invalid cart: cart is empty");
        if (faults.has("payment_declined"))
          return fail(id, "Payment failed: insufficient Swiggy Money balance");
        next += 1;
        const order: FakeSwiggyOrder = {
          orderId: String(170_000 + next),
          total: bill().pricing.to_pay,
          status: "CONFIRMED",
          restaurant: restaurant.name,
        };
        if (faults.has("upi_pending")) {
          return ok(id, {
            orderId: order.orderId,
            status: "PENDING_PAYMENT",
            normalizedStatus: "pending",
            paymentMethod: "UPI",
            upiIntentUrl: "upi://pay?pa=sample@bank",
            bridgeUrl: "https://www.swiggy.com/pay/bridge/sample",
            totalAmount: order.total,
          });
        }
        orders.push(order);
        if (!faults.has("no_dedupe")) cart = new Map();
        if (faults.has("lost_answer"))
          return new Response("upstream timeout", { status: 504 });
        return ok(id, {
          orderId: order.orderId,
          status: "CONFIRMED",
          normalizedStatus: "success",
          restaurantName: restaurant.name,
          totalAmount: order.total,
          estimatedDelivery: "35 mins",
        });
      }
      case "track_food_order": {
        const wanted = args.orderId;
        return ok(id, {
          orders: orders
            .filter((order) => wanted === undefined || order.orderId === wanted)
            .filter((order) => order.status !== "DELIVERED")
            .map((order) => ({
              orderId: order.orderId,
              title: order.restaurant,
              subtitle: order.status,
              etaText: "22 mins",
              orderStatus: order.status,
            })),
        });
      }
      case "get_food_order_details": {
        const order = orders.find((one) => one.orderId === args.orderId);
        if (!order) return fail(id, "Order not found");
        return ok(id, {
          order: {
            order_id: order.orderId,
            order_total: order.total,
            order_status: order.status,
            post_status: "",
            restaurant_name: order.restaurant,
            is_cancellable: false,
          },
        });
      }
      default:
        return fail(id, `Invalid tool ${name}`);
    }
  }

  const fetchImpl = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const request = new Request(input, init);
    if (new URL(request.url).href !== "https://mcp.swiggy.com/food")
      return new Response("not found", { status: 404 });
    if (faults.has("signed_out"))
      return new Response("unauthorized", { status: 401 });
    const body = rpcSchema.parse(JSON.parse(await request.text()));
    if (body.method === "initialize") {
      return Response.json(
        {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "swiggy-food", version: "1" },
          },
        },
        { headers: { "mcp-session-id": "session-1" } }
      );
    }
    if (body.method === "notifications/initialized")
      return new Response(null, { status: 202 });
    if (body.method === "tools/call" && body.params?.name) {
      const args = body.params.arguments ?? {};
      calls.push({
        name: body.params.name,
        args,
        auth: request.headers.get("authorization"),
      });
      return tool(body.id, body.params.name, args);
    }
    return Response.json({
      jsonrpc: "2.0",
      id: body.id,
      error: { code: -32601, message: "Method not found" },
    });
  };

  return {
    fetch: fetchImpl,
    faults,
    orders,
    calls,
    restaurant,
    dishes,
    advance(orderId: string, status: string) {
      const order = orders.find((one) => one.orderId === orderId);
      if (!order) throw new Error(`no order ${orderId}`);
      order.status = status;
    },
  };
}
