/**
 * A real-stack lane or bench finds its Chromium through `findChromium` (`tests/helpers/chromium.ts`:
 * `CHROMIUM_PATH`, then the pinned Chrome for Testing build, then playwright-core's registry), never
 * a path to one developer machine's own build typed into the script, which no CI machine or Linux host
 * has (cold audit 155). Only the helper names the pinned build.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { treeFiles } from "./tree-files";

const pinnedBuild = ["chromium", "1243"].join("-");

describe("where a script finds Chromium", () => {
  it("is findChromium, with the pinned build named in the helper alone", () => {
    const naming = treeFiles("scripts", "tests", "evals", "tools")
      .filter((path) => /\.(?:ts|mts|js|mjs)$/u.test(path))
      .filter((path) => {
        try {
          return readFileSync(path, "utf8").includes(pinnedBuild);
        } catch {
          return false;
        }
      });
    expect(naming).toEqual(["tests/helpers/chromium.ts"]);
  });

  it("is built from no developer machine's own Playwright folder either, by any build number (B2V17)", () => {
    // The Playwright cache folder with a build list in place of the literal is the same path.
    const playwrightFolder = ["ms-playwright", "chromium-"].join("/");
    const building = treeFiles("scripts", "tests", "evals", "tools")
      .filter((path) => /\.(?:ts|mts|js|mjs)$/u.test(path))
      .filter((path) => {
        try {
          return readFileSync(path, "utf8").includes(playwrightFolder);
        } catch {
          return false;
        }
      });
    expect(
      building,
      "a script builds one machine's own Playwright Chromium path, which no CI machine or Linux host has"
    ).toEqual(["tests/helpers/chromium.ts"]);
  });
});
