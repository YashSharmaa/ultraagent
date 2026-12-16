/**
 * Every job's money is reserved against the day the meter holds that person to (decision PRG212
 * (d), CBT4): a tester at `internal` is metered to their own day while the market's day is the
 * founders', so a reservation against the market's (`market.spend`) could grant a tester's job money
 * the meter then cuts it off from mid-way. The integration fixed four starts and the cold check
 * found seven more still on the market's day (the registry release's fix, PRG214). This walks the
 * agent's code with the TypeScript parser and holds every call that reserves (`createTask`,
 * `decideReservation`, `roomForCall`) to a `ceiling` that is `productionComposition.spendFor(...)`,
 * written there or held in a `const` that is, so a new start cannot take the market's day again.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** The calls that reserve a job's money against a ceiling. */
const reserving: ReadonlySet<string> = new Set([
  "createTask",
  "decideReservation",
  "roomForCall",
]);

function filesOf(path: string): readonly string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
    entry.name === "tests" || entry.name.startsWith(".")
      ? []
      : filesOf(join(path, entry.name))
  );
}

const agentFiles = filesOf("agent").filter(
  (file) => /\.tsx?$/u.test(file) && !/\.test\.tsx?$/u.test(file)
);

/** Whether an expression is `productionComposition.spendFor(...)`. */
function isPersonsDay(node: ts.Expression) {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "spendFor" &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === "productionComposition"
  );
}

/** Each reserving call in one file, by `file:line`, and whether its ceiling is the person's day. */
function reservationsIn(file: string) {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  // The `const`s whose value is the person's day, by name, as a shorthand `ceiling` names one.
  const personsDay = new Set<string>();
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      isPersonsDay(node.initializer) &&
      ts.isVariableDeclarationList(node.parent) &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      personsDay.add(node.name.text);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      reserving.has(node.expression.text)
    ) {
      calls.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls.flatMap((call) => {
    const at = `${file}:${String(source.getLineAndCharacterOfPosition(call.getStart()).line + 1)}`;
    const given = call.arguments.find(ts.isObjectLiteralExpression);
    // A call whose input is built elsewhere is not one this can read: a reservation is written
    // with its input in place.
    if (given === undefined) return [{ at, onPersonsDay: false }];
    const ceiling = given.properties.find(
      (property) => property.name?.getText(source) === "ceiling"
    );
    const onPersonsDay =
      ceiling !== undefined &&
      ((ts.isPropertyAssignment(ceiling) &&
        (isPersonsDay(ceiling.initializer) ||
          (ts.isIdentifier(ceiling.initializer) &&
            personsDay.has(ceiling.initializer.text)))) ||
        (ts.isShorthandPropertyAssignment(ceiling) &&
          personsDay.has(ceiling.name.text)));
    return [{ at, onPersonsDay }];
  });
}

describe("a job's reservation (PRG212 (d), PRG214)", () => {
  const found = agentFiles.flatMap(reservationsIn);

  it("is found wherever the agent reserves: every start the cold check named among them", () => {
    const files = new Set(found.map(({ at }) => at.split(":")[0]));
    for (const file of [
      "agent/lib/orchestration/start.ts",
      "agent/lib/orchestration/second-look.ts",
      "agent/lib/orchestration/fan-in.ts",
      "agent/lib/schedules/dispatch.ts",
      "agent/lib/errands/act.ts",
      "agent/lib/errands/restart.ts",
      "agent/lib/errands/conductor.ts",
      "agent/lib/messaging/offers.ts",
      "agent/lib/messaging/action-cards.ts",
      "agent/lib/money/subscriptions.ts",
      "agent/lib/trips/expenses.ts",
    ]) {
      expect(files).toContain(file);
    }
  });

  it("is held to the person's own day, as the meter holds them, never the market's", () => {
    expect(
      found.filter(({ onPersonsDay }) => !onPersonsDay).map(({ at }) => at)
    ).toEqual([]);
  });
});
