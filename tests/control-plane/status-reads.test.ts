/**
 * The census that keeps "testers get everything the founders get" one rule (FD2, decision CBT2). A
 * closed-beta tester stands at `internal` with the founders (the founders' answer (a)), so every
 * read of a market standing at `internal` reaches them too, today and for switches added later:
 * nothing has to be listed for a tester to get it. What still differs (answer (b)) is a read that
 * relaxes a protection for the founders, or is the founders' own: it asks `foundersOnly`
 * (core/control-plane/everything.ts) with whether the person is one INTERNAL_SUBJECTS lists, or
 * checks that list itself. Every comparison of a status with `"internal"` left in product code is
 * named here with what it is, so a new one fails this test until it chooses.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..");
const folders = [
  "agent",
  "app",
  "compose",
  "config",
  "core",
  "db",
  "adapters",
  "shared",
];

/**
 * `shared`: the founders and the testers beside them both get it (a feature, a vendor exception
 * keyed on the market's standing, a size or a budget). `founders-only`: the same file checks the
 * person against INTERNAL_SUBJECTS before it relaxes anything. `plumbing`: wording, severities or
 * a status read beside the others.
 */
type Category = "shared" | "founders-only" | "plumbing";

/** Each file's reads of `internal`, how many, and what they are. */
const readsOfInternalStatus = {
  "agent/lib/agent-mail/introduce.ts": {
    count: 1,
    category: "shared",
    why: "Everyone at internal gets their own address, told once (AMH13).",
  },
  "agent/lib/apps/connection/connect.ts": {
    count: 1,
    category: "shared",
    why: "The shared one-tap apps (answer (d)).",
  },
  "agent/lib/apps/connection/offer.ts": {
    count: 1,
    category: "shared",
    why: "The shared one-tap apps (answer (d)).",
  },
  "agent/lib/decisions/fields.ts": {
    count: 1,
    category: "shared",
    why: "Jev's field reads (answer (c)).",
  },
  "agent/lib/deferred-tools.ts": {
    count: 1,
    category: "shared",
    why: "A founders' switch (FD1).",
  },
  "agent/lib/groups/splits.ts": {
    count: 1,
    category: "shared",
    why: "The money last mile, on at internal for the founders and testers (FD1, EON3).",
  },
  "agent/lib/investors/deals.ts": {
    count: 1,
    category: "shared",
    why: "A DocSend link opened in the agent's browser at internal, for testers too (EON1).",
  },
  "agent/lib/media/scans.ts": {
    count: 1,
    category: "shared",
    why: "The page reader's switch (FD1).",
  },
  "agent/lib/memory/search.ts": {
    count: 1,
    category: "shared",
    why: "A founders' switch (FD1).",
  },
  "agent/lib/messaging/abuse.ts": {
    count: 1,
    category: "founders-only",
    why: "A tester's trap brush-off waits on its reading's pass (RT4, CBT2).",
  },
  "agent/lib/messaging/action-cards.ts": {
    count: 1,
    category: "shared",
    why: "The money last mile, on at internal for the founders and testers (FD1, EON3).",
  },
  "agent/lib/messaging/dataflow.ts": {
    count: 1,
    category: "shared",
    why: "The taint layer's mode (FD1).",
  },
  "agent/lib/messaging/inbound.ts": {
    count: 1,
    category: "shared",
    why: "Cards counted (FD1).",
  },
  "agent/lib/messaging/outbound.ts": {
    count: 1,
    category: "shared",
    why: "The send-time check, on is safer.",
  },
  "agent/lib/messaging/screen.ts": {
    count: 2,
    category: "shared",
    why: "The content screen and its boundary's steps (SCV1), on is safer.",
  },
  "agent/lib/messaging/welcome-line.ts": {
    count: 1,
    category: "plumbing",
    why: "Reads beta beside internal.",
  },
  "agent/lib/money/place.ts": {
    count: 2,
    category: "shared",
    why: "The money last mile (on at internal, FD1, EON3) and commits on real sites.",
  },
  "agent/lib/proactive/before-moments.ts": {
    count: 1,
    category: "shared",
    why: "A founders' switch (FD1).",
  },
  "agent/lib/proactive/checkins.ts": {
    count: 1,
    category: "founders-only",
    why: "Operator check-ins: a founder on INTERNAL_SUBJECTS alone.",
  },
  "agent/lib/proactive/follow-ups.ts": {
    count: 1,
    category: "shared",
    why: "A founders' switch (FD1).",
  },
  "agent/lib/steps/online.ts": {
    count: 1,
    category: "shared",
    why: "Jev's online step check (answer (c)).",
  },
  "agent/subagents/browser-agent/lib/sites.ts": {
    count: 2,
    category: "shared",
    why: "Commits on real sites, and the money last mile (on at internal, FD1, EON3).",
  },
  "agent/tools/apps.ts": {
    count: 1,
    category: "shared",
    why: "A founders' switch (FD1).",
  },
  "agent/tools/send_reaction_gif.ts": {
    count: 1,
    category: "shared",
    why: "A library GIF's rating.",
  },
  "app/ops/(console)/dashboard/_lib/read.ts": {
    count: 1,
    category: "plumbing",
    why: "Reads beta and live beside internal.",
  },
  "compose/alerts.ts": {
    count: 1,
    category: "founders-only",
    why: "Operator alerts go to the INTERNAL_SUBJECTS chats alone.",
  },
  "compose/gated-ports/apps.ts": {
    count: 3,
    category: "shared",
    why: "The shared one-tap apps (answer (d)).",
  },
  "compose/gated-ports/browser.ts": {
    count: 1,
    category: "shared",
    why: "The browser's request policy (FD1).",
  },
  "compose/stack.ts": {
    count: 1,
    category: "founders-only",
    why: "A tester's own day of spend; the founders keep the market's (answer (b)).",
  },
  "core/beta/invite.ts": {
    count: 1,
    category: "plumbing",
    why: "Where testers may be given a place: internal or beta (CBT3).",
  },
  "core/browser/real-sites.ts": {
    count: 1,
    category: "shared",
    why: "Real sites in the browser (RV1).",
  },
  "core/compliance/blocks.ts": {
    count: 1,
    category: "shared",
    why: "Signed-in steps: the founders take that legal risk for testers too (answer (a)).",
  },
  "core/compute/egress.ts": {
    count: 2,
    category: "founders-only",
    why: "A code machine's way out: a founder alone, beside the status (S-RES-2, CBT2).",
  },
  "core/compute/workspace.ts": {
    count: 1,
    category: "shared",
    why: "The workspace quota at internal.",
  },
  "core/control-plane/compute-limits.ts": {
    count: 2,
    category: "shared",
    why: "Machine sizes, and the throttles that are off while nobody's use is read (known issue).",
  },
  "core/control-plane/decide.ts": {
    count: 3,
    category: "shared",
    why: "Who stands at internal, and the open-retention and founders-test exceptions (answers (c), (d)).",
  },
  "core/control-plane/doctor.ts": {
    count: 2,
    category: "plumbing",
    why: "The doctor's severities.",
  },
  "core/control-plane/everything.ts": {
    count: 1,
    category: "founders-only",
    why: "The rule itself.",
  },
  "core/control-plane/market-resolution.ts": {
    count: 1,
    category: "plumbing",
    why: "Reads beta beside internal.",
  },
  "core/control-plane/overrides.ts": {
    count: 6,
    category: "shared",
    why: "FD1's overlay: every feature, the live view and the stack (answer (f)); where a market at internal keeps its listed people's data, in the cell's own places (CBA9); and that no row or env entry raises a refused country's market to internal or above (CBA14).",
  },
  "core/errands/plan.ts": {
    count: 1,
    category: "shared",
    why: "A chain's budget question.",
  },
  "core/media/spoken-replies.ts": {
    count: 1,
    category: "shared",
    why: "Spoken replies (VR2).",
  },
  "core/proactive/help.ts": {
    count: 1,
    category: "shared",
    why: "A founders' switch (FD1).",
  },
  "core/telemetry/population.ts": {
    count: 1,
    category: "plumbing",
    why: "Which markets' KPI days the founders' console shows whatever their size: a view's small-cell floor, nothing a person gets (OPH25).",
  },
} satisfies Readonly<
  Record<
    string,
    {
      readonly count: number;
      readonly category: Category;
      readonly why: string;
    }
  >
>;

/** The relaxations that stay the founders' own, each asking `foundersOnly` (answer (b)). */
const foundersOnlyReads = [
  "core/abuse/feature.ts",
  "core/turn/disclosure.ts",
  "core/turn/entry.ts",
  "agent/instructions/20-role.ts",
  "agent/lib/messaging/greetings.ts",
  "agent/lib/messaging/intro.ts",
  "agent/lib/memory/moments.ts",
  "agent/lib/circles/people.ts",
];

function sourceFiles(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (name === "node_modules" || name === "tests" || name === "_tests")
      return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name) ? [path] : [];
  });
}

/** How many `x === "internal"` or `x !== "internal"` comparisons a file holds. */
function readsOfInternal(path: string) {
  const text = readFileSync(path, "utf8");
  if (!text.includes('"internal"')) return 0;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  let count = 0;
  const visit = (node: ts.Node) => {
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        node.operatorToken.kind ===
          ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
      [node.left, node.right].some(
        (side) => ts.isStringLiteral(side) && side.text === "internal"
      )
    ) {
      count += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return count;
}

describe("every read of internal says who it is for (FD2, CBT2)", () => {
  const found = Object.fromEntries(
    folders
      .flatMap((folder) => sourceFiles(join(root, folder)))
      .map((path) => [relative(root, path), readsOfInternal(path)] as const)
      .filter(([, count]) => count > 0)
  );

  it("finds no read of internal that is not named, and no name that is stale", () => {
    const counts = Object.fromEntries(
      Object.entries(readsOfInternalStatus).map(([path, entry]) => [
        path,
        entry.count,
      ])
    );
    expect(found).toEqual(counts);
  });

  it("keeps each founders-only relaxation asking foundersOnly", () => {
    const unasked = foundersOnlyReads.filter(
      (path) =>
        !readFileSync(join(root, path), "utf8").includes("foundersOnly(")
    );
    expect(unasked).toEqual([]);
  });

  it("checks the founders' list in each founders-only file", () => {
    const unchecked = Object.entries(readsOfInternalStatus).flatMap(
      ([path, entry]) => {
        if (entry.category !== "founders-only") return [];
        const text = readFileSync(join(root, path), "utf8");
        return /founder|internalSubjects|INTERNAL_SUBJECTS/u.test(text)
          ? []
          : [path];
      }
    );
    expect(unchecked).toEqual([]);
  });
});
