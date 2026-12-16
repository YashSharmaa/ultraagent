/**
 * Errands with businesses, the pure half (agents round 2, s2; AGR-s2-2, AGR-s2-3):
 * no quote is shown until three were asked and two quoted, then every one side by
 * side, cheapest first within a currency, never one alone; a support errand's fallback comes next
 * only once the business asked could not help; and the status line is drawn from the record. One
 * business named several ways (its site, its `www.` name, an address there) is one, and every
 * count is by business, never by route (AGR-s2-7).
 */
import { describe, expect, it } from "vitest";
import { businessCopy } from "@config/copy";
import {
  asBusinesses,
  businessStatusLine,
  nextFallback,
  quoteVerdict,
} from "@core/agent-protocols/business";
import type { BusinessTarget } from "@core/agent-protocols/business";

const rules = { askAtLeast: 3, showAtLeast: 2 };
const target = (
  label: string,
  stage: BusinessTarget["stage"],
  amountMinor?: number
): BusinessTarget => ({
  route: "agent",
  target: label,
  label,
  stage,
  quote:
    amountMinor === undefined ? undefined : { amountMinor, currency: "INR" },
});

describe("a quote errand's verdict (rule 3)", () => {
  it("asks for more until three were sent, whatever came back", () => {
    expect(
      quoteVerdict(
        [
          target("a", "answered", 100),
          target("b", "answered", 90),
          target("c", "found"),
        ],
        rules
      )
    ).toEqual({ kind: "ask_more", asked: 2, need: 1 });
  });

  it("waits for a second quote, and says too few once everyone asked has answered", () => {
    expect(
      quoteVerdict(
        [
          target("a", "answered", 100),
          target("b", "asked"),
          target("c", "asked"),
        ],
        rules
      ).kind
    ).toBe("waiting");
    expect(
      quoteVerdict(
        [
          target("a", "answered", 100),
          target("b", "declined"),
          target("c", "declined"),
        ],
        rules
      )
    ).toEqual({ kind: "too_few", asked: 3, quoted: 1 });
  });

  it("shows every quote back, cheapest first, once two came back", () => {
    const verdict = quoteVerdict(
      [
        target("a", "answered", 500),
        target("b", "answered", 300),
        target("c", "asked"),
        target("d", "answered", 400),
      ],
      rules
    );
    expect(verdict.kind).toBe("show");
    expect(
      verdict.kind === "show" ? verdict.quotes.map((one) => one.label) : []
    ).toEqual(["b", "d", "a"]);
  });
});

describe("a quote errand's status", () => {
  it("counts each business once, its email behind its agent not one more", () => {
    expect(
      businessStatusLine(businessCopy, {
        kind: "quote",
        what: "a boiler service",
        targets: [
          target("a.example", "asked"),
          {
            route: "email",
            target: "q@a.example",
            label: "a.example",
            stage: "waiting",
          },
          target("b.example", "answered", 100),
          target("c.example", "found"),
        ],
      })
    ).toBe(
      "Quotes for a boiler service: 2 of 3 businesses asked, 1 quoted so far. You'll see at least two side by side before choosing."
    );
  });
});

const agentRoute = (host: string, label: string) => ({
  route: "agent" as const,
  target: host,
  label,
});
const emailRoute = (address: string, label = address) => ({
  route: "email" as const,
  target: address,
  label,
});

describe("one business is one, however it is named (rule 3, AGR-s2-7)", () => {
  it("joins its site, its www name, a page there and its addresses, under the first name", () => {
    expect(
      asBusinesses([
        agentRoute("acme.example", "acme.example"),
        agentRoute("acme.example", "www.acme.example"),
        agentRoute("acme.example", "https://shop.acme.example/quote"),
        emailRoute("sales@acme.example"),
        emailRoute("info@acme.example"),
        agentRoute("b.example", "b.example"),
        emailRoute("x@b.example.com.au"),
        emailRoute("y@other.com.au"),
      ])
    ).toEqual([
      agentRoute("acme.example", "acme.example"),
      emailRoute("sales@acme.example", "acme.example"),
      emailRoute("info@acme.example", "acme.example"),
      agentRoute("b.example", "b.example"),
      // A second-level country name is no one business: `com.au` names nobody.
      emailRoute("x@b.example.com.au"),
      emailRoute("y@other.com.au"),
    ]);
  });

  it("keeps two people's addresses at an open mailbox apart, and joins an agent's host once", () => {
    expect(
      asBusinesses([
        emailRoute("joe@gmail.com"),
        emailRoute("ann@gmail.com"),
        agentRoute("agents.shop.example", "shop.example"),
        agentRoute("agents.shop.example", "help@shop.example"),
      ]).map((one) => [one.target, one.label])
    ).toEqual([
      ["joe@gmail.com", "joe@gmail.com"],
      ["ann@gmail.com", "ann@gmail.com"],
      ["agents.shop.example", "shop.example"],
    ]);
  });

  it("counts by business: two routes of one quoting are one quote, never two side by side", () => {
    const one: BusinessTarget[] = [
      {
        ...agentRoute("a.example", "a.example"),
        stage: "answered",
        quote: { amountMinor: 100, currency: "INR" },
      },
      {
        ...emailRoute("q@a.example", "a.example"),
        stage: "answered",
        quote: { amountMinor: 200, currency: "INR" },
      },
      target("b.example", "declined"),
      target("c.example", "declined"),
    ];
    expect(quoteVerdict(one, rules)).toEqual({
      kind: "too_few",
      asked: 3,
      quoted: 1,
    });
    expect(
      businessStatusLine(businessCopy, {
        kind: "quote",
        what: "a boiler service",
        targets: one,
      })
    ).toContain("3 of 3 businesses asked, 1 quoted");
  });
});

describe("a support errand", () => {
  it("has its fallback next only once the business asked could not help", () => {
    const email: BusinessTarget = {
      route: "email",
      target: "help@shop.example",
      label: "help@shop.example",
      stage: "waiting",
    };
    expect(nextFallback([target("shop.example", "asked"), email])).toBe(
      undefined
    );
    expect(nextFallback([target("shop.example", "declined"), email])).toBe(
      email
    );
    expect(
      businessStatusLine(businessCopy, {
        kind: "cancel",
        what: "the gym membership",
        targets: [target("shop.example", "question"), email],
      })
    ).toBe(
      "Cancelling the gym membership: they asked for something more, which is a question for you to answer here, not a yes, through its AI agent at shop.example. If that doesn't work, email to help@shop.example is next."
    );
  });
});
