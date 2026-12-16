/**
 * What `scripts/semgrep-gate.ts` does with Semgrep's results (decision EV12): a finding is fixed or
 * recorded with its reason and exact count, an entry nothing matches fails, a scan that missed the
 * planted code fails, and rules come only from a checkout under the one licence read.
 */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  plantedFiles,
  plantedMissed,
  readResults,
  readTriage,
  readTriageUnscanned,
  ruleFiles,
  ruleOf,
  rulesLicence,
  triageProblems,
} from "../../semgrep-gate";

function results(
  findings: readonly (readonly [string, string])[],
  errors: readonly object[] = []
) {
  return JSON.stringify({
    results: findings.map(([rule, path]) => ({
      check_id: `tmp.semgrep-rules.javascript.lang.${rule}`,
      path,
    })),
    errors,
  });
}

const reason = "False: a test harness relays its own server's response.";

describe("the triage", () => {
  it("names a rule by the last part of Semgrep's id, wherever its config was", () => {
    expect(
      ruleOf(
        "private.tmp.x.semgrep-rules.yaml.github-actions.run-shell-injection"
      )
    ).toBe("run-shell-injection");
  });

  it("passes only when every finding is recorded with its exact count", () => {
    const scan = readResults(
      results([
        ["direct-response-write", "scripts/e2e-app.ts"],
        ["direct-response-write", "scripts/e2e-gate.ts"],
      ])
    );
    const triage = readTriage(
      JSON.stringify({
        findings: [
          {
            rule: "direct-response-write",
            path: "scripts/e2e-app.ts",
            count: 1,
            reason,
          },
          {
            rule: "direct-response-write",
            path: "scripts/e2e-gate.ts",
            count: 1,
            reason,
          },
        ],
      })
    );
    expect(triageProblems(scan, triage)).toEqual([]);
  });

  it("fails a new finding, one more of a recorded kind, and an entry nothing matches any more", () => {
    const scan = readResults(
      results([
        ["direct-response-write", "scripts/e2e-app.ts"],
        ["direct-response-write", "scripts/e2e-app.ts"],
        ["gcm-no-tag-length", "db/services/vault.ts"],
      ])
    );
    const triage = readTriage(
      JSON.stringify({
        findings: [
          {
            rule: "direct-response-write",
            path: "scripts/e2e-app.ts",
            count: 1,
            reason,
          },
          {
            rule: "express-res-sendfile",
            path: "agent/x.ts",
            count: 1,
            reason,
          },
        ],
      })
    );
    expect(triageProblems(scan, triage)).toEqual([
      "direct-response-write in scripts/e2e-app.ts: 2 found, 1 recorded",
      "new: 1 × gcm-no-tag-length in db/services/vault.ts",
      "gone, so take it out of triage.json: express-res-sendfile in agent/x.ts",
    ]);
  });

  it("fails an error that stopped a rule, and only prints a file read in part", () => {
    const scan = readResults(
      results(
        [],
        [
          {
            level: "warn",
            type: ["PartialParsing", [{ path: "core/a.ts" }]],
            message: "Syntax error at line 3",
            path: "core/a.ts",
          },
          { level: "error", message: "Invalid YAML file x.yaml" },
        ]
      )
    );
    expect(triageProblems(scan, [])).toEqual([
      "Semgrep error: Invalid YAML file x.yaml",
    ]);
  });

  it("fails a warning that left a whole file unscanned, unless triage names that file (cold audit 159)", () => {
    const scan = readResults(
      results(
        [],
        [
          {
            level: "warn",
            message: "Syntax error at line 3",
            path: "core/a.ts",
          },
          {
            level: "warn",
            type: "Syntax error",
            message: "Syntax error at line core/b.ts:9:",
            path: "core/b.ts",
          },
          {
            level: "warn",
            type: "Timeout",
            message: "Timeout when running rule x on core/c.ts",
            path: "core/c.ts",
          },
          {
            level: "warn",
            type: "Lexical error",
            message: "Lexical error at line core/d.ts:1:",
            path: "core/d.ts",
          },
        ]
      )
    );
    expect(triageProblems(scan, [])).toEqual([
      "Semgrep could not scan core/a.ts at all (Syntax error at line 3): fix it, or name the file in triage.json's unscanned list with a reason",
      "Semgrep could not scan core/b.ts at all (Syntax error at line core/b.ts:9:): fix it, or name the file in triage.json's unscanned list with a reason",
      "Semgrep could not scan core/c.ts at all (Timeout when running rule x on core/c.ts): fix it, or name the file in triage.json's unscanned list with a reason",
      "Semgrep could not scan core/d.ts at all (Lexical error at line core/d.ts:1:): fix it, or name the file in triage.json's unscanned list with a reason",
    ]);
    const excused = readTriageUnscanned(
      JSON.stringify({
        findings: [],
        unscanned: [
          { path: "core/b.ts", reason },
          { path: "core/gone.ts", reason },
        ],
      })
    );
    expect(triageProblems(scan, [], excused)).toEqual([
      "Semgrep could not scan core/a.ts at all (Syntax error at line 3): fix it, or name the file in triage.json's unscanned list with a reason",
      "Semgrep could not scan core/c.ts at all (Timeout when running rule x on core/c.ts): fix it, or name the file in triage.json's unscanned list with a reason",
      "Semgrep could not scan core/d.ts at all (Lexical error at line core/d.ts:1:): fix it, or name the file in triage.json's unscanned list with a reason",
      "scanned now, so take it out of triage.json's unscanned list: core/gone.ts",
    ]);
  });

  it("refuses an entry with no reason or a count that is not whole", () => {
    for (const entry of [
      { rule: "a", path: "b", count: 1, reason: "short" },
      { rule: "a", path: "b", count: 1.5, reason },
      { rule: "a", path: "b", count: 0, reason },
    ]) {
      expect(() => readTriage(JSON.stringify({ findings: [entry] }))).toThrow(
        "Each triage entry needs a rule, a file, a whole count"
      );
    }
  });

  it("holds this repository's own triage to its shape", () => {
    const triage = readTriage(
      readFileSync(
        new URL("../../../.github/semgrep/triage.json", import.meta.url),
        "utf8"
      )
    );
    expect(triage.length).toBeGreaterThan(0);
  });
});

describe("the planted code", () => {
  it("fails a scan that missed any planted pattern", () => {
    const caught = Object.entries(plantedFiles).flatMap(([path, { rules }]) =>
      rules.map((rule) => [rule, `/src/${path}`] as const)
    );
    expect(plantedMissed(readResults(results(caught)))).toEqual([]);
    expect(plantedMissed(readResults(results(caught.slice(1))))).toEqual([
      `missed: ${caught[0]?.[0] ?? ""} in planted.ts`,
    ]);
  });
});

/** A rules checkout with one rule file, under the licence given. */
function checkout(licence: string) {
  const folder = mkdtempSync(join(tmpdir(), "semgrep-rules-"));
  writeFileSync(join(folder, "LICENSE"), `${licence}\n`);
  mkdirSync(join(folder, "javascript"), { recursive: true });
  writeFileSync(join(folder, "javascript", "rule.yaml"), "rules: []\n");
  return folder;
}

describe("the rules", () => {
  it("come only from a checkout under the Semgrep Rules License, each file there", () => {
    const folder = checkout(rulesLicence);
    expect(ruleFiles("# a note\njavascript/rule.yaml\n", folder)).toEqual([
      "javascript/rule.yaml",
    ]);
    expect(() => ruleFiles("javascript/none.yaml\n", folder)).toThrow(
      "has no javascript/none.yaml"
    );
    expect(() => ruleFiles("../rule.yaml\n", folder)).toThrow(
      "Not a rule file"
    );
  });

  it("are refused from a checkout under any other licence", () => {
    const folder = checkout("GNU AFFERO GENERAL PUBLIC LICENSE Version 3");
    expect(() => ruleFiles("javascript/rule.yaml\n", folder)).toThrow(
      "not under the Semgrep Rules License"
    );
  });
});
