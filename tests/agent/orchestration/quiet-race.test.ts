/**
 * One question, one job, whichever way their answers race (QCN67): a tap followed within seconds by
 * a typed "1", two typed answers, the same ask again or an ask that says whom, each in a turn of its
 * own, and a typed message that steers the turn the door already took the question for. Every start
 * that makes a job for an ask with a question in its time claims that question first, finds it by
 * the conversation and its time (a tap's message between the question and a typed "1" never hides
 * it), and on a lost claim starts nothing and says nothing. On real SQL; the decision layer and the
 * channel are the boundaries faked, and holds on the real `quietOfferAnswered` and
 * `quietOfferChosen` force each order with deferred promises, never by sleeping (as
 * `quiet-second-check.test.ts` forces two taps, QCN66). The race's first three cases are the cold
 * checker's, kept from its scratch file. Made-up people; no worker ever starts.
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
import { takeOffer } from "@db/services/offers";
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
  /** Every message sent, with its buttons. */
  said: {
    readonly key: string;
    readonly body: string;
    readonly buttons?: ButtonRows;
  }[];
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
}));

/**
 * A start's read of the question it answers and its claim of it, each held at a turn's step until
 * the test lets it go: `read` is before `quietOfferAnswered`, `claim` before `quietOfferChosen` and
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
type Hold = ReturnType<typeof holdAt>;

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
          const ids = new Set(request.questions.map(({ id }) => id));
          if (ids.has("asks_quiet")) {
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
          if (ids.has("quiet_choice")) {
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
// Their Gmail is connected, so a count can read something (S10).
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
    accounts: [
      { provider: "google", status: "active", abilities: ["mail.read"] },
    ],
    connected: ["google"],
    said: [],
  });
  holds.at.clear();
});

let count = 0;

/** How a message of theirs arrives as a turn. */
interface Sent {
  /** The question a button of it was under: a tap, linked as the door links it. */
  readonly tapped?: string | undefined;
  /** The question the door read it as taking up, which `runOffer` took for this turn first. */
  readonly take?: string | undefined;
  /** A hold at one step of this turn's start. */
  readonly hold?: Step | undefined;
  /**
   * The turn's own start never runs: a message that steers it is what calls `start_task`, as the
   * turn the steering message's own key names, and this turn stays open until it is settled.
   */
  readonly noStart?: true | undefined;
  /** Its turn answers in words and starts nothing (a reply under its own key). */
  readonly replies?: string | undefined;
  /** Its turn stays open after its start ran, as a turn a later message steered into does. */
  readonly keepOpen?: true | undefined;
  /** Another job than the count, started under its own label and words. */
  readonly job?:
    | { readonly label: string; readonly assignment: string }
    | undefined;
}

/** A person with their own chat, ready for turns. */
async function aPerson() {
  count += 1;
  const externalId = `race-${String(count)}`;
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
  const settle = (turnKey: string) =>
    settleConversationTurn(database, {
      turnKey,
      conversationId,
      outcome: "answered",
      settledAt: Date.now(),
    });
  /**
   * One message of theirs as its own turn: stored, linked to a question it tapped, its burst
   * claimed (a claim of nothing throws: the door folds such a turn, QCN66), its turn opened, then
   * the start. `ready` resolves once the turn has claimed its message, with its hold.
   */
  const send = (said: string, sent: Sent = {}) => {
    turns += 1;
    const event = `${externalId}-${String(turns)}`;
    const turnKey = `turn-${event}`;
    const ready = Promise.withResolvers<Hold | undefined>();
    const done = (async () => {
      const stored = await storeInboundMessage(database, {
        conversationId,
        channel: "simulator",
        providerEventId: `simulator:${event}`,
        providerMessageId: `message-${event}`,
        body: said,
      });
      if (sent.tapped !== undefined) {
        await linkMessage(database, {
          conversationId,
          ref: inboundRef("simulator", event),
          offerId: sent.tapped,
          role: "tap",
          now: Date.now(),
        });
      }
      const burst = await claimBurst(database, {
        conversationId,
        throughId: stored.id,
        claimKey: turnKey,
      });
      if (burst.length === 0) {
        throw new Error(`${turnKey} claimed none of its messages.`);
      }
      await openConversationTurn(database, {
        turnKey,
        conversationId,
        market: "dev",
        stages: {},
        tags: {},
      });
      if (sent.take !== undefined) {
        // As `runOffer` takes the question before the model calls `start_task` (QCN58, QCN63).
        const taken = await takeOffer(database, {
          offerId: sent.take,
          now: Date.now(),
          takenBy: turnKey,
          named: sent.tapped !== undefined,
        });
        if (taken === undefined) throw new Error("Not taken.");
      }
      if (sent.replies !== undefined) {
        const id = await reserveOutboundMessage(database, {
          conversationId,
          channel: "simulator",
          idempotencyKey: `${turnKey}:reply`,
          turnKey,
          body: sent.replies,
        });
        if (id !== undefined) await finishOutboundMessage(database, id, "sent");
      }
      ready.resolve(
        sent.hold === undefined ? undefined : holdAt(sent.hold, turnKey)
      );
      if (sent.noStart === true || sent.replies !== undefined) {
        if (sent.replies !== undefined) await settle(turnKey);
        return undefined;
      }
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
          subjectHash: `race${String(count).padStart(12, "0")}`,
        }),
        initiator: null,
      };
      const turn = turnAttributes(auth);
      if (!turn) throw new Error("No turn.");
      const answer = await startTaskFromTurn(
        { ...toolContextFor({ auth }), to: vi.fn<ScheduleToFn>() },
        turn,
        {
          kind: "connector",
          label: sent.job?.label ?? "who you've gone quiet with",
          firstLine: "Reading who went quiet in the last three months.",
          assignment:
            sent.job?.assignment ??
            "Who they have gone quiet with in the last three months, from their own mail.",
        }
      );
      if (sent.keepOpen !== true) await settle(turnKey);
      return answer;
    })();
    done.catch((cause: unknown) => {
      ready.reject(cause);
    });
    return {
      ready: ready.promise,
      done,
      settle: () => settle(turnKey),
    };
  };
  /** The question, asked by a bare quiet ask, and nothing said yet after it. */
  const asked = async () => {
    await send(ask).done;
    const [question] = await database
      .select()
      .from(offers)
      .where(eq(offers.conversationId, conversationId));
    if (question === undefined) throw new Error("No question.");
    world.said.length = 0;
    return question;
  };
  const jobs = async () =>
    (
      await database
        .select()
        .from(backgroundTasks)
        .where(eq(backgroundTasks.conversationId, conversationId))
    ).filter(({ id, rootId }) => id === rootId);
  /** Whom each job counts, from its rows' kept briefs. */
  const scopes = async () =>
    Promise.all(
      (await jobs()).map(async ({ id }) =>
        Array.from(
          new Set(
            (
              await database
                .select()
                .from(backgroundTasks)
                .where(eq(backgroundTasks.rootId, id))
            ).map(({ derivedBrief }) => briefOf(derivedBrief)?.people)
          )
        )
      )
    );
  return { send, asked, jobs, scopes };
}

const ask = "Who have I gone quiet with in the last three months?";
const labels = controlPlane.copy.tasks.quietWhomChoices;
/** A choice's words by its place, which the plane always holds three of. */
function labelAt(at: number) {
  const label = labels[at];
  if (label === undefined) throw new Error(`No choice ${String(at + 1)}.`);
  return label;
}

/** What a start came to, as a test reads it. */
interface Answer {
  readonly started: boolean;
}
const startedOf = (answer: Answer | undefined) => answer?.started;

/** What the starts came to: which started, whom each job counts, and what was said to them. */
async function outcomeOf(
  person: Awaited<ReturnType<typeof aPerson>>,
  starts: readonly (Answer | undefined)[]
) {
  return {
    started: starts.map(startedOf),
    scopes: await person.scopes(),
    said: world.said.map(({ body }) => body),
  };
}

/** One job on that scope, the starts as named, and nothing said to them by any start. */
const oneJob = (scope: string, started: readonly boolean[]) => ({
  started,
  scopes: [[scope]],
  said: [],
});

describe("a tap and a typed '1' for the same question, each in a turn of its own (QCN67)", () => {
  it("tap first, its start held before its claim while the typed '1' runs whole: one job", async () => {
    const person = await aPerson();
    const q = await person.asked();
    const tap = person.send(labelAt(0), { tapped: q.id, hold: "claim" });
    const tapHold = await tap.ready;
    const typed = person.send("1");
    await tapHold?.reached;
    const t = await typed.done;
    tapHold?.release();
    // The typed turn, opened while the tap's was, reads the tap's message as the burst it steers.
    expect(await outcomeOf(person, [await tap.done, t])).toEqual(
      oneJob("in_touch", [false, true])
    );
  }, 30_000);

  it("the checker's first: tap first, both held at their claim, the tap let go first: one job, the tap's (failed before: two)", async () => {
    const person = await aPerson();
    const q = await person.asked();
    const tap = person.send(labelAt(0), { tapped: q.id, hold: "claim" });
    const tapHold = await tap.ready;
    const typed = person.send("1", { hold: "claim" });
    const typedHold = await typed.ready;
    await tapHold?.reached;
    await typedHold?.reached;
    tapHold?.release();
    const a = await tap.done;
    typedHold?.release();
    expect(await outcomeOf(person, [a, await typed.done])).toEqual(
      oneJob("in_touch", [true, false])
    );
  }, 30_000);

  it("the checker's second: tap first, held at its claim; the '1', read by the decision layer as no quiet ask, runs whole: one job, never a second unscoped one (failed before)", async () => {
    const person = await aPerson();
    const q = await person.asked();
    world.asks = 0.1;
    const tap = person.send(labelAt(0), { tapped: q.id, hold: "claim" });
    const tapHold = await tap.ready;
    await tapHold?.reached;
    // The '1' is read in code against the question it steers past the tap's message, never on
    // the decision layer, and its claim comes first; the tap's start then starts nothing.
    const t = await person.send("1").done;
    tapHold?.release();
    expect(await outcomeOf(person, [await tap.done, t])).toEqual(
      oneJob("in_touch", [false, true])
    );
  }, 30_000);

  it("tap first, claimed and waiting before its job while the typed '1' runs whole: one job, the tap's", async () => {
    const person = await aPerson();
    const q = await person.asked();
    const tap = person.send(labelAt(0), { tapped: q.id, hold: "claimed" });
    const tapHold = await tap.ready;
    await tapHold?.reached;
    const t = await person.send("1").done;
    tapHold?.release();
    expect(await outcomeOf(person, [await tap.done, t])).toEqual(
      oneJob("in_touch", [true, false])
    );
  }, 30_000);

  it.each<"tap" | "typed">(["tap", "typed"])(
    "typed '1' first, both held at their claim, the %s let go first: one job",
    async (goesFirst) => {
      const person = await aPerson();
      const q = await person.asked();
      const typed = person.send("1", { hold: "claim" });
      const typedHold = await typed.ready;
      const tap = person.send(labelAt(0), { tapped: q.id, hold: "claim" });
      const tapHold = await tap.ready;
      await typedHold?.reached;
      await tapHold?.reached;
      const [first, second] =
        goesFirst === "tap"
          ? [
              { done: tap.done, hold: tapHold },
              { done: typed.done, hold: typedHold },
            ]
          : [
              { done: typed.done, hold: typedHold },
              { done: tap.done, hold: tapHold },
            ];
      first.hold?.release();
      const one = await first.done;
      second.hold?.release();
      expect(await outcomeOf(person, [one, await second.done])).toEqual(
        oneJob("in_touch", [true, false])
      );
    },
    30_000
  );

  it("typed '1' first, both held at their read and let go together: one job", async () => {
    const person = await aPerson();
    const q = await person.asked();
    const typed = person.send("1", { hold: "read" });
    const typedHold = await typed.ready;
    const tap = person.send(labelAt(0), { tapped: q.id, hold: "read" });
    const tapHold = await tap.ready;
    await typedHold?.reached;
    await tapHold?.reached;
    typedHold?.release();
    tapHold?.release();
    const starts = await Promise.all([typed.done, tap.done]);
    expect(starts.filter((answer) => answer?.started === true)).toHaveLength(1);
    expect(await person.scopes()).toEqual([["in_touch"]]);
    expect(world.said).toHaveLength(0);
  }, 30_000);

  it("the mirror: typed '1' first, held at its claim, while the tap runs whole: one job, the tap's", async () => {
    const person = await aPerson();
    const q = await person.asked();
    const typed = person.send("1", { hold: "claim" });
    const typedHold = await typed.ready;
    await typedHold?.reached;
    const a = await person.send(labelAt(0), { tapped: q.id }).done;
    typedHold?.release();
    expect(await outcomeOf(person, [a, await typed.done])).toEqual(
      oneJob("in_touch", [true, false])
    );
  }, 30_000);
});

describe("the door took the question for one turn, and another message came (QCN67)", () => {
  it("the checker's third: the tap's turn took the question, its start held at its read, and a typed '1' runs whole: one job, never the question again (failed before: asked again)", async () => {
    const person = await aPerson();
    const q = await person.asked();
    const tap = person.send(labelAt(0), {
      tapped: q.id,
      take: q.id,
      hold: "read",
    });
    const tapHold = await tap.ready;
    await tapHold?.reached;
    // The '1''s turn opened while the tap's was open, so it is the turn that steers it: the tap's
    // take is its own, and its start claims it. Live, the tap's own start never runs (the next
    // case); here it runs after, and starts nothing.
    const t = await person.send("1").done;
    tapHold?.release();
    expect(await outcomeOf(person, [await tap.done, t])).toEqual(
      oneJob("in_touch", [false, true])
    );
  }, 30_000);

  it.each([
    ["1", 0, "in_touch"],
    ["2", 0, "anyone"],
    ["3", 1, "everything"],
  ] as const)(
    "live: a typed %j steers the turn the door took the tap on choice %i for, so only the steering message's start runs: one job, on the newest choice, never the question again (failed before)",
    async (words, at, scope) => {
      const person = await aPerson();
      const q = await person.asked();
      const tap = person.send(labelAt(at), {
        tapped: q.id,
        take: q.id,
        noStart: true,
      });
      await tap.ready;
      const t = await person.send(words).done;
      await tap.settle();
      expect(await outcomeOf(person, [t])).toEqual(oneJob(scope, [true]));
    },
    30_000
  );

  it.each([
    [1, "anyone"],
    [2, "everything"],
  ] as const)(
    "live: a tap on choice %i the door took, steered by 'thanks' before the model called start_task: one job on the tapped choice, never the first by default (cold check: counted in_touch)",
    async (at, scope) => {
      const person = await aPerson();
      const q = await person.asked();
      const tap = person.send(labelAt(at), {
        tapped: q.id,
        take: q.id,
        noStart: true,
      });
      await tap.ready;
      world.asks = 0.1;
      const thanks = await person.send("thanks").done;
      await tap.settle();
      expect(await outcomeOf(person, [thanks])).toEqual(oneJob(scope, [true]));
    },
    30_000
  );

  it("live: a typed '2' the door took, steered by 'thanks': one job on the '2' (cold check: counted in_touch)", async () => {
    world.taps = false;
    const person = await aPerson();
    const q = await person.asked();
    const typed = person.send("2", { take: q.id, noStart: true });
    await typed.ready;
    const thanks = await person.send("thanks").done;
    await typed.settle();
    expect(await outcomeOf(person, [thanks])).toEqual(oneJob("anyone", [true]));
  }, 30_000);

  it("live: the tap's own start made the count and its turn is still open; another connector ask steers in: it starts its own job, never silenced as a second answer (cold check: 'again')", async () => {
    const person = await aPerson();
    const q = await person.asked();
    const tap = person.send(labelAt(0), {
      tapped: q.id,
      take: q.id,
      keepOpen: true,
    });
    const counted = await tap.done;
    world.asks = 0.1;
    const other = await person.send(
      "Also, who did I meet last week and never follow up with?",
      {
        job: {
          label: "who you met and never followed up",
          assignment:
            "Who they met last week and never followed up with, from their mail and calendar.",
        },
      }
    ).done;
    await tap.settle();
    expect([counted?.started, other?.started]).toEqual([true, true]);
    expect(await person.scopes()).toEqual([["in_touch"], [undefined]]);
    expect(world.said).toEqual([]);
  }, 30_000);

  it("live: the tap's own start made the count and its turn is still open; a '1' steers in: starts nothing and says nothing", async () => {
    const person = await aPerson();
    const q = await person.asked();
    const tap = person.send(labelAt(0), {
      tapped: q.id,
      take: q.id,
      keepOpen: true,
    });
    const counted = await tap.done;
    const again = await person.send("1").done;
    await tap.settle();
    expect(again).toMatchObject({ started: false, asked: true });
    expect(await outcomeOf(person, [counted])).toEqual(
      oneJob("in_touch", [true])
    );
  }, 30_000);

  it("live: a typed '1' the door read in code and took the question for, steered by 'thanks', starts the one job on the '1' (failed before: asked again)", async () => {
    world.taps = false;
    const person = await aPerson();
    const q = await person.asked();
    // The door's `replyToOffer` reads a bare '1' on the question as its first choice and
    // `runOffer` takes it for this turn; the steering message's start is the one that runs.
    const typed = person.send("1", { take: q.id, noStart: true });
    await typed.ready;
    const thanks = await person.send("thanks").done;
    await typed.settle();
    expect(await outcomeOf(person, [thanks])).toEqual(
      oneJob("in_touch", [true])
    );
  }, 30_000);

  it("a take whose turn answered in words and started nothing, then a typed '1': one job, never the question again (failed before: asked again)", async () => {
    const person = await aPerson();
    const q = await person.asked();
    await person.send(labelAt(0), {
      tapped: q.id,
      take: q.id,
      replies: "Sure, one moment.",
    }).done;
    const t = await person.send("1").done;
    expect(await outcomeOf(person, [t])).toEqual(oneJob("in_touch", [true]));
  }, 30_000);

  it.each([0.9, 0.1])(
    "a tap's turn took the question and ended saying nothing; a typed '2' after it is still read against the question, the last thing we said (a quiet ask read at %d): one job on the '2' (failed before: asked again)",
    async (asks) => {
      const person = await aPerson();
      const q = await person.asked();
      const tap = person.send(labelAt(0), {
        tapped: q.id,
        take: q.id,
        noStart: true,
      });
      await tap.ready;
      await tap.settle();
      world.asks = asks;
      const t = await person.send("2").done;
      expect(await outcomeOf(person, [t])).toEqual(oneJob("anyone", [true]));
    },
    30_000
  );

  it("taken by a newer turn still open and not yet bound: the earlier '1' waits a moment, then starts nothing and says nothing, and the taker's start starts the one job on the newest choice", async () => {
    const person = await aPerson();
    const q = await person.asked();
    const typed = person.send("1", { hold: "read" });
    const typedHold = await typed.ready;
    await typedHold?.reached;
    const tap = person.send(labelAt(1), {
      tapped: q.id,
      take: q.id,
      hold: "read",
    });
    const tapHold = await tap.ready;
    await tapHold?.reached;
    typedHold?.release();
    const t = await typed.done;
    expect(t).toMatchObject({ started: false, asked: true });
    tapHold?.release();
    expect(await outcomeOf(person, [await tap.done, t])).toEqual(
      oneJob("anyone", [true, false])
    );
  }, 30_000);
});

describe("two typed answers, each in a turn of its own (QCN67)", () => {
  it("'1' and '1', both held at their claim and the first let go first: one job (failed before: two)", async () => {
    world.taps = false;
    const person = await aPerson();
    await person.asked();
    const first = person.send("1", { hold: "claim" });
    const firstHold = await first.ready;
    const second = person.send("1", { hold: "claim" });
    const secondHold = await second.ready;
    await firstHold?.reached;
    await secondHold?.reached;
    firstHold?.release();
    const one = await first.done;
    secondHold?.release();
    expect(await outcomeOf(person, [one, await second.done])).toEqual(
      oneJob("in_touch", [true, false])
    );
  }, 30_000);

  it("'1' and '1', the second read by the decision layer as no quiet ask and run whole while the first is held at its claim: one job, never a second unscoped one (failed before)", async () => {
    world.taps = false;
    const person = await aPerson();
    await person.asked();
    world.asks = 0.1;
    const first = person.send("1", { hold: "claim" });
    const firstHold = await first.ready;
    await firstHold?.reached;
    const second = await person.send("1").done;
    firstHold?.release();
    expect(await outcomeOf(person, [await first.done, second])).toEqual(
      oneJob("in_touch", [false, true])
    );
  }, 30_000);

  it("'1' then '3', the first held at its claim while the second runs whole: one job, on the newest choice (failed before: two)", async () => {
    world.taps = false;
    const person = await aPerson();
    await person.asked();
    const first = person.send("1", { hold: "claim" });
    const firstHold = await first.ready;
    await firstHold?.reached;
    const second = await person.send("3").done;
    firstHold?.release();
    expect(await outcomeOf(person, [await first.done, second])).toEqual(
      oneJob("everything", [false, true])
    );
  }, 30_000);

  it("'1' then '3', both held at their claim and the '1' let go first: the '3' lost the claim and starts nothing and says nothing (failed before: two)", async () => {
    world.taps = false;
    const person = await aPerson();
    await person.asked();
    const first = person.send("1", { hold: "claim" });
    const firstHold = await first.ready;
    const second = person.send("3", { hold: "claim" });
    const secondHold = await second.ready;
    await firstHold?.reached;
    await secondHold?.reached;
    firstHold?.release();
    const one = await first.done;
    secondHold?.release();
    const two = await second.done;
    expect(two).toMatchObject({ started: false, asked: true });
    expect(await outcomeOf(person, [one, two])).toEqual(
      oneJob("in_touch", [true, false])
    );
  }, 30_000);
});

describe("the same ask again, or an ask that says whom, racing a tap: the claim comes before the job (QCN67)", () => {
  it("the same ask again, held at its claim, while a tap on the third choice runs whole: one job, the tap's (failed before: two)", async () => {
    const person = await aPerson();
    const q = await person.asked();
    const again = person.send(ask, { hold: "claim" });
    const againHold = await again.ready;
    await againHold?.reached;
    const a = await person.send(labelAt(2), { tapped: q.id }).done;
    againHold?.release();
    expect(await outcomeOf(person, [a, await again.done])).toEqual(
      oneJob("everything", [true, false])
    );
  }, 30_000);

  it("an ask that says whom, held at its claim, while a tap on the first choice runs whole: one job, the tap's (failed before: two)", async () => {
    const person = await aPerson();
    const q = await person.asked();
    world.whom = "anyone";
    const said = person.send(
      "Who has gone quiet on me, counting anyone who wrote to me?",
      { hold: "claim" }
    );
    const saidHold = await said.ready;
    await saidHold?.reached;
    const a = await person.send(labelAt(0), { tapped: q.id }).done;
    saidHold?.release();
    expect(await outcomeOf(person, [a, await said.done])).toEqual(
      oneJob("in_touch", [true, false])
    );
  }, 30_000);
});
