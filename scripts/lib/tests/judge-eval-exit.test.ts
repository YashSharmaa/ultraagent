/**
 * `pnpm eval:judge` ends with exit 1 when what it printed is a fail, as its sibling evals do (cold
 * audit 351): the send check's verdict "fails", a claims finding, or a call that failed. The script
 * calls the paid judge as it loads, so it is read here, never run.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync("scripts/judge-eval.ts", "utf8");
const ending = source.slice(source.lastIndexOf("} finally {"));

describe("pnpm eval:judge's exit code", () => {
  it("is 1 on a failing send check, a claims finding or a failed call", () => {
    expect(ending).toMatch(/process\.exitCode = 1/u);
    expect(ending).toMatch(/sendCheck\?\.verdict === "fails"/u);
    expect(ending).toMatch(/claims\?\.findings\.length/u);
    expect(ending).toMatch(/failures\.length > 0/u);
  });
});
