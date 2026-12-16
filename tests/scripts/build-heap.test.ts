/**
 * Every `eve build` a script runs gets the build heap (decision FXH1). A live bot builds
 * itself on each deploy through `pnpm dev:telegram`; with market coverage's adapters the build
 * outgrew Node's default heap, the bot never came up, and the watchdog rolled v0.16.1 back
 * (2026-11-15). Six scripts already passed `buildHeap`; sixteen did not. Every `next build`, and
 * `pnpm build`'s own, gets the same heap, since its type check holds the whole tree (SXR3I-23).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildHeap } from "../../scripts/lib/scratch-tree";

const scripts = join(import.meta.dirname, "../../scripts");
const eveBuild = /bin\("eve"\),\s*\["build"\],\s*/g;
/** `next build`, by whichever path a script names the binary: `bin("next")`, `nextBin` or a join. */
const nextBuild =
  /(?:bin\("next"\)|\bnextBin|"\.bin",\s*"next"\)),\s*\["build"\],\s*/g;

/** The environment argument of each `eve build` call in one script's source. */
function buildArguments(source: string) {
  return [...source.matchAll(eveBuild)].map((match) => {
    const start = match.index + match[0].length;
    return source.slice(start, start + 240);
  });
}

describe("every eve build a script runs gets the build heap (FXH1)", () => {
  it("passes buildHeap, or an environment built from it", () => {
    const missing: string[] = [];
    let builds = 0;
    for (const file of readdirSync(scripts).filter((name) =>
      name.endsWith(".ts")
    )) {
      const source = readFileSync(join(scripts, file), "utf8");
      for (const argument of buildArguments(source)) {
        builds += 1;
        const name = /^([A-Za-z_]\w*)/.exec(argument)?.[1];
        const direct = argument
          .slice(0, argument.indexOf(")"))
          .includes("buildHeap");
        const named =
          name !== undefined &&
          new RegExp(`const ${name} = \\{[^;]*buildHeap`, "s").test(source);
        if (!direct && !named) missing.push(file);
      }
    }
    expect(builds).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });

  // The image's build and a live bot's own build are the same build (BZ1): v0.29.2's tree
  // aborted out of memory at 6 GB in every lane while the Dockerfile and the scripts agreed.
  it("gives the image's build the heap the scripts give theirs", () => {
    const dockerfile = readFileSync(join(scripts, "../Dockerfile"), "utf8");
    const image = /NODE_OPTIONS=(--max-old-space-size=\d+)/.exec(
      dockerfile
    )?.[1];
    expect(image).toBe(buildHeap.NODE_OPTIONS);
  });

  // `next build` type-checks the whole tree as `tsc` does, wherever the tree it builds keeps the
  // type check: the v0.33.20 tree ran out of 6,144 MB there, in `pnpm build` and in `e2e-render`'s
  // own build of the web app, while `types:check:app` passed at 8,192 (SXR3I-17, SXR3I-23).
  it("gives `pnpm build` and the whole-project type check that same heap", () => {
    const manifest = z
      .object({ scripts: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(readFileSync(join(scripts, "../package.json"), "utf8"))
      );
    const heapOf = (name: string) =>
      /NODE_OPTIONS=(--max-old-space-size=\d+)/.exec(
        manifest.scripts[name] ?? ""
      )?.[1];
    expect(heapOf("build:app")).toBe(buildHeap.NODE_OPTIONS);
    expect(heapOf("types:check:app")).toBe(buildHeap.NODE_OPTIONS);
  });

  it("passes buildHeap to every next build a script runs", () => {
    const missing: string[] = [];
    let builds = 0;
    const files = readdirSync(scripts, { recursive: true, encoding: "utf8" });
    for (const file of files.filter(
      (name) => name.endsWith(".ts") && !name.split("/").includes("tests")
    )) {
      const source = readFileSync(join(scripts, file), "utf8");
      for (const match of source.matchAll(nextBuild)) {
        builds += 1;
        // The call's own arguments after `["build"]`, to the bracket that closes it.
        const start = match.index + match[0].length;
        let depth = 1;
        let end = start;
        while (end < source.length && depth > 0) {
          if ("({[".includes(source.charAt(end))) depth += 1;
          if (")}]".includes(source.charAt(end))) depth -= 1;
          end += 1;
        }
        const argument = source.slice(start, end);
        const name = /^([A-Za-z_]\w*)/.exec(argument)?.[1];
        const named =
          name !== undefined &&
          new RegExp(`const ${name} = \\{[^;]*buildHeap`, "s").test(source);
        if (!argument.includes("buildHeap") && !named) missing.push(file);
      }
    }
    expect(builds).toBeGreaterThanOrEqual(6);
    expect(missing).toEqual([]);
  });
});
