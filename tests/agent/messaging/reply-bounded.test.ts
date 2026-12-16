/**
 * Every model a turn is handed has its tool results bounded (finding 192; row 17, decision
 * HX28): a turn triage routed to a plain reply can still re-run with tools on, and its tool
 * results then reach the model like any other call's, held to the one bound. The bound does
 * nothing to a call with no result over it. The model vendor is the boundary faked, and the bound
 * is marked where it is put on.
 */
import type * as Eve from "eve";
import { describe, expect, it, vi } from "vitest";
import { createComposition } from "@compose/stack";
import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import type { LlmPort } from "@core/ports/llm";
import type * as ToolResults from "@agent/lib/messaging/tool-results";
import { testHandling, testPlane } from "@tests/helpers/control-plane";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";

const fakeModel = {
  specificationVersion: "v4",
  provider: "openai.responses",
  modelId: "fake",
  supportedUrls: {},
  doGenerate: () => Promise.reject(new Error("unused")),
  doStream: () => Promise.reject(new Error("unused")),
};

function fakeLlm(): AdapterFor<"llm"> {
  const port: LlmPort = {
    decide: () => Promise.reject(new Error("unused")),
    complete: () => Promise.reject(new Error("unused")),
    runtimeModel: () =>
      Promise.resolve({
        model: fakeModel,
        modelContextWindowTokens: 1234,
        reasoning: "none",
        modelOptions: { providerOptions: { openai: { store: false } } },
      }),
  };
  return defineAdapter({
    handling: testHandling("llm-a", "llm"),
    create: () => port,
  });
}

vi.mock("eve", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof Eve>())
);
vi.mock("@agent/lib/messaging/tool-results", async (importOriginal) => {
  const real = await importOriginal<typeof ToolResults>();
  return {
    ...real,
    withToolResultsBounded: (
      ...args: Parameters<typeof real.withToolResultsBounded>
    ) => ({ ...real.withToolResultsBounded(...args), modelId: "bounded" }),
  };
});
vi.mock("@db/services/messaging", () => ({
  recordTurnProgress: () => Promise.resolve(1),
  recordConversationTurnError: () => Promise.resolve(),
}));
vi.mock("@db", () => ({
  db: new Proxy({}, { get: () => () => Promise.resolve([]) }),
}));
vi.mock("@compose/production", () => ({
  productionComposition: createComposition({
    file: testPlane(),
    registry: [fakeLlm()],
    readEnv: () => undefined,
    production: false,
  }),
}));

const { default: agent } = await import("@agent/agent");

function turnOn(route: string) {
  return dynamicContextFor({
    auth: {
      current: {
        attributes: {
          conversationChannel: "telegram",
          conversationKey: "00000000-0000-4000-8000-00000000000a",
          providerConversationId: "thread",
          market: "us",
          route,
          turnKey: `turn-${route}`,
          inboundId: "7",
          subjectHash: "aaaaaaaaaaaaaaaa",
          workspaceId: "personal:x",
        },
        authenticator: "messaging",
        principalId: "better-auth:user",
        principalType: "user",
      },
      initiator: null,
    },
    channel: { kind: "channel:simulator", metadata: {} },
    sessionId: "session",
  });
}

describe("a turn's model (finding 192)", () => {
  it.each(["chat", "tools"])(
    "has its tool results bounded on a %s turn",
    async (route) => {
      const selection = await evaluateDynamic(agent.model, turnOn(route));
      expect(selection).toMatchObject({ model: { modelId: "bounded" } });
    }
  );
});
