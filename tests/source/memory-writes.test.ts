/**
 * The census of every way words reach the memory store (decision OA10): each production call to a
 * function that writes a memory line, a note, a moment, a piece of work or a profile field, with
 * what admits the words it writes. Rounds of checks kept finding saves that the memory gate's rule
 * did not reach; this test is what ends that: a new call fails here until it has a row saying how
 * its words are admitted, and a row whose call is gone fails too, so the table stays true. Beside
 * it, the gates the rows lean on are checked in their own source: every tool of the framework's
 * memory and of the save tools asks `memoryConsentGate`, which goes by `memoryGate`, and the look
 * back over a turn asks `mayBeKeptUnasked`; on a session that has read something, both keep a save
 * only on `askedToRemember`'s clear yes, never on code alone (decision OA13).
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { treeFiles } from "./tree-files";

/** The store's writers, as `db/services` exports them. Forgetting and marking done add no words. */
const writers = new Set([
  "writeMemoryDocument",
  "addMemoryNotes",
  "takeInWaitingNotes",
  "keepMoment",
  "saveWorkstream",
  "patchUserProfile",
  "replaceUserProfile",
  "correctTheirEntry",
]);

/** Every production call to a writer, by file, and what admits the words each writes. */
const decided = {
  // The framework's own memory tools (save_memory, correct_memory and the rest): each tool of
  // profile-memory.ts is wrapped with `memoryConsentGate`, and this backend is theirs alone.
  "agent/lib/memory-backend.ts": ["writeMemoryDocument"],
  // Notes `addMemoryNotes` already wrote, moved into the document as they are.
  "agent/lib/profile-memory.ts": ["takeInWaitingNotes"],
  "agent/lib/memory/search.ts": ["writeMemoryDocument", "takeInWaitingNotes"],
  // Lines already kept, merged or tidied; no new words of anyone's (consolidate, MEM merge).
  "agent/lib/memory/consolidate.ts": ["writeMemoryDocument"],
  // The save tools, each with `memoryConsentGate` as its approval.
  "agent/memory/workstreams.ts": ["saveWorkstream"],
  "agent/memory/personal_info.ts": ["patchUserProfile"],
  // A loop's status changed (closed or called off), and a new loop only on `mayBeKeptUnasked`;
  // a closed list of how they like to work, never free words.
  "agent/lib/memory/open-loops.ts": [
    "saveWorkstream",
    "saveWorkstream",
    "addMemoryNotes",
  ],
  // A moment only where `mayBeKeptUnasked` lets it by (`readElsewhere`).
  "agent/lib/memory/occasions.ts": ["keepMoment"],
  // Their answer to our own intro question, read at the door before any model turn.
  "agent/lib/messaging/intro.ts": ["addMemoryNotes"],
  // The person themselves, signed in on the web: their email, and a line they corrected.
  "agent/channels/account.ts": ["patchUserProfile"],
  "app/memory/entries/route.ts": ["correctTheirEntry"],
  "agent/lib/app/actions.ts": ["correctTheirEntry"],
} satisfies Readonly<Record<string, readonly string[]>>;

function writes() {
  // Without git: the check image has none (cold audit 163).
  const files = treeFiles(
    "agent",
    "app",
    "core",
    "compose",
    "shared",
    "web"
  ).filter(
    (path) =>
      /\.tsx?$/u.test(path) && !/(?:^|\/)tests?\/|\.test\.tsx?$/u.test(path)
  );
  const found: Record<string, string[]> = {};
  for (const path of files) {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    if (![...writers].some((writer) => text.includes(`${writer}(`))) continue;
    const source = ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      true
    );
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = ts.isIdentifier(callee)
          ? callee.text
          : ts.isPropertyAccessExpression(callee)
            ? callee.name.text
            : undefined;
        if (name !== undefined && writers.has(name)) {
          (found[path] ??= []).push(name);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

const source = (path: string) => readFileSync(path, "utf8");

/** Each node under `root` that `pick` takes, in source order. */
function every<T extends ts.Node>(
  root: ts.Node,
  pick: (node: ts.Node) => node is T
) {
  const nodes: T[] = [];
  const visit = (node: ts.Node) => {
    if (pick(node)) nodes.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return nodes;
}

/** Whether `node` is in the function `owner` itself, not in one written inside it. */
function ownedBy(node: ts.Node, owner: ts.Node) {
  for (let at = node.parent; at !== owner; at = at.parent) {
    if (ts.isFunctionLike(at)) return false;
  }
  return true;
}

describe("every way words reach the memory store (OA10)", () => {
  it("each production call to a writer is in the census, with what admits its words", () => {
    expect(writes()).toEqual(decided);
  });

  it("the save tools and every tool of the framework's memory ask memoryConsentGate", () => {
    expect(source("agent/memory/workstreams.ts")).toContain(
      "request: memoryConsentGate(savedWords)"
    );
    expect(source("agent/memory/personal_info.ts")).toContain(
      "request: memoryConsentGate(savedWords)"
    );
    // One approval for every tool the framework's memory offers, set where they are offered.
    expect(source("agent/lib/profile-memory.ts")).toContain(
      "request: memoryConsentGate(savedTextOf)"
    );
  });

  it("memoryConsentGate goes by memoryGate, and the look back by mayBeKeptUnasked", () => {
    expect(source("agent/lib/messaging/health.ts")).toContain(
      "const tainted = memoryGate(written);"
    );
    expect(source("agent/lib/memory/open-loops.ts")).toContain(
      "(await mayBeKeptUnasked(auth, words))"
    );
    expect(source("agent/lib/memory/occasions.ts")).toContain(
      "mayBeKeptUnasked(auth, found.words)"
    );
  });

  it("on a session that has read, nothing keeps a save but askedToRemember's clear yes (OA13)", () => {
    // Read from the gate's own syntax tree, so a new way to keep, however it is spelled, fails here.
    // After its `if (!state.tainted)`, `memoryGate` returns only a hold (`heldBack`), OA2's drop
    // (`{ type: "denied" }`), a removal they asked for in the empty save's branch, or what
    // `keptOnTheirYes` gave, through a `kept` bound to it alone; "not-applicable" is written nowhere
    // else after that line. `keptOnTheirYes` opens on the reading and returns before keeping on
    // anything but its yes, and every call hands it `reading`, which is `askedToRemember` alone. The
    // look back, after its own taint line, returns `false` or `askedToRemember`'s answer.
    const path = "agent/lib/messaging/taint.ts";
    const tree = ts.createSourceFile(
      path,
      source(path),
      ts.ScriptTarget.Latest,
      true
    );
    const named = (name: string) => {
      let found: ts.FunctionDeclaration | undefined;
      const visit = (node: ts.Node) => {
        if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
          found = node;
        }
        ts.forEachChild(node, visit);
      };
      visit(tree);
      if (found?.body === undefined) throw new Error(`${name} is gone.`);
      return found.body;
    };
    const text = (node: ts.Node) => node.getText(tree).replaceAll(/\s+/gu, " ");

    // The gate: the policy it returns, after the line that leaves an untainted session as it was.
    const gate = named("memoryGate");
    const [policy] = every(gate, ts.isArrowFunction);
    if (policy === undefined) throw new Error("memoryGate returns no policy.");
    const taintLine = every(policy, ts.isIfStatement).find(
      (line) => text(line.expression) === "!state.tainted"
    );
    if (taintLine === undefined)
      throw new Error("memoryGate's taint line is gone.");
    const after = (node: ts.Node) => node.getStart(tree) > taintLine.getEnd();
    const removal = every(policy, ts.isIfStatement).find(
      (line) => text(line.expression) === 'text.trim() === ""'
    );
    const inRemoval = (node: ts.Node) =>
      removal !== undefined &&
      node.getStart(tree) >= removal.thenStatement.getStart(tree) &&
      node.getEnd() <= removal.thenStatement.getEnd();
    const keeps = every(policy, ts.isStringLiteral).filter(
      (literal) => literal.text === "not-applicable" && after(literal)
    );
    expect(keeps.map((literal) => inRemoval(literal))).toEqual([true]);
    const keptFrom = every(policy, ts.isVariableDeclaration)
      .filter((declaration) => text(declaration.name) === "kept")
      .map((declaration) => text(declaration.initializer ?? declaration));
    expect(keptFrom.length).toBeGreaterThan(0);
    for (const initializer of keptFrom) {
      expect(initializer).toBe(
        "await keptOnTheirYes(state, callId, text, reading)"
      );
    }
    const returned = every(policy, ts.isReturnStatement)
      .filter((line) => ownedBy(line, policy) && after(line))
      .map((line) => text(line.expression ?? line));
    for (const expression of returned) {
      expect(
        expression.startsWith("heldBack(") ||
          expression.startsWith('{ type: "denied"') ||
          expression === "kept" ||
          (expression.startsWith("askedToRemove(") &&
            expression.includes('? "not-applicable"'))
      ).toBe(true);
    }
    const reading = every(policy, ts.isVariableDeclaration).find(
      (declaration) => text(declaration.name) === "reading"
    );
    expect(text(reading?.initializer ?? policy)).toMatch(
      /^async \(\) => \(theyAsked \?\?= await askedToRemember\(/u
    );
    // Nothing else writes the answer the gate takes as their yes.
    expect(
      every(policy, ts.isBinaryExpression)
        .filter((assigned) => text(assigned.left) === "theyAsked")
        .map((assigned) => assigned.operatorToken.getText(tree))
    ).toEqual(["??="]);

    // The one way it keeps: the reading first, and a keep only after its yes.
    const kept = named("keptOnTheirYes");
    expect(text(kept.statements[0] ?? kept)).toBe(
      "if (!(await reading())) return undefined;"
    );
    expect(
      every(kept, ts.isStringLiteral).filter(
        (literal) => literal.text === "not-applicable"
      )
    ).toHaveLength(1);
    expect(
      every(tree, ts.isCallExpression)
        .filter((call) => text(call.expression) === "keptOnTheirYes")
        .map((call) => call.getText(tree))
    ).toEqual(
      keptFrom.map((initializer) => initializer.replace(/^await /u, ""))
    );

    // The look back: after its taint line, no, or the reading's answer.
    const lookBack = named("mayBeKeptUnasked");
    const lookBackTaint = every(lookBack, ts.isIfStatement).find(
      (line) => text(line.expression) === "!state.tainted"
    );
    if (lookBackTaint === undefined)
      throw new Error("the look back's taint line is gone.");
    expect(
      every(lookBack, ts.isReturnStatement)
        .filter(
          (line) =>
            ownedBy(line, lookBack.parent) &&
            line.getStart(tree) > lookBackTaint.getEnd()
        )
        .map((line) => {
          const expression = text(line.expression ?? line);
          return expression.startsWith("askedToRemember(")
            ? "askedToRemember"
            : expression;
        })
    ).toEqual(["false", "askedToRemember"]);
  });

  it("the reading is handed every line of theirs from the stored messages, and only a measured arm's yes counts (OA16 to OA20)", () => {
    // From the syntax tree: `askedToRemember` reads their lines through `theirWordsAround` alone,
    // never this turn's words as a fall-back, and holds where that read gave nothing; it returns no,
    // or a yes only from an arm `armsCounted` lists for it (`countedReading`). `theirWordsAround` gives nothing on a failed
    // read, takes no line out as a repeat, and hands no contact card.
    const path = "agent/lib/messaging/taint.ts";
    const tree = ts.createSourceFile(
      path,
      source(path),
      ts.ScriptTarget.Latest,
      true
    );
    const named = (name: string) => {
      let found: ts.FunctionDeclaration | undefined;
      const visit = (node: ts.Node) => {
        if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
          found = node;
        }
        ts.forEachChild(node, visit);
      };
      visit(tree);
      if (found?.body === undefined) throw new Error(`${name} is gone.`);
      return found.body;
    };
    const text = (node: ts.Node) => node.getText(tree).replaceAll(/\s+/gu, " ");
    const called = (body: ts.Node) =>
      every(body, ts.isCallExpression).map((call) => text(call.expression));

    const reading = named("askedToRemember");
    expect(called(reading)).toContain("theirWordsAround");
    for (const fallBack of [
      "ownWordsOf",
      "ownWordsSinceOurReply",
      "bodiesOfTurn",
      "bodiesOfSteeredTurn",
      "recentTranscript",
    ]) {
      expect(called(reading)).not.toContain(fallBack);
    }
    expect(text(reading.statements[1] ?? reading)).toBe(
      "if (around === undefined) return false;"
    );
    const counted = every(reading, ts.isVariableDeclaration).find(
      (declaration) => text(declaration.name) === "counted"
    );
    expect(text(counted?.initializer ?? reading)).toBe(
      "countedReading( armsCounted, prompts, askedToRememberArtifact, result.answeredBy )"
    );
    const answers = every(reading, ts.isReturnStatement)
      .filter((line) => ownedBy(line, reading.parent))
      .map((line) => text(line.expression ?? line));
    expect(answers.filter((answer) => answer !== "false")).toHaveLength(1);
    for (const answer of answers.filter((each) => each !== "false")) {
      expect(answer).toMatch(/^\( ?counted !== undefined && settledAt\(/u);
    }

    const around = named("theirWordsAround");
    const failed = every(around, ts.isCatchClause);
    expect(failed).toHaveLength(1);
    expect(
      every(failed[0] ?? around, ts.isReturnStatement).map((line) =>
        text(line.expression ?? line)
      )
    ).toEqual(["undefined"]);
    expect(called(around)).not.toContain("sharedContactOfBody");
    expect(
      every(around, ts.isNewExpression).map((made) => text(made.expression))
    ).not.toContain("Set");
  });

  it("only the framework's memory and the forget path reach its backend", () => {
    const importers = treeFiles(
      "agent",
      "app",
      "core",
      "compose",
      "shared",
      "web"
    )
      .filter(
        (path) =>
          /\.tsx?$/u.test(path) && !/(?:^|\/)tests?\/|\.test\.tsx?$/u.test(path)
      )
      .filter((path) =>
        /["']@agent\/lib\/memory-backend["']/u.test(source(path))
      );
    expect(importers.toSorted()).toEqual([
      "agent/lib/memory/forget.ts",
      "agent/lib/profile-memory.ts",
    ]);
  });
});
