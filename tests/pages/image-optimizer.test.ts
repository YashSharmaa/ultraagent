/**
 * The framework's image optimizer is off (cold review E3, decision RAP9): no page sends a picture
 * through `/_next/image`, and with it on anyone could make the server re-encode pictures. The
 * config the server runs is read from `next.config.ts` itself, with the agent server it would start
 * and the env file it would read left out.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { NextConfig } from "next";
import { describe, expect, it, vi } from "vitest";

vi.mock("eve/next", () => ({
  withEve: (config: NextConfig) => () => Promise.resolve(config),
}));
vi.mock("../../shared/environment/layers.ts", () => ({
  dropSharedWiring: () => undefined,
}));

const { default: config } = await import("../../next.config");

/** Every source file under a folder, tests left out. */
function sources(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) {
      return ["_tests", "tests", "node_modules"].includes(name)
        ? []
        : sources(path);
    }
    return /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name) ? [path] : [];
  });
}

describe("the image optimizer", () => {
  it("is off in the config the server runs, so `/_next/image` answers 404", async () => {
    const resolved = await config("phase-production-server", {
      defaultConfig: {},
    });
    expect(resolved.images?.unoptimized).toBe(true);
  });

  it("serves no picture any page draws: each `next/image` is unoptimized itself", () => {
    const users = [...sources("app"), ...sources("web")].filter((path) =>
      /from "next\/(?:legacy\/)?image"/u.test(readFileSync(path, "utf8"))
    );
    expect(users).toEqual(["web/components/world/mascot.tsx"]);
    for (const path of users) {
      expect(readFileSync(path, "utf8")).toMatch(/^\s+unoptimized$/mu);
    }
  });
});
