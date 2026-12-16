import { adapterRegistry } from "@compose/registry";
import { describe, expect, it, vi } from "vitest";
import { modelVendorEnv, withoutModelKeys } from "./model-keys";

// oxlint-disable-next-line eslint/no-restricted-properties -- The test process's own environment is what is under test.
const environment = process.env;
const live = environment.LIVE === "1";

describe("a model vendor's keys in a test (B3Y1)", () => {
  it("cover every variable a model adapter is built with", () => {
    const needed = new Set(
      adapterRegistry
        .filter((definition) => definition.port === "llm")
        .flatMap((definition) => definition.requiredEnv)
    );
    const listed = new Set<string>(modelVendorEnv);
    expect(needed.size).toBeGreaterThan(0);
    expect([...needed].filter((name) => !listed.has(name))).toEqual([]);
  });

  it("are deleted, so a test that puts back what it stubbed cannot bring the shell's back", () => {
    environment.OPENAI_API_KEY = "sk-made-up-shell-key";
    environment.TYPESAFE_API_KEY = "ts-made-up-shell-key";
    withoutModelKeys(environment);
    vi.stubEnv("OPENAI_API_KEY", "sk-a-test-of-its-own");
    vi.stubEnv("TYPESAFE_API_KEY", "ts-a-test-of-its-own");
    vi.unstubAllEnvs();
    // Names only: a failure here must never print a key the shell holds.
    expect(
      ["OPENAI_API_KEY", "TYPESAFE_API_KEY"].filter(
        (name) => environment[name] !== undefined
      )
    ).toEqual([]);
  });

  it("leave every other variable as it was", () => {
    const env = {
      OPENROUTER_API_KEY: "made-up",
      AWS_SECRET_ACCESS_KEY: "made-up",
      DATABASE_URL: "postgresql://user:password@example.com/database",
    } satisfies Record<string, string>;
    withoutModelKeys(env);
    expect(Object.keys(env)).toEqual(["DATABASE_URL"]);
  });

  it.skipIf(live)(
    "are not in this process after its setup, even once a test unstubs",
    () => {
      vi.stubEnv("B3Y_PROBE", "1");
      vi.unstubAllEnvs();
      expect(
        modelVendorEnv.filter((name) => environment[name] !== undefined)
      ).toEqual([]);
    }
  );
});
