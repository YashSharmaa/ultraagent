import { describe, expect, it } from "vitest";
import { checkedNumbers, updatesOf, updatesSheet } from "../portfolio";
import { lpNoteSpec } from "../lp-note";

const mail = `Hi all, our October update.
Revenue: $120k MRR this month.
Burn was $80k, and we have 5 months of runway at this rate.
The team is now 14 people.`;

describe("an update's numbers", () => {
  it("stand only where the mail says them in words that name them, and are never worked out", () => {
    const numbers = checkedNumbers(mail, {
      currency: "usd",
      revenue: { value: 120_000, quote: "Revenue: $120k MRR" },
      burn: { value: 80_000, quote: "Burn was $80k" },
      runwayMonths: { value: 5, quote: "5 months of runway" },
      headcount: { value: 14, quote: "now 14 people" },
    });
    expect(numbers).toEqual({
      currency: "USD",
      revenue: 120_000,
      burn: 80_000,
      runwayMonths: 5,
      headcount: 14,
      dropped: 0,
    });
    const guessed = checkedNumbers(mail, {
      currency: null,
      revenue: null,
      burn: { value: 80_000, quote: "Burn was $80k" },
      runwayMonths: { value: 7, quote: "Burn was $80k" },
      headcount: { value: 15, quote: "now 14 people" },
    });
    expect(guessed.runwayMonths).toBeUndefined();
    expect(guessed.headcount).toBeUndefined();
    expect(guessed.dropped).toBe(2);
  });
});

describe("an update's numbers, read as written (finding 110, A2B12)", () => {
  const words = `Revenue hit $12k MRR. We have a runway of 15 months. ARR is ₹1,20,00,000.
Burn is 2.5M a quarter. Team of 9.`;
  const none = {
    revenue: null,
    burn: null,
    runwayMonths: null,
    headcount: null,
  } as const;

  it("stands only as the number the quote writes, its multiplier and grouping read", () => {
    const misread = checkedNumbers(words, {
      ...none,
      currency: null,
      revenue: { value: 12_000_000, quote: "Revenue hit $12k MRR" },
      runwayMonths: { value: 5, quote: "a runway of 15 months" },
    });
    expect(misread.revenue, "$12k is not twelve million").toBeUndefined();
    expect(misread.runwayMonths, "15 months is not 5").toBeUndefined();
    expect(misread.dropped).toBe(2);
    const read = checkedNumbers(words, {
      ...none,
      currency: "USD",
      revenue: { value: 12_000, quote: "Revenue hit $12k MRR" },
      burn: { value: 2_500_000, quote: "Burn is 2.5M a quarter" },
      runwayMonths: { value: 15, quote: "a runway of 15 months" },
      headcount: { value: 9, quote: "Team of 9" },
    });
    expect(read).toMatchObject({
      revenue: 12_000,
      burn: 2_500_000,
      runwayMonths: 15,
      headcount: 9,
      dropped: 0,
    });
    const indian = checkedNumbers(words, {
      ...none,
      currency: "INR",
      revenue: { value: 12_000_000, quote: "ARR is ₹1,20,00,000" },
    });
    expect(indian.revenue).toBe(12_000_000);
  });

  it("keeps a currency only where a kept quote shows it", () => {
    const unquoted = checkedNumbers(words, {
      ...none,
      currency: "INR",
      burn: { value: 2_500_000, quote: "Burn is 2.5M a quarter" },
    });
    expect(unquoted.currency, "nothing kept says rupees").toBeUndefined();
    const dollars = checkedNumbers(words, {
      ...none,
      currency: "USD",
      revenue: { value: 12_000, quote: "Revenue hit $12k MRR" },
    });
    expect(dollars.currency).toBe("USD");
  });

  it("names no currency in the LP note where the update showed none", () => {
    const spec = lpNoteSpec({
      quarter: "Q3 2026",
      fund: undefined,
      companies: [
        {
          company: "Initech",
          numbers: {
            currency: undefined,
            revenue: 50_000,
            burn: undefined,
            runwayMonths: undefined,
            headcount: undefined,
            dropped: 0,
          },
          source: "Initech's update",
        },
      ],
      moves: [],
      news: [],
      madeFor: undefined,
    });
    const text = JSON.stringify(spec.blocks);
    expect(text).toContain("revenue of 50k");
    expect(text).not.toContain("$50k");
  });
});

describe("who sent", () => {
  it("matches an update by its sender's domain and its words, and lists who sent first", () => {
    const companies = [
      { name: "Acme", domain: "acme.example" },
      { name: "Globex", domain: "globex.example" },
    ];
    const found = updatesOf(
      companies,
      [
        {
          messageId: "m1",
          threadId: "t1",
          from: "Ana <ana@acme.example>",
          subject: "Acme October investor update",
          at: 10,
        },
        {
          messageId: "m2",
          threadId: "t2",
          from: "Bo <bo@globex.example>",
          subject: "Lunch?",
          at: 11,
        },
      ],
      0
    );
    expect(
      found.map((one) => [one.company.name, one.update?.messageId])
    ).toEqual([
      ["Acme", "m1"],
      ["Globex", undefined],
    ]);
  });
});

describe("the sheet and the LP note", () => {
  const numbers = {
    currency: "USD",
    revenue: 120_000,
    burn: 80_000,
    runwayMonths: 5,
    headcount: 14,
    dropped: 0,
  };
  it("flags runway under six months and leaves blank what an update did not say", () => {
    const { sheet, shortRunway } = updatesSheet({
      month: "October 2026",
      rows: [
        {
          company: "Acme",
          numbers,
          source: {
            said: "Acme October update, 2 Nov",
            link: "https://mail.google.com/mail/u/0/#all/t1",
          },
        },
        { company: "Globex", numbers: undefined, source: undefined },
      ],
    });
    expect(shortRunway).toEqual(["Acme"]);
    expect(sheet.flagged).toEqual([
      { row: 0, reason: "Runway under 6 months, as the update says" },
    ]);
    expect(sheet.rows[1]).toEqual([
      "Globex",
      null,
      null,
      null,
      null,
      null,
      "No update this month",
      null,
    ]);
  });

  it("drafts the LP note with every number footnoted to its update, and marks it a draft", () => {
    const spec = lpNoteSpec({
      quarter: "Q3 2026",
      fund: undefined,
      companies: [
        {
          company: "Acme",
          numbers,
          source: "Acme's October update, 2 Nov 2026",
        },
        { company: "Globex", numbers: undefined, source: undefined },
      ],
      moves: [
        { company: "Acme", kind: "follow-on", said: "$100k in the bridge" },
      ],
      news: [
        {
          line: "Acme opened a Sydney office",
          url: "https://news.example/acme-sydney",
        },
      ],
      madeFor: undefined,
    });
    const text = JSON.stringify(spec.blocks);
    expect(spec.title).toBe("Q3 2026 LP note (draft)");
    expect(text).toContain(
      "Acme: revenue of $120k, burn of $80k, 5 months of runway, a team of 14 [1]"
    );
    expect(text).toContain("[1] Acme's October update, 2 Nov 2026");
    expect(text).toContain("Acme opened a Sydney office [2]");
    expect(text).toContain("No update with numbers from Globex.");
  });
});
