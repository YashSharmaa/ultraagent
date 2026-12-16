/**
 * Before a count of who they have gone quiet with, one question: whom to include (decisions QCN50
 * to QCN53; the founder's test of 2026-12-04 listed cold recruiter and course-seller mail beside
 * real people). On real SQL: a bare quiet ask puts the question and starts nothing; their choice,
 * by a tap, a number, a choice's own words or a typed answer, starts ONE job whose rows keep the
 * scope as data; an ask whose words say whom starts at once; a count joined to their calendar asks
 * nothing; and the question is never put twice in a row for one ask. The decision layer and the
 * channel are the boundaries faked; the start, the offers and the job's rows are the real ones.
 * Made-up people; no worker ever starts. The second cold check of QCN57 to QCN61: a person's
 * paths through the question, as they would use it.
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
import { inboundRef } from "@core/errands/model";
import { briefOf } from "@core/orchestration/brief";
import type { ButtonRows } from "@core/ports/channel";
import type { DecideRequest } from "@core/ports/llm";
import * as Database from "@db";
import { offers } from "@db/schema/errands";
import { backgroundTasks } from "@db/schema/tasks";
import { linkMessage } from "@db/services/errands";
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
import type * as Offers from "@db/services/offers";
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
  said: [],
  asked: [],
}));

/**
 * A start's read of the question it answers and its claim of it, each held at a turn's step until
 * the test lets it go (QCN66), so two turns' reads and claims meet in an order the test names,
 * never by sleeping. `read` is before `quietOfferAnswered`, `claim` before `quietOfferChosen` and
 * `claimed` after it returned.
 */
type Step = "read" | "claim" | "claimed";
const holds = vi.hoisted(() => {
  const at = new Map<
    string,
    {
      readonly reached: PromiseWithResolvers<undefined>;
      readonly go: PromiseWithResolvers<undefined>;
    }
  >();
  return {
    at,
    /** Where a hold is set for this turn's step, says it got there and waits to be let go. */
    async gate(step: string, turnKey: string) {
      const hold = at.get(`${step}:${turnKey}`);
      if (hold === undefined) return;
      hold.reached.resolve(undefined);
      await hold.go.promise;
    },
  };
});

/** A hold on one turn's step: when it got there, and letting it go. */
function holdAt(step: Step, turnKey: string) {
  const reached = Promise.withResolvers<undefined>();
  const go = Promise.withResolvers<undefined>();
  holds.at.set(`${step}:${turnKey}`, { reached, go });
  return {
    reached: reached.promise,
    release: () => {
      go.resolve(undefined);
    },
  };
}

vi.mock("@db/services/offers", async (importOriginal) => {
  const real = await importOriginal<typeof Offers>();
  return {
    ...real,
    quietOfferAnswered: async (
      ...args: Parameters<typeof real.quietOfferAnswered>
    ) => {
      await holds.gate("read", args[1].turnKey);
      return real.quietOfferAnswered(...args);
    },
    quietOfferChosen: async (
      ...args: Parameters<typeof real.quietOfferChosen>
    ) => {
      await holds.gate("claim", args[1].turnKey);
      const won = await real.quietOfferChosen(...args);
      await holds.gate("claimed", args[1].turnKey);
      return won;
    },
  };
});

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
    said: [],
    asked: [],
  });
  holds.at.clear();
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
  /** One message of theirs as a turn; `tapped` links it to the offer a button was under. */
  const turnOf = async (
    /** One message of theirs, or a burst of several the turn answers together. */
    said: string | readonly string[],
    tapped?: string,
    /** The model starts the same job a second time in the same turn. */
    twice?: true,
    /** What this turn's offer reader does once it claimed their message, before the model starts. */
    claimed?: (turnKey: string) => Promise<void>,
    job?: { label: string; firstLine: string; assignment: string }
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
          role: "tap",
          now: Date.now(),
        });
      }
    }
    if (stored === undefined) throw new Error("No message.");
    const turnKey = `turn-${event}`;
    const burst = await claimBurst(database, {
      conversationId,
      throughId: stored.id,
      claimKey: turnKey,
    });
    // A turn whose messages a newer message's claim took never runs: the door folds it into that
    // one (`claimed_elsewhere`, agent/lib/messaging/inbound.ts), and that turn answers them. Run
    // here, it read no words and no tap of its own and put the question (QCN66), so a test whose
    // turns would fold is told so, never run as no person's turn could be.
    if (burst.length === 0) {
      throw new Error(
        `${turnKey} claimed none of its messages: the door folds it into the newer turn.`
      );
    }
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
          ...(job ?? {
            label: "who you've gone quiet with",
            firstLine: "Reading who went quiet in the last three months.",
            assignment:
              "Who they have gone quiet with in the last three months, from their own mail.",
          }),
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

/** Another job on their connected apps, with nothing to do with who went quiet. */
const calendarJob = {
  label: "your week's calendar",
  firstLine: "Reading your calendar for next week.",
  assignment: "What is on their calendar next week, from their own calendar.",
};

describe("second cold check: as a person uses it", () => {
  it("(a) one tap: one job, the chosen scope, one question and no second message", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    world.said.length = 0;
    const answer = await person.turnOf(labelAt(2), question?.id);
    expect(answer.started).toBe(true);
    const jobs = await person.jobs();
    expect(jobs).toHaveLength(1);
    expect(
      new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
    ).toEqual(new Set(["everything"]));
    // The start itself sends nothing more: the turn's own reply is the one reply.
    expect(world.said).toHaveLength(0);
  });

  it("(b) tap twice, a minute later, and after the job finished: one job, never a second question", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    await person.turnOf(labelAt(0), question?.id);
    world.said.length = 0;
    // Twice fast, as two turns whose readers each found it taken: the second tap lands once the
    // first's turn has claimed its own (a tap inside its burst window folds into it, as in the
    // case below), and both starts run at once (QCN66).
    const firstClaimed = Promise.withResolvers<undefined>();
    const xTurn = person.turnOf(labelAt(0), question?.id, undefined, () => {
      firstClaimed.resolve(undefined);
      return Promise.resolve();
    });
    await firstClaimed.promise;
    const [x, y] = await Promise.all([
      xTurn,
      person.turnOf(labelAt(0), question?.id),
    ]);
    expect(x.started).toBe(false);
    expect(y.started).toBe(false);
    const [job] = await person.jobs();
    await database
      .update(backgroundTasks)
      .set({ status: "done" })
      .where(eq(backgroundTasks.rootId, job?.id ?? ""));
    // After it finished, and past the question's time.
    await database
      .update(offers)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(offers.id, question?.id ?? ""));
    const late = await person.turnOf(labelAt(0), question?.id);
    expect(late).toMatchObject({ started: false, asked: true });
    expect(await person.jobs()).toHaveLength(1);
    expect(world.said).toHaveLength(0);
    // Five turns on one database: more than the default 5 seconds under a whole run.
  }, 20_000);

  it("(b) two taps inside one burst window, folded into one turn as the door folds them: one job, never a second question (QCN66)", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    world.said.length = 0;
    // The first two taps arrive together: one turn answers both, and starts the one job.
    const first = await person.turnOf([labelAt(0), labelAt(0)], question?.id);
    expect(first.started).toBe(true);
    // Two more of the same, folded again: nothing starts and nothing is said.
    const again = await person.turnOf([labelAt(0), labelAt(0)], question?.id);
    expect(again).toMatchObject({ started: false, asked: true });
    expect(await person.jobs()).toHaveLength(1);
    expect(world.said).toHaveLength(0);
  }, 20_000);

  /**
   * Two first taps of the same choice whose turns run at once (QCN66): the second turn's read of
   * the question is made to happen before the first's read, between its read and its claim, after
   * its claim and before its job is made, and after its whole turn. Whatever the second read, its
   * start is decided by its own claim and one read after losing it: one job, on the choice tapped,
   * one start, and nothing said by either.
   */
  it.each<{
    readonly when: string;
    /** Where the first turn waits while the second reads. */
    readonly first?: Step;
    /** Where the second waits, once it has read, until the first has gone on. */
    readonly second?: Step;
  }>([
    { when: "before the first's read", first: "read", second: "claim" },
    {
      when: "between the first's read and its claim",
      first: "claim",
      second: "claim",
    },
    { when: "after the first's claim, before its job", first: "claimed" },
    { when: "after the first's whole turn" },
  ])(
    "two first taps at once, the second read $when: one job, nothing said",
    async ({ first, second }) => {
      const person = await aPerson();
      await person.turnOf(ask);
      const [question] = await person.questions();
      world.said.length = 0;
      const tap = (hold?: Step) => {
        const ready = Promise.withResolvers<
          ReturnType<typeof holdAt> | undefined
        >();
        const turn = person.turnOf(
          labelAt(0),
          question?.id,
          undefined,
          (turnKey) => {
            ready.resolve(
              hold === undefined ? undefined : holdAt(hold, turnKey)
            );
            return Promise.resolve();
          }
        );
        return { turn, ready: ready.promise };
      };
      const a = tap(first);
      const aHold = await a.ready;
      if (aHold === undefined) {
        // Nothing held: the second tap comes once the first's turn is over.
        await a.turn;
      } else {
        await aHold.reached;
      }
      const b = tap(second);
      const bHold = await b.ready;
      // The second has read the question; where it is held, it waits at its claim.
      if (bHold !== undefined) await bHold.reached;
      const finished =
        bHold === undefined && aHold !== undefined ? await b.turn : undefined;
      aHold?.release();
      const one = await a.turn;
      bHold?.release();
      const two = finished ?? (await b.turn);
      expect(one.started).toBe(true);
      expect(two).toMatchObject({ started: false, asked: true });
      const jobs = await person.jobs();
      expect(jobs).toHaveLength(1);
      expect(
        new Set(peopleOf(await person.rowsOfJob(jobs[0]?.id ?? "")))
      ).toEqual(new Set(["in_touch"]));
      expect(world.said).toHaveLength(0);
    },
    20_000
  );

  it("(f) two people tapping at the same moment each get their own job", async () => {
    const one = await aPerson();
    const two = await aPerson();
    await one.turnOf(ask);
    await two.turnOf(ask);
    const [q1] = await one.questions();
    const [q2] = await two.questions();
    const [a1, a2] = await Promise.all([
      one.turnOf(labelAt(0), q1?.id),
      two.turnOf(labelAt(2), q2?.id),
    ]);
    expect(a1.started).toBe(true);
    expect(a2.started).toBe(true);
    const [j1] = await one.jobs();
    const [j2] = await two.jobs();
    expect(new Set(peopleOf(await one.rowsOfJob(j1?.id ?? "")))).toEqual(
      new Set(["in_touch"])
    );
    expect(new Set(peopleOf(await two.rowsOfJob(j2?.id ?? "")))).toEqual(
      new Set(["everything"])
    );
  });

  it("(d) asked again once after it expired, and not a third time", async () => {
    const person = await aPerson();
    await person.turnOf(ask);
    const [question] = await person.questions();
    await database
      .update(offers)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(offers.id, question?.id ?? ""));
    world.said.length = 0;
    expect(await person.turnOf(ask)).toMatchObject({ asked: true });
    const third = await person.turnOf(ask);
    expect(third.started).toBe(true);
    expect(
      world.said.filter(({ key }) => key.endsWith(":reply:quiet"))
    ).toHaveLength(1);
  });

  it.each(["2", "the first", "everything", "everyone"])(
    "after a quiet count started, %j picked from another list of ours starts that other connector job, never silence",
    async (words) => {
      world.taps = false;
      const person = await aPerson();
      await person.turnOf(ask);
      // They chose; its count is under way.
      const scope =
        words === "the first" ? "1" : words === "everything" ? "3" : "2";
      await person.turnOf(scope);
      expect(await person.jobs()).toHaveLength(1);
      // We said something else with choices of its own; their short answer is to that.
      await person.chatOnly(
        "what should I look at next?",
        "1. Your calendar next week\n2. Your calendar next week, with travel\n3. Everything on your calendar"
      );
      world.asks = 0.1;
      const answer = await person.turnOf(
        words,
        undefined,
        undefined,
        undefined,
        calendarJob
      );
      expect(answer.started).toBe(true);
      expect(await person.jobs()).toHaveLength(2);
    }
  );

  it("the same choice typed again after another exchange, with the model naming the count another way, still starts no second count (QCN62)", async () => {
    world.taps = false;
    const person = await aPerson();
    await person.turnOf(ask);
    await person.turnOf("2");
    await person.chatOnly("thanks, and the weather?", "Sunny, 24 degrees.");
    world.said.length = 0;
    const again = await person.turnOf("2", undefined, undefined, undefined, {
      label: "people gone quiet",
      firstLine: "Counting who went quiet.",
      assignment: "Who they have gone quiet with, from their own mail.",
    });
    expect(again).toMatchObject({ started: false, asked: true });
    expect(world.said).toHaveLength(0);
    expect(await person.jobs()).toHaveLength(1);
  });
});
