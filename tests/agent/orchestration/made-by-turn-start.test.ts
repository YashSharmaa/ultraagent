/**
 * The right route for the ask, at a job's start (AR1, AR3). A job kind that lacks the tool an ask
 * needs is refused at its start, with that tool named and brought back: a picture asked of a
 * research job, a voice note, a sound or a video asked of any job, and a file made from what is in
 * the chat asked of a job that only reads pages (a code job keeps its file work). A change to a job
 * still running goes to that job, with no second job and no second answer; once it has finished, a
 * new job starts with the change. On real SQL; the decision layer is scripted per question. Made-up
 * asks in several languages, none from any replay.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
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
import type { DecideAnswer, DecideRequest } from "@core/ports/llm";
import type { TaskKind } from "@core/orchestration/kinds";
import * as Database from "@db";
import { backgroundTasks } from "@db/schema";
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
  /** Each question's scripted answer by id; any other is a clear no. */
  answers: new Map<string, Omit<DecideAnswer, "id">>(),
  asked: new Array<readonly string[]>(),
  offered: new Array<readonly string[]>(),
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const making = {
    ...plane,
    markets: Object.fromEntries(
      Object.entries(plane.markets).map(([id, market]) => [
        id,
        {
          ...market,
          features: {
            ...market.features,
            imageGeneration: true,
            imageEdits: true,
            narration: true,
            soundMaking: true,
            videoMaking: true,
          },
        },
      ])
    ),
  };
  return {
    productionComposition: {
      // The day a person spends within, as the meter holds them (PRG212): the market's here.
      spendFor: (market: string) => making.markets[market]?.spend,
      // The real registry on its deployed seeds: questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: () => Promise.resolve({ plane: making }) },
      stackFor: () => ({
        available: () => Promise.resolve(true),
        llm: {
          decide: (request: DecideRequest) => {
            state.asked.push(request.questions.map(({ id }) => id));
            for (const question of request.questions) {
              if (question.kind === "choice") {
                state.offered.push(question.options.map(({ value }) => value));
              }
            }
            return Promise.resolve({
              answers: request.questions.map(
                ({ id }) =>
                  ({
                    id,
                    ...(state.answers.get(id) ?? {
                      value: false,
                      probability: 0.03,
                    }),
                  }) satisfies DecideAnswer
              ),
            });
          },
        },
      }),
      meter: { flush: () => Promise.resolve() },
      telemetry: { newTraceId: () => "f".repeat(32) },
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
  state.answers.clear();
  state.asked = [];
  state.offered = [];
});

const picture = "asks_to_make_or_change_a_picture";
const made = "what_the_job_is_asked_to_make";
const follows = "follows_up_earlier_job";
const chosen = (value: string) => ({ value, options: { [value]: 0.93 } });

let count = 0;

/** A person of their own, in a conversation of their own. */
async function person() {
  count += 1;
  const id = `made-${String(count)}`;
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
  return { id, userId: identity.userId, conversationId };
}

let turns = 0;

/** One message of theirs, its turn open, and a job started from it as the coordinator named it. */
async function ask(
  who: Awaited<ReturnType<typeof person>>,
  body: string,
  kind: TaskKind,
  label: string
) {
  turns += 1;
  const stored = await storeInboundMessage(database, {
    conversationId: who.conversationId,
    channel: "simulator",
    providerEventId: `event-${who.id}-${String(turns)}`,
    providerMessageId: `message-${who.id}-${String(turns)}`,
    body,
  });
  const turnKey = `turn-${who.id}-${String(turns)}`;
  await claimBurst(database, {
    conversationId: who.conversationId,
    throughId: stored.id,
    claimKey: turnKey,
  });
  await openConversationTurn(database, {
    turnKey,
    conversationId: who.conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  const auth = {
    current: messagingAuth({
      userId: who.userId,
      channel: "simulator",
      conversationId: who.conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "work",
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
    { kind, label, firstLine: `Working on ${label}.`, assignment: body }
  );
}

async function jobsOf(conversationId: string) {
  return database
    .select({ id: backgroundTasks.id, kind: backgroundTasks.kind })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.conversationId, conversationId));
}

describe("a job kind that lacks the tool an ask needs (AR1)", () => {
  it("refuses a picture asked of a research job, and brings the picture tools back", async () => {
    state.answers.set(picture, { value: true, probability: 0.95 });
    const who = await person();
    const answer = await ask(
      who,
      "draw a lighthouse in a storm, ink and wash",
      "research",
      "Lighthouse in a storm"
    );
    if (answer.started) throw new Error("A job started.");
    expect(answer.brings_back).toEqual(["make_image", "edit_image"]);
    expect(state.asked.flat()).toContain(picture);
    expect(await jobsOf(who.conversationId)).toEqual([]);
  }, 30_000);

  it("refuses a change to a picture asked of a browser job, in another language", async () => {
    state.answers.set(picture, { value: true, probability: 0.9 });
    const who = await person();
    const answer = await ask(
      who,
      "la même image mais en hiver, avec de la neige",
      "browser",
      "Image en hiver"
    );
    expect(answer.started).toBe(false);
    expect(await jobsOf(who.conversationId)).toEqual([]);
  }, 30_000);

  it("refuses a voice note asked of any job, naming the voice tool", async () => {
    state.answers.set(made, chosen("spoken_audio"));
    const who = await person();
    const answer = await ask(
      who,
      "send me a voice note reading out tomorrow's three tasks",
      "research",
      "Voice note of tasks"
    );
    if (answer.started) throw new Error("A job started.");
    expect(answer.brings_back).toEqual(["make_audio"]);
    expect(answer.note).toContain("make_audio");
  }, 30_000);

  it("refuses music asked of a code job too, which cannot make it", async () => {
    state.answers.set(made, chosen("sound_or_music"));
    const who = await person();
    const answer = await ask(
      who,
      "make a calm 40 second piano loop for my yoga class",
      "code",
      "Piano loop"
    );
    if (answer.started) throw new Error("A job started.");
    expect(answer.brings_back).toEqual(["make_sound"]);
  }, 30_000);

  it("refuses a file made from what is in the chat when a research job is named", async () => {
    state.answers.set(made, chosen("file_from_chat"));
    const who = await person();
    const answer = await ask(
      who,
      "turn the packing list I just typed into a one-page PDF",
      "research",
      "Packing list PDF"
    );
    if (answer.started) throw new Error("A job started.");
    expect(answer.note).toContain("make_document");
    expect(state.offered.flat()).toContain("file_from_chat");
  }, 30_000);

  it("never offers the file choice to a code job, which keeps its work on their file", async () => {
    const who = await person();
    const answer = await ask(
      who,
      "clean this export and give me a sheet with totals per month",
      "code",
      "Monthly totals sheet"
    );
    expect(answer.started).toBe(true);
    expect(state.offered.flat()).not.toContain("file_from_chat");
    expect(state.offered.flat()).toContain("spoken_audio");
  }, 30_000);

  it("starts research as before when the ask needs the web, and an unsure choice changes nothing", async () => {
    state.answers.set(made, { value: "video", options: { video: 0.4 } });
    const who = await person();
    const answer = await ask(
      who,
      "find the three best-reviewed cafés near the old harbour that open before 7",
      "research",
      "Early cafés by the harbour"
    );
    expect(answer.started).toBe(true);
    expect(await jobsOf(who.conversationId)).toHaveLength(1);
  }, 30_000);
});

describe("a change while a job runs (AR3)", () => {
  it("goes to the running job, with no second job", async () => {
    const who = await person();
    const first = await ask(
      who,
      "compare four e-bikes under 2,000 euros for a hilly commute",
      "research",
      "E-bikes for a hilly commute"
    );
    if (!first.started) throw new Error("The first job did not start.");
    state.answers.set(follows, { value: true, probability: 0.94 });
    const change = await ask(
      who,
      "add two cargo bikes to that too",
      "research",
      "Cargo bikes too"
    );
    if (!change.started) throw new Error("Nothing took the change.");
    expect(change.id).toBe(first.id);
    expect(change.note).toContain("Nothing new was started");
    expect(await jobsOf(who.conversationId)).toHaveLength(1);
    // The change is on the job's own record, which its worker reads at its next step.
    const [root] = await database
      .select({ changes: backgroundTasks.changes })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.conversationId, who.conversationId));
    expect(JSON.stringify(root?.changes)).toContain(
      "add two cargo bikes to that too"
    );
  }, 30_000);

  // Row AZ9: a job already being checked can no longer take a change in, so its answer would come
  // without it while they were told it had it; a new job carries the change, as once it ends.
  it("starts a new job with the change while the first is already being checked", async () => {
    const who = await person();
    const first = await ask(
      who,
      "find two piano teachers near the north park for an adult beginner",
      "research",
      "Piano teachers"
    );
    if (!first.started) throw new Error("The first job did not start.");
    await database
      .update(backgroundTasks)
      .set({ status: "judging" })
      .where(eq(backgroundTasks.conversationId, who.conversationId));
    state.answers.set(follows, { value: true, probability: 0.94 });
    const change = await ask(
      who,
      "only ones who teach on weekends",
      "research",
      "Weekend piano teachers"
    );
    expect(change.started).toBe(true);
    if (!change.started) throw new Error("Nothing started.");
    expect(change.note).not.toContain("Nothing new was started");
    expect(await jobsOf(who.conversationId)).toHaveLength(2);
  }, 30_000);

  it("starts a new job with the change once the first has finished", async () => {
    const who = await person();
    const first = await ask(
      who,
      "find me two quiet campsites near a lake for August",
      "research",
      "Quiet lake campsites"
    );
    if (!first.started) throw new Error("The first job did not start.");
    await database
      .update(backgroundTasks)
      .set({ status: "done", finishedAt: new Date() })
      .where(eq(backgroundTasks.conversationId, who.conversationId));
    state.answers.set(follows, { value: true, probability: 0.94 });
    const change = await ask(
      who,
      "make it three, and one with showers",
      "research",
      "Campsites with showers"
    );
    expect(change.started).toBe(true);
    expect(await jobsOf(who.conversationId)).toHaveLength(2);
  }, 30_000);

  it("starts its own job for a new ask on a similar subject", async () => {
    const who = await person();
    await ask(
      who,
      "compare three standing desks under 400",
      "research",
      "Standing desks"
    );
    const next = await ask(
      who,
      "and separately, which office chairs help with back pain?",
      "research",
      "Chairs for back pain"
    );
    expect(next.started).toBe(true);
    expect(await jobsOf(who.conversationId)).toHaveLength(2);
  }, 30_000);
});
