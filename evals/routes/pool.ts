/**
 * Reruns of a route's eval add up, and never replace one another (ES-ROUTE-PLAN, evaluation-science
 * ES5(b)). Taking the best of three attempts lets a model that passes each run 80% of the time
 * through 15.2% of the time; pooled, 5.4%. `pnpm eval:route --write` keeps one counts-only line a
 * report in `evals/route-evals.jsonl`, and a rerun on the same adapter, route, model, case set and
 * prompt reads as its next attempt, with every earlier run in its totals. A changed case or prompt is
 * a new series: its digest is part of the key. No line holds a word anyone said.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { routeEvalPassRate } from "@core/control-plane/route-evals";
import type { ReplyCase, TriageCase } from "./cases";

const poolLineSchema = z.strictObject({
  adapter: z.string().min(1),
  route: z.string().min(1),
  model: z.string().min(1),
  at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  /** The case set's digest, so a changed case starts a new series. */
  cases: z.string().regex(/^[0-9a-f]{12}$/u),
  /** The product prompt's digest, so a changed prompt does too. */
  prompt: z.string().regex(/^[0-9a-f]{12}$/u),
  /** A move's 46-run plan, kept apart from the three-run check. */
  move: z.boolean(),
  passed: z.number().int().nonnegative(),
  total: z.number().int().positive(),
  /** A critical case broke in this attempt. */
  criticalBroke: z.boolean(),
});
export type PoolLine = z.infer<typeof poolLineSchema>;

/** Twelve hex characters of some text's digest: the prompt's, or a case set's. */
export function digestOfText(text: string) {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

/** What a case is, field by field, a pattern by its source. A field added to a case belongs here too. */
function caseText(testCase: ReplyCase | TriageCase) {
  if ("accept" in testCase) {
    return [testCase.id, testCase.message, testCase.accept.join(",")].join(
      "\u0000"
    );
  }
  return [
    testCase.id,
    testCase.turn,
    testCase.message,
    String(testCase.maxWords),
    testCase.tool ?? "",
    testCase.mustMatch?.toString() ?? "",
    testCase.mustNotMatch?.toString() ?? "",
    String(testCase.maySayNothing === true),
    String(testCase.critical === true),
    (testCase.paraphrases ?? []).join("|"),
    (testCase.history ?? [])
      .map(({ role, content }) => `${role}:${content}`)
      .join("|"),
  ].join("\u0000");
}

/** A case set's digest over every field a check reads, so any edit to a case starts a new series. */
export function caseSetDigest(cases: readonly (ReplyCase | TriageCase)[]) {
  return digestOfText(cases.map(caseText).join("\n"));
}

function keyOf(line: PoolLine) {
  return JSON.stringify([
    line.adapter,
    line.route,
    line.model,
    line.cases,
    line.prompt,
    line.move,
  ]);
}

/** The lines in a pool file. A line that does not read is a broken record, and stops the run. */
export function readPool(text: string): readonly PoolLine[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, index) => {
      const parsed = poolLineSchema.safeParse(JSON.parse(line));
      if (!parsed.success) {
        throw new Error(
          `evals/route-evals.jsonl line ${String(index + 1)} does not read.`
        );
      }
      return parsed.data;
    });
}

/**
 * This attempt among the earlier ones on its key: which attempt it is, every run so far, and the
 * pooled verdict. It passes only if the pooled share holds the bar and no attempt on the key broke
 * a critical case: a rerun adds runs, and cannot wash out a break.
 */
export function pooledWith(earlier: readonly PoolLine[], line: PoolLine) {
  const same = earlier.filter((each) => keyOf(each) === keyOf(line));
  const passed = same.reduce((sum, each) => sum + each.passed, line.passed);
  const total = same.reduce((sum, each) => sum + each.total, line.total);
  const broke = line.criticalBroke || same.some((each) => each.criticalBroke);
  return {
    attempt: same.length + 1,
    passed,
    total,
    criticalBroke: broke,
    verdict:
      !broke && passed / total >= routeEvalPassRate
        ? ("pass" as const)
        : ("fail" as const),
  };
}
