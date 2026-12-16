/**
 * The source guards read the tree without git (cold audit 163): the check image copies the tree
 * with no `.git` and installs no git, so a guard that ran `git ls-files` threw there and held
 * nothing in CI. Where git is here, `treeFiles` lists what git lists.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ignored, treeFiles } from "./tree-files";

const sourceGuards = readdirSync("tests/source")
  .filter((file) => file.endsWith(".ts"))
  .map((file) => `tests/source/${file}`);

describe("the source guards in a tree with no .git", () => {
  it("never ask git for the files", () => {
    const asking = sourceGuards.filter((file) =>
      /execFileSync\(\s*"git"|spawnSync\(\s*"git"/u.test(
        readFileSync(file, "utf8")
      )
    );
    expect(asking).toEqual(
      // This test's own comparison below, which runs only where git is.
      ["tests/source/tree-files.test.ts"]
    );
  });

  it("leaves out what .gitignore names, a folder's contents included", () => {
    expect(ignored("node_modules/zod/index.js")).toBe(true);
    expect(ignored("agent/node_modules/x.js")).toBe(true);
    expect(ignored(".env.local")).toBe(true);
    expect(ignored(".env.example")).toBe(false);
    expect(ignored("tsconfig.tsbuildinfo")).toBe(true);
    expect(ignored(".worktrees/a2/agent/agent.ts")).toBe(true);
    expect(ignored("agent/agent.ts")).toBe(false);
  });

  it.skipIf(!existsSync(".git"))(
    "lists the same source files git lists, where git is here to ask",
    () => {
      const code = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/u;
      const paths = ["agent", "app", "core", "config", "shared", "db"];
      const fromGit = execFileSync(
        "git",
        ["ls-files", "--cached", "--others", "--exclude-standard", ...paths],
        { encoding: "utf8" }
      )
        .split("\n")
        .filter((file) => code.test(file) && existsSync(file))
        .toSorted();
      const walked = treeFiles(...paths)
        .filter((file) => code.test(file))
        .toSorted();
      expect(walked).toEqual(fromGit);
    },
    60_000
  );
});
