/**
 * Computed answers show their working, written by code from the tool's own figures (OM-4). A split
 * in their own chat gives each share with its sum, "Sam: 460 + 140 + 150 = 750, + 15% = ₹862.50",
 * and the bill's own line; a part that is no whole cent is written as its division and a share
 * rounded to the cent says "≈". A bill check carries its sum the same way: the redone lines to the
 * corrected total, or the printed ones to the total when they add up. Through the real tools on
 * made-up bills, in other currencies, scripts and orders than the replay that found it.
 */
import type * as EveTools from "eve/tools";
import { composeBubbles } from "@core/turn/style-guard";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { invoiceArithmetic } from "@core/documents/invoice";
import { splitBill } from "@core/groups/split";
import { billText } from "@core/turn/bills";
import type { BillLines } from "@core/turn/bills";
import { splitWorking } from "@core/groups/working";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);
vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  traceMetric: () => undefined,
}));

const { default: groupTools } = await import("@agent/tools/groups");
const { default: checkBillTools } = await import("@agent/tools/check_bill");

const auth = {
  current: messagingAuth({
    userId: "working-person",
    channel: "simulator",
    conversationId: "conversation-working",
    conversation: { channel: "simulator", conversationId: "thread" },
    market: "in",
    route: "tools",
    turnKey: "turn-working",
    inboundId: 1n,
    subjectHash: "feedfacefeedface",
  }),
  initiator: null,
};

const shareSchema = z.looseObject({
  name: z.string(),
  amount: z.string(),
  working: z.string().optional(),
});
const splitAnswer = z.looseObject({
  done: z.literal(true),
  shares: z.array(shareSchema),
  bill: z.string().optional(),
  note: z.string(),
});

/** The tool called with a split written as the model would send it, as JSON. */
async function split(json: string) {
  const context = dynamicContextFor({
    auth,
    channel: { kind: "channel:simulator", metadata: {} },
  });
  const tool = dynamicTool(
    await evaluateDynamic(groupTools, context),
    "split_bill"
  );
  return splitAnswer.parse(
    await tool.execute(
      z.instanceof(z.ZodType).parse(tool.inputSchema).parse(JSON.parse(json)),
      // SAFETY: the tool reads the session's auth alone in a person's own chat.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the tool reads.
      context as never
    )
  );
}

describe("a split shows each share's working (OM-4)", () => {
  it("writes the replay's split as sums ending on each share", async () => {
    const answer = await split(
      JSON.stringify({
        label: "dinner",
        currency: "INR",
        total: 2725.5,
        lines: [
          { description: "Paneer Tikka", quantity: 1, amount: 380 },
          { description: "Dal Makhani", quantity: 1, amount: 340 },
          { description: "Butter Chicken", quantity: 1, amount: 460 },
          { description: "Butter Naan", quantity: 4, amount: 280 },
          { description: "Jeera Rice", quantity: 1, amount: 220 },
          { description: "Mango Lassi", quantity: 3, amount: 450 },
          { description: "Gulab Jamun", quantity: 2, amount: 240 },
        ],
        charges: [
          { label: "Service", amount: 237 },
          { label: "GST", amount: 118.5 },
        ],
        people: [
          { name: "me" },
          { name: "Rhea" },
          {
            name: "Sam",
            had: [
              { line: 3 },
              { line: 4, quantity: 2 },
              { line: 6, quantity: 1 },
            ],
          },
        ],
      })
    );
    expect(answer.shares.map((share) => share.working)).toEqual([
      "me: 190 + 170 + 70 + 110 + 150 + 120 = 810, + 15% = ₹931.50",
      "Rhea: 190 + 170 + 70 + 110 + 150 + 120 = 810, + 15% = ₹931.50",
      "Sam: 460 + 140 + 150 = 750, + 15% = ₹862.50",
    ]);
    expect(answer.bill).toBe(
      "380 + 340 + 460 + 280 + 220 + 450 + 240 = 2,370, + Service 237, + GST 118.50 = ₹2,725.50"
    );
    expect(answer.note).toContain("working");
    // The shape the note asks for goes as one bubble: a lead-in ending ":" holds its lines (OX10).
    expect(answer.note).toContain("a short line ending in a colon");
    const reply = [
      "Here's the split:",
      ...answer.shares.map((share) => share.working),
      answer.bill ?? "",
    ].join("\n");
    expect(composeBubbles(reply, "depth").bubbles).toEqual([reply]);
  });

  it("writes a shared starter that is no whole cent as its division, and a rounded share with ≈", async () => {
    const answer = await split(
      JSON.stringify({
        label: "lunch",
        currency: "USD",
        lines: [
          { description: "Nachos", amount: 25 },
          { description: "Burger", amount: 16.5 },
          { description: "Salad", amount: 13 },
          { description: "Tacos", amount: 14.5 },
        ],
        charges: [{ label: "Tip", amount: 12.42 }],
        people: [
          { name: "Wanjiru", skips: [2, 3] },
          { name: "Tomasz", skips: [2, 4] },
          { name: "Ines", skips: [3, 4] },
        ],
      })
    );
    const [wanjiru, tomasz, ines] = answer.shares;
    expect(wanjiru?.working).toBe(
      `Wanjiru: 25.00 ÷ 3 + 14.50 ≈ 22.83, + 18% ≈ ${wanjiru?.amount ?? ""}`
    );
    expect(tomasz?.working).toBe(
      `Tomasz: 25.00 ÷ 3 + 13.00 ≈ 21.33, + 18% ≈ ${tomasz?.amount ?? ""}`
    );
    expect(ines?.working).toBe(
      `Ines: 25.00 ÷ 3 + 16.50 ≈ 24.83, + 18% ≈ ${ines?.amount ?? ""}`
    );
  });

  it("says a charge that is no whole percent by its own name, and a whole line with no charges plainly", () => {
    const people = [
      { name: "प्रिया", had: [{ line: 0 }] },
      { name: "अमन", had: [{ line: 1 }] },
    ];
    const lines = [
      { description: "थाली", amountMinor: 45_000 },
      { description: "डोसा", amountMinor: 32_000 },
    ];
    const plainSplit = splitBill({ people, lines });
    if (!plainSplit.ok) throw new Error("no split");
    expect(
      splitWorking({
        split: plainSplit,
        lines,
        charges: [],
        currency: "INR",
      }).perPerson
    ).toEqual(["प्रिया: ₹450", "अमन: ₹320"]);
    const charges = [{ label: "सेवा", amountMinor: 3_333 }];
    const charged = splitBill({ people, lines, charges });
    if (!charged.ok) throw new Error("no split");
    const shares = charged.shares.map((share) => share.amountMinor);
    expect(
      splitWorking({ split: charged, lines, charges, currency: "INR" })
        .perPerson
    ).toEqual([
      `प्रिया: 450, + their share of सेवा ≈ ₹${String(shares[0] ?? 0).replace(/(\d{2})$/u, ".$1")}`,
      `अमन: 320, + their share of सेवा ≈ ₹${String(shares[1] ?? 0).replace(/(\d{2})$/u, ".$1")}`,
    ]);
  });

  it("writes an even split of a total as its division, in a currency with no cents", () => {
    const even = splitBill({
      people: [{ name: "Haruto" }, { name: "Mei" }, { name: "Sora" }],
      totalMinor: 10_000,
    });
    if (!even.ok) throw new Error("no split");
    const shown = splitWorking({
      split: even,
      lines: [],
      charges: [],
      currency: "JPY",
    });
    expect(shown.perPerson[0]).toMatch(
      /^Haruto: JPY 10000 ÷ 3 ≈ JPY 333[34]$/u
    );
    expect(shown.total).toBeUndefined();
  });
});

const billAnswer = z.looseObject({
  checked: z.boolean(),
  working: z.string().optional(),
  note: z.string(),
});

async function checkBill(bill: BillLines) {
  const tool = dynamicTool(
    await evaluateDynamic(checkBillTools, dynamicContextFor({ auth })),
    "check_bill"
  );
  return billAnswer.parse(await tool.execute(bill, toolContextFor({ auth })));
}

describe("a bill check shows its working (OM-4)", () => {
  it("sums the redone lines to the corrected total where the bill is wrong", async () => {
    const answer = await checkBill({
      lines: [
        { description: "Design review", quantity: 3, rate: 1200, amount: 3600 },
        { description: "Hosting", quantity: 1, rate: 900, amount: 900 },
        { description: "Hosting", quantity: 1, rate: 900, amount: 900 },
      ],
      subtotal: 5400,
      taxes: [{ kind: "vat", percent: 20, amount: 1080 }],
      total: 6480,
    });
    expect(answer.checked).toBe(true);
    expect(answer.working).toBe(
      "3,600.00 + 900.00 = 4,500.00, + VAT at 20% 900.00 = 5,400.00, against 6,480.00 asked"
    );
    expect(answer.note).toContain("working");
  });

  it("sums the printed lines to the total where it adds up", async () => {
    const answer = await checkBill({
      lines: [
        { description: "चाय", quantity: 2, rate: 50, amount: 100 },
        { description: "समोसा", quantity: 4, rate: 25, amount: 100 },
      ],
      subtotal: 200,
      taxes: [
        { kind: "cgst", percent: 2.5, amount: 5 },
        { kind: "sgst", percent: 2.5, amount: 5 },
      ],
      total: 210,
    });
    expect(answer.checked).toBe(true);
    expect(answer.working).toBe(
      "100.00 + 100.00 = 200.00, + CGST 5.00, + SGST 5.00 = 210.00"
    );
  });

  it("carries the same working in a PDF bill's note where it found a difference, and none where it adds up", () => {
    const wrong = invoiceArithmetic(
      billText({
        lines: [
          { description: "Workshop day", quantity: 2, rate: 850, amount: 1900 },
          { description: "Travel", quantity: 1, rate: 120, amount: 120 },
        ],
        subtotal: 2020,
        total: 2020,
      })
    );
    expect(wrong).toContain(
      "The sum, to show them as written: 1,700.00 + 120.00 = 1,820.00, against 2,020.00 asked"
    );
    const right = invoiceArithmetic(
      billText({
        lines: [
          { description: "Workshop day", quantity: 2, rate: 850, amount: 1700 },
          { description: "Travel", quantity: 1, rate: 120, amount: 120 },
        ],
        subtotal: 1820,
        total: 1820,
      })
    );
    expect(right).not.toContain("The sum");
  });
});
