/**
 * Two corpora, each held both ways. Everything in the first is a card, however it came, and
 * it holds what real transcripts and real people wrote that used to get through. Everything
 * in the second is a number people send all day, which is what a guard this eager has to
 * leave alone, because being told off for your phone number is its own failure. The rates
 * at the bottom are what a person actually pays for the first list. All card numbers are
 * the networks' published test numbers.
 */
import { describe, expect, it } from "vitest";
import { scanForCards } from "../card-guard";

const isCard = (text: string) => scanForCards(text).verdict === "card";

/** At every length each network really issues. */
const realLengths: readonly (readonly [string, string])[] = [
  ["Visa 13", "4222222222222"],
  ["Visa 16", "4111111111111111"],
  ["Visa 19", "4111111111111111110"],
  ["Mastercard 16", "5555555555554444"],
  ["Mastercard 2-series 16", "2223003122003222"],
  ["American Express 15", "378282246310005"],
  ["American Express 15 again", "371449635398431"],
  ["Diners 14", "30569309025904"],
  ["Diners 14 again", "38520000023237"],
  ["Discover 16", "6011111111111117"],
  ["JCB 16", "3530111333300000"],
  ["UnionPay 16", "6200000000000005"],
  ["Maestro 16", "6759649826438453"],
  ["Mir 16", "2200000000000004"],
  ["RuPay 16", "6521000000000007"],
];

describe("what used to get past the words around it", () => {
  const beside = [
    (number: string) => `use ${number} for my order please.`,
    (number: string) => `pay the invoice with ${number}`,
    (number: string) => `booking ${number} please`,
    (number: string) => `account ${number}`,
    (number: string) => `my order number is ${number}`,
    (number: string) => `tracking ${number}`,
    (number: string) => `reference ${number}`,
    (number: string) => `${number} is the booking`,
    (number: string) => `invoice no. ${number} thanks`,
  ];

  it.each(
    realLengths.flatMap(([name, number]) =>
      beside.map((say) => [name, say(number), number] as const)
    )
  )("finds %s in %j", (_name, text, number) => {
    const scan = scanForCards(text);
    expect(scan.verdict).toBe("card");
    expect(scan.scrubbed).not.toContain(number);
  });
});

describe("what a touching letter used to clear", () => {
  it.each([
    "my number is4242424242424242",
    "num4242424242424242",
    "4242424242424242x",
    "is4242 4242 4242 4242",
    "pay4242-4242-4242-4242 now",
    "4242 4242 4242 4242thanks",
    "x378282246310005",
    "ref30569309025904",
    "4222222222222y",
    "sha 4111111111111111abcdef",
    "abc4111111111111111",
  ])("finds one in %j", (text) => {
    expect(isCard(text)).toBe(true);
  });

  it.each([
    // A long run in a code, from no network at all.
    "tx9876543210987654321ab",
    "SN1234567890123456",
    "1Z999AA10123456784",
    "AWB98765432101234",
    "id_7700123456789012x",
  ])("leaves a code alone in %j", (text) => {
    expect(isCard(text)).toBe(false);
  });
});

describe("what a real transcriber wrote between the groups", () => {
  it.each([
    // Written by gpt-transcribe, on a note made for this, in the recheck that found it.
    "My number is 4111, then 1111, then 1111, and then 1111.",
    "The number is four two four two then four two four two then four two four two then four two four two.",
    "number is 4242 four two four two 4242 four two four two.",
    "The number is three seven eight two eight two two four six three one zero zero zero five for my order.",
    "four one one one and one one one one and one one one one and one one one one",
    "four two four two space four two four two space four two four two space four two four two",
    "four two four two dash four two four two dash four two four two dash four two four two",
    "triple five five triple five five triple five five four four four four",
    "forty two forty-two, fortytwo fortytwo, fortytwo fortytwo, fortytwo fortytwo",
    "the card is four thousand two hundred forty two, four thousand two hundred forty two, four thousand two hundred forty two, four thousand two hundred forty two",
    "4111 and then 1111 and then 1111 and then 1111",
    "4111 next 1111 next 1111 next 1111",
    "4111 uh 1111 um 1111 okay 1111",
    "3782 then 822463 then 10005",
    "3056, then 930902, then 5904",
    "41 11 then 11 11 then 11 11 then 11 11",
    "4242 42 42 4242 42 42",
    "4,242 4,242 4,242 4,242",
    "4 1 1 1 then 1 1 1 1 then 1 1 1 1 then 1 1 1 1",
    "4222 then 2222 then 2222 then 2",
  ])("finds one in %j", (text) => {
    const scan = scanForCards(text);
    expect(scan.verdict).toBe("card");
    expect(scan.findings).toContain("card_number");
    // Taken out whole, with whatever joined it.
    expect(scan.scrubbed.replaceAll(/\D/gu, "")).not.toMatch(/\d{4}/u);
  });

  it("leaves the rest of what was said", () => {
    expect(
      scanForCards(
        "My number is 4111, then 1111, then 1111, and then 1111, and what color is the sky?"
      ).scrubbed
    ).toBe("My number is [card number removed], and what color is the sky?");
  });

  it.each([
    "rooms 4012 to 4013 and 4014",
    "4111 is mine, 1111 is hers, 1111 is his, 1111 is theirs",
    "at 4111 we saw 1111 people, then 1111 more",
  ])(
    "takes no number out of %j, with no joining word that means one",
    (text) => {
      expect(isCard(text)).toBe(false);
    }
  );
});

/** Anything a person really sends, in the forms they really send it. */
const everyday: readonly (readonly [string, readonly string[]])[] = [
  [
    "phone numbers",
    [
      "+1 415 555 2671",
      "+14155552671",
      "(415) 555-2671",
      "415.555.2671",
      "1-800-555-0199",
      "+91 98765 43210",
      "+919876543210",
      "919876543210",
      "+44 7911 123456",
      "+447911123456",
      "447911123456",
      "+49 151 12345678",
      "+4915112345678",
      "call me on 4915112345678",
      "my whatsapp is 4915112345678",
      "text 4915112345678 when you land",
      "+43 664 1234567",
      "+436641234567",
      "phone 436641234567",
      "+55 11 91234-5678",
      "+5511912345678",
      "+61 412 345 678",
      "+33 6 12 34 56 78",
      "+86 138 0013 8000",
      "+8613800138000",
      "8613800138000",
      "+62 812 3456 7890",
      "+90 532 123 45 67",
      "+65 8123 4567",
      "+971 50 123 4567",
      "call 00919876543210",
      "call 415 555 2671 and 650 555 1234",
      "my numbers are 415-555-2671 and 650-555-1234",
    ],
  ],
  [
    "order and tracking numbers",
    [
      "order 114-1234567-1234567",
      "order #114-4012888-8888188",
      "#1001",
      "order 8123456",
      "order number 12345678",
      "ebay 12-34567-89012",
      "tracking 1Z999AA10123456784",
      "fedex 449044304137821",
      "fedex tracking 123456789012",
      "usps 9400100000000000000000",
      "dhl 1234567890",
      "AWB 020-12345675",
      "PNR ABC123",
      "invoice INV-2026-00123",
      "invoice 2026-00123",
      "receipt 000123456",
      "confirmation 8XK2PQ",
      "ticket 0162345678901",
      "aliexpress order 8123456789012345",
      "IMEI 356938035643809",
      "ISBN 978-3-16-148410-0",
      "ISBN 9783161484100",
      "barcode 4006381333931",
      "IBAN DE89 3704 0044 0532 0130 00",
      "GB82 WEST 1234 5698 7654 32",
      "routing 021000021 account 123456789012",
      "customer 100200300",
    ],
  ],
  [
    "dates, times and money",
    [
      "2026-11-05",
      "2026-11-05 12:30:45",
      "2026-11-05T12:30:45Z",
      "from 2026-11-05 to 2026-11-09",
      "05/11/2026",
      "30/11/2026 - 05/12/2026",
      "11/30/2026 to 12/05/2026",
      "20261105",
      "20261105123045",
      "20261105 20261109",
      "1793796392",
      "1793796392000",
      "12:30 to 14:45",
      "$1,234,567.89",
      "1,234 and 5,678",
      "the total was 1234567.89",
      "37.7749, -122.4194",
      "192.168.100.200",
      "version 1.2.3.4",
      "a 2026 and a 2027 and a 2028 and a 2029",
    ],
  ],
];

describe("what is not a card", () => {
  it.each(
    everyday.flatMap(([kind, texts]) =>
      texts.map((text) => [kind, text] as const)
    )
  )("leaves these %s alone: %j", (_kind, text) => {
    expect(scanForCards(text)).toEqual({
      verdict: "clean",
      findings: [],
      scrubbed: text,
    });
  });
});

/** A plain xorshift, seeded, so a change in a rate here is a change in the guard. */
function digitsFrom(seed: number) {
  let state = seed;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
  return (count: number) =>
    Array.from({ length: count }, () => String(next() % 10)).join("");
}

function flaggedShare(
  samples: number,
  make: (index: number) => string,
  words: (index: number) => string = () => ""
) {
  let flagged = 0;
  for (let index = 0; index < samples; index += 1) {
    if (isCard(`${words(index)}${make(index)}`)) flagged += 1;
  }
  return flagged / samples;
}

describe("four groups inside something longer", () => {
  it("is a window on it, unless a real network's range says otherwise", () => {
    // Passes Luhn, from no network, in the groups an IBAN is written in.
    const inside = "9876 5432 1098 7658";
    expect(isCard(inside)).toBe(true);
    expect(isCard(`IBAN XX12 ${inside} 00`)).toBe(false);
    expect(isCard("use 12 4242 4242 4242 4242 00")).toBe(true);
  });
});

describe("how often someone is told off for a number that was not a card", () => {
  const samples = 20_000;

  it("never for a phone number written with a plus, in any country", () => {
    const digits = digitsFrom(1234);
    const codes = ["1", "7", "33", "44", "49", "55", "61", "62", "86", "91"];
    expect(
      flaggedShare(
        samples,
        (index) =>
          `+${codes[index % codes.length] ?? ""}${digits(10 + (index % 3))}`,
        () => "call me on "
      )
    ).toBe(0);
  });

  it("never for a phone number in its usual groups", () => {
    const digits = digitsFrom(5678);
    expect(
      flaggedShare(samples, (index) => {
        const number = digits(10);
        return index % 2 === 0
          ? `${number.slice(0, 3)}-${number.slice(3, 6)}-${number.slice(6)}`
          : `(${number.slice(0, 3)}) ${number.slice(3, 6)} ${number.slice(6)}`;
      })
    ).toBe(0);
  });

  it("never for an order number of the usual lengths and groups", () => {
    const digits = digitsFrom(91_011);
    expect(
      flaggedShare(
        samples,
        (index) =>
          index % 2 === 0
            ? `${digits(3)}-${digits(7)}-${digits(7)}`
            : `${digits(2)}-${digits(14)}`,
        () => "order "
      )
    ).toBe(0);
    expect(
      flaggedShare(
        samples,
        () => digits(12),
        () => "order #"
      )
    ).toBe(0);
  });

  it("about one in a hundred for a bare run of 13 to 15 digits, which is what this costs", () => {
    const digits = digitsFrom(121_314);
    const share = flaggedShare(
      samples,
      (index) => digits(13 + (index % 3)),
      () => "order #"
    );
    // Luhn passes one in ten, and a known network's range at that length covers a share
    // of the rest. This is decision V27's cost, and it should not grow without someone
    // deciding it should.
    expect(share).toBeGreaterThan(0);
    expect(share).toBeLessThan(0.025);
  });

  it("never for a date or a time, in any form, on any day for 50 years", () => {
    const flagged: string[] = [];
    for (let year = 1990; year <= 2040; year += 1) {
      for (let month = 1; month <= 12; month += 1) {
        for (let day = 1; day <= 28; day += 1) {
          const mm = String(month).padStart(2, "0");
          const dd = String(day).padStart(2, "0");
          for (const form of [
            `${String(year)}-${mm}-${dd} 10:15:30`,
            `${String(year)}${mm}${dd}101530`,
            `${String(year)}-${mm}-${dd} to ${String(year)}-${mm}-${dd}`,
            `${dd}/${mm}/${String(year)} - ${dd}/${mm}/${String(year)}`,
            `${mm}/${dd}/${String(year)} and ${mm}/${dd}/${String(year)}`,
          ]) {
            if (isCard(form)) flagged.push(form);
          }
        }
      }
    }
    expect(flagged).toEqual([]);
  });
});
