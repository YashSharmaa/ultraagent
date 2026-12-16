/**
 * Batch 1's golden test for the turn's questions (registry design 5.3, risk 6; decision PRG37):
 * every triage question in both wordings, the picture's, the health note's and the EQ read's,
 * filled from its seed in `config/prompts/question/`, is byte for byte the question the code wrote
 * before. `golden/batch1-turn-questions.json` was recorded from the code-era
 * `core/turn/questions.ts` before any of it moved: every bundle on every trial combination and
 * every asking, each question once by its content, and the route eval's label (RT2) over them.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  deployedTriageQuestions,
  triageQuestionsDigest,
} from "@core/control-plane/question-digest";
import {
  ageSecondReading,
  eqQuestions,
  eqReadBundle,
  eqReadQuestions,
  firstParts,
  healthNoteCacheKey,
  healthNoteQuestions,
  laterMessageBundle,
  laterTriageQuestions,
  messageBundle,
  pictureBundle,
  pictureQuestions,
  racedMessageBundle,
  racedTriageQuestions,
  restMessageBundle,
  restTriageQuestions,
  safetyBundle,
  safetyQuestions,
  triageCacheKey,
  triageQuestions,
} from "@core/turn/questions";
import type { EqAsking, QuickTrials } from "@core/turn/questions";
import type { DecideQuestion } from "@core/ports/llm";
import { seedPrompts } from "@tests/helpers/prompts";
import { recordedJson } from "@tests/helpers/questions";

const jsonSchema = z.json();
type Recorded = z.infer<typeof jsonSchema>;

const goldenSchema = z.strictObject({
  triageQuestionsDigest: z.string(),
  healthNoteCacheKey: z.string(),
  families: z.record(z.string(), jsonSchema),
  questions: z.record(z.string(), jsonSchema),
});

const golden = goldenSchema.parse(
  JSON.parse(
    readFileSync("tests/registry/golden/batch1-turn-questions.json", "utf8")
  )
);

const prompts = seedPrompts;

/** A trial combination or an asking, as the record names it. */
const name = (value: QuickTrials | EqAsking) => JSON.stringify(value);

/** Every family as the code builds it now, each question by its id and the digest of its JSON. */
function recordNow() {
  const questions = new Map<string, Recorded>();
  const ref = (question: DecideQuestion) => {
    const json = recordedJson(question);
    const key = `${question.id}#${createHash("sha256").update(json).digest("hex").slice(0, 12)}`;
    questions.set(key, jsonSchema.parse(JSON.parse(json)));
    return key;
  };
  const refs = (list: readonly DecideQuestion[] | undefined) =>
    list === undefined ? null : list.map(ref);
  const bools = [false, true];
  const trialsAll: QuickTrials[] = bools.flatMap((crisis) =>
    bools.flatMap((age) =>
      bools.flatMap((stop) => bools.map((eq) => ({ crisis, age, stop, eq })))
    )
  );
  const askings: (EqAsking | undefined)[] = [
    undefined,
    { followUpLast: true },
    { order: "reversed" },
    { followUpLast: true, order: "reversed" },
  ];
  const families = new Map<string, Recorded>(
    Object.entries({
      safetyQuestions: refs(safetyQuestions(prompts)),
      ageSecondReading: refs(ageSecondReading(prompts)),
      triageQuestions: refs(triageQuestions(prompts)),
      pictureQuestions: refs(pictureQuestions(prompts)),
      healthNote: {
        combined: refs(healthNoteQuestions(prompts).combined),
        oneJudgment: refs(healthNoteQuestions(prompts).oneJudgment),
      },
      racedTriageQuestions: refs(racedTriageQuestions(prompts)),
      restTriageQuestions: refs(restTriageQuestions(prompts)),
      pictureBundleEmpty: refs(pictureBundle(prompts, "")),
      pictureBundleWords: refs(pictureBundle(prompts, "look at this")),
      laterTriageNoTrials: refs(laterTriageQuestions(prompts)),
    })
  );
  for (const asking of askings) {
    const both = eqQuestions(prompts, asking);
    families.set(`eqQuestions ${name(asking ?? {})}`, {
      combined: refs(both.combined),
      oneJudgment: refs(both.oneJudgment),
    });
  }
  for (const trials of trialsAll) {
    const at = name(trials);
    const parts = firstParts(prompts, trials);
    families.set(
      `racedMessageBundle ${at}`,
      refs(racedMessageBundle(prompts, trials))
    );
    families.set(
      `restMessageBundle ${at}`,
      refs(restMessageBundle(prompts, trials))
    );
    families.set(`safetyBundle ${at}`, refs(safetyBundle(prompts, trials)));
    families.set(`firstParts ${at}`, {
      conversation: {
        questions: refs(parts.conversation.questions),
        oneJudgment: refs(parts.conversation.oneJudgment),
      },
      danger: {
        questions: refs(parts.danger.questions),
        oneJudgment: refs(parts.danger.oneJudgment),
      },
    });
    for (const asking of askings) {
      const variant = `${at} ${name(asking ?? {})}`;
      families.set(
        `messageBundle ${variant}`,
        refs(messageBundle(prompts, trials, asking))
      );
      families.set(
        `laterMessageBundle ${variant}`,
        refs(laterMessageBundle(prompts, trials, asking))
      );
      families.set(
        `laterTriageQuestions ${variant}`,
        refs(laterTriageQuestions(prompts, trials, asking))
      );
      families.set(
        `eqReadQuestions ${variant}`,
        refs(eqReadQuestions(prompts, trials, asking))
      );
      families.set(
        `eqReadBundle ${variant}`,
        refs(eqReadBundle(prompts, trials, asking))
      );
    }
  }
  return {
    families: Object.fromEntries(families),
    questions: Object.fromEntries(questions),
  };
}

describe("batch 1's turn questions are the code-era questions, byte for byte", () => {
  const now = recordNow();

  it("asks every question as the code wrote it, by content", () => {
    expect(now.questions).toEqual(golden.questions);
  });

  it("asks the same questions in the same order in every bundle, trial and asking", () => {
    expect(now.families).toEqual(golden.families);
  });

  it("keeps the route eval's label and the cache keys the code had", () => {
    expect(triageQuestionsDigest(prompts)).toBe(golden.triageQuestionsDigest);
    expect(deployedTriageQuestions).toBe(golden.triageQuestionsDigest);
    expect(healthNoteCacheKey(prompts)).toBe(golden.healthNoteCacheKey);
    // The key `agent/lib/messaging/reacting.ts` asked every triage part under before the move.
    expect(triageCacheKey(prompts)).toBe("triage-v5");
  });
});
