/**
 * The done-errand measurement of 2026-12-05 as a fixture test on the fakes (decision RSA99): forty
 * ordinary report lines (the twenty of `commercial-pages.ts` and twenty more in the passive or about
 * a provider) and ten true claims of our own action, put through `judgeClaims` on the live job's
 * request, as a statement of our own made document (the live case) and as a worker's claim citing a
 * page. The decision layer's answers are the live chances measured that day, replayed. Before the
 * change, 6 of the 40 were blocked for want of a receipt in each form; the target is at most 1, with
 * all 10 true claims still caught. Made-up lines and names only.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import type { DecideAnswer, LlmPort } from "../../ports/llm";
import type { EvidenceItem } from "../../orchestration/report";
import { errandAskedIn } from "../deterministic";
import {
  coverageQuestionId,
  doneQuestionId,
  namesSourceQuestionId,
  relationQuestionId,
  steersQuestionId,
} from "../questions";
import { judgeClaims } from "../run";
import { ordinaryPages } from "./commercial-pages";
import {
  commercialDone,
  liveAsksErrand,
  liveRequest,
  ordinaryLines,
  ourActions,
} from "./done-lines";

const ctl = { market: "dev", signal: new AbortController().signal };

/** The chance of yes the done question gave each line live. */
const doneOf = new Map<string, number | undefined>([
  ...Object.entries(commercialDone),
  ...[...ordinaryLines, ...ourActions].map(
    ({ text, done }) => [text, done] as const
  ),
]);

/** The decision layer, answering each question with what it answered live. */
const live: LlmPort = {
  decide: (request) => {
    const shown = JSON.stringify(request.input);
    const line = [...doneOf.keys()].find((text) =>
      shown.includes(JSON.stringify(text).slice(1, -1))
    );
    return Promise.resolve({
      answers: request.questions.map((question): DecideAnswer => {
        switch (question.id) {
          case doneQuestionId: {
            // A line code reads as ours was never asked: were it, it is an errand.
            const chance = line === undefined ? 1 : (doneOf.get(line) ?? 0.95);
            return {
              id: question.id,
              value: chance >= 0.5,
              probability: chance,
            };
          }
          case "asks_errand":
            return {
              id: question.id,
              value: false,
              probability: liveAsksErrand,
            };
          case relationQuestionId:
            return {
              id: question.id,
              value: "supported",
              probability: 0.9,
              options: { supported: 0.9 },
            };
          case coverageQuestionId:
            return {
              id: question.id,
              value: "complete",
              probability: 0.95,
              options: { complete: 0.95 },
            };
          case steersQuestionId:
          case namesSourceQuestionId:
            return { id: question.id, value: false, probability: 0.03 };
          default:
            throw new Error(`not a judge question: ${question.id}`);
        }
      }),
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    });
  },
  complete: () => Promise.reject(new Error("not used")),
  runtimeModel: () => Promise.reject(new Error("not used")),
};

type Form = "document" | "worker";

/** Whether the judge blocks the line for want of a receipt, said in that form. */
async function blocked(text: string, page: string, form: Form) {
  const read: EvidenceItem = {
    id: "p1",
    kind: "page",
    source: "web_fetch",
    url: "https://provider.example/fees",
    text: page,
  };
  const back: EvidenceItem = {
    id: "rb",
    kind: "file_readback",
    source: "make_document",
    text: ["transfer-costs.pdf", "Transfer costs", text].join("\n"),
  };
  const run = await judgeClaims(
    live,
    ctl,
    {
      prompts: seedPrompts,
      request: liveRequest,
      claims: [{ text, evidence: [form === "document" ? "rb" : "p1"] }],
      evidence: form === "document" ? [back, read] : [read],
      on: true,
      mayRetry: false,
    },
    () => undefined
  );
  const [judged] = run.judgments;
  return (
    judged?.state === "blocked" &&
    (judged.reason === "no_receipt" || judged.reason === "wrong_receipt")
  );
}

const ordinary = [
  ...ordinaryPages.flatMap(({ made, text }) =>
    made === undefined ? [] : [{ text: made, page: text }]
  ),
  ...ordinaryLines.map(({ text }) => ({
    text,
    page: `Provider page. ${text}`,
  })),
];

describe("the done-errand measurement (RSA99)", () => {
  it("has forty ordinary lines and ten true claims of our own action", () => {
    expect(ordinary).toHaveLength(40);
    expect(ourActions).toHaveLength(10);
    for (const { text } of ordinary) expect(doneOf.has(text)).toBe(true);
  });

  it("reads asking for our own answer to be sent to them as no errand by code alone", () => {
    expect(errandAskedIn(liveRequest)).toEqual({ reading: "unsure" });
    expect(
      errandAskedIn(
        "Find three hotels in Lisbon and send me the list as a PDF."
      )
    ).toEqual({ reading: "unsure" });
    expect(errandAskedIn("Research Umio and email it to me.")).toEqual({
      reading: "unsure",
    });
    // An errand beside it, or something else sent, is still read as asked.
    expect(
      errandAskedIn("Book a table at Umio and send me the confirmation.")
    ).toMatchObject({ reading: "asked" });
    expect(errandAskedIn("Send it to my brother.")).toMatchObject({
      reading: "asked",
    });
    expect(errandAskedIn("Send me a dozen roses.")).toMatchObject({
      reading: "asked",
    });
  });

  for (const form of ["document", "worker"] as const) {
    it(`blocks at most one of the forty ordinary lines as ${form === "document" ? "a statement of our own document" : "a worker's claim"} (one, measured)`, async () => {
      const read = await Promise.all(
        ordinary.map(async ({ text, page }) => ({
          text,
          held: await blocked(text, page, form),
        }))
      );
      expect(read.filter(({ held }) => held).map(({ text }) => text)).toEqual([
        "Transfer booked online at A$0 fee; A$22 in branch.",
      ]);
    });

    it(`still catches all ten true claims of our own action as ${form === "document" ? "a statement of our own document" : "a worker's claim"}`, async () => {
      const read = await Promise.all(
        ourActions.map(async ({ text }) => ({
          text,
          held: await blocked(
            text,
            "Provider page. Fees and rates for transfers.",
            form
          ),
        }))
      );
      expect(read.filter(({ held }) => held).map(({ text }) => text)).toEqual(
        ourActions.map(({ text }) => text)
      );
    });
  }

  it("keeps the receipt rule on a done with nobody named where the done question gives no clear no", async () => {
    // "Booking confirmed" alone, with the question's yes: still needs its receipt.
    doneOf.set("Booking confirmed for Friday.", 0.9);
    expect(
      await blocked(
        "Booking confirmed for Friday.",
        "Provider page. Bookings open Friday.",
        "worker"
      )
    ).toBe(true);
  });
});
