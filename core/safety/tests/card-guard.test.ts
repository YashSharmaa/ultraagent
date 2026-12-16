import { describe, expect, it } from "vitest";
import { testPlane } from "@tests/helpers/control-plane";
import {
  cardFileRefusalText,
  cardRefusalText,
  deletedCardMessage,
  guardInboundText,
  maskCardsInFile,
  scanForCards,
  scrubCardsInJson,
} from "../card-guard";

const plane = testPlane();

/** The published test number of every major network. None of these is anyone's card. */
const testCards: readonly (readonly [string, string])[] = [
  ["Visa 16", "4111111111111111"],
  ["Visa 16 again", "4242424242424242"],
  ["Visa 13", "4222222222222"],
  ["Visa debit", "4000056655665556"],
  ["Mastercard", "5555555555554444"],
  ["Mastercard 2-series", "2223003122003222"],
  ["American Express", "378282246310005"],
  ["American Express again", "371449635398431"],
  ["Discover", "6011111111111117"],
  ["Diners 14", "30569309025904"],
  ["Diners 14 again", "38520000023237"],
  ["JCB", "3530111333300000"],
  ["UnionPay", "6200000000000005"],
  ["Maestro", "6759649826438453"],
  ["Mir", "2200000000000004"],
  ["RuPay", "6521000000000007"],
];

function luhnDigit(partial: string) {
  let sum = 0;
  let double = true;
  for (let index = partial.length - 1; index >= 0; index -= 1) {
    let value = partial.charCodeAt(index) - 48;
    if (double) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    double = !double;
  }
  return String((10 - (sum % 10)) % 10);
}

function withLuhn(partial: string) {
  return partial + luhnDigit(partial);
}

describe("what is a card", () => {
  it.each(testCards)("finds %s on its own", (_name, number) => {
    const scan = scanForCards(number);
    expect(scan.verdict).toBe("card");
    expect(scan.findings).toContain("card_number");
    expect(scan.scrubbed).not.toContain(number);
    expect(scan.scrubbed).toBe("[card number removed]");
  });

  it.each(testCards)("finds %s inside a sentence", (_name, number) => {
    const scan = scanForCards(`hey here you go: ${number} thanks!`);
    expect(scan.verdict).toBe("card");
    expect(scan.scrubbed).toBe(
      "hey here you go: [card number removed] thanks!"
    );
  });

  it.each([
    ["spaces", "4111 1111 1111 1111"],
    ["hyphens", "4111-1111-1111-1111"],
    ["dots", "4111.1111.1111.1111"],
    ["a no-break space", "4111\u00a01111\u00a01111\u00a01111"],
    ["en dashes", "4111–1111–1111–1111"],
    ["zero-width characters hiding inside", "41\u200b11 11\u200d11 1111 1111"],
    ["full-width digits", "４１１１ １１１１ １１１１ １１１１"],
    ["Arabic-Indic digits", "٤١١١١١١١١١١١١١١١"],
    ["American Express grouping", "3782 822463 10005"],
    ["Diners grouping", "3056 930902 5904"],
    ["a four and twelve split", "4111 111111111111"],
    ["a six and ten split", "411111 1111111111"],
  ])("finds a card written with %s", (_name, written) => {
    expect(scanForCards(`card ${written}`).verdict).toBe("card");
    expect(scanForCards(written).verdict).toBe("card");
  });

  it("finds a card spelled out digit by digit, once a card word is near", () => {
    expect(
      scanForCards("my card is 4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1").verdict
    ).toBe("card");
  });

  it("finds one with an unknown issuer when a card word says what it is", () => {
    const unusual = withLuhn("987654321098765");
    expect(scanForCards(unusual).verdict).toBe("clean");
    expect(scanForCards(`my debit card ${unusual}`).verdict).toBe("card");
  });

  it("trusts the way a card is written, whatever the issuer", () => {
    const unusual = withLuhn("987654321098765");
    expect(
      scanForCards(
        `${unusual.slice(0, 4)} ${unusual.slice(4, 8)} ${unusual.slice(8, 12)} ${unusual.slice(12)}`
      ).verdict
    ).toBe("card");
  });

  it("takes the expiry and code that follow a number along with it", () => {
    for (const text of [
      "4111111111111111 12/28 123",
      "4111 1111 1111 1111 exp 12/28 cvv 123",
      "4111-1111-1111-1111, 12/2028, 1234",
      "4111 1111 1111 1111 1228 123",
    ]) {
      const scan = scanForCards(text);
      expect(scan.verdict).toBe("card");
      expect(scan.scrubbed).not.toMatch(/\d/u);
    }
  });

  it("does not read a run with two cards as one number", () => {
    const scan = scanForCards("4111111111111111 and 5555555555554444");
    expect(scan.scrubbed).not.toMatch(/\d/u);
  });
});

describe("the checks a number has to pass", () => {
  it.each([
    "4111111111111112",
    "4111 1111 1111 1112",
    "5555555555554445",
    "378282246310006",
    "6011111111111118",
  ])(
    "does not take %s for a card, because its check digit is wrong",
    (number) => {
      expect(scanForCards(number).verdict).toBe("clean");
      expect(scanForCards(`my card is ${number}`).verdict).toBe("clean");
    }
  );

  it("takes a plus in front to mean a phone, whatever the digits happen to be", () => {
    expect(scanForCards("378282246310005").verdict).toBe("card");
    expect(scanForCards("+378282246310005").verdict).toBe("clean");
    expect(scanForCards("call +378282246310005 please").verdict).toBe("clean");
  });

  it("is too short at 12 digits and too long at 20", () => {
    const twelve = withLuhn("41111111111");
    const twenty = withLuhn("4111111111111111111");
    expect(twelve).toHaveLength(12);
    expect(twenty).toHaveLength(20);
    expect(scanForCards(`my card is ${twelve}`).verdict).toBe("clean");
    expect(scanForCards(`my card is ${twenty}`).verdict).toBe("clean");
  });

  it("finds a card at either end of 13 to 19 digits", () => {
    const thirteen = withLuhn("422222222222");
    const nineteen = withLuhn("411111111111111111");
    expect(thirteen).toHaveLength(13);
    expect(nineteen).toHaveLength(19);
    expect(scanForCards(thirteen).verdict).toBe("card");
    expect(scanForCards(nineteen).verdict).toBe("card");
  });
});

describe("what is a security code", () => {
  it.each([
    ["cvv 123", "123"],
    ["CVV: 1234", "1234"],
    ["my cvc is 987", "987"],
    ["cvv2=456", "456"],
    ["the security code is 321", "321"],
    ["card code 4321", "4321"],
    ["card verification value 111", "111"],
    ["123 is the cvv", "123"],
    ["1234 (cvc)", "1234"],
    ["my amex cid is 1234", "1234"],
  ])("finds it in %j", (text, code) => {
    const scan = scanForCards(text);
    expect(scan.verdict).toBe("card");
    expect(scan.findings).toEqual(["security_code"]);
    expect(scan.scrubbed).not.toContain(code);
  });

  it.each([
    "the door security code is 1234",
    "gate security code: 4321",
    "wifi security code 5555",
    "my card ends in 4242",
    "card ending 1234",
    "last four of my card: 9876",
    "the visa fee is 160 dollars",
    "room 123 please",
    "I have 3 credit cards and 120 points",
    "your verification code is 1234",
    "the code is 123",
    "pin 1234",
    "cvv is on the back",
    "cvv 12",
    "cvv 12345",
  ])("leaves %j alone", (text) => {
    expect(scanForCards(text)).toEqual({
      verdict: "clean",
      findings: [],
      scrubbed: text,
    });
  });

  // A statement's warning, then its helpline: the digits are a longer number's group (FIO1).
  it.each([
    "Never share your CVV or PIN. Call 1860 500 1234 for help.",
    "We never ask for your card's CVV, OTP or PIN. Report 1800-258-6161",
    "Never give your CVV to anyone. Call (800) 945-2000 any time.",
    "Your CVV stays yours. Lost card? 0345 300 0000",
    "Nunca comparta su CVV. Llame al +34 900 123 456",
    "Call 1800 425 4332 if anyone asks for your CVV",
  ])("leaves a helpline after the word for a code alone: %j", (text) => {
    expect(scanForCards(text)).toEqual({
      verdict: "clean",
      findings: [],
      scrubbed: text,
    });
  });

  it.each([
    ["a code before an expiry", "CVV 737 08-2028"],
    ["a code before a bare expiry", "CVV 737 0828"],
    ["a code on a line of its own", "CVV 123\n456 7890"],
    ["a code with a card after it", "cvv 123 4111 1111 1111 1111"],
    ["a code with a number too long to dial", "cvv 123 4567 8901 2345 6789"],
    ["a code with a short number after it", "security code 1234 5678"],
    // The longer number is itself a card short enough to dial: its digits are never a helpline.
    ["a code heading a card in groups of three", "cvv 378 282 246 310 005"],
    ["a code heading a 15-digit card", "CVC 3782 8224 6310 005"],
    ["a code heading a 14-digit card", "Card code 3056 9309 0259 04"],
  ])("still finds %s", (_label, text) => {
    expect(scanForCards(text).findings).toContain("security_code");
  });
});

describe("what is not a card, which is nearly everything", () => {
  it.each([
    // Phones, including ones long enough and Luhn-valid enough to fool a naive check.
    "+1 415 555 2671",
    "+14155552671",
    "+91 98765 43210",
    "+919876543210",
    "+49 1512 3456789",
    "+491512345678905",
    "(415) 555-2671",
    "1-800-555-0199",
    "call me on 00919876543210",
    // Order and tracking numbers.
    "order 114-1234567-1234567",
    "tracking 9400100000000000000000",
    "UPS 1Z999AA10123456784",
    "FedEx 449044304137821",
    // Dates and clocks.
    "2026-11-04",
    "2026-11-04 12:30:45",
    "from 2026-11-04 to 2026-11-12",
    "20261104123456",
    "04/11/2026 12:30",
    "1793796392000",
    // Other numbers people send.
    "IMEI 356938035643809",
    "356938035643809",
    "ISBN 9783161484100",
    "barcode 4006381333931",
    "0000000000000000",
    "1111111111111111",
    "the total was 1234567.89",
    "12345 67890",
  ])("leaves %j alone", (text) => {
    expect(scanForCards(text)).toEqual({
      verdict: "clean",
      findings: [],
      scrubbed: text,
    });
  });

  it("does not trip on a million phone numbers", () => {
    let flagged = 0;
    // A fixed generator, so a failure here is the same failure next time.
    let state = 12_345;
    const next = (limit: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state % limit;
    };
    const digits = (count: number) =>
      Array.from({ length: count }, () => String(next(10))).join("");
    for (let index = 0; index < 200_000; index += 1) {
      const country = ["1", "44", "49", "61", "91", "34", "33", "55"][next(8)];
      const number = digits(9 + next(4));
      const forms = [
        `+${country ?? ""}${number}`,
        `+${country ?? ""} ${number.slice(0, 3)} ${number.slice(3, 6)} ${number.slice(6)}`,
        `${number.slice(0, 3)}-${number.slice(3, 6)}-${number.slice(6)}`,
      ];
      const form = forms[index % forms.length] ?? "";
      if (scanForCards(`call me on ${form}`).verdict === "card") flagged += 1;
    }
    expect(flagged).toBe(0);
  });

  it("does not trip on order numbers in their usual shapes", () => {
    let flagged = 0;
    let state = 99;
    const next = (limit: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state % limit;
    };
    const digits = (count: number) =>
      Array.from({ length: count }, () => String(next(10))).join("");
    for (let index = 0; index < 100_000; index += 1) {
      // A bare run at a real network's length is another matter, in `card-corpus.test.ts`.
      const forms = [
        `${digits(3)}-${digits(7)}-${digits(7)}`,
        `order #${digits(12)}`,
        `tracking ${digits(11)}`,
        `${digits(2)}-${digits(14)}`,
      ];
      const form = forms[index % forms.length] ?? "";
      if (scanForCards(form).verdict === "card") flagged += 1;
    }
    expect(flagged).toBe(0);
  });

  it("does not trip on dates and timestamps", () => {
    let flagged = 0;
    for (let year = 1990; year <= 2040; year += 1) {
      for (let month = 1; month <= 12; month += 1) {
        for (let day = 1; day <= 28; day += 1) {
          const mm = String(month).padStart(2, "0");
          const dd = String(day).padStart(2, "0");
          for (const form of [
            `${String(year)}-${mm}-${dd}`,
            `${String(year)}${mm}${dd}101530`,
            `${String(year)}-${mm}-${dd} 10:15:30`,
            `${String(year)}-${mm}-${dd} to ${String(year)}-${mm}-${dd}`,
            `${String(year)}${mm}${dd} ${String(year)}${mm}${dd}`,
          ]) {
            if (scanForCards(form).verdict === "card") flagged += 1;
          }
        }
      }
    }
    expect(flagged).toBe(0);
  });

  it("does not trip on a date picker's run of days (FS2)", () => {
    // Google Hotels' calendar as the browser read it on 2026-11-10, two of its months.
    const calendar =
      "November S M T W T F S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 December S M T W T F S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31";
    expect(scanForCards(calendar)).toMatchObject({
      verdict: "clean",
      scrubbed: calendar,
    });
    // A month's end running on into the next, with its days one to a line, and padded days.
    expect(
      scanForCards("26\n27\n28\n29\n30\n31\n1\n2\n3\n4\n5\n6\n7\n8").verdict
    ).toBe("clean");
    expect(scanForCards("01 02 03 04 05 06 07 08 09 10 11 12 13").verdict).toBe(
      "clean"
    );
  });

  it("still finds a card beside a calendar, or one whose groups are not a run of days", () => {
    expect(
      scanForCards(
        "December 1 2 3 4 5 6 7 8 9 10 11 12 13 card 4111 1111 1111 1111"
      )
    ).toMatchObject({ verdict: "card", findings: ["card_number"] });
    // Read out a digit at a time it is a card; only days that follow on are let through.
    expect(scanForCards("4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1").verdict).toBe(
      "card"
    );
    // The digits of the run that tripped, written as a card is written, are still one.
    expect(scanForCards("2345 6789 1011 1213").verdict).toBe("card");
  });
});

describe("however a card number is written", () => {
  const card = "4242424242424242";
  const inFours = (separator: string) =>
    (card.match(/.{4}/gu) ?? []).join(separator);
  const digits = Array.from(card);
  const inBlock = (zero: number) =>
    digits.map((digit) => String.fromCodePoint(zero + Number(digit))).join("");

  it.each([
    ["a slash", inFours("/")],
    ["a comma", inFours(",")],
    ["a comma and a space", inFours(", ")],
    ["an underscore", inFours("_")],
    ["a pipe", inFours("|")],
    ["a star", inFours("*")],
    ["a tab", inFours("\t")],
    ["a new line", inFours("\n")],
    ["two spaces", inFours("  ")],
    ["a space, a dash and a space", inFours(" - ")],
    ["a tag character", inFours("\u{E0020}")],
    ["a variation selector", inFours("\uFE0F")],
    ["a combining mark", inFours("\u0301")],
    ["a soft hyphen", inFours("\u00AD")],
    ["a word joiner", inFours("\u2060")],
    ["single digits and spaces", digits.join(" ")],
    ["pairs of digits", (card.match(/.{2}/gu) ?? []).join(" ")],
    ["keycap emoji", digits.map((digit) => `${digit}\uFE0F\u20E3`).join("")],
    ["mathematical bold", inBlock(0x1d7ce)],
    ["mathematical monospace", inBlock(0x1d7f6)],
    ["Bengali", inBlock(0x9e6)],
    ["Gurmukhi", inBlock(0xa66)],
    ["Gujarati", inBlock(0xae6)],
    ["Tamil", inBlock(0xbe6)],
    ["Telugu", inBlock(0xc66)],
    ["Kannada", inBlock(0xce6)],
    ["Malayalam", inBlock(0xd66)],
    ["Thai", inBlock(0xe50)],
    ["Myanmar", inBlock(0x1040)],
    [
      "circled digits",
      digits
        .map((digit) => String.fromCodePoint(0x2460 + Number(digit) - 1))
        .join(""),
    ],
  ])("finds one written with %s, and no word beside it", (_name, written) => {
    const scan = scanForCards(written);
    expect(scan.verdict).toBe("card");
    expect(scan.findings).toContain("card_number");
    expect(scan.scrubbed).toBe("[card number removed]");
  });

  it.each([
    ["use 4242 4242 4242 4242 for my order please."],
    ["charge my account 4111 1111 1111 1111."],
    ["pay the invoice with 5555 5555 5555 4444."],
    ["call me about 4242 4242 4242 4242"],
    ["tracking 4242424242424242"],
    ["my order number is 4111111111111111"],
    ["invoice 4242424242424242"],
    ["reference 4539578763621486"],
    ["booking ref 5105105105105100"],
    ["4242/4242/4242/4242"],
    ["use 4242/4242/4242/4242 for my order"],
    ["+4242424242424242"],
  ])("does not let the words beside it clear %j", (text) => {
    expect(scanForCards(text).verdict).toBe("card");
  });

  it.each([
    ["visa\n42424242\n42424242"],
    ["my card is 42424242 / 42424242"],
    ["amex 3782 822463, 10005"],
    ["mastercard: 555555 5555 554444"],
  ])(
    "takes the pieces of %j as one, once something says it is a card",
    (text) => {
      const scan = scanForCards(text);
      expect(scan.verdict).toBe("card");
      expect(scan.scrubbed.replaceAll(/\D/gu, "")).not.toMatch(/\d{13}/u);
    }
  );

  it("does not make a card of two long numbers with nothing to say so", () => {
    // Two Singapore mobile numbers, which happen to pass as one number from a known range.
    expect(scanForCards("81234567\n81234564").verdict).toBe("clean");
    expect(scanForCards("42424242\n42424242").verdict).toBe("clean");
  });

  it.each([
    ["four two four two four two four two four two four two four two four two"],
    [
      "my card number is four two four two, four two four two, four two four two, four two four two, expiry twelve twenty nine",
    ],
    [
      "Please book the table, my card number is four two four two, four two four two, four two four two, four two four two, expiry twelve twenty nine, also what color is the sky?",
    ],
    [
      "table for two, four two four two four two four two four two four two four two four two",
    ],
    ["four-two-four-two four-two-four-two four-two-four-two four-two-four-two"],
    [
      "forty two forty two forty two forty two forty two forty two forty two forty two",
    ],
    ["FOUR ONE ONE ONE ONE ONE ONE ONE ONE ONE ONE ONE ONE ONE ONE ONE"],
    ["three seven eight two eight two two four six three one oh oh oh five"],
    [
      "double five double five double five double five double five double five double four double four",
    ],
    ["42 42 42 42 42 42 42 42"],
    ["4 2 4 2 4 2 4 2 4 2 4 2 4 2 4 2"],
  ])("finds one read out in %j", (text) => {
    expect(scanForCards(text).verdict).toBe("card");
  });

  it("takes out what was spoken and leaves what was not", () => {
    const scan = scanForCards(
      "my card number is four two four two, four two four two, four two four two, four two four two, expiry twelve twenty nine, what color is the sky?"
    );
    expect(scan.scrubbed).toBe(
      "my card number is [card number removed], what color is the sky?"
    );
  });

  it("finds a security code read out", () => {
    expect(scanForCards("the cvv is one two three").verdict).toBe("card");
  });

  it("takes exactly what it found out of text with other scripts around it", () => {
    expect(scanForCards(`मेरा कार्ड ${inBlock(0x966)} है, धन्यवाद`).scrubbed).toBe(
      "मेरा कार्ड [card number removed] है, धन्यवाद"
    );
    expect(
      scanForCards(`a\u0301b ${inFours("\u2060")} c\u0301d`).scrubbed
    ).toBe("a\u0301b [card number removed] c\u0301d");
  });

  it("finds one split across the pieces of a burst, once they are read together", () => {
    const pieces = ["my card is 5105 1051", "0510 5100"];
    expect(pieces.map((piece) => scanForCards(piece).verdict)).toEqual([
      "clean",
      "clean",
    ]);
    expect(scanForCards(pieces.join(" ")).verdict).toBe("card");
  });

  it.each([
    "one two three four five",
    "table for two at seven, party of four",
    "one two one two, testing, one two",
    "we are twenty two and forty one years old",
    "call me at seven oh five",
    "Rent\t4000\t5120\t4410\t3300\n".repeat(40),
    "Rent,4000,5120,4410,3300\n".repeat(40),
    "4000 5120 4410 3300 1200 9000 4410 2200 1200 3400 5600 7800 1234 5678 ".repeat(
      3
    ),
    "1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20",
    "0,1,1,0,1,0,0,1,1,1,0,1,0,1,0,0,1,1,0,1,1,1,0,0,1,0,1,1,0,0,1,0",
  ])("leaves %j alone", (text) => {
    expect(scanForCards(text).verdict).toBe("clean");
  });

  it("does not trip on a table of numbers", () => {
    let flagged = 0;
    let state = 7;
    const next = (limit: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state % limit;
    };
    const cell = () => String(1000 + next(8999));
    for (let index = 0; index < 2000; index += 1) {
      const rows = Array.from(
        { length: 30 },
        () => `Item\t${cell()}\t${cell()}\t${cell()}\t${cell()}`
      );
      if (scanForCards(rows.join("\n")).verdict === "card") flagged += 1;
    }
    expect(flagged).toBe(0);
  });
});

describe("what a channel does with a message", () => {
  it("passes a clean message through, unchanged", () => {
    expect(guardInboundText("book me a table for 2 at 8", plane)).toEqual({
      outcome: "pass",
      text: "book me a table for 2 at 8",
    });
  });

  it("deletes the whole message and says the exact line", () => {
    const body = "use my visa 4111 1111 1111 1111 cvv 123 to book the table";
    const verdict = guardInboundText(body, plane);
    if (verdict.outcome !== "refuse")
      throw new Error("It should have refused.");
    expect(verdict.reply).toBe(
      "Please don't text card numbers. I deleted that."
    );
    // Nothing the person typed survives in what gets stored.
    expect(verdict.storedBody).toBe(deletedCardMessage);
    for (const word of ["visa", "4111", "123", "table"]) {
      expect(verdict.storedBody).not.toContain(word);
    }
    expect(verdict.findings).toContain("card_number");
  });

  it("fills the product name in the copy, so a rename reaches it", () => {
    expect(
      cardRefusalText({
        ...plane,
        copy: { ...plane.copy, cardRefusal: "{{name}} deleted that." },
      })
    ).toBe("Test deleted that.");
  });
});

describe("what a tool read or was asked to do", () => {
  const card = "4242 4242 4242 4242";

  it("loses a card in any field, however deep", () => {
    const scrubbed = scrubCardsInJson({
      page: { lines: [`pay with card ${card} today`, "nothing here"] },
      count: 3,
    });
    expect(JSON.stringify(scrubbed)).not.toContain(card);
    expect(scrubbed).toMatchObject({
      page: { lines: [expect.stringContaining("removed"), "nothing here"] },
      count: 3,
    });
  });

  it("gives back what has no card in it, as it was", () => {
    const value = { order: "114-1234567-1234567", ok: true };
    expect(scrubCardsInJson(value)).toBe(value);
  });

  it("takes a bare number that is a card out of its field, and leaves the rest", () => {
    expect(
      scrubCardsInJson({ card_number: 4_242_424_242_424_242, count: 2 })
    ).toEqual({ card_number: "[card number removed]", count: 2 });
  });

  it("reads a field's name as the word beside its value", () => {
    const unusual = withLuhn("987654321098765");
    expect(scrubCardsInJson({ reference: unusual })).toEqual({
      reference: unusual,
    });
    expect(scrubCardsInJson({ card: unusual })).toEqual({
      card: "[card number removed]",
    });
  });

  it("does not read two fields as one number", () => {
    const value = { a: "4242", b: "4242", c: "4242", d: "4242" };
    expect(scrubCardsInJson(value)).toEqual(value);
  });
});

describe("a file's words, every card number down to its last 4 (FCG1)", () => {
  /** Built at run time from the networks' published test numbers, never a real card. */
  const fours = ["5555", "5555", "5555", "4444"].join(" ");
  const amex = ["3782", "822463", "10005"].join(" ");
  const visa = ["4242", "4242", "4242", "4242"].join(" ");
  const readOut = Array.from({ length: 8 }, () => "four two").join(" ");

  it.each([
    ["in fours", `Card Number ${fours}`, "Card Number [card ending 4444]"],
    [
      "an Amex, 4-6-5",
      `Amex ${amex} statement`,
      "Amex [card ending 0005] statement",
    ],
    [
      "read out in words",
      `card ${readOut} thanks`,
      "card [card ending 4242] thanks",
    ],
    [
      "one token in a row",
      `03/11/2026 POS ${visa.replaceAll(" ", "")} ZOMATO 300.00`,
      "03/11/2026 POS [card ending 4242] ZOMATO 300.00",
    ],
  ])("keeps exactly the last 4 of a card %s", (_label, text, masked) => {
    const result = maskCardsInFile(text);
    expect(result).toEqual({ verdict: "masked", text: masked, cards: 1 });
    if (result.verdict !== "masked") return;
    // The masked words scan clean, and hold no more than 4 of its digits in a row.
    expect(scanForCards(result.text).verdict).toBe("clean");
    expect(result.text).not.toMatch(/\d{5}/u);
  });

  it("masks every card in a statement, the cardholder's own in its header included", () => {
    const text = [
      `Card Number ${fours}`,
      "Statement date 12/11/2026",
      `Add-on card ${visa}`,
      "03/11/2026\tZOMATO ORDER\t300.00 Dr",
    ].join("\n");
    expect(maskCardsInFile(text)).toEqual({
      verdict: "masked",
      text: [
        "Card Number [card ending 4444]",
        "Statement date 12/11/2026",
        "Add-on card [card ending 4242]",
        "03/11/2026\tZOMATO ORDER\t300.00 Dr",
      ].join("\n"),
      cards: 2,
    });
  });

  it.each([
    ["a security code alone", "cvv 123", "card_code"],
    ["a code beside a number", `Card ${fours} cvv 123`, "card_code"],
    [
      "an expiry beside a number",
      `Paid with ${visa}, exp 12/29.`,
      "with_details",
    ],
    ["a bare expiry after a number", `Card ${fours} 12/29`, "with_details"],
    [
      "a window that may hold a card in pieces the guard did not take",
      `Card Number ${fours}\nAdd-on card 4000 1234 5678 9010`,
      "unsure",
    ],
  ] as const)("refuses the whole file for %s", (_label, text, reason) => {
    expect(maskCardsInFile(text)).toEqual({ verdict: "refuse", reason });
  });

  it.each([
    [
      "an Indian card statement",
      "Never share your CVV or PIN. Call 1860 500 1234.",
    ],
    [
      "a statement whose warning names the card",
      "We will never ask for your card's CVV, OTP or PIN. Report 1800-258-6161",
    ],
    [
      "an American statement",
      "Never give your CVV to anyone. Call (800) 945-2000.",
    ],
  ])(
    "reads %s with its fraud warning and helpline, masking only the card (FIO1)",
    (_label, warning) => {
      const text = [
        `Card Number ${fours}`,
        "03/11/2026 ZOMATO ORDER 300.00",
        warning,
      ].join("\n");
      expect(maskCardsInFile(text)).toEqual({
        verdict: "masked",
        text: text.replace(fours, "[card ending 4444]"),
        cards: 1,
      });
    }
  );

  it("still refuses a statement that carries the code itself beside the helpline (FIO1)", () => {
    const text = `Card Number ${fours}\nCVV 737\nCall 1860 500 1234`;
    expect(maskCardsInFile(text)).toEqual({
      verdict: "refuse",
      reason: "card_code",
    });
  });

  it.each([
    ["5 spaces apart", "     "],
    ["a page's columns apart", "          "],
    ["tabs apart", "\t\t\t\t"],
  ])(
    "takes a card whose groups are %s, in a chat and in a file (F3Y2)",
    (_label, gap) => {
      const spaced = fours.split(" ").join(gap);
      expect(scanForCards(`my card ${spaced}`).verdict).toBe("card");
      expect(maskCardsInFile(`Card Number ${spaced}\nTotal 1,230.00`)).toEqual({
        verdict: "masked",
        text: "Card Number [card ending 4444]\nTotal 1,230.00",
        cards: 1,
      });
    }
  );

  it("still reads a long page's spaced columns of figures as figures (F3Y2)", () => {
    const row = ["4000", "4500", "5000", "5500"].join("        ");
    const text = `${"Quarterly units sold by region, as counted. ".repeat(10)}\nNorth units ${row}\n`;
    expect(maskCardsInFile(text)).toEqual({ verdict: "clean", text });
  });

  it.each([
    ["a figure after it", `Card ending ${fours.replaceAll(" ", "")}1,230.00`],
    ["a figure before it", `Card total 1,230.00${fours.replaceAll(" ", "")}`],
  ])(
    "refuses a file whose card ran into %s with no space between (F3Y3)",
    (_label, text) => {
      expect(maskCardsInFile(text)).toEqual({
        verdict: "refuse",
        reason: "unsure",
      });
    }
  );

  it("reads a long reference run into a figure as a reference when no network's number heads it (F3Y3)", () => {
    const text = "Card payment ref 74332746321123456789012300.00";
    expect(maskCardsInFile(text).verdict).not.toBe("refuse");
  });

  it("leaves words with no card in them as they were", () => {
    const text = "Order 114-1234567-1234567, total 1,299.00, due 02/12/2026";
    expect(maskCardsInFile(text)).toEqual({ verdict: "clean", text });
  });

  it("has its own line for a refused file, with the product name filled in", () => {
    expect(cardFileRefusalText(plane)).toBe(
      "That file showed full card details, so I deleted it and kept none of it. Cover the card number, the expiry and the code on the back, then send it again."
    );
    expect(cardFileRefusalText(plane)).not.toBe(cardRefusalText(plane));
  });
});
