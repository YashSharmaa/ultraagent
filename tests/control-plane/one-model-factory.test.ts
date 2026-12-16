/**
 * Every agent, worker and judge gets its model through a logical route and `stackFor(market)`, the
 * one place that builds a model (docs/architecture.md section 2). So no agent, eval, core or
 * database file sets a model by name, and no gateway id appears anywhere a model is chosen. A
 * vendor's model names live in `config/` alone, and `pnpm check:vendor-strings` keeps them there.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..");

function sourceFiles(directory: string): readonly string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (name === "node_modules" || name === "tests" || name.startsWith("."))
      return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(?:ts|tsx|md)$/u.test(name) && !/\.test\.tsx?$/u.test(name)
      ? [path]
      : [];
  });
}

const scanned = ["agent", "evals", "core", "db"].flatMap((layer) =>
  sourceFiles(join(root, layer))
);

/** `model: "..."`, a model chosen by name where it should be chosen by route. */
const namedModel = /\bmodel\s*:\s*["'`]/u;
/** `provider/model`, the shape a gateway takes. */
const gatewayId =
  /["'`](?:typesafe-ai|openai|anthropic|google|xai|mistral|meta|deepseek|amazon|azure|vercel)\/[a-z0-9][\w.-]*["'`]/iu;

/**
 * An agent's own file with the modules it imports by a relative path inside `agent/`, where a
 * dynamic model is built: the code agent's comes from its `lib/model.ts`, which checks the job's
 * budget before every call and then takes the job's route (HX44), and a child beneath it takes
 * the same one from its parent's folder (`item-agent`, HX181).
 */
function withOwnImports(path: string) {
  const text = readFileSync(path, "utf8");
  const own = [...text.matchAll(/from "(\.{1,2}\/[^"]+)"/gu)]
    .map(([, spec]) => join(dirname(path), `${spec ?? ""}.ts`))
    .filter((file) => file.startsWith(join(root, "agent")) && existsSync(file));
  return [text, ...own.map((file) => readFileSync(file, "utf8"))].join("\n");
}

describe("the one model factory", () => {
  it("scans the layers that choose models", () => {
    expect(scanned.length).toBeGreaterThan(100);
  });

  it("has no agent, eval, core or database file name a model", () => {
    const offenders = scanned.flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          namedModel.test(line) || gatewayId.test(line)
            ? [`${relative(root, path)}:${String(index + 1)}: ${line.trim()}`]
            : []
        )
    );
    expect(offenders).toEqual([]);
  });

  it("gives every agent its model from a route", () => {
    const agents = scanned.filter(
      (path) =>
        path.endsWith("agent.ts") && path.startsWith(join(root, "agent"))
    );
    expect(agents.length).toBeGreaterThanOrEqual(2);
    const fromNoRoute = agents
      .filter(
        (path) =>
          !/frameworkSelection|logicalRouteId/u.test(withOwnImports(path))
      )
      .map((path) => relative(root, path));
    expect(fromNoRoute).toEqual([]);
  });

  it("grades evals on the judge route, not a gateway", () => {
    const config = readFileSync(join(root, "evals", "evals.config.ts"), "utf8");
    expect(config).toContain("judgeModel()");
  });
});
