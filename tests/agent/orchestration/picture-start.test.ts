/**
 * OM-1's call site, the jobs builder's side (the question and its reading are the made builder's,
 * in `core/orchestration/picture-ask.ts`): a code job that is a picture to make or change does not
 * start where the image model makes pictures, and its answer brings the picture tools back on the
 * coordinator's next call. The replay's S28 drew a cat as clip-art on the code machine, and its
 * edit failed. A chart stays a code job; with picture making off nothing is asked. On real SQL; the
 * decision layer is scripted. Made-up asks, another script.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { ScheduleToFn } from "eve/schedules";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { DecideRequest } from "@core/ports/llm";
import * as Database from "@db";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";

const state = vi.hoisted(() => ({
  pictures: true,
  isPicture: true,
  asked: new Array<readonly string[]>(),
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const withPictures = (on: boolean) => ({
    ...plane,
    markets: Object.fromEntries(
      Object.entries(plane.markets).map(([id, market]) => [
        id,
        {
          ...market,
          features: {
            ...market.features,
            imageGeneration: on,
            imageEdits: on,
          },
        },
      ])
    ),
  });
  return {
    productionComposition: {
      // The day a person spends within, as the meter holds them (PRG212): the market's here.
      spendFor: (market: string) =>
        withPictures(state.pictures).markets[market]?.spend,
      // The real registry on its deployed seeds: questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: {
        effective: () =>
          Promise.resolve({ plane: withPictures(state.pictures) }),
      },
      stackFor: () => ({
        available: () => Promise.resolve(true),
        llm: {
          decide: (request: DecideRequest) => {
            state.asked.push(request.questions.map(({ id }) => id));
            return Promise.resolve({
              answers: request.questions.map(({ id }) => ({
                id,
                value: state.isPicture,
                probability: state.isPicture ? 0.95 : 0.03,
              })),
            });
          },
        },
      }),
      meter: { flush: () => Promise.resolve() },
      telemetry: { newTraceId: () => "e".repeat(32) },
    },
  };
});
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
        available: () => Promise.resolve(true),
      },
      ctl: () => ({ market: "dev", signal: new AbortController().signal }),
    }),
}));
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: () => Promise.resolve({ outcome: "sent", parts: [] }),
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  auditLater: () => undefined,
  traceMetric: () => undefined,
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  startWorker: () => Promise.resolve(),
  sendToWorker: () => Promise.resolve(),
  retireWorkers: () => Promise.resolve(),
}));
vi.mock("@agent/lib/orchestration/status", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  silenceLaterFor: () => undefined,
}));
vi.mock("@agent/lib/topics/open", () => ({ openTopicSoon: () => undefined }));
vi.mock("@agent/lib/messaging/incident-line", () => ({
  tellOfIncident: () => Promise.resolve(),
}));
vi.mock("@agent/lib/errands/siblings", () => ({
  tellSiblingsOf: () => Promise.resolve(),
}));

const { startTaskFromTurn } = await import("@agent/lib/orchestration/start");

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  state.pictures = true;
  state.isPicture = true;
  state.asked = [];
});

let count = 0;

async function startCode(body: string, label: string) {
  count += 1;
  const id = `picture-${String(count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: id,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${id}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${id}`,
    userId: identity.userId,
    market: "dev",
  });
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `event-${id}`,
    providerMessageId: `message-${id}`,
    body,
  });
  const turnKey = `turn-${id}`;
  await claimBurst(database, {
    conversationId,
    throughId: stored.id,
    claimKey: turnKey,
  });
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  const auth = {
    current: messagingAuth({
      userId: identity.userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: stored.id,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
  const turn = turnAttributes(auth);
  if (!turn) throw new Error("No turn.");
  return startTaskFromTurn(
    { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
    turn,
    {
      kind: "code",
      label,
      firstLine: `Making ${label}.`,
      assignment: body,
    }
  );
}

describe("a code job that is a picture (OM-1, the call site)", () => {
  it("does not start, and brings the picture tools back", async () => {
    const answer = await startCode(
      "paint me a fox reading under a lamp, watercolour",
      "Fox reading watercolour"
    );
    if (answer.started) throw new Error("A job started.");
    expect(answer.brings_back).toEqual(["make_image", "edit_image"]);
    expect(state.asked[0]).toContain("asks_to_make_or_change_a_picture");
  }, 30_000);

  it("does not start for a change to a picture, asked in Devanagari", async () => {
    const answer = await startCode(
      "वही तस्वीर रात के समय वाली बना दो",
      "तस्वीर रात में"
    );
    expect(answer.started).toBe(false);
  }, 30_000);

  it("starts a chart as a code job, as before", async () => {
    state.isPicture = false;
    const answer = await startCode(
      "make a bar chart of monthly sales from this CSV",
      "Monthly sales chart"
    );
    expect(answer.started).toBe(true);
  }, 30_000);

  it("asks nothing where pictures are not made, and starts as before", async () => {
    state.pictures = false;
    const answer = await startCode(
      "paint me a fox reading under a lamp",
      "Fox reading"
    );
    expect(answer.started).toBe(true);
    expect(state.asked.flat()).not.toContain(
      "asks_to_make_or_change_a_picture"
    );
  }, 30_000);
});
