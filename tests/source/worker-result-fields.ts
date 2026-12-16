/**
 * What each browser worker tool hands the worker, read off its source by the TypeScript parser
 * (BW43): every key of an object a tool's `execute` returns (at any depth inside it, so a nested
 * `results[]` item pushed and an arrow's object inside the call count too), every spread or returned value
 * that is not an object written out, and every `${...}` in a template literal anywhere in the tool's
 * file (its error words, its notes, its fields' words). `tests/source/browser-worker-results.test.ts`
 * holds each against a reviewed table of what it carries.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const workerToolsDirectory = "agent/subagents/browser-agent/tools";

export interface ToolCensus {
  /** Keys of objects returned inside `execute`. */
  readonly keys: ReadonlySet<string>;
  /** Spreads and returned values that are not an object literal, as the callee's or name's text. */
  readonly passed: ReadonlySet<string>;
  /** Every `${...}` of a template literal in the file, as its expression's text. */
  readonly slots: ReadonlySet<string>;
}

/** A returned or spread value by what makes it: a call's callee, or the expression itself. */
function nameOf(expression: ts.Expression, file: ts.SourceFile): string {
  let current = expression;
  while (
    ts.isAwaitExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  if (ts.isCallExpression(current)) {
    return `${current.expression.getText(file)}()`;
  }
  return current.getText(file).replace(/\s+/gu, " ");
}

function collectReturned(
  expression: ts.Expression,
  file: ts.SourceFile,
  keys: Set<string>,
  passed: Set<string>
) {
  let current = expression;
  while (
    ts.isAwaitExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  if (ts.isConditionalExpression(current)) {
    collectReturned(current.whenTrue, file, keys, passed);
    collectReturned(current.whenFalse, file, keys, passed);
    return;
  }
  if (ts.isObjectLiteralExpression(current)) {
    for (const property of current.properties) {
      if (ts.isSpreadAssignment(property)) {
        collectReturned(property.expression, file, keys, passed);
      } else {
        keys.add(property.name.getText(file));
      }
    }
    return;
  }
  if (ts.isArrayLiteralExpression(current)) {
    for (const element of current.elements) {
      collectReturned(element, file, keys, passed);
    }
    return;
  }
  passed.add(nameOf(current, file));
}

function censusOf(source: string, name: string): ToolCensus {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const keys = new Set<string>();
  const passed = new Set<string>();
  const slots = new Set<string>();
  const inExecute = (node: ts.Node) => {
    if (ts.isReturnStatement(node) && node.expression !== undefined) {
      collectReturned(node.expression, file, keys, passed);
    }
    // An arrow's expression body is its returned value too.
    if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
      collectReturned(node.body, file, keys, passed);
    }
    // A step's result pushed to the list the call returns (`results.push({...})`).
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "push" &&
      node.expression.expression.getText(file) === "results"
    ) {
      for (const argument of node.arguments) {
        collectReturned(argument, file, keys, passed);
      }
    }
    ts.forEachChild(node, inExecute);
  };
  const everywhere = (node: ts.Node) => {
    if (ts.isTemplateSpan(node)) {
      slots.add(node.expression.getText(file).replace(/\s+/gu, " "));
    }
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(file) === "execute"
    ) {
      inExecute(node.initializer);
    }
    if (
      ts.isMethodDeclaration(node) &&
      node.name.getText(file) === "execute" &&
      node.body !== undefined
    ) {
      inExecute(node.body);
    }
    ts.forEachChild(node, everywhere);
  };
  everywhere(file);
  return { keys, passed, slots };
}

/** Every tool file of the browser worker, with its census. */
export function workerToolCensus() {
  return readdirSync(workerToolsDirectory)
    .filter((name) => name.endsWith(".ts"))
    .map((name) => {
      const source = readFileSync(join(workerToolsDirectory, name), "utf8");
      return { name, source, census: censusOf(source, name) };
    });
}
