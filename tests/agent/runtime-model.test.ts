/**
 * W37 (P6): a reply on a turn where they plainly asked for depth asks for more words than the
 * route's own, behind `depthReply` in the settings file, which stays at the route's own until the
 * reply route's measurement says otherwise (ruling K1). The model function is the agent's own; the
 * LLM port is a fake that records what each call asked for.
 */
import type * as Eve from "eve";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createComposition } from "@compose/stack";
import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import type { LlmPort } from "@core/ports/llm";
import { testHandling, testPlane } from "@tests/helpers/control-plane";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import type * as Settings from "@config/settings";

interface Seen {
  readonly asked: ("medium" | undefined)[];
  depth: "low" | "medium";
}

const seen = vi.hoisted((): Seen => ({ asked: [], depth: "low" }));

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
    runtimeModel: (request) => {
      seen.asked.push(request.verbosity);
      return Promise.resolve({
        model: fakeModel,
        modelContextWindowTokens: 1234,
        reasoning: "none",
        modelOptions: { providerOptions: { openai: { store: false } } },
      });
    },
  };
  return defineAdapter({
    handling: testHandling("llm-a", "llm"),
    create: () => port,
  });
}

vi.mock("eve", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof Eve>())
);
vi.mock("@config/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof Settings>();
  return {
    ...actual,
    get depthReply() {
      return { verbosity: seen.depth };
    },
  };
});
vi.mock("@db/services/messaging", () => ({
  recordTurnProgress: () => Promise.resolve(1),
  recordConversationTurnError: () => Promise.resolve(),
}));
vi.mock("@db", () => ({
  db: new Proxy(
    {},
    {
      get() {
        return () => Promise.resolve([]);
      },
    }
  ),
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

function context(replyLength: "text" | "depth") {
  return dynamicContextFor({
    auth: {
      current: {
        attributes: {
          conversationChannel: "telegram",
          conversationKey: "00000000-0000-4000-8000-00000000000a",
          providerConversationId: "thread",
          market: "us",
          route: "chat",
          turnKey: "turn-depth",
          inboundId: "7",
          subjectHash: "aaaaaaaaaaaaaaaa",
          workspaceId: "personal:x",
          replyLength,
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

beforeEach(() => {
  seen.asked.length = 0;
  seen.depth = "low";
});

describe("a depth turn's verbosity (W37)", () => {
  it("asks for medium on a depth turn once the setting says medium", async () => {
    seen.depth = "medium";
    await evaluateDynamic(agent.model, context("depth"));
    expect(seen.asked).toEqual(["medium"]);
  });

  it("keeps the route's own on a plain turn, whatever the setting", async () => {
    seen.depth = "medium";
    await evaluateDynamic(agent.model, context("text"));
    expect(seen.asked).toEqual([undefined]);
  });

  it("keeps the route's own on a depth turn while the setting is the route's own, as shipped", async () => {
    await evaluateDynamic(agent.model, context("depth"));
    expect(seen.asked).toEqual([undefined]);
  });
});
