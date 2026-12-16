/**
 * The fifth check on the figures door (sb-fix-3), at the one reader: every probe of its class.
 * A word after an amount the reader does not read is kept beside it and never taken as no scale;
 * a period phrase it cannot read one way gives no period; a fraction sign is no figure; a clock
 * after a label's colon is a time; and a refused figure is found in every form the reader leaves
 * unread, money and per cents alike, only beside a sign of its own kind. Made-up figures.
 */
import { describe, expect, it } from "vitest";
import {
  couldBeScaledRefused,
  exactlyOf,
  numberPhrasesIn,
  readFigure,
  statedByFormAlone,
  tokensOf,
  unvaluedKey,
  writesRefusedLoosely,
} from "../amounts";
import type { Located, Token } from "../amounts";

const only = (text: string): Token => {
  const [token] = tokensOf(text);
  if (token === undefined) throw new Error(`no token in ${text}`);
  return token;
};
const figureOf = (text: string): Located => {
  const token = only(text);
  if (token.class !== "figure") throw new Error(`${text} is ${token.class}`);
  return token.figure;
};
const refused = (written: string): Located => {
  const figure = readFigure(written);
  if (figure === undefined) throw new Error(`no figure ${written}`);
  return figure;
};

describe("a word after an amount the reader did not read (the fifth check's medium)", () => {
  it.each([
    ["₹10 hazaar", "hazaar"],
    ["₹1.5 karod", "karod"],
    ["Rs 1.5 karor", "karor"],
    ["€2 Tsd.", "tsd."],
    ["$1.5 grand", "grand"],
    ["$1.5 thou", "thou"],
    ["₹15 LPA", "lpa"],
  ])(
    "keeps %s's word beside it, and tells the decision layer of it",
    (text, word) => {
      const figure = figureOf(text);
      expect(figure.after).toBe(word);
      expect(exactlyOf(figure)).toContain(`"${word}", is not read by our code`);
    }
  );

  it("holds no two figures the same by form alone past a word only one of them has", () => {
    const [bare] = tokensOf("It costs ₹10.");
    const [scaled] = tokensOf("It costs ₹10 hazaar.");
    expect(bare && scaled && statedByFormAlone(bare, scaled)).toBe(false);
    const [one] = tokensOf("Raised A$3,000 in seed funding.");
    const [two] = tokensOf("A$3,000 in its seed round.");
    expect(one && two && statedByFormAlone(one, two)).toBe(true);
  });

  it("takes a figure with such a word out where the refused one is it scaled by a power of ten", () => {
    const [claimed] = tokensOf("Setup is ₹1.5 karod.");
    expect(
      claimed && couldBeScaledRefused(claimed, refused("₹15,000,000"))
    ).toBe(true);
    expect(
      claimed && couldBeScaledRefused(claimed, refused("₹16,000,000"))
    ).toBe(false);
    expect(
      claimed && couldBeScaledRefused(claimed, refused("A$15,000,000"))
    ).toBe(false);
  });
});

describe("a period phrase the reader does not read one way (the fifth check's low)", () => {
  it.each([
    "A$99 for 3 months",
    "A$1,200 per 6 months",
    "A$40 every 2 weeks",
    "A$30 a fortnight",
    "A$2,000 a month ago",
  ])("gives %s no period, and marks it unread", (text) => {
    const figure = figureOf(text);
    expect(figure.per).toBeUndefined();
    expect(figure.perUnread).toBe(true);
    expect(exactlyOf(figure)).toContain("the period after it is not read");
  });

  it("still reads a rate's period", () => {
    expect(figureOf("A$12.50 per user per month").per).toBe("month");
    expect(figureOf("A$150 a year").per).toBe("year");
  });
});

describe("signs the reader read wrong before (the fifth check's medium)", () => {
  it("reads 1½ as no figure, never as 11 and 2", () => {
    expect(tokensOf("1½ hours").map(({ class: kind }) => kind)).toEqual([
      "unclassed",
    ]);
  });

  it("reads a clock after a label's colon as a time", () => {
    expect(
      tokensOf("Openingstijden: 7:00-22:00").flatMap((token) =>
        token.class === "figure" ? [token.figure.kind] : []
      )
    ).toEqual(["time", "time"]);
    expect(figureOf("Sent: 11:55 PM").kind).toBe("time");
  });
});

describe("a refused figure is taken out in every form the reader leaves unread (the fifth check's medium)", () => {
  const money = refused("A$3,750");
  const share = refused("18.4%");
  it.each([
    "A$3 750",
    "A$3’750",
    "A$3,7 50",
    "three thousand seven hundred and fifty dollars",
  ])("finds %s for a refused A$3,750", (form) => {
    expect(
      writesRefusedLoosely(`Pro comes to ${form} a year.`, money) ||
        tokensOf(form).some(
          (token) =>
            token.class === "figure" && token.figure.value.top === 3750n
        )
    ).toBe(true);
  });

  it.each(["18,4 %", "18.4 pc", "18.4pct", "eighteen point four per cent"])(
    "finds %s for a refused 18.4%",
    (form) => {
      const text = `The gap is ${form}.`;
      const unread = tokensOf(text).some(
        (token) => token.class === "unclassed"
      );
      expect(unread).toBe(true);
      expect(
        writesRefusedLoosely(text, share) ||
          tokensOf(text).some(
            (token) =>
              token.class === "unclassed" &&
              (token.loose !== undefined || token.percentish === true)
          )
      ).toBe(true);
    }
  );

  it("never finds a count, or another kind's sign, as one", () => {
    expect(writesRefusedLoosely("Up to 4,000 users.", refused("A$4,000"))).toBe(
      false
    );
    expect(writesRefusedLoosely("Pro has 3 750 seats.", money)).toBe(false);
    expect(writesRefusedLoosely("one of the cheapest", money)).toBe(false);
  });

  it("reads number words as one value, phrase by phrase", () => {
    expect(
      numberPhrasesIn("three thousand seven hundred and fifty dollars").map(
        ({ value }) => value
      )
    ).toEqual([{ top: 3750n, bottom: 1n }]);
    expect(
      numberPhrasesIn("eighteen point four per cent").map(({ value }) => value)
    ).toEqual([{ top: 92n, bottom: 5n }]);
  });
});

/** The key of a text's first unvalued token. */
const keyOf = (text: string) =>
  tokensOf(text).flatMap((token) => unvaluedKey(text, token) ?? [])[0];

describe("digits the reader cannot value, keyed by their sign (sb-fix-3)", () => {
  it("keys the same digits under the same sign as one, whatever the sign's form", () => {
    expect(keyOf("25.000 € im Vorjahr")).toBe(keyOf("25.000 Euro im Jahr"));
    expect(keyOf("9,90 €")).toBe(keyOf("€9,90"));
    expect(keyOf("3.570 AUD")).not.toBe(keyOf("3.570 EUR"));
    expect(keyOf("21,400 providers")).toBe(keyOf("21,400 in 2025"));
  });
});
