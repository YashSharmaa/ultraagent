/**
 * Every browser worker tool is defined through `lib/tool-results.ts`, which takes card details out
 * of what it returns before the framework stores it (F27, decision KE1). A tool defined with Eve's
 * own `defineTool`, or with the registry's `registeredTool` straight from `agent/lib/registry`, would
 * put a card a page showed back into its run's rows, so a new one cannot. The scrub defines each
 * through the prompt registry, its words its seed's (batch 4a, PRG51).
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const directory = "agent/subagents/browser-agent/tools";
const tools = readdirSync(directory)
  .filter((name) => name.endsWith(".ts"))
  .map((name) => ({
    name,
    source: readFileSync(join(directory, name), "utf8"),
  }));

const fromEve =
  /import\s*\{[^}]*\bdefineTool\b[^}]*\}\s*from\s*["']eve\/tools["']/u;
const pastTheScrub =
  /import\s*\{[^}]*\bregisteredTool\b[^}]*\}\s*from\s*["']@agent\/lib\/registry\/define["']/u;
const fromTheScrub =
  /import\s*\{\s*registeredTool\s*\}\s*from\s*["']\.\.\/lib\/tool-results["']/u;

describe("the browser worker's tool results", () => {
  it("are defined, every one, through the scrub that keeps cards out of them", () => {
    const defined = tools.filter(({ source }) =>
      /\bregisteredTool\(/u.test(source)
    );
    expect(defined.length).toBeGreaterThanOrEqual(19);
    const outside = defined
      .filter(
        ({ source }) =>
          fromEve.test(source) ||
          pastTheScrub.test(source) ||
          !fromTheScrub.test(source)
      )
      .map(({ name }) => name);
    expect(outside).toEqual([]);
    // Nor is one defined with eve's own `defineTool`, from anywhere.
    expect(
      tools
        .filter(({ source }) => /\bdefineTool\(/u.test(source))
        .map(({ name }) => name)
    ).toEqual([]);
  });

  it("leave no file that makes a tool another way", () => {
    const other = tools
      .filter(
        ({ source }) =>
          !/\bregisteredTool\(/u.test(source) &&
          !/export default disableTool\(\);/u.test(source)
      )
      .map(({ name }) => name);
    expect(other).toEqual([]);
  });
});
