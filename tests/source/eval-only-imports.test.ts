/**
 * `compose/local-models.ts` builds the local memory-search and OCR models as bare ports, with no
 * market and no gate, for the evals that measure the models themselves. The product reaches both
 * through the registry (`localMemorySearchDefinition`, `localOcrDefinition`) and the market's gate,
 * so only `evals/` may import it (cold audit c1 adapters-stacks-6): an import from anywhere else
 * would reach a model past the gate.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { treeFiles } from "./tree-files";

const gateless =
  /(?:from|import|require)\s*\(?\s*["'](?:@compose\/|(?:\.\.?\/)+(?:compose\/)?)local-models["']/u;

/** The files outside `evals/` that import the gateless models, from each file's text. */
export function importersOutsideEvals(
  files: readonly { path: string; text: string }[]
) {
  return files
    .filter(
      ({ path, text }) =>
        !path.startsWith("evals/") &&
        path !== "compose/local-models.ts" &&
        // This guard's own planted importers below.
        path !== "tests/source/eval-only-imports.test.ts" &&
        gateless.test(text)
    )
    .map(({ path }) => path);
}

function sourceFiles() {
  return treeFiles().flatMap((path) => {
    if (!/\.(?:ts|tsx|mts|js|mjs)$/u.test(path)) return [];
    try {
      return [{ path, text: readFileSync(path, "utf8") }];
    } catch {
      return [];
    }
  });
}

describe("the gateless local models (compose/local-models.ts)", () => {
  it("are imported from evals/ alone", () => {
    expect(importersOutsideEvals(sourceFiles())).toEqual([]);
  });

  it("names a planted importer outside evals/, by either path form", () => {
    expect(
      importersOutsideEvals([
        {
          path: "agent/x.ts",
          text: 'import { localOcr } from "@compose/local-models";',
        },
        {
          path: "compose/y.ts",
          text: 'import { localOcr } from "./local-models";',
        },
        {
          path: "evals/ocr/z.ts",
          text: 'import { localOcr } from "@compose/local-models";',
        },
      ])
    ).toEqual(["agent/x.ts", "compose/y.ts"]);
  });

  it("says so in its own header, not that it is about to go", () => {
    const header =
      readFileSync("compose/local-models.ts", "utf8").split("*/")[0] ?? "";
    expect(header).not.toMatch(/this file goes/u);
    expect(header).toMatch(/nothing outside `evals\/` imports this file/u);
  });
});
