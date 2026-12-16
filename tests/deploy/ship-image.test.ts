/**
 * scripts/ship-image.sh, building off the box (decision RBB5): its dry run lists every step and
 * calls nothing, the digest is compared on both sides before compose's tag is trusted, and it
 * never names the code machine's image tags. Its live proof was a podman save and load into a
 * separate store, with the ids matching.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const root = mkdtempSync(join(tmpdir(), "ship-image-"));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function dryRun(args: readonly string[]) {
  const traps = join(root, `traps-${String(Math.random()).slice(2)}`);
  mkdirSync(traps);
  const log = join(traps, "called.log");
  for (const program of [
    "docker",
    "podman",
    "ssh",
    "git",
    "sed",
    "shasum",
    "sha256sum",
    "mktemp",
  ]) {
    writeFileSync(
      join(traps, program),
      `#!/bin/sh\necho "$0" >> "${log}"\nexit 97\n`,
      {
        mode: 0o755,
      }
    );
  }
  const result = spawnSync(
    "/bin/sh",
    [resolve("scripts/ship-image.sh"), ...args],
    {
      env: { NODE_ENV: "test", PATH: traps, HOME: root },
      encoding: "utf8",
    }
  );
  return {
    status: result.status,
    out: result.stdout,
    err: result.stderr,
    called: existsSync(log) ? readFileSync(log, "utf8") : "",
  };
}

describe("scripts/ship-image.sh", () => {
  it("lists the build, the save, the load and both digests, and runs nothing in a dry run", () => {
    const run = dryRun(["--to", "root@small-box", "--dry-run"]);
    expect({ status: run.status, err: run.err, called: run.called }).toEqual({
      status: 0,
      err: "",
      called: "",
    });
    const order = [
      'test -z "$(git status --porcelain)"',
      "pnpm exec vitest run evals/attacks evals/provenance --maxWorkers=2",
      "docker build --pull --build-arg PACKAGES_AS_OF=$(git rev-parse HEAD) --platform linux/amd64 --tag agent:ship-<commit> .",
      "docker image inspect --format '{{.Id}}' agent:ship-<commit>",
      "docker save --output",
      'test "$there_sum" = "$here_sum"',
      "docker tag agent:ship-<commit> agent:local",
      'test "$there_id" = "$here_id"',
    ].map((text) => run.out.indexOf(text));
    expect(order.every((at) => at > -1)).toBe(true);
    expect(order.toSorted((a, b) => a - b)).toEqual(order);
    expect(run.out).toContain("8 steps. Nothing ran.");
  });

  it("skips the build for an image already built", () => {
    const run = dryRun([
      "--to",
      "root@small-box",
      "--image",
      "agent:ready",
      "--engine",
      "podman",
      "--dry-run",
    ]);
    expect(run.status).toBe(0);
    expect(run.out).not.toContain(" build ");
    expect(run.out).toContain("podman save --output");
    expect(run.out).toContain("5 steps. Nothing ran.");
  });

  // A release ships a commit: a dirty tree stops it before anything is built (cold audit 271).
  it("refuses a tree with changes or untracked files before it builds anything", () => {
    const repo = join(root, `repo-${String(Math.random()).slice(2)}`);
    mkdirSync(join(repo, "scripts"), { recursive: true });
    writeFileSync(
      join(repo, "scripts/ship-image.sh"),
      readFileSync("scripts/ship-image.sh")
    );
    const git = (...args: string[]) =>
      spawnSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
        {
          cwd: repo,
          encoding: "utf8",
        }
      );
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "a commit");
    writeFileSync(join(repo, "untracked.txt"), "not committed\n");
    const bin = join(repo, "bin");
    mkdirSync(bin);
    const log = join(root, `called-${String(Math.random()).slice(2)}.log`);
    for (const program of ["docker", "pnpm", "ssh"]) {
      writeFileSync(
        join(bin, program),
        `#!/bin/sh\necho "$0 $*" >> "${log}"\nexit 0\n`,
        {
          mode: 0o755,
        }
      );
    }
    const result = spawnSync(
      "/bin/sh",
      ["scripts/ship-image.sh", "--to", "root@small-box"],
      {
        cwd: repo,
        env: { NODE_ENV: "test", PATH: `${bin}:/usr/bin:/bin`, HOME: root },
        encoding: "utf8",
      }
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Commit first: a release ships a commit.");
    expect(existsSync(log) ? readFileSync(log, "utf8") : "").toBe("");
  });

  it("refuses the code machine's image tags, and anything that would be a second command", () => {
    for (const args of [
      ["--as", "sandbox-image:latest"],
      ["--as", "agent:local;rm"],
      ["--to", "root@box && reboot"],
      ["--remote-engine", "docker; reboot"],
      ["--engine", "nerdctl"],
    ]) {
      const run = dryRun(["--to", "root@small-box", ...args, "--dry-run"]);
      expect(run.status).toBe(2);
      expect(run.called).toBe("");
    }
  });
});
