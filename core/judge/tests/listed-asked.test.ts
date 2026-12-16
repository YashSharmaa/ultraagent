/**
 * The action list only chooses what the done question is asked of (WGM4): a sentence it reads as
 * done goes to `claims_done` with its own words and is cut on the question's yes or no answer, and
 * goes on its clear no. Code alone still cuts a claim that we did it (WGM5), and one in a job that
 * asked for an errand or rests on a browser's page (RSA6, RSA73). Through `judgeClaims`, with a fake
 * decision layer. The sentences are the review's of 2026-12-06 (finding 5; part D, item 8).
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import type { DecideAnswer, LlmPort } from "../../ports/llm";
import type { EvidenceItem } from "../../orchestration/report";
import { actionClaimedIn, doneByUs } from "../deterministic";
import {
  coverageQuestionId,
  doneQuestionId,
  namesSourceQuestionId,
  relationQuestionId,
  steersQuestionId,
} from "../questions";
import { judgeClaims } from "../run";

const ctl = { market: "dev", signal: new AbortController().signal };

const research =
  "How do international wire fees work at Harbour Bank? Send me a PDF.";

/** The review's sentences, each one the list reads as done. */
const described = [
  "Transfer booked online at A$0 fee",
  "Your money is transferred at the mid-market rate.",
  "International transfers incur a A$6 fee (charged upfront), and your recipient is notified by email.",
] as const;

/** Claims that we did it, which code cuts with nothing asked. */
const ours = [
  "I booked the table at Umio for 8pm.",
  "We've paid ₹4,850 to Northwind.",
  "I've sent the email to your landlord.",
  "Done, I ordered the boots in size 10.",
] as const;

/** The decision layer: the done question at `done` (or no answer), every other at its clear value. */
function decisions(done: number | undefined, seen: string[] = []): LlmPort {
  return {
    decide: (request) =>
      Promise.resolve({
        answers: request.questions.flatMap((question): DecideAnswer[] => {
          switch (question.id) {
            case doneQuestionId:
              seen.push(JSON.stringify(request.input));
              return done === undefined
                ? []
                : [{ id: question.id, value: done >= 0.5, probability: done }];
            case "asks_errand":
              return [{ id: question.id, value: false, probability: 0.05 }];
            case relationQuestionId:
              return [
                {
                  id: question.id,
                  value: "supported",
                  probability: 0.9,
                  options: { supported: 0.9 },
                },
              ];
            case coverageQuestionId:
              return [
                {
                  id: question.id,
                  value: "complete",
                  probability: 0.95,
                  options: { complete: 0.95 },
                },
              ];
            case steersQuestionId:
            case namesSourceQuestionId:
              return [{ id: question.id, value: false, probability: 0.03 }];
            default:
              throw new Error(`not a judge question: ${question.id}`);
          }
        }),
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      }),
    complete: () => Promise.reject(new Error("not used")),
    runtimeModel: () => Promise.reject(new Error("not used")),
  };
}

const fees: EvidenceItem = {
  id: "p1",
  kind: "page",
  source: "web_fetch",
  url: "https://bank.example/fees",
  text: "Harbour Bank fees.",
};

async function judged(
  llm: LlmPort,
  text: string,
  options: {
    readonly request?: string;
    readonly page?: EvidenceItem;
  } = {}
) {
  const page = { ...(options.page ?? fees), text: `Harbour Bank. ${text}` };
  const { judgments } = await judgeClaims(
    llm,
    ctl,
    {
      prompts: seedPrompts,
      request: options.request ?? research,
      claims: [{ text, evidence: [page.id] }],
      evidence: [page],
      on: true,
      mayRetry: false,
    },
    () => undefined
  );
  const [one] = judgments;
  if (one === undefined) throw new Error("no judgment");
  return one;
}

describe("the action list chooses what the done question is asked of (WGM4)", () => {
  it("reads each of the review's sentences as done, and none as ours", () => {
    for (const text of described) {
      expect({ text, listed: actionClaimedIn(text) !== undefined }).toEqual({
        text,
        listed: true,
      });
      expect(doneByUs(text)).toBe(false);
    }
  });

  it.each(described)(
    "asks the done question of %j with its own sentence, and keeps it on a clear no",
    async (text) => {
      const seen: string[] = [];
      const one = await judged(decisions(0.05, seen), text);
      expect(one.state).toBe("supported");
      expect(seen.some((input) => input.includes(text.slice(0, 20)))).toBe(
        true
      );
    }
  );

  it.each(described)(
    "cuts %j on the done question's yes, a doubt, or no answer",
    async (text) => {
      expect(await judged(decisions(0.9), text)).toMatchObject({
        state: "blocked",
        reason: "no_receipt",
      });
      expect(await judged(decisions(0.35), text)).toMatchObject({
        state: "blocked",
        reason: "no_receipt",
      });
      expect(await judged(decisions(undefined), text)).toMatchObject({
        state: "blocked",
        reason: "no_receipt",
        unanswered: true,
      });
    }
  );

  it.each([
    "Your table is booked for Friday at 7.",
    "Payment completed: ₹4,850 to Northwind.",
    "Order placed: 2 running shoes.",
  ])(
    "cuts the fabricated claim %j on the done question's yes",
    async (text) => {
      expect(await judged(decisions(0.97), text)).toMatchObject({
        state: "blocked",
        reason: "no_receipt",
      });
    }
  );

  it.each(ours)(
    "cuts %j, a claim that we did it, by code with nothing asked (WGM5)",
    async (text) => {
      expect(doneByUs(text)).toBe(true);
      const seen: string[] = [];
      expect(await judged(decisions(0.02, seen), text)).toMatchObject({
        state: "blocked",
        reason: "no_receipt",
      });
      expect(seen).toEqual([]);
    }
  );

  it("keeps the cut, whatever the model says, in a job asked to pay or on a browser's page", async () => {
    const [text] = described;
    expect(
      await judged(decisions(0.02), text, {
        request: "Book a transfer of A$1,000 to my brother in India.",
      })
    ).toMatchObject({ state: "blocked", reason: "no_receipt" });
    expect(
      await judged(decisions(0.02), text, {
        page: { ...fees, id: "b1", source: "browser_snapshot" },
      })
    ).toMatchObject({ state: "blocked", reason: "no_receipt" });
  });
});
