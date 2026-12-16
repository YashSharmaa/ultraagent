/**
 * A made-up replica of one food delivery site, in memory, for a food site profile's recipes (round
 * 2b, builder FD): a store page with a dish list, a cart, a checkout that prints every charge, an
 * order page with its state, a cancel with its confirm step, help for an order, and the orders
 * list. It opens nothing on any network, and its stores, dishes and prices are invented. Labels
 * come from the profile's own words, so a replica proves the recipe and the driver work together,
 * and the first real run proves the words.
 *
 * Faults, switched on by name, stand in for what real sites do: a dish sold out, the price changed
 * after the quote, the store closed, an address out of range, a busy-time fee, the card declined,
 * a careless site that orders again on every press (`duplicate_submit`), an order made and its
 * answer lost, a cancel window closed, a cancel fee, a sign-in wall, and a bot check.
 */
import { PortError } from "@core/ports/common";
import type {
  ActOutcome,
  ElementTarget,
  PageElement,
  PageSnapshot,
} from "@core/ports/browser";
import type { ReplayPort } from "@core/browser/recipes/replay";
import type { FoodSiteProfile } from "@core/bookings/food-sites/profile";

export type FoodSiteFault =
  | "item_unavailable"
  | "price_changed"
  | "store_closed"
  | "out_of_range"
  | "surge"
  | "payment_declined"
  | "duplicate_submit"
  | "lost_answer"
  | "no_cancel"
  | "cancel_fee"
  | "login"
  | "captcha";

interface FoodSiteOrder {
  readonly orderId: string;
  readonly totalMinor: number;
  state:
    | "placed"
    | "accepted"
    | "preparing"
    | "on_the_way"
    | "delivered"
    | "cancelled";
}

export const replicaStore = {
  storeId: "sample-curry-house",
  name: "Sample Curry House",
  dishes: [
    { itemId: "d-paneer", name: "Paneer tikka", priceMinor: 1150 },
    { itemId: "d-naan", name: "Garlic naan", priceMinor: 350 },
    { itemId: "d-dal", name: "Dal makhani", priceMinor: 990 },
  ],
  deliveryMinor: 299,
} as const;

const statusWords: Readonly<Record<FoodSiteOrder["state"], string>> = {
  placed: "Order placed",
  accepted: "Order confirmed by the restaurant",
  preparing: "Preparing your order",
  on_the_way: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Your order has been cancelled",
};

/** How the replica words its checkout, as sites in that market do. */
export function replicaWords(profile: FoodSiteProfile) {
  return profile.currency === "INR"
    ? {
        subtotal: "Item total",
        delivery: "Delivery partner fee",
        service: "Platform fee",
        surge: "Surge fee",
        tax: "GST and restaurant charges",
        total: "To Pay",
      }
    : {
        subtotal: "Subtotal",
        delivery: "Delivery fee",
        service: "Service fee",
        surge: "Busy-time fee",
        tax: "Estimated tax",
        total: "Total",
      };
}

/** One page of the replica as the browser would read it. */
interface ReplicaView {
  readonly text: string[];
  readonly elements: PageElement[];
  readonly status?: number;
}

export function foodSiteReplica(profile: FoodSiteProfile) {
  const words = replicaWords(profile);
  const { labels } = profile;
  const origin = `https://www.${profile.sites[0] ?? "replica.invalid"}`;
  const storePath = profile.paths.store(replicaStore.storeId);
  const money = (minor: number) =>
    `${profile.money}${(minor / 100).toFixed(2)}`;
  let path = "/blank";
  let acted = 0;
  let next = 0;
  let address = "";
  let issueKind = "";
  let issueItem = "";
  let lastIssue = "";
  let declined = false;
  const cart = new Map<string, number>();
  const orders: FoodSiteOrder[] = [];
  /** Every press that changed something on the site, by its label. */
  const presses: string[] = [];
  const state = { faults: new Set<FoodSiteFault>(), orders, presses };

  const orderOf = (id: string) =>
    state.orders.find((one) => one.orderId === id);
  const orderPathId = (p: string) => {
    for (const order of state.orders) {
      const base = profile.paths.order(order.orderId);
      if (p === base || p.startsWith(`${base}/`))
        return { order, rest: p.slice(base.length) };
    }
    return undefined;
  };

  const lines = () =>
    replicaStore.dishes
      .filter((dish) => (cart.get(dish.itemId) ?? 0) > 0)
      .map((dish) => ({ dish, quantity: cart.get(dish.itemId) ?? 0 }));
  const bill = () => {
    const subtotal = lines().reduce(
      (sum, line) => sum + line.dish.priceMinor * line.quantity,
      0
    );
    const service =
      Math.round(subtotal * 0.05) +
      (state.faults.has("price_changed") ? 125 : 0);
    const surge = state.faults.has("surge") ? 150 : 0;
    const tax = Math.round(subtotal * 0.08);
    return {
      subtotal,
      service,
      surge,
      tax,
      total: subtotal + replicaStore.deliveryMinor + service + surge + tax,
    };
  };

  const checkoutLines = () => {
    const b = bill();
    return [
      `Checkout. ${replicaStore.name}. Arriving in 30 min`,
      ...lines().map(
        (line) =>
          `${String(line.quantity)} × ${line.dish.name} ${money(line.dish.priceMinor * line.quantity)}`
      ),
      `${words.subtotal} ${money(b.subtotal)}`,
      `${words.delivery} ${money(replicaStore.deliveryMinor)}`,
      `${words.service} ${money(b.service)}`,
      ...(b.surge ? [`${words.surge} ${money(b.surge)}`] : []),
      `${words.tax} ${money(b.tax)}`,
      `${words.total} ${money(b.total)}`,
      ...(state.faults.has("out_of_range")
        ? ["Sorry, we don't deliver there"]
        : []),
      ...(declined ? ["Your card was declined"] : []),
    ];
  };

  const page = (): ReplicaView => {
    if (state.faults.has("captcha"))
      return { text: ["Verify you are human"], elements: [] };
    if (path === "/login") {
      return {
        text: ["Sign in to continue"],
        elements: [
          {
            ref: "l1",
            role: "textbox",
            name: "Email or mobile number",
            fieldKind: "email",
          },
          { ref: "l2", role: "button", name: "Continue" },
        ],
      };
    }
    if (path === storePath) {
      if (state.faults.has("store_closed")) {
        return {
          text: [replicaStore.name, "Closed now. Opens at 11:00 AM"],
          elements: [],
        };
      }
      const elements: PageElement[] = [];
      const text: string[] = [replicaStore.name];
      for (const [index, dish] of replicaStore.dishes.entries()) {
        const sold = state.faults.has("item_unavailable") && index === 0;
        text.push(
          `${dish.name} ${money(dish.priceMinor)}${sold ? " Sold out" : ""}`
        );
        if (!sold)
          elements.push({
            ref: `a${String(index)}`,
            role: "button",
            name: labels.add(dish.name),
          });
      }
      const count = [...cart.values()].reduce((a, b) => a + b, 0);
      text.push(`${String(count)} items in cart`);
      elements.push({ ref: "c1", role: "button", name: labels.cart });
      return { text, elements };
    }
    if (path === "/cart") {
      return {
        text: [
          "Your cart",
          ...lines().map(
            (line) => `${String(line.quantity)} × ${line.dish.name}`
          ),
        ],
        elements: [{ ref: "k1", role: "button", name: labels.checkout }],
      };
    }
    if (path === "/checkout") {
      return {
        text: checkoutLines(),
        elements: [
          {
            ref: "p1",
            role: "textbox",
            name: labels.address,
            fieldKind: "street-address",
            value: address,
          },
          { ref: "p2", role: "button", name: labels.place },
        ],
      };
    }
    if (path === profile.paths.orders) {
      return {
        text: [
          "Your orders",
          ...state.orders.map(
            (order) =>
              `${replicaStore.name} · Order #${order.orderId} · ${money(order.totalMinor)} · ${statusWords[order.state]}`
          ),
        ],
        elements: [],
      };
    }
    const found = orderPathId(path);
    if (!found) return { text: ["Page not found"], elements: [], status: 404 };
    const { order, rest } = found;
    const head = [
      `Order #${order.orderId}`,
      replicaStore.name,
      `${words.total} ${money(order.totalMinor)}`,
    ];
    if (rest === "") {
      const closedWindow =
        state.faults.has("no_cancel") ||
        order.state === "on_the_way" ||
        order.state === "delivered";
      const fresh = state.presses.at(-1) === labels.place;
      return {
        text: [
          ...(fresh ? ["Thanks, your order is placed! Order placed"] : []),
          ...head,
          statusWords[order.state],
          ...(order.state === "delivered" || order.state === "cancelled"
            ? []
            : ["Arriving in 25 min"]),
          ...(closedWindow && order.state !== "cancelled"
            ? ["This order can't be cancelled"]
            : []),
        ],
        elements: [
          ...(closedWindow || order.state === "cancelled"
            ? []
            : [{ ref: "o1", role: "button", name: labels.cancel }]),
          { ref: "o2", role: "button", name: labels.help },
        ],
      };
    }
    if (rest === "/cancel") {
      const fee =
        state.faults.has("cancel_fee") || order.state !== "placed" ? 300 : 0;
      return {
        text: [
          ...head,
          "Cancel this order?",
          fee
            ? `Cancellation fee ${money(fee)} will be charged`
            : "No cancellation fee",
        ],
        elements: [{ ref: "x1", role: "button", name: labels.confirmCancel }],
      };
    }
    if (rest === "/cancelled")
      return { text: [...head, statusWords.cancelled], elements: [] };
    if (rest === "/help") {
      return {
        text: [...head, "What went wrong?"],
        elements: [
          { ref: "h1", role: "button", name: labels.missingItem },
          { ref: "h2", role: "button", name: labels.wrongItem },
          { ref: "h3", role: "button", name: labels.late },
        ],
      };
    }
    if (rest === "/help/kind") {
      return {
        text: [...head, "Which items?"],
        elements: [
          ...(issueKind === labels.late
            ? []
            : replicaStore.dishes.map((dish, index) => ({
                ref: `i${String(index)}`,
                role: "checkbox",
                name: dish.name,
                checked: issueItem === dish.name,
              }))),
          { ref: "h9", role: "button", name: labels.submitIssue },
        ],
      };
    }
    if (rest === "/help/done")
      return { text: [...head, lastIssue], elements: [] };
    return { text: ["Page not found"], elements: [], status: 404 };
  };

  const snapshot = (): PageSnapshot => {
    const current = page();
    return {
      url: `${origin}${path}`,
      title: profile.name,
      text: current.text.join(" "),
      lines: current.text.join("\n"),
      whole: true,
      elements: current.elements,
      status: current.status,
      signals: {
        captcha: state.faults.has("captcha"),
        twoFactor: false,
        login: path === "/login",
        blocked: false,
        legalNotice: false,
        canvas: false,
      },
      fingerprint: `${path}|${String(acted)}`,
    };
  };

  const targetOf = (ref: string): ElementTarget | null => {
    const found = page().elements.find((element) => element.ref === ref);
    if (!found) return null;
    return {
      ref,
      role: found.role,
      name: found.name,
      origin,
      enabled: true,
      pageText: page().text.join("\n"),
      fieldKind: found.fieldKind,
      field:
        found.role === "textbox"
          ? "text"
          : found.role === "checkbox"
            ? "choice"
            : undefined,
    };
  };

  const go = (to: string): ActOutcome => {
    path = to;
    return { url: `${origin}${path}`, navigated: true };
  };
  const here = (): ActOutcome => ({
    url: `${origin}${path}`,
    navigated: false,
  });

  const place = (): ActOutcome => {
    state.presses.push(labels.place);
    if (state.faults.has("payment_declined")) {
      declined = true;
      return here();
    }
    next += 1;
    const order: FoodSiteOrder = {
      orderId: `${profile.id.slice(0, 2).toUpperCase()}${String(7000 + next)}`,
      totalMinor: bill().total,
      state: "placed",
    };
    state.orders.push(order);
    if (!state.faults.has("duplicate_submit")) cart.clear();
    if (state.faults.has("lost_answer")) {
      path = profile.paths.order(order.orderId);
      throw new PortError("browser.timeout", "The page did not answer.");
    }
    return go(profile.paths.order(order.orderId));
  };

  const click = (ref: string): ActOutcome => {
    const element = page().elements.find((one) => one.ref === ref);
    if (!element) return here();
    if (ref.startsWith("a")) {
      const dish = replicaStore.dishes[Number(ref.slice(1))];
      if (dish) cart.set(dish.itemId, (cart.get(dish.itemId) ?? 0) + 1);
      return here();
    }
    if (ref === "c1") return go("/cart");
    if (ref === "k1") {
      state.presses.push(labels.checkout);
      return go(state.faults.has("login") ? "/login" : "/checkout");
    }
    if (ref === "p2") return place();
    const found = orderPathId(path);
    if (!found) return here();
    const base = profile.paths.order(found.order.orderId);
    if (ref === "o1") {
      state.presses.push(labels.cancel);
      return go(`${base}/cancel`);
    }
    if (ref === "x1") {
      state.presses.push(labels.confirmCancel);
      found.order.state = "cancelled";
      return go(`${base}/cancelled`);
    }
    if (ref === "o2") return go(`${base}/help`);
    if (/^h[123]$/u.test(ref)) {
      issueKind = element.name;
      return go(`${base}/help/kind`);
    }
    if (ref === "h9") {
      state.presses.push(labels.submitIssue);
      next += 1;
      lastIssue =
        issueKind === labels.late
          ? `We're looking into it. Case #CASE-${String(5000 + next)}`
          : `A ${money(350)} refund is on its way to your card. Case #CASE-${String(5000 + next)}`;
      return go(`${base}/help/done`);
    }
    return here();
  };

  const port: ReplayPort = {
    observe: () => Promise.resolve(snapshot()),
    target: (_id, pointer) =>
      Promise.resolve("ref" in pointer ? targetOf(pointer.ref) : null),
    act: (_id, action) => {
      acted += 1;
      switch (action.type) {
        case "navigate": {
          const url = new URL(action.url);
          if (url.origin !== origin)
            return Promise.reject(
              new PortError("browser.off_site", "Not this replica.")
            );
          declined = false;
          return Promise.resolve(go(url.pathname));
        }
        case "click":
          try {
            return Promise.resolve(click(action.ref));
          } catch (error) {
            return Promise.reject(
              error instanceof Error ? error : new Error("lost")
            );
          }
        case "fill":
          if (action.ref === "p1") address = action.text;
          return Promise.resolve(here());
        case "check": {
          const element = page().elements.find((one) => one.ref === action.ref);
          if (element) issueItem = action.checked ? element.name : "";
          return Promise.resolve(here());
        }
        case "find_text":
          return Promise.resolve({ ...here(), found: [] });
        default:
          return Promise.resolve(here());
      }
    },
  };

  return {
    port,
    origin,
    state,
    advance(orderId: string, to: FoodSiteOrder["state"]) {
      const order = orderOf(orderId);
      if (!order) throw new Error(`no order ${orderId}`);
      order.state = to;
    },
  };
}
