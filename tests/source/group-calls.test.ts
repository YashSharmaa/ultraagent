/**
 * A founder's group chat stays on OpenAI alone (BV1): an internal-only stack's own route adapters
 * never take a call carrying what other people in the room wrote. A turn's binding says so; a
 * one-off call (`llm.complete`) says so in `inGroup`, and the gate reads one that does not say as a
 * group's (MFV3), so a caller that forgot would quietly lose the adapter behind OpenAI. This walks
 * the code that runs with the TypeScript parser and holds every one-off call on a route an
 * internal-only stack hands to adapters of its own to state `inGroup`, so each caller decides.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";

/** Every file under a folder, its own path from the repository's root. */
function filesUnder(folder: string): readonly string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
    const path = join(folder, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

/** The code that runs, read from the folders themselves: CI's image has no git (B3X7). */
const runningCode = ["agent", "core", "compose", "db", "app", "web", "shared"]
  .flatMap(filesUnder)
  .filter(
    (file) =>
      /\.tsx?$/u.test(file) &&
      !/(?:^|\/)tests\//u.test(file) &&
      !/\.test\.tsx?$/u.test(file)
  );

/** The routes some internal-only stack hands to adapters of its own, from the file. */
const routedRoutes = new Set(
  Object.values(controlPlane.stacks)
    .filter((stack) => stack.internalOnly)
    .flatMap((stack) => Object.keys(stack.llm.routeAdapters ?? {}))
);

interface OneOffCall {
  readonly file: string;
  readonly line: number;
  readonly route: string;
  readonly statesGroup: boolean;
}

function propertyNamed(node: ts.ObjectLiteralExpression, name: string) {
  return node.properties.find(
    (property) =>
      (ts.isPropertyAssignment(property) ||
        ts.isShorthandPropertyAssignment(property)) &&
      ts.isIdentifier(property.name) &&
      property.name.text === name
  );
}

function oneOffCalls(file: string): readonly OneOffCall[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true
  );
  const found: OneOffCall[] = [];
  const visit = (node: ts.Node) => {
    const [request] = ts.isCallExpression(node) ? node.arguments : [];
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "complete" &&
      request !== undefined &&
      ts.isObjectLiteralExpression(request)
    ) {
      const route = propertyNamed(request, "route");
      if (
        route &&
        ts.isPropertyAssignment(route) &&
        ts.isStringLiteral(route.initializer)
      ) {
        found.push({
          file,
          line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          route: route.initializer.text,
          statesGroup: propertyNamed(request, "inGroup") !== undefined,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const calls = runningCode.flatMap(oneOffCalls);

describe("every one-off call on a route the founders' stack hands to OpenRouter says whether it is a group's (BV1, MFV3)", () => {
  it("reads the routes from the file, the memory route among them", () => {
    expect([...routedRoutes]).toEqual(
      expect.arrayContaining([
        "reply",
        "coordinator",
        "deep",
        "vision",
        "memory",
      ])
    );
  });

  it("finds the calls, so a pass is not a walk that saw nothing", () => {
    expect(
      calls.filter((call) => routedRoutes.has(call.route)).length
    ).toBeGreaterThanOrEqual(19);
  });

  it("finds none that leaves it out", () => {
    expect(
      calls
        .filter((call) => routedRoutes.has(call.route) && !call.statesGroup)
        .map((call) => `${call.file}:${String(call.line)} (${call.route})`)
    ).toEqual([]);
  });
});
