/**
 * pnpm affected [--base <ref>] [--head <ref>] [--tree <path>] [--map <path>] [--evidence <path>] [--json] [--explain]
 *
 * What a change must run: the unit tests related to it, the real-stack lanes it can reach with the
 * reason for each, the two smoke lanes, or WIDE (the whole system) with why. The base is the merge
 * base with origin/main by default and the tree the working copy, committed and uncommitted;
 * `--head` reads a commit instead, written out once under `--scratch` (the system's temp folder by
 * default). Exit 0 with a plan, 3 when wide, 2 on an error (aff-select).
 *
 * pnpm affected:round   (`--round`)
 *
 * A builder's checks for the working tree's own uncommitted change alone (base HEAD): the unit test
 * files to run, vitest's related tests and the tests the trace reaches, as one command, and the
 * files to lint. No lane. Exit 0, or 2 on an error (AFG52).
 */
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  changesFromGit,
  defaultBase,
  materialise,
  resolveRef,
} from "./lib/affected/git";
import { readLaneHarness, readLaneMap } from "./lib/affected/lane-map";
import { planReport, roundReport, selectAffected } from "./lib/affected/plan";
import { vitestRelated } from "./lib/affected/related";

const packageScripts = z.object({ scripts: z.record(z.string(), z.string()) });

async function main() {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      head: { type: "string" },
      tree: { type: "string" },
      map: { type: "string" },
      evidence: { type: "string" },
      scratch: { type: "string" },
      json: { type: "boolean", default: false },
      explain: { type: "boolean", default: false },
      round: { type: "boolean", default: false },
    },
  });
  const repo = resolve(values.tree ?? process.cwd());
  // A round's change is what is not committed yet: from HEAD to the working tree.
  const base = resolveRef(
    repo,
    values.base ??
      (values.round ? "HEAD" : defaultBase(repo, values.head ?? "HEAD"))
  );
  const head = values.head;
  const root =
    head === undefined
      ? repo
      : materialise(repo, head, values.scratch ?? tmpdir());
  const changes = changesFromGit({ repo, base, head });
  const { scripts } = packageScripts.parse(
    JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  );
  // Every lane the tree has: one `test:e2e-<lane>` script each.
  const lanes = Object.keys(scripts)
    .flatMap((name) => /^test:e2e-([a-z0-9-]+)$/u.exec(name)?.[1] ?? [])
    .toSorted();
  // The lane map and its harness list sit together; `--map` names a map kept outside the tree read
  // (a branch written out by `--head` that predates it), and its list beside it, unless `--evidence`.
  const mapPath = resolve(values.map ?? join(root, "scripts/lane-map.json"));
  const plan = await selectAffected({
    root,
    base,
    head: head ?? "working tree",
    changes,
    laneMap: readLaneMap(mapPath),
    harness: readLaneHarness(
      root,
      scripts,
      values.evidence ?? join(dirname(mapPath), "lib/lane-map/evidence.json")
    ),
    lanes,
    related: (files) => Promise.resolve(vitestRelated(root, files)),
    explain: values.explain,
  });
  if (values.round) {
    process.stdout.write(
      `${values.json ? JSON.stringify(plan.round, null, 2) : roundReport(plan)}\n`
    );
    return 0;
  }
  process.stdout.write(
    `${values.json ? JSON.stringify(plan, null, 2) : planReport(plan)}\n`
  );
  return plan.wide ? 3 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write(
    `affected: ${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exitCode = 2;
}
