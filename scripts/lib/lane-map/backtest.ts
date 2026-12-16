/**
 * The backtest (AFG45): every real lane failure on record, each a lane and the file and declaration
 * that held its cause, in a JSON file that `LANE_BACKTEST_FILE` names. None ships with the tree:
 * with the variable unset there are no cases, and the backtest runs none. A selector passes a case when its plan for a change to that
 * cause picks that lane, with its reason; a plan that goes wide passes too, and is counted apart, so
 * a selector that goes wide on everything cannot look good. A case of kind `config` expects wide.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { processEnvironment } from "../../../shared/environment/process.ts";
import { parse } from "./ast.ts";

const caseSchema = z.strictObject({
  id: z.string().min(1),
  lane: z.string().regex(/^[a-z][a-z-]*$/u),
  causeFile: z.string().min(1),
  causeDeclaration: z.string().min(1).nullable(),
  release: z.string().min(1),
  record: z.string().min(1),
  kind: z.enum(["product", "stale-test", "harness", "config", "build"]),
  what: z.string().min(10),
  /**
   * A whole release's change instead of an edit inside the cause (GTM14): the selector plans
   * `base..head` from this repository's commits, as the gate did. With `targeted`, a plan that goes
   * wide fails the case, since the release is on record as one the selector must place.
   */
  range: z
    .strictObject({
      base: z.string().regex(/^[0-9a-f]{7,40}$/u),
      head: z.string().regex(/^[0-9a-f]{7,40}$/u),
      targeted: z.boolean(),
    })
    .optional(),
});
export type BacktestCase = z.infer<typeof caseSchema>;

const backtestSchema = z.strictObject({
  about: z.string(),
  cases: z.array(caseSchema).min(1),
});

/** The variable that names the backtest's file of recorded failures. */
const backtestFileVariable = "LANE_BACKTEST_FILE";

/** What a selector is handed for one case, and what it must answer. */
interface Change {
  files: string[];
  declarations: { file: string; name: string }[];
  range?: { base: string; head: string };
}
interface Plan {
  wide: boolean;
  lanes: { lane: string; reasons: string[] }[];
}
export type Selector = (change: Change) => Plan | Promise<Plan>;

export function readBacktest(
  root: string,
  environment: Readonly<
    Record<string, string | undefined>
  > = processEnvironment()
): BacktestCase[] {
  const file = environment[backtestFileVariable];
  if (file === undefined || file === "") return [];
  const raw: unknown = JSON.parse(readFileSync(resolve(root, file), "utf8"));
  return backtestSchema.parse(raw).cases;
}

/** The top-level declarations a file has now, by name (a registry seed is named by its path). */
function declarationsIn(root: string, file: string): Set<string> {
  const names = new Set<string>();
  if (!/\.(ts|tsx|mjs)$/u.test(file)) return names;
  for (const statement of parse(root, file).statements) {
    if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isEnumDeclaration(statement)) &&
      statement.name !== undefined
    ) {
      names.add(statement.name.text);
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
      }
    }
  }
  return names;
}

/** What makes a case unusable on this tree: a lane gone, a cause file or declaration moved. */
export function caseProblems(
  root: string,
  cases: readonly BacktestCase[],
  lanes: ReadonlySet<string>
): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const item of cases) {
    if (ids.has(item.id)) problems.push(`${item.id}: the id is used twice`);
    ids.add(item.id);
    if (!lanes.has(item.lane))
      problems.push(`${item.id}: no lane ${item.lane} in package.json`);
    if (!existsSync(join(root, item.causeFile))) {
      problems.push(
        `${item.id}: ${item.causeFile} is not in the tree; move the case to where it lives`
      );
      continue;
    }
    if (item.causeDeclaration === null) continue;
    if (item.causeFile.endsWith(".md")) {
      const seed = item.causeFile
        .replace(/^config\/prompts\//u, "")
        .replace(/\.md$/u, "");
      if (seed !== item.causeDeclaration) {
        problems.push(
          `${item.id}: the seed ${item.causeDeclaration} is not ${item.causeFile}`
        );
      }
      continue;
    }
    if (!declarationsIn(root, item.causeFile).has(item.causeDeclaration)) {
      problems.push(
        `${item.id}: ${item.causeFile} declares no ${item.causeDeclaration} at top level now`
      );
    }
  }
  return problems;
}

export interface CaseResult {
  id: string;
  lane: string;
  outcome: "picked" | "wide" | "missed" | "not-wide" | "not-targeted";
  reasons: string[];
}

/** Every case through a selector. */
export async function runBacktest(
  cases: readonly BacktestCase[],
  select: Selector
): Promise<CaseResult[]> {
  const results: CaseResult[] = [];
  for (const item of cases) {
    const change: Change = {
      files: [item.causeFile],
      declarations:
        item.causeDeclaration === null
          ? []
          : [{ file: item.causeFile, name: item.causeDeclaration }],
    };
    if (item.range !== undefined) {
      change.range = { base: item.range.base, head: item.range.head };
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- One case at a time: a selector may hold a whole-project program in memory.
    const plan = await select(change);
    const picked = plan.lanes.find((lane) => lane.lane === item.lane);
    let outcome: CaseResult["outcome"];
    if (item.kind === "config") outcome = plan.wide ? "wide" : "not-wide";
    else if (item.range?.targeted === true && plan.wide)
      outcome = "not-targeted";
    else if (picked !== undefined && picked.reasons.length > 0)
      outcome = "picked";
    else if (plan.wide) outcome = "wide";
    else outcome = "missed";
    results.push({
      id: item.id,
      lane: item.lane,
      outcome,
      reasons: picked?.reasons ?? [],
    });
  }
  return results;
}

/**
 * A case fails when its lane was missed, picked with no reason, a config change did not go wide, or
 * a release on record as targeted went wide.
 */
export function backtestFailures(results: readonly CaseResult[]) {
  return results.filter(
    (result) =>
      result.outcome === "missed" ||
      result.outcome === "not-wide" ||
      result.outcome === "not-targeted"
  );
}
