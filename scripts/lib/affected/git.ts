/**
 * The change, read from git: every file that differs between a base (by default the merge base
 * with origin/main) and the tree, committed and uncommitted, or a named head. Texts are read only
 * when a rule asks, so a picture or a sound in the diff is never decoded.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export interface FileChange {
  readonly path: string;
  readonly status: "added" | "modified" | "deleted";
  readonly before: () => string | undefined;
  readonly after: () => string | undefined;
}

const git = (repo: string, args: readonly string[]) =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "pipe"],
  });

const show = (repo: string, ref: string, path: string) => {
  try {
    return git(repo, ["show", `${ref}:${path}`]);
  } catch {
    return undefined;
  }
};

export function resolveRef(repo: string, ref: string) {
  return git(repo, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();
}

/** The merge base of a head (the tree's HEAD by default) with origin/main. */
export function defaultBase(repo: string, head = "HEAD") {
  return git(repo, ["merge-base", "origin/main", head]).trim();
}

function parseStatus(line: string) {
  const [code = "", ...rest] = line.split("\t");
  const path = rest.join("\t");
  const status = code.startsWith("A")
    ? ("added" as const)
    : code.startsWith("D")
      ? ("deleted" as const)
      : ("modified" as const);
  return { path, status };
}

/** Changes from the base to a head commit, or to the working tree (tracked and untracked). */
export function changesFromGit(input: {
  readonly repo: string;
  readonly base: string;
  readonly head: string | undefined;
}): FileChange[] {
  const { repo, base, head } = input;
  const range = head === undefined ? [base] : [base, head];
  const listed = git(repo, [
    "diff",
    "--name-status",
    "--no-renames",
    ...range,
    "--",
  ])
    .split("\n")
    .filter(Boolean)
    .map(parseStatus);
  if (head === undefined) {
    for (const path of git(repo, ["ls-files", "--others", "--exclude-standard"])
      .split("\n")
      .filter(Boolean)) {
      listed.push({ path, status: "added" });
    }
  }
  return listed.map(({ path, status }) => ({
    path,
    status,
    before: () => (status === "added" ? undefined : show(repo, base, path)),
    after: () => {
      if (status === "deleted") {
        return undefined;
      }
      if (head !== undefined) {
        return show(repo, head, path);
      }
      try {
        return readFileSync(join(repo, path), "utf8");
      } catch {
        return undefined;
      }
    },
  }));
}

/**
 * A head's tree written out once under a scratch folder, beside the repository's own
 * `node_modules` by a link, so the language service and vitest read that commit as it is.
 */
export function materialise(repo: string, head: string, scratch: string) {
  const sha = resolveRef(repo, head);
  const dir = join(scratch, `tree-${sha.slice(0, 12)}`);
  const done = join(dir, ".affected-tree");
  if (existsSync(done)) {
    return dir;
  }
  mkdirSync(dir, { recursive: true });
  const archive = execFileSync(
    "git",
    ["-C", repo, "archive", "--format=tar", sha],
    {
      maxBuffer: 1 << 30,
    }
  );
  execFileSync("tar", ["-x", "-C", dir], {
    input: archive,
    maxBuffer: 1 << 30,
  });
  if (!existsSync(join(dir, "node_modules"))) {
    symlinkSync(join(repo, "node_modules"), join(dir, "node_modules"));
  }
  writeFileSync(done, `${sha}\n`);
  return dir;
}
