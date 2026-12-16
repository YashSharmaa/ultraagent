/**
 * The resolved control plane at a git ref against the one in this tree, byte for byte (HKA1).
 *
 * Moving a block out of `config/control-plane.ts` into a file it reads (WX2, HKA1) must leave the
 * plane exactly as it was. This builds both from their own `config/` and `core/`, each in a copy of
 * its own, and compares the file plane's canonical JSON (key order, `undefined` and any function
 * included) and, at every market status, every market as the founders' overlay leaves it with no
 * row applied, with the policy version each gives. Nothing reads the environment or a database.
 *
 *   pnpm exec tsx scripts/plane-compare.ts --ref c392b727
 *   pnpm exec tsx scripts/plane-compare.ts --ref c392b727 --take config/control-plane.ts --take config/features.ts --take config/stacks.ts
 *
 * `--take` names what the tree's side takes from this tree, laid over the ref (default `config`,
 * `core` and `tsconfig.json`), so one builder's move can be compared while others work beside it.
 * Exit 0 when every comparison is the same, 1 on any difference, which it names.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";

const { values } = parseArgs({
  options: {
    ref: { type: "string", default: "HEAD" },
    take: { type: "string", multiple: true },
    out: { type: "string" },
  },
});

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const planeParts = ["config", "core", "tsconfig.json"];
const taken = values.take ?? planeParts;
const work = values.out ?? mkdtempSync(join(tmpdir(), "plane-compare-"));
mkdirSync(work, { recursive: true });

/** Run in each copy with its own tsconfig, so `@core/` is that copy's core. */
const fingerprint = `
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import plane from "./config/control-plane.ts";
import { buildEffectiveControlPlane } from "./core/control-plane/overrides.ts";

const statuses = ["live", "beta", "internal", "waitlist", "off", "hold", "deny"] as const;
const canonical = (value: unknown) =>
  JSON.stringify(value, (_key, inner: unknown) =>
    typeof inner === "function"
      ? "fn:" + String(inner)
      : inner === undefined
        ? "__undefined__"
        : inner
  );
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const file = canonical(plane);
writeFileSync("plane.json", file);
const rows: Record<string, string> = { file: sha(file) };
for (const status of statuses) {
  const atStatus = {
    ...plane,
    markets: Object.fromEntries(
      Object.entries(plane.markets).map(([id, entry]) => [id, { ...entry, status }])
    ),
  };
  const effective = buildEffectiveControlPlane({ file: atStatus, layers: [], declarations: [] });
  rows["version " + status] = effective.version;
  const markets: string[] = [];
  for (const [id, entry] of Object.entries(effective.plane.markets)) {
    const text = canonical(entry);
    markets.push(text);
    rows[status + " " + id] = sha(text);
  }
  writeFileSync("effective-" + status + ".json", "[" + markets.join(",") + "]");
}
process.stdout.write(JSON.stringify({ length: file.length, rows }));
`;

const fingerprintSchema = z.object({
  length: z.number(),
  rows: z.record(z.string(), z.string()),
});

function prepare(root: string) {
  symlinkSync(
    join(repositoryRoot, "node_modules"),
    join(root, "node_modules"),
    "dir"
  );
  writeFileSync(join(root, "fingerprint.ts"), fingerprint);
}

function archiveAt(ref: string, root: string) {
  mkdirSync(root, { recursive: true });
  const tarball = execFileSync("git", ["archive", ref, ...planeParts], {
    cwd: repositoryRoot,
    maxBuffer: 1 << 30,
  });
  execFileSync("tar", ["-x", "-C", root], { input: tarball });
}

function run(root: string) {
  const output = execFileSync(
    join(repositoryRoot, "node_modules/.bin/tsx"),
    ["fingerprint.ts"],
    { cwd: root, maxBuffer: 1 << 30, encoding: "utf8" }
  );
  return fingerprintSchema.parse(JSON.parse(output));
}

const atRef = join(work, "ref");
const atTree = join(work, "tree");
archiveAt(values.ref, atRef);
archiveAt(values.ref, atTree);
for (const part of taken) {
  const from = join(repositoryRoot, part);
  const to = join(atTree, part);
  rmSync(to, { recursive: true, force: true });
  if (existsSync(from)) cpSync(from, to, { recursive: true });
}
prepare(atRef);
prepare(atTree);

const before = run(atRef);
const after = run(atTree);
const names = [
  ...new Set([...Object.keys(before.rows), ...Object.keys(after.rows)]),
];
const differing = names.filter(
  (name) => before.rows[name] !== after.rows[name]
);
const marketRows = names.filter(
  (name) => name !== "file" && !name.startsWith("version ")
);

process.stdout.write(
  [
    `ref ${values.ref} against this tree (taken: ${taken.join(", ")})`,
    `file plane: ${before.rows.file === after.rows.file ? "same" : "DIFFERENT"}, ${String(before.length)} and ${String(after.length)} characters of canonical JSON, sha256 ${String(after.rows.file)}`,
    ...names
      .filter((name) => name.startsWith("version "))
      .map(
        (name) =>
          `${name.slice("version ".length)}: policy ${String(after.rows[name])} ${before.rows[name] === after.rows[name] ? "same" : `DIFFERENT from ${String(before.rows[name])}`}`
      ),
    `markets at every status: ${String(marketRows.length - differing.filter((name) => marketRows.includes(name)).length)} of ${String(marketRows.length)} the same`,
    ...differing.slice(0, 20).map((name) => `  differs: ${name}`),
    `copies and their JSON: ${work}`,
    "",
  ].join("\n")
);
process.exitCode = differing.length > 0 || marketRows.length === 0 ? 1 : 0;
