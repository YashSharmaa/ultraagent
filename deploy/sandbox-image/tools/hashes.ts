/**
 * File and folder hashes for the image's lock (decision HX50). `treeSha256` is
 * the same function as `tree_sha256` in python/sandbox_tools/sbom.py, which
 * hashes the skills inside the built image: the two must agree byte for byte,
 * so the lock can say the image holds exactly the skills in the repository.
 */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

function sha256(bytes: Buffer | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function fileSha256(file: string) {
  return sha256(readFileSync(file));
}

/**
 * A JSON document's hash over what it says, not how it is laid out: the
 * stored SBOM is re-indented by the repository's formatter, and its hash in
 * the lock must survive that.
 */
export function jsonSha256(text: string) {
  return sha256(JSON.stringify(JSON.parse(text)));
}

const skipped = new Set([".DS_Store", "__pycache__"]);

function filesUnder(root: string, relative = ""): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(path.join(root, relative))) {
    if (skipped.has(entry)) continue;
    const child = relative ? `${relative}/${entry}` : entry;
    const stat = lstatSync(path.join(root, child));
    if (stat.isSymbolicLink())
      throw new Error(`No symbolic links in an image input: ${child}`);
    if (stat.isDirectory()) found.push(...filesUnder(root, child));
    else if (stat.isFile()) found.push(child);
  }
  return found;
}

/** One line per file, `<posix path>\n<sha256>\n`, in byte order of the path. */
export function treeSha256(root: string) {
  const lines = filesUnder(root)
    .toSorted((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    .map((file) => `${file}\n${fileSha256(path.join(root, file))}\n`);
  return sha256(lines.join(""));
}
