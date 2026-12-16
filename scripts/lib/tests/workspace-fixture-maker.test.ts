/**
 * `test:e2e-workspace` makes its fixtures with a maker kept outside git
 * (`scripts/lib/workspace/fixture-maker.ts`). v0.33.20's gate 3 found no fixtures in the temp
 * folder, ran the maker, and stopped before a single job: its `xlsx.ts` could not find `fflate`,
 * because the `node_modules` beside the maker was a link to a removed checkout (B4X11,
 * SXR3I-88). Each case here makes a maker of its own in a folder outside the tree, importing
 * packages only the tree holds, and runs it as the lane does.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { processEnvironment } from "../../../shared/environment/process.ts";
import { ensureFixtures, runFixtureMaker } from "../workspace/fixture-maker.ts";

const tree = fileURLToPath(new URL("../../../", import.meta.url));
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

/** A folder outside the tree with a maker of `lines` and a file of its own beside it. */
function makerFolder(lines: readonly string[]) {
  const root = mkdtempSync(join(tmpdir(), "fixture-maker-"));
  folders.push(root);
  const harness = join(root, "tools", "fixture-harness");
  const fixtures = join(harness, "fixtures");
  mkdirSync(fixtures, { recursive: true });
  writeFileSync(join(harness, "package.json"), '{ "type": "module" }\n');
  writeFileSync(
    join(fixtures, "lib.ts"),
    'export const named = "made by the outside maker";\n'
  );
  writeFileSync(join(fixtures, "make.ts"), [...lines, ""].join("\n"));
  return { harness, maker: join(fixtures, "make.ts"), out: join(root, "made") };
}

/** The maker's first lines: where it writes, and a zip as `xlsx.ts` writes a workbook. */
const zipLines = [
  'import { mkdirSync, writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  'import { strToU8, zipSync } from "fflate";',
  'import { named } from "./lib.ts";',
  'const out = process.argv[process.argv.indexOf("--out") + 1] ?? "";',
  "mkdirSync(out, { recursive: true });",
  'writeFileSync(join(out, "made.zip"), zipSync({ "named.txt": strToU8(named) }));',
];

function run(maker: string, out: string) {
  const made = runFixtureMaker({
    tree,
    maker,
    out,
    environment: processEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { status: made.status, said: `${made.stdout}${made.stderr}` };
}

describe("the workspace fixture maker, run from the tree", () => {
  it(
    "finds its packages in the tree when the link beside it points at a removed worktree (B4X11, SXR3I-88)",
    { timeout: 60_000 },
    () => {
      // `pdfkit` as `documents.ts` imports it: its own packages are none of the tree's, so they
      // are found as Node finds them, from inside the tree's `node_modules`.
      const { harness, maker, out } = makerFolder([
        ...zipLines,
        'import PdfWriter from "pdfkit";',
        "const pdf = new PdfWriter();",
        "const parts: Buffer[] = [];",
        'pdf.on("data", (part: Buffer) => parts.push(part));',
        'pdf.on("end", () => writeFileSync(join(out, "made.pdf"), Buffer.concat(parts)));',
        "pdf.text(named);",
        "pdf.end();",
      ]);
      symlinkSync(
        join(harness, "..", "..", "removed-checkout", "node_modules"),
        join(harness, "node_modules")
      );
      const made = run(maker, out);
      expect(made.said).not.toContain("ERR_MODULE_NOT_FOUND");
      expect(made.status).toBe(0);
      expect(
        readFileSync(join(out, "made.zip")).subarray(0, 2).toString()
      ).toBe("PK");
      expect(
        readFileSync(join(out, "made.pdf")).subarray(0, 5).toString()
      ).toBe("%PDF-");
    }
  );

  it(
    "takes the tree's own packages over a copy of the same name beside it (SXR3I-88)",
    { timeout: 60_000 },
    () => {
      const { harness, maker, out } = makerFolder(zipLines);
      // What a link to an older tree would hold: a package of the same name that is not the tree's.
      const stale = join(harness, "node_modules", "fflate");
      mkdirSync(stale, { recursive: true });
      writeFileSync(
        join(stale, "package.json"),
        '{ "name": "fflate", "type": "module", "main": "index.js" }\n'
      );
      writeFileSync(
        join(stale, "index.js"),
        'export const strToU8 = () => { throw new Error("a stale fflate"); };\nexport const zipSync = strToU8;\n'
      );
      const made = run(maker, out);
      expect(made.said).not.toContain("a stale fflate");
      expect(made.status).toBe(0);
      expect(existsSync(join(out, "made.zip"))).toBe(true);
    }
  );
});

/**
 * A maker that writes WS-03's statement and a manifest listing it, and notes each run; with
 * `writes: false` its manifest lists the statement but it writes none.
 */
function statementMaker(writes: boolean) {
  return makerFolder([
    'import { createHash } from "node:crypto";',
    'import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";',
    'import { join } from "node:path";',
    'const out = process.argv[process.argv.indexOf("--out") + 1] ?? "";',
    'mkdirSync(join(out, "WS-03"), { recursive: true });',
    'const csv = "date,amount\\n13/04/2026,120.50\\n";',
    ...(writes
      ? ['writeFileSync(join(out, "WS-03", "statement.csv"), csv);']
      : []),
    'appendFileSync(join(out, "runs.log"), "made\\n");',
    'const file = { name: "statement.csv", path: "statement.csv", sha256: createHash("sha256").update(csv).digest("hex"), bytes: Buffer.byteLength(csv), mediaType: "text/csv" };',
    'writeFileSync(join(out, "manifest.json"), JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), missing: [], jobs: { "WS-03": { files: [file], serves: [], reference: [], key: {} } } }));',
  ]);
}

describe("the workspace lane's fixtures in the temp folder", () => {
  const ensure = (maker: string, out: string) =>
    ensureFixtures({
      folder: out,
      jobs: ["WS-03"],
      maker,
      tree,
      environment: processEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
    });

  it(
    "are made again when a file the manifest lists is gone, as the system's temp cleaner leaves them (B4X11, SXR3I-88)",
    { timeout: 60_000 },
    () => {
      const { maker, out } = statementMaker(true);
      ensure(maker, out);
      rmSync(join(out, "WS-03", "statement.csv"));
      const manifest = ensure(maker, out);
      expect(readFileSync(join(out, "runs.log"), "utf8")).toBe("made\nmade\n");
      expect(existsSync(join(out, "WS-03", "statement.csv"))).toBe(true);
      expect(manifest.jobs["WS-03"]?.files.map(({ name }) => name)).toEqual([
        "statement.csv",
      ]);
    }
  );

  it(
    "are refused, naming the file, when the maker leaves one it lists missing (SXR3I-88)",
    { timeout: 60_000 },
    () => {
      const { maker, out } = statementMaker(false);
      expect(() => ensure(maker, out)).toThrow(/WS-03\/statement\.csv/u);
    }
  );
});
