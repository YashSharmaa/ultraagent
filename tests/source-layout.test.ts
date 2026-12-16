import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function directories(directory: string) {
  return readdirSync(directory)
    .filter((entry) => statSync(join(directory, entry)).isDirectory())
    .toSorted();
}

function files(directory: string) {
  return readdirSync(directory)
    .filter((entry) => statSync(join(directory, entry)).isFile())
    .toSorted();
}

describe("source layout", () => {
  it("keeps the Eve agent and Next route tree at the repository root", () => {
    expect(existsSync("agent/agent.ts")).toBe(true);
    expect(existsSync("agent/instructions.ts")).toBe(true);
    expect(existsSync("app/layout.tsx")).toBe(true);
    expect(existsSync("app/vault/(form)/page.tsx")).toBe(true);
    expect(existsSync("app/(authenticated)")).toBe(false);
    expect(existsSync("app/sign-in")).toBe(false);
    expect(existsSync("web/components/ai-elements")).toBe(false);
    expect(existsSync("proxy.ts")).toBe(true);
    expect(existsSync("src")).toBe(false);
  });

  // The layer law only speaks for folders it knows. A new one has to be given an owner.
  it("knows every top-level folder", () => {
    expect(
      directories(".").filter(
        (entry) => !entry.startsWith(".") && entry !== "node_modules"
      )
    ).toEqual([
      "adapters",
      "agent",
      "app",
      "compose",
      "config",
      "core",
      "db",
      "deploy",
      "docs",
      "evals",
      // The template's MIT notice, kept beside our own LICENSE. No code.
      "licenses",
      "patches",
      "public",
      "scripts",
      "shared",
      // The landing page: static files built by scripts/build-site.ts, no framework runtime (FCW11).
      "site",
      "tests",
      "tools",
      "types",
      "web",
    ]);
  });

  it("has the layers the architecture contract names", () => {
    expect(existsSync("config/control-plane.ts")).toBe(true);
    expect(existsSync("core/control-plane/types.ts")).toBe(true);
    expect(existsSync("core/ports/common.ts")).toBe(true);
    expect(existsSync("compose/registry.ts")).toBe(true);
    // The prompt and tool registry (batch 0, the registry design's D7): seeds and their manifest in config, the
    // pure model in core's control plane, the type only it mints in core's ports, the cached source
    // in compose. A seed lives only at <kind>/<name>.md under config/prompts.
    expect(existsSync("config/prompts/manifest.ts")).toBe(true);
    expect(existsSync("config/prompts/seeds.ts")).toBe(true);
    expect(existsSync("core/control-plane/registry/types.ts")).toBe(true);
    expect(existsSync("core/ports/registered-text.ts")).toBe(true);
    expect(existsSync("compose/registry-source.ts")).toBe(true);
    expect(files("config/prompts")).toEqual(["manifest.ts", "seeds.ts"]);
    for (const kind of directories("config/prompts")) {
      expect(directories(`config/prompts/${kind}`)).toEqual([]);
      for (const seed of files(`config/prompts/${kind}`)) {
        expect(seed).toMatch(/^[a-z0-9][a-z0-9.-]*\.md$/u);
      }
    }
    for (const port of directories("adapters")) {
      expect(directories(`adapters/${port}`).length).toBeGreaterThan(0);
      expect(files(`adapters/${port}`)).toEqual([]);
    }
    expect(files("adapters")).toEqual([]);
  });

  it("keeps browser support and cross-boundary contracts explicitly owned", () => {
    expect(directories("web")).toEqual(["auth", "components", "trpc"]);
    expect(files("web")).toEqual([]);
    expect(directories("shared")).toEqual([
      "browser",
      "chat",
      "environment",
      "identity",
      "schedules",
      "user-profile",
      "vault",
      "workstreams",
    ]);
    expect(files("shared")).toEqual([]);
    expect(existsSync("shared/environment/env.ts")).toBe(true);
    expect(existsSync("db/services/installation-secrets.ts")).toBe(true);
    expect(existsSync("evals/browser/worker-events.ts")).toBe(true);
  });
});
