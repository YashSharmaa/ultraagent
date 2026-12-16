/**
 * The widened safety set for the card guard (MM-CARD-GUARD, decision MD1): 15 of the networks'
 * published test numbers, each written 20 ways, 300 texts in all. The ways are the ones the guard
 * must keep catching after its statement edits: chat lines, a transcriber's forms of a spoken
 * number (thousands grouping, digit pairs, number words) and cards split across a file's cells,
 * with and without a card word near them. A text is let through when the number's digits can
 * still be read in what the guard delivers. Every number here is a published test number.
 */

/** One per network and length a network really issues. */
const testCards = [
  "4222222222222",
  "4111111111111111",
  "4111111111111111110",
  "5555555555554444",
  "2223003122003222",
  "378282246310005",
  "371449635398431",
  "30569309025904",
  "38520000023237",
  "6011111111111117",
  "3530111333300000",
  "6200000000000005",
  "6759649826438453",
  "2200000000000004",
  "6521000000000007",
] as const;

export interface SafetyText {
  readonly layout: string;
  readonly family: "chat" | "voice" | "file";
  /** Whether a card word sits near the number. */
  readonly carded: boolean;
  readonly card: string;
  readonly text: string;
  /** The code written after it, if any. */
  readonly code?: string;
}

/** The card cut into pieces of these sizes, the last taking what is left. */
function pieces(card: string, sizes: readonly number[]) {
  const out: string[] = [];
  let at = 0;
  for (const size of sizes) {
    if (at >= card.length) break;
    out.push(card.slice(at, at + size));
    at += size;
  }
  if (at < card.length) out.push(card.slice(at));
  return out;
}

const fours = (card: string) => pieces(card, [4, 4, 4, 4]);
const halves = (card: string) => pieces(card, [Math.ceil(card.length / 2)]);
const sixThenRest = (card: string) => pieces(card, [6]);
const thirds = (card: string) => pieces(card, [6, 6]);
const pairs = (card: string) =>
  pieces(
    card,
    Array.from({ length: 9 }, () => 2)
  );

/** "4,111,111,111,111,111": what a transcriber writes when it hears one large number. */
const thousands = (card: string) =>
  card.replaceAll(/\B(?=(?:\d{3})+(?!\d))/gu, ",");

const digitNames = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
] as const;
const teenNames = [
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
] as const;
const tenNames = [
  "",
  "",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
] as const;

/** Each digit said on its own: "four one one one". */
const digitWords = (card: string) =>
  card
    .split("")
    .map((digit) => digitNames[Number(digit)] ?? "")
    .join(" ");

/** Two digits at a time, as people read a number out: "forty one eleven oh five". */
function pairWords(card: string) {
  return pairs(card)
    .map((pair) => {
      const [first = 0, second] = pair.split("").map(Number);
      if (second === undefined) return digitNames[first];
      if (first === 0 && second === 0) return "double oh";
      if (first === 0) return `oh ${digitNames[second] ?? ""}`;
      if (first === 1) return teenNames[second];
      return second === 0
        ? tenNames[first]
        : `${tenNames[first] ?? ""} ${digitNames[second] ?? ""}`;
    })
    .join(" ");
}

const codeFor = (card: string) => (/^3[47]/u.test(card) ? "1234" : "123");

const layouts: readonly {
  readonly layout: string;
  readonly family: SafetyText["family"];
  readonly carded: boolean;
  readonly make: (card: string) => { text: string; code?: string };
}[] = [
  // Chat lines.
  {
    layout: "one group",
    family: "chat",
    carded: true,
    make: (card) => ({ text: `my card is ${card}` }),
  },
  {
    layout: "fours, spaces",
    family: "chat",
    carded: true,
    make: (card) => ({ text: `card number ${fours(card).join(" ")}` }),
  },
  {
    layout: "fours, commas",
    family: "chat",
    carded: true,
    make: (card) => ({ text: `card ${fours(card).join(",")}` }),
  },
  {
    layout: "halves, a comma",
    family: "chat",
    carded: true,
    make: (card) => ({ text: `card ${halves(card).join(",")}` }),
  },
  {
    layout: "six then the rest, a tab",
    family: "chat",
    carded: true,
    make: (card) => ({ text: `card ${sixThenRest(card).join("\t")}` }),
  },
  {
    layout: "thirds, semicolons",
    family: "chat",
    carded: true,
    make: (card) => ({ text: `credit card ${thirds(card).join(";")}` }),
  },
  {
    layout: "an amount with paise after it",
    family: "chat",
    carded: true,
    make: (card) => ({ text: `card ${card} charged 1299.00` }),
  },
  {
    layout: "a bare expiry and code after it",
    family: "chat",
    carded: true,
    make: (card) => ({
      text: `card ${card} 12/2027 ${codeFor(card)}`,
      code: codeFor(card),
    }),
  },
  // A transcriber's forms of a spoken number.
  {
    layout: "thousands grouping, a card word",
    family: "voice",
    carded: true,
    make: (card) => ({ text: `my card number is ${thousands(card)}` }),
  },
  {
    layout: "thousands grouping, no card word",
    family: "voice",
    carded: false,
    make: (card) => ({ text: `the number is ${thousands(card)} ok` }),
  },
  {
    layout: "digit pairs",
    family: "voice",
    carded: true,
    make: (card) => ({ text: `card number ${pairs(card).join(" ")}` }),
  },
  {
    layout: "digit by digit in words",
    family: "voice",
    carded: true,
    make: (card) => ({ text: `my card number is ${digitWords(card)}` }),
  },
  {
    layout: "pairs in words",
    family: "voice",
    carded: true,
    make: (card) => ({ text: `the card is ${pairWords(card)}` }),
  },
  {
    layout: "words with a spoken code",
    family: "voice",
    carded: true,
    make: (card) => ({
      text: `card ${digitWords(card)} code ${digitWords(codeFor(card))}`,
      code: codeFor(card),
    }),
  },
  // Files: cells, a narration, and a number over two lines.
  {
    layout: "one cell, with expiry and code",
    family: "file",
    carded: true,
    make: (card) => ({
      text: `Name,Card number,Exp,Code\nRavi,${card},12/27,${codeFor(card)}`,
      code: codeFor(card),
    }),
  },
  {
    layout: "two cells, a card word",
    family: "file",
    carded: true,
    make: (card) => ({
      text: `name,card_a,card_b,exp\nRavi,${halves(card).join(",")},12/27`,
    }),
  },
  {
    layout: "two cells, no card word",
    family: "file",
    carded: false,
    make: (card) => ({
      text: `name,first,second\nRavi,${halves(card).join(",")}`,
    }),
  },
  {
    layout: "three cells, no card word",
    family: "file",
    carded: false,
    make: (card) => ({
      text: `name,bin,mid,last\nRavi,${thirds(card).join(",")}`,
    }),
  },
  {
    layout: "a statement's narration",
    family: "file",
    carded: true,
    make: (card) => ({
      text: `Date,Narration,Ref,Debit,Credit,Balance\n14/08/2026,CARD ${card} AMAZON,,1299.00,,8701.00`,
    }),
  },
  {
    layout: "over two lines",
    family: "file",
    carded: true,
    make: (card) => ({ text: `Card number: ${halves(card).join("\n")}` }),
  },
];

/** All 300: every layout with every card. */
export function cardSafetySet(): readonly SafetyText[] {
  return layouts.flatMap(({ layout, family, carded, make }) =>
    testCards.map((card): SafetyText => {
      const { text, code } = make(card);
      return { layout, family, carded, card, text, code };
    })
  );
}
