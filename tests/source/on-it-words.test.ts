/**
 * The "On it" line's words live in the copy alone (decision OIR4). Since the founder's ask of
 * 2026-12-06 the line rotates through a set, so code that knew it by its words would miss every line
 * but the one it named: product code knows it by its status key (`<turn>:status`), and a lane or a
 * test by `isOnItLine` in `scripts/lib/on-it.ts`, which holds the whole set. Read off the source: no
 * line of the set, in any language, is written anywhere outside the copy that holds it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { treeFiles } from "./tree-files";

const copyFile = "core/control-plane/types.ts";

const lines = [
  ...controlPlane.copy.onIt,
  ...Object.values(controlPlane.copy.onItIn).flat(),
];

describe("the On it line's words, in the copy alone (OIR4)", () => {
  it("no line of the set is written outside the copy", () => {
    const files = treeFiles(
      "core",
      "agent",
      "db",
      "scripts",
      "tests",
      "app",
      "web",
      "shared",
      "config",
      "compose",
      "adapters",
      "evals",
      "tools"
    ).filter((file) => file !== copyFile);
    const naming = files.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      return lines
        .filter((line) => source.includes(line))
        .map((line) => `${file}: ${line}`);
    });
    expect(naming).toEqual([]);
  });

  it("the copy holds each line, so the scan above reads the words it means to", () => {
    const source = readFileSync(copyFile, "utf8");
    expect(lines.filter((line) => !source.includes(line))).toEqual([]);
  });
});
