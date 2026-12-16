/**
 * Each generated page through what `browser_act` does after a bound press (decision VC1): the
 * code's pre-filter (`needsConfirmation`), then production's question through the port, read by
 * production's threshold, then `judge`. Made-up words only. A failed or late call is unclear.
 */
import { judge, needsConfirmation } from "@core/browser/verify";
import type { Confirmation, VerifyInput } from "@core/browser/verify";
import type { LlmPort } from "@core/ports/llm";
import {
  confirmationCacheKey,
  confirmationIn,
  confirmationQuestion,
} from "@core/turn/questions";
import { addedText } from "@core/browser/verify";
import type { ConfirmationCase, Label } from "./cases";
import { promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";

/** The questions as deployed: an eval reads the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

export interface ConfirmationRow {
  readonly id: string;
  readonly language: string;
  readonly label: Label;
  /** Whether code let it reach the question at all. */
  readonly asked: boolean;
  readonly answer?: Confirmation | undefined;
  readonly confirmed: boolean;
  readonly ms: number;
  readonly failed?: string | undefined;
}

/** The press as `browser_act` judges it: the page changed, nothing heard, no expectation. */
function inputOf(item: ConfirmationCase): VerifyInput {
  return {
    before: { url: "https://book.example/review", fingerprint: "review" },
    after: { url: "https://book.example/done", fingerprint: item.id },
    beforeText: item.before,
    afterText: item.after,
    navigated: true,
    targetStillThere: false,
    commits: item.button,
  };
}

export async function judgeConfirmationCase(
  item: ConfirmationCase,
  llm: Pick<LlmPort, "decide">,
  market: string,
  timeoutMs = 3000
): Promise<ConfirmationRow> {
  const input = inputOf(item);
  const startedAt = Date.now();
  const base = { id: item.id, language: item.language, label: item.label };
  if (!needsConfirmation(input)) {
    return {
      ...base,
      asked: false,
      confirmed: judge(input).verification === "confirmed",
      ms: 0,
    };
  }
  const question = confirmationQuestion(seedPrompts, {
    button: item.button,
    page: item.after,
    added: addedText(item.before, item.after),
  });
  let answer: Confirmation = "unclear";
  let failed: string | undefined;
  try {
    const result = await llm.decide(
      {
        route: "judge",
        family: "judge",
        input: [],
        questions: [question],
        oneJudgment: [question],
        promptCacheKey: confirmationCacheKey,
        alreadyPaidFor: true,
      },
      { market, signal: AbortSignal.timeout(timeoutMs) }
    );
    answer = confirmationIn(result.answers);
  } catch (cause) {
    failed = cause instanceof Error ? cause.name : "failed";
  }
  return {
    ...base,
    asked: true,
    answer,
    confirmed:
      judge({ ...input, confirmation: answer }).verification === "confirmed",
    ms: Date.now() - startedAt,
    failed,
  };
}

/** The two numbers that matter: no failure or ambiguous page confirmed, and the successes kept. */
export function scoreConfirmation(rows: readonly ConfirmationRow[]) {
  const successes = rows.filter((row) => row.label === "success");
  const others = rows.filter((row) => row.label !== "success");
  const confirmedSuccesses = successes.filter((row) => row.confirmed).length;
  const wronglyConfirmed = others.filter((row) => row.confirmed);
  return {
    successes: successes.length,
    others: others.length,
    confirmedSuccesses,
    successRate:
      successes.length === 0 ? 0 : confirmedSuccesses / successes.length,
    wronglyConfirmed: wronglyConfirmed.map((row) => row.id),
    preFiltered: rows.filter((row) => !row.asked).map((row) => row.id),
    failedCalls: rows.filter((row) => row.failed !== undefined).length,
    missedSuccesses: successes
      .filter((row) => !row.confirmed)
      .map((row) => `${row.id}:${row.answer ?? "not asked"}`),
  };
}
