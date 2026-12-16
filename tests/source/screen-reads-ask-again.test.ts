/**
 * Every read through the content screen made outside its own module waits for the guard until its
 * own budget and is read once more inside it where the guard did not answer (decision TKC13, the
 * rest of C7 after TKC11). Read off the source with the TypeScript parser: each call of
 * `readThroughScreen` passes `untilBudget` and `askAgain` as `true`, and each call of
 * `backgroundReadOf` passes `askAgain` as `true`, unless the call is listed below with the once-more
 * of its own it already makes (TKC1's `readOnceMore`, `picksApart`), so asking inside it too would
 * only ask the guard twice as often. A new direct read fails here until it asks again or is listed.
 * `passedBackgroundRead`, `screenedRead`, `screenedJson` and a search's results ask again inside
 * the module itself, so their callers need nothing.
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { treeFiles } from "./tree-files";

const product = treeFiles("agent", "compose", "db", "app", "shared")
  .filter((file) => /\.tsx?$/u.test(file))
  .filter(
    (file) => !/(?:^|\/)tests?\//u.test(file) && !/\.test\.tsx?$/u.test(file)
  )
  .filter((file) => file !== "agent/lib/messaging/screen.ts");

/** Where each call's ask-again argument sits, from the first, and the budget's where it has one. */
const askAgainAt = {
  readThroughScreen: [8, 9],
  backgroundReadOf: [4],
} as const;

/** Calls that read once and ask again themselves with a fresh deadline (TKC1), by file and count. */
const ownOnceMore = new Map<string, number>([
  // TKC1: each of the lead readings' screen reads goes through `readOnceMore`.
  ["agent/lib/orchestration/lead-readings.ts", 4],
  // `picksApart`: an unread first read is read again with a fresh `leadScreenMs`.
  ["agent/lib/orchestration/fan-in.ts", 2],
]);

interface Found {
  readonly file: string;
  readonly name: keyof typeof askAgainAt;
  readonly asks: boolean;
}

function callsIn(file: string): readonly Found[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true
  );
  const found: Found[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      if (name === "readThroughScreen" || name === "backgroundReadOf") {
        const asks = askAgainAt[name].every(
          (at) => node.arguments[at]?.kind === ts.SyntaxKind.TrueKeyword
        );
        found.push({ file, name, asks });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const calls = product.flatMap(callsIn);

describe("every read through the screen asks again inside its own budget (TKC13)", () => {
  it("finds the direct reads TKC12 named, so the census reads what it should", () => {
    const files = new Set(
      calls
        .filter(({ name }) => name === "readThroughScreen")
        .map(({ file }) => file)
    );
    for (const file of [
      "agent/tools/people-send.ts",
      "agent/lib/circles/relay.ts",
      "agent/lib/a2a/inbound.ts",
      "agent/tools/agent_peers.ts",
      "agent/lib/mcp/served.ts",
      "agent/lib/agent-mail/message.ts",
      "agent/lib/monitors/errand.ts",
    ]) {
      expect(files.has(file) ? file : `missing: ${file}`).toBe(file);
    }
  });

  it("each call outside the screen's module asks again, or is listed with its own once-more", () => {
    const readOnce = calls.filter(({ asks }) => !asks);
    const byFile = new Map<string, number>();
    for (const { file } of readOnce) {
      byFile.set(file, (byFile.get(file) ?? 0) + 1);
    }
    expect(Object.fromEntries(byFile)).toEqual(Object.fromEntries(ownOnceMore));
  });
});
