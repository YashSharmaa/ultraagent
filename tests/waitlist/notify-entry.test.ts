/**
 * The waitlist's notice has one way in (C3F13, ruling R3's fourth lock): `pnpm ctl waitlist
 * notify`, run by a person. No route, schedule, agent tool or composition may reach the sender, so
 * no flag or deploy can start it on its own. Read from the source, as the transcript readers are.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(directory: string): readonly string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      return entry === "node_modules" ? [] : sourceFiles(path);
    }
    return /\.(?:ts|tsx|mts)$/u.test(entry) ? [path] : [];
  });
}

/** Anything that names the sender or its module. */
const reachesTheSender =
  /scripts\/ctl\/waitlist|ctl\/waitlist["']|runWaitlistNotify|claimWaitlistNotice/u;

describe("the waitlist notice's one way in (R3)", () => {
  it("is named by nothing that runs on its own: no agent code, route, schedule or composition", () => {
    const running = ["agent", "app", "compose", "core", "web", "shared"]
      .flatMap((folder) => sourceFiles(folder))
      .filter((path) => !/\.test\.tsx?$/u.test(path));
    expect(
      running.filter((path) =>
        reachesTheSender.test(readFileSync(path, "utf8"))
      )
    ).toEqual([]);
  });

  it("is reached only through pnpm ctl's own commands", () => {
    const scripts = sourceFiles("scripts").filter(
      (path) =>
        !/\.test\.tsx?$/u.test(path) &&
        reachesTheSender.test(readFileSync(path, "utf8"))
    );
    expect(scripts.toSorted()).toEqual([
      "scripts/ctl/commands.ts",
      "scripts/ctl/waitlist.ts",
    ]);
    // The claim is the waitlist service's, called by the command and nothing else that runs.
    const db = sourceFiles("db").filter(
      (path) =>
        !/\.test\.tsx?$/u.test(path) &&
        /claimWaitlistNotice\(/u.test(readFileSync(path, "utf8"))
    );
    expect(db).toEqual([]);
  });

  it("needs a named operator in production, as every ctl write does", () => {
    const commands = readFileSync("scripts/ctl/commands.ts", "utf8");
    expect(commands).toMatch(/refuseUnnamedActor\(context, command, first\)/u);
    // Not among the reads an unnamed login may run.
    const reads = commands.slice(
      commands.indexOf(
        'new Map<string, ReadonlySet<string | undefined> | "all">(['
      ),
      commands.indexOf("]);", commands.indexOf("new Map<string, ReadonlySet"))
    );
    expect(reads).not.toMatch(/\["waitlist"/u);
  });
});
