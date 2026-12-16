/**
 * A checkpoint's root is the same on every machine: its leaves are sorted by chain id under one
 * pinned locale, "en", never the process's own (cold audit 277). Under Danish or Norwegian
 * collation "aa" sorts after "z", so a verifier started with LANG=da_DK computed another root for
 * the same heads. "en" is what every root so far was computed under, so none of them moves; a
 * code-point sort would have moved roots and detail hashes with mixed-case keys.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkpointRoot } from "../chain";
import type { CheckpointLeaf } from "../chain";

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const leaves: CheckpointLeaf[] = [
  {
    chainId: "f001",
    tier: "R13",
    headSeq: 3,
    headHash: "c".repeat(64),
    headAt: "2026-11-19T00:00:00Z",
  },
  {
    chainId: "aa01",
    tier: "R13",
    headSeq: 7,
    headHash: "d".repeat(64),
    headAt: "2026-11-19T00:00:00Z",
  },
];

/** The root a process started under this locale computes for the same leaves. */
function rootUnder(lang: string) {
  const program = `
    import { createHash } from "node:crypto";
    import { checkpointRoot } from ${JSON.stringify(path.resolve("core/audit/chain.ts"))};
    const digest = (text) => createHash("sha256").update(text).digest("hex");
    process.stdout.write(checkpointRoot(${JSON.stringify(leaves)}, digest));
  `;
  const run = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--input-type=module", "-e", program],
    {
      encoding: "utf8",
      env: { NODE_ENV: "test", PATH: "", LANG: lang, LC_ALL: lang },
    }
  );
  if (run.status !== 0) throw new Error(run.stderr);
  return run.stdout;
}

describe("a checkpoint's root, wherever it is computed", () => {
  it("sorts its leaves as English does, so a Danish machine gets the same root", () => {
    const english = checkpointRoot(
      leaves.toSorted((left, right) =>
        left.chainId.localeCompare(right.chainId, "en")
      ),
      digest
    );
    expect(checkpointRoot(leaves, digest)).toBe(english);
    expect(rootUnder("da_DK.UTF-8")).toBe(english);
    expect(rootUnder("nb_NO.UTF-8")).toBe(english);
  });
});

describe("every sort in the audit code that feeds a hash", () => {
  it("names its locale", () => {
    const files = ["core/audit", "db/services/audit"].flatMap((folder) =>
      readdirSync(folder, { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".ts") && !file.includes("tests/"))
        .map((file) => `${folder}/${file}`)
    );
    const bare = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, at) =>
          /\.localeCompare\([^,()]*\)/u.test(line)
            ? [`${file}:${String(at + 1)}`]
            : []
        )
    );
    expect(bare).toEqual([]);
  });
});
