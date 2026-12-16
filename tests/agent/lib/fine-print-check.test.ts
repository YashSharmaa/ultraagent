/**
 * The fine-print check as the agent runs it (decisions FP1 and FP5): through the turn's gated
 * stack, with each policy page and the check itself kept as evidence for the judge, the model
 * handed a note it must follow, and a checkout's links read from the store's front page, never
 * the checkout's own session. Made-up store, fake stack.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkStorePage } from "@agent/lib/commerce/fine-print/check";
import { finePrintSchema } from "@core/commerce/fine-print";
import { toolContextFor } from "@tests/helpers/tool-context";

// The real registry on its deployed seeds, as a server with no rows reads it: a turn's questions
// are worded as production words them (decision PRG80).
vi.mock("@agent/lib/registry/turn", async () => {
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    turnPrompts: (turn: {
      readonly turnKey?: string | undefined;
      readonly market: string;
      readonly population?: string | undefined;
    }) =>
      seedRegistry.forTurn(turn.turnKey, {
        market: turn.market,
        population: turn.population,
      }),
  };
});

const store = "https://chai.example";
interface FakePage {
  readonly text: string;
  readonly links?: readonly { readonly href: string; readonly text: string }[];
}

const pages = new Map<string, FakePage>([
  [
    `${store}/`,
    {
      text: "Chai House",
      links: [
        { href: `${store}/policies/shipping-policy`, text: "Shipping policy" },
      ],
    },
  ],
  [
    `${store}/policies/shipping-policy`,
    { text: "We offer free shipping on all prepaid orders across India." },
  ],
]);

const seen = vi.hoisted(() => ({
  reads: new Array<string>(),
  evidence: new Array<{
    readonly kind: string;
    readonly source: string;
    readonly text: string;
  }>(),
  decided: 0,
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/messaging/taint", () => ({
  notePageRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (
    _context: { readonly session: object },
    item: {
      readonly kind: string;
      readonly source: string;
      readonly text: string;
      readonly id?: string;
    }
  ) => {
    seen.evidence.push(item);
    return Promise.resolve(item.id ?? "e1");
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      routing: { market: "in" },
      stack: {
        pageRead: {
          read: ({ url }: { readonly url: string }) => {
            seen.reads.push(url);
            const page = pages.get(url);
            if (!page) return Promise.reject(new Error("not found"));
            return Promise.resolve({
              url,
              text: page.text,
              mediaType: "text/html",
              complete: true,
              links: page.links,
            });
          },
        },
        llm: {
          decide: () => {
            seen.decided += 1;
            return Promise.resolve({ answers: [], usage: {} });
          },
        },
      },
      ctl: (signal?: AbortSignal) => ({
        market: "in",
        signal: signal ?? new AbortController().signal,
      }),
    }),
}));

beforeEach(() => {
  seen.reads.length = 0;
  seen.evidence.length = 0;
  seen.decided = 0;
});

describe("the fine-print check, as the agent runs it", () => {
  it("reads a checkout's links off the store's front page, and keeps the check as evidence", async () => {
    const run = await checkStorePage(toolContextFor(), {
      url: `${store}/checkouts/cn/abc?step=payment`,
      text: "Order summary\nSubtotal ₹349\nShipping Calculated at next step\nFree shipping on orders above ₹499",
    });
    // Never the checkout's own address, which is a session of its own.
    expect(seen.reads).toEqual([
      `${store}/`,
      `${store}/policies/shipping-policy`,
    ]);
    expect(run?.result.flags).toEqual([
      expect.objectContaining({ topic: "shipping", verdict: "conflict" }),
    ]);
    expect(run?.note).toMatchObject({
      checked: ["shipping policy"],
      delivered_total: "not confirmed",
    });
    expect(run?.note.pages.map(({ name }) => name)).toEqual([
      "shipping policy",
    ]);
    expect(run?.note.pages[0]?.evidence_id).toMatch(/^e[0-9a-z]+$/u);
    // The line names the store (FP7), where it said "the store's" before wave 5.
    expect(run?.note.conflicts[0]).toBe(
      "chai.example's shipping policy says free shipping on prepaid orders, but this checkout page says free shipping only above ₹499"
    );
    expect(run?.note.instruction).toContain("Never state a delivered total");
    const kept = seen.evidence.find(({ kind }) => kind === "fine_print");
    expect(finePrintSchema.parse(JSON.parse(kept?.text ?? "{}")).site).toBe(
      "chai.example"
    );
    expect(seen.evidence.filter(({ kind }) => kind === "page")).toHaveLength(1);
    // "Calculated at next step" against free prepaid shipping is not code's to settle: one call.
    expect(seen.decided).toBe(1);
  });

  it("does nothing for a page nobody could buy from, or one that links no policy", async () => {
    await expect(
      checkStorePage(toolContextFor(), {
        url: `${store}/pages/about`,
        text: "Our story",
      })
    ).resolves.toBeUndefined();
    await expect(
      checkStorePage(toolContextFor(), {
        url: `${store}/products/masala`,
        text: "Masala chai ₹349 Add to cart",
        links: [],
      })
    ).resolves.toBeUndefined();
    expect(seen.reads).toEqual([]);
    expect(seen.evidence).toEqual([]);
  });
});
