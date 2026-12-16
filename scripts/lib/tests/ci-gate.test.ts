/**
 * CI as a hard gate on pull requests to main (decision CI5): the ruleset names the check the
 * workflows really run, and `pnpm ci:gate` passes a pull request only when every check it names
 * passed on its head commit.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  gateVerdict,
  requiredChecks,
  rulesetOfStage,
  stageOf,
} from "../ci-gate";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const rulesetPath = fileURLToPath(
  new URL(".github/rulesets/main-stage1.json", root)
);
const ruleset: unknown = JSON.parse(read(".github/rulesets/main-stage1.json"));

type Check = Parameters<typeof gateVerdict>[0]["statusCheckRollup"][number];

function run(
  name: string,
  conclusion: string,
  startedAt = "2026-11-12T10:00:00Z",
  status = "COMPLETED"
): Check {
  return { name, status, conclusion, startedAt };
}

function pullRequest(
  checks: readonly Check[],
  overrides: Partial<{ state: string; baseRefName: string }> = {}
) {
  return {
    state: "OPEN",
    baseRefName: "main",
    headRefOid: "0123456789abcdef0123456789abcdef01234567",
    statusCheckRollup: [...checks],
    ...overrides,
  };
}

// What the ruleset for main requires: the one check a workflow in this repository runs.
const inRuleset = ["Security scans"];
// Two made-up required checks, for the gate's own verdicts.
const required = ["All checks", "Security scans"];

/**
 * Stage 1 (`main-stage1.json`, CI12) is the one ruleset here, the one GitHub applies; `pnpm ci:gate`
 * asks it with or without `--stage 1` (cold audit 346), and `pnpm ci:local` runs every other check
 * on one's own machine (architecture.md, CI5).
 */
describe("the gate's stage", () => {
  it("asks Security scans alone at stage 1, the ruleset GitHub applies today", () => {
    expect(stageOf("1")).toBe(1);
    expect(rulesetOfStage(1)).toBe(".github/rulesets/main-stage1.json");
    const stageOne = requiredChecks(
      fileURLToPath(new URL(rulesetOfStage(stageOf("1")), root))
    );
    expect(stageOne).toEqual(["Security scans"]);
    const onlyScans = gateVerdict(
      pullRequest([run("Security scans", "SUCCESS")]),
      stageOne
    );
    expect(onlyScans.passed).toBe(true);
  });

  it("asks the one ruleset without --stage, and takes 1 and nothing else", () => {
    expect(stageOf(undefined)).toBe(1);
    expect(() => stageOf("2")).toThrow(/--stage is 1, the one ruleset here/u);
    expect(() => stageOf("3")).toThrow(/--stage is 1, the one ruleset here/u);
  });
});

describe("the ruleset for main", () => {
  it("requires Security scans, from its workflow on every pull request to main", () => {
    expect(requiredChecks(rulesetPath)).toEqual(inRuleset);
    const security = read(".github/workflows/security.yml");
    expect(security).toMatch(/^ {4}name: Security scans$/mu);
    expect(security).toMatch(
      /^ {2}pull_request:\n {4}branches:\n {6}- main$/mu
    );
  });

  // A ruleset that asks a check no workflow here runs would hold every pull request forever.
  it("is the only ruleset, and every check a ruleset asks is a workflow this repository runs", () => {
    const rulesets = readdirSync(new URL(".github/rulesets/", root));
    expect(rulesets).toEqual(["main-stage1.json"]);
    const workflows = readdirSync(new URL(".github/workflows/", root)).map(
      (file) =>
        /^name: (.+)$/mu.exec(read(`.github/workflows/${file}`))?.[1]?.trim()
    );
    for (const file of rulesets) {
      for (const check of requiredChecks(
        fileURLToPath(new URL(`.github/rulesets/${file}`, root))
      )) {
        expect(workflows).toContain(check);
      }
    }
  });

  it("holds the default branch with no one to bypass it, to checks from GitHub Actions alone", () => {
    expect(ruleset).toMatchObject({
      target: "branch",
      enforcement: "active",
      conditions: { ref_name: { include: ["~DEFAULT_BRANCH"] } },
      bypass_actors: [],
    });
    const rules = JSON.stringify(ruleset);
    for (const type of ["deletion", "non_fast_forward", "pull_request"]) {
      expect(rules).toContain(`{"type":"${type}"`);
    }
    expect(rules).toContain('"strict_required_status_checks_policy":true');
    // 15368 is GitHub Actions, so a status anything else posts cannot stand in for a run.
    expect(rules.match(/"integration_id":15368/gu)).toHaveLength(
      inRuleset.length
    );
  });

  // The gate turns hard after three runs of main in a row pass, so none of them may be cut short.
  it("runs every commit on main to the end, and replaces only a pull request's older run", () => {
    const workflow = read(".github/workflows/security.yml");
    expect(workflow).toMatch(
      /^ {2}group: [\w-]+-(?:\$\{\{ github\.workflow \}\}-)?\$\{\{ github\.event\.pull_request\.number \|\| github\.sha \}\}$/mu
    );
    expect(workflow).toContain(
      "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"
    );
  });
});

describe("pnpm ci:gate", () => {
  it("lets an open pull request to main through when both checks passed", () => {
    const verdict = gateVerdict(
      pullRequest([
        run("All checks", "SUCCESS"),
        run("Security scans", "SUCCESS"),
      ]),
      required
    );
    expect(verdict.passed).toBe(true);
    expect(verdict.lines).toEqual([
      "ok: the pull request is open",
      "ok: it targets main",
      "ok: All checks passed on 0123456789ab",
      "ok: Security scans passed on 0123456789ab",
    ]);
  });

  it.each([
    [
      "a check failed",
      [run("All checks", "FAILURE"), run("Security scans", "SUCCESS")],
      "no: All checks failure on 0123456789ab",
    ],
    [
      "a check is still running",
      [
        run("All checks", "SUCCESS"),
        run("Security scans", "", undefined, "IN_PROGRESS"),
      ],
      "no: Security scans still running on 0123456789ab",
    ],
    [
      "a check never ran",
      [run("All checks", "SUCCESS")],
      "no: Security scans did not run on 0123456789ab",
    ],
    [
      "a check was cancelled",
      [run("All checks", "CANCELLED"), run("Security scans", "SUCCESS")],
      "no: All checks cancelled on 0123456789ab",
    ],
    [
      "a check was skipped",
      [run("All checks", "SKIPPED"), run("Security scans", "SUCCESS")],
      "no: All checks skipped on 0123456789ab",
    ],
  ])("holds it back when %s", (_case, checks, line) => {
    const verdict = gateVerdict(pullRequest(checks), required);
    expect(verdict.passed).toBe(false);
    expect(verdict.lines).toContain(line);
  });

  it("holds back a pull request to another branch, or one no longer open", () => {
    const green = [
      run("All checks", "SUCCESS"),
      run("Security scans", "SUCCESS"),
    ];
    const elsewhere = gateVerdict(
      pullRequest(green, { baseRefName: "feature/x" }),
      required
    );
    expect(elsewhere.passed).toBe(false);
    expect(elsewhere.lines).toContain("no: it targets feature/x, not main");
    const merged = gateVerdict(
      pullRequest(green, { state: "MERGED" }),
      required
    );
    expect(merged.passed).toBe(false);
    expect(merged.lines).toContain("no: the pull request is merged");
  });

  it("reads a commit status as well as a check run", () => {
    const status = { context: "Security scans", state: "SUCCESS" };
    expect(
      gateVerdict(pullRequest([run("All checks", "SUCCESS"), status]), required)
        .passed
    ).toBe(true);
  });

  it("reads the newest run of a check that ran twice", () => {
    const early = "2026-11-12T09:00:00Z";
    const late = "2026-11-12T11:00:00Z";
    const passedLater = [
      run("All checks", "FAILURE", early),
      run("All checks", "SUCCESS", late),
      run("Security scans", "SUCCESS"),
    ];
    expect(gateVerdict(pullRequest(passedLater), required).passed).toBe(true);
    const failedLater = [
      run("All checks", "SUCCESS", early),
      run("All checks", "FAILURE", late),
      run("Security scans", "SUCCESS"),
    ];
    expect(gateVerdict(pullRequest(failedLater), required).passed).toBe(false);
  });

  // Anti-vacuity: a gate that asks for nothing must not pass.
  it("fails when the ruleset requires no check", () => {
    const verdict = gateVerdict(pullRequest([]), []);
    expect(verdict.passed).toBe(false);
    expect(verdict.lines[0]).toBe(
      "no: the ruleset requires no check, so this gate is blind"
    );
  });
});
