/**
 * OWN85 to OWN89: the figures door rebuilt on structure. Two attack rounds broke the formula and
 * the token lists; each probe of theirs is a case
 * here, by its class and not only its example: the one reader of figures, the closed operations
 * that leave no way to type a number in, and the re-derivation of a worker's own figure. Made-up
 * pages and figures.
 */
import { describe, expect, it } from "vitest";
import { statesOnlyWhatStood } from "../../orchestration/fan-in";
import {
  couldBeFigure,
  figuresIn,
  fraction,
  markOf,
  minus,
  namesFigure,
  over,
  plus,
  readFigure,
  sameFigure,
  sameValue,
  times,
  tokensOf,
} from "../amounts";
import type { Fraction, Located } from "../amounts";
import { figureLabelSchema, rederive, unitOf, workOut } from "../work-out";
import type { Operand, Operation, Period, PoolFigure } from "../work-out";

/** The one figure a text writes, as the reader reads it in place. */
function only(text: string): Located {
  const figures = figuresIn([text]);
  expect(figures).toHaveLength(1);
  const [figure] = figures;
  if (figure === undefined) throw new Error("no figure");
  return figure;
}

/** Each token's class, and a figure's kind, currency and value. */
function classes(text: string) {
  return tokensOf(text).map((token) =>
    token.class === "figure" || token.class === "range_end"
      ? `${token.class}:${token.figure.kind}:${token.figure.settled ?? token.figure.currency ?? ""}:${String(token.figure.value.top)}/${String(token.figure.value.bottom)}`
      : `${token.class}:${token.why}`
  );
}

/** An operand as the tool builds one: the read's own figure, held to its read. */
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

const page = "Tallyhub costs A$12.50 per user per month, billed monthly.";
const request = "What would Tallyhub cost us a year for our 25 users?";

describe("one reader of figures (OWN85)", () => {
  it("reads every scale a page writes, India's included, and never a figure without its scale", () => {
    expect(only("Annual fee: Rs 5 lakh per branch.").value).toEqual(
      fraction(500_000n)
    );
    expect(only("Setup Rs 2 crore.").value).toEqual(fraction(20_000_000n));
    for (const [text, value] of [
      ["Revenue A$2 mn last year", 2_000_000n],
      ["valued at US$3B", 3_000_000_000n],
      ["valued at US$3 Mn", 3_000_000n],
      ["a $1.2tn market", 1_200_000_000_000n],
      ["A$2 millions", 2_000_000n],
      ["A$2M", 2_000_000n],
      ["5 lakh rupees", 500_000n],
      ["2 crores", 20_000_000n],
      ["45k users", 45_000n],
    ] as const) {
      expect(only(text).value).toEqual(fraction(value));
    }
    // "Rs 5" never stands on "Rs 5 lakh", nor "US$3" on "US$3B" (the attack's p2).
    for (const [given, read] of [
      ["Rs 5", "Annual fee: Rs 5 lakh per branch."],
      ["Rs 2", "Setup Rs 2 crore."],
      ["A$2", "Revenue A$2 mn last year"],
      ["US$3", "valued at US$3B"],
      ["US$3", "valued at US$3 Mn"],
      ["$1.2", "a $1.2tn market"],
      ["A$2", "A$2 millions"],
      ["A$2", "A$2M"],
      ["A$5", "A$5,000"],
    ] as const) {
      const figure = readFigure(given);
      expect(
        figuresIn([read]).some((each) =>
          figure === undefined ? false : sameFigure(each, figure)
        )
      ).toBe(false);
    }
  });

  it("reads no figure where a scale beside it is one whose size it does not know, or a letter it does not read is glued to it", () => {
    for (const text of [
      "A$5 mil",
      "a budget of 3 bln",
      "5m away",
      "120GB",
      "5x faster",
    ]) {
      expect(classes(text)[0]).toMatch(/^unclassed:/u);
    }
  });

  it("reads no figure from a decimal comma, a dot before three digits, or a comma group on a page that writes decimal commas", () => {
    for (const text of [
      "Preis: €12,50 pro Nutzer und Monat",
      "12,50 EUR",
      "12,50 €",
      "A$1,50",
      "1.234,56 €",
      "1.500 Stück",
    ]) {
      expect(classes(text)[0]).toMatch(
        /^unclassed:(?:decimal_comma|dot_thousands)$/u
      );
    }
    // The same page writes "€12,50": its "€1,250" is no reading either way.
    expect(classes("Preis: €12,50 pro Monat, €1,250 im Jahr")).toEqual([
      "unclassed:decimal_comma",
      "unclassed:decimal_comma",
    ]);
    // Grouped as a page in Australia or India groups.
    expect(only("Rs 1,50,000 per year").value).toEqual(fraction(150_000n));
    expect(only("A$12,500 a year").value).toEqual(fraction(12_500n));
  });

  it("reads numbers run together by plain spaces as no figure, and a no-break space's groups as one", () => {
    expect(classes("Pro A$29 120 GB storage")).toEqual([
      "unclassed:run",
      "unclassed:run",
    ]);
    expect(classes("Call 1300 123 456")).toEqual([
      "unclassed:run",
      "unclassed:run",
      "unclassed:run",
    ]);
    expect(only("A$1 234 567").value).toEqual(fraction(1_234_567n));
  });

  it("reads a per cent however it is written, and never a per cent as a count", () => {
    for (const text of [
      "grew 14%",
      "grew 14 %",
      "grew 14 per cent",
      "grew 14 percent",
    ]) {
      expect(only(text)).toMatchObject({
        kind: "percent",
        value: fraction(14n, 100n),
      });
    }
  });

  it("holds a currency to the one written: a shared mark is its own unit unless its sentence names one currency of it standing free", () => {
    // The attack's p2: an Australian page that also names a US plan.
    expect(classes("Pro $20 a month. Our US plan is US$15.")).toEqual([
      "figure:money:$:20/1",
      "figure:money:USD:15/1",
    ]);
    expect(classes("Karachi store: Rs 500 (PKR)")).toEqual([
      "figure:money:PKR:500/1",
    ]);
    expect(classes("Colombo: Rs. 900")).toEqual(["figure:money:Rs:900/1"]);
    expect(classes("Delhi store ₹500")).toEqual(["figure:money:INR:500/1"]);
    expect(classes("Singapore price $20 (SGD)")).toEqual([
      "figure:money:SGD:20/1",
    ]);
    // A currency named in another sentence settles nothing.
    expect(
      classes("US price $20. Ships to Canada, prices in CAD shown at checkout.")
    ).toEqual(["figure:money:$:20/1"]);
    // Two codes of the mark in its sentence: still its own.
    expect(classes("$20 here, in USD or AUD")).toEqual(["figure:money:$:20/1"]);
    for (const [text, code] of [
      ["R$20", "BRL"],
      ["NT$20", "TWD"],
      ["MX$20", "MXN"],
      ["CHF 20", "CHF"],
    ] as const) {
      expect(only(text).currency).toBe(code);
    }
    expect(classes("ZZ$20")).toEqual(["unclassed:unknown_mark"]);
  });

  it("has one normal form: A$15, AUD 15 and 15 Australian dollars are one figure, $15 another that could be it", () => {
    const forms = [
      "A$15",
      "AUD 15",
      "15 AUD",
      "15 Australian dollars",
      "A$15.00",
      "AU$15",
    ].map((text) => only(text));
    for (const each of forms) {
      expect(sameFigure(each, forms[0] ?? each)).toBe(true);
    }
    const bare = only("$15");
    expect(sameFigure(bare, only("A$15"))).toBe(false);
    expect(couldBeFigure(bare, only("A$15"))).toBe(true);
    expect(couldBeFigure(only("15 dollars"), only("A$15"))).toBe(true);
    expect(couldBeFigure(only("Rs 15"), only("₹15"))).toBe(true);
    expect(couldBeFigure(only("€15"), only("A$15"))).toBe(false);
    expect(couldBeFigure(only("15 users"), only("A$15"))).toBe(false);
  });

  it("holds a sign: a minus standing alone, or brackets round an amount, and never a hyphen joining words", () => {
    expect(only("Net loss (A$5,000)").value).toEqual(fraction(-5000n));
    expect(only("loss of -A$5,000").value).toEqual(fraction(-5000n));
    expect(only("margin: -5%").value).toEqual(fraction(-5n, 100n));
    expect(classes("COVID-19 cases")).toEqual(["not_figure:id"]);
  });

  it("reads a range's ends, a date's, a version's, an id's and a link's pieces as no figure of their own", () => {
    for (const text of [
      "from A$10 to A$14",
      "10-14%",
      "A$10 – A$14",
      "A$10-A$14",
      "$10 - 14 per user",
      "10~14%",
      "between 10 and 14 users",
    ]) {
      expect(tokensOf(text).every((token) => token.class === "range_end")).toBe(
        true
      );
      expect(figuresIn([text])).toEqual([]);
    }
    for (const [text, why] of [
      ["Nov 30, 2026", "date"],
      ["due 30 Nov", "date"],
      ["2026-11-30", "date"],
      ["30/11/2026", "date"],
      ["release v2.5", "version"],
      ["Version 17.2.1", "version"],
      ["invoice INV-4500", "id"],
      ["order #48213", "id"],
      ["Q3 revenue", "id"],
      ["https://shop.example/products/48213", "link"],
      ["the 30th", "ordinal"],
    ] as const) {
      expect(
        tokensOf(text).every(
          (token) => token.class === "not_figure" && token.why === why
        )
      ).toBe(true);
    }
  });

  it("reads a clock time however it is written, noon and midnight included", () => {
    for (const [text, minutes] of [
      ["Sent 11:55 PM", 1435n],
      ["free from 11.55pm", 1435n],
      ["free from 23:55", 1435n],
      ["opens 9.30am", 570n],
      ["from 11pm", 1380n],
      ["from noon", 720n],
      ["at midnight", 0n],
    ] as const) {
      expect(only(text)).toMatchObject({
        kind: "time",
        value: fraction(minutes),
      });
    }
  });
});

describe("closed operations, and no number typed in (OWN86)", () => {
  const price = operand("price", "A$12.50", page, "p1", "month");
  const users = operand("users", "25", request, "request");

  it("works out a year for 25 users from the page's price and their own count, a step at a time", () => {
    // The worker says the product is for the price's month: 25 counts users, not months (F5).
    const month = workOut({
      operation: "product",
      operands: [price, users],
      per: "month",
    });
    expect(month).toMatchObject({
      worked: true,
      written: "A$312.50",
      per: "month",
      shown: "A$12.50 a month × 25",
    });
    if (!month.worked) throw new Error("not worked");
    const year = workOut({
      operation: "convert",
      operands: [
        {
          name: "month",
          figure: month.figure,
          unit: month.unit,
          from: "w1",
          per: month.per,
          mark: month.mark,
          shown: month.written,
        },
      ],
      to: "year",
    });
    expect(year).toMatchObject({
      worked: true,
      written: "A$3,750",
      per: "year",
    });
    if (!year.worked) throw new Error("not worked");
    expect(
      statesOnlyWhatStood("A year for 25 users is A$3,750.", [
        `${month.shown} = ${month.written}`,
        `${year.shown} = ${year.written}`,
      ])
    ).toBe(true);
  });

  it("has no way to name a figure that is not an input: the attack's constants cannot be written", () => {
    // `price * (365 - 12 + 7)`, `price / price * (12 - 7) * 1000 * 1000` and the integer generator
    // all need a number that is no input; an operation names inputs alone, each once.
    expect(workOut({ operation: "product", operands: [price, price] })).toEqual(
      {
        worked: false,
        why: "operands",
      }
    );
    expect(workOut({ operation: "ratio", operands: [price] })).toEqual({
      worked: false,
      why: "operands",
    });
    // Converting is by period names only: a month's figure to a year is 12, nothing else.
    expect(
      workOut({ operation: "convert", operands: [users], to: "year" })
    ).toEqual({ worked: false, why: "no_period" });
  });

  it("adds money only to the same currency, and a bare $ only to its own read's", () => {
    const au = "Pro $20 a month. Our US plan is US$15.";
    const local = operand("a", "$20", au, "e1");
    const us = operand("b", "US$15", au, "e1");
    // Kept with its value, units set aside, so a claim stating it is taken out (sb-fix-2).
    expect(workOut({ operation: "sum", operands: [local, us] })).toEqual({
      worked: false,
      why: "mixed_units",
      blind: {
        kind: "money",
        value: fraction(35n),
        currency: "$",
        decimals: 2,
      },
    });
    // Rs of Karachi and ₹ of Delhi; Rs. of Colombo and INR.
    expect(
      workOut({
        operation: "sum",
        operands: [
          operand("a", "Rs 500", "Karachi store: Rs 500 (PKR)", "e1"),
          operand("b", "₹500", "Delhi store ₹500", "e2"),
        ],
      })
    ).toEqual({
      worked: false,
      why: "mixed_units",
      blind: {
        kind: "money",
        value: fraction(1000n),
        currency: "PKR",
        decimals: 2,
      },
    });
    expect(
      workOut({
        operation: "sum",
        operands: [
          operand("a", "Rs. 900", "Colombo: Rs. 900", "e1"),
          operand("b", "INR 100", "INR 100", "e2"),
        ],
      })
    ).toEqual({
      worked: false,
      why: "mixed_units",
      blind: {
        kind: "money",
        value: fraction(1000n),
        currency: "Rs",
        decimals: 2,
      },
    });
    // Two bare $ of two reads never add; of one read they do.
    expect(
      workOut({
        operation: "sum",
        operands: [
          operand("a", "$20", "$20", "e1"),
          operand("b", "$5", "$5", "e2"),
        ],
      })
    ).toEqual({
      worked: false,
      why: "mixed_units",
      blind: {
        kind: "money",
        value: fraction(25n),
        currency: "$",
        decimals: 2,
      },
    });
    expect(
      workOut({
        operation: "sum",
        operands: [
          operand("a", "$20", "$20 and $5", "e1"),
          operand("b", "$5", "$20 and $5", "e1"),
        ],
      })
    ).toMatchObject({ worked: true, written: "$25" });
    // A$15 and AUD 15 are one currency.
    expect(
      workOut({
        operation: "sum",
        operands: [
          operand("a", "A$15", "A$15", "e1"),
          operand("b", "AUD 15", "AUD 15", "e2"),
        ],
      })
    ).toMatchObject({ worked: true, written: "A$30" });
  });

  it("puts no currency on a number that had none, and divides two currencies only as a rate one read states", () => {
    const a = operand("a", "A$20", "A$20", "e1");
    const usd = operand("b", "US$10", "US$10", "e2");
    expect(workOut({ operation: "ratio", operands: [a, usd] })).toEqual({
      worked: false,
      why: "rate_not_one_read",
      blind: {
        kind: "money",
        value: fraction(2n),
        currency: "AUD",
        decimals: 2,
      },
    });
    expect(workOut({ operation: "product", operands: [a, a] })).toEqual({
      worked: false,
      why: "operands",
    });
    expect(
      workOut({
        operation: "product",
        operands: [a, operand("c", "A$7", "A$7", "e3")],
      })
    ).toEqual({
      worked: false,
      why: "mixed_units",
      blind: {
        kind: "money",
        value: fraction(140n),
        currency: "AUD",
        decimals: 2,
      },
    });
    expect(
      workOut({
        operation: "sum",
        operands: [a, operand("n", "25", request, "request")],
      })
    ).toEqual({
      worked: false,
      why: "mixed_units",
      blind: {
        kind: "money",
        value: fraction(45n),
        currency: "AUD",
        decimals: 2,
      },
    });
    // A ratio of two amounts in one currency has none.
    expect(
      workOut({
        operation: "ratio",
        operands: [a, operand("c", "A$8", "A$8", "e3")],
      })
    ).toMatchObject({
      worked: true,
      written: "2.5",
      figure: { kind: "count" },
    });
    // A stated rate converts: US$1 = A$1.52, from one read.
    const rate = "US$1 = A$1.52";
    const step = workOut({
      operation: "ratio",
      operands: [
        operand("u", "US$1", rate, "fx"),
        operand("x", "A$1.52", rate, "fx"),
      ],
    });
    expect(step).toMatchObject({ worked: true, written: "0.6579 USD per AUD" });
    if (!step.worked) throw new Error("not worked");
    const converted = workOut({
      operation: "product",
      operands: [
        operand("a", "A$100", "A$100", "e1"),
        {
          name: "rate",
          figure: step.figure,
          unit: step.unit,
          from: "w1",
          per: step.per,
          mark: step.mark,
          shown: step.written,
          units: step.units,
        },
      ],
    });
    expect(converted).toMatchObject({ worked: true, written: "USD 65.79" });
  });

  it("says a per cent as a per cent, and money never as one", () => {
    const tallyhub = operand("t", "A$12.50", page, "p1", "month");
    const ledgerly = operand(
      "l",
      "A$9",
      "Ledgerly costs A$9 per user per month.",
      "p2",
      "month"
    );
    expect(
      workOut({ operation: "percent_change", operands: [ledgerly, tallyhub] })
    ).toMatchObject({ worked: true, written: "38.9%" });
    expect(
      workOut({ operation: "share", operands: [ledgerly, tallyhub] })
    ).toMatchObject({ worked: true, written: "72.0%" });
    // A rate of 1.7% of A$2 million is money.
    const volume = operand(
      "v",
      "A$2 million",
      "at my volume of A$2 million a year",
      "request",
      "year"
    );
    const rate = operand(
      "r",
      "1.7%",
      "Card payments cost 1.7% of each sale.",
      "p3"
    );
    expect(
      workOut({ operation: "product", operands: [rate, volume], per: "year" })
    ).toMatchObject({ worked: true, written: "A$34,000", per: "year" });
  });

  it("holds periods: sums only the same period, and converts only a figure that has one", () => {
    const monthly = operand("m", "A$12.50", page, "p1", "month");
    const yearly = operand("y", "A$99", "Pro is A$99 a year.", "p2", "year");
    expect(workOut({ operation: "sum", operands: [monthly, yearly] })).toEqual({
      worked: false,
      why: "mixed_periods",
      blind: {
        kind: "money",
        value: fraction(223n, 2n),
        currency: "AUD",
        decimals: 2,
      },
    });
    // A week is no exact part of a month (sb-fix-1, F4): only exact ratios convert.
    expect(
      workOut({ operation: "convert", operands: [monthly], to: "week" })
    ).toEqual({ worked: false, why: "inexact_period" });
    expect(
      workOut({ operation: "convert", operands: [monthly], to: "quarter" })
    ).toMatchObject({ worked: true, written: "A$37.50", per: "quarter" });
  });

  it("refuses dividing by zero, a time, and a result said as zero though it is not", () => {
    const zero = operand("z", "A$0", "A$0 setup", "e1");
    const a = operand("a", "A$12", "A$12", "e2");
    expect(workOut({ operation: "ratio", operands: [a, zero] })).toEqual({
      worked: false,
      why: "divide_by_zero",
    });
    expect(
      workOut({
        operation: "difference",
        operands: [
          operand("t", "11:55 pm", "Sent 11:55 pm", "e3"),
          operand("u", "9:00 am", "at 9:00 am", "e4"),
        ],
      })
    ).toEqual({ worked: false, why: "not_arithmetic" });
    expect(
      workOut({
        operation: "ratio",
        operands: [
          operand("p", "A$0.01", "A$0.01", "e5"),
          operand("n", "1000000", "1000000 users", "e6"),
        ],
      })
    ).toEqual({ worked: false, why: "rounds_to_zero" });
  });
});

/** A small exact evaluator of our own, written apart from `workOut`, for the property below. */
function expected(
  operation: Operation,
  values: readonly Fraction[],
  factor?: Fraction
) {
  const [a, b] = values;
  if (a === undefined) return undefined;
  switch (operation) {
    case "sum":
      return values.slice(1).reduce(plus, a);
    case "average":
      return times(
        values.slice(1).reduce(plus, a),
        fraction(1n, BigInt(values.length))
      );
    case "difference":
      return b === undefined ? undefined : minus(a, b);
    case "product":
      return values.slice(1).reduce(times, a);
    case "ratio":
      return b === undefined ? undefined : over(a, b);
    case "share":
      return b === undefined ? undefined : over(a, b);
    case "percent_change":
      return b === undefined ? undefined : over(minus(b, a), a);
    // The one left: "convert".
    default:
      return factor === undefined ? undefined : times(a, factor);
  }
}

describe("what a figure is, in words alone (OWN88)", () => {
  it("takes a label with no figure in it, so no label writes one a claim could stand on", () => {
    for (const label of [
      "Pro's price for 25 users",
      "A$4,500 a year",
      "the year ٢٠٢٦",
      "",
    ]) {
      expect(figureLabelSchema.safeParse(label).success).toBe(false);
    }
    expect(
      figureLabelSchema.safeParse("Tallyhub's price per user per month").success
    ).toBe(true);
  });
});

describe("every result is a function of read figures under the closed operations (OWN86, a property)", () => {
  it("over 3,000 random chains of allowed calls, each result is the operation of its inputs' values, in a currency an input had, or none", () => {
    let seed = 20261130;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const pick = <T>(items: readonly T[]): T => {
      const item = items[Math.floor(random() * items.length)];
      if (item === undefined) throw new Error("empty");
      return item;
    };
    const reads = [
      "Tallyhub costs A$12.50 per user per month.",
      "Ledgerly costs A$9 per user per month.",
      "The rival charges US$7 per seat.",
      "We have 25 users and 3 offices.",
      "Card fees are 1.7% of each sale, and 14% of users churn.",
      "Rs 1,50,000 a year per branch.",
      "Setup is A$400 once.",
    ];
    const ops: readonly Operation[] = [
      "sum",
      "difference",
      "product",
      "ratio",
      "share",
      "percent_change",
      "average",
      "convert",
    ];
    const pers: readonly Period[] = ["day", "week", "month", "quarter", "year"];
    // Exact ratios only (sb-fix-1, F4): hours in each of the clock's, months in each of the
    // calendar's; across the two, nothing converts.
    const chainOf: Record<Period, readonly [string, bigint]> = {
      hour: ["clock", 1n],
      day: ["clock", 24n],
      week: ["clock", 168n],
      month: ["calendar", 1n],
      quarter: ["calendar", 3n],
      year: ["calendar", 12n],
    };
    const pool: Operand[] = reads.flatMap((text, at) =>
      figuresIn([text]).map((figure, place) => ({
        name: `f${String(at)}_${String(place)}`,
        figure,
        unit: unitOf(figure, `e${String(at)}`),
        from: `e${String(at)}`,
        per: undefined,
        mark: undefined,
        shown: figure.written,
      }))
    );
    const currencies = new Set(
      pool.flatMap(({ figure }) => figure.currency ?? [])
    );
    let worked = 0;
    for (let round = 0; round < 3000; round += 1) {
      const kept: Operand[] = [];
      for (let step = 0; step < 3; step += 1) {
        const operation = pick(ops);
        const source = [...pool, ...kept];
        const count =
          operation === "convert"
            ? 1
            : operation === "product"
              ? pick([2, 3])
              : 2;
        const chosen = Array.from({ length: count }, (_, at) => ({
          ...pick(source),
          name: `x${String(at)}`,
          per: random() < 0.4 ? pick(pers) : undefined,
        }));
        const to = operation === "convert" ? pick(pers) : undefined;
        const outcome = workOut({ operation, operands: chosen, to });
        if (!outcome.worked) continue;
        worked += 1;
        const from = chosen[0]?.per;
        const value = expected(
          operation,
          chosen.map(({ figure }) => figure.value),
          from === undefined ||
            to === undefined ||
            chainOf[from][0] !== chainOf[to][0]
            ? undefined
            : fraction(chainOf[to][1], chainOf[from][1])
        );
        expect(value).toBeDefined();
        if (value === undefined) continue;
        expect(sameValue(outcome.figure.value, value)).toBe(true);
        // Its currency is one an input carried, or none.
        // Its currency is one an input carried, or none.
        const currency = outcome.figure.currency;
        expect(currency === undefined || currencies.has(currency)).toBe(true);
        expect(
          currency === undefined ||
            chosen.some(
              ({ unit, units }) =>
                unit === outcome.unit || units?.has(outcome.unit ?? "") === true
            )
        ).toBe(true);
        kept.push({
          name: `k${String(step)}`,
          figure: outcome.figure,
          unit: outcome.unit,
          from: `w${String(step)}`,
          per: outcome.per,
          mark: outcome.mark,
          shown: outcome.written,
          units: outcome.units.size > 1 ? outcome.units : undefined,
        });
      }
    }
    expect(worked).toBeGreaterThan(500);
  });
});

describe("a worker's own figure, worked out again by our code (OWN89)", () => {
  const pool: PoolFigure[] = [
    ...figuresIn([request]).map((figure) => ({ figure, from: "request" })),
    ...figuresIn([
      "Tallyhub costs A$12.50 per user per month. Ledgerly costs A$9 per user per month.",
    ]).map((figure) => ({ figure, from: "p1" })),
  ];

  it("finds the year for 25 users one way, as a person works it out, and a gap in per cent", () => {
    // The claim writes the year; the page writes the month beside the price (F3).
    const ways = rederive({
      target: only("A$3,750 a year"),
      pool,
      mostWays: 1,
    });
    expect(ways).toHaveLength(1);
    expect(ways[0]?.shown).toEqual([
      "25 × A$12.50 a month = A$312.50 a month",
      "A$312.50 a month × 12 months a year = A$3,750 a year",
    ]);
    expect(
      rederive({ target: only("38.9%"), pool, mostWays: 1 }).map(
        ({ shown }) => shown
      )
    ).toEqual([
      ["(A$12.50 a month − A$9 a month) ÷ A$9 a month, as a per cent = 38.9%"],
    ]);
  });

  it("finds nothing for a figure no working of the job's figures comes to, nor in another currency", () => {
    expect(rederive({ target: only("A$4,500"), pool, mostWays: 3 })).toEqual(
      []
    );
    expect(rederive({ target: only("A$40"), pool, mostWays: 3 })).toEqual([]);
    expect(rederive({ target: only("US$3,750"), pool, mostWays: 3 })).toEqual(
      []
    );
    // Neither a count nor a time is searched for.
    expect(rederive({ target: only("300 users"), pool, mostWays: 3 })).toEqual(
      []
    );
  });

  it("finds none where the figure comes out more ways than it may, since then nothing says which", () => {
    const crowded: PoolFigure[] = [
      "A$2",
      "A$3",
      "A$4",
      "A$6",
      "A$12",
      "2",
      "3",
      "4",
      "6",
    ].map((text, at) => ({ figure: only(text), from: `e${String(at)}` }));
    expect(
      rederive({ target: only("A$24"), pool: crowded, mostWays: 1 })
    ).toEqual([]);
  });
});
