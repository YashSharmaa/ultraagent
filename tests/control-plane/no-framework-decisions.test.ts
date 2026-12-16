/**
 * Eve has quick decisions of its own, `auto()` for models and for approvals and `decide()`, which
 * by default go to a decision model over a hosted gateway and past every gate here. So nothing
 * in the product reaches them: a quick decision goes through the port, where policy decides.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function filesUnder(folder: string): readonly string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) {
      return name === "node_modules" || name === "tests"
        ? []
        : filesUnder(path);
    }
    return /\.tsx?$/u.test(name) && !name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("the framework's own quick decisions", () => {
  const files = ["agent", "compose", "core", "db", "shared"].flatMap(
    filesUnder
  );

  it("scans something", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("are not used anywhere: every quick decision goes through the port", () => {
    const reaching = files.filter((file) => {
      const source = readFileSync(file, "utf8");
      return (
        /import\s*\{[^}]*\bauto\b[^}]*\}\s*from\s*"eve\/[^"]+"/u.test(source) ||
        /from\s*"eve\/models\/auto"/u.test(source) ||
        /import\s*\{[^}]*\bdecide\b[^}]*\}\s*from\s*"(?:eve(?:\/[^"]+)?|ai)"/u.test(
          source
        )
      );
    });
    expect(reaching).toEqual([]);
  });
});
