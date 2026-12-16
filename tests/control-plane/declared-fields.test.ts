/**
 * A model route's settings say what a call gets, so one that no code acts on is a promise nothing
 * keeps: `escalateTo` reads as "this route moves up to Sol", and nothing ever does (tool-use/I6,
 * browser-agent item 1, coding-harness area 3). This walks the code that runs (the agent, core, the
 * composition root, the adapters, the database and the web app; not the schema that declares a
 * setting, the configuration that fills it in, scripts or tests) with the TypeScript parser, and
 * finds each setting of a route and each route of a table that nothing reads.
 *
 * - A setting is read where code takes it off a route (`spec.budgetMs`, `{ fallbacks }`), outside
 *   a check of the route itself (`checkOpenaiRoute` names every model a route may call, so the
 *   doctor can say an effort is not one that model takes): checking a value is not acting on it.
 * - A route is read where code asks for it: `route: "deep"`, `routeFor("transcribe", …)`, a value
 *   typed `LlmRoute`, or a kind's route that falls back to it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { llmRouteSchema, llmRouteSpecSchema } from "@core/control-plane/types";

const declaring = "core/control-plane/types.ts";

/** Every file under a folder, its own path from the repository's root. */
function filesUnder(folder: string): readonly string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
    const path = join(folder, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

/**
 * The files of code that runs, read from the folders themselves: CI's image has no git, and a file
 * not yet committed runs all the same (B3X7).
 */
function runningCode() {
  return ["agent", "core", "compose", "adapters", "db", "app", "web", "shared"]
    .flatMap(filesUnder)
    .filter(
      (file) =>
        /\.tsx?$/u.test(file) &&
        !/\.test\.tsx?$/u.test(file) &&
        !file.split("/").includes("tests") &&
        file !== declaring
    );
}

/** The name of the function a node sits in, or "" at the top of a file. */
function enclosingFunction(node: ts.Node): string {
  if (ts.isSourceFile(node)) return "";
  const up = node.parent;
  if (
    (ts.isFunctionDeclaration(up) || ts.isMethodDeclaration(up)) &&
    up.name !== undefined
  ) {
    return up.name.getText();
  }
  if (
    (ts.isArrowFunction(up) || ts.isFunctionExpression(up)) &&
    ts.isVariableDeclaration(up.parent)
  ) {
    return up.parent.name.getText();
  }
  return enclosingFunction(up);
}

/** A call whose callee says it picks a route: `routeFor`, `logicalRouteId`. */
function picksARoute(node: ts.Node) {
  return (
    ts.isCallExpression(node.parent) &&
    node.parent.arguments.some((argument) => argument === node) &&
    /route/iu.test(node.parent.expression.getText())
  );
}

/** What the code that runs reads: each setting it takes off a route, and each route it asks for. */
function readsInRunningCode() {
  const settings = new Set<string>();
  const asked = new Set<string>();
  for (const file of runningCode()) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true
    );
    const visit = (node: ts.Node): void => {
      const checking = /^check[A-Z]/u.test(enclosingFunction(node));
      if (ts.isPropertyAccessExpression(node) && !checking) {
        settings.add(node.name.text);
      } else if (
        ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        !checking
      ) {
        settings.add(node.argumentExpression.text);
      } else if (ts.isBindingElement(node) && !checking) {
        settings.add((node.propertyName ?? node.name).getText());
      } else if (ts.isStringLiteralLike(node)) {
        const { parent } = node;
        const routeField =
          ts.isPropertyAssignment(parent) &&
          parent.initializer === node &&
          parent.name.getText() === "route";
        const typedRoute =
          ts.isVariableDeclaration(parent) &&
          parent.type?.getText() === "LlmRoute";
        const fallsBackTo =
          ts.isBinaryExpression(parent) &&
          parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
          parent.right === node &&
          parent.left.getText().endsWith(".route");
        if (routeField || typedRoute || fallsBackTo || picksARoute(node)) {
          asked.add(node.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { settings, asked };
}

/**
 * Declared, and acted on by nothing, each with why it stays for now. The list may only shrink: a
 * name on it that code comes to read fails below too, so it comes off when it is wired or removed.
 */
const unreadToday = {
  // No table sets it since KL3: nothing escalated, and Sol is `browserWorker`'s fallback already.
  // The schema keeps it until a stored override naming it is counted (a strict schema; CA5, KV11).
  escalateTo: "no route moves up to it",
  // Every table's `compaction` row: the framework's summary call runs on the session's own route,
  // with a summary's rules and the work label `compaction` (CS2), and eve types its compaction
  // model as static, so no call can reach this row through the gate yet (coding-harness area 3).
  compaction: "no call asks for this route",
} satisfies Readonly<Record<string, string>>;

describe("a model route's settings", () => {
  const { settings, asked } = readsInRunningCode();

  it("is found in code that runs, or none of this says anything", () => {
    expect([...asked]).toEqual(
      expect.arrayContaining(["triage", "reply", "coordinator", "deep"])
    );
    expect([...settings]).toEqual(
      expect.arrayContaining(["budgetMs", "fallbacks", "hedgeAfterMs"])
    );
  });

  it("are each read by code that acts on them, but for the ones named as unread", () => {
    const unread = [
      ...Object.keys(llmRouteSpecSchema.shape).filter(
        (setting) => !settings.has(setting)
      ),
      ...llmRouteSchema.options.filter((route) => !asked.has(route)),
    ];
    expect(unread.toSorted()).toEqual(Object.keys(unreadToday).toSorted());
  });
});
