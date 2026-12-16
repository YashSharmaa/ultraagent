import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { processEnvironment } from "../../../shared/environment/process";
import { acceptanceFilesFolder } from "../acceptance-files";

/** A made-up folder that holds the files. */
function folder() {
  const files = mkdtempSync(join(tmpdir(), "acceptance-files-"));
  writeFileSync(join(files, "invoice-1147.pdf"), "made up");
  return files;
}

describe("where the acceptance tests' files are", () => {
  it("takes --files, then ACCEPTANCE_FILES, and says plainly when a named folder lacks them", () => {
    const files = folder();
    expect(acceptanceFilesFolder({ files })).toBe(files);
    expect(
      acceptanceFilesFolder({ environment: { ACCEPTANCE_FILES: files } })
    ).toBe(files);
    const empty = mkdtempSync(join(tmpdir(), "acceptance-files-none-"));
    expect(() => acceptanceFilesFolder({ files: empty })).toThrow(
      /No invoice-1147.pdf/u
    );
  });

  it("has no default folder, and says what to set when none is named", () => {
    expect(() => acceptanceFilesFolder({})).toThrow(
      /Pass --files <folder> or set ACCEPTANCE_FILES/u
    );
    expect(() =>
      acceptanceFilesFolder({ environment: { ACCEPTANCE_FILES: "" } })
    ).toThrow(/Pass --files <folder> or set ACCEPTANCE_FILES/u);
  });
});

describe("a document lane that scores nothing (cold audit 156)", () => {
  it("starts without the tests' files, which only --score reads", () => {
    const empty = mkdtempSync(join(tmpdir(), "acceptance-files-none-"));
    // A bad origin is refused at start, before anything runs: the run got past the files.
    const run = spawnSync(
      join("node_modules", ".bin", "tsx"),
      ["scripts/e2e-documents.ts", "--public-origin", "http://not-https"],
      {
        encoding: "utf8",
        timeout: 60_000,
        env: {
          NODE_ENV: "test",
          PATH: processEnvironment().PATH ?? "",
          HOME: tmpdir(),
          ACCEPTANCE_FILES: empty,
        },
      }
    );
    expect(run.stderr).not.toMatch(/invoice-1147\.pdf/u);
    expect(run.stderr).toMatch(/--public-origin takes an https origin/u);
    // As long as the spawn itself may take: a cold tsx start is about 1.7 s alone, and past 5 s
    // under a whole test run (the beta two gate's two checks). What is held is the refusal, not a time.
  }, 60_000);
});
