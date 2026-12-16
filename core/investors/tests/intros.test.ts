import { describe, expect, it } from "vitest";
import {
  evidenceSaid,
  makeIntroPlan,
  rankIntros,
  signatureNames,
  sourcesSaid,
} from "../intros";
import { validateChainPlan } from "../../errands/plan";

const now = Date.parse("2026-11-10T03:00:00Z");
const day = 86_400_000;

describe("who can intro them", () => {
  it("ranks mail they answered over a contact over a LinkedIn notice, and joins one person's evidence", () => {
    const ranked = rankIntros(
      [
        {
          source: "contacts",
          name: "Priya Iyer",
          email: "priya@stripe.example",
          at: undefined,
          tie: "address",
        },
        {
          source: "mail",
          name: "Raj Mehta",
          email: "raj@mehta.example",
          at: now - 21 * day,
          twoWay: true,
          tie: "signature",
        },
        {
          source: "linkedin",
          name: "Ana Gomez",
          email: undefined,
          at: now - 3 * day,
          tie: "headline",
        },
        {
          source: "crm",
          name: "Priya Iyer",
          email: "priya@stripe.example",
          at: now - 200 * day,
          tie: "record",
        },
      ],
      now
    );
    expect(ranked.map((one) => one.name)).toEqual([
      "Raj Mehta",
      "Priya Iyer",
      "Ana Gomez",
    ]);
    expect(ranked[1]?.evidence.map((one) => one.source)).toEqual([
      "crm",
      "contacts",
    ]);
    expect(
      evidenceSaid(
        ranked[0]?.evidence[0] ?? {
          source: "mail",
          name: "",
          email: undefined,
          at: undefined,
          tie: "signature",
        },
        "Stripe",
        now
      )
    ).toBe(
      "you've emailed each other (3 weeks ago), and their signature says Stripe"
    );
    expect(sourcesSaid(ranked)).toEqual([
      "your mail",
      "your CRM",
      "your contacts",
      "LinkedIn's notification emails",
    ]);
  });

  // ON-RECOGNITION (ontology I5(c), decision FC10): a name joins evidence to a person only when
  // the evidence has no address of its own and exactly one person held has that name. Before, any
  // new key joined a held person by name, so these two were one candidate with a warmth they did
  // not earn: the stronger weight, plus one for a "second source".
  it("keeps two people who share a name and not an address as two", () => {
    const rahuls = [
      {
        source: "mail" as const,
        name: "Rahul Sharma",
        email: "rahul@acme.example",
        at: now - 10 * day,
        twoWay: true,
        tie: "address" as const,
      },
      {
        source: "crm" as const,
        name: "Rahul Sharma",
        email: "rahul.sharma@othercorp.example",
        at: now - 400 * day,
        tie: "record" as const,
      },
    ];
    for (const evidence of [rahuls, rahuls.toReversed()]) {
      const ranked = rankIntros(evidence, now);
      expect(ranked).toHaveLength(2);
      expect(
        ranked
          .map((one) => one.email ?? "")
          .toSorted((left, right) => left.localeCompare(right))
      ).toEqual(["rahul.sharma@othercorp.example", "rahul@acme.example"]);
      expect(ranked.every((one) => one.evidence.length === 1)).toBe(true);
    }
    // A LinkedIn headline with no address joins neither of two people with its name.
    const headline = {
      source: "linkedin" as const,
      name: "Rahul Sharma",
      email: undefined,
      at: now - day,
      tie: "headline" as const,
    };
    expect(rankIntros([...rahuls, headline], now)).toHaveLength(3);
    // With one person of that name it joins them, whatever order the sources came in.
    for (const evidence of [
      [rahuls[0], headline],
      [headline, rahuls[0]],
    ]) {
      const ranked = rankIntros(
        evidence.flatMap((one) => (one ? [one] : [])),
        now
      );
      expect(ranked).toHaveLength(1);
      expect(ranked[0]?.evidence).toHaveLength(2);
    }
  });

  it("reads a signature that names the company, and not a quoted line or a word inside another", () => {
    expect(
      signatureNames("Thanks!\n\nRaj Mehta\nPartnerships | Stripe", "Stripe")
    ).toBe(true);
    expect(signatureNames("Thanks\n> Stripe said so\nRaj", "Stripe")).toBe(
      false
    );
    expect(signatureNames("Thanks\nRaj, Striped Bass Co", "Stripe")).toBe(
      false
    );
  });
});

describe("the double opt-in", () => {
  it("is a chain 8A's conductor takes: both asked first, both replies watched, then the intro drafted", () => {
    const plan = makeIntroPlan({
      words: {
        label: "Intro Priya to Raj",
        askLeft: "Ask Priya first",
        askRight: "Ask Raj first",
        leftYes: "Priya's yes",
        rightYes: "Raj's yes",
        make: "the intro of Priya and Raj",
        brief:
          "Introduce Priya and Raj to each other in one short email, only if both replied that they would like it; if either did not, draft nothing and say so.",
      },
      left: { email: "priya@studio.example" },
      right: { email: "raj@mehta.example" },
      askLeft: {
        subject: "Intro to Raj?",
        body: "Hi Priya, would you like an intro to Raj?",
      },
      askRight: {
        subject: "Intro to Priya?",
        body: "Hi Raj, would you like an intro to Priya?",
      },
    });
    const decided = validateChainPlan(plan, { now, status: "internal" });
    expect(decided.ok).toBe(true);
    expect(plan.steps.map((step) => step.kind)).toEqual([
      "act",
      "act",
      "watch",
      "watch",
      "make",
    ]);
  });
});
