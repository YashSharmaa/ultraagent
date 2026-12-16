/**
 * The decision layer's second read of first-time senders (QCN14): what a pair of answers moves,
 * what keeps a sender, what is no verdict at all, and the count read again with the moved senders
 * among notices. Every person, company and address here is invented, on example domains; each
 * sender's answer is the kind it was made as, never read from its words.
 */
import { describe, expect, it } from "vitest";
import type { DecideAnswer } from "../../ports/llm";
import type { MailMessageSummary } from "../../ports/mail";
import {
  senderKindIds,
  senderKindQuestions,
  senderState,
} from "../../work/questions";
import { seedRegistry } from "@tests/helpers/prompts";
import { mailRowOf } from "../normalize";
import { rosterOf } from "../roster";
import { asNotices, firstTimeToAsk, senderKindVerdict } from "../sender-kind";

const day = 86_400_000;
const now = Date.UTC(2026, 11, 2, 12);
const own = "sam@home.example";

const answer = (
  value: string,
  probability: number | undefined,
  options?: Record<string, number>
): DecideAnswer => ({ id: "t0_sender", value, probability, options });

describe("a sender's two readings (QCN14)", () => {
  it("moves only where both read a person writing as a clear no and one picks another kind", () => {
    expect(
      senderKindVerdict(
        answer("receipt_or_order", 0.92),
        answer("automated_notification", 0.75)
      )
    ).toBe("moved");
    // Both a no on a person by the vendor's own chances, one kind a yes.
    expect(
      senderKindVerdict(
        answer("receipt_or_order", 0.6, {
          receipt_or_order: 0.9,
          person_writing: 0.02,
        }),
        answer("automated_notification", 0.5, {
          automated_notification: 0.5,
          person_writing: 0.1,
        })
      )
    ).toBe("moved");
  });

  it("keeps a sender either reading leaves as a person, or neither picks clearly", () => {
    // A friend's forward read as a newsletter on its subject, a person on their address.
    expect(
      senderKindVerdict(
        answer("newsletter_or_marketing", 0.99),
        answer("person_writing", 0.86)
      )
    ).toBe("kept");
    // A person's address read as an alert's, a person with its subject.
    expect(
      senderKindVerdict(
        answer("person_writing", 0.6),
        answer("automated_notification", 0.85)
      )
    ).toBe("kept");
    // No person by either chance, but no other kind a yes: a support desk's human reply.
    expect(
      senderKindVerdict(
        answer("notice_to_act", 0.26, {
          notice_to_act: 0.26,
          person_writing: 0.22,
        }),
        answer("automated_notification", 0.56, {
          automated_notification: 0.56,
          person_writing: 0.2,
        })
      )
    ).toBe("kept");
    // Unsure both times, with no chances given.
    expect(
      senderKindVerdict(
        answer("receipt_or_order", 0.5),
        answer("receipt_or_order", 0.5)
      )
    ).toBe("kept");
    // A person's chance at the line is no clear no.
    expect(
      senderKindVerdict(
        answer("receipt_or_order", 0.95, {
          receipt_or_order: 0.7,
          person_writing: 0.3,
        }),
        answer("receipt_or_order", 0.95)
      )
    ).toBe("kept");
  });

  it("is no verdict where a reading did not come back and the other did not keep them", () => {
    expect(senderKindVerdict(undefined, undefined)).toBeUndefined();
    expect(
      senderKindVerdict(answer("receipt_or_order", 0.95), undefined)
    ).toBeUndefined();
    expect(
      senderKindVerdict(
        { id: "t0_sender", value: "", refused: true },
        answer("receipt_or_order", 0.95)
      )
    ).toBeUndefined();
    expect(
      senderKindVerdict(
        answer("not_a_kind", 0.99),
        answer("receipt_or_order", 0.95)
      )
    ).toBeUndefined();
    // One reading keeping them is enough to keep them, whatever came of the other.
    expect(senderKindVerdict(undefined, answer("person_writing", 0.9))).toBe(
      "kept"
    );
  });
});

describe("what the questions read of a sender (QCN14)", () => {
  it("holds only the name, address and subject given, and asks the identity alone a second time", async () => {
    const prompts = await seedRegistry.forTurn("sender-kind-test", {
      market: "au",
    });
    const questions = senderKindQuestions(prompts, 3, {
      name: "Orders",
      address: "orders@shop.example",
      subject: "Your code is 482913",
    });
    const ids = senderKindIds(3);
    expect(questions.map(({ id }) => id)).toEqual([ids.whole, ids.identity]);
    const [whole, identity] = questions.map((question) =>
      JSON.stringify(question)
    );
    expect(whole).toContain("Orders <orders@shop.example>");
    expect(identity).toContain("orders@shop.example");
    expect(identity).not.toContain("Your code");
    expect(senderState({})).toBeUndefined();
    // Only a subject: one question, the identity has nothing to read.
    expect(senderKindQuestions(prompts, 0, { subject: "Hello" })).toHaveLength(
      1
    );
  });
});

describe("the count read again with the moved senders among notices (QCN14)", () => {
  let next = 0;
  const message = (input: {
    readonly from: string;
    readonly to?: string;
    readonly daysAgo: number;
    readonly thread: string;
    readonly sent?: boolean;
  }): MailMessageSummary => {
    next += 1;
    return {
      id: `s${String(next)}`,
      threadId: input.thread,
      from: input.from,
      to: input.to ?? own,
      subject: "Planted",
      date: new Date(now - input.daysAgo * day).toUTCString(),
      messageId: undefined,
      snippet: "",
      labels: [input.sent === true ? "SENT" : "INBOX"],
    };
  };
  const mailbox = [
    message({
      from: "Rhea Nolan <rhea@studio.example>",
      daysAgo: 12,
      thread: "a",
    }),
    message({ from: "Orders <orders@shop.example>", daysAgo: 10, thread: "b" }),
    message({ from: "Orders <orders@shop.example>", daysAgo: 9, thread: "c" }),
    message({
      from: "Tomas Varga <tomas@field.example>",
      daysAgo: 30,
      thread: "d",
    }),
    message({
      from: own,
      to: "Tomas Varga <tomas@field.example>",
      daysAgo: 29,
      thread: "d",
      sent: true,
    }),
    message({
      from: "Tomas Varga <tomas@field.example>",
      daysAgo: 20,
      thread: "d",
    }),
  ];
  const rows = mailbox.flatMap(
    (one) =>
      mailRowOf(one, one.labels.includes("SENT") ? "sent" : "inbox") ?? []
  );
  const input = {
    liveFrom: now - 91 * day,
    quietBefore: now - 7 * day,
    group: "person" as const,
  };

  it("asks only first-time senders, newest first, at most the cap", () => {
    const whole = rosterOf({ mail: rows, ...input });
    expect(firstTimeToAsk(whole.rows, 5).map(({ key }) => key)).toEqual([
      "orders@shop.example",
      "rhea@studio.example",
    ]);
    expect(firstTimeToAsk(whole.rows, 1).map(({ key }) => key)).toEqual([
      "orders@shop.example",
    ]);
    expect(firstTimeToAsk(whole.rows, 0)).toEqual([]);
  });

  it("counts a moved sender among notices, and leaves everyone else and their own mail as it was", () => {
    const before = rosterOf({ mail: rows, ...input });
    const after = rosterOf({
      mail: asNotices(rows, new Set(["orders@shop.example"])),
      ...input,
    });
    expect(before.rows.map(({ key }) => key)).toContain("orders@shop.example");
    expect(after.rows.map(({ key }) => key)).not.toContain(
      "orders@shop.example"
    );
    expect(after.rows.map(({ key }) => key)).toEqual(
      before.rows
        .map(({ key }) => key)
        .filter((key) => key !== "orders@shop.example")
    );
    expect(after.leftOut.one_way).toBe(before.leftOut.one_way + 1);
    expect(after.quiet.firstTime).toBe(before.quiet.firstTime - 1);
    expect(asNotices(rows, new Set([own]))).toEqual(rows);
    expect(asNotices(rows, new Set())).toBe(rows);
  });
});
