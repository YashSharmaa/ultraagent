/**
 * The trust line says where a founder's job ran (decision PO9). The place is read off the compute
 * adapter the market may use for this person, as the job's own gate resolved it: at a market that
 * stands at `internal`, only an internal subject is let through, so a line read for the market
 * alone named no place ("a machine of ours") for every one of the founders' jobs (the stack lane's
 * R15, 2026-11-11).
 */
import { describe, expect, it, vi } from "vitest";
import { computePodDefinition } from "@adapters/compute/compute-pod/definition";
import { createComposition } from "@compose/stack";
import { plannedAdapter } from "@core/ports/common";
import type { ChannelPort } from "@core/ports/channel";
import type { LlmPort } from "@core/ports/llm";
import type { SearchPort } from "@core/ports/search";
import { testHandling, testPlane } from "@tests/helpers/control-plane";

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({ productionComposition: {} }));
vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));

const { placeWords, servingPlace } =
  await import("@agent/lib/compute/trust-line");

const composition = createComposition({
  file: testPlane((input) => {
    const main = input.stacks.main;
    const us = input.markets.us;
    if (!main || !us) throw new Error("The test plane is not as expected.");
    input.stacks.main = { ...main, compute: ["compute-pod"] };
    input.markets.us = {
      ...us,
      status: "internal",
      features: { ...us.features, codeExecution: true },
    };
  }),
  registry: [
    plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-a", "llm") }),
    plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-b", "llm") }),
    plannedAdapter<"channel", ChannelPort>({
      handling: testHandling("chat-a", "channel"),
    }),
    plannedAdapter<"channel", ChannelPort>({
      handling: testHandling("chat-b", "channel"),
    }),
    plannedAdapter<"search", SearchPort>({
      handling: testHandling("search-a", "search"),
    }),
    plannedAdapter<"search", SearchPort>({
      handling: testHandling("search-b", "search"),
    }),
    computePodDefinition,
  ],
  readEnv: (name) =>
    ({
      COMPUTE_POD_URL: "http://127.0.0.1:9",
      COMPUTE_POD_SECRET: "trust-line-test-secret-0123456789abcdef",
    })[name],
  production: false,
  fetch,
});

describe("where a founder's job ran, as their gate saw it (PO9)", () => {
  it("names the cell for an internal subject, and no place for someone the market's status keeps out", async () => {
    const world = await composition.world();
    const forFounder = servingPlace(world, "us", "compute", {
      internalSubject: true,
    });
    expect(forFounder).not.toBe("UNKNOWN");
    expect(placeWords(forFounder)).toBeDefined();
    // The same market, read for nobody in particular: the line would say "a machine of ours".
    expect(servingPlace(world, "us", "compute")).toBe("UNKNOWN");
  });
});
