/**
 * The card guard on statements, and the safety set it must still catch (MM-CARD-GUARD, decision
 * MD1). A bank statement's long reference beside a card word used to be joined to the amount
 * after it across a cell, so the row lost its amount and every cell after it moved one column
 * left: a −1,299 debit read as a +8,701 deposit. Now the reference alone goes, and the row keeps
 * its figures. What the guard caught before, in a chat line, a transcriber's words or a file, it
 * still catches. All card numbers are the networks' published test numbers.
 */
import { describe, expect, it } from "vitest";
import { readTransactions } from "../../documents/ledger";
import { asItReads, scanForCards } from "../card-guard";
import { cardSafetySet } from "./card-safety-set";

/** Whether the card's digits can still be read in what the guard delivers. */
function delivered(text: string, card: string) {
  return asItReads(scanForCards(text).scrubbed)
    .replaceAll(/\D/gu, "")
    .includes(card);
}

/** Whether a code is still there, written whole or a digit at a time. */
function codeKept(text: string, code: string) {
  const written = new RegExp(
    `(?<!\\d)${code.split("").join("[ ,-]?")}(?!\\d)`,
    "u"
  );
  return written.test(asItReads(scanForCards(text).scrubbed));
}

/**
 * Where the guard has never caught a card, before these edits or after: a transcriber's thousands
 * grouping with no card word near it, and a number split over a file's cells with none. A fix
 * that catches one moves it to the list above, and the false flags it costs on statements are
 * measured first.
 */
const knownGaps = new Set([
  "thousands grouping, no card word",
  "two cells, no card word",
  "three cells, no card word",
]);

const set = cardSafetySet();

describe("the widened safety set: 300 texts, 15 test numbers written 20 ways", () => {
  it("holds 300 texts across chat, voice and files", () => {
    expect(set).toHaveLength(300);
    expect(new Set(set.map((item) => item.layout)).size).toBe(20);
  });

  it.each(
    set
      .filter((item) => !knownGaps.has(item.layout))
      .map((item) => [item.layout, item.text, item] as const)
  )("catches %s: %j", (_layout, text, item) => {
    expect(scanForCards(text).verdict).toBe("card");
    expect(delivered(text, item.card)).toBe(false);
    expect(item.code !== undefined && codeKept(text, item.code)).toBe(false);
  });

  it.fails.each(
    set
      .filter((item) => knownGaps.has(item.layout))
      .map((item) => [item.layout, item.text, item] as const)
  )("a known gap, %s: %j", (_layout, text, item) => {
    expect(delivered(text, item.card)).toBe(false);
  });
});

const header =
  "Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.,Closing Balance";

/** The rows the ledger reads, as date, amount and balance. */
function readRows(text: string) {
  return (readTransactions(text)?.transactions ?? []).map((row) => [
    row.date,
    row.amount,
    row.balance ?? null,
  ]);
}

/** The review's seeded rows (mulberry32), inside a header and 12 rows of rent. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const rent = Array.from(
  { length: 12 },
  (_, index) =>
    `${String(index + 1).padStart(2, "0")}/07/2026,NEFT RENT PAYMENT,,${(20_000 + index).toFixed(2)},,${(90_000 - index * 1000).toFixed(2)}`
);

function digitsOf(random: () => number, count: number) {
  return Array.from({ length: count }, (_, index) =>
    String(
      index === 0 ? 1 + Math.floor(random() * 9) : Math.floor(random() * 10)
    )
  ).join("");
}

function amountOf(random: () => number) {
  return (100 + Math.floor(random() * 990_000) / 100).toFixed(2);
}

describe("a statement keeps its figures when a reference looks like a card", () => {
  it("reads a flagged POS row as the debit it is, not its balance as a deposit (R17e)", () => {
    const statement = [
      header,
      "01/08/2026,OPENING BALANCE,,,,10000.00",
      "03/08/2026,POS DEBIT AMAZON,0000809689918351,1299.00,,8701.00",
      "13/08/2026,NEFT SALARY ACME,,,50000.00,58701.00",
    ].join("\n");
    const scan = scanForCards(statement);
    expect(scan.verdict).toBe("card");
    expect(scan.scrubbed).toContain(
      "POS DEBIT AMAZON,[card number removed],1299.00,,8701.00"
    );
    expect(readRows(scan.scrubbed)).toEqual(readRows(statement));
  });

  it("keeps a deposit, a debit, a balance and the next row's date (R17d)", () => {
    const statement = [
      header,
      "01/08/2026,OPENING BALANCE,,,,10000.00",
      "02/08/2026,UPI CREDIT RAVI,501997512310,,500.00,10500.00",
      "03/08/2026,POS DEBIT AMAZON,0000809689918351,1299.00,,9201.00",
      "04/08/2026,NEFT SALARY ACME,,,50000.00,59201.00",
      "05/08/2026,UPI-SWIGGY-600000023758,,412.00,,58789.00",
    ].join("\n");
    expect(readRows(scanForCards(statement).scrubbed)).toEqual(
      readRows(statement)
    );
  });

  it("never takes an amount with paise as an expiry or a code, nor a date as an expiry", () => {
    // 1299 reads as the expiry 12/99 and 1399 as a code; 02/08 is the start of a date.
    for (const after of ["1299.00", "1399.00", "02/08/2026"]) {
      const scan = scanForCards(`card 4111111111111111,${after}`);
      expect(scan.scrubbed).toBe(`card [card number removed],${after}`);
    }
    // A real expiry and code after a card still go.
    expect(scanForCards("card 4111111111111111,12/27,123").scrubbed).toBe(
      "card [card number removed]"
    );
    expect(scanForCards("card 4111111111111111 1227 123").scrubbed).toBe(
      "card [card number removed]"
    );
  });

  // A 16-digit reference that is a card by its digits is still taken out, the reference alone.
  // A 12-digit UPI reference is no card, and joined to the amount after it, it made one on one
  // row in five when its leading digits fell in a network's range (63 is Maestro's).
  const rowKinds: readonly (readonly [
    string,
    "some flagged" | "none flagged",
    (random: () => number) => string,
  ])[] = [
    [
      "a 16-digit reference beside POS DEBIT",
      "some flagged",
      (random) =>
        `14/08/2026,POS DEBIT AMAZON,${digitsOf(random, 16)},${amountOf(random)},,${amountOf(random)}`,
    ],
    [
      "a 12-digit UPI reference in a card network's range",
      "none flagged",
      (random) =>
        `14/08/2026,UPI CREDIT RAVI,6316${digitsOf(random, 8)},,${amountOf(random)},${amountOf(random)}`,
    ],
    [
      "the same, a withdrawal after one comma",
      "none flagged",
      (random) =>
        `14/08/2026,UPI DEBIT SWIGGY,6316${digitsOf(random, 8)},${amountOf(random)},,${amountOf(random)}`,
    ],
  ];

  it.each(rowKinds)(
    "loses no field of a row: %s (%s)",
    (_kind, flagged, make) => {
      const random = seeded(20_261_112);
      let cards = 0;
      let changed = 0;
      for (let index = 0; index < 400; index += 1) {
        const row = make(random);
        const scan = scanForCards([header, ...rent, row].join("\n"));
        if (scan.verdict !== "card") continue;
        cards += 1;
        const sent = row.split(",");
        const got = (scan.scrubbed.split("\n").at(-1) ?? "").split(",");
        const kept =
          got.length === sent.length &&
          sent.every((cell, column) => column === 2 || cell === got[column]);
        if (!kept) changed += 1;
      }
      expect(changed).toBe(0);
      expect(cards > 0).toBe(flagged === "some flagged");
    }
  );
});
