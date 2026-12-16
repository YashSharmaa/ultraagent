/**
 * Whether a pull request may merge into main (decision CI5). GitHub enforces the ruleset
 * (`main-stage1.json`: `Security scans`, CI12) itself. `pnpm ci:gate` asks the whole gate of a
 * pull request before anyone merges it: it is open, it targets main, and every check the ruleset
 * requires finished with success on its head commit. `pnpm ci:local` runs every other check on
 * one's own machine. `--stage 1`, the one ruleset here, is still taken (cold audit 346).
 */
import { readFileSync } from "node:fs";
import { z } from "zod";

const rulesetSchema = z.object({
  rules: z.array(
    z.object({
      type: z.string(),
      parameters: z
        .object({
          required_status_checks: z
            .array(z.object({ context: z.string() }))
            .optional(),
        })
        .optional(),
    })
  ),
});

/** The ruleset a stage names, from the repository's root (cold audit 346). */
export function rulesetOfStage(stage: 1) {
  return `.github/rulesets/main-stage${String(stage)}.json`;
}

/** `--stage`: 1, the one ruleset here, whether it is given or not (CI5, CI12). */
export function stageOf(value: string | undefined): 1 {
  if (value === undefined || value === "1") return 1;
  throw new Error(`--stage is 1, the one ruleset here, not "${value}".`);
}

/** The check names the ruleset requires, read from the file GitHub would read. */
export function requiredChecks(rulesetPath: string): string[] {
  const ruleset = rulesetSchema.parse(
    JSON.parse(readFileSync(rulesetPath, "utf8"))
  );
  return ruleset.rules.flatMap(
    ({ type, parameters }) =>
      (type === "required_status_checks"
        ? parameters?.required_status_checks?.map(({ context }) => context)
        : undefined) ?? []
  );
}

/** What `gh pr view --json state,baseRefName,headRefOid,statusCheckRollup` gives back. */
export const pullRequestSchema = z.object({
  state: z.string(),
  baseRefName: z.string(),
  headRefOid: z.string(),
  // A check run has a name, a status and a conclusion; a commit status a context and a state.
  statusCheckRollup: z.array(
    z.object({
      name: z.string().nullish(),
      context: z.string().nullish(),
      status: z.string().nullish(),
      conclusion: z.string().nullish(),
      state: z.string().nullish(),
      startedAt: z.string().nullish(),
    })
  ),
});
type PullRequest = z.infer<typeof pullRequestSchema>;

export interface GateVerdict {
  readonly passed: boolean;
  readonly lines: readonly string[];
}

/** One line per thing that was asked, and passed only when every line held. */
export function gateVerdict(
  pullRequest: PullRequest,
  required: readonly string[]
): GateVerdict {
  const lines: string[] = [];
  let passed = required.length > 0;
  if (required.length === 0) {
    lines.push("no: the ruleset requires no check, so this gate is blind");
  }
  const open = pullRequest.state === "OPEN";
  lines.push(
    `${open ? "ok" : "no"}: the pull request is ${pullRequest.state.toLowerCase()}`
  );
  const toMain = pullRequest.baseRefName === "main";
  lines.push(
    `${toMain ? "ok" : "no"}: it targets ${pullRequest.baseRefName}${toMain ? "" : ", not main"}`
  );
  passed = passed && open && toMain;
  for (const name of required) {
    // A check run again keeps its old result beside the new one: the newest decides.
    const latest = pullRequest.statusCheckRollup
      .filter((check) => (check.name ?? check.context) === name)
      .toSorted((a, b) =>
        (b.startedAt ?? "").localeCompare(a.startedAt ?? "")
      )[0];
    const result =
      latest === undefined
        ? "did not run"
        : latest.context
          ? (latest.state ?? "").toLowerCase()
          : latest.status !== "COMPLETED"
            ? "still running"
            : (latest.conclusion ?? "").toLowerCase();
    const ok = result === "success";
    passed = passed && ok;
    lines.push(
      `${ok ? "ok" : "no"}: ${name} ${ok ? "passed" : result || "has no result"} on ${pullRequest.headRefOid.slice(0, 12)}`
    );
  }
  return { passed, lines };
}
