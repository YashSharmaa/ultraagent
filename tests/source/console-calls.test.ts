/**
 * Every console line production code writes holds codes and nothing else (observability plan 3.11,
 * A1; F54, decision SFC4): a string literal, `errorTagOf(…)` or `failureTagOf(…)`, or a template
 * of those. Durable logs keep a line for 180 days where no erasure reaches it, and a raw error
 * prints its message and its cause, which for a failed query is its parameters. What else a line
 * may carry is listed below by file, each a closed code, a count or an id of ours, reviewed once;
 * the list may only shrink, and an entry nothing uses any more fails here too.
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { treeFiles } from "./tree-files";

const production = [
  "agent",
  "app",
  "web",
  "core",
  "adapters",
  "compose",
  "db",
  "shared",
  "config",
  "instrumentation.ts",
  "proxy.ts",
];

/** The calls that turn an error into a code (`core/telemetry/sanitize.ts`). */
const tags = new Set(["errorTagOf", "failureTagOf"]);

/** Reviewed: what each file's lines may carry besides codes, and why it is one. */
const reviewed = {
  // The telemetry port's console sink: spans and points reach it through the hub's sanitizer.
  "adapters/telemetry/console/port.ts": [
    "span.traceId",
    "span.name",
    "String(Math.round(span.durationMs))",
    "span.outcome",
    "JSON.stringify(span.attributes)",
    "point.name",
    "String(point.value)",
    "JSON.stringify(point.labels)",
  ],
  // `logFailure`, the named helper: a place's code, an error's tag and a random trace id.
  "agent/lib/messaging/trace.ts": [
    "where",
    'cause instanceof Error ? tag : "unknown"',
    'trace ? ` trace=${trace.traceId}` : ""',
  ],
  // A place in a closed union.
  "agent/channels/uploads.ts": ["where"],
  // A web account route's name, a literal from its route table (decision FCO9).
  "agent/channels/account.ts": ["name"],
  // A place's route name, a literal from its route table (WD7), as the account's.
  "agent/channels/places.ts": ["name"],
  // Run ids, statuses, outcomes and counts of ours.
  "agent/hooks/scheduled-run-completion.ts": [
    "identity.runId",
    "String(requests.length)",
    "waiting.id",
    "event.data.outcome",
    "String(status)",
    "outcome.kind",
    "completed.run.reportStatus",
    "completed.run.id",
    "runId",
  ],
  "agent/lib/schedules/dispatch.ts": [
    "claim.run.id",
    "String(claim.run.attempts)",
    "String(runs.length)",
    "String(materializedRunIds.length)",
    "String(reports.length)",
  ],
  "agent/lib/schedules/report.ts": [
    "claimed.run.id",
    "claimed.job.conversationChannel",
    "claimed.run.status",
    "accepted.deliveryId",
    "String(released)",
    "runId",
  ],
  "agent/lib/schedules/report-lifecycle.ts": [
    "report.runId",
    "status",
    "String(released)",
  ],
  // A line's health, from a closed set.
  "agent/lib/channel-signals.ts": ["event.health"],
  // Why a takeover opened no link, as a closed code.
  "agent/lib/live/offer.ts": ["code"],
  // A channel kind, a country, a rate card's category and a price: nobody in it.
  // How many of the world's jobs were released, and their ids: queue job numbers, nothing of a
  // message (OPH39).
  "agent/lib/workflow-world.ts": [
    "String(released.length)",
    'released.join(", ")',
  ],
  "agent/lib/messaging/events.ts": [
    "channel",
    'country ?? "unknown"',
    "category",
    "String(billable)",
    'usd === undefined ? "unknown" : String(usd)',
  ],
  // An ops view's name, from the route table.
  "app/ops/api/v1/_lib/serve.ts": ["spec.view"],
  // The sinks injected log functions default to: each line they get is built from codes.
  "compose/alerts.ts": ["line"],
  "compose/stack.ts": ["line"],
  "compose/status.ts": ["line"],
  // A checkpoint's sequence, an anchor's error code, and a verify finding's codes and numbers.
  "compose/ledger-jobs.ts": [
    "String(written.seq)",
    'written.anchorFailure ?? "no anchor can serve this deployment"',
    "finding.code",
    'finding.chainId ?? "-"',
    'String(finding.seq ?? "-")',
    'String(finding.checkpoint ?? "-")',
    // How many copies went late, the first and last checkpoint's number, and the store's id (OPH30).
    "String(count)",
    "String(fromSeq)",
    "String(toSeq)",
    'anchor?.adapter ?? "-"',
  ],
  // An adapter's name, a place's code, and the boot check's own lines.
  "compose/production.ts": ["adapter", "where", "line"],
} satisfies Record<string, readonly string[]>;
const reviewedIn = new Map<string, readonly string[]>(Object.entries(reviewed));

function productionFiles() {
  // Without git: the check image has none (cold audit 163).
  return treeFiles(...production).filter(
    (file) =>
      /\.tsx?$/u.test(file) &&
      !/(?:^|\/)tests\//u.test(file) &&
      !/\.test\.tsx?$/u.test(file)
  );
}

function isTagCall(node: ts.Node) {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    tags.has(node.expression.text)
  );
}

interface Finding {
  readonly where: string;
  readonly what: string;
}

/** One file's console calls, and each argument that is not a code there. */
function uncheckedIn(
  file: string,
  source: string,
  allowed: ReadonlySet<string>,
  seen: Set<string>
) {
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const isCode = (node: ts.Expression): boolean => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      return true;
    }
    if (isTagCall(node)) return true;
    if (ts.isTemplateExpression(node)) {
      return node.templateSpans.every(({ expression }) => isCode(expression));
    }
    const text = node.getText(tree).replaceAll(/\s+/gu, " ");
    if (allowed.has(text)) {
      seen.add(text);
      return true;
    }
    return false;
  };
  const unchecked: Finding[] = [];
  let calls = 0;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "console"
    ) {
      calls += 1;
      for (const argument of node.arguments) {
        if (!isCode(argument)) {
          const line =
            tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
          unchecked.push({
            where: `${file}:${String(line)}`,
            what: argument.getText(tree).replaceAll(/\s+/gu, " ").slice(0, 80),
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { unchecked, calls };
}

/** Every console call's arguments that are not codes, and every reviewed text each file used. */
function consoleLines() {
  const unchecked: Finding[] = [];
  const used = new Map<string, Set<string>>();
  let calls = 0;
  for (const file of productionFiles()) {
    const source = readFileSync(file, "utf8");
    if (!source.includes("console.")) continue;
    const seen = new Set<string>();
    used.set(file, seen);
    const one = uncheckedIn(
      file,
      source,
      new Set(reviewedIn.get(file) ?? []),
      seen
    );
    unchecked.push(...one.unchecked);
    calls += one.calls;
  }
  return { unchecked, used, calls };
}

const found = consoleLines();

describe("what production code writes to the console (F54)", () => {
  it("is codes, every line: no raw error, message, object or person's words (was 46 unchecked)", () => {
    expect(found.calls).toBeGreaterThan(90);
    expect(found.unchecked).toEqual([]);
  });

  it("lists nothing reviewed that no line uses any more, so the list only shrinks", () => {
    const stale = [...reviewedIn].flatMap(([file, texts]) =>
      texts
        .filter((text) => !found.used.get(file)?.has(text))
        .map((text) => `${file}: ${text}`)
    );
    expect(stale).toEqual([]);
  });

  it("refuses a raw error, its message, an object of fields or a value nobody reviewed", () => {
    const probe = [
      'console.warn("[x] failed", { cause });',
      "console.error(cause instanceof Error ? cause.message : '');",
      "console.error(`[x] ${String(cause)}`);",
      "console.error(`[x] ${where}`);",
      "console.error(`[x] ${errorTagOf(cause)} ${failureTagOf(cause)}`);",
      'console.info("[x] plain");',
    ].join("\n");
    const { unchecked, calls } = uncheckedIn(
      "probe.ts",
      probe,
      new Set(),
      new Set()
    );
    expect(calls).toBe(6);
    expect(unchecked.map(({ where }) => where)).toEqual([
      "probe.ts:1",
      "probe.ts:2",
      "probe.ts:3",
      "probe.ts:4",
    ]);
  });
});
