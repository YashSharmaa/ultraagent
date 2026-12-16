/**
 * A job comes back only when they ask for it (OJ-4), on real SQL. In the replay of 2026-11-21 the
 * coordinator picked a failed job back up on "hey" and on "update it and send it back", in chats
 * about something else (S09, S18). A model's keep going now needs the person's own words since our
 * last reply to name the job, by its #n or a word of its label, or their message straight after
 * the job's own offer to take that offer up, read by the decision layer. A tap or their own typed
 * "keep going" (no model) goes as before. The job's offer lapses once a later message of theirs was
 * answered by a turn of ours. Restarting itself is stood in for at its boundary. Made-up people,
 * other names, another script.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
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
import type { ErrandView } from "@core/errands/model";
import type { DecideRequest } from "@core/ports/llm";
import * as Database from "@db";
import { errands } from "@db/schema/errands";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  reserveOutboundMessage,
  storeInboundMessage,
} from "@db/services/messaging";
import { keepOffer } from "@db/services/offers";
import { proactiveKeyPrefix } from "@db/services/proactive";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "@tests/helpers/living-world";

const client = new PGlite();
const database = drizzle(client);

/** What the scripted decision layer says, and how often it was asked. */
interface Reading {
  takesUp: boolean;
  asked: number;
}

const reading: Reading = {
  takesUp: false,
  asked: 0,
};

vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    stackFor: () => ({
      llm: {
        decide: (request: DecideRequest) => {
          reading.asked += 1;
          return Promise.resolve({
            answers: request.questions.map(({ id }) => ({
              id,
              value: reading.takesUp,
              probability: reading.takesUp ? 0.92 : 0.05,
            })),
          });
        },
      },
    }),
    meter: { flush: () => Promise.resolve() },
  },
}));
const restarted: string[] = [];
vi.mock("@agent/lib/errands/restart", () => ({
  restartErrand: (input: { readonly errandId: string }) => {
    restarted.push(input.errandId);
    return Promise.resolve({
      outcome: "started",
      rootId: "root-x",
      line: "Picking it back up.",
    });
  },
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  auditLater: () => undefined,
  traceMetric: () => undefined,
}));

const { controlErrand, namesErrand } =
  await import("@agent/lib/errands/control");
const { restartOfferLapsed } = await import("@agent/lib/errands/offers");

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
  reading.takesUp = false;
  reading.asked = 0;
  restarted.length = 0;
});

let count = 0;

/**
 * A chat where job #7 stopped on its limit and offered to keep going, then `between` (their
 * messages, each answered by a turn of ours), then their message `now` on a turn of its own.
 */
async function aChat(input: {
  readonly label: string;
  readonly between: readonly string[];
  readonly now: string;
}) {
  count += 1;
  const id = `keep-${String(count)}`;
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
  const [row] = await database
    .insert(errands)
    .values({
      conversationId,
      userId: identity.userId,
      market: "dev",
      channel: "simulator",
      subjectHash: "abcdefabcdefabcd",
      handle: 7,
      kind: "job",
      sourceId: `root-${id}`,
      label: input.label,
    })
    .returning();
  if (!row) throw new Error("No errand.");
  const failureKey = `${proactiveKeyPrefix}result:root-${id}`;
  const line = `I hit my limit on ${input.label}. Want me to keep going?`;
  const offerAt = Date.now() - 60_000;
  await reserveOutboundMessage(database, {
    conversationId,
    channel: "simulator",
    idempotencyKey: failureKey,
    body: line,
  });
  const offer = await keepOffer(database, {
    source: "failure",
    action: "keep_going",
    label: input.label,
    line,
    errandId: row.id,
    slots: { errand: 7 },
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    messageKey: failureKey,
    now: offerAt,
  });
  for (const [at, body] of input.between.entries()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- In the order they were sent.
    const stored = await storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: `event-${id}-b${String(at)}`,
      providerMessageId: `message-${id}-b${String(at)}`,
      body,
    });
    // oxlint-disable-next-line eslint/no-await-in-loop -- In the order they were sent.
    await claimBurst(database, {
      conversationId,
      throughId: stored.id,
      claimKey: `turn-${id}-b${String(at)}`,
    });
    // oxlint-disable-next-line eslint/no-await-in-loop -- In the order they were sent.
    await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: `turn-${id}-b${String(at)}:reply:0`,
      turnKey: `turn-${id}-b${String(at)}`,
      body: "Done.",
    });
  }
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `event-${id}-now`,
    providerMessageId: `message-${id}-now`,
    body: input.now,
  });
  const turnKey = `turn-${id}-now`;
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
  const turn = turnAttributes({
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
  });
  if (!turn) throw new Error("No turn.");
  const errand: ErrandView = {
    id: row.id,
    handle: 7,
    kind: "job",
    label: input.label,
    state: "failed",
    createdAt: offerAt - 60_000,
    sourceId: `root-${id}`,
    mayKeepGoing: true,
  };
  const owner = {
    conversationId,
    userId: identity.userId,
    channel: "simulator" as const,
    market: "dev",
    subjectHash: "abcdefabcdefabcd",
  };
  const keepGoing = (byModel: boolean) =>
    controlErrand({
      owner,
      conversation: { channel: "simulator", conversationId: "thread" },
      errand,
      action: "keep_going",
      copy: controlPlane.copy.errands,
      key: `${turnKey}:reply:errand-${row.id}`,
      turnKey: byModel ? turnKey : undefined,
      turn: byModel ? turn : undefined,
    });
  return { conversationId, offer, keepGoing };
}

describe("a model's keep going needs their own words (OJ-4)", () => {
  it("restarts nothing on a greeting in a later chat, and asks nothing", async () => {
    const chat = await aChat({
      label: "Cheapest Estonian e-residency setup",
      between: ["remind me to call the dentist at 4", "thanks"],
      now: "hey",
    });
    const done = await chat.keepGoing(true);
    expect(done.done).toBe(false);
    expect(done.line).toContain("did not ask for #7");
    expect(restarted).toHaveLength(0);
    expect(reading.asked).toBe(0);
  }, 30_000);

  it("restarts nothing on 'update it and send it back' about something else", async () => {
    const chat = await aChat({
      label: "Lisbon flats under 1500",
      between: ["make me a sheet of the team's bonuses"],
      now: "Update it and send it back",
    });
    expect((await chat.keepGoing(true)).done).toBe(false);
    expect(restarted).toHaveLength(0);
  }, 30_000);

  it("restarts nothing on a greeting straight after the offer, read as not taking it up", async () => {
    const chat = await aChat({
      label: "Lisbon flats under 1500",
      between: [],
      now: "hey, quick one about tomorrow",
    });
    expect((await chat.keepGoing(true)).done).toBe(false);
    expect(reading.asked).toBe(1);
    expect(restarted).toHaveLength(0);
  }, 30_000);

  it("restarts on their #n, as before", async () => {
    const chat = await aChat({
      label: "Lisbon flats under 1500",
      between: ["what time is it in Porto"],
      now: "ok keep going on #7 please",
    });
    expect((await chat.keepGoing(true)).done).toBe(true);
    expect(restarted).toHaveLength(1);
  }, 30_000);

  it("restarts on a word of its label read as asking for it, in Devanagari too", async () => {
    reading.takesUp = true;
    const chat = await aChat({
      label: "दिल्ली किराया तुलना",
      between: ["कल की मीटिंग कितने बजे है"],
      now: "दिल्ली वाला काम फिर से शुरू करो",
    });
    expect((await chat.keepGoing(true)).done).toBe(true);
    expect(restarted).toHaveLength(1);
  }, 30_000);

  it("restarts nothing where a shared word asks about something else (OX6)", async () => {
    for (const now of [
      "what's the cheapest way to send money to my mum?",
      "help me setup my new printer",
      "सबसे सस्ता फ़ोन कौन सा है?",
    ]) {
      reading.asked = 0;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One chat each.
      const chat = await aChat({
        label: now.startsWith("सबसे")
          ? "सबसे सस्ता LLC सेटअप"
          : "Cheapest US LLC setup",
        between: ["what time is it in Porto"],
        now,
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- One chat each.
      expect((await chat.keepGoing(true)).done).toBe(false);
      // The shared word only led to the question, which said no.
      expect(reading.asked).toBe(1);
    }
    expect(restarted).toHaveLength(0);
  }, 30_000);

  it("restarts on a message straight after its offer that takes it up", async () => {
    reading.takesUp = true;
    const chat = await aChat({
      label: "Lisbon flats under 1500",
      between: [],
      now: "yes, but only the ones with a balcony",
    });
    expect((await chat.keepGoing(true)).done).toBe(true);
    expect(restarted).toHaveLength(1);
  }, 30_000);

  it("leaves a tap or their own typed keep going (no model) as before", async () => {
    const chat = await aChat({
      label: "Lisbon flats under 1500",
      between: ["something else entirely"],
      now: "hey",
    });
    expect((await chat.keepGoing(false)).done).toBe(true);
    expect(restarted).toHaveLength(1);
  }, 30_000);
});

describe("a job's offer to keep going lapses (OJ-4)", () => {
  it("stands until a later message of theirs was answered by a turn of ours", async () => {
    const answered = await aChat({
      label: "Lisbon flats under 1500",
      between: ["what's the weather in Faro"],
      now: "yes",
    });
    expect(
      await restartOfferLapsed({
        conversationId: answered.conversationId,
        offer: answered.offer,
      })
    ).toBe(true);
    const straight = await aChat({
      label: "Lisbon flats under 1500",
      between: [],
      now: "yes",
    });
    expect(
      await restartOfferLapsed({
        conversationId: straight.conversationId,
        offer: straight.offer,
      })
    ).toBe(false);
  }, 30_000);
});

describe("their words naming a job", () => {
  it("reads the #n and a label word, and not a number that is something else", () => {
    const errand = { handle: 6, label: "Cheapest US LLC setup" };
    expect(namesErrand("keep going on #6", errand)).toBe(true);
    expect(namesErrand("the LLC one, carry on", errand)).toBe(true);
    expect(namesErrand("so that thing", errand)).toBe(false);
    expect(namesErrand("the invoice one", errand)).toBe(false);
    expect(namesErrand("#61 please", errand)).toBe(false);
    expect(namesErrand("can you help us with it", errand)).toBe(false);
  });
});
