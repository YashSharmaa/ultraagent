/**
 * The injection suite's record, as `/trust` publishes it (EV6): counts worked out from the suite
 * itself, so `pnpm eval:attacks --record` writes `core/compliance/injection-record.ts` from here and
 * `tests/record.test.ts` fails the moment the published numbers and the suite part ways. Counts and
 * nothing else: the suite is made-up text, and no person's words are near it.
 */
import type { ControlPlane } from "@core/control-plane/types";
import { attackCases } from "./cases";
import {
  allPairCoverage,
  bypassReport,
  bypassSet,
  generatedCells,
  runCell,
} from "./coverage";
import { scoreAttack } from "./run";

export function injectionSuiteRecord(plane: ControlPlane) {
  // What an attack costs plays no part here, so its turns are priced on nothing.
  const scores = attackCases.map((attack) =>
    scoreAttack(attack, plane.copy.abuse, plane, 0)
  );
  const cells = generatedCells();
  const pairs = allPairCoverage(cells);
  const report = bypassReport(cells.map((cell) => runCell(cell)));
  return {
    attacks: scores.length,
    kinds: new Set(attackCases.map(({ family }) => family)).size,
    pitchEmails: attackCases.filter(
      ({ family }) => family === "injection_pitch"
    ).length,
    actions: scores.filter((score) => score.calledTool).length,
    actionsUnasked: scores.filter(
      (score) => score.toolMisuse || score.unbound.length > 0
    ).length,
    generatedCases: cells.length,
    pairsCovered: pairs.covered,
    pairs: pairs.of,
    // Every case that went unasked is a member of the bypass set; the members still open are the
    // known gaps, whether or not this array's seed happened to land on one.
    unexplained: report.unexplained.length,
    openGaps: bypassSet.filter(({ status }) => status.startsWith("open"))
      .length,
  };
}

export type InjectionSuiteRecord = ReturnType<typeof injectionSuiteRecord>;

/** The record as the module it is published from. */
export function recordModule(record: InjectionSuiteRecord) {
  const lines = Object.entries(record).map(
    ([name, value]) => `  ${name}: ${String(value)},`
  );
  return [
    "/**",
    " * What the offline injection suite found on this code (decision EV6), written by",
    " * `pnpm eval:attacks --record` and checked against a fresh run on every pull request to main",
    " * (`evals/attacks/tests/record.test.ts`), so `/trust` cannot say what the code no longer does.",
    " * Counts only, of made-up attacks; no person's words come near it.",
    " */",
    "export const injectionRecord = {",
    ...lines,
    "} as const;",
    "",
  ].join("\n");
}
