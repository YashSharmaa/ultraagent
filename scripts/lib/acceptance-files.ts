/**
 * Where the acceptance tests' made-up files are (invoice-1147.pdf, the agreement, the bank export),
 * one rule for every script that reads them: `--files <folder>`, then `ACCEPTANCE_FILES`. There is
 * no default folder: the files are not in this repository, so a run that needs them says plainly
 * what to set, checked once at start instead of failing on the first file it opens (RC1).
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

export function acceptanceFilesFolder(options: {
  readonly files?: string | undefined;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}) {
  const named = options.files ?? options.environment?.ACCEPTANCE_FILES;
  if (named === undefined || named === "") {
    throw new Error(
      "The acceptance tests' files are not in this repository. Pass --files <folder> or set ACCEPTANCE_FILES to a folder that holds invoice-1147.pdf and the other test files."
    );
  }
  const folder = resolve(named);
  if (!existsSync(join(folder, "invoice-1147.pdf"))) {
    throw new Error(
      `No invoice-1147.pdf in ${folder}, the folder --files or ACCEPTANCE_FILES names.`
    );
  }
  return folder;
}
