/**
 * The fine-print check on six made-up stores, served as markup and read through our own page
 * reader, as a worker's read would be (wave 3d, U; decisions FP1 to FP7): three where the store's
 * policy page and its product or checkout page disagree, and three where they agree. One of each
 * is settled by the decision layer, answered here by a fake, and the rest by code. A shopper's
 * review that says otherwise is not the store's term, and nothing here is a real store.
 */
import { describe, expect, it } from "vitest";
import { createOwnReaderPort } from "@adapters/page-read/own-reader/port";
import {
  checkFinePrint,
  finePrintLines,
  policyLinksOf,
  storePageOf,
} from "@core/commerce/fine-print";
import type { FinePrintResult } from "@core/commerce/fine-print";
import controlPlane from "@config/control-plane";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { DecideQuestion } from "@core/ports/llm";
import { seedPrompts } from "@tests/helpers/prompts";

/** A documentation-style public address, so the reader's guard passes without a lookup. */
const origin = "http://93.184.216.34";
const ctl: Ctl = { market: "in", signal: new AbortController().signal };

interface Store {
  readonly name: string;
  readonly product: string;
  /** What the page shows, line by line. */
  readonly page: readonly string[];
  readonly checkout?: boolean;
  readonly shipping?: readonly string[];
  readonly refunds?: readonly string[];
}

const footer = (store: string) =>
  `<footer><ul>
    <li><a href="/${store}/policies/shipping-policy">Shipping policy</a></li>
    <li><a href="/${store}/policies/refund-policy">Refund policy</a></li>
    <li><a href="/${store}/policies/privacy-policy">Privacy policy</a></li>
    <li><a href="/${store}/collections/all">Shop all</a></li>
    <li><a href="https://social.example/${store}">Instagram</a></li>
  </ul></footer>`;

function productHtml(store: Store) {
  return `<!doctype html><html><head><title>${store.product}</title></head><body>
    <header><a href="/${store.name}/">Home</a> <a href="/${store.name}/cart">Cart</a></header>
    <main>${store.page.map((line) => `<p>${line}</p>`).join("\n")}
    <section class="reviews"><h2>Reviews</h2>
      <p>I got free shipping and it was delivered in 1 day, amazing!</p>
      <p>My parcel came with free returns, great service.</p>
    </section></main>
    ${footer(store.name)}</body></html>`;
}

function policyHtml(title: string, lines: readonly string[]) {
  return `<!doctype html><html><head><title>${title}</title></head><body>
    <div class="shopify-policy__container"><h1>${title}</h1>
    ${lines.map((line) => `<p>${line}</p>`).join("\n")}
    <p>${"For anything else, write to our support team and we will help. ".repeat(3)}</p>
    </div></body></html>`;
}

const conflicts: readonly Store[] = [
  {
    // The founder's case from the acceptance run.
    name: "chai-house",
    product: "Masala chai, 250 g",
    page: [
      "Masala chai, 250 g",
      "₹349",
      "Free shipping on orders above ₹499",
      "Add to cart",
    ],
    shipping: [
      "We offer free shipping on all prepaid orders across India.",
      "Orders are dispatched within 24 hours.",
    ],
    refunds: ["Returns are accepted within 7 days of delivery."],
  },
  {
    name: "linen-co",
    product: "Linen sheet set",
    page: [
      "Linen sheet set",
      "A$189.00",
      "30-day returns, no questions asked",
      "Add to bag",
    ],
    shipping: ["Standard shipping is a flat A$9.95 Australia-wide."],
    refunds: [
      "You have 14 days after receiving your item to request a return.",
    ],
  },
  {
    // Code cannot settle this one: the decision layer says they conflict.
    name: "kettle-works",
    product: "Gooseneck kettle",
    page: [
      "Gooseneck kettle",
      "₹2,499",
      "Free shipping on every order",
      "Buy it now",
    ],
    shipping: [
      "Shipping is free in metro cities only; other locations are charged at checkout.",
    ],
    refunds: ["Returns are accepted within 10 days of delivery."],
  },
];

const consistent: readonly Store[] = [
  {
    name: "brew-gear",
    product: "Pour-over set",
    page: [
      "Pour-over set",
      "$64.00",
      "Free shipping on orders over $50",
      "30-day returns",
      "Add to cart",
    ],
    shipping: [
      "Orders over $50.00 ship free within the US.",
      "Orders under $50 pay a flat $5.99 shipping fee.",
    ],
    refunds: ["We accept returns within 30 days of delivery."],
  },
  {
    name: "kurta-lane",
    product: "Cotton kurta",
    page: [
      "Cotton kurta",
      "Rs. 1,299",
      "Free shipping above ₹999",
      "7 day easy returns",
      "Add to cart",
    ],
    shipping: ["Free shipping on all orders above Rs. 999."],
    refunds: [
      "Returns are accepted within 7 days of delivery.",
      // Code reads no general term here; the decision layer says it does not conflict.
      "Sale items are non-returnable.",
    ],
  },
  {
    // A checkout, whose own shipping line backs the delivered total.
    name: "mug-studio",
    product: "Checkout",
    checkout: true,
    page: [
      "Order summary",
      "Stoneware mug x 2",
      "Subtotal A$42.00",
      "Shipping A$9.95",
      "Total A$51.95",
      "Continue to payment",
    ],
    shipping: ["Standard shipping is a flat A$9.95 Australia-wide."],
    refunds: ["Change of mind returns are accepted within 30 days."],
  },
];

function serve(stores: readonly Store[]) {
  const pages = new Map<string, string>();
  for (const store of stores) {
    const path = store.checkout
      ? `/${store.name}/checkouts/cn/abc123`
      : `/${store.name}/products/item`;
    pages.set(path, productHtml(store));
    if (store.checkout) pages.set(`/${store.name}/`, productHtml(store));
    if (store.shipping) {
      pages.set(
        `/${store.name}/policies/shipping-policy`,
        policyHtml("Shipping policy", store.shipping)
      );
    }
    if (store.refunds) {
      pages.set(
        `/${store.name}/policies/refund-policy`,
        policyHtml("Refund policy", store.refunds)
      );
    }
  }
  const deps: AdapterDeps = {
    env: {},
    fetch: (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const body = pages.get(url.pathname);
      return Promise.resolve(
        body === undefined
          ? new Response("Not found", { status: 404 })
          : new Response(body, { headers: { "content-type": "text/html" } })
      );
    },
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  };
  return createOwnReaderPort(deps);
}

/** The decision layer, faked: sure of a conflict only on the metro-cities rule. */
async function ask(questions: readonly DecideQuestion[]) {
  return Promise.resolve(
    questions.map((question) => {
      const conflict = /metro cities/u.test(question.prompt.text);
      return {
        id: question.id,
        value: conflict,
        probability: conflict ? 0.93 : 0.06,
      };
    })
  );
}

function storeAt(stores: readonly Store[], at: number): Store {
  const store = stores[at];
  if (!store) throw new Error(`No store ${String(at)} in the fixtures.`);
  return store;
}

async function check(store: Store): Promise<FinePrintResult | undefined> {
  const reader = serve([store]);
  const pageUrl = store.checkout
    ? `${origin}/${store.name}/checkouts/cn/abc123`
    : `${origin}/${store.name}/products/item`;
  const page = await reader.read({ url: pageUrl }, ctl);
  const kind = storePageOf(page.url, page.text);
  expect(kind).toBe(store.checkout ? "checkout" : "product");
  return checkFinePrint(
    {
      pageUrl: page.url,
      pageText: page.text,
      page: kind ?? "product",
      links: policyLinksOf(page.url, page.links ?? []),
    },
    {
      read: (url) => reader.read({ url }, ctl).catch(() => undefined),
      prompts: () => seedPrompts,
      ask,
    }
  );
}

const copy = controlPlane.copy.tasks;
const fill = (template: string, values: Readonly<Record<string, string>>) =>
  template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );

describe("three stores whose fine print disagrees with the page", () => {
  it("chai-house: free on prepaid orders against free only above ₹499", async () => {
    const result = await check(storeAt(conflicts, 0));
    expect(result?.read.map(({ name }) => name)).toEqual([
      "shipping policy",
      "refund policy",
    ]);
    expect(result?.flags).toEqual([
      expect.objectContaining({
        topic: "shipping",
        verdict: "conflict",
        by: "code",
      }),
    ]);
    expect(result?.shipping).toBe("unbacked");
    expect(finePrintLines(copy, result ? [result] : [], fill)).toEqual([
      "Heads up: 93.184.216.34's shipping policy says free shipping on prepaid orders, but its product page says free shipping only above ₹499, so I can't confirm the delivered total.",
    ]);
  });

  it("linen-co: 30-day returns against a 14-day window", async () => {
    const result = await check(storeAt(conflicts, 1));
    expect(result?.flags).toEqual([
      expect.objectContaining({
        topic: "returns",
        verdict: "conflict",
        page_says: "30-day returns",
        policy_says: "14-day returns",
        policy: "refund policy",
      }),
    ]);
    expect(finePrintLines(copy, result ? [result] : [], fill)).toEqual([
      "Heads up: 93.184.216.34's refund policy says 14-day returns, but its product page says 30-day returns.",
    ]);
  });

  it("kettle-works: free on every order against metro cities only, by the decision layer", async () => {
    const result = await check(storeAt(conflicts, 2));
    expect(result?.flags).toEqual([
      expect.objectContaining({
        topic: "shipping",
        verdict: "conflict",
        by: "decision",
      }),
    ]);
    expect(result?.shipping).toBe("unbacked");
  });
});

describe("three stores whose fine print agrees with the page", () => {
  it("brew-gear: the same threshold, the fee below it, and the same window", async () => {
    const result = await check(storeAt(consistent, 0));
    expect(result?.flags).toEqual([]);
    expect(result?.consistent.toSorted()).toEqual(["returns", "shipping"]);
    expect(result?.shipping).toBe("backed");
    expect(finePrintLines(copy, result ? [result] : [], fill)).toEqual([]);
  });

  it("kurta-lane: the same threshold and window, a rule for sale items cleared by the decision layer", async () => {
    const result = await check(storeAt(consistent, 1));
    expect(result?.flags).toEqual([]);
    expect(result?.shipping).toBe("backed");
  });

  it("mug-studio: a checkout whose shipping line is the policy's flat fee", async () => {
    const result = await check(storeAt(consistent, 2));
    expect(result?.page).toBe("checkout");
    expect(result?.flags).toEqual([]);
    expect(result?.shipping).toBe("backed");
  });
});

describe("a store whose policy page is gone", () => {
  it("leaves what the page says of it unverified, in one line", async () => {
    const store = { ...storeAt(consistent, 0), shipping: undefined };
    const result = await check(store);
    expect(result?.unread.map(({ name }) => name)).toEqual(["shipping policy"]);
    expect(result?.shipping).toBe("unbacked");
    expect(finePrintLines(copy, result ? [result] : [], fill)).toEqual([
      "I couldn't confirm the shipping cost against the policy pages of 93.184.216.34, so treat that as unverified.",
    ]);
  });
});
