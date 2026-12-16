/**
 * The agent's side of C1 and of the earlier hand-over (decisions BOB2, BOB10, BOB12, BOB14): what a
 * person's turn asks the reply route for, by the market's switches, and what the agent's observer
 * does with the route's first-bubble observations. The route's side is `chat-first-bubble.test.ts`
 * and `sentinel-hand-over.test.ts`; the sender's side is the same file's sender cases.
 *
 * The harness is `tests/agent/agent.test.ts`'s: a fake model port that keeps what it was asked and
 * the observer it was handed, the turn's row writes kept in memory, and no database.
 */
import type * as Eve from "eve";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createComposition } from "@compose/stack";
import { bubbleCap } from "@config/settings";
import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import type {
  HeldFirstBubble,
  LlmPort,
  ModelObservation,
} from "@core/ports/llm";
import {
  betaSubject,
  testHandling,
  testPlane,
} from "@tests/helpers/control-plane";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import type { recordTurnProgress } from "@db/services/messaging";

interface Asked {
  readonly route: string;
  readonly firstBubble?: HeldFirstBubble | undefined;
  readonly handOverAtSentinel?: boolean | undefined;
}

interface Seen {
  readonly asked: Asked[];
  readonly observers: ((observation: ModelObservation) => void)[];
  readonly firstStages: Readonly<Record<string, number>>[];
  readonly tags: Readonly<Record<string, string>>[];
  readonly noted: { readonly turnKey: string; readonly chars: number }[];
  /** What the record says the turn's replies already sent, or that it cannot be read (BOV10). */
  said: readonly string[] | Error;
  /** How often the agent read that record. */
  saidReads: number;
}

const seen = vi.hoisted((): Seen => ({
  asked: [],
  observers: [],
  firstStages: [],
  tags: [],
  noted: [],
  said: [],
  saidReads: 0,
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
    runtimeModel: (request) => {
      seen.asked.push({
        route: request.route,
        firstBubble: request.firstBubble,
        handOverAtSentinel: request.handOverAtSentinel,
      });
      if (request.observe) seen.observers.push(request.observe);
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
vi.mock("@db/services/scheduled-agent-run-leases", () => ({
  isScheduledAgentRunLeaseActive: () => Promise.resolve(true),
}));
vi.mock("@db/services/messaging", () => {
  const progressed: typeof recordTurnProgress = (_db, _key, progress) => {
    if (progress.firstStages) seen.firstStages.push(progress.firstStages);
    if (progress.tags) seen.tags.push(progress.tags);
    return Promise.resolve(1);
  };
  return {
    recordTurnProgress: progressed,
    recordConversationTurnError: () => Promise.resolve(),
    countTurnToolFault: () => Promise.resolve(),
  };
});
vi.mock("@db", () => ({ db: {} }));
// The record of what the turn's replies already sent, at its own boundary (BOV10).
vi.mock("@db/services/said-on-turn", () => ({
  replyWordsSentOnTurn: () => {
    seen.saidReads += 1;
    return seen.said instanceof Error
      ? Promise.reject(seen.said)
      : Promise.resolve(seen.said);
  },
}));
// The sender's intake, at its own boundary: what the observer hands it, a count and never words.
vi.mock("@agent/lib/messaging/first-bubble", () => ({
  noteReleasedBubble: (turnKey: string, chars: number) => {
    seen.noted.push({ turnKey, chars });
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: createComposition({
    // `us` as shipped (both switches off); `au` with both on; `ca` with both on and its plain
    // replies checked whole, where a first bubble may never go early.
    file: testPlane((input) => {
      const on = { chatFirstBubbleEarly: true, chatSentinelHandOver: true };
      const { au, ca } = input.markets;
      if (au) au.features = { ...au.features, ...on };
      if (ca) ca.features = { ...ca.features, ...on, judgeChatReplies: true };
    }),
    registry: [fakeLlm()],
    readEnv: () => undefined,
    production: false,
  }),
}));

const { default: agent } = await import("@agent/agent");

function turnContext(
  route: string,
  market: string,
  extra: Readonly<Record<string, string>> = {}
) {
  return dynamicContextFor({
    auth: {
      current: {
        attributes: {
          conversationChannel: "telegram",
          conversationKey: "00000000-0000-4000-8000-00000000000a",
          providerConversationId: "thread",
          market,
          route,
          turnKey: `turn-${route}-${market}`,
          inboundId: "7",
          subjectHash: betaSubject,
          workspaceId: "personal:x",
          ...extra,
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

async function askedFor(
  route: string,
  market: string,
  extra?: Readonly<Record<string, string>>
) {
  await evaluateDynamic(agent.model, turnContext(route, market, extra));
  return seen.asked.at(-1);
}

beforeEach(() => {
  seen.asked.length = 0;
  seen.observers.length = 0;
  seen.firstStages.length = 0;
  seen.tags.length = 0;
  seen.noted.length = 0;
  seen.said = [];
  seen.saidReads = 0;
});

describe("what a person's turn asks the reply route for", () => {
  it("guard: with both switches off (as shipped), a chat turn's first bubble is read at the founders' cap for the mark only, and nothing goes early or hands over early", async () => {
    expect(await askedFor("chat", "us")).toEqual({
      route: "reply",
      firstBubble: { allowance: "text", cap: bubbleCap, release: false },
      handOverAtSentinel: false,
    });
  });

  it("with chatFirstBubbleEarly and chatSentinelHandOver on, a chat turn asks for both", async () => {
    expect(await askedFor("chat", "au")).toEqual({
      route: "reply",
      firstBubble: { allowance: "text", cap: bubbleCap, release: true },
      handOverAtSentinel: true,
    });
  });

  it("a person who asked for depth has the bubble read at depth's shape", async () => {
    expect(
      (await askedFor("chat", "au", { replyLength: "depth" }))?.firstBubble
    ).toEqual({ allowance: "depth", release: true });
  });

  it("guard: never on a crisis turn, which is said whole and has no tools", async () => {
    const asked = await askedFor("chat", "au", { crisis: "on" });
    expect(asked?.firstBubble?.release).toBe(false);
    expect(asked?.handOverAtSentinel).toBe(false);
  });

  it("guard: no early bubble once a referral was given on the turn (eqMode held)", async () => {
    const asked = await askedFor("chat", "au", { eqMode: "held" });
    expect(asked?.firstBubble?.release).toBe(false);
    expect(asked?.handOverAtSentinel).toBe(true);
  });

  it("guard: no early bubble where a market checks a plain reply whole (judgeChatReplies)", async () => {
    const asked = await askedFor("chat", "ca");
    expect(asked?.firstBubble?.release).toBe(false);
    // The market's switches were read: its hand-over is on, so only the whole-reply check held it.
    expect(asked?.handOverAtSentinel).toBe(true);
  });

  it("guard: a control plane that cannot be read leaves both switches off, and the turn still asks the model (BOV2)", async () => {
    const { productionComposition } = await import("@compose/production");
    const effective = productionComposition.source.effective.bind(
      productionComposition.source
    );
    let reads = 0;
    const spy = vi
      .spyOn(productionComposition.source, "effective")
      .mockImplementation(() => {
        // Only the agent's own read of the switches fails; the routing's and the gate's reads are
        // answered as usual, so what is tested is that one read's failure.
        // The frames are this function, the spy, then whoever read the plane.
        const caller = (new Error().stack ?? "").split("\n")[3] ?? "";
        if (!caller.includes("agent/agent.ts")) return effective();
        reads += 1;
        return Promise.reject(new Error("The plane is not readable."));
      });
    try {
      const asked = await askedFor("chat", "au", { turnKey: "turn-plane" });
      expect(asked?.firstBubble?.release).toBe(false);
      expect(asked?.handOverAtSentinel).toBe(false);
      expect(reads).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("a turn with an EQ mode other than held still lets its bubble go: the listed reader holds only a referral's turn (EQ18, BOV1)", async () => {
    const asked = await askedFor("chat", "au", {
      eqMode: "plain",
      turnKey: "turn-plain-mode",
    });
    expect(asked?.firstBubble?.release).toBe(true);
  });

  it("with chatFirstBubbleEarly on, words the turn's replies already sent reach the route, and nothing goes early on that call (BOV10)", async () => {
    seen.said = ["Sure thing."];
    expect(
      (await askedFor("chat", "au", { turnKey: "turn-said" }))?.firstBubble
    ).toEqual({
      allowance: "text",
      cap: bubbleCap,
      release: false,
      alreadySaid: ["Sure thing."],
    });
  });

  it("guard: a record of what went that cannot be read lets nothing go early, and the turn still asks the model (BOV10)", async () => {
    seen.said = new Error("The record is not readable.");
    const asked = await askedFor("chat", "au", { turnKey: "turn-said-lost" });
    expect(asked?.firstBubble).toEqual({
      allowance: "text",
      cap: bubbleCap,
      release: false,
    });
    expect(seen.saidReads).toBe(1);
  });

  it("guard: with chatFirstBubbleEarly off (as shipped), the record of what went is never read", async () => {
    await askedFor("chat", "us");
    await askedFor("tools", "au");
    expect(seen.saidReads).toBe(0);
  });

  it("guard: the chat switches never reach a route with tools", async () => {
    const asked = await askedFor("tools", "au");
    expect(asked?.route).toBe("coordinator");
    expect(asked?.firstBubble?.release).toBe(false);
    expect(asked?.handOverAtSentinel).toBe(false);
  });
});

describe("what the agent's observer does with the route's first-bubble observations", () => {
  async function observer() {
    await evaluateDynamic(agent.model, turnContext("chat", "au"));
    const observe = seen.observers.at(-1);
    if (observe === undefined) throw new Error("No observer was handed in.");
    return observe;
  }

  it("C1 step 1: the settled mark is kept as a first write on the turn's row, a time and never words", async () => {
    (await observer())({ type: "first_bubble_settled", at: 42, modelId: "m" });
    await vi.waitFor(() => {
      expect(seen.firstStages).toContainEqual({ first_bubble_settled: 42 });
    });
    // Nothing was asked to go early, so there is nothing to tag and nothing for the sender.
    expect(seen.tags).toEqual([]);
    expect(seen.noted).toEqual([]);
  });

  it("C1 step 2: a released bubble is tagged released and handed to the sender by its length", async () => {
    (await observer())({
      type: "first_bubble_settled",
      at: 43,
      modelId: "m",
      released: 39,
    });
    await vi.waitFor(() => {
      expect(seen.tags).toContainEqual({ first_bubble_release: "released" });
    });
    expect(seen.noted).toEqual([{ turnKey: "turn-chat-au", chars: 39 }]);
  });

  it("guard: a bubble the route's output guard held back is tagged held, and the sender is told nothing (BOB13, BOB14)", async () => {
    (await observer())({
      type: "first_bubble_settled",
      at: 44,
      modelId: "m",
      released: 0,
    });
    await vi.waitFor(() => {
      expect(seen.tags).toContainEqual({ first_bubble_release: "held" });
    });
    expect(seen.noted).toEqual([]);
  });

  it("a reply that ended at its first bubble keeps why, by its closed code", async () => {
    (await observer())({
      type: "first_bubble_cut",
      at: 45,
      modelId: "m",
      reason: "failed",
    });
    await vi.waitFor(() => {
      expect(seen.tags).toContainEqual({ first_bubble_cut: "failed" });
    });
  });
});

// SP-T (decision SPB3): which kind of hand-over re-ran a chat turn, on its row, by a closed code.
describe("the re-run's kind on the turn's row (SP-T)", () => {
  async function observer() {
    await evaluateDynamic(agent.model, turnContext("chat", "au"));
    const observe = seen.observers.at(-1);
    if (observe === undefined) throw new Error("No observer was handed in.");
    return observe;
  }

  it("the tag is a closed code", async () => {
    const observe = await observer();
    for (const sentinel of ["work", "kept", "cannot"] as const) {
      seen.tags.length = 0;
      observe({ type: "rerun_with_tools", at: 50, modelId: "m", sentinel });
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each kind in turn.
      await vi.waitFor(() => {
        expect(seen.tags).toContainEqual({ sentinel_kind: sentinel });
      });
      // The model still goes on the row as before.
      expect(seen.tags).toContainEqual({ rerun_with_tools: "m" });
    }
  });

  it("guard: a re-run that names no kind is tagged unknown, never anything else", async () => {
    seen.tags.length = 0;
    (await observer())({ type: "rerun_with_tools", at: 51, modelId: "m" });
    await vi.waitFor(() => {
      expect(seen.tags).toContainEqual({ sentinel_kind: "unknown" });
    });
    const kinds = seen.tags.flatMap((tag) =>
      tag.sentinel_kind === undefined ? [] : [tag.sentinel_kind]
    );
    expect(kinds).toEqual(["unknown"]);
  });
});
