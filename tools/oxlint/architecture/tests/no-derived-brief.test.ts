import { RuleTester } from "oxlint/plugins-dev";
import { describe, test } from "vitest";
import { noDerivedBriefRule } from "@tools/oxlint/architecture/rules/no-derived-brief.ts";

RuleTester.describe = describe;
RuleTester.it = test;
RuleTester.itOnly = test.only;

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

function at(filename: string, code: string) {
  return { code, cwd: "/repo", filename: `/repo/${filename}` };
}

function refused(filename: string, code: string) {
  return { ...at(filename, code), errors: [{ messageId: "brief" as const }] };
}

// OWN7: our reading of what they asked never reaches the places their own words alone decide.
tester.run("local-architecture/no-derived-brief", noDerivedBriefRule, {
  valid: [
    // The worker's note and the answer's mode read it, as they may.
    at(
      "agent/lib/orchestration/control.ts",
      'import { briefOf } from "@core/orchestration/brief"; briefOf(task.derivedBrief);'
    ),
    at(
      "core/orchestration/answer-mode.ts",
      "const answer = input.derivedBrief;"
    ),
    // An errand's own brief, a draft's, is not our reading of what they asked.
    at(
      "agent/lib/errands/conductor.ts",
      "const says = spec.brief ?? spec.label;"
    ),
    // Their own words, where consent and the judge read them.
    at("core/judge/run.ts", "const asked = task.request;"),
    // A test may read anything.
    at(
      "core/judge/tests/a.test.ts",
      'import "@core/orchestration/brief"; task.derivedBrief;'
    ),
  ],
  invalid: [
    refused(
      "core/judge/run.ts",
      'import { briefOf } from "@core/orchestration/brief";'
    ),
    refused("core/judge/run.ts", 'import "../orchestration/brief";'),
    refused("core/judge/run.ts", "const goal = task.derivedBrief;"),
    refused("core/judge/run.ts", 'const goal = task["derivedBrief"];'),
    refused("core/judge/run.ts", "const { derivedBrief } = task;"),
    refused("core/browser/look-only.ts", "asksToTransact(task.derivedBrief);"),
    refused("agent/lib/errands/siblings.ts", "const read = root.derivedBrief;"),
    refused("agent/lib/circles/approvals.ts", "ask(task.derivedBrief);"),
    refused(
      "agent/subagents/browser-agent/lib/commit.ts",
      "confirm(job.derivedBrief);"
    ),
    refused("core/documents/report.ts", "askedForFile(task.derivedBrief);"),
    refused("core/orchestration/pick.ts", "pickAsked(task.derivedBrief);"),
  ],
});
