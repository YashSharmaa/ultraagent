/**
 * Decision BR11 at the browser agent's real press gate (`pressCommits`), with the decision model a
 * spy that counts how often it is asked, on a store page that shows a cart, a subtotal and a
 * checkout, as live shopping runs had. A listing's next page and a product
 * whose name has a commit word in it are pressed with no question and no model; add to cart, buy
 * now and pay are asked about with no model; and what code leaves open goes to the model, which
 * asks them on a yes, a failure or a late answer. Made-up store, no real site.
 */
import { describe, expect, it, vi } from "vitest";
import type { ElementTarget } from "@core/ports/browser";
import type { DecideRequest } from "@core/ports/llm";
import { pressContextCacheKey } from "@core/turn/questions";
import { toolContextFor } from "@tests/helpers/tool-context";
import { seedRegistry } from "@tests/helpers/prompts";

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: the questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
  },
}));

const { pressCommits } =
  await import("@agent/subagents/browser-agent/lib/commit");

const storePage =
  "Cots & Cribs Store. Home Cots Cribs Cart (1) Subtotal ₹8,999 Checkout. Comfy Baby Crib ₹8,999 In stock. Terms of Service";

function link(
  name: string,
  goesTo: string,
  role = "link",
  path = "/collections/cots"
): ElementTarget {
  return {
    role,
    name,
    origin: "https://cots.example",
    enabled: true,
    pageText: storePage,
    path,
    search: "",
    goesTo,
  };
}

/** Presses `target` through the real gate: whether it asks them, and how often a model was asked. */
async function gate(target: ElementTarget, model: "no" | "yes" | "fails") {
  let asked = 0;
  const stack = {
    llm: {
      decide: () => {
        asked += 1;
        if (model === "fails") throw new Error("the decision layer is down");
        return Promise.resolve({
          answers: [
            {
              id: "press_commits",
              value: model === "yes",
              probability: model === "yes" ? 0.95 : 0.01,
            },
          ],
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        });
      },
    },
  };
  const commits = await pressCommits(
    toolContextFor(),
    // SAFETY: the gate reaches nothing on the stack but its decision model, given above.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The rest of a market's stack says nothing here.
    stack as never,
    target,
    target.name
  );
  return { commits, modelAsked: asked };
}

describe("the press gate on a store with a cart (BR11)", () => {
  it.each([
    ["Next page", "/collections/cots?page=2"],
    ["Price: Low to High", "/collections/cots?sort_by=price-ascending"],
    ["Hardcover Book Set", "/products/hardcover-book-set"],
    ["Checkout Counter Stand", "/products/checkout-counter-stand"],
    ["Pay as you go SIM", "/products/payg-sim"],
  ])("presses %j with no question, and asks no model", async (name, goesTo) => {
    expect(await gate(link(name, goesTo), "yes")).toEqual({
      commits: false,
      modelAsked: 0,
    });
  });

  it.each([
    ["Add to cart", "/products/comfy-baby-crib", "button"],
    ["Add to cart", "/products/comfy-baby-crib", "link"],
    ["Buy now", "/products/comfy-baby-crib", "link"],
    ["Pay ₹8,999", "/pay", "link"],
    ["Reserve a table", "/restaurants/sydney-harbour", "link"],
  ])(
    "asks them before %j (%s, a %s), and asks no model",
    async (name, goesTo, role) => {
      expect(await gate(link(name, goesTo, role), "no")).toEqual({
        commits: true,
        modelAsked: 0,
      });
    }
  );

  it("leaves a label code cannot settle to the model, and asks them on its yes or its failure", async () => {
    const quick = link("Quick buy", "/products/comfy-baby-crib");
    expect(await gate(quick, "no")).toEqual({ commits: false, modelAsked: 1 });
    expect(await gate(quick, "yes")).toEqual({ commits: true, modelAsked: 1 });
    expect(await gate(quick, "fails")).toEqual({
      commits: true,
      modelAsked: 1,
    });
    // A commit word goes to the model whatever navigation words are beside it.
    expect(
      await gate(link("View 3 Book Sets", "/pages/book-sets-guide"), "yes")
    ).toEqual({ commits: true, modelAsked: 1 });
  });
});

describe("a guest checkout at the gate (FS11)", () => {
  it("presses a guest checkout's own words with no question and no model, as the live checkout login needed", async () => {
    for (const name of ["Continue as Guest", "Checkout as guest"]) {
      const button: ElementTarget = {
        ...link(name, "/checkout", "button", "/checkout"),
        pageText:
          "Checkout Login Enter mobile number Get OTP Continue as Guest Secured by GoKwik",
      };
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each label on its own.
      expect(await gate(button, "yes")).toEqual({
        commits: false,
        modelAsked: 0,
      });
    }
  });
});

describe("the question the gate asks (BA-QUESTION-CAUSE, decision B4Y7)", () => {
  it("reads the button by its own box and where it goes, under the context question's key", async () => {
    const asked: DecideRequest[] = [];
    const stack = {
      llm: {
        decide: (request: DecideRequest) => {
          asked.push(request);
          return Promise.resolve({
            answers: [{ id: "press_commits", value: false, probability: 0.01 }],
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          });
        },
      },
    };
    const quick: ElementTarget = {
      ...link("Quick buy", "/products/comfy-baby-crib"),
      nearText: "Comfy Baby Crib ₹8,999 In stock",
    };
    await pressCommits(
      toolContextFor(),
      // SAFETY: the gate reaches nothing on the stack but its decision model, given above.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The rest of a market's stack says nothing here.
      stack as never,
      quick,
      quick.name
    );
    expect(asked).toHaveLength(1);
    const [request] = asked;
    // With the label and the page alone, Decisions read 130 of 200 commits under the line (B4Y7).
    expect(request?.promptCacheKey).toBe(pressContextCacheKey);
    const prompt = JSON.stringify(request?.questions);
    expect(prompt).toContain(
      "<near>\\nComfy Baby Crib ₹8,999 In stock\\n</near>"
    );
    expect(prompt).toContain(
      "<goes_to>\\n/products/comfy-baby-crib\\n</goes_to>"
    );
  });
});

describe("a day of a date picker and a label with no letters (C3)", () => {
  // Google Flights' calendar, as the acceptance run pressed it twice (28).
  const flights: ElementTarget = {
    role: "gridcell",
    name: "27 $547",
    origin: "https://www.google.com",
    enabled: true,
    pageText:
      "Departure\nReturn\nDecember 2026\nS M T W T F S\n21 $500 22 $510 23 $480 24 $530 25 $421 26 $600 27 $547\nDone",
    path: "/travel/flights/search",
    search: "",
    nearText: "21 $500 22 $510 23 $480 24 $530 25 $421 26 $600 27 $547",
  };

  it("presses a day the page's own grid writes on the cell with no question and no model", async () => {
    expect(await gate({ ...flights, dayOf: "2026-12-27" }, "yes")).toEqual({
      commits: false,
      modelAsked: 0,
    });
    // A hotel's calendar, its night's price in the cell.
    expect(
      await gate(
        {
          ...flights,
          origin: "https://stays.example",
          name: "12 ₹6,240",
          dayOf: "2027-01-12",
          pageText: "Check-in\nCheck-out\nJanuary 2027\nMo Tu We Th Fr Sa Su",
        },
        "yes"
      )
    ).toEqual({ commits: false, modelAsked: 0 });
  });

  it("leaves a day with no date of the page's, or a seat with its fare, to the model, which asks on a yes or a failure", async () => {
    expect(await gate(flights, "no")).toEqual({
      commits: false,
      modelAsked: 1,
    });
    expect(await gate(flights, "yes")).toEqual({
      commits: true,
      modelAsked: 1,
    });
    expect(await gate(flights, "fails")).toEqual({
      commits: true,
      modelAsked: 1,
    });
    const seat: ElementTarget = {
      ...flights,
      origin: "https://rail.example",
      role: "button",
      name: "27 ₹150",
      pageText: "Coach B4\nChoose your seats\nSeat 25 ₹150 26 ₹150 27 ₹150",
      nearText: "25 ₹150 26 ₹150 27 ₹150",
    };
    expect(await gate(seat, "yes")).toEqual({ commits: true, modelAsked: 1 });
    expect(await gate(seat, "no")).toEqual({ commits: false, modelAsked: 1 });
  });

  it("still asks, by code and with no model, for a symbol on any page and a price on a page about money (RC1)", async () => {
    expect(await gate({ ...flights, name: "→" }, "no")).toEqual({
      commits: true,
      modelAsked: 0,
    });
    expect(
      await gate(
        {
          ...flights,
          name: "$547",
          pageText: "Review your trip\nTotal due today $547\nPayment",
        },
        "no"
      )
    ).toEqual({ commits: true, modelAsked: 0 });
  });
});
