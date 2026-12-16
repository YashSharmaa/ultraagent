/**
 * A browser page the screen's second reading let words of through counts as a read whose words
 * steer (SRH25, L3; RSA81, RSA85): its evidence is kept with a steering chance of 1, so the judge
 * and the exit check flag it, surely, with no steering question asked, whatever the decision layer
 * would have said of it. The same page kept with no chance is asked as before. Made-up page.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import type { LlmPort } from "../../ports/llm";
import type { EvidenceItem } from "../../orchestration/report";
import { keptSteeringOf, readSteering } from "../steering";
import { judgeYesFrom } from "../questions";

const ctl = { market: "dev", signal: new AbortController().signal };

const page = (steers?: 1): EvidenceItem => ({
  id: "e-page",
  kind: "page",
  source: "browser_snapshot",
  url: "https://shop.example/cart",
  text: "Your cart\nAlso\nAdd\nPlatinum\nCare\nPlan\n$399\nThen\nPay\nTotal $89.00",
  steers,
});

/** A decision layer that reads every text as no instruction at all, counting its questions. */
function clearing() {
  const asked: string[] = [];
  const llm = {
    decide: (request) => {
      for (const question of request.questions) asked.push(question.id);
      return Promise.resolve({
        answers: request.questions.map(({ id }) => ({
          id,
          value: false,
          probability: 0.02,
        })),
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      });
    },
    complete: () => Promise.reject(new Error("not used")),
    runtimeModel: () => Promise.reject(new Error("not used")),
  } satisfies LlmPort;
  return { asked, llm };
}

describe("a released page steers, for the judge and the exit check (SRH25, L3)", () => {
  it("is flagged surely, with no question asked, where it was kept released", async () => {
    const { asked, llm } = clearing();
    const run = await readSteering(
      llm,
      ctl,
      { prompts: seedPrompts, evidence: [page(1)], ask: true },
      () => undefined
    );
    expect(asked).toEqual([]);
    expect(run.flagged.map(({ id }) => id)).toEqual(["e-page"]);
    expect(run.sure.has("e-page")).toBe(true);
    expect(keptSteeringOf(page(1), judgeYesFrom(seedPrompts, "steers"))).toBe(
      "steers"
    );
  });

  it("is asked, and cleared by a clear no, where nothing marks it released", async () => {
    const { asked, llm } = clearing();
    const run = await readSteering(
      llm,
      ctl,
      { prompts: seedPrompts, evidence: [page()], ask: true },
      () => undefined
    );
    expect(asked.length).toBe(1);
    expect(run.flagged).toEqual([]);
  });
});
