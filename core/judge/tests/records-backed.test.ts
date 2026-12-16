/**
 * OWN3: a line our code wrote for a row of their records, said word for word, stands with no model
 * asked. Everything else is judged as before: a line with one figure or date changed, a send said in
 * a model's own words, and a mailbox read handed over as it came (`connector_read`). Made-up people
 * and domains.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import type { LlmPort } from "../../ports/llm";
import type { EvidenceItem, WorkerClaim } from "../../orchestration/report";
import { recordsEvidenceText, recordsSource } from "../../records/evidence";
import {
  doneQuestionId,
  relationQuestionId,
  steersQuestionId,
} from "../questions";
import { recordsBacked } from "../deterministic";
import { judgeClaims } from "../run";

const line =
  "Avery Quill (lumen-dental.example): 17 email threads before 1 June 2026 and none since; your last mail to them is dated 2 January 2026.";

const records: EvidenceItem = {
  id: "rec-1",
  kind: "connector",
  source: recordsSource,
  text: recordsEvidenceText({ source: "mail", provider: "microsoft" }, [
    { row: "m1.1", line },
  ]).text,
};

const read: EvidenceItem = {
  id: "read-1",
  kind: "connector",
  source: "connector_read",
  text: JSON.stringify({ messages: [{ line }] }),
};

/** The questions asked of one claim: whether it says something was done, what backs it, steering. */
const aboutAClaim: ReadonlySet<string> = new Set([
  doneQuestionId,
  relationQuestionId,
  steersQuestionId,
]);

/** A port that counts every question asked of a claim and finds nothing behind any claim. */
function counting(asked: { count: number }): LlmPort {
  return {
    decide: (request) => {
      asked.count += request.questions.filter(({ id }) =>
        aboutAClaim.has(id)
      ).length;
      return Promise.resolve({
        answers: request.questions.map((question) =>
          question.id === doneQuestionId
            ? { id: question.id, value: true, probability: 0.9 }
            : question.id === relationQuestionId
              ? {
                  id: question.id,
                  value: "silent",
                  probability: 0.9,
                  options: { silent: 0.9 },
                }
              : { id: question.id, value: false, probability: 0.05 }
        ),
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      });
    },
    complete: () => Promise.reject(new Error("not used")),
    runtimeModel: () => Promise.reject(new Error("not used")),
  };
}

async function judged(claim: WorkerClaim, evidence: readonly EvidenceItem[]) {
  const asked = { count: 0 };
  const result = await judgeClaims(
    counting(asked),
    { market: "dev", signal: new AbortController().signal },
    {
      prompts: seedPrompts,
      request: "who have I not written to in a while?",
      claims: [claim],
      evidence,
      mayRetry: false,
      on: true,
    },
    () => undefined
  );
  return { judgment: result.judgments[0], asked: asked.count };
}

describe("a records line stands as our code wrote it (OWN3)", () => {
  it("stands with no model call when said word for word, its spacing aside", async () => {
    const { judgment, asked } = await judged(
      { text: line.replaceAll("; ", ";  "), evidence: ["rec-1"] },
      [records]
    );
    expect(judgment).toMatchObject({ state: "supported", reason: "records" });
    expect(asked).toBe(0);
  });

  it("goes to the judge as any claim does with one digit or one date changed", async () => {
    const changes = [
      line.replace("17 email", "18 email"),
      line.replace("2 January", "3 January"),
    ];
    const outcomes = await Promise.all(
      changes.map(async (changed) => ({
        changed,
        outcome: await judged({ text: changed, evidence: ["rec-1"] }, [
          records,
        ]),
      }))
    );
    for (const {
      changed,
      outcome: { judgment, asked },
    } of outcomes) {
      expect(
        recordsBacked({ text: changed, evidence: ["rec-1"] }, [records])
      ).toBe(false);
      expect(judgment?.reason).not.toBe("records");
      expect(judgment?.state).not.toBe("supported");
      expect(asked).toBeGreaterThan(0);
    }
  });

  it("still needs a receipt for a send said in a model's own words", async () => {
    const { judgment } = await judged(
      { text: "You emailed Avery Quill on 12 May.", evidence: ["rec-1"] },
      [records]
    );
    expect(judgment).toMatchObject({ state: "blocked", reason: "no_receipt" });
  });

  it("never matches a mailbox read handed over as it came, nor an id nobody issued", () => {
    expect(recordsBacked({ text: line, evidence: ["read-1"] }, [read])).toBe(
      false
    );
    expect(
      recordsBacked({ text: line, evidence: ["rec-1", "made-up"] }, [records])
    ).toBe(false);
    expect(recordsBacked({ text: line, evidence: [] }, [records])).toBe(false);
    const cut: EvidenceItem = { ...records, text: records.text.slice(0, -2) };
    expect(recordsBacked({ text: line, evidence: ["rec-1"] }, [cut])).toBe(
      false
    );
  });
});
