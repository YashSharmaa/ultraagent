/**
 * The two ways a person's words could leave through observability, closed. Traces hold
 * timing and structure only, and the framework's own telemetry stays off on every path
 * that runs it.
 */
import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

interface CapturedOtelConfig {
  readonly tracePolicy: () => {
    readonly emit: boolean;
    readonly recordInputs: boolean;
    readonly recordOutputs: boolean;
  };
}

vi.mock("eve/instrumentation/otel", () => ({
  otel: (config: CapturedOtelConfig) => config,
}));

const manifestSchema = z.object({ scripts: z.record(z.string(), z.string()) });

async function repositoryText(path: string) {
  return readFile(new URL(`../../${path}`, import.meta.url), "utf8");
}

describe("traces", () => {
  it("never record what a person said or what the model answered", async () => {
    const { default: instrumentation } =
      await import("@agent/instrumentation/otel");
    // SAFETY: `otel` is mocked above to return the config it was given, unchanged.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The instrumentation value is opaque by design.
    const config = instrumentation as unknown as CapturedOtelConfig;
    expect(config.tracePolicy()).toEqual({
      emit: true,
      recordInputs: false,
      recordOutputs: false,
    });
  });
});

describe("the framework's telemetry", () => {
  it("is off in every package script that runs the framework", async () => {
    const { scripts } = manifestSchema.parse(
      JSON.parse(await repositoryText("package.json"))
    );
    const runningEve = Object.entries(scripts).filter(([, command]) =>
      /(?:^|\s)eve(?:\s|$)/u.test(command)
    );
    expect(runningEve.length).toBeGreaterThan(3);
    for (const [name, command] of runningEve) {
      expect(`${name}: ${command}`).toContain("EVE_TELEMETRY_DISABLED=1");
    }
  });

  it("is off in the server Next starts, and in local development", async () => {
    expect(await repositoryText("next.config.ts")).toContain(
      'processEnvironment().EVE_TELEMETRY_DISABLED ??= "1"'
    );
    expect(await repositoryText("scripts/dev.ts")).toContain(
      'EVE_TELEMETRY_DISABLED: "1"'
    );
  });
});
