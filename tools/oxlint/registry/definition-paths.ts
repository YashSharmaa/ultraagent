import { readdirSync, statSync } from "node:fs";
import path from "node:path";

/**
 * The modules eve reads a definition from by its file's place (an agent's tools, at any depth, as
 * eve finds them, `tools/x/y.ts` being its tool `x-y`; its instructions, skills and memory; an
 * instructions file and an agent's own file, for the root, each subagent and each of theirs), as
 * `tests/registry/every-model-text.test.ts` walks them (the convergence cold check on batch 7b, H3;
 * decision PRG285; a tool in a folder of its own since that check's own cold check, PRG295).
 * `local-registry/definition-modules` reads each one's default export, and `pnpm registry:build`
 * writes the type that holds each to a definer's brand.
 */
export const definitionPath =
  /^agent\/(?:subagents\/[^/]+\/(?:subagents\/[^/]+\/)?)?(?:tools\/(?:[^/]+\/)*[^/]+|(?:instructions|skills|memory)\/[^/]+|instructions|agent)\.ts$/u;

/** Every definition module under a repository root, by its path from there, sorted. */
export function definitionModuleFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (relative: string) => {
    for (const entry of readdirSync(path.join(root, relative)).toSorted()) {
      const below = `${relative}/${entry}`;
      if (statSync(path.join(root, below)).isDirectory()) {
        // Shared code is no definition, nor what eve leaves out as tests; each agent's own folders
        // are.
        if (
          entry !== "lib" &&
          entry !== "tests" &&
          entry !== "__tests__" &&
          entry !== "node_modules"
        ) {
          walk(below);
        }
      } else if (
        definitionPath.test(below) &&
        !/\.(?:test|spec)\.ts$/u.test(below)
      ) {
        found.push(below);
      }
    }
  };
  walk("agent");
  return found.toSorted();
}
