import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type * as Eve from "eve";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { createComposition } from "@compose/stack";
import { defineAdapter, EmptyChainError } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import type { LlmRoute } from "@core/control-plane/types";
import type { LlmPort, ModelObservation } from "@core/ports/llm";
import { inTurnCompactionShare } from "@core/turn/compaction";
import { testHandling, testPlane } from "@tests/helpers/control-plane";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import type {
  recordConversationTurnError,
  recordTurnProgress,
} from "@db/services/messaging";
import type { isScheduledAgentRunLeaseActive } from "@db/services/scheduled-agent-run-leases";

interface Seen {
  readonly isActive: Mock<typeof isScheduledAgentRunLeaseActive>;
  dbCalls: number;
  readonly bindings: {
    readonly route: string;
    readonly market: string;
    readonly key?: string | undefined;
    readonly summaryHead?: string | undefined;
    readonly summaryCallHead?: string | undefined;
  }[];
  readonly observers: ((observation: ModelObservation) => void)[];
  readonly stages: Readonly<Record<string, number>>[];
  readonly tags: Readonly<Record<string, string>>[];
  readonly turnErrors: string[];
}

const seen = vi.hoisted((): Seen => ({
  isActive: vi.fn<typeof isScheduledAgentRunLeaseActive>(),
  dbCalls: 0,
  bindings: [],
  observers: [],
  stages: [],
  tags: [],
  turnErrors: [],
}));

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
    runtimeModel: (request, ctl) => {
      seen.bindings.push({
        route: request.route,
        market: ctl.market,
        key: request.promptCacheKey,
        summaryHead: request.summaryHead,
        summaryCallHead: request.summaryCallHead,
      });
      if (request.observe) seen.observers.push(request.observe);
      return Promise.resolve({
        model: fakeModel,
        modelContextWindowTokens: 1234,
        reasoning: request.route === "reply" ? "none" : "low",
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
vi.mock("@db/services/scheduled-agent-run-leases", () => ({
  isScheduledAgentRunLeaseActive: seen.isActive,
}));
// A routine's run is held to its steps and deadline before each call (decision NL11): counted on
// its own row, which these tests do not hold. Its limits are `core/orchestration/routine`'s tests.
vi.mock("@agent/lib/schedules/limits", () => ({
  beforeRoutineStep: vi.fn<() => Promise<{ deadlineAt: number }>>(() =>
    Promise.resolve({ deadlineAt: Date.now() + 15 * 60_000 })
  ),
  // The root agent's approval policy (RV-2), held by only-reads-wiring.test.ts; here it decides
  // nothing, as outside a routine's run.
  routineReadsOnly: vi.fn<() => undefined>(() => undefined),
}));
vi.mock("@db/services/messaging", () => {
  const progressed: typeof recordTurnProgress = (_db, _key, progress) => {
    if (progress.stages) seen.stages.push(progress.stages);
    if (progress.tags) seen.tags.push(progress.tags);
    // One turn's row, as the real write says it changed.
    return Promise.resolve(1);
  };
  const errored: typeof recordConversationTurnError = (_db, _key, code) => {
    seen.turnErrors.push(code);
    return Promise.resolve();
  };
  return {
    recordTurnProgress: progressed,
    recordConversationTurnError: errored,
  };
});
vi.mock("@db", () => ({
  db: new Proxy(
    {},
    {
      get() {
        seen.dbCalls += 1;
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

import agent from "@agent/agent";

const runId = "00000000-0000-4000-8000-000000000001";
const oldLeaseToken = "00000000-0000-4000-8000-000000000002";
const retryLeaseToken = "00000000-0000-4000-8000-000000000003";

function messagingCaller(route: string, market = "us") {
  return {
    attributes: {
      conversationChannel: "telegram",
      conversationKey: "00000000-0000-4000-8000-00000000000a",
      providerConversationId: "thread",
      market,
      route,
      turnKey: `turn-${route}`,
      inboundId: "7",
      subjectHash: "aaaaaaaaaaaaaaaa",
      workspaceId: "personal:x",
    },
    authenticator: "messaging",
    principalId: "better-auth:user",
    principalType: "user",
  };
}

function messagingContext(route: string, market = "us") {
  return dynamicContextFor({
    auth: { current: messagingCaller(route, market), initiator: null },
    channel: { kind: "channel:simulator", metadata: {} },
    sessionId: "session",
  });
}

beforeEach(() => {
  seen.isActive.mockReset();
  seen.dbCalls = 0;
  seen.bindings.length = 0;
  seen.observers.length = 0;
  seen.stages.length = 0;
  seen.tags.length = 0;
  seen.turnErrors.length = 0;
});

describe("where sessions live", () => {
  it("is the world with its queue route shut, and not the plain one", () => {
    expect(agent.experimental).toEqual({
      workflow: { world: "#workflow-world" },
    });
  });
});

describe("root model selection", () => {
  it.each([
    ["chat", "reply" satisfies LlmRoute],
    ["tools", "coordinator" satisfies LlmRoute],
    ["work", "coordinator" satisfies LlmRoute],
  ])("runs a %s turn on the %s route", async (route, expected) => {
    await evaluateDynamic(agent.model, messagingContext(route));
    expect(seen.bindings).toMatchObject([{ route: expected, market: "us" }]);
  });

  it("names the framework's own words at the head of a summary, as the installed version writes them (XD5)", async () => {
    await evaluateDynamic(agent.model, messagingContext("chat"));
    const head = seen.bindings[0]?.summaryHead ?? "";
    const require = createRequire(import.meta.url);
    const prompt = readFileSync(
      join(
        dirname(require.resolve("eve/package.json")),
        "dist/src/harness/compaction/prompt.js"
      ),
      "utf8"
    );
    expect(head).not.toBe("");
    expect(prompt).toContain(`COMPACTION_CHECKPOINT_MARKER=\`${head}\``);
  });

  it("names the framework's own first words on its summary call, as the installed version writes them (CS2)", async () => {
    await evaluateDynamic(agent.model, messagingContext("chat"));
    const head = seen.bindings[0]?.summaryCallHead ?? "";
    const require = createRequire(import.meta.url);
    const prompt = readFileSync(
      join(
        dirname(require.resolve("eve/package.json")),
        "dist/src/harness/compaction/prompt.js"
      ),
      "utf8"
    );
    // The system prompt of the call that writes a summary opens with exactly these words. An
    // upgrade that changes them fails here, and until it is pinned again no call reads as one.
    expect(head).not.toBe("");
    expect(prompt).toContain(`COMPACTION_SYSTEM_PROMPT=\`${head}`);
  });

  it("hands the framework a direct instance with its window stated", async () => {
    const selection = await evaluateDynamic(
      agent.model,
      messagingContext("chat")
    );
    // Every model is handed over with a summary's mode lines left out of what it is written from
    // (EQ3, `withSummariesChecked`), so it is that model by its names, not by identity.
    expect(selection).toMatchObject({
      model: {
        provider: fakeModel.provider,
        modelId: fakeModel.modelId,
        specificationVersion: fakeModel.specificationVersion,
        supportedUrls: fakeModel.supportedUrls,
      },
      modelContextWindowTokens: 1234,
      reasoning: "none",
      modelOptions: { providerOptions: { openai: { store: false } } },
    });
  });

  it("reads the market and route from each message, not from the session", async () => {
    await evaluateDynamic(agent.model, messagingContext("chat", "us"));
    await evaluateDynamic(agent.model, messagingContext("tools", "au"));
    expect(seen.bindings).toMatchObject([
      { route: "reply", market: "us" },
      { route: "coordinator", market: "au" },
    ]);
  });

  it("makes no database read per model call on a normal turn", async () => {
    await evaluateDynamic(agent.model, messagingContext("chat"));
    await evaluateDynamic(agent.model, messagingContext("chat"));
    expect(seen.isActive).not.toHaveBeenCalled();
    expect(seen.dbCalls).toBe(0);
  });

  it("passes a prompt cache key that does not change per session", async () => {
    await evaluateDynamic(agent.model, messagingContext("chat"));
    const [first] = seen.bindings;
    seen.bindings.length = 0;
    await evaluateDynamic(
      agent.model,
      dynamicContextFor({
        auth: { current: messagingCaller("chat"), initiator: null },
        sessionId: "a-different-session",
      })
    );
    expect(first?.key).toMatch(/^test-1-|^us-1-/u);
    expect(seen.bindings[0]?.key).toBe(first?.key);
  });

  it("records model timing against the turn, and no content", async () => {
    await evaluateDynamic(agent.model, messagingContext("chat"));
    seen.observers[0]?.({ type: "first_text", at: 42, modelId: "m" });
    seen.observers[0]?.({
      type: "retry",
      at: 43,
      modelId: "m",
      reason: "server_error",
    });
    await vi.waitFor(() => {
      expect(seen.stages).toContainEqual({ model_first_text: 42 });
      expect(seen.tags).toContainEqual({ retry: "m" });
    });
  });

  it("asks for a compaction at once when one more turn could take the framework past its line (CS4)", async () => {
    await evaluateDynamic(agent.model, messagingContext("chat"));
    // On this binding's 1,234-token window, one more full-size tool result is past the line.
    seen.observers[0]?.({
      type: "finished",
      at: 45,
      modelId: "m",
      inputTokens: 100,
      fixedTokens: 10,
    });
    await vi.waitFor(() => {
      expect(seen.tags).toContainEqual({ compact_soon: "1" });
      expect(seen.tags).toContainEqual({ compact_now: "1" });
    });
  });

  it("hands the framework its line from the one place the channel reads it too (CS4)", () => {
    expect(agent.compaction).toEqual({ threshold: inTurnCompactionShare });
  });

  // A setting that quietly vanishes is how a reply got longer here with nothing to show why.
  it("records what a vendor could not honour against the turn", async () => {
    await evaluateDynamic(agent.model, messagingContext("chat"));
    seen.observers[0]?.({
      type: "tier_degraded",
      at: 44,
      modelId: "m",
      setting: "verbosity",
      asked: "low",
      sent: "not sent",
    });
    await vi.waitFor(() => {
      expect(seen.tags).toContainEqual({
        degraded_verbosity: "low->not sent",
      });
    });
  });

  it("runs older sessions on the dev market outside production", async () => {
    await evaluateDynamic(
      agent.model,
      dynamicContextFor({
        auth: {
          current: {
            attributes: { phoneNumber: "+15555550100", workspaceId: "w" },
            authenticator: "messaging",
            principalId: "user",
            principalType: "user",
          },
          initiator: null,
        },
      })
    );
    expect(seen.bindings).toMatchObject([
      { route: "coordinator", market: "dev" },
    ]);
  });

  it("fails the turn and records why when a market has no route", async () => {
    await expect(
      evaluateDynamic(agent.model, messagingContext("chat", "eu"))
    ).rejects.toBeInstanceOf(EmptyChainError);
    expect(seen.turnErrors).toEqual(["chain.empty"]);
  });
});

describe("the scheduled-run lease", () => {
  it("accepts a valid retry lease forwarded into an older Eve session", async () => {
    seen.isActive.mockImplementation((_runId, leaseToken) =>
      Promise.resolve(leaseToken === retryLeaseToken)
    );

    const selection = await evaluateDynamic(
      agent.model,
      scheduledWorkerContext()
    );

    expect(seen.isActive).toHaveBeenCalledExactlyOnceWith(
      runId,
      retryLeaseToken
    );
    // A call that offers tools gets the model with its tool results bounded (row 17), so the
    // model is that one by its names, not by identity.
    expect(selection).toMatchObject({
      model: {
        provider: fakeModel.provider,
        modelId: fakeModel.modelId,
        specificationVersion: fakeModel.specificationVersion,
      },
    });
  });

  it("rejects a scheduled worker after its lease is replaced", async () => {
    seen.isActive.mockResolvedValue(false);

    await expect(
      evaluateDynamic(agent.model, scheduledWorkerContext())
    ).rejects.toThrow("The scheduled run lease is no longer active.");
    expect(seen.bindings).toEqual([]);
  });

  it("is rechecked on every model call", async () => {
    seen.isActive.mockResolvedValue(true);
    await evaluateDynamic(agent.model, scheduledWorkerContext());
    await evaluateDynamic(agent.model, scheduledWorkerContext());
    expect(seen.isActive).toHaveBeenCalledTimes(2);
  });
});

function scheduledWorkerContext() {
  return dynamicContextFor({
    auth: {
      current: {
        attributes: {
          scheduledRunId: runId,
          scheduledRunLeaseToken: retryLeaseToken,
          workspaceId: "workspace-1",
        },
        authenticator: "scheduled-worker",
        principalId: "user-1",
        principalType: "user",
      },
      initiator: {
        attributes: {
          scheduledRunId: runId,
          scheduledRunLeaseToken: oldLeaseToken,
          workspaceId: "workspace-1",
        },
        authenticator: "scheduled-worker",
        principalId: "user-1",
        principalType: "user",
      },
    },
    sessionId: "worker-session",
  });
}
