/**
 * Before a count of who they have gone quiet with, one question: whom to include (decisions QCN50
 * to QCN53; the founder's test of 2026-12-04 listed cold recruiter and course-seller mail beside
 * real people). On real SQL: a bare quiet ask puts the question and starts nothing; their choice,
 * by a tap, a number, a choice's own words or a typed answer, starts ONE job whose rows keep the
 * scope as data; an ask whose words say whom starts at once; a count joined to their calendar asks
 * nothing; and the question is never put twice in a row for one ask. The decision layer and the
 * channel are the boundaries faked; the start, the offers and the job's rows are the real ones.
 * Made-up people; no worker ever starts.
 */
import { seedPrompts, seedRegistry } from "@tests/helpers/prompts";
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
import { readOfferKey } from "@core/living/keys";
import type { ButtonRows, ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { DecideRequest } from "@core/ports/llm";
import * as Database from "@db";
import { offers } from "@db/schema/errands";
import { backgroundTasks } from "@db/schema/tasks";
import { linkMessage } from "@db/services/errands";
import { takeOffer } from "@db/services/offers";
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
        // As the port gate answers where a market stands at internal or beta: a call that names
        // no subject is refused, so the question would go as numbered words to a chat that taps
        // (the v0.33.29 gate's e2e-work, 'The question's buttons: []').
        capabilities: (_conversation: ConversationRef, ctl: Ctl) =>
          ctl.correlationHash === undefined || ctl.correlationHash === ""
            ? Promise.reject(new Error("Denied: no subject named."))
            : Promise.resolve({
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
  return { turnOf, chatOnly, jobs, rowsOfJob, questions };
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

describe("the question before a count of who went quiet (QCN50)", () => {
  it("is asked for a bare quiet ask, with three choices as buttons, and nothing starts", async () => {
    const person = await aPerson();
    const answer = await person.turnOf(ask);
    expect(answer).toMatchObject({ started: false, asked: true });
    expect(await person.jobs()).toHaveLength(0);
    const [said] = world.said;
    expect(said?.body).toBe(controlPlane.copy.tasks.quietWhom);
    expect(
      (said?.buttons ?? []).flat().map((button) => ({
        label: button.label,
        pick: readOfferKey(button.value),
      }))
    ).toEqual(labels.map((label, at) => ({ label, pick: at + 1 })));
    const [question] = await person.questions();
    expect(question?.slots).toMatchObject({
      scope: "quiet",
      kind: "connector",
      label: "who you've gone quiet with",
    });
  });

  it("says its choices as numbered words where the chat draws no buttons", async () => {
    world.taps = false;
    const person = await aPerson();
    await person.turnOf(ask);
    const [said] = world.said;
    expect(said?.buttons).toBeUndefined();
    expect(said?.body).toBe(
      [
        controlPlane.copy.tasks.quietWhom,
        ...labels.map((label, at) => `${String(at + 1)}. ${label}`),
        controlPlane.copy.tasks.quietWhomReply,
      ].join("\n")
    );
  });

  it("is not asked where their words say whom: the job starts at once with that scope", async () => {
    world.whom = "everything";
    const person = await aPerson();
    const answer = await person.turnOf(
      "who have I gone quiet with, newsletters included?"
    );
    expect(answer.started).toBe(true);
    expect(world.said.some(({ key }) => key.endsWith(":reply:quiet"))).toBe(
      false
    );
    const [job] = await person.jobs();
    expect(peopleOf(await person.rowsOfJob(job?.id ?? ""))).toEqual(
      expect.arrayContaining(["everything"])
    );
  });

  it("is asked where the reading of whom their words say is unsure", async () => {
    world.whom = "everything";
    world.whomChance = 0.55;
    const person = await aPerson();
    const answer = await person.turnOf(ask);
    // Unsure means ask.
    expect(answer).toMatchObject({ started: false, asked: true });
  });

  it("is not asked for a count joined to their calendar, which is about people by construction", async () => {
    world.asks = 0.1;
    const person = await aPerson();
    const answer = await person.turnOf(
      "who did I meet and never follow up with?"
    );
    expect(answer.started).toBe(true);
    expect(world.said.some(({ key }) => key.endsWith(":reply:quiet"))).toBe(
      false
    );
    const [job] = await person.jobs();
    expect(
      peopleOf(await person.rowsOfJob(job?.id ?? "")).every(
        (people) => people === undefined
      )
    ).toBe(true);
  });
});

describe("their choice starts ONE job with the scope as data (QCN51)", () => {
  it.each([
    ["a tap on the first", 0, "in_touch"],
    ["a tap on the second", 1, "anyone"],
    ["a tap on the third", 2, "everything"],
  ] as const)("%s", async (_label, at, scope) => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    const answer = await person.turnOf(labelAt(at), question?.id);
    expect(answer.started).toBe(true);
    const jobs = await person.jobs();
    expect(jobs).toHaveLength(1);
    const rows = await person.rowsOfJob(jobs[0]?.id ?? "");
    // Every row of the job keeps it, so a worker re-run after a restart reads the same.
    expect(new Set(peopleOf(rows))).toEqual(new Set([scope]));
    expect((await person.questions())[0]?.state).toBe("taken");
    // One question, never a second.
    expect(
      world.said.filter(({ key }) => key.endsWith(":reply:quiet"))
    ).toHaveLength(1);
  });

  it.each([
    ["1", "in_touch"],
    ["the second one", "anyone"],
    ["3", "everything"],
    ["just people", "in_touch"],
    ["everyone", "anyone"],
    ["everything", "everything"],
  ] as const)("typed %j, read in code", async (words, scope) => {
    world.taps = false;
    const person = await aPerson();
    await person.turnOf(ask);
    const answer = await person.turnOf(words);
    expect(answer.started).toBe(true);
    const jobs = await person.jobs();
    expect(jobs).toHaveLength(1);
    expect(
      new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
    ).toEqual(new Set([scope]));
    expect(world.asked).not.toContain("quiet_choice");
  });

  it.each(["2", "everything", "the first"])(
    "typed %j after something else we said, with nothing taking it up: never read in code as an answer to the question, never a scope (QCN57)",
    async (words) => {
      world.taps = false;
      const person = await aPerson();
      await person.turnOf(ask);
      await person.chatOnly(
        "actually what's the weather",
        "Sunny, 24 degrees. Want 1. hourly or 2. the week?"
      );
      // What the decision layer reads of a bare "2" as an ask: no count of who went quiet. Before
      // QCN57 the start read it in code as the question's answer before asking anything.
      world.asks = 0.1;
      await person.turnOf(words);
      const jobs = await person.jobs();
      expect(
        (
          await Promise.all(
            jobs.map(async ({ id }) => peopleOf(await person.rowsOfJob(id)))
          )
        )
          .flat()
          .every((people) => people === undefined)
      ).toBe(true);
      expect((await person.questions())[0]?.state).toBe("open");
      expect(world.asked).not.toContain("quiet_choice");
    }
  );

  it.each([
    ["2", "anyone"],
    ["everything", "everything"],
    ["the first", "in_touch"],
  ] as const)(
    "typed %j after something else we said, once the decision layer read it as taking the question up and the offer's reader took it for this turn: that choice, never the question again",
    async (words, scope) => {
      world.taps = false;
      const person = await aPerson();
      await person.turnOf(ask);
      await person.chatOnly(
        "actually what's the weather",
        "Sunny, 24 degrees."
      );
      // `replyToOffer` asked the decision layer, which read a take-up, and `runOffer` took the tool
      // offer for this turn before the model called `start_task` (QCN57, QCN58).
      const [question] = await person.questions();
      world.said.length = 0;
      const answer = await person.turnOf(
        words,
        undefined,
        undefined,
        async (turnKey) => {
          await takeOffer(database, {
            offerId: question?.id ?? "",
            now: Date.now(),
            takenBy: turnKey,
          });
        }
      );
      expect(answer.started).toBe(true);
      expect(
        world.said.filter(({ key }) => key.endsWith(":reply:quiet"))
      ).toHaveLength(0);
      const jobs = await person.jobs();
      expect(jobs).toHaveLength(1);
      expect(
        new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
      ).toEqual(new Set([scope]));
      expect((await person.questions())[0]?.slots).toMatchObject({
        chose: scope,
      });
    }
  );

  it("a bare yes to the question takes its first choice, in code, as a yes to any offer of ours does", async () => {
    world.taps = false;
    // Were the decision layer asked, it would pick another: the yes is read in code alone.
    world.choice = "everything";
    const person = await aPerson();
    await person.turnOf(ask);
    const answer = await person.turnOf("yes");
    expect(answer.started).toBe(true);
    expect(world.asked).not.toContain("quiet_choice");
    const jobs = await person.jobs();
    expect(jobs).toHaveLength(1);
    expect(
      new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
    ).toEqual(new Set(["in_touch"]));
  });

  it("typed in their own words, read by the decision layer", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    world.choice = "in_touch";
    const answer = await person.turnOf("only the ones I actually talk to");
    expect(answer.started).toBe(true);
    expect(world.asked).toContain("quiet_choice");
    const jobs = await person.jobs();
    expect(jobs).toHaveLength(1);
    expect(
      new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
    ).toEqual(new Set(["in_touch"]));
  });
});

describe("never a loop (QCN53)", () => {
  it("starts nothing on a second start in the turn that put the question, and asks once", async () => {
    const person = await aPerson();
    const answer = await person.turnOf(ask, undefined, true);
    expect(answer).toMatchObject({ started: false, asked: true });
    expect(await person.jobs()).toHaveLength(0);
    expect(
      world.said.filter(({ key }) => key.endsWith(":reply:quiet"))
    ).toHaveLength(1);
  });

  it("never asks twice in a row for one ask: the same ask again counts the first choice", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const answer = await person.turnOf(ask);
    expect(answer.started).toBe(true);
    expect(
      world.said.filter(({ key }) => key.endsWith(":reply:quiet"))
    ).toHaveLength(1);
    const jobs = await person.jobs();
    expect(jobs).toHaveLength(1);
    expect(
      new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
    ).toEqual(new Set(["in_touch"]));
  });

  it("asks again for a new ask after they chose, where its words leave it open", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    await person.turnOf(labelAt(1), question?.id);
    world.said.length = 0;
    const again = await person.turnOf("and who haven't replied to me?");
    expect(again).toMatchObject({ started: false, asked: true });
    expect(
      world.said.filter(({ key }) => key.endsWith(":reply:quiet"))
    ).toHaveLength(1);
  });
});

describe("one answer, one job (QCN58)", () => {
  it("a second tap on the same choice, in a turn of its own, starts nothing and says nothing new", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    const first = await person.turnOf(labelAt(0), question?.id);
    expect(first.started).toBe(true);
    world.said.length = 0;
    // The model calls `start_task` again on the second tap: its turn did not win the question.
    const second = await person.turnOf(labelAt(0), question?.id);
    expect(second).toMatchObject({ started: false, asked: true });
    expect(second.note).toBe(seedPrompts.text("note/records.quiet-again").text);
    expect(await person.jobs()).toHaveLength(1);
    expect(world.said).toHaveLength(0);
  });

  it("a second tap whose turn's offer reader took the question first starts nothing either: the claim is the gate, not the take", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    await person.turnOf(labelAt(1), question?.id);
    // Its reader's take loses (the question is taken already); the model starts the job anyway.
    const second = await person.turnOf(
      labelAt(1),
      question?.id,
      undefined,
      async (turnKey) => {
        expect(
          await takeOffer(database, {
            offerId: question?.id ?? "",
            now: Date.now(),
            takenBy: turnKey,
          })
        ).toBeUndefined();
      }
    );
    expect(second.started).toBe(false);
    expect(await person.jobs()).toHaveLength(1);
  });

  it("two taps in one burst, and the model starting twice in that turn, start one job", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    const answer = await person.turnOf(
      [labelAt(2), labelAt(2)],
      question?.id,
      true
    );
    expect(answer.started).toBe(true);
    const jobs = await person.jobs();
    expect(jobs).toHaveLength(1);
    expect(
      new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
    ).toEqual(new Set(["everything"]));
  });

  it("two turns' taps whose readers raced, each with the question taken by the first, start one job between them", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    let firstTurn = "";
    // The first tap's reader takes it; the second tap's turn reaches the start first.
    const second = await person.turnOf(
      labelAt(0),
      question?.id,
      undefined,
      async (turnKey) => {
        firstTurn = `${turnKey}-other`;
        await takeOffer(database, {
          offerId: question?.id ?? "",
          now: Date.now(),
          takenBy: firstTurn,
        });
      }
    );
    expect(second.started).toBe(true);
    // The first tap's turn now starts: the choice already has its job.
    const first = await person.turnOf(labelAt(0), question?.id);
    expect(first.started).toBe(false);
    expect(await person.jobs()).toHaveLength(1);
  });

  it.each(["1", "just people"])(
    "the same choice %j typed again after something else we said starts nothing: one ask, one job",
    async (words) => {
      world.taps = false;
      const person = await aPerson();
      await person.turnOf(ask);
      await person.turnOf("1");
      expect(await person.jobs()).toHaveLength(1);
      await person.chatOnly("thanks, and the weather?", "Sunny, 24 degrees.");
      world.said.length = 0;
      const again = await person.turnOf(words);
      // Nothing new: no second job, and never the question put again (a loop, QCN53).
      expect(again).toMatchObject({
        started: false,
        asked: true,
        note: seedPrompts.text("note/records.quiet-again").text,
      });
      expect(world.said).toHaveLength(0);
      expect(await person.jobs()).toHaveLength(1);
    }
  );

  it("the same choice typed again straight after, with the question still the last thing said, starts nothing", async () => {
    world.taps = false;
    const person = await aPerson();
    await person.turnOf(ask);
    await person.turnOf("2");
    world.said.length = 0;
    const again = await person.turnOf("2");
    expect(again).toMatchObject({
      started: false,
      asked: true,
      note: seedPrompts.text("note/records.quiet-again").text,
    });
    expect(world.said).toHaveLength(0);
    expect(await person.jobs()).toHaveLength(1);
  });

  it("a new ask after the job started is never read against the question's choices and silenced, whatever the decision layer would make of it", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    await person.turnOf(labelAt(1), question?.id);
    // Were it asked, the decision layer would read the new ask as the choice already made. Sent as
    // a reply swiped on the question, so the question is the one their message names.
    world.choice = "anyone";
    world.said.length = 0;
    const again = await person.turnOf(
      "and who haven't replied to me?",
      question?.id
    );
    expect(again).toMatchObject({
      started: false,
      asked: true,
      note: seedPrompts.text("note/records.quiet-asked").text,
    });
    expect(world.asked).not.toContain("quiet_choice");
    expect(
      world.said.filter(({ key }) => key.endsWith(":reply:quiet"))
    ).toHaveLength(1);
  });

  it("another choice after the first one's job started is a new ask, never silence", async () => {
    world.taps = false;
    const person = await aPerson();
    await person.turnOf(ask);
    await person.turnOf("1");
    world.whom = "everything";
    const other = await person.turnOf("everything");
    expect(other.started).toBe(true);
    const jobs = await person.jobs();
    expect(jobs).toHaveLength(2);
  });
});

describe("how long the question stands (QCN59)", () => {
  it("minutes, not twelve hours", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    const stands =
      (question?.expiresAt.getTime() ?? 0) -
      (question?.createdAt.getTime() ?? 0);
    expect(stands).toBeGreaterThan(5 * 60_000);
    expect(stands).toBeLessThanOrEqual(15 * 60_000);
  });

  it("is asked again for the same ask once it has run out", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    await database
      .update(offers)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(offers.id, question?.id ?? ""));
    world.said.length = 0;
    const again = await person.turnOf(ask);
    expect(again).toMatchObject({ started: false, asked: true });
    expect(
      world.said.filter(({ key }) => key.endsWith(":reply:quiet"))
    ).toHaveLength(1);
    expect(await person.jobs()).toHaveLength(0);
  });
});

describe("a tap is not a typed reply (QCN63)", () => {
  /** The question as it stands `agoMs` after it was asked, its own minutes run out. */
  const askedAgo = async (offerId: string, agoMs: number) => {
    await database
      .update(offers)
      .set({
        createdAt: new Date(Date.now() - agoMs),
        expiresAt: new Date(Date.now() - agoMs + 15 * 60_000),
      })
      .where(eq(offers.id, offerId));
  };

  it.each([
    ["a tap", "tap", 1, "anyone"],
    ["a tap", "tap", 2, "everything"],
    ["a swiped reply", "reply", 0, "in_touch"],
  ] as const)(
    "%s on the question twenty minutes on starts its count, once, with that choice, and never the question again",
    async (_label, role, at, scope) => {
      const person = await aPerson();
      await person.turnOf(ask);
      const [question] = await person.questions();
      if (!question) throw new Error("no question");
      await askedAgo(question.id, 20 * 60_000);
      world.said.length = 0;
      const words = role === "tap" ? labelAt(at) : String(at + 1);
      const answer = await person.turnOf(
        words,
        question.id,
        undefined,
        undefined,
        role
      );
      expect(answer.started).toBe(true);
      const jobs = await person.jobs();
      expect(jobs).toHaveLength(1);
      expect(
        new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
      ).toEqual(new Set([scope]));
      expect(world.said).toHaveLength(0);
      const [row] = await person.questions();
      expect(row?.state).toBe("taken");
      expect(row?.slots).toMatchObject({ chose: scope });
      // The same tap again starts nothing and says nothing new.
      const again = await person.turnOf(
        words,
        question.id,
        undefined,
        undefined,
        role
      );
      expect(again).toMatchObject({
        started: false,
        asked: true,
        note: seedPrompts.text("note/records.quiet-again").text,
      });
      expect(world.said).toHaveLength(0);
      expect(await person.jobs()).toHaveLength(1);
    }
  );

  it("a late tap on a question whose job already started starts nothing", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    if (!question) throw new Error("no question");
    expect((await person.turnOf(labelAt(0), question.id)).started).toBe(true);
    await askedAgo(question.id, 20 * 60_000);
    world.said.length = 0;
    const late = await person.turnOf(labelAt(0), question.id);
    expect(late).toMatchObject({ started: false, asked: true });
    expect(world.said).toHaveLength(0);
    expect(await person.jobs()).toHaveLength(1);
  });

  it("a typed '2' twenty minutes on, the question still the last thing said, is never its answer: the ask gets the question again", async () => {
    world.taps = false;
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    if (!question) throw new Error("no question");
    await askedAgo(question.id, 20 * 60_000);
    world.said.length = 0;
    const answer = await person.turnOf("2");
    expect(answer).toMatchObject({ started: false, asked: true });
    expect(await person.jobs()).toHaveLength(0);
    expect(
      world.said.filter(({ key }) => key.endsWith(":reply:quiet"))
    ).toHaveLength(1);
  });

  it("a tap past the time every button of ours stands names nothing: the ask gets the question again", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    if (!question) throw new Error("no question");
    await askedAgo(question.id, offerStandsMs + 60_000);
    world.said.length = 0;
    const answer = await person.turnOf(labelAt(1), question.id);
    expect(answer).toMatchObject({ started: false, asked: true });
    expect(await person.jobs()).toHaveLength(0);
  });
});

describe("a claim is released when its start fails (QCN64)", () => {
  it("a start that throws between the claim and the job leaves the question unclaimed, so the same choice again starts it", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    if (!question) throw new Error("no question");
    world.failCreate = true;
    await expect(person.turnOf(labelAt(1), question.id)).rejects.toThrow(
      "The job's rows were not written."
    );
    expect(await person.jobs()).toHaveLength(0);
    const [held] = await person.questions();
    expect(held?.state).toBe("open");
    expect(held?.slots.chose).toBeUndefined();
    expect(held?.slots.taken_by).toBeUndefined();
    const again = await person.turnOf(labelAt(1), question.id);
    expect(again.started).toBe(true);
    const jobs = await person.jobs();
    expect(jobs).toHaveLength(1);
    expect(
      new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
    ).toEqual(new Set(["anyone"]));
  });
});

describe("asked only where their mail can be counted (QCN60)", () => {
  it("with only a CRM connected through the app layer, nothing is asked and the connect step comes first", async () => {
    world.accounts = [];
    world.connected = ["hubspot"];
    const person = await aPerson();
    const answer = await person.turnOf(ask);
    expect(answer.started).toBe(false);
    expect("asked" in answer && answer.asked === true).toBe(false);
    expect(answer.note).toBe(
      seedPrompts.text("note/records.quiet-no-mail").text
    );
    expect(world.said).toHaveLength(0);
    expect(await person.questions()).toHaveLength(0);
    expect(await person.jobs()).toHaveLength(0);
  });

  it("with only a mailbox whose sign-in lapsed, nothing is asked and the count starts as before, to say sign in again", async () => {
    world.accounts = [
      { provider: "google", status: "reconnect", abilities: ["mail.read"] },
    ];
    const person = await aPerson();
    const answer = await person.turnOf(ask);
    expect(answer.started).toBe(true);
    expect(await person.questions()).toHaveLength(0);
  });
});

/** Read inside each test, so a plane without it fails that test alone. */
const hinglishOf = () => controlPlane.copy.tasks.quietWhomIn.hinglish;

describe("in the language their ask was in (QCN61)", () => {
  it("asks in Hinglish, with Hinglish buttons, and a Hinglish tap starts its choice", async () => {
    const hinglish = hinglishOf();
    if (hinglish === undefined) throw new Error("No Hinglish question.");
    const person = await aPerson();
    await person.turnOf(
      "mujhe batao kaun chup ho gaya hai pichle teen mahine mein"
    );
    const [said] = world.said;
    expect(said?.body).toBe(hinglish.question);
    expect((said?.buttons ?? []).flat().map(({ label }) => label)).toEqual([
      ...hinglish.choices,
    ]);
    const [question] = await person.questions();
    const [, , third = ""] = hinglish.choices;
    const answer = await person.turnOf(third, question?.id);
    expect(answer.started).toBe(true);
    expect(world.asked).not.toContain("quiet_choice");
    const jobs = await person.jobs();
    expect(
      new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
    ).toEqual(new Set(["everything"]));
  });

  it("asks in Hindi where their ask was in Devanagari, every button short enough", async () => {
    const hindi = controlPlane.copy.tasks.quietWhomIn.Devanagari;
    const hinglish = hinglishOf();
    if (hindi === undefined) throw new Error("No Hindi question.");
    world.taps = false;
    const person = await aPerson();
    await person.turnOf("पिछले तीन महीनों में मैं किससे चुप हो गया?");
    const [said] = world.said;
    expect(said?.body).toBe(
      [
        hindi.question,
        ...hindi.choices.map((label, at) => `${String(at + 1)}. ${label}`),
        hindi.reply,
      ].join("\n")
    );
    for (const label of [...hindi.choices, ...(hinglish?.choices ?? [])]) {
      expect(label.length).toBeLessThanOrEqual(32);
    }
    const [first = ""] = hindi.choices;
    const answer = await person.turnOf(first);
    expect(answer.started).toBe(true);
    const jobs = await person.jobs();
    expect(
      new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
    ).toEqual(new Set(["in_touch"]));
  });
});
