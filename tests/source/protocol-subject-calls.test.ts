/**
 * Protocol code never asks the gate as nobody (AGB-gate-5). At `internal` and `beta` the gate opens
 * only to a call that carries the person's subject (FD2, CBT1; `#subjectAccess` in
 * `compose/gate.ts`), and a refused content screen reads as a screen that is off, words handed on
 * unread, so a call built without the person is refused for founders and testers alike, or worse,
 * lets outside words through unread. Twice a fix gave the subject to some calls and not others.
 * This walks the agent protocols' code with the TypeScript parser and holds that it builds no
 * stack and no `ctl` of its own: every stack and `ctl` comes from `personStack`
 * (`agent/lib/person-stack.ts`) or `personsTurnStack` (`agent/lib/turn-stack.ts`), which always
 * carry the subject, and this holds that they do. A call of
 * `stackFor`, or an object literal with both `market` and `signal` (a hand-built `ctl`), fails
 * here, unless `exceptions` names it with why it is no person's call.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** The agent protocols' code: the doors, the tools, and the app's errand as its run goes. */
const protocolRoots = [
  "agent/tools/agent_peers.ts",
  "agent/tools/find_time.ts",
  // Agents round 2, s2: errands with businesses, a table asked of the place's own agent first, and
  // an agent's offer paid only on a yes bound to it (AGR-s2-1 to AGR-s2-4).
  "agent/tools/business_errand.ts",
  "agent/tools/reservations.ts",
  "agent/tools/pay_mandates.ts",
  "agent/tools/agent_apps.ts",
  // Agents round 2, s3: which bots on the chat channel may reach them (AGR-s3-1); a bot's message
  // and the peer-transcript check live under `agent/lib/a2a`, already walked.
  "agent/tools/agent_bots.ts",
  "agent/lib/a2a",
  "agent/lib/mcp",
  "agent/channels/oauth.ts",
  "agent/channels/mcp-server.ts",
  "agent/channels/a2a.ts",
  "agent/channels/discovery.ts",
  "agent/lib/schedules/dispatch.ts",
];

/**
 * A stack or `ctl` built by hand that is truly no person's, by `file:line`, with its reason. Each
 * is the deployment's own work with nobody's words in it. Empty: none is needed today.
 */
const exceptions: Readonly<Record<string, string>> = {};

function filesOf(path: string): readonly string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
    entry.name === "tests" || entry.name.startsWith(".")
      ? []
      : filesOf(join(path, entry.name))
  );
}

const protocolFiles = protocolRoots
  .flatMap(filesOf)
  .filter((file) => /\.tsx?$/u.test(file) && !/\.test\.tsx?$/u.test(file));

function hasProperty(node: ts.ObjectLiteralExpression, name: string) {
  return node.properties.some(
    (property) =>
      (ts.isPropertyAssignment(property) ||
        ts.isShorthandPropertyAssignment(property)) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      property.name.text === name
  );
}

interface Finding {
  readonly at: string;
  readonly what: "stackFor" | "hand-built ctl";
}

/** Every stack built and every `ctl` written by hand in one file's source. */
function findingsIn(file: string, text: string): readonly Finding[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: Finding[] = [];
  const at = (node: ts.Node) =>
    `${file}:${String(source.getLineAndCharacterOfPosition(node.getStart()).line + 1)}`;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ((ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "stackFor") ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "stackFor"))
    ) {
      found.push({ at: at(node), what: "stackFor" });
    }
    if (
      ts.isObjectLiteralExpression(node) &&
      hasProperty(node, "market") &&
      hasProperty(node, "signal")
    ) {
      found.push({ at: at(node), what: "hand-built ctl" });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const findings = protocolFiles.flatMap((file) =>
  findingsIn(file, readFileSync(file, "utf8"))
);

describe("protocol code asks the gate only as the person (AGB-gate-5)", () => {
  it("walks the protocols' code, so a pass is not a walk that saw nothing", () => {
    expect(protocolFiles).toEqual(
      expect.arrayContaining([
        "agent/tools/agent_peers.ts",
        "agent/tools/find_time.ts",
        "agent/tools/business_errand.ts",
        "agent/tools/reservations.ts",
        "agent/tools/pay_mandates.ts",
        "agent/lib/a2a/business.ts",
        "agent/lib/a2a/offers.ts",
        "agent/lib/a2a/inbound.ts",
        "agent/lib/a2a/turn.ts",
        "agent/lib/mcp/served.ts",
        "agent/channels/oauth.ts",
        "agent/lib/schedules/dispatch.ts",
      ])
    );
    const read = protocolFiles.map((file) => readFileSync(file, "utf8"));
    expect(read.join("\n")).toMatch(/personsTurnStack\(/u);
    expect(read.join("\n")).toMatch(/personStack\(/u);
  });

  it("catches a stack built by hand and a hand-built ctl", () => {
    const planted = [
      "const stack = productionComposition.stackFor(market);",
      "await stack.contentScreen.screen(input, { market, signal: AbortSignal.timeout(1) });",
      "await stack.authorize(action, { market: owner.market, signal, correlationHash: undefined });",
    ].join("\n");
    expect(
      findingsIn("planted.ts", planted).map((finding) => finding.what)
    ).toEqual(["stackFor", "hand-built ctl", "hand-built ctl"]);
  });

  it("builds no stack and no ctl of its own outside the person's helpers", () => {
    expect(
      findings
        .filter((finding) => exceptions[finding.at] === undefined)
        .map((finding) => `${finding.at} (${finding.what})`)
    ).toEqual([]);
  });

  it("has the person's helpers carry the subject on every ctl they build", () => {
    const ctls: boolean[] = [];
    for (const file of [
      "agent/lib/person-stack.ts",
      "agent/lib/turn-stack.ts",
    ]) {
      const source = ts.createSourceFile(
        file,
        readFileSync(file, "utf8"),
        ts.ScriptTarget.Latest,
        true
      );
      const visit = (node: ts.Node) => {
        if (
          ts.isObjectLiteralExpression(node) &&
          hasProperty(node, "market") &&
          hasProperty(node, "signal")
        ) {
          ctls.push(hasProperty(node, "correlationHash"));
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(ctls.length).toBeGreaterThanOrEqual(2);
    expect(ctls.every(Boolean)).toBe(true);
  });

  it("keeps no exception that no longer matches a call", () => {
    const seen = new Set(findings.map((finding) => finding.at));
    expect(Object.keys(exceptions).filter((at) => !seen.has(at))).toEqual([]);
  });
});
