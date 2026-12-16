/**
 * vitest's own related mode, asked without running anything: the test files whose imports reach
 * the changed files, from vitest's module graph in a child process at the tree's root, so its
 * memory is given back before the language service loads.
 */
import { execFileSync } from "node:child_process";
import { relative } from "node:path";

const child = `
import { createVitest } from "vitest/node";
const files = JSON.parse(process.argv[1]);
const vitest = await createVitest("test", { related: files, watch: false, run: true, reporters: [] }, {}, {});
const found = await vitest.specifications.getRelevantTestSpecifications();
const list = "\\n@@related@@" + JSON.stringify([...new Set(found.map((spec) => spec.moduleId))]) + "\\n";
await vitest.close();
// A pipe takes a long list in pieces: exit only once all of it is out.
process.stdout.write(list, () => process.exit(0));
`;

export function vitestRelated(
  root: string,
  files: readonly string[]
): string[] {
  const out = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", child, JSON.stringify(files)],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 1 << 28,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  const at = out.lastIndexOf("@@related@@");
  if (at === -1) {
    throw new Error("vitest related printed no list");
  }
  const listed: unknown = JSON.parse(out.slice(at + "@@related@@".length));
  if (!Array.isArray(listed)) {
    throw new Error("vitest related printed no list");
  }
  return listed.map((file) => relative(root, String(file)));
}
