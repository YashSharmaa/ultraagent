/**
 * The repository's files under some paths, as `git ls-files --cached --others --exclude-standard`
 * lists them, without git: the check image copies the tree with no `.git` and has no git, so a
 * source guard that asked git could not run in CI (cold audit 163). It walks with
 * `textFilesUnder` (`tools/policy-checks/source-files.ts`) and leaves out what `.gitignore` names.
 * `tests/source/tree-files.test.ts` holds it to git's own listing where git is there to ask.
 */
import { readFileSync } from "node:fs";
import { textFilesUnder } from "../../tools/policy-checks/source-files";

interface IgnoreRule {
  readonly negated: boolean;
  readonly directoryOnly: boolean;
  readonly pattern: RegExp;
}

/** One `.gitignore` line as a rule. A pattern with no slash matches a name at any depth. */
function ruleOf(line: string): IgnoreRule | undefined {
  const trimmed = line.trim();
  if (trimmed === "" || trimmed.startsWith("#")) return undefined;
  const negated = trimmed.startsWith("!");
  let body = negated ? trimmed.slice(1) : trimmed;
  const directoryOnly = body.endsWith("/");
  if (directoryOnly) body = body.slice(0, -1);
  const anchored = body.includes("/");
  if (body.startsWith("/")) body = body.slice(1);
  const glob = body
    .split("*")
    .map((part) => part.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&"))
    .join("[^/]*");
  return {
    negated,
    directoryOnly,
    pattern: new RegExp(anchored ? `^${glob}$` : `(?:^|/)${glob}$`, "u"),
  };
}

const rules = readFileSync(".gitignore", "utf8")
  .split("\n")
  .flatMap((line) => ruleOf(line) ?? []);

/** Whether `.gitignore` leaves a file out: the last rule that matches it, or a folder above it. */
export function ignored(file: string) {
  const segments = file.split("/");
  // A folder that is ignored hides everything in it, and git cannot take a file back out of it.
  for (let depth = 1; depth < segments.length; depth += 1) {
    const folder = segments.slice(0, depth).join("/");
    let out = false;
    for (const rule of rules) {
      if (rule.pattern.test(folder)) out = !rule.negated;
    }
    if (out) return true;
  }
  let out = false;
  for (const rule of rules) {
    if (!rule.directoryOnly && rule.pattern.test(file)) out = !rule.negated;
  }
  return out;
}

/** Every text file under these paths (the whole tree with none), that git would list. */
export function treeFiles(...paths: string[]) {
  return (paths.length === 0 ? ["."] : paths)
    .flatMap((path) => textFilesUnder(".", path))
    .map((file) => file.replace(/^\.\//u, ""))
    .filter((file) => !ignored(file));
}
