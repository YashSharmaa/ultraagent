import type * as Eve from "eve";
import type * as RuntimeSubagentConfig from "../node_modules/eve/dist/src/runtime/subagents/dynamic-agent-config.js";
import type * as RuntimeContext from "../node_modules/eve/dist/src/context/container.js";
import { existsSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import browserAgent from "@agent/subagents/browser-agent/agent";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";
import { deployedBody } from "@config/prompts/seeds";

vi.mock("eve", async (importOriginal) => ({
  ...(await importOriginal<typeof Eve>()),
  defineDynamic: <T>(fn: T) => fn,
}));

// Use the same normalization boundary as real delegation; calling the authored
// resolver alone does not validate which fields Eve accepts at runtime.
const { normalizeDynamicSubagentAgentConfig } = await vi.importActual<
  typeof RuntimeSubagentConfig
>(
  new URL(
    "./runtime/subagents/dynamic-agent-config.js",
    import.meta.resolve("eve")
  ).pathname
);
const { ContextContainer } = await vi.importActual<typeof RuntimeContext>(
  new URL("./context/container.js", import.meta.resolve("eve")).pathname
);

describe("worker input bubbling", () => {
  it("keeps native questions disabled inside browser workers", () => {
    expect(
      existsSync("agent/subagents/browser-agent/tools/ask_question.ts")
    ).toBe(false);
  });

  it("accepts the selected browser worker through Eve's runtime normalization", async () => {
    const worker = await evaluateDynamic(
      browserAgent,
      dynamicContextFor({
        auth: {
          current: {
            attributes: {},
            authenticator: "messaging",
            principalId: "user-1",
            principalType: "user",
          },
          initiator: null,
        },
        channel: { kind: "channel:eve", metadata: {} },
        sessionId: "worker-test",
      })
    );
    await expect(
      normalizeDynamicSubagentAgentConfig({
        // A logical route is not in any catalog, and the worker names its window.
        modelMetadata: async () => ({
          fetchedAt: null,
          kind: "eve-model-metadata",
          models: [],
          providerAliases: {},
          version: 1,
        }),
        name: "browser-agent",
        value: worker,
        state: new ContextContainer(),
      })
    ).resolves.toMatchObject({ model: { id: "route/browserWorker/dev" } });
  });

  it("ends the worker turn and routes the answer through its task id", () => {
    const workerInstructions = deployedBody("agent/browser.instructions");

    expect(workerInstructions).toContain(
      "Before returning `Needs user input:` or `Needs vault setup:`"
    );
    expect(workerInstructions).toContain("select the relevant compatible item");
    expect(workerInstructions).toContain(
      "structured completion tool Eve supplies"
    );
    expect(workerInstructions).toContain(
      "Follow the structured completion tool's instructions"
    );
  });
});
