/**
 * A made-up replica of one grocery site's signed-in pages, for its recipes (GRQ12): home with the
 * search box, results, a product page, the cart with substitutions and delivery slots, the checkout
 * review with its total, and the page after the final press. Labels are the site's own as
 * `core/groceries/sites.ts` records them. Faults: a sign-in wall, a CAPTCHA, a redesign that renames
 * the add button, an item out of stock, every slot full, a total that changed at checkout, a
 * failure page, and a press whose answer is lost. Every value on it is made up.
 */
import type {
  ActOutcome,
  ElementTarget,
  PageAction,
  PageElement,
  PageSnapshot,
} from "@core/ports/browser";
import type { ReplayPort } from "@core/browser/recipes/replay";
import { originOf } from "@core/groceries/sites";
import type { GrocerySite } from "@core/groceries/sites";

export type SiteFault =
  | "sign_in"
  | "captcha"
  | "redesign"
  | "out_of_stock"
  | "slot_full"
  | "total_changed"
  | "failure_page"
  | "lost";

interface ReplicaState {
  path: string;
  query: string;
  substitutions: boolean;
  slot: string | null;
  slotsOpen: boolean;
}

interface ReplicaElement {
  readonly role: string;
  readonly name: string;
  readonly checked?: boolean;
}

interface ReplicaPage {
  readonly text: string;
  readonly elements: readonly ReplicaElement[];
  readonly signals?: Partial<PageSnapshot["signals"]>;
}

export interface SiteReplica {
  readonly port: ReplayPort;
  readonly cart: Map<string, number>;
  readonly commitsPressed: string[];
  readonly state: ReplicaState;
  /** Shown at checkout, in minor units. */
  totalMinor: () => number;
}

const noSignals = {
  captcha: false,
  twoFactor: false,
  login: false,
  blocked: false,
  legalNotice: false,
  canvas: false,
};

export const replicaProducts = [
  { name: "Sample Full Cream Milk 2L", priceMinor: 310 },
  { name: "Sample Wholemeal Bread 700g", priceMinor: 400 },
  { name: "Sample Free Range Eggs 12 Pack", priceMinor: 690 },
] as const;

const replicaSlots = ["8am to 9am", "6pm to 7pm"] as const;

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/gu, "-");

export function siteReplicaOf(
  site: GrocerySite,
  faults: readonly SiteFault[] = [],
  outOfStock = replicaProducts[2].name
): SiteReplica {
  const on = new Set(faults);
  const origin = originOf(site);
  const labels = site.labels;
  const addLabel = on.has("redesign") ? `${labels.add} now` : labels.add;
  const symbol = site.currency === "INR" ? "₹" : "$";
  const cart = new Map<string, number>();
  const commitsPressed: string[] = [];
  const state: ReplicaState = {
    path: "/",
    query: "",
    substitutions: false,
    slot: null,
    slotsOpen: false,
  };
  let acted = 0;
  const deliveryMinor = site.quick ? 0 : 900;
  const totalMinor = () =>
    [...cart].reduce(
      (sum, [name, count]) =>
        sum +
        (replicaProducts.find((p) => p.name === name)?.priceMinor ?? 0) * count,
      0
    ) +
    deliveryMinor +
    (on.has("total_changed") ? 100 : 0);
  const money = (minor: number) => `${symbol}${(minor / 100).toFixed(2)}`;
  const cartElements = (): ReplicaElement[] => {
    const elements: ReplicaElement[] = [];
    if (cart.size === 0) return elements;
    if (labels.substitutions)
      elements.push({
        role: "checkbox",
        name: labels.substitutions,
        checked: state.substitutions,
      });
    if (!site.quick && labels.chooseSlot) {
      elements.push({ role: "button", name: labels.chooseSlot });
      if (state.slotsOpen && !on.has("slot_full"))
        for (const slot of replicaSlots)
          elements.push({ role: "button", name: slot });
    }
    elements.push({ role: "button", name: labels.checkout });
    return elements;
  };
  const page = (): ReplicaPage => {
    const path = state.path;
    const isCart = path === site.cartPath;
    if (path === "/" || isCart) {
      const home: ReplicaElement[] =
        path === "/" ? [{ role: "textbox", name: labels.search }] : [];
      const lines = [...cart].map(
        ([name, count]) => `${String(count)} x ${name}`
      );
      const slotText =
        state.slotsOpen && on.has("slot_full")
          ? "No delivery times available"
          : state.slot
            ? `Delivery: ${state.slot}`
            : "";
      if (on.has("sign_in"))
        return {
          text: "Sign in to continue",
          elements: [],
          signals: { login: true },
        };
      return {
        text: [
          site.name,
          `In cart: ${String([...cart.values()].reduce((a, b) => a + b, 0))}`,
          ...lines,
          slotText,
        ].join("\n"),
        elements: [...home, ...(isCart ? cartElements() : [])],
      };
    }
    if (path === "/search") {
      if (on.has("captcha"))
        return {
          text: "Verify you are human",
          elements: [],
          signals: { captcha: true },
        };
      const words = state.query.toLowerCase().split(/\s+/u).filter(Boolean);
      return {
        text: `Results for ${state.query}`,
        elements: replicaProducts
          .filter((p) => words.every((w) => p.name.toLowerCase().includes(w)))
          .map((p) => ({ role: "link", name: p.name })),
      };
    }
    if (path.startsWith("/product/")) {
      const product = replicaProducts.find(
        (p) => `/product/${slug(p.name)}` === path
      );
      if (!product) return { text: "Not found", elements: [] };
      const out = on.has("out_of_stock") && product.name === outOfStock;
      return {
        text: `${product.name}\n${money(product.priceMinor)}\n${out ? "Out of stock" : `In cart: ${String(cart.get(product.name) ?? 0)}`}`,
        elements: out ? [] : [{ role: "button", name: addLabel }],
      };
    }
    if (path === "/review") {
      return {
        text: [
          "Review your order",
          ...[...cart].map(([name, count]) => `${String(count)} x ${name}`),
          state.slot ? `Delivery ${state.slot}` : "",
          `Substitutions: ${state.substitutions ? "allowed" : "not allowed"}`,
          `Order total ${money(totalMinor())}`,
        ].join("\n"),
        elements: [{ role: "button", name: labels.placeOrder }],
      };
    }
    if (path === "/done") {
      return {
        text: on.has("failure_page")
          ? "Something went wrong. Please try again."
          : "Thanks! Your order number is GRX2026111401.",
        elements: [],
      };
    }
    return { text: "Not found", elements: [] };
  };
  const elements = (): PageElement[] =>
    page().elements.map((element, index) => ({
      role: element.role,
      name: element.name,
      checked: element.checked,
      ref: `${state.path}#${String(index)}`,
    }));
  const snapshot = (): PageSnapshot => ({
    url: `${origin}${state.path}${state.path === "/search" ? `?q=${encodeURIComponent(state.query)}` : ""}`,
    title: site.name,
    text: page().text,
    elements: elements(),
    signals: { ...noSignals, ...page().signals },
    fingerprint: `${state.path}|${String(acted)}`,
  });
  const targetOf = (ref: string): ElementTarget | null => {
    const found = elements().find((element) => element.ref === ref);
    return found
      ? {
          ref,
          role: found.role,
          name: found.name,
          origin,
          enabled: true,
          pageText: page().text,
        }
      : null;
  };
  const port: ReplayPort = {
    observe: () => Promise.resolve(snapshot()),
    target: (_id, pointer) =>
      Promise.resolve("ref" in pointer ? targetOf(pointer.ref) : null),
    act: (_id, action: PageAction): Promise<ActOutcome> => {
      acted += 1;
      let navigated = false;
      if (action.type === "navigate") {
        state.path = new URL(action.url).pathname;
        navigated = true;
      } else if (action.type === "fill") {
        state.query = action.text;
      } else if (action.type === "press" && action.key === "Enter") {
        state.path = "/search";
        navigated = true;
      } else if (action.type === "check") {
        state.substitutions = action.checked;
      } else if (action.type === "click") {
        const name = targetOf(action.ref)?.name ?? "";
        const product = replicaProducts.find((p) => p.name === name);
        if (product) {
          state.path = `/product/${slug(product.name)}`;
          navigated = true;
        } else if (name === addLabel) {
          const current = replicaProducts.find(
            (p) => `/product/${slug(p.name)}` === state.path
          );
          if (current)
            cart.set(current.name, (cart.get(current.name) ?? 0) + 1);
        } else if (name === labels.chooseSlot) {
          state.slotsOpen = true;
        } else if (replicaSlots.some((slot) => slot === name)) {
          state.slot = name;
        } else if (name === labels.checkout) {
          state.path = "/review";
          navigated = true;
        } else if (name === labels.placeOrder && state.path === "/review") {
          commitsPressed.push(name);
          state.path = "/done";
          navigated = true;
          if (on.has("lost")) return Promise.reject(new Error("lost"));
        }
      }
      return Promise.resolve({ url: snapshot().url, navigated });
    },
  };
  return { port, cart, commitsPressed, state, totalMinor };
}
