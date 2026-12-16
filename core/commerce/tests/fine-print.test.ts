/**
 * The fine-print check, pure (wave 3d, U; decisions FP1 to FP6): reading terms off a page, which
 * links are a store's policy pages, what code settles, and that anything left open is said as
 * unverified and never as consistent. Made-up stores and words.
 */
import { describe, expect, it } from "vitest";
import type { DecideAnswer, DecideQuestion } from "../../ports/llm";
import type { ReadablePage } from "../../ports/page-read";
import type { EvidenceItem } from "../../orchestration/report";
import {
  checkFinePrint,
  compareTerms,
  finePrintLines,
  finePrintsOf,
  heldByFinePrint,
  policyLinksOf,
  readConflict,
  shippingShownIn,
  statementsOf,
  storePageOf,
} from "../fine-print";
import type { FinePrintDeps, FinePrintResult } from "../fine-print";
import { taskCopySchema } from "../../control-plane/types";
import type { RegistryView } from "../../control-plane/registry/snapshot";
import { seedPrompts, seedPromptsWithVersion } from "@tests/helpers/prompts";

/** The two notices' words as the copy schema gives them (F69). */
const notices = (() => {
  const words = taskCopySchema.parse({});
  return {
    finePrintPriceAtDelivery: words.finePrintPriceAtDelivery,
    finePrintCodFee: words.finePrintCodFee,
    finePrintCodFeeUnstated: words.finePrintCodFeeUnstated,
  };
})();

function only(text: string) {
  const found = statementsOf(text);
  expect(found).toHaveLength(1);
  return found[0];
}

describe("the terms a page states", () => {
  it("reads free shipping above a threshold, in rupees and dollars", () => {
    expect(only("Free shipping on orders above ₹499")).toMatchObject({
      topic: "shipping",
      kind: "free_over",
      amount: { minor: 49_900, currency: "INR", text: "₹499" },
    });
    expect(only("Orders over $50.00 ship free within the US.")).toMatchObject({
      kind: "free_over",
      amount: { minor: 5000, currency: "$" },
    });
    expect(only("FREE DELIVERY on orders of Rs. 999 and above")).toMatchObject({
      kind: "free_over",
      amount: { minor: 99_900, currency: "INR" },
    });
  });

  it("reads free shipping for everyone, or for prepaid orders, or some places", () => {
    expect(only("We offer free shipping on all prepaid orders.")).toMatchObject(
      { kind: "free_all", condition: "prepaid" }
    );
    expect(only("Free shipping on every order")).toMatchObject({
      kind: "free_all",
      condition: undefined,
    });
    expect(only("Shipping is free in metro cities only.")).toMatchObject({
      kind: "free_all",
      condition: "some_places",
    });
  });

  it("reads a flat fee, and a fee that stops at a threshold", () => {
    expect(
      only("Standard shipping is a flat A$9.95 Australia-wide.")
    ).toMatchObject({
      kind: "flat_fee",
      amount: { minor: 995, currency: "AUD" },
    });
    expect(
      only("Orders below ₹499 are charged a shipping fee of ₹49.")
    ).toMatchObject({
      kind: "flat_fee",
      amount: { minor: 4900 },
      below: { minor: 49_900 },
    });
  });

  it("never reads cash on delivery as shipping, nor hassle-free as free", () => {
    expect(
      statementsOf("A COD fee of ₹49 applies on cash on delivery orders.")
    ).toEqual([
      expect.objectContaining({ topic: "fees", kind: "fee", label: "cod" }),
    ]);
    expect(
      statementsOf("Hassle-free shipping across India.").filter(
        ({ kind }) => kind === "free_all"
      )
    ).toEqual([]);
  });

  it("reads delivery times, and not when an order is dispatched", () => {
    expect(
      only("Orders are delivered within 5-7 business days.")
    ).toMatchObject({
      topic: "delivery",
      fromDays: 5,
      days: 7,
      businessDays: true,
    });
    expect(statementsOf("Orders are dispatched within 24 hours.")).toEqual([]);
  });

  it("reads return windows, no returns, free returns and a return fee", () => {
    expect(
      only("You have 14 days after receiving your item to request a return.")
    ).toMatchObject({ topic: "returns", kind: "window", days: 14 });
    expect(only("All sales are final.")).toMatchObject({ kind: "none" });
    expect(
      statementsOf("Free returns within 30 days").map(({ kind }) => kind)
    ).toEqual(["window", "free_returns"]);
    expect(
      only("A reverse pickup fee of ₹100 will be deducted from your refund.")
    ).toMatchObject({ kind: "return_fee", amount: { minor: 10_000 } });
  });

  it("leaves out rules for some items, shoppers' reviews and stand-ins", () => {
    expect(statementsOf("Sale items are non-returnable.")).toEqual([]);
    expect(
      statementsOf("I got free shipping and it was delivered in 2 days!")
    ).toEqual([]);
  });
});

describe("which pages are the store's fine print", () => {
  const page = "https://chai.example/products/masala";

  it("are the store's own shipping, returns and fees pages, one each", () => {
    const links = policyLinksOf(page, [
      {
        href: "https://chai.example/policies/shipping-policy",
        text: "Shipping policy",
      },
      {
        href: "https://chai.example/policies/refund-policy",
        text: "Refund policy",
      },
      { href: "https://chai.example/pages/shipping", text: "Shipping" },
      {
        href: "https://chai.example/policies/privacy-policy",
        text: "Privacy policy",
      },
      {
        href: "https://chai.example/policies/terms-of-service",
        text: "Terms of service",
      },
      {
        href: "https://other.example/policies/shipping-policy",
        text: "Shipping",
      },
      {
        href: "https://chai.example/collections/shipping-boxes",
        text: "Shipping boxes",
      },
    ]);
    expect(links).toEqual([
      {
        url: "https://chai.example/policies/shipping-policy",
        about: "shipping",
        name: "shipping policy",
      },
      {
        url: "https://chai.example/policies/refund-policy",
        about: "returns",
        name: "refund policy",
      },
      {
        url: "https://chai.example/policies/terms-of-service",
        about: "terms",
        name: "terms",
      },
    ]);
  });

  it("never takes their orders or account for a policy, and prefers the policy's own page (XJ7)", () => {
    // Amazon India's product page, as the live cot run read its links.
    const amazon = "https://www.amazon.in/dp/B0EXAMPLE1";
    expect(
      policyLinksOf(amazon, [
        {
          href: "https://www.amazon.in/gp/css/order-history?ref_=nav_orders_first",
          text: "Returns & Orders",
        },
        {
          href: "https://www.amazon.in/gp/css/returns/homepage.html",
          text: "Returns Centre",
        },
        {
          href: "https://www.amazon.in/gp/help/customer/display.html?nodeId=201083470",
          text: "Shipping Rates & Policies",
        },
        { href: "https://www.amazon.in/your-orders", text: "Track order" },
      ])
    ).toEqual([
      {
        url: "https://www.amazon.in/gp/help/customer/display.html?nodeId=201083470",
        about: "shipping",
        name: "shipping policy",
      },
    ]);
    // A header's plain "Returns" gives way to the returns policy's own page found after it.
    expect(
      policyLinksOf("https://chai.example/products/masala", [
        { href: "https://chai.example/pages/returns", text: "Returns" },
        {
          href: "https://chai.example/policies/refund-policy",
          text: "Refund policy",
        },
      ])
    ).toEqual([
      {
        url: "https://chai.example/policies/refund-policy",
        about: "returns",
        name: "refund policy",
      },
    ]);
  });

  it("knows a product page and a checkout from what they show", () => {
    expect(storePageOf(page, "Masala chai ₹349 Add to cart")).toBe("product");
    expect(
      storePageOf("https://chai.example/checkouts/cn/abc", "Subtotal ₹349")
    ).toBe("checkout");
    expect(storePageOf(page, "Our story, since 1998")).toBeUndefined();
    expect(
      shippingShownIn("Subtotal A$42.00\nShipping A$9.95\nTotal A$51.95")
    ).toBe(true);
    expect(shippingShownIn("Shipping Calculated at next step")).toBe(false);
  });
});

function sureness(probability: number): DecideAnswer {
  return { id: "pair_0", value: probability >= 0.5, probability };
}

describe("what code settles", () => {
  const term = (text: string) => only(text) ?? statementsOf(text)[0];

  it("settles plain conflicts and agreements, and leaves the rest to be asked", () => {
    const freeOver = term("Free shipping on orders above ₹499");
    const prepaid = term("We offer free shipping on all prepaid orders.");
    expect(freeOver && prepaid && compareTerms(freeOver, prepaid)).toBe(
      "conflict"
    );
    const same = term("Free shipping above Rs. 499");
    expect(freeOver && same && compareTerms(freeOver, same)).toBe("consistent");
    const below = term("Orders below ₹499 are charged a shipping fee of ₹49.");
    expect(freeOver && below && compareTerms(freeOver, below)).toBe(
      "consistent"
    );
    const anyOrder = term("Free shipping on every order");
    const metro = term("Shipping is free in metro cities only.");
    expect(anyOrder && metro && compareTerms(anyOrder, metro)).toBe("unclear");
  });

  it("reads a decision only when it is sure, either way", () => {
    expect(readConflict(sureness(0.92))).toBe("conflict");
    expect(readConflict(sureness(0.08))).toBe("consistent");
    expect(readConflict(sureness(0.55))).toBe("unclear");
    expect(readConflict(undefined)).toBe("unclear");
    expect(readConflict({ id: "pair_0", value: true, refused: true })).toBe(
      "unclear"
    );
  });
});

function readable(text: string): ReadablePage {
  return {
    url: "https://chai.example/x",
    text,
    mediaType: "text/html",
    complete: true,
  };
}

const shipping = {
  url: "https://chai.example/policies/shipping-policy",
  about: "shipping" as const,
  name: "shipping policy",
};

function deps(
  pages: Readonly<Record<string, string | undefined>>,
  answer?: (question: DecideQuestion) => DecideAnswer | undefined
): FinePrintDeps & { asked: DecideQuestion[] } {
  const asked: DecideQuestion[] = [];
  return {
    asked,
    prompts: () => seedPrompts,
    read: (url) => {
      const text = pages[url];
      return Promise.resolve(text === undefined ? undefined : readable(text));
    },
    ask: (questions) => {
      asked.push(...questions);
      if (!answer) return Promise.resolve(undefined);
      return Promise.resolve(
        questions.flatMap((question) => answer(question) ?? [])
      );
    },
  };
}

describe("the whole check, failing closed", () => {
  const input = {
    pageUrl: "https://chai.example/products/masala",
    page: "product" as const,
    links: [shipping],
  };

  it("asks under the code-era cache key while the seed serves, and a version's own once a row does (PRG70's rule)", async () => {
    const asks = async (prompts: RegistryView) => {
      const keys: string[] = [];
      await checkFinePrint(
        {
          ...input,
          pageText: "Kettle ₹999\nFree shipping on every order\nAdd to cart",
        },
        {
          ...deps({ [shipping.url]: "Shipping is free in metro cities only." }),
          prompts: () => prompts,
          ask: (_questions, promptCacheKey) => {
            keys.push(promptCacheKey);
            return Promise.resolve(undefined);
          },
        }
      );
      return keys;
    };
    expect(await asks(seedPrompts)).toEqual(["fine-print-v1"]);
    // The same words, served as an approved row's version 2: the cache key is no longer the seed's.
    // Built by the registry itself from rows, which alone makes a view (PRG93).
    const conflictId = "question/fine-print.conflict";
    const reworded = seedPromptsWithVersion(conflictId);
    expect(reworded.artifact(conflictId).status).toBe("active");
    const [served] = await asks(reworded);
    expect(served).toMatch(/^fine-print-v1-[0-9a-f]+$/u);
  });

  it("flags the founder's case plainly, and leaves the delivered total unbacked", async () => {
    const result = await checkFinePrint(
      {
        ...input,
        pageText:
          "Masala chai ₹349\nFree shipping on orders above ₹499\nAdd to cart",
      },
      deps({ [shipping.url]: "We offer free shipping on all prepaid orders." })
    );
    expect(result?.flags).toEqual([
      expect.objectContaining({
        topic: "shipping",
        verdict: "conflict",
        by: "code",
        page_says: "free shipping only above ₹499",
        policy_says: "free shipping on prepaid orders",
      }),
    ]);
    expect(result?.shipping).toBe("unbacked");
    const lines = finePrintLines(
      {
        finePrintConflict:
          "the {{policy}} says {{policySays}}, but the {{where}} says {{pageSays}}.",
        finePrintShipping:
          "the {{policy}} says {{policySays}}, but the {{where}} says {{pageSays}}, so no delivered total.",
        finePrintUnverified: "couldn't confirm the {{what}}.",
        finePrintRefused: "couldn't check {{merchant}}.",
        ...notices,
      },
      result ? [result] : [],
      (template, values) =>
        template.replaceAll(
          /\{\{(\w+)\}\}/gu,
          (whole, name: string) => values[name] ?? whole
        )
    );
    expect(lines).toEqual([
      "the shipping policy says free shipping on prepaid orders, but the product page says free shipping only above ₹499, so no delivered total.",
    ]);
  });

  it("says a pair nobody answered as unverified, never as consistent", async () => {
    const result = await checkFinePrint(
      {
        ...input,
        pageText: "Kettle ₹999\nFree shipping on every order\nAdd to cart",
      },
      deps({ [shipping.url]: "Shipping is free in metro cities only." })
    );
    expect(result?.flags).toEqual([
      expect.objectContaining({ verdict: "unverified", by: "unanswered" }),
    ]);
    expect(result?.consistent).toEqual([]);
    expect(result?.shipping).toBe("unbacked");
  });

  it("asks the decision layer one literal question, and takes a sure yes as a conflict", async () => {
    const run = deps(
      { [shipping.url]: "Shipping is free in metro cities only." },
      (question) => ({
        id: question.id,
        value: true,
        probability: 0.9,
      })
    );
    const result = await checkFinePrint(
      {
        ...input,
        pageText: "Kettle ₹999\nFree shipping on every order\nAdd to cart",
      },
      run
    );
    expect(run.asked).toHaveLength(1);
    expect(run.asked[0]?.prompt.text).toContain("contradict");
    expect(result?.flags[0]).toMatchObject({
      verdict: "conflict",
      by: "decision",
    });
  });

  it("says what the page claims about a linked page it could not read as unverified", async () => {
    const result = await checkFinePrint(
      {
        ...input,
        pageText: "Kettle ₹999\nFree shipping on every order\nAdd to cart",
      },
      deps({})
    );
    expect(result?.flags).toEqual([
      expect.objectContaining({
        verdict: "unverified",
        by: "unread",
        policy: "shipping policy",
      }),
    ]);
    expect(result?.unread).toHaveLength(1);
  });

  it("backs a delivered total when the two agree, and says nothing", async () => {
    const result = await checkFinePrint(
      {
        ...input,
        pageText: "Kettle ₹999\nFree shipping above ₹499\nAdd to cart",
      },
      deps({ [shipping.url]: "Free shipping on all orders above Rs. 499." })
    );
    expect(result?.flags).toEqual([]);
    expect(result?.consistent).toEqual(["shipping"]);
    expect(result?.shipping).toBe("backed");
  });

  it("checks nothing when the page links no policy page", async () => {
    await expect(
      checkFinePrint(
        { ...input, links: [], pageText: "Kettle ₹999 Add to cart" },
        deps({})
      )
    ).resolves.toBeUndefined();
  });
});

function item(id: string, result: FinePrintResult): EvidenceItem {
  return {
    id,
    kind: "fine_print",
    source: "fine_print",
    text: JSON.stringify(result),
  };
}

describe("what the fine print holds back", () => {
  const conflict: FinePrintResult = {
    site: "chai.example",
    page: "product",
    page_url: "https://chai.example/products/masala",
    read: [{ about: "shipping", name: "shipping policy", url: shipping.url }],
    unread: [],
    flags: [
      {
        topic: "shipping",
        verdict: "conflict",
        by: "code",
        page_says: "free shipping only above ₹499",
        policy_says: "free shipping on prepaid orders",
        policy: "shipping policy",
        policy_url: shipping.url,
      },
    ],
    consistent: [],
    shipping: "unbacked",
  };

  it("holds a claim on a flagged topic or a delivered total, on that store only", () => {
    const evidence: EvidenceItem[] = [
      {
        id: "e1",
        kind: "page",
        source: "web_fetch",
        url: "https://chai.example/products/masala",
        text: "",
      },
      {
        id: "e2",
        kind: "page",
        source: "web_fetch",
        url: "https://tea.example/products/green",
        text: "",
      },
    ];
    expect(
      heldByFinePrint(
        { text: "Ships free across India.", evidence: ["e1"] },
        [conflict],
        evidence
      )
    ).toBe(true);
    expect(
      heldByFinePrint(
        { text: "₹349 delivered to your door.", evidence: [] },
        [{ ...conflict, flags: [] }],
        evidence
      )
    ).toBe(true);
    expect(
      heldByFinePrint(
        { text: "Masala chai costs ₹349.", evidence: ["e1"] },
        [conflict],
        evidence
      )
    ).toBe(false);
    expect(
      heldByFinePrint(
        { text: "Free shipping over ₹299.", evidence: ["e2"] },
        [conflict],
        evidence
      )
    ).toBe(false);
  });

  it("reads back the latest check per store, a checkout's over its product page's", () => {
    const checkout = {
      ...conflict,
      page: "checkout" as const,
      flags: [],
      shipping: "backed" as const,
    };
    expect(finePrintsOf([item("f1", conflict), item("f2", checkout)])).toEqual([
      checkout,
    ]);
    expect(
      finePrintsOf([{ ...item("f3", conflict), text: "{not json" }])
    ).toEqual([]);
  });
});

describe("what a real store's pages taught (live run, 2026-11-08)", () => {
  it("reads a fee or a deposit that is not refunded as no rule about returns", () => {
    expect(
      statementsOf("Any fees paid hereunder are non-refundable.").filter(
        ({ kind }) => kind === "none"
      )
    ).toEqual([]);
    expect(
      statementsOf(
        "COD orders: In case of cancellation, the COD fee, if applicable, will be non-refundable."
      ).filter(({ kind }) => kind === "none")
    ).toEqual([]);
  });

  it("reads a no-returns rule for some orders as no rule about every order", () => {
    expect(
      statementsOf(
        "We do not accept returns or refunds for products ordered incorrectly by the customer."
      )
    ).toEqual([]);
    expect(only("We do not accept returns.")).toMatchObject({ kind: "none" });
  });

  it("reads a time counted from delivery as no delivery time", () => {
    expect(
      statementsOf(
        "Drop us an email within 2 days of the date of delivery."
      ).filter(({ topic }) => topic === "delivery")
    ).toEqual([]);
  });

  it("takes a lower fee tier as part of the same threshold, and a higher one as a conflict", () => {
    const freeOver = only("FREE SHIPPING ON ORDERS OVER ₹399");
    const lowTier = only(
      "Shipping charges of ₹199 to be applied on order value below ₹100."
    );
    const highTier = only(
      "Orders below ₹499 are charged a shipping fee of ₹99."
    );
    expect(freeOver && lowTier && compareTerms(freeOver, lowTier)).toBe(
      "consistent"
    );
    expect(freeOver && highTier && compareTerms(freeOver, highTier)).toBe(
      "conflict"
    );
  });

  it("compares the shipping terms a returns page states, without the store's banner", async () => {
    const returns = {
      url: "https://chai.example/pages/cancellations",
      about: "returns" as const,
      name: "returns policy",
    };
    const banner = "FREE SHIPPING ON ORDERS OVER ₹399";
    const result = await checkFinePrint(
      {
        pageUrl: "https://chai.example/products/towel",
        page: "product",
        links: [returns],
        pageText: `${banner}\nFace towel ₹299\nFree Delivery\nAdd to cart`,
      },
      deps({
        [returns.url]: `${banner}\nFree shipping on orders above ₹499.\nOrders below ₹499 are charged a shipping fee of ₹99.`,
      })
    );
    // The bare badge is the page's own threshold; the banner on the policy page is not the policy.
    expect(
      result?.flags.map(({ page_says, policy_says }) => [
        page_says,
        policy_says,
      ])
    ).toEqual([
      ["free shipping only above ₹399", "free shipping only above ₹499"],
      ["free shipping only above ₹399", "a ₹99 shipping fee below ₹499"],
    ]);
    expect(
      finePrintLines(
        {
          finePrintConflict: "{{policySays}} / {{pageSays}}",
          finePrintShipping: "{{policy}}: {{policySays}} / {{pageSays}}",
          finePrintUnverified: "{{what}}",
          finePrintRefused: "{{merchant}}",
          ...notices,
        },
        result ? [result] : [],
        (template, values) =>
          template.replaceAll(
            /\{\{(\w+)\}\}/gu,
            (whole, name: string) => values[name] ?? whole
          )
      )
    ).toEqual([
      "returns policy: free shipping only above ₹499 / free shipping only above ₹399",
    ]);
  });
});

describe("a second look", () => {
  it("never asks about a rule for some items", async () => {
    const terms = {
      url: "https://chai.example/policies/terms-of-service",
      about: "terms" as const,
      name: "terms",
    };
    const run = deps({
      [terms.url]:
        "The products under Clearance Sale have a limited shelf-life of 2-4 months and hence, no returns are applicable for them.",
    });
    const result = await checkFinePrint(
      {
        pageUrl: "https://chai.example/products/towel",
        page: "product",
        links: [terms],
        pageText: "Face towel ₹299\nEasy Returns\nAdd to cart",
      },
      run
    );
    expect(run.asked).toEqual([]);
    expect(result?.flags).toEqual([]);
  });
});

const fillIn = (template: string, values: Readonly<Record<string, string>>) =>
  template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );

describe("the two notices that change a total (F69)", () => {
  const input = {
    pageUrl: "https://chai.example/products/masala",
    page: "product" as const,
  };
  const terms = {
    url: "https://chai.example/pages/terms",
    about: "terms" as const,
    name: "terms",
  };
  const copy = {
    finePrintConflict: "conflict",
    finePrintShipping: "shipping",
    finePrintUnverified: "unverified",
    finePrintRefused: "refused",
    ...notices,
  };

  it("flags a price taken on the day of delivery, read off the store's terms", async () => {
    const result = await checkFinePrint(
      {
        ...input,
        links: [terms],
        pageText: "Masala chai ₹349\nAdd to cart",
      },
      deps({
        [terms.url]:
          "The price charged will be the price prevailing on the date of delivery. Any difference will be collected or refunded at the time of delivery.",
      })
    );
    expect(result?.notices).toEqual([
      expect.objectContaining({ kind: "price_at_delivery", where: "terms" }),
    ]);
    const lines = result ? finePrintLines(copy, [result], fillIn) : [];
    expect(lines).toEqual([
      "Heads up: by chai.example's terms, the price charged is the one on the day it's delivered, so the total could change.",
    ]);
  });

  it("flags a cash-on-delivery fee the page alone states, with its amount", async () => {
    const result = await checkFinePrint(
      {
        ...input,
        links: [shipping],
        pageText:
          "Masala chai ₹349\nA COD fee of ₹80 applies on cash on delivery orders.",
      },
      deps({ [shipping.url]: "Orders ship in 2 to 4 days." })
    );
    expect(result?.notices).toEqual([
      expect.objectContaining({
        kind: "cod_fee",
        amount: "₹80",
        where: "product page",
      }),
    ]);
    expect(result ? finePrintLines(copy, [result], fillIn) : []).toContain(
      "chai.example adds a ₹80 fee if you pay cash on delivery."
    );
  });

  it("flags nothing where cash on delivery is free and the price is fixed", async () => {
    const result = await checkFinePrint(
      {
        ...input,
        links: [terms],
        pageText: "Masala chai ₹349\nFree cash on delivery on every order.",
      },
      deps({ [terms.url]: "Prices are inclusive of all taxes." })
    );
    expect(result?.notices).toBeUndefined();
  });
});
