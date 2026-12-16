/**
 * Registry batch 7b, lane A (decision PRG235): the words a worker reads as the answer to its
 * question, when a person chose how a wall is done (`choiceNote`) or will type their details
 * themselves (`typeThemselvesNote`), reach its model byte for byte as the code wrote them before
 * they moved into `config/prompts/message/answer.*`. The capture
 * (`golden/answer-words.before.json`) was written once from ce0ef94e's own code, before any word
 * moved, and is never regenerated from the new code. Each answer is now registered text from the
 * deployed seeds, at its seed's version and digest, and goes to the worker only as the door's
 * answer words.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { promptSeeds } from "@config/prompts/seeds";
import { choiceNote, typeThemselvesNote } from "@core/browser/handoff-choices";
import { framedFromRecord } from "@core/control-plane/registry/framed";
import { isRegistered } from "@core/ports/registered-text";
import type { RegisteredText } from "@core/ports/registered-text";
import {
  answerWords,
  respondFrom,
  workerAnswer,
} from "@agent/lib/registry/eve-words";
import { deliveryStandIn, sourceStandIn } from "@tests/helpers/eve-sinks";
import { seedPrompts } from "@tests/helpers/prompts";

const before = z
  .object({
    recordedOn: z.literal("ce0ef94e"),
    cases: z.array(
      z.union([
        z.strictObject({
          name: z.string(),
          choice: z.enum(["saved", "site", "skip"]),
          site: z.string(),
          words: z.string(),
        }),
        z.strictObject({
          name: z.literal("type themselves"),
          words: z.string(),
        }),
      ])
    ),
  })
  .parse(
    JSON.parse(
      readFileSync("tests/registry/golden/answer-words.before.json", "utf8")
    )
  );

/** An answer's words, once they are shown to be a deployed `message/answer.*` seed's. */
function fromAnswerSeed(text: RegisteredText | undefined) {
  expect(text === undefined ? false : isRegistered(text)).toBe(true);
  const [source] = text?.sources ?? [];
  expect(source?.id).toMatch(/^message\/answer\./u);
  const seed = promptSeeds.find((one) => one.id === source?.id);
  expect(seed?.version).toBe(source?.version);
  expect(seed?.digest).toBe(source?.digest);
  return text?.text;
}

describe("a worker's answer words", () => {
  it("are byte for byte what the code wrote before they moved", () => {
    expect(before.cases).toHaveLength(13);
    const rebuilt = before.cases.map((recorded) => ({
      name: recorded.name,
      words: fromAnswerSeed(
        "choice" in recorded
          ? choiceNote(
              seedPrompts,
              recorded.choice,
              // The site as the task's question keeps it: our record's words (PRG251).
              framedFromRecord(recorded.site)
            )
          : typeThemselvesNote(seedPrompts)
      ),
    }));
    expect(rebuilt).toEqual(
      before.cases.map(({ name, words }) => ({ name, words }))
    );
    expect(
      choiceNote(seedPrompts, "live", framedFromRecord("shop.example"))
    ).toBeUndefined();
  });

  it("reach the worker's respond as the same words, through the door", async () => {
    const answered: unknown[] = [];
    // eve's own `respond`, which the door alone calls (PRG265).
    const source = sourceStandIn({
      respond: (answers) => {
        answered.push(...answers);
        return Promise.resolve(deliveryStandIn());
      },
    });
    await respondFrom(
      source,
      workerAnswer({
        interactionId: "i1",
        optionId: "deny",
        words: answerWords(typeThemselvesNote(seedPrompts)),
      }),
      { auth: null }
    );
    expect(answered).toEqual([
      {
        interactionId: "i1",
        optionId: "deny",
        text: before.cases.find(({ name }) => name === "type themselves")
          ?.words,
      },
    ]);
  });
});
