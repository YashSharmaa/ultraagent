/**
 * sb-fix-1: the third attack round on the figures door (2026-11-30, two fresh attackers), each
 * fault a case by its class. The reader classes a number a count only where no currency or time
 * sign beside it went unread; a scale is read whole or not at all; a shared mark
 * is settled only by a code attached to that figure; a rate is one token. Periods convert only
 * along exact ratios, and the working says the factor as it is worked. A product's or a ratio's
 * period is the worker's to say and must be one an operand has. The re-derivation searches the
 * request and the cited reads only, converts only to the period the claim writes, never searches a
 * figure of one significant figure, and counts no hit where a figure one unit beside the target
 * comes out too. Made-up pages and figures.
 */
import { describe, expect, it } from "vitest";
import {
  couldBeRefused,
  figuresIn,
  fraction,
  markOf,
  namesFigure,
  readFigure,
  sameValue,
  times,
  tokensOf,
} from "../amounts";
import type { Located } from "../amounts";
import { periodFactor, periods, rederive, unitOf, workOut } from "../work-out";
import type { Operand, Period, PoolFigure } from "../work-out";

function classes(text: string) {
  return tokensOf(text).map((token) =>
    token.class === "figure" || token.class === "range_end"
      ? `${token.class}:${token.figure.kind}:${token.figure.settled ?? token.figure.currency ?? ""}:${String(token.figure.value.top)}/${String(token.figure.value.bottom)}`
      : `${token.class}:${token.why}`
  );
}

function only(text: string): Located {
  const figures = figuresIn([text]);
  expect(figures).toHaveLength(1);
  const [figure] = figures;
  if (figure === undefined) throw new Error("no figure");
  return figure;
}

function operand(
  name: string,
  value: string,
  read: string,
  from: string,
  per?: Period
): Operand {
  const given = readFigure(value);
  if (given === undefined) throw new Error(`not a figure: ${value}`);
  const stated = figuresIn([read]).find((each) => namesFigure(given, each));
  if (stated === undefined) throw new Error(`not in the read: ${value}`);
  return {
    name,
    figure: stated,
    unit: unitOf(stated, from),
    from,
    per,
    mark: markOf(stated),
    shown: stated.written,
    rate: stated.rate,
  };
}

describe("a count only where nothing beside it says otherwise (F1)", () => {
  it("reads a currency mark after a figure as its currency, and a minus between a mark and it as its sign", () => {
    expect(classes("Refund of 300€")).toEqual(["figure:money:EUR:300/1"]);
    expect(classes("Refund of 300 €")).toEqual(["figure:money:EUR:300/1"]);
    expect(classes("You owe 4500 Rs")).toEqual(["figure:money:Rs:4500/1"]);
    expect(classes("costs 300 $")).toEqual(["figure:money:$:300/1"]);
    for (const text of [
      "Balance A$-300",
      "Balance A$ -300",
      "Balance AUD -300",
    ]) {
      expect(classes(text)).toEqual(["figure:money:AUD:-300/1"]);
    }
    expect(classes("Balance $-300")).toEqual(["figure:money:$:-300/1"]);
  });

  it("leaves unclassed a figure beside a sign it does not attach: a code in small letters, a per cent's or a clock's word, money's slang", () => {
    for (const text of [
      "300 aud",
      "500 rs",
      "Growth was 40 pct",
      "GDP grew 7 pc",
      "Tom can meet at 1730 hrs",
      "Tom is free at 5 o'clock",
      "300 bucks",
      "25 bps",
    ]) {
      expect(classes(text)).toEqual(["unclassed:loose_mark"]);
    }
    // Their size is kept for taking a refused figure out, never for saying one.
    const [loose] = tokensOf("At 15 aud per user");
    expect(loose?.class === "unclassed" && loose.loose).toEqual(fraction(15n));
  });

  it("reads digits grouped by dots behind a currency mark as no figure, never a version", () => {
    for (const text of [
      "Invoice total €1.234.567",
      "Rs 1.50.000",
      "€9.999.999",
    ]) {
      expect(classes(text)).toEqual(["unclassed:dot_thousands"]);
    }
    expect(classes("Version 17.2.1")).toEqual(["not_figure:version"]);
  });
});

describe("a scale is read whole or not at all (F6)", () => {
  it("multiplies scales after one another, and reads 'hundred'", () => {
    for (const [text, value] of [
      ["₹1.87 lakh crore", 1_870_000_000_000n],
      ["₹5 thousand crore", 50_000_000_000n],
      ["$3 hundred thousand", 300_000n],
      ["A$2 hundred", 200n],
    ] as const) {
      expect(only(text).value).toEqual(fraction(value));
    }
  });

  it("reads no figure where a word beside it may be a scale of a size it cannot be sure of", () => {
    for (const text of [
      "INR 5,000.00 CR",
      "Balance Rs 12,345.67 Cr",
      "A$15 CR",
      "Rs. 2 cr",
      "15 mm gap",
      "$2.5 M",
      "US$3 B",
      "A$2 K",
      "₹25 L CTC",
      "₹2 lakh L",
    ]) {
      expect(classes(text)).toEqual(["unclassed:unsure_scale"]);
    }
  });

  it("reads no figure from digits grouped by an apostrophe or an underscore", () => {
    expect(classes("CHF 1'234.50")).toEqual(["unclassed:group_mark"]);
    expect(classes("1_000 users")).toEqual(["unclassed:group_mark"]);
  });
});

describe("a shared mark is settled only by a code attached to that figure (F7)", () => {
  it("never settles a $ by a code another figure or thing in its sentence carries", () => {
    expect(
      classes("Pricing is $20 in the US store, while AUD buyers pay $31.")
    ).toEqual(["figure:money:$:20/1", "figure:money:$:31/1"]);
    expect(classes("Pro is $20 a month. Prices in AUD.")).toEqual([
      "figure:money:$:20/1",
    ]);
    expect(classes("Prices in AUD: Pro is $20 a month.")).toEqual([
      "figure:money:$:20/1",
    ]);
  });

  it("settles it by a code written right after or right before it", () => {
    for (const text of ["$20 AUD", "$20 (AUD)", "AUD $20"]) {
      expect(classes(text)).toEqual(["figure:money:AUD:20/1"]);
    }
  });
});

describe("a rate is one token, and only it divides two currencies (F10)", () => {
  it("marks the two sides of a rate stated as one, and nothing else", () => {
    const [usd, aud] = figuresIn(["Today US$1 = A$1.52."]);
    expect(usd?.rate).toBeDefined();
    expect(usd?.rate).toBe(aud?.rate);
    expect(
      figuresIn(["Pro is A$15, or US$10 in the US store."]).every(
        ({ rate }) => rate === undefined
      )
    ).toBe(true);
  });

  it("refuses two prices one page merely writes as a rate, and divides a stated one", () => {
    const page = "Pro is A$15, or US$10 in the US store.";
    expect(
      workOut({
        operation: "ratio",
        operands: [
          operand("a", "A$15", page, "p1"),
          operand("b", "US$10", page, "p1"),
        ],
      })
      // Kept with its value, units set aside, so a claim stating it is taken out (sb-fix-2).
    ).toEqual({
      worked: false,
      why: "rate_not_one_read",
      blind: {
        kind: "money",
        value: fraction(3n, 2n),
        currency: "AUD",
        decimals: 2,
      },
    });
    const stated = "Today 1 USD = 1.52 AUD.";
    expect(
      workOut({
        operation: "ratio",
        operands: [
          operand("u", "1 USD", stated, "fx"),
          operand("a", "1.52 AUD", stated, "fx"),
        ],
      })
    ).toMatchObject({ worked: true, written: "0.6579 USD per AUD" });
  });
});

describe("periods convert only along exact ratios, said as worked (F4)", () => {
  const price = (per: Period) => operand("p", "A$700", "A$700", "e1", per);

  it("converts within an hour, a day and a week, or within a month, a quarter and a year, and refuses across", () => {
    expect(
      workOut({ operation: "convert", operands: [price("week")], to: "day" })
    ).toMatchObject({
      worked: true,
      written: "A$100",
      shown: "A$700 a week ÷ 7 days a week",
    });
    expect(
      workOut({ operation: "convert", operands: [price("day")], to: "week" })
    ).toMatchObject({
      worked: true,
      written: "A$4,900",
      shown: "A$700 a day × 7 days a week",
    });
    expect(
      workOut({
        operation: "convert",
        operands: [price("quarter")],
        to: "month",
      })
    ).toMatchObject({
      worked: true,
      shown: "A$700 a quarter ÷ 3 months a quarter",
    });
    for (const [from, to] of [
      ["week", "month"],
      ["week", "year"],
      ["day", "year"],
      ["day", "month"],
      ["hour", "year"],
      ["quarter", "day"],
    ] as const) {
      expect(
        workOut({ operation: "convert", operands: [price(from)], to })
      ).toEqual({ worked: false, why: "inexact_period" });
    }
  });

  it("writes every conversion's working so its words give its value (a property over every pair and many values)", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    let checked = 0;
    const refused: ReturnType<typeof workOut>[] = [];
    for (const from of periods) {
      for (const to of periods) {
        if (from === to) continue;
        for (let round = 0; round < 40; round += 1) {
          const cents = BigInt(Math.floor(random() * 1_000_000) + 1);
          const value = fraction(cents, 100n);
          const outcome = workOut({
            operation: "convert",
            operands: [
              {
                name: "a",
                figure: { kind: "money", value, currency: "AUD", decimals: 2 },
                unit: "AUD",
                from: "e1",
                per: from,
                mark: "A$",
                shown: "x",
              },
            ],
            to,
          });
          if (periodFactor(from, to) === undefined) {
            refused.push(outcome);
            continue;
          }
          if (!outcome.worked) throw new Error(outcome.why);
          // The working's words: "× n" or "÷ n", and nothing else.
          const said = /^x an? \w+ ([×÷]) (\d+) \w+ an? \w+$/u.exec(
            outcome.shown
          );
          expect(said).not.toBeNull();
          const n = BigInt(said?.[2] ?? "0");
          const byWords =
            said?.[1] === "×"
              ? times(value, fraction(n))
              : times(value, fraction(1n, n));
          expect(sameValue(byWords, outcome.figure.value)).toBe(true);
          checked += 1;
        }
      }
    }
    expect(checked).toBe(12 * 40);
    expect(refused).toHaveLength(18 * 40);
    expect(
      refused.every((each) => !each.worked && each.why === "inexact_period")
    ).toBe(true);
  });
});

describe("a product's or a ratio's period is the worker's to say, one an operand has (F5)", () => {
  const monthly = operand(
    "p",
    "A$12.50",
    "A$12.50 for each of 12 monthly payments",
    "p1",
    "month"
  );
  const twelve = operand(
    "n",
    "12",
    "A$12.50 for each of 12 monthly payments",
    "p1"
  );

  it("gives a product of a monthly price and a count no period unless the worker says the month", () => {
    const none = workOut({ operation: "product", operands: [monthly, twelve] });
    expect(none).toMatchObject({ worked: true, written: "A$150" });
    expect(none.worked && none.per).toBeUndefined();
    if (!none.worked) throw new Error("not worked");
    // With no period, it cannot be converted to a year twelve times over.
    expect(
      workOut({
        operation: "convert",
        operands: [
          {
            name: "k",
            figure: none.figure,
            unit: none.unit,
            from: "w1",
            per: none.per,
            shown: none.written,
          },
        ],
        to: "year",
      })
    ).toEqual({ worked: false, why: "no_period" });
    expect(
      workOut({
        operation: "product",
        operands: [monthly, twelve],
        per: "month",
      })
    ).toMatchObject({
      worked: true,
      per: "month",
      shown: "A$12.50 a month × 12",
    });
    for (const per of ["year", "week"] as const) {
      expect(
        workOut({ operation: "product", operands: [monthly, twelve], per })
      ).toEqual({ worked: false, why: "mixed_periods" });
    }
  });

  it("gives a yearly figure over a count no period unless said, and refuses a period it never had", () => {
    const yearly = operand("y", "A$1,200", "A$1,200 a year", "p2", "year");
    const count = operand("n", "12", "12 months", "p3");
    const outcome = workOut({ operation: "ratio", operands: [yearly, count] });
    expect(outcome.worked && outcome.per).toBeUndefined();
    expect(
      workOut({ operation: "ratio", operands: [yearly, count], per: "month" })
    ).toEqual({ worked: false, why: "mixed_periods" });
  });

  it("writes a result to two significant figures at least, whatever decimals is asked", () => {
    const three = operand("a", "3", "3 of 500 users", "e1");
    const many = operand("b", "500", "3 of 500 users", "e1");
    expect(
      workOut({ operation: "share", operands: [three, many], decimals: 0 })
    ).toMatchObject({ worked: true, written: "0.6%" });
    expect(
      workOut({
        operation: "ratio",
        operands: [
          operand("m", "A$149", "A$149", "e2"),
          operand("h", "100", "100 seats", "e3"),
        ],
        decimals: 0,
      })
    ).toMatchObject({ worked: true, written: "A$1.49" });
  });
});

describe("the re-derivation counts a hit only where it says something (F3)", () => {
  const page =
    "Starter A$9 a month for up to 3 users. Team A$29 a month for 10 users. Business A$79 a month, 50 users, 99.9% uptime. Save 20% yearly. Storage 100 GB.";
  const pool: PoolFigure[] = [
    ...figuresIn(["compare plans for our 12 people"]).map((figure) => ({
      figure,
      from: "request",
    })),
    ...figuresIn([page]).map((figure) => ({ figure, from: "p1" })),
  ].slice(0, 12);

  it("re-derives few of a pricing page's whole amounts and per cents, and none by a working a person would not do", () => {
    let percents = 0;
    for (let p = 1; p <= 99; p += 1) {
      const ways = rederive({
        target: only(`${String(p)}%`),
        pool,
        mostWays: 1,
      });
      if (ways.length > 0) percents += 1;
      for (const way of ways) {
        expect(way.shown.join(" ")).not.toMatch(/÷ \d+(?:\.\d+)?%/u);
      }
    }
    let amounts = 0;
    for (let a = 1; a <= 3000; a += 1) {
      if (
        rederive({ target: only(`A$${String(a)}`), pool, mostWays: 1 }).length >
        0
      ) {
        amounts += 1;
      }
    }
    // The attack measured 37 of 99 per cents and 356 of 3,000 amounts.
    expect(percents).toBeLessThanOrEqual(3);
    expect(amounts).toBeLessThanOrEqual(20);
  });

  it("converts only to the period the claim writes, from one the read writes, along an exact ratio", () => {
    const weekly: PoolFigure[] = [{ figure: only("A$100 a week"), from: "r1" }];
    expect(
      rederive({ target: only("A$5,200 a year"), pool: weekly, mostWays: 1 })
    ).toEqual([]);
    const bare: PoolFigure[] = [{ figure: only("A$100"), from: "r1" }];
    expect(
      rederive({ target: only("A$1,200 a year"), pool: bare, mostWays: 1 })
    ).toEqual([]);
    const monthly: PoolFigure[] = [
      { figure: only("A$100 a month"), from: "r1" },
    ];
    expect(
      rederive({
        target: only("A$1,200 a year"),
        pool: monthly,
        mostWays: 1,
      }).map(({ shown }) => shown)
    ).toEqual([["A$100 a month × 12 months a year = A$1,200 a year"]]);
    // No period written beside the target: nothing converts to one.
    expect(
      rederive({ target: only("A$1,200"), pool: monthly, mostWays: 1 })
    ).toEqual([]);
  });

  it("never searches a figure written to one significant figure, nor counts a hit whose neighbour comes out too", () => {
    const halves: PoolFigure[] = [
      { figure: only("200 users"), from: "r1" },
      { figure: only("1 refund"), from: "r1" },
    ];
    expect(rederive({ target: only("1%"), pool: halves, mostWays: 1 })).toEqual(
      []
    );
    const dense: PoolFigure[] = ["A$40", "A$41", "A$42", "A$1"].map(
      (text, at) => ({
        figure: only(text),
        from: `e${String(at)}`,
      })
    );
    // A$81 comes out (A$40 + A$41), but so do A$80 and A$82 (A$40 + A$42, A$41 + A$1 ...).
    expect(
      rederive({ target: only("A$81"), pool: dense, mostWays: 1 })
    ).toEqual([]);
  });

  it("finds a figure that comes out exactly one way", () => {
    const two: PoolFigure[] = [
      { figure: only("A$12.50 a month"), from: "p1" },
      { figure: only("25 users"), from: "request" },
    ];
    expect(
      rederive({
        target: only("A$312.50 a month"),
        pool: two,
        mostWays: 1,
      }).map(({ shown }) => shown)
    ).toEqual([["A$12.50 a month × 25 = A$312.50 a month"]]);
  });
});

describe("a refused figure is found in any form the reader reads it (F8)", () => {
  const refused = only("A$15");
  it("takes out a range's end, a sign, a mark after it and a loose code of its size, never a count", () => {
    for (const text of [
      "At A$15–A$20 per user",
      "At A$15 to A$20 per user",
      "between A$15 and A$20 a seat",
      "At A$ -15",
      "At 15$ per user",
      "At 15 aud per user",
    ]) {
      expect(
        tokensOf(text).some((token) => couldBeRefused(token, refused))
      ).toBe(true);
    }
    for (const text of ["Teams of 15 users", "At €15 a user"]) {
      expect(
        tokensOf(text).some((token) => couldBeRefused(token, refused))
      ).toBe(false);
    }
  });
});
