/**
 * The judge on the acceptance run's research (06, 2026-11-26; decisions SXSY2-4 and SXSY2-5): Otter's
 * price claim was shown the window round the first place "Otter" appears, a menu, with no price in
 * it, so it was left unconfirmed and Otter went out of the answer; and coverage was one question
 * about the whole ask, read as an answer with Otter and the integrations missing, whose "partial"
 * sent nothing back. Now every place a name or number appears is looked at, those holding most of
 * the claim's together first; an option's worker is asked item by item; and partial coverage sends
 * work back once where it was asked of what that worker was given. Made-up pages and figures.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import type { DecideRequest, LlmPort } from "../../ports/llm";
import type { EvidenceItem, WorkerClaim } from "../../orchestration/report";
import { claimInput, coversItemPrefix, evidenceShown } from "../questions";
import { judgeClaims } from "../run";
import { decideOutcome, readItemsCovered } from "../verdict";
import type { ClaimJudgment } from "../verdict";
import { framedFromModel } from "../../control-plane/registry/framed";

/** Each judgment with the worker's own words for its claim, as a retry's note names it (PRG244). */
const said = (judgments: readonly ClaimJudgment[]) =>
  judgments.map((judged) => ({
    ...judged,
    said: framedFromModel(judged.claim.text),
  }));

const claim = (text: string, evidence: string[] = []): WorkerClaim => ({
  text,
  evidence,
});

/** A long page whose menu names Otter first, and whose pricing section is far below it. */
const filler = "Meeting notes help teams remember what was decided. ".repeat(
  500
);
const pricingPage: EvidenceItem = {
  id: "otter-pricing",
  kind: "page",
  source: "web_fetch",
  url: "https://notetaker.example/pricing",
  text: [
    "Menu: Home | Otter for teams | Otter for sales | Blog | Sign in",
    filler,
    "Plans. Otter Pro costs $16.99 per user per month, billed monthly. Otter Business costs $30 per user per month.",
    filler,
  ].join("\n"),
};

describe("the judge looks at every place a claim's names and numbers appear (SXSY2-5)", () => {
  const priced = claim("Otter Pro costs $16.99 per user per month.", [
    "otter-pricing",
  ]);

  it("shows Otter's price claim the pricing section, not only the menu where Otter first appears", () => {
    const [shown] = evidenceShown(priced, [pricingPage]);
    expect(pricingPage.text.indexOf("Otter")).toBeLessThan(100);
    expect(pricingPage.text.length).toBeGreaterThan(14_000);
    expect(shown?.text).toContain("Otter Pro costs $16.99 per user per month");
    expect(shown?.text.length).toBeLessThanOrEqual(14_000);
    // The page's start stays, where a page says what it is.
    expect(shown?.text.startsWith("Menu: Home")).toBe(true);
  });

  it("keeps that window when six pages share the judge's room", () => {
    const others = [1, 2, 3, 4, 5].map((at): EvidenceItem => ({
      id: `other-${String(at)}`,
      kind: "page",
      source: "web_fetch",
      url: `https://other${String(at)}.example/`,
      text: `Otter ${filler}`,
    }));
    const pages = [pricingPage, ...others];
    const shown = evidenceShown(
      { ...priced, evidence: pages.map(({ id }) => id) },
      pages
    );
    const pricing = shown.find(({ item }) => item.id === "otter-pricing");
    expect(pricing?.text).toContain("$16.99 per user per month");
    expect(pricing?.text.length).toBeLessThanOrEqual(Math.floor(14_000 / 6));
  });

  it("puts that section in what the judge is asked about the claim", () => {
    const [, asked] = claimInput(seedPrompts, {
      request: "compare Granola, Otter and Fireflies on pricing per seat",
      claim: priced,
      evidence: [pricingPage],
    });
    expect(JSON.stringify(asked)).toContain("Otter Pro costs $16.99");
  });
});

/** What a scripted answer says: a predicate's yes or no, or a choice's value, at a chance. */
type Scripted =
  | {
      readonly kind: "yes";
      readonly value: boolean;
      readonly probability: number;
    }
  | {
      readonly kind: "choice";
      readonly value: string;
      readonly probability: number;
    };

/** A decide port that answers each question as `answer` says, and keeps what it was asked. */
function port(
  answer: (id: string) => Scripted,
  asked: DecideRequest[] = []
): LlmPort {
  return {
    decide: (request) => {
      asked.push(request);
      return Promise.resolve({
        answers: request.questions.map((question) => {
          const given = answer(question.id);
          return given.kind === "choice"
            ? {
                id: question.id,
                value: given.value,
                probability: given.probability,
                options: { [given.value]: given.probability },
              }
            : {
                id: question.id,
                value: given.value,
                probability: given.probability,
              };
        }),
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      });
    },
    complete: () => Promise.reject(new Error("not used")),
    runtimeModel: () => Promise.reject(new Error("not used")),
  };
}

const ctl = { market: "dev", signal: new AbortController().signal };
const optionGrid = {
  options: ["Otter"],
  items: [
    { name: "Pricing per seat", columns: [] },
    { name: "Integrations", columns: ["Slack", "HubSpot"] },
  ],
};

describe("coverage asked item by item of an option, and a retry while it is partial (SXSY2-4)", () => {
  it("reads each item at the seed's line, and a missing one as partial", () => {
    const answers = [
      { id: `${coversItemPrefix}0`, value: true, probability: 0.9 },
      { id: `${coversItemPrefix}1`, value: false, probability: 0.1 },
    ];
    expect(readItemsCovered(answers, 2, 0.5)).toEqual({
      coverage: "partial",
      missing: [1],
    });
    expect(readItemsCovered(answers.slice(0, 1), 2, 0.5)).toEqual({
      coverage: "unchecked",
      missing: [],
    });
    const sure = [
      { id: `${coversItemPrefix}0`, value: true, probability: 0.9 },
      { id: `${coversItemPrefix}1`, value: true, probability: 0.9 },
    ];
    expect(readItemsCovered(sure, 2, 0.5)).toEqual({
      coverage: "complete",
      missing: [],
    });
  });

  it("asks an option's worker one question an item, never the one question about the whole ask", async () => {
    const asked: DecideRequest[] = [];
    const run = await judgeClaims(
      port(
        (id): Scripted =>
          id === "relation"
            ? { kind: "choice", value: "supported", probability: 0.95 }
            : id.startsWith(coversItemPrefix)
              ? {
                  kind: "yes",
                  value: id.endsWith("0"),
                  probability: id.endsWith("0") ? 0.9 : 0.1,
                }
              : { kind: "yes", value: false, probability: 0.02 },
        asked
      ),
      ctl,
      {
        prompts: seedPrompts,
        request:
          "compare Granola, Otter and Fireflies on pricing per seat and integrations with Slack and HubSpot",
        claims: [
          claim("Otter Pro costs $16.99 per user per month.", [
            "otter-pricing",
          ]),
        ],
        evidence: [pricingPage],
        mayRetry: true,
        said: [framedFromModel("Otter Pro costs $16.99 per user per month.")],
        on: true,
        grid: optionGrid,
        partialRetries: true,
      },
      () => undefined
    );
    const ids = asked.flatMap((request) =>
      request.questions.map(({ id }) => id)
    );
    expect(ids).toContain(`${coversItemPrefix}0`);
    expect(ids).toContain(`${coversItemPrefix}1`);
    expect(ids).not.toContain("coverage");
    expect(run.coverage).toBe("partial");
    // The claim stood, and still the job is sent back once for the integrations it never answered.
    expect(run.outcome.action).toBe("retry");
    if (run.outcome.action !== "retry") return;
    expect(run.outcome.gap.text).toContain("item 2 of cover");
    // And its rows again, whatever sent it back: the retry's are the ones the tables are drawn from.
    expect(run.outcome.gap.text).toContain(
      seedPrompts.text("message/judge.retry.rows-again").text
    );
    expect(run.outcome.stood.map(({ text }) => text)).toEqual([
      "Otter Pro costs $16.99 per user per month.",
    ]);
  });

  it("sends an option's worker that handed back nothing back once, naming every item (SXSY2-14)", async () => {
    // Before, no claim read as complete coverage, so a worker that found nothing for its option was
    // never sent back: its option went to the tables as not found on its first try.
    const asked: DecideRequest[] = [];
    const judged = (mayRetry: boolean) =>
      judgeClaims(
        port(() => ({ kind: "yes", value: false, probability: 0.02 }), asked),
        ctl,
        {
          prompts: seedPrompts,
          request: "compare Granola, Otter and Fireflies on pricing per seat",
          claims: [],
          evidence: [],
          mayRetry,
          said: [],
          on: true,
          grid: optionGrid,
          partialRetries: true,
        },
        () => undefined
      );
    const run = await judged(true);
    expect(run.coverage).toBe("partial");
    expect(run.outcome.action).toBe("retry");
    if (run.outcome.action !== "retry") return;
    expect(run.outcome.gap.text).toContain("item 1 of cover");
    expect(run.outcome.gap.text).toContain("item 2 of cover");
    // Nothing was asked of a model: no claim is no answer to any item, as a fact.
    expect(asked).toEqual([]);
    // Once, never again: its second hand-back of nothing is the honest line.
    expect((await judged(false)).outcome.action).toBe("honest");
    // A job's one worker with no plan is not sent back for that, as before.
    const plain = await judgeClaims(
      port(() => ({ kind: "yes", value: false, probability: 0.02 })),
      ctl,
      {
        prompts: seedPrompts,
        request: "what does Otter cost",
        claims: [],
        evidence: [],
        mayRetry: true,
        said: [],
        on: true,
        partialRetries: true,
      },
      () => undefined
    );
    expect(plain.outcome.action).toBe("honest");
  });

  it("sends back a job's one worker whose coverage is partial, where before partial sent nothing back", () => {
    const judgments: ClaimJudgment[] = [
      {
        claim: claim("Granola Business costs $14 a seat."),
        state: "supported",
      },
    ];
    expect(
      decideOutcome({
        prompts: seedPrompts,
        judgments: said(judgments),
        coverage: "partial",
        mayRetry: true,
      }).action
    ).toBe("deliver");
    expect(
      decideOutcome({
        prompts: seedPrompts,
        judgments: said(judgments),
        coverage: "partial",
        mayRetry: true,
        partialRetries: true,
      }).action
    ).toBe("retry");
    // Once, never again: a retry's own pass delivers what it has, marked incomplete.
    const second = decideOutcome({
      prompts: seedPrompts,
      judgments,
      coverage: "partial",
      mayRetry: false,
      partialRetries: true,
    });
    expect(second).toMatchObject({ action: "deliver", incomplete: true });
  });
});
