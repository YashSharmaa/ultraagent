/**
 * What a bill's sums came to, counted as a code through the real `check_bill` tool (B3X4,
 * and the false findings on correct bills): never a figure, a line or a word of the bill.
 * Made-up bills.
 */
import type * as EveTools from "eve/tools";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { BillLines } from "@core/turn/bills";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import * as Trace from "@agent/lib/messaging/trace";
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

const { default: checkBillTools } = await import("@agent/tools/check_bill");

const auth = {
  current: messagingAuth({
    userId: "bill-person",
    channel: "simulator",
    conversationId: "conversation",
    conversation: { channel: "simulator", conversationId: "thread" },
    market: "in",
    route: "tools",
    turnKey: "bill-turn",
    inboundId: 1n,
    subjectHash: "feedfacefeedface",
  }),
  initiator: null,
};

const line = (description: string, quantity: number, rate: number) => ({
  description,
  quantity,
  rate,
  amount: quantity * rate,
});

/** What the tool counted for one bill, as the counter's labels. */
async function countedFor(bill: BillLines) {
  const tool = dynamicTool(
    await evaluateDynamic(checkBillTools, dynamicContextFor({ auth })),
    "check_bill"
  );
  const counted = vi.spyOn(Trace, "traceMetric");
  const answer = z
    .looseObject({ checked: z.boolean() })
    .parse(await tool.execute(bill, toolContextFor({ auth })));
  const points = counted.mock.calls.filter(([name]) => name === "bill.check");
  counted.mockRestore();
  return { checked: answer.checked, points };
}

describe("a bill's sums, counted by what they came to (B3X4)", () => {
  it("counts a bill that adds up as clear, with the market and nothing of the bill", async () => {
    const { checked, points } = await countedFor({
      lines: [line("Tea", 2, 50), line("Samosa", 4, 25)],
      subtotal: 200,
      total: 200,
    });
    expect(checked).toBe(true);
    expect(points).toEqual([
      ["bill.check", 1, { outcome: "clear", market: "in" }],
    ]);
  });

  it("counts a bill with a line that does not add up as differences", async () => {
    const { checked, points } = await countedFor({
      lines: [
        line("Tea", 2, 50),
        { description: "Samosa", quantity: 4, rate: 25, amount: 120 },
      ],
      subtotal: 220,
      total: 220,
    });
    expect(checked).toBe(true);
    expect(points).toEqual([
      ["bill.check", 1, { outcome: "differences", market: "in" }],
    ]);
  });

  it("counts a bill with too little to redo as too_few", async () => {
    const { checked, points } = await countedFor({ lines: [], total: 450 });
    expect(checked).toBe(false);
    expect(points).toEqual([
      ["bill.check", 1, { outcome: "too_few", market: "in" }],
    ]);
  });
});

// VCE4 (the voice round, 2026-11-23): a difference that came only from a line the model had left out
// of its own reading reached the person as the check's finding, in the check's own words.
describe("a difference from its own reading goes back to the tool, never to the person (VCE4)", () => {
  it("tells the model to read the bill again, and never to talk about the check", async () => {
    const tool = dynamicTool(
      await evaluateDynamic(checkBillTools, dynamicContextFor({ auth })),
      "check_bill"
    );
    const answer = z
      .looseObject({ checked: z.literal(true), note: z.string() })
      .parse(
        await tool.execute(
          {
            lines: [line("Tea", 2, 50), line("Samosa", 4, 25)],
            subtotal: 200,
            total: 236,
          },
          toolContextFor({ auth })
        )
      );
    expect(answer.note).toContain(
      "A difference that is only a line you left out or misread is yours, not the bill's: call check_bill again with every line as printed."
    );
    expect(answer.note).toContain(
      "Never mention this check or how you read the bill."
    );
    // What it found still goes to them as before.
    expect(answer.note).toContain("every difference it found");
  });
});
