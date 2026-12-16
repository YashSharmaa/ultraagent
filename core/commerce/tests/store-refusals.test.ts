/**
 * A store that asks us to slow down is never asked again on the same check, and is said plainly
 * (decisions SH2, SH4): the fine print reads a store's policy pages one at a time and stops at the
 * first 429, our own pacing or a refusal, and says "couldn't check the policy" once; a store a job
 * could not read is named with its link. Made-up stores and pages only.
 */
import { describe, expect, it } from "vitest";
import {
  checkFinePrint,
  finePrintLines,
  finePrintNote,
} from "@core/commerce/fine-print";
import type { FinePrintDeps, PolicyLink } from "@core/commerce/fine-print";
import {
  refusalRecord,
  refusedStoreLines,
  refusedStoresOf,
  storeLinkOf,
} from "@core/commerce/refused-stores";
import { PortError } from "@core/ports/common";
import {
  pageReadTurnedAway,
  RateLimitedError,
  retryAfterMsOf,
  storeRefusalOf,
} from "@core/ports/page-read";
import type { ReadablePage } from "@core/ports/page-read";
import { refusedSites } from "@core/orchestration/report";
import type { EvidenceItem } from "@core/orchestration/report";
import { taskCopySchema } from "../../control-plane/types";
import { seedPrompts } from "@tests/helpers/prompts";

/** The two notices' words as the copy schema gives them (F69). */
const notices = (() => {
  const words = taskCopySchema.parse({});
  return {
    finePrintPriceAtDelivery: words.finePrintPriceAtDelivery,
    finePrintCodFee: words.finePrintCodFee,
    finePrintCodFeeUnstated: words.finePrintCodFeeUnstated,
  };
})();

const fill = (template: string, values: Readonly<Record<string, string>>) =>
  template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );

const copy = {
  finePrintConflict: "conflict {{policy}}",
  finePrintShipping: "shipping {{policy}}",
  finePrintUnverified: "unverified {{what}}",
  finePrintRefused: "couldn't check {{merchant}}'s policy pages",
  ...notices,
};

const links: readonly PolicyLink[] = [
  {
    url: "https://cots.example/policies/shipping-policy",
    about: "shipping",
    name: "shipping policy",
  },
  {
    url: "https://cots.example/policies/refund-policy",
    about: "returns",
    name: "refund policy",
  },
  {
    url: "https://cots.example/pages/terms",
    about: "terms",
    name: "terms",
  },
];

const input = {
  pageUrl: "https://cots.example/products/hamilton-cot",
  pageText:
    "Hamilton cot ₹12,999\nFree shipping on every order\n7-day returns\nAdd to cart",
  page: "product" as const,
  links,
};

function readable(url: string, text: string): ReadablePage {
  return { url, text, mediaType: "text/html", complete: true };
}

/** A store whose nth policy read fails as given, and every read is counted. */
function store(failAt: number, failure: Error) {
  const asked: string[] = [];
  const deps: FinePrintDeps = {
    prompts: () => seedPrompts,
    read: (url) => {
      asked.push(url);
      if (asked.length === failAt) return Promise.reject(failure);
      return Promise.resolve(
        readable(url, "Shipping is free on every order. Returns within 7 days.")
      );
    },
    ask: () => Promise.resolve(undefined),
  };
  return { deps, asked };
}

describe("the fine print stops at a store's 429, and never asks it again (SH2)", () => {
  it("reads the policy pages one at a time and stops at the first 429", async () => {
    const { deps, asked } = store(
      1,
      new RateLimitedError(
        "site",
        "The site asked for fewer requests.",
        600_000
      )
    );
    const result = await checkFinePrint(input, deps);
    expect(asked).toEqual([links[0]?.url]);
    expect(result?.refused).toBe("rate_limited");
    expect(result?.read).toEqual([]);
    expect(result?.unread).toHaveLength(3);
    // Nothing read is never said as agreed, and the delivered total stays unbacked (FP4).
    expect(result?.shipping).toBe("unbacked");
    expect(result?.consistent).toEqual([]);
    // One clause for the store, not a line for each page it left unread.
    expect(finePrintLines(copy, result ? [result] : [], fill)).toEqual([
      "couldn't check cots.example's policy pages",
    ]);
  });

  it("keeps what it read before the 429, and asks nothing after it", async () => {
    const { deps, asked } = store(
      2,
      new RateLimitedError("site", "The site asked for fewer requests.")
    );
    const result = await checkFinePrint(input, deps);
    expect(asked).toHaveLength(2);
    expect(result?.read.map(({ about }) => about)).toEqual(["shipping"]);
    expect(result?.refused).toBe("rate_limited");
  });

  it("stops on our own pacing too, and on a store that turns the reader away", async () => {
    const paced = store(
      1,
      new RateLimitedError("us", "That site has been read a lot just now.")
    );
    expect((await checkFinePrint(input, paced.deps))?.refused).toBe("paced");
    expect(paced.asked).toHaveLength(1);
    const away = store(
      1,
      new PortError(pageReadTurnedAway, "The site turned the reader away.")
    );
    expect((await checkFinePrint(input, away.deps))?.refused).toBe(
      "turned_away"
    );
    expect(away.asked).toHaveLength(1);
  });

  it("goes on past a page that is simply missing, which is no refusal", async () => {
    const { deps, asked } = store(
      1,
      new PortError("page_read.status", "The page answered 404.")
    );
    const result = await checkFinePrint(input, deps);
    expect(asked).toHaveLength(3);
    expect(result?.refused).toBeUndefined();
  });

  it("says nothing of a stopped check for a store already named as not read", async () => {
    const { deps } = store(1, new RateLimitedError("site", "429"));
    const result = await checkFinePrint(input, deps);
    expect(
      finePrintLines(
        copy,
        result ? [result] : [],
        fill,
        new Set(["cots.example"])
      )
    ).toEqual([]);
  });
});

describe("whose limit it was (SH2)", () => {
  it("names the site's 429 and a refusal, and leaves our own pacing unsaid", () => {
    expect(storeRefusalOf(new RateLimitedError("site", "429"))).toBe(
      "rate_limited"
    );
    expect(storeRefusalOf(new RateLimitedError("us", "paced"))).toBeUndefined();
    expect(
      storeRefusalOf(new PortError("page_read.rate_limited", "older reader"))
    ).toBe("rate_limited");
    expect(storeRefusalOf(new PortError(pageReadTurnedAway, "403"))).toBe(
      "turned_away"
    );
    expect(storeRefusalOf(new Error("boom"))).toBeUndefined();
  });

  it("reads Retry-After in seconds or as a date", () => {
    expect(retryAfterMsOf("120", 0)).toBe(120_000);
    expect(retryAfterMsOf("Thu, 01 Jan 1970 00:10:00 GMT", 0)).toBe(600_000);
    expect(retryAfterMsOf(null, 0)).toBeUndefined();
    expect(retryAfterMsOf("soon", 0)).toBeUndefined();
  });
});

function refused(url: string, why: "rate_limited" | "turned_away" | "check") {
  const record = refusalRecord(url, why);
  if (!record) throw new Error("no record");
  return {
    id: `r-${url}`,
    kind: "refused" as const,
    source: "web_fetch",
    ...record,
  } satisfies EvidenceItem;
}

describe("a store a job could not read is said with its link (SH4)", () => {
  it("keeps the page's address without its query, and never one with a stand-in", () => {
    expect(
      storeLinkOf("https://www.toys.example/cots/hamilton?sid=abc&q=cot#top")
    ).toBe("https://www.toys.example/cots/hamilton");
    expect(storeLinkOf("ftp://toys.example/x")).toBeUndefined();
  });

  it("names each store once, leaves out one it read after all, and says at most two", () => {
    const evidence: EvidenceItem[] = [
      refused("https://www.toys.example/cots/a?x=1", "rate_limited"),
      refused("https://toys.example/cots/b", "rate_limited"),
      refused("https://cribs.example/c", "turned_away"),
      refused("https://later.example/d", "rate_limited"),
      {
        id: "page",
        kind: "page",
        source: "web_fetch",
        url: "https://later.example/d",
        text: "Cot ₹9,999",
      },
      refused("https://fourth.example/e", "turned_away"),
    ];
    const stores = refusedStoresOf(evidence);
    expect(stores.map(({ site }) => site)).toEqual([
      "toys.example",
      "cribs.example",
      "fourth.example",
    ]);
    expect(
      refusedStoreLines(
        {
          storeRateLimited: "{{store}} asked us to slow down: {{link}}",
          storeTurnedAway: "{{store}} turned my reader away: {{link}}",
          storeCheck: "{{store}} wants a check: {{link}}",
        },
        stores,
        fill
      )
    ).toEqual([
      "toys.example asked us to slow down: https://www.toys.example/cots/a",
      "cribs.example turned my reader away: https://cribs.example/c",
    ]);
  });
});

describe("the reader's refusals and the browser's share one kind, and each is said once (SH4, MS10)", () => {
  it("keeps each to its own words", () => {
    const evidence: EvidenceItem[] = [
      refused("https://www.toys.example/cots/a", "rate_limited"),
      {
        id: "refused-www.cribs.example",
        kind: "refused",
        source: "browser_refused",
        url: "https://www.cribs.example/",
        text: "www.cribs.example",
      },
    ];
    // The browser's line names only the site the browser could not get into.
    expect(refusedSites(evidence)).toEqual([
      { site: "www.cribs.example", url: "https://www.cribs.example/" },
    ]);
    // And the reader's names only the store the reader was refused by.
    expect(refusedStoresOf(evidence).map(({ site }) => site)).toEqual([
      "toys.example",
    ]);
  });
});

/** A made-up store whose returns policy disagrees with its product page. */
const conflictOn = (
  site: string,
  topic: "returns" | "shipping" = "returns"
) => ({
  site,
  page: "product" as const,
  page_url: `https://${site}/cot`,
  read: [],
  unread: [],
  flags: [
    {
      topic,
      verdict: "conflict" as const,
      by: "code" as const,
      page_says: "30-day returns",
      policy_says: "7-day returns",
      policy: "refund policy",
      policy_url: `https://${site}/policies/refund-policy`,
    },
  ],
  consistent: [],
  shipping: "unbacked" as const,
});

describe("a conflict line names its store (FP7)", () => {
  const named = {
    finePrintConflict:
      "Heads up: {{merchant}}'s {{policy}} says {{policySays}}, but its {{where}} says {{pageSays}}.",
    finePrintShipping: "{{merchant}} shipping",
    finePrintUnverified: "unverified {{what}} at {{merchant}}",
    finePrintRefused: "couldn't check {{merchant}}",
    ...notices,
  };

  it("says the same heads-up from two stores apart, each once, and never a third line", () => {
    expect(
      finePrintLines(
        named,
        [
          conflictOn("babies.example"),
          conflictOn("babies.example"),
          conflictOn("cribs.example"),
          conflictOn("cots.example"),
        ],
        fill
      )
    ).toEqual([
      "Heads up: babies.example's refund policy says 7-day returns, but its product page says 30-day returns.",
      "Heads up: cribs.example's refund policy says 7-day returns, but its product page says 30-day returns.",
    ]);
  });

  it("names every store it could not confirm, and the model is told the store too", () => {
    const unverified = (site: string) => {
      const [flag] = conflictOn(site).flags;
      if (!flag) throw new Error("no flag");
      return {
        ...conflictOn(site),
        flags: [
          Object.assign({}, flag, {
            verdict: "unverified" as const,
            by: "unanswered" as const,
          }),
        ],
      };
    };
    expect(
      finePrintLines(
        named,
        [unverified("babies.example"), unverified("cribs.example")],
        fill
      )
    ).toEqual(["unverified returns terms at babies.example and cribs.example"]);
    expect(finePrintNote(conflictOn("babies.example")).conflicts).toEqual([
      "babies.example's refund policy says 7-day returns, but this product page says 30-day returns",
    ]);
  });
});

describe("a store we could not read is said in the person's words, never ours (PW3)", () => {
  const taskWords = taskCopySchema.parse({});
  const lines = (evidence: EvidenceItem[]) =>
    refusedStoreLines(taskWords, refusedStoresOf(evidence), fill);

  it.each([
    [
      "a booking site that turned the reader away",
      "https://www.ixigo.com/trains/goa",
      "turned_away",
      "ixigo.com",
    ],
    [
      "a city guide that did",
      "https://lbb.in/goa/cafes",
      "turned_away",
      "lbb.in",
    ],
    [
      "a store that asked to slow down",
      "https://www.toys.example/cots/a",
      "rate_limited",
      "toys.example",
    ],
  ] as const)("%s", (_case, url, why, site) => {
    const [line = ""] = lines([refused(url, why)]);
    // The founder read "ixigo.com turned my reader away, so it isn't on the card": how we read a
    // site, and a card on a research answer that had none, are nothing a person needs.
    expect(line).not.toMatch(/reader|card|slow down|\bus\b/u);
    expect(line).toContain(site);
    expect(line).toMatch(/, so it isn't in this: https:\/\//u);
    // No longer than before, so a shopping answer's notes still fit their bubble (FRS1).
    expect(line.split(" ").length).toBeLessThanOrEqual(12);
  });
});

describe("every store they named is said, and a check is theirs to pass (SXSY3-1, SXSY3-4)", () => {
  const taskWords = taskCopySchema.parse({});

  it("never cuts a store they named, where two were all any answer said", () => {
    const evidence: EvidenceItem[] = [
      refused("https://www.toys.example/a", "turned_away"),
      refused(
        "https://www.flipkart.com/sony-wh-1000xm5/p/itm9",
        "rate_limited"
      ),
      refused("https://cots.example/b", "turned_away"),
      refused("https://www.croma.com/sony-wh-1000xm5/p/262565", "turned_away"),
      refused("https://www.amazon.in/dp/B09XS7JWHH", "check"),
    ];
    const stores = refusedStoresOf(evidence);
    // Before: the first two of the job's refusals, whoever named them, and Croma and Amazon unsaid.
    const named = new Set(["amazon.in", "flipkart.com", "croma.com"]);
    const lines = refusedStoreLines(taskWords, stores, fill, named);
    expect(lines).toEqual([
      "flipkart.com was too busy to open, so it isn't in this: https://www.flipkart.com/sony-wh-1000xm5/p/itm9",
      "I couldn't get into croma.com, so it isn't in this: https://www.croma.com/sony-wh-1000xm5/p/262565",
      "amazon.in wants a check only you can pass: https://www.amazon.in/dp/B09XS7JWHH",
      // And two they did not name, at most, as before.
      "I couldn't get into toys.example, so it isn't in this: https://www.toys.example/a",
      "I couldn't get into cots.example, so it isn't in this: https://cots.example/b",
    ]);
    // A check said as theirs to open, never as something we passed or will.
    expect(lines[2]).not.toMatch(/solv|pass(?:ed|ing) it|we |I'll/u);
  });
});
