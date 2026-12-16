/**
 * The third cold check of QCN63 and QCN64: a tap on the question of whom to count, early and late,
 * linked as the door links it (`offerOnMessage`, door.ts `offerOnTapped` and `linkReply`), never by
 * hand; a late tap after the job started; a typed '2' after other messages; two late taps at once;
 * a tap that names another person's question; and a start that throws once. The decision layer and
 * the channel are the boundaries faked; the start, the offers and the job's rows are the real ones.
 * Made-up people; no worker ever starts.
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
import controlPlane from "@config/control-plane";
import { inboundRef, offerStandsMs } from "@core/errands/model";
import { briefOf } from "@core/orchestration/brief";
import type { ButtonRows } from "@core/ports/channel";
import type { DecideRequest } from "@core/ports/llm";
import * as Database from "@db";
import { offers } from "@db/schema/errands";
import { backgroundTasks } from "@db/schema/tasks";
import { linkMessage } from "@db/services/errands";
import { offerOnMessage } from "@db/services/offers";
import {
  claimBurst,
  ensureConversation,
  finishOutboundMessage,
  openConversationTurn,
  provisionChannelIdentity,
  reserveOutboundMessage,
  settleConversationTurn,
  storeInboundMessage,
} from "@db/services/messaging";
import type * as Connectors from "@db/services/connectors";
import type * as Tasks from "@db/services/tasks";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";

const client = new PGlite();
const database = drizzle(client);

interface World {
  /** The decision layer's reading of their ask: a quiet count's chance, and whom it says. */
  asks: number;
  whom: string;
  whomChance: number;
  /** Its reading of a typed answer to the question. */
  choice: string;
  /** Whether their chat draws buttons. */
  taps: boolean;
  /** Their connected accounts, as the connector rows list them, and what they have connected. */
  accounts: { provider: string; status: string; abilities: string[] }[];
  /** The next job's rows fail to be written, once. */
  failCreate: boolean;
  connected: string[];
  /** Every message sent, with its buttons, and every question the decision layer was asked. */
  said: {
    readonly key: string;
    readonly body: string;
    readonly buttons?: ButtonRows;
  }[];
  asked: string[];
}
const world = vi.hoisted((): World => ({
  asks: 0.9,
  whom: "not_said",
  whomChance: 0.9,
  choice: "none",
  taps: true,
  accounts: [],
  connected: [],
  failCreate: false,
  said: [],
  asked: [],
}));

/** Their Gmail, connected and working. */
const gmail = () => [
  { provider: "google", status: "active", abilities: ["mail.read"] },
];

vi.mock("@compose/production", () => ({
  productionComposition: {
    spendFor: (market: string) => controlPlane.markets[market]?.spend,
    get prompts() {
      return seedRegistry;
    },
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    stackFor: () => ({
      llm: {
        // The quiet readings alone are answered; anything else a start asks keeps what was given.
        decide: (request: DecideRequest) => {
          const ids = request.questions.map(({ id }) => id);
          world.asked.push(...ids);
          if (ids.includes("asks_quiet")) {
            return Promise.resolve({
              answers: [
                {
                  id: "asks_quiet",
                  value: world.asks >= 0.5,
                  probability: world.asks,
                },
                {
                  id: "quiet_whom",
                  value: world.whom,
                  probability: world.whomChance,
                },
              ],
              usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            });
          }
          if (ids.includes("quiet_choice")) {
            return Promise.resolve({
              answers: [
                { id: "quiet_choice", value: world.choice, probability: 0.9 },
              ],
              usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            });
          }
          return Promise.reject(new Error("No model here."));
        },
      },
      channel: {
        capabilities: () =>
          Promise.resolve({
            buttons: { callback: world.taps ? "native" : "none" },
          }),
      },
    }),
    meter: { flush: () => Promise.resolve() },
    telemetry: { newTraceId: () => "e".repeat(32) },
  },
}));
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
// Their Gmail is connected, so a count can read something (S10), unless a test says otherwise.
vi.mock("@db/services/connectors", async (importOriginal) => ({
  ...(await importOriginal<typeof Connectors>()),
  connectedProvidersOf: () => Promise.resolve(world.connected),
  listConnectorAccounts: () => Promise.resolve(world.accounts),
}));
// A job's rows are written as they are, unless a test makes the next write throw once.
vi.mock("@db/services/tasks", async (importOriginal) => {
  const real = await importOriginal<typeof Tasks>();
  return {
    ...real,
    createTask: (...args: Parameters<typeof real.createTask>) => {
      if (world.failCreate) {
        world.failCreate = false;
        return Promise.reject(new Error("The job's rows were not written."));
      }
      return real.createTask(...args);
    },
  };
});
// What goes to them is kept as the channel's door keeps it, so the last thing said carries its
// offer, as on a real send.
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: async (input: {
    readonly conversationId: string;
    readonly key: string;
    readonly body: string;
    readonly buttons?: ButtonRows;
  }) => {
    world.said.push({
      key: input.key,
      body: input.body,
      buttons: input.buttons,
    });
    const id = await reserveOutboundMessage(database, {
      conversationId: input.conversationId,
      channel: "simulator",
      idempotencyKey: input.key,
      body: input.body,
    });
    if (id !== undefined) await finishOutboundMessage(database, id, "sent");
    return "landed";
  },
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  auditLater: () => undefined,
  traceMetric: () => undefined,
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  startWorker: () => Promise.resolve(),
  tickSoon: () => undefined,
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
const { startTaskFromTurn } = await import("@agent/lib/orchestration/start");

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
  Object.assign(world, {
    asks: 0.9,
    whom: "not_said",
    whomChance: 0.9,
    choice: "none",
    taps: true,
    accounts: gmail(),
    connected: ["google"],
    failCreate: false,
    said: [],
    asked: [],
  });
});

let count = 0;

/** A person with their own chat, ready for turns. */
async function aPerson() {
  count += 1;
  const externalId = `quiet-${String(count)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
  let turns = 0;
  /**
   * One message of theirs as a turn; `tapped` links it to the offer a button was under, or, with
   * `role` "reply", the offer on the message they swiped to reply to.
   */
  const turnOf = async (
    /** One message of theirs, or a burst of several the turn answers together. */
    said: string | readonly string[],
    tapped?: string,
    /** The model starts the same job a second time in the same turn. */
    twice?: true,
    /** What this turn's offer reader does once it claimed their message, before the model starts. */
    claimed?: (turnKey: string) => Promise<void>,
    /** How their message names `tapped`: a tap on its button, or a reply swiped on it. */
    role: "tap" | "reply" = "tap"
  ) => {
    turns += 1;
    const event = `${externalId}-${String(turns)}`;
    const bodies = [said].flat();
    let stored: { readonly id: bigint } | undefined;
    for (const [at, body] of bodies.entries()) {
      const each = `${event}-${String(at)}`;
      // oxlint-disable-next-line eslint/no-await-in-loop -- A burst arrives in order.
      stored = await storeInboundMessage(database, {
        conversationId,
        channel: "simulator",
        providerEventId: `simulator:${each}`,
        providerMessageId: `message-${each}`,
        body,
      });
      if (tapped !== undefined) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each tap is linked as the door links it.
        await linkMessage(database, {
          conversationId,
          ref: inboundRef("simulator", each),
          offerId: tapped,
          role,
          now: Date.now(),
        });
      }
    }
    if (stored === undefined) throw new Error("No message.");
    const turnKey = `turn-${event}`;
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
        subjectHash: `quiet${String(count).padStart(12, "0")}`,
      }),
      initiator: null,
    };
    const turn = turnAttributes(auth);
    if (!turn) throw new Error("No turn.");
    await claimed?.(turnKey);
    const start = () =>
      startTaskFromTurn(
        { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
        turn,
        {
          kind: "connector",
          label: "who you've gone quiet with",
          firstLine: "Reading who went quiet in the last three months.",
          assignment:
            "Who they have gone quiet with in the last three months, from their own mail.",
        }
      );
    const first = await start();
    const answer = twice === true ? await start() : first;
    // The turn ends as a turn does, so the next message is a turn of its own.
    await settleConversationTurn(database, {
      turnKey,
      conversationId,
      outcome: "answered",
      settledAt: Date.now(),
    });
    return answer;
  };
  const jobs = async () =>
    (
      await database
        .select()
        .from(backgroundTasks)
        .where(eq(backgroundTasks.conversationId, conversationId))
    ).filter(({ id, rootId }) => id === rootId);
  const rowsOfJob = (rootId: string) =>
    database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.rootId, rootId));
  const questions = async () =>
    database
      .select()
      .from(offers)
      .where(eq(offers.conversationId, conversationId));
  /** A message of theirs that starts no job, and our answer to it, as a turn of its own. */
  const chatOnly = async (body: string, reply: string) => {
    turns += 1;
    const event = `${externalId}-${String(turns)}`;
    const stored = await storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: `simulator:${event}`,
      providerMessageId: `message-${event}`,
      body,
    });
    const turnKey = `turn-${event}`;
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
    const id = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: `${turnKey}:reply`,
      turnKey,
      body: reply,
    });
    if (id !== undefined) await finishOutboundMessage(database, id, "sent");
    await settleConversationTurn(database, {
      turnKey,
      conversationId,
      outcome: "answered",
      settledAt: Date.now(),
    });
  };
  /** The offer the door links a tap or a swipe on the question's message to, as door.ts finds it. */
  const doorFinds = async (messageKey: string | null) =>
    (
      await offerOnMessage(database, {
        conversationId,
        messageKey,
        now: Date.now(),
      })
    )?.id;
  return {
    turnOf,
    chatOnly,
    jobs,
    rowsOfJob,
    questions,
    doorFinds,
    conversationId,
  };
}

const ask = "Who have I gone quiet with in the last three months?";
const labels = controlPlane.copy.tasks.quietWhomChoices;
/** A choice's words by its place, which the plane always holds three of. */
function labelAt(at: number) {
  const label = labels[at];
  if (label === undefined) throw new Error(`No choice ${String(at + 1)}.`);
  return label;
}

/** The people each job counts, from its rows' kept briefs. */
function peopleOf(
  rows: readonly { readonly derivedBrief: Parameters<typeof briefOf>[0] }[]
) {
  return rows.map(({ derivedBrief }) => briefOf(derivedBrief)?.people);
}

/** The question as it stands `agoMs` after it was asked: its own fifteen minutes from then. */
async function askedAgo(offerId: string, agoMs: number) {
  await database
    .update(offers)
    .set({
      createdAt: new Date(Date.now() - agoMs),
      expiresAt: new Date(Date.now() - agoMs + 15 * 60_000),
    })
    .where(eq(offers.id, offerId));
}

/** Every time the question was put to them since `world.said` was last cleared. */
const questionsSaid = () =>
  world.said.filter(({ key }) => key.endsWith(":reply:quiet"));

type Person = Awaited<ReturnType<typeof aPerson>>;

/** A tap on the question's button, linked only where the door would link it. */
async function doorTap(person: Person, at: number) {
  const [question] = await person.questions();
  if (!question) throw new Error("no question");
  const linked = await person.doorFinds(question.messageKey);
  return person.turnOf(labelAt(at), linked);
}

/** An answer that is no error line: its note says nothing failed. */
function noErrorLine(answer: { readonly note?: string | undefined }) {
  expect(answer.note ?? "").not.toMatch(
    /went wrong|error|failed|couldn't|can't/iu
  );
}

describe("a tap through the door, early and late (QCN63)", () => {
  it.each([
    ["1 minute", 60_000],
    ["20 minutes", 20 * 60_000],
    ["3 hours", 3 * 60 * 60_000],
  ] as const)(
    "a tap at %s starts one job with its choice, never the question again, never an error line",
    async (_label, ago) => {
      const person = await aPerson();
      await person.turnOf(ask);
      const [question] = await person.questions();
      if (!question) throw new Error("no question");
      await askedAgo(question.id, ago);
      world.said.length = 0;
      // Something else was said since: a tap passes over it.
      await person.chatOnly("and the weather?", "Sunny, 24 degrees.");
      const answer = await doorTap(person, 2);
      expect(answer.started).toBe(true);
      noErrorLine(answer);
      expect(questionsSaid()).toHaveLength(0);
      const jobs = await person.jobs();
      expect(jobs).toHaveLength(1);
      expect(
        new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
      ).toEqual(new Set(["everything"]));
    }
  );

  it("a tap past the time every button of ours stands is read as their words: with whom read from them, one job and never the question again", async () => {
    // Past twelve hours the door links nothing, as for every button of ours; the start reads the
    // button's words on the decision layer, which says whom here.
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    if (!question) throw new Error("no question");
    await askedAgo(question.id, offerStandsMs + 60_000);
    world.said.length = 0;
    world.whom = "anyone";
    const answer = await doorTap(person, 1);
    expect(answer.started).toBe(true);
    noErrorLine(answer);
    expect(await person.jobs()).toHaveLength(1);
    expect(questionsSaid()).toHaveLength(0);
  });

  it("a late tap after the job an early typed answer started starts nothing and says nothing", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    if (!question) throw new Error("no question");
    // Typed straight after, the question still the last thing said: read in code (QCN57).
    expect((await person.turnOf("1")).started).toBe(true);
    await askedAgo(question.id, 20 * 60_000);
    world.said.length = 0;
    const late = await doorTap(person, 0);
    expect(late.started).toBe(false);
    noErrorLine(late);
    expect(world.said).toHaveLength(0);
    expect(await person.jobs()).toHaveLength(1);
    // A different button late is a new ask, read on the decision layer as QCN58 says: it starts
    // that count, never the question again.
    world.whom = "everything";
    const other = await doorTap(person, 2);
    expect(other.started).toBe(true);
    noErrorLine(other);
    expect(questionsSaid()).toHaveLength(0);
  });

  it("a tap past the time every button of ours stands, on a question whose job started, starts nothing and never puts the question again", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    if (!question) throw new Error("no question");
    expect((await doorTap(person, 1)).started).toBe(true);
    await askedAgo(question.id, offerStandsMs + 60_000);
    world.said.length = 0;
    const late = await doorTap(person, 1);
    expect(late.started).toBe(false);
    noErrorLine(late);
    expect(world.said).toHaveLength(0);
    expect(await person.jobs()).toHaveLength(1);
  });

  it("a typed '2' twenty minutes on, after other messages, is never read in code as the question's answer (QCN57)", async () => {
    world.taps = false;
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    if (!question) throw new Error("no question");
    await askedAgo(question.id, 20 * 60_000);
    await person.chatOnly("and the weather?", "Sunny, 24 degrees.");
    world.said.length = 0;
    const answer = await person.turnOf("2");
    expect(answer.started).toBe(false);
    expect(await person.jobs()).toHaveLength(0);
    const [row] = await person.questions();
    expect(row?.slots.chose).toBeUndefined();
    expect(row?.slots.taken_by).toBeUndefined();
  });

  it("two late taps at once, as two server processes would take them, start one job", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    if (!question) throw new Error("no question");
    await askedAgo(question.id, 20 * 60_000);
    world.said.length = 0;
    const linked = await person.doorFinds(question.messageKey);
    // Each turn holds its own message, and the two starts run at once, as two processes' would.
    const gates: (() => void)[] = [];
    const claimedFirst = new Promise<void>((resolve) => {
      gates.push(resolve);
    });
    const here = new Promise<void>((resolve) => {
      gates.push(resolve);
    });
    const first = person.turnOf(labelAt(1), linked, undefined, async () => {
      gates[0]?.();
      await here;
    });
    await claimedFirst;
    const second = person.turnOf(labelAt(1), linked, undefined, () => {
      gates[1]?.();
      return Promise.resolve();
    });
    const answers = await Promise.all([first, second]);
    expect(answers.filter(({ started }) => started)).toHaveLength(1);
    for (const answer of answers) noErrorLine(answer);
    expect(questionsSaid()).toHaveLength(0);
    expect(await person.jobs()).toHaveLength(1);
  });

  it("a tap naming another person's question starts nothing here and leaves theirs unclaimed", async () => {
    const owner = await aPerson();
    await owner.turnOf(ask);
    const [theirs] = await owner.questions();
    if (!theirs) throw new Error("no question");
    const other = await aPerson();
    // The door finds nothing for their message in this chat.
    expect(await other.doorFinds(theirs.messageKey)).toBeUndefined();
    // Even a link written by hand to their question in this chat claims nothing of theirs.
    world.asks = 0.1;
    await other.turnOf(labelAt(2), theirs.id);
    const [row] = await owner.questions();
    expect(row?.state).toBe("open");
    expect(row?.slots.chose).toBeUndefined();
    expect(row?.slots.taken_by).toBeUndefined();
    const jobs = await other.jobs();
    const counted = await Promise.all(
      jobs.map(async (job) => peopleOf(await other.rowsOfJob(job.id)))
    );
    expect(counted.flat()).not.toContain("everything");
    // Their own tap still starts their count.
    world.asks = 0.9;
    expect((await doorTap(owner, 2)).started).toBe(true);
    expect(await owner.jobs()).toHaveLength(1);
  });

  it("a late tap whose start throws once leaves the question free, and the same tap again starts it", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    if (!question) throw new Error("no question");
    await askedAgo(question.id, 20 * 60_000);
    world.failCreate = true;
    await expect(doorTap(person, 1)).rejects.toThrow(
      "The job's rows were not written."
    );
    expect(await person.jobs()).toHaveLength(0);
    const [held] = await person.questions();
    expect(held?.state).toBe("open");
    expect(held?.slots.chose).toBeUndefined();
    world.said.length = 0;
    const again = await doorTap(person, 1);
    expect(again.started).toBe(true);
    expect(questionsSaid()).toHaveLength(0);
    const jobs = await person.jobs();
    expect(jobs).toHaveLength(1);
    expect(
      new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
    ).toEqual(new Set(["anyone"]));
  });
});
