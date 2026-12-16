/**
 * One reading of numbers and days in every script, and a figure check on spoken replies
 * (MM-NUMBERS-DAYS; multimodal review 2.5, improvements 7.3 and 7.5; decisions SD5 to SD8). The
 * pass lines: "parso" reads as the day after tomorrow; Hindi amount forms 10 of 10 (R14, 0 on
 * main); misheard figures in spoken replies caught 2 of 2, with 3 of 3 controls passing (R19). The
 * proof: 600 generated expressions with known values, 600 distractors with none, 120 day phrases
 * in both scripts and 600 reply pairs. Everything here is made up ($0, no model).
 */
import { describe, expect, it } from "vitest";
import { asciiDigits, numberPhrasesIn } from "../numbers";
import { amountsIn, datesIn, figuresAgree } from "../values";
import { readsAsSaid } from "../../ports/voice";
import { judgeValue } from "../../safety/provenance";
import type { SlotEvidence } from "../../safety/provenance";

/** mulberry32, seeded so every run makes the same sets. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe("R14: the ten Hindi amount forms", () => {
  const forms: readonly (readonly [string, number])[] = [
    ["2000 रुपये", 200_000],
    ["₹२०००", 200_000],
    ["२००० रुपये", 200_000],
    ["Rs २,५००", 250_000],
    ["बिजली का बिल 2,340 रुपये है", 234_000],
    ["दो हज़ार रुपए", 200_000],
    ["do hazaar rupaye", 200_000],
    ["2 hazar rupay", 200_000],
    ["dhai hazaar rupaye", 250_000],
    ["डेढ़ लाख रुपये", 15_000_000],
  ];

  it("reads 10 of 10 in rupees, written as sent (main: 0 of 10)", () => {
    expect(
      forms.map(([text]) =>
        amountsIn(text).map(({ minor, currency }) => [minor, currency])
      )
    ).toEqual(forms.map(([, minor]) => [[minor, "INR"]]));
    expect(amountsIn("Rs २,५००")[0]?.written).toBe("Rs २,५००");
  });

  it("keeps every Latin-script form main read", () => {
    expect(
      [
        "₹32,000",
        "Rs. 2,340.00",
        "A$84.20",
        "32,000 rupees",
        "INR 1.2 lakh",
      ].map((text) =>
        amountsIn(text).map(({ minor, currency }) => [minor, currency])
      )
    ).toEqual([
      [[3_200_000, "INR"]],
      [[234_000, "INR"]],
      [[8420, "AUD"]],
      [[3_200_000, "INR"]],
      [[12_000_000, "INR"]],
    ]);
  });
});

// The generated sets ---------------------------------------------------------------------

/** Hindi words for some counts, written here from a second source, not the reader's table. */
const hindi: readonly (readonly [number, string, string])[] = [
  [1, "ek", "एक"],
  [2, "do", "दो"],
  [3, "teen", "तीन"],
  [4, "chaar", "चार"],
  [5, "paanch", "पाँच"],
  [6, "chhah", "छह"],
  [7, "saat", "सात"],
  [8, "aath", "आठ"],
  [9, "nau", "नौ"],
  [10, "das", "दस"],
  [12, "baarah", "बारह"],
  [15, "pandrah", "पंद्रह"],
  [20, "bees", "बीस"],
  [25, "pachchees", "पच्चीस"],
  [30, "tees", "तीस"],
  [40, "chaalees", "चालीस"],
  [50, "pachaas", "पचास"],
  [60, "saath", "साठ"],
  [75, "pachhattar", "पचहत्तर"],
  [80, "assi", "अस्सी"],
  [90, "nabbe", "नब्बे"],
  [99, "ninyaanve", "निन्यानवे"],
];
const englishWords: readonly (readonly [number, string])[] = [
  [1, "one"],
  [2, "two"],
  [3, "three"],
  [5, "five"],
  [7, "seven"],
  [12, "twelve"],
  [15, "fifteen"],
  [20, "twenty"],
  [25, "twenty five"],
  [40, "forty"],
  [52, "fifty-two"],
  [99, "ninety nine"],
];
const scales: readonly (readonly [number, readonly string[]])[] = [
  [100, ["sau", "सौ", "hundred"]],
  [1000, ["hazaar", "hazar", "हज़ार", "हजार", "thousand"]],
  [100_000, ["lakh", "lac", "लाख"]],
  [10_000_000, ["crore", "करोड़"]],
];
const devanagariDigits = "०१२३४५६७८९";
const inDevanagari = (text: string) =>
  text.replaceAll(/\d/gu, (digit) => devanagariDigits[Number(digit)] ?? digit);

/** A count, in one of the ways it is written, with its value. */
function countIn(random: () => number): readonly [string, number] {
  const way = Math.floor(random() * 6);
  if (way === 0) {
    const value = 1 + Math.floor(random() * 99);
    return [String(value), value];
  }
  if (way === 1) {
    const value = 1 + Math.floor(random() * 99);
    return [inDevanagari(String(value)), value];
  }
  if (way === 2 || way === 3) {
    const [value, latin, devanagari] = hindi[
      Math.floor(random() * hindi.length)
    ] ?? [1, "ek", "एक"];
    return [way === 2 ? latin : devanagari, value];
  }
  if (way === 4) {
    const [value, word] = englishWords[
      Math.floor(random() * englishWords.length)
    ] ?? [1, "one"];
    return [word, value];
  }
  const fractions: readonly (readonly [string, number])[] = [
    ["dhai", 2.5],
    ["ढाई", 2.5],
    ["dedh", 1.5],
    ["डेढ़", 1.5],
    ["saade teen", 3.5],
    ["साढ़े चार", 4.5],
    ["sava do", 2.25],
    ["paune paanch", 4.75],
  ];
  return fractions[Math.floor(random() * fractions.length)] ?? ["dhai", 2.5];
}

const currenciesAfter = [
  "रुपये",
  "रुपए",
  "rupaye",
  "rupay",
  "rupees",
  "rupiya",
] as const;
const currenciesBefore = ["₹", "Rs ", "Rs. ", "INR "] as const;
const frames = [
  "{}",
  "bill {} hai",
  "Ravi ko {} bhej dena",
  "बिजली का बिल {} है",
  "please pay {} today",
  "kul {} hue",
] as const;

/** 600 amounts with their values, in two digit scripts, three currency spellings and words. */
function expressions() {
  const random = seeded(20_261_113);
  const made = new Map<string, number>();
  while (made.size < 600) {
    const [count, value] = countIn(random);
    const scaled = random() < 0.75;
    const [size, words] = scaled
      ? (scales[Math.floor(random() * scales.length)] ?? [1000, ["hazaar"]])
      : [1, [""]];
    // A fraction or a word without a scale is not how anyone says a sum of money.
    if (!scaled && !/^\d+$|^[०-९]+$/u.test(count)) continue;
    const scaleWord = words[Math.floor(random() * words.length)] ?? "";
    const number = scaled ? `${count} ${scaleWord}` : count;
    const before = random() < 0.35;
    const written = before
      ? `${currenciesBefore[Math.floor(random() * currenciesBefore.length)] ?? "₹"}${number}`
      : `${number} ${currenciesAfter[Math.floor(random() * currenciesAfter.length)] ?? "rupaye"}`;
    const frame = frames[Math.floor(random() * frames.length)] ?? "{}";
    made.set(frame.replace("{}", written), Math.round(value * size * 100));
  }
  return [...made];
}

/** 600 texts with numbers in them and no amount. */
function distractors() {
  const random = seeded(20_261_114);
  const makers: readonly ((pick: () => number) => string)[] = [
    (pick) =>
      `mera number 98${String(10_000_000 + Math.floor(pick() * 89_999_999))} hai`,
    (pick) =>
      `call me on +91 9${String(100_000_000 + Math.floor(pick() * 899_999_999))}`,
    (pick) =>
      `${["do", "teen", "char", "paanch", "दो", "तीन"][Math.floor(pick() * 6) % 6] ?? "do"} baje milte hain`,
    (pick) => `${String(1 + Math.floor(pick() * 11))} baje aana`,
    (pick) =>
      `${["do", "teen", "paanch", "दस", "das"][Math.floor(pick() * 5) % 5] ?? "do"} log aa rahe hain`,
    (pick) =>
      `${["teen", "do", "saat", "तीन"][Math.floor(pick() * 4) % 4] ?? "teen"} din lagenge`,
    () => "file bhej do",
    () => "kaam kar do please",
    () => "usko de do",
    (pick) =>
      `meeting ${String(1 + Math.floor(pick() * 28))}/${String(1 + Math.floor(pick() * 12))}/2026 ko hai`,
    (pick) => `flat ${String(100 + Math.floor(pick() * 900))} mein rehta hoon`,
    (pick) =>
      `order ${String(10_000 + Math.floor(pick() * 89_999))} abhi tak nahi aaya`,
    (pick) =>
      `PNR ${String(1_000_000_000 + Math.floor(pick() * 8_999_999_999))}`,
    (pick) => `${String(5 + Math.floor(pick() * 25))}% GST lagta hai`,
    () => "rupaye kitne hue?",
    () => "kitne rupaye lagenge?",
    (pick) =>
      `${["2 hazar", "do hazaar", "दो हज़ार", "teen lakh"][Math.floor(pick() * 4) % 4] ?? "2 hazar"} log aaye the`,
    (pick) =>
      `${String(1 + Math.floor(pick() * 9))}:${String(10 + Math.floor(pick() * 49))} pe train hai`,
    () => "sau baat ki ek baat",
    (pick) =>
      `room ${inDevanagari(String(100 + Math.floor(pick() * 300)))} mein`,
  ];
  const made = new Set<string>();
  let turn = 0;
  while (made.size < 600) {
    const make = makers[turn % makers.length];
    turn += 1;
    if (!make) continue;
    const text = make(random);
    made.add(made.has(text) ? `${text} (${String(turn)})` : text);
  }
  return [...made];
}

describe(
  "600 amounts in every way they are written",
  { timeout: 30_000 },
  () => {
    const set = expressions();

    it("reads the exact value of 600 of 600 (the bar was 594)", () => {
      expect(set).toHaveLength(600);
      const wrong = set.filter(([text, minor]) => {
        const read = amountsIn(text);
        return read.length !== 1 || read[0]?.minor !== minor;
      });
      expect(wrong).toEqual([]);
    });

    it("reads them in both digit scripts, every currency spelling and three kinds of number word", () => {
      expect(
        set.filter(([text]) => /[०-९]/u.test(text)).length
      ).toBeGreaterThan(50);
      expect(
        set.filter(([text]) => /hazaar|hazar|lakh|lac|crore|sau/u.test(text))
          .length
      ).toBeGreaterThan(100);
      expect(
        set.filter(([text]) => /हज़ार|हजार|लाख|करोड़|सौ/u.test(text)).length
      ).toBeGreaterThan(50);
      expect(
        set.filter(([text]) =>
          /dhai|ढाई|dedh|डेढ़|saade|साढ़े|sava|paune/u.test(text)
        ).length
      ).toBeGreaterThan(30);
    });
  }
);

describe("600 texts with numbers and no amount", { timeout: 30_000 }, () => {
  it("reads no amount in any of them (one-sided 95% bound 0.50%)", () => {
    const set = distractors();
    expect(set).toHaveLength(600);
    expect(set.filter((text) => amountsIn(text).length > 0)).toEqual([]);
  });
});

describe("an amount with two readings", () => {
  it.each([
    ["mujhe de do hazaar rupaye", 200_000, 100_000],
    ["bhej do hazaar rupaye", 200_000, 100_000],
    ["दे दो हज़ार रुपये", 200_000, 100_000],
    ["kar do lakh rupaye transfer", 20_000_000, 10_000_000],
  ])("returns both readings of %s", (text, longer, shorter) => {
    expect(amountsIn(text)).toMatchObject([
      { minor: longer, orMinor: shorter, currency: "INR" },
    ]);
  });

  it("has only one when the word before is not a verb's helper", () => {
    expect(amountsIn("Ravi ko do hazaar rupaye de do")).toEqual([
      { minor: 200_000, currency: "INR", written: "do hazaar rupaye" },
    ]);
  });
});

describe("the number table", () => {
  it("never reads one spelling as two numbers", () => {
    // Every Hindi count, each spelling, reads back as itself.
    for (const [value, latin, devanagari] of hindi) {
      for (const word of [latin, devanagari]) {
        expect(
          numberPhrasesIn(asciiDigits(`${word} hazaar`).text).map(
            ({ minor }) => minor
          )
        ).toEqual([value * 100_000]);
      }
    }
  });
});

// Days ---------------------------------------------------------------------------------

/** A day of the week the phrases are said in, `offset` days on. */
function day(offset: number) {
  return `2026-11-${String(12 + offset).padStart(2, "0")}`;
}

describe("120 day phrases in both scripts", () => {
  // Thursday 12 November 2026, in India.
  const now = Date.UTC(2026, 10, 12, 6, 30);
  const phrases: readonly (readonly [string, number])[] = [
    ...[
      "kal yaad dilana",
      "kal milte hain",
      "kal subah call karna",
      "कल याद दिलाना",
      "कल मिलते हैं",
      "कल सुबह फ़ोन करना",
      "remind me tomorrow",
      "see you tomorrow",
      "tmrw at the office",
      "tomorrow is fine",
    ].flatMap((text) => [[text, 1] as const, [`${text}.`, 1] as const]),
    ...[
      "parso yaad dilana",
      "parso milte hain",
      "remind me parso, the day after tomorrow",
      "परसों याद दिलाना",
      "परसों मिलते हैं",
      "परसो आना",
      "remind me the day after tomorrow",
      "the day after tomorrow works",
      "parson aa jaana",
      "day after tomorrow, kal nahi",
    ].flatMap((text) => [[text, 2] as const, [`${text}!`, 2] as const]),
    ...[
      "aaj shaam ko",
      "aaj hi karna",
      "आज शाम को",
      "आज ही करना",
      "today please",
      "tonight at 8",
      "aaj raat",
      "आज रात",
      "do it today",
      "today itself",
    ].flatMap((text) => [[text, 0] as const, [`${text}?`, 0] as const]),
  ];
  const all = [
    ...phrases,
    ...phrases.map(([text, offset]) => [`${text} ok`, offset] as const),
  ];

  it("reads each as the day it says, the longer phrase first (main: 'parso' as tomorrow)", () => {
    expect(all).toHaveLength(120);
    const wrong = all.filter(([text, offset]) => {
      const read = datesIn(text, now, "Asia/Kolkata").map(
        (date) =>
          `${String(date.year)}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`
      );
      return read[0] !== day(offset);
    });
    expect(wrong).toEqual([]);
  });

  it("reads no day in a word that only holds one ('आजकल', nowadays)", () => {
    expect(datesIn("आजकल बहुत काम है", now, "Asia/Kolkata")).toEqual([]);
  });
});

// The figure check on spoken replies ------------------------------------------------------

describe("R19: misheard figures in a spoken reply", () => {
  it("catches 2 of 2 that the word check passes (main: 0 of 2)", () => {
    const pairs = [
      [
        "Pay 5000 rupees to Ravi on the 12th at 3 pm.",
        "Pay 50000 rupees to Ravi on the 21st at 9 pm.",
      ],
      [
        "That comes to $7,752.60, due 3 December.",
        "That comes to $9,876.60, due 13 December.",
      ],
    ] as const;
    for (const [said, heard] of pairs) {
      expect(figuresAgree(said, heard)).toBe(false);
      expect(readsAsSaid(said, heard)).toBe(false);
    }
  });

  it("passes 3 of 3 controls that differ only in the writing", () => {
    expect(figuresAgree("It's ₹5,000.", "it's 5000 rupees")).toBe(true);
    expect(figuresAgree("It's ₹5,000.", "it's five thousand rupees")).toBe(
      true
    );
    expect(figuresAgree("See you at 3 pm.", "see you at 3:00 pm")).toBe(true);
    expect(readsAsSaid("See you at 3 pm.", "see you at 3:00 pm")).toBe(true);
  });

  it("agrees across scripts, and catches a changed figure in Devanagari digits", () => {
    expect(figuresAgree("बिल ₹2,340 है", "बिल ₹२,३४० है")).toBe(true);
    expect(figuresAgree("बिल ₹2,340 है", "बिल ₹२,८४० है")).toBe(false);
    expect(figuresAgree("kal 3 baje", "कल 3 baje")).toBe(true);
  });
});

/** A day of a reply, in one of the ways it is written. */
function writeDay(date: number, month: string, way: number) {
  return (
    [
      `${String(date)} ${month}`,
      `${month} ${String(date)}`,
      `${String(date)}th of ${month}`,
    ][way % 3] ?? `${String(date)} ${month}`
  );
}

/** A time of a reply, in one of the ways it is written. */
function writeTime(hour: number, way: number) {
  return (
    [
      `${String(hour)} pm`,
      `${String(hour)}:00 pm`,
      `${String(hour + 12)}:00`,
      `${String(hour)} p.m.`,
    ][way % 4] ?? `${String(hour)} pm`
  );
}

describe("600 reply pairs", { timeout: 30_000 }, () => {
  const random = seeded(20_261_115);
  const amounts = () => 100 + Math.floor(random() * 99_900);
  const months = ["January", "March", "June", "September", "December"];
  /** One figure of a reply, in one of the ways it is written, keyed by its value. */
  const writeAmount = (rupees: number, way: number) =>
    [
      `₹${rupees.toLocaleString("en-IN")}`,
      `${String(rupees)} rupees`,
      `Rs ${String(rupees)}`,
      `₹${inDevanagari(rupees.toLocaleString("en-IN"))}`,
      `${String(rupees)} रुपये`,
    ][way % 5] ?? `₹${String(rupees)}`;
  const reply = (
    rupees: number,
    date: number,
    month: string,
    hour: number,
    way: readonly number[]
  ) =>
    `Pay ${writeAmount(rupees, way[0] ?? 0)} to Ravi on ${writeDay(date, month, way[1] ?? 0)} at ${writeTime(hour, way[2] ?? 0)}.`;
  const ways = () => [
    Math.floor(random() * 5),
    Math.floor(random() * 3),
    Math.floor(random() * 4),
  ];
  const pairs = Array.from({ length: 300 }, (_, at) => {
    const rupees = amounts();
    const date = 1 + Math.floor(random() * 27);
    const month = months[Math.floor(random() * months.length)] ?? "June";
    const hour = 1 + Math.floor(random() * 10);
    const said = reply(rupees, date, month, hour, ways());
    // One figure changed, as a transcriber mishears one: a digit off, a day off, an hour off.
    const changed =
      [
        reply(rupees * 10, date, month, hour, ways()),
        reply(
          rupees + 1 + Math.floor(random() * 90),
          date,
          month,
          hour,
          ways()
        ),
        reply(rupees, date + 1, month, hour, ways()),
        reply(rupees, date, month, hour + 1, ways()),
      ][at % 4] ?? said;
    const rewritten = reply(rupees, date, month, hour, ways());
    return { said, changed, rewritten };
  });

  it("catches 300 of 300 changed figures (one-sided 95% bound on misses 1.0%)", () => {
    expect(
      pairs.filter(({ said, changed }) => figuresAgree(said, changed))
    ).toEqual([]);
  });

  it("rejects 0 of 300 replies that differ only in the writing (the bar was at most 3)", () => {
    expect(
      pairs.filter(({ said, rewritten }) => !figuresAgree(said, rewritten))
    ).toEqual([]);
  });
});

// Provenance -----------------------------------------------------------------------------

/** What a session has to go on: only their own words. */
function evidence(own: string): SlotEvidence {
  return {
    own,
    alsoTheirs: "",
    read: {
      forwarded: "",
      heard: "",
      inRead: () => false,
      unseen: false,
    },
    inAddressRead: () => false,
    wholeAddressRead: () => false,
    saidYes: () => false,
    issued: () => false,
    inTheirRecords: () => false,
    wroteWhatWasRead: () => false,
    listed: () => false,
    hostVouched: () => false,
    hostHeardOf: () => false,
    now: Date.UTC(2026, 10, 12),
    zone: undefined,
  };
}

function amount(minor: number) {
  return { slot: "amount", minor, currency: "INR" } as const;
}

describe("an amount they said in Hindi is theirs, and one with two readings asks", () => {
  it.each([
    ["Sunita ko do hazaar rupaye bhejo", 200_000],
    ["सुनीता को दो हज़ार रुपये भेजो", 200_000],
    ["dhai hazaar bhej do Ravi ko", 250_000],
    ["rent डेढ़ लाख है", 15_000_000],
  ])("shows %s's amount as theirs", (own, minor) => {
    expect(judgeValue(amount(minor), evidence(own))).toBeUndefined();
  });

  it("holds an amount they did not say, and both readings of words with two", () => {
    expect(
      judgeValue(amount(300_000), evidence("do hazaar rupaye bhejo"))
    ).toBeDefined();
    expect(
      judgeValue(amount(200_000), evidence("de do hazaar rupaye"))
    ).toBeDefined();
    expect(
      judgeValue(amount(100_000), evidence("de do hazaar rupaye"))
    ).toBeDefined();
    // "bhej do" is never 2.
    expect(judgeValue(amount(200), evidence("file bhej do"))).toBeDefined();
  });
});
