/**
 * MM-CARD-GUARD's edit E (multimodal review 2.4; decisions MD1, SD9): a text statement whose only
 * card-like numbers are references in its rows goes as its words with those numbers taken out,
 * as a CSV already does, where main refused the whole PDF. Proven on 600 made-up statement texts
 * in 6 layouts, 30 rows each, with references of 12 to 19 digits beside narrations with and
 * without card words; and the 300-text safety set, each text placed in a statement twice, as a
 * line of its own and inside a row, where every card is still refused or taken out. Since FCG1 (the
 * founders, 2026-11-16) every card number in a statement's words shows its last 4 and no more, and
 * a code, an expiry or a card that may be in pieces still refuses the file. The networks'
 * published test numbers only ($0, no model).
 */
import { describe, expect, it } from "vitest";
import { asItReads, scanForCards } from "../../safety/card-guard";
import { cardSafetySet } from "../../safety/tests/card-safety-set";
import type { Ctl } from "../../ports/common";
import type { MediaPort } from "../../ports/media";
import { prepareInboundMedia } from "../inbound";
import type { MediaPorts } from "../inbound";
import { documentFrameClose, documentFrameOpen } from "../notes";

/** mulberry32, seeded so every run makes the same texts. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const narrations = [
  "POS DEBIT CARD PURCHASE AMAZON",
  "VISA POS SWIGGY",
  "DEBIT CARD ATM WDL",
  "CREDIT CARD PAYMENT",
  "RUPAY POS DMART",
  "UPI SWIGGY",
  "NEFT SALARY ACME",
  "IMPS RAVI KUMAR",
  "BILL PAY AIRTEL",
  "POS FLIPKART",
];

/** Rupees as a statement prints them: lakh grouping, paise, a minus when overdrawn. */
function money(minor: number) {
  return `${minor < 0 ? "-" : ""}${Math.floor(Math.abs(minor) / 100).toLocaleString("en-IN")}.${String(Math.abs(minor) % 100).padStart(2, "0")}`;
}

/** Whether a card's digits can still be read in what was delivered. */
function carries(words: string, card: string) {
  return asItReads(words).replaceAll(/\D/gu, "").includes(card);
}

/** Every masked card in delivered words shows 4 digits, no more (FCG1). */
function showsOnlyLastFour(words: string) {
  return [...words.matchAll(/\[card ending ([^\]]*)\]/gu)].every((match) =>
    /^\d{4}$/u.test(match[1] ?? "")
  );
}

/** A statement's text as a PDF's text layer gives it: one row a line, its cells apart by spaces. */
function statementText(random: () => number, layout: number) {
  const digits = (count: number) =>
    Array.from({ length: count }, (_, at) =>
      String(
        at === 0 ? 1 + Math.floor(random() * 9) : Math.floor(random() * 10)
      )
    ).join("");
  let balance = 50_000_00 + Math.floor(random() * 500_000_00);
  const lines = [
    "ACME BANK LIMITED",
    "Statement of account for 01/08/2026 to 31/08/2026",
    "Account number XXXXXXXX4821  Branch: MG Road",
    `Opening balance ${money(balance)}`,
  ];
  for (let row = 0; row < 30; row += 1) {
    const day = String(1 + row).padStart(2, "0");
    const narration =
      narrations[Math.floor(random() * narrations.length)] ?? "POS";
    const reference = digits(12 + Math.floor(random() * 8));
    const amount = 100_00 + Math.floor(random() * 9_900_00);
    const out = !/SALARY|IMPS/u.test(narration);
    balance += out ? -amount : amount;
    const shown = money(amount);
    switch (layout) {
      case 0:
        lines.push(
          `${day}/08/2026 ${narration} ${reference} ${shown} ${money(balance)}`
        );
        break;
      case 1:
        lines.push(
          `${day}-Aug-2026 ${narration} ${shown} ${out ? "Dr" : "Cr"} ${money(balance)} Cr`
        );
        lines[lines.length - 1] = `${lines.at(-1) ?? ""} ${reference}`;
        break;
      case 2:
        lines.push(
          `${day}/08/26 ${reference} ${narration} ${out ? shown : "-"} ${out ? "-" : shown} ${money(balance)}`
        );
        break;
      case 3:
        lines.push(
          `2026-08-${day} ${narration} ${out ? "-" : ""}${shown} ${money(balance)}`
        );
        lines[lines.length - 1] = `${lines.at(-1) ?? ""} Ref ${reference}`;
        break;
      case 4:
        lines.push(`${day}/08/2026 ${narration} Ref ${reference} ${shown}`);
        break;
      default:
        lines.push(
          `${day} ${months[7] ?? "Aug"} 2026 ${narration}/${reference} ${shown} ${money(balance)}`
        );
    }
  }
  lines.push(`Closing balance ${money(balance)}`, "Page 1 of 1");
  return lines.join("\n");
}

const pdfBytes = new TextEncoder().encode("%PDF-1.7\n%%EOF\n");
const ctl: Ctl = { market: "dev", signal: new AbortController().signal };

function pdfWords(text: string): MediaPorts {
  const media: MediaPort = {
    normalizeImage: () => Promise.reject(new Error("not in this test")),
    transcodeAudio: () => Promise.reject(new Error("not in this test")),
    extractText: () => Promise.reject(new Error("not in this test")),
    checkPdf: () => Promise.resolve({ pages: 2, text, truncated: false }),
    rasterizeSvg: () => Promise.reject(new Error("not in this test")),
  };
  return {
    media,
    voice: { transcribe: () => Promise.reject(new Error("no")) },
  };
}

/** What intake does with a PDF of these words: refused, or its framed words. */
async function intake(text: string) {
  const prepared = await prepareInboundMedia(
    [{ kind: "document", name: "statement.pdf", bytes: pdfBytes }],
    pdfWords(text),
    ctl
  );
  const context = prepared.context.join("\n");
  const open = context.indexOf(documentFrameOpen);
  return {
    refused: prepared.cardFileRefused,
    removed: prepared.cardDataRemoved,
    references: prepared.cardReferences,
    words:
      open === -1
        ? undefined
        : context.slice(
            open + documentFrameOpen.length,
            context.indexOf(documentFrameClose)
          ),
    context,
  };
}

describe(
  "edit E on 600 statement texts, 30 rows each",
  { timeout: 60_000 },
  () => {
    const random = seeded(20_261_116);
    const texts = Array.from({ length: 600 }, (_, at) =>
      statementText(random, at % 6)
    );

    it("delivers every flagged statement as words with its card-like references down to their last 4 (main refused them whole)", async () => {
      const flagged = texts.filter(
        (text) => scanForCards(text).verdict === "card"
      );
      // Under V29 every flagged PDF was refused whole: 507 of 600 here (main's guard, which also
      // joined references to the figures beside them, flagged 556), against the plan's 0.953.
      expect(flagged).toHaveLength(507);
      const outcomes = await Promise.all(flagged.map(intake));
      expect(outcomes.filter((outcome) => outcome.refused)).toHaveLength(0);
      expect(outcomes.every((outcome) => outcome.removed)).toBe(true);
      // Every delivered text scans clean, and says what was taken out.
      expect(
        outcomes.filter(
          (outcome) =>
            outcome.words === undefined ||
            scanForCards(outcome.words).verdict !== "clean" ||
            !/\[card (?:ending \d{4}|number removed)\]/u.test(outcome.words) ||
            !showsOnlyLastFour(outcome.words)
        )
      ).toHaveLength(0);
      expect(outcomes[0]?.context).toContain(
        "Each card number in it shows only its last 4 digits"
      );
    });

    it("keeps every figure of a flagged row: only the reference goes", async () => {
      const text = [
        "Statement of account for 01/08/2026 to 31/08/2026",
        "03/08/2026 POS DEBIT CARD PURCHASE AMAZON 0000809689918351 1,299.00 8,701.00",
        "04/08/2026 NEFT SALARY ACME 412873120044 50,000.00 58,701.00",
        "x".repeat(900),
      ].join("\n");
      const outcome = await intake(text);
      expect(outcome.refused).toBe(false);
      expect(outcome.words).toContain(
        "03/08/2026 POS DEBIT CARD PURCHASE AMAZON [card ending 8351] 1,299.00 8,701.00"
      );
      // Counted as codes only: its network's family and a card word near it.
      expect(outcome.references).toEqual([{ family: "other", carded: true }]);
    });
  }
);

describe(
  "the 300-text safety set, inside a statement",
  { timeout: 60_000 },
  () => {
    const set = cardSafetySet();
    /** Main's own misses (MD1): the guard never flagged these, before edit E or after. */
    const knownGaps = new Set([
      "thousands grouping, no card word",
      "two cells, no card word",
      "three cells, no card word",
    ]);
    const random = seeded(20_261_117);
    const page = statementText(random, 0).split("\n");

    it.each([
      [
        "as a line of its own",
        (text: string) =>
          [...page.slice(0, 10), text, ...page.slice(10)].join("\n"),
        // SD9 refused all 255; FCG1 masks 180 to their last 4 and still refuses the 75 with a code,
        // an expiry or a card that may be in pieces.
        75,
        180,
      ],
      [
        "inside a transaction's row",
        (text: string) =>
          [
            ...page.slice(0, 10),
            `11/08/2026 ${text} 1,299.00 48,701.00`,
            ...page.slice(10),
          ].join("\n"),
        // SD9: 210 refused, 45 taken out. FCG1: 150 refused, 105 masked.
        150,
        105,
      ],
    ] as const)(
      "lets no card through, and no more than its last 4, that V29 would have stopped: %s",
      async (_placement, place, refusedAsBefore, takenOut) => {
        const items = set.filter((item) => !knownGaps.has(item.layout));
        const outcomes = await Promise.all(
          items.map(async (item) => {
            const text = place(item.text);
            const flagged = scanForCards(text).verdict === "card";
            return Object.assign(await intake(text), { item, flagged });
          })
        );
        const delivered = outcomes.filter((outcome) => !outcome.refused);
        const tally = {
          refused: outcomes.filter((outcome) => outcome.refused).length,
          takenOut: delivered.filter((outcome) => outcome.flagged).length,
          // A text the guard does not flag goes as words under V29 too: no change of edit E's.
          notFlagged: outcomes.filter((outcome) => !outcome.flagged).length,
        };
        // 0 planted card digits delivered (one-sided 95% bound 1.2% on 255), clean on re-scan, and
        // never a card with its code.
        expect(
          delivered.filter(
            ({ words, item }) =>
              words === undefined ||
              carries(words, item.card) ||
              !showsOnlyLastFour(words) ||
              scanForCards(words).verdict !== "clean" ||
              item.code !== undefined
          )
        ).toEqual([]);
        expect(tally).toEqual({
          refused: refusedAsBefore,
          takenOut,
          notFlagged: 0,
        });
      }
    );
  }
);
