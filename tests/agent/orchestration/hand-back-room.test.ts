/**
 * A job's hand-back is never words a model was cut off writing, and its composer and pick line ask
 * for no thinking, which their caps were never sized for (SXS4-6 and SXS4-7, the cold check of
 * step x4), on real SQL through the job's real delivery. SXS4-1 put the chat reply at reasoning
 * `low`, and both calls run on that route: the composer at 250 output tokens and the pick line at
 * 120, sized when it did not think (FRS1), while the cap counts the thinking (AB4). Neither read how
 * its call ended, so a call whose thinking took the room went out cut as the job's answer or its
 * pick. The model is scripted, in words close to the acceptance run's research answer (06,
 * 2026-11-26).
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import controlPlane from "@config/control-plane";
import type {
  CompleteRequest,
  CompleteResult,
  DecideRequest,
} from "@core/ports/llm";
import { workerKinds } from "@core/orchestration/kinds";
import * as Database from "@db";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask } from "@db/services/tasks";
import { seedRegistry } from "@tests/helpers/prompts";

type Scripted = Pick<CompleteResult, "text" | "finishReason">;

const out = vi.hoisted(() => ({
  results: new Array<string>(),
  /** What each model call asked, in order: the composer's, then the pick line's. */
  asked: new Array<CompleteRequest>(),
  /** What each model call answers, in the same order. */
  replies: new Array<Scripted>(),
}));

vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: { text: string }) => {
    out.results.push(input.text);
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/documents/results", () => ({
  prepareResultFile: async () => undefined,
  resultFileLine: () => undefined,
  // No file carries the words here (OF1).
  pageOnWords: async () => undefined,
  pageRidesOnFile: async () => false,
  resultFileCarrier: async () => undefined,
  // No picture is left to go, and nothing was listed to preview (CBK12).
  picturesToGo: async () => false,
  stillToGo: async () => [],
  previewOfJob: async () => ({ listed: [], main: undefined }),
  sendResultFiles: async () => undefined,
}));
vi.mock("@agent/lib/messaging/intro", () => ({
  askSpeakUpAfterJob: async () => undefined,
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: the texts are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: { effective: async () => ({ plane: controlPlane }) },
    meter: { flush: async () => undefined },
    stackFor: () => ({
      blob: { get: async () => undefined },
      llm: {
        complete: async (request: CompleteRequest) => {
          out.asked.push(request);
          const reply = out.replies.shift() ?? {
            text: "",
            finishReason: "stop",
          };
          return {
            ...reply,
            toolCalls: [],
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          };
        },
        decide: async (request: DecideRequest) => ({
          // Nothing it leaves out was asked for (MW4), and no sentence says a part is unavailable.
          answers: request.questions.map(({ id }) => ({
            id,
            value: false,
            probability: 0.04,
          })),
        }),
      },
    }),
  },
}));

const client = new PGlite();
const database = drizzle(client);
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.results.length = 0;
  out.asked.length = 0;
  out.replies.length = 0;
});

/** The acceptance run's research ask (06), in its own words. */
const asked =
  "Compare Granola, Otter and Fireflies as the meeting notetaker for a 10-person startup: pricing per seat, what each does with our recordings, and integrations. Give me a clear recommendation.";

/** What its job kept, close to the run's own findings; made-up figures. */
const kept = [
  "Granola Business costs $14 a seat a month and covers Google Calendar, Slack and HubSpot.",
  "Fireflies deletes recordings automatically on its Enterprise plan only.",
  "Otter syncs HubSpot for 1 user on Pro and 5 on Business.",
];

/** A research job that finished with these findings kept, and what its hand-back said. */
async function handBack(name: string) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `room-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `room-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-room-${name}`,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds.research;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-room-${name}`,
    kind: "research",
    label: "Meeting notetakers",
    request: asked,
    assignment: asked,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  const now = Date.now();
  await moveTask(database, { taskId: id, to: "running", now });
  await moveTask(database, { taskId: id, to: "judging", now });
  await moveTask(database, {
    taskId: id,
    to: "done",
    now,
    verdict: "pass",
    judged: {
      kept: kept.map((text) => ({ text, evidence: ["e1"] })),
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      honest: false,
    },
  });
  await deliverIfFinished(id);
  return out.results.at(-1) ?? "";
}

describe("a hand-back's model calls, sized for no thinking (SXS4-6, SXS4-7)", () => {
  it("ask the composer and the pick line for no thinking, on the reply route", async () => {
    out.replies.push(
      {
        text: "Granola Business costs $14 a seat a month and covers Google Calendar, Slack and HubSpot.",
        finishReason: "stop",
      },
      { text: "My pick: Granola Business.", finishReason: "stop" }
    );
    const said = await handBack("asks-none");
    expect(said).toContain("My pick: Granola Business.");
    expect(out.asked).toHaveLength(2);
    for (const request of out.asked) {
      expect(request).toMatchObject({ route: "reply", reasoning: "none" });
    }
  }, 30_000);

  it("never send the composer's words cut at its cap: the findings go as they stood", async () => {
    out.replies.push(
      {
        text: "Granola Business at $14 a seat is the cheapest team plan that covers Google Calendar, Slack and",
        finishReason: "length",
      },
      { text: "My pick: Granola Business.", finishReason: "stop" }
    );
    const said = await handBack("composer-cut");
    expect(said).not.toContain("Slack and\n");
    expect(said).not.toContain("cheapest team plan that");
    expect(said).toContain("Fireflies deletes recordings automatically");
  }, 30_000);

  it("never say a pick line cut at its cap", async () => {
    out.replies.push(
      {
        text: "Granola Business costs $14 a seat a month and covers Google Calendar, Slack and HubSpot.",
        finishReason: "stop",
      },
      {
        text: "My pick: Granola Business, because it is the cheapest plan that",
        finishReason: "length",
      }
    );
    const said = await handBack("pick-cut");
    expect(said).toContain("Granola Business costs $14 a seat a month");
    expect(said).not.toContain("the cheapest plan that");
  }, 30_000);
});
