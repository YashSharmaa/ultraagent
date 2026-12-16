/**
 * OR-RESULTS-ONCE on real SQL (PGlite with the tree's schema), the real fan-in, delivery path and
 * channel adapters, and fake vendors over HTTP: faults injected on a job's result, the clock
 * compressed by moving the job's and the row's times back (decisions RW1 to RW3; orchestration
 * review area 1, F2 and F10). Made-up people, jobs and words only.
 *
 * Pass: over 59 injected faults (a 500 on the result's words, a connection refused before it was
 * written, the process gone while the card's photo was sending, and a 500 from a fake Linq), 0 lost
 * and 0 said twice; a two-bubble result with a 500 on bubble 2, its resend refused, a restart and a
 * retry at 15 minutes says bubble 1 exactly once; an ambiguous drop resends once, as the founders
 * chose, and never twice; and every try reads the person's reach again (a stop, a crisis pause).
 */
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type * as settings from "@config/settings";
import controlPlane from "@config/control-plane";
import type { ChannelPort } from "@core/ports/channel";
import type { MetricLabels } from "@core/ports/telemetry";
import { workerKinds } from "@core/orchestration/kinds";
import { createLinqPort } from "@adapters/channel/linq-imessage/port";
import { createTelegramPort } from "@adapters/channel/telegram/port";
import {
  channelIdentities,
  channelOnboarding,
  conversationMessages,
  conversations,
} from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import { createMadeFile } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask } from "@db/services/tasks";
import { fakeWebhookSecret, startFakeLinq } from "@tests/helpers/fake-linq";
import type { FakeLinq } from "@tests/helpers/fake-linq";
import { refusal, startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { oneReplyOffForThisTest } from "@tests/helpers/one-reply-switch";

interface State {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
  telegram?: ChannelPort;
  linq?: ChannelPort;
  readonly metrics: { name: string; labels: MetricLabels }[];
}

const state = vi.hoisted((): State => ({ metrics: [] }));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@config/settings", async (importOriginal) =>
  (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(
    await importOriginal<typeof settings>()
  )
);
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));

const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");
const { subjectHash } = await import("@agent/lib/messaging/subject");

// Real SQL and real sockets with the clock compressed: room for a loaded machine.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const client = new PGlite();
const database = drizzle(client);
const token = "777004:results-once-token-never-to-appear";
const blobs = new Map<string, Uint8Array>();

let fake: FakeTelegram;
let linq: FakeLinq;
let refusedOrigin = "";
let resetting: Server;
let resetOrigin = "";

type Fault = "refuse" | "reset" | "land_then_reset" | "hang";
/** Injected on the next Bot API call of a method whose words match, once each. */
const faults: {
  method: string;
  matches: RegExp;
  how: Fault;
  hit?: () => void;
}[] = [];

/** A Bot API call's JSON body, or nothing for a form. */
function bodyText(init: RequestInit | undefined) {
  return z.string().catch("").parse(init?.body);
}

/** Where a server listens, read as its address says. */
function portOf(server: Server) {
  return z.object({ port: z.number() }).parse(server.address()).port;
}

/** The fake Bot API, with a fault where one is waiting: real sockets, so real undici errors. */
const telegramFetch: typeof fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : input.toString();
  const method = url.split("/").at(-1) ?? "";
  const at = faults.findIndex(
    (fault) => fault.method === method && fault.matches.test(bodyText(init))
  );
  const fault = at === -1 ? undefined : faults.splice(at, 1)[0];
  if (!fault) return fake.fetch(input, init);
  fault.hit?.();
  if (fault.how === "refuse") return fetch(`${refusedOrigin}/refused`, init);
  if (fault.how === "land_then_reset") {
    // Telegram took it and the answer never came back: it landed, and nobody here knows.
    await (await fake.fetch(input, init)).text();
  }
  if (fault.how === "hang") {
    // The process is gone mid-send: this never answers, and nothing after it runs.
    return new Promise<Response>(() => undefined);
  }
  return fetch(`${resetOrigin}/reset`, init);
};

function freshTelegram() {
  return createTelegramPort({
    env: { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET_TOKEN: "s" },
    fetch: telegramFetch,
    now: () => Date.now(),
    routeFor: () => {
      throw new Error("A channel has no model route.");
    },
  });
}

function freshLinq() {
  return createLinqPort({
    env: {
      LINQ_API_KEY: "test-linq-key",
      LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
    },
    fetch: linq.fetch,
    now: Date.now,
    routeFor: () => {
      throw new Error("A channel has no model route.");
    },
  });
}

/** A restart: a new process has none of the adapter's memory of what it sent in the last minutes. */
function restart() {
  state.telegram = freshTelegram();
  state.linq = freshLinq();
}

/** People on iMessage are in their own market here, so each market's stack names one channel. */
const linqMarket = "au";

const plane = controlPlane;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  fake = await startFakeTelegram(token);
  linq = await startFakeLinq({ apiKey: "test-linq-key" });
  const closed = createServer();
  await new Promise<void>((resolve) => {
    closed.listen(0, "127.0.0.1", resolve);
  });
  refusedOrigin = `http://127.0.0.1:${String(portOf(closed))}`;
  await new Promise<void>((resolve) => {
    closed.close(() => {
      resolve();
    });
  });
  resetting = createServer((request) => {
    request.on("data", () => undefined);
    request.on("end", () => {
      request.socket.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    resetting.listen(0, "127.0.0.1", resolve);
  });
  resetOrigin = `http://127.0.0.1:${String(portOf(resetting))}`;
  restart();
  state.composition = {
    source: { effective: () => Promise.resolve({ plane }) },
    stackFor: (market: string) => ({
      channel: market === linqMarket ? state.linq : state.telegram,
      blob: { get: (key: string) => Promise.resolve(blobs.get(key)) },
    }),
    ledger: {
      require: () => Promise.resolve(),
      record: () => Promise.resolve(),
    },
    meter: { flush: () => Promise.resolve() },
    telemetry: {
      metric: (name: string, _value: number, labels: MetricLabels) => {
        state.metrics.push({ name, labels });
      },
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  };
}, 120_000);

afterAll(async () => {
  await fake.close();
  await linq.close();
  resetting.closeAllConnections();
  await new Promise<void>((resolve) => {
    resetting.close(() => {
      resolve();
    });
  });
  await client.close();
});

beforeEach(() => {
  faults.length = 0;
  state.metrics.length = 0;
});

let nextChat = 6000;

/** Someone on Telegram or iMessage who is let in, an adult, and told what this is. */
async function person(channel: "telegram" | "imessage" = "telegram") {
  nextChat += 1;
  const externalId =
    channel === "telegram" ? String(nextChat) : `+1202555${String(nextChat)}`;
  const market = channel === "imessage" ? linqMarket : "us";
  const { identity } = await provisionChannelIdentity(database, {
    channel,
    externalId,
    market,
    method: "channel_sender",
    syntheticEmail: `person-${String(nextChat)}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({
      disclosedAt: new Date(Date.now() - 60 * 60_000),
      ageStatus: "adult",
      ageMethod: "self_declare",
    })
    .where(eq(channelIdentities.userId, identity.userId));
  const chat = channel === "telegram" ? externalId : `chat-${String(nextChat)}`;
  const conversationId = await ensureConversation(database, {
    channel,
    providerConversationId: chat,
    userId: identity.userId,
    market,
    deliveryHint:
      channel === "imessage" ? `imessage|dm|${externalId}` : undefined,
  });
  return {
    userId: identity.userId,
    conversationId,
    chat,
    externalId,
    channel,
    market,
  };
}

type Person = Awaited<ReturnType<typeof person>>;

/**
 * A research job that ended with one claim the judge kept and a question for them: two bubbles of
 * fixed words, the claim's and the question's, so no model writes anything here.
 */
async function finishedJob(who: Person, tag: string, picture = false) {
  const id = randomUUID();
  const spec = workerKinds.research;
  const at = Date.now();
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId: who.conversationId,
    userId: who.userId,
    market: who.market,
    channel: who.channel,
    subjectHash: "h",
    originTurnKey: `turn-${id}`,
    kind: "research",
    label: `answer ${tag}`,
    request: `find answer ${tag}`,
    assignment: `find answer ${tag}`,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    status: "running",
    deadlineAt: new Date(at + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
    createdAt: new Date(at - 60_000),
  });
  if (picture) {
    const file = randomUUID();
    blobs.set(`made/${file}`, new Uint8Array([255, 216, 255, 224]));
    await createMadeFile(database, {
      id: file,
      conversationId: who.conversationId,
      userId: who.userId,
      market: who.market,
      taskId: id,
      kind: "image",
      format: "jpg",
      title: `The page for answer ${tag}.`,
      name: "page-shot.jpg",
      mediaType: "image/jpeg",
      bytes: 4,
      blobKey: `made/${file}`,
      expiresAt: new Date(at + 86_400_000),
    });
  }
  await moveTask(database, { taskId: id, to: "judging", now: at });
  await moveTask(database, {
    taskId: id,
    to: "done",
    now: at,
    verdict: "pass",
    judged: {
      kept: [{ text: `The answer ${tag} is on its page`, evidence: ["e1"] }],
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      question: `Want the others for ${tag} too?`,
      honest: false,
    },
  });
  return id;
}

const resultKey = (rootId: string) => `proactive:result:${rootId}`;

/** What a person read on Telegram that holds this text, every time it landed. */
function heardOnTelegram(who: Person, text: string) {
  return fake
    .callsTo("sendMessage")
    .filter(
      (call) =>
        call.refused !== true &&
        z.string().catch("").parse(call.params.chat_id) === who.chat &&
        z.string().catch("").parse(call.params.text).includes(text)
    ).length;
}

/** What a person would have seen on iMessage, deduplicated by key as Linq does. */
function heardOnLinq(who: Person, text: string) {
  return linq.delivered.filter(
    (one) => one.chatId === who.chat && JSON.stringify(one.parts).includes(text)
  ).length;
}

/** Moves a job's times and its result row's back, as if `ms` had passed. */
async function elapse(rootId: string, ms: number) {
  const back = (date: Date | null) =>
    date === null ? null : new Date(date.getTime() - ms);
  const rows = await database
    .select()
    .from(backgroundTasks)
    .where(eq(backgroundTasks.rootId, rootId));
  for (const row of rows) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One row at a time.
    await database
      .update(backgroundTasks)
      .set({
        createdAt: back(row.createdAt) ?? row.createdAt,
        startedAt: back(row.startedAt),
        finishedAt: back(row.finishedAt),
        deliveryLeaseUntil: back(row.deliveryLeaseUntil),
      })
      .where(eq(backgroundTasks.id, row.id));
  }
  const [message] = await database
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.idempotencyKey, resultKey(rootId)));
  if (!message) return;
  const iso = (value: string | undefined) =>
    value === undefined
      ? undefined
      : new Date(Date.parse(value) - ms).toISOString();
  const attempt = message.attempt;
  await database
    .update(conversationMessages)
    .set({
      createdAt: new Date(message.createdAt.getTime() - ms),
      attempt:
        attempt === null
          ? null
          : {
              ...attempt,
              at: iso(attempt.at),
              failure:
                attempt.failure === undefined
                  ? undefined
                  : {
                      ...attempt.failure,
                      at: iso(attempt.failure.at) ?? attempt.failure.at,
                      retryAt: iso(attempt.failure.retryAt),
                    },
            },
    })
    .where(eq(conversationMessages.id, message.id));
}

async function rootOf(rootId: string) {
  const [row] = await database
    .select()
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, rootId));
  if (!row) throw new Error("no task");
  return row;
}

async function resultRow(rootId: string) {
  const [row] = await database
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.idempotencyKey, resultKey(rootId)));
  return row;
}

/**
 * The sweep, compressed: each round jumps to when the job's delivery lease ends and looks again,
 * until it is delivered. Says how many rounds it took, and how long they stood for.
 */
async function sweepUntilDelivered(rootId: string, rounds = 24) {
  let passed = 0;
  for (let round = 0; round < rounds; round += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One look after another, as the sweep runs.
    const root = await rootOf(rootId);
    if (root.deliveredAt !== null) return { rounds: round, passedMs: passed };
    const lease = root.deliveryLeaseUntil?.getTime() ?? 0;
    const wait = Math.max(0, lease - Date.now()) + 1000;
    passed += wait;
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await elapse(rootId, wait);
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await deliverIfFinished(rootId);
  }
  throw new Error("it was never delivered");
}

function counted(name: string, labels: MetricLabels = {}) {
  return state.metrics.filter((point) => {
    const carried = new Map(Object.entries(point.labels));
    return (
      point.name === name &&
      Object.entries(labels).every(([key, value]) => carried.get(key) === value)
    );
  }).length;
}

/** One injected fault on a job's result, and the person hears it exactly once, in the span. */
async function oneFault(
  who: Person,
  tag: string,
  inject: () => void,
  heard: (text: string) => number
) {
  const rootId = await finishedJob(who, tag);
  inject();
  await deliverIfFinished(rootId);
  const { passedMs } = await sweepUntilDelivered(rootId);
  const row = await resultRow(rootId);
  return {
    rootId,
    passedMs,
    status: row?.status,
    claim: heard(`The answer ${tag} is on its page`),
    question: heard(`Want the others for ${tag} too?`),
  };
}

describe("a job's result reaches the person exactly once (OR-RESULTS-ONCE)", () => {
  const injected: { scenario: string; lost: number; twice: number }[] = [];

  it("scenario 1: a 500 on the result's words, 15 times", async () => {
    for (let index = 0; index < 15; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One job after another.
      const who = await person();
      const tag = `s1-${String(index)}`;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const heard = await oneFault(
        who,
        tag,
        () => {
          fake.scriptWhen(
            "sendMessage",
            (params) =>
              z
                .string()
                .catch("")
                .parse(params.text)
                .includes(`answer ${tag} is`),
            refusal(500, "Internal Server Error")
          );
        },
        (text) => heardOnTelegram(who, text)
      );
      expect(heard.status).toBe("sent");
      // A 500 may have landed, so it is resent once, a minute on (RW2).
      expect(heard.passedMs).toBeLessThan(10 * 60_000);
      injected.push({
        scenario: "500",
        lost: heard.claim === 0 || heard.question === 0 ? 1 : 0,
        twice: heard.claim > 1 || heard.question > 1 ? 1 : 0,
      });
    }
    expect(
      counted("result.send", { outcome: "unknown", class: "server" })
    ).toBe(15);
    expect(counted("result.send", { outcome: "sent", class: "ok" })).toBe(15);
    expect(counted("result.lost")).toBe(0);
  }, 180_000);

  it("scenario 2: a connection refused before the words were written, 15 times", async () => {
    for (let index = 0; index < 15; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One job after another.
      const who = await person();
      const tag = `s2-${String(index)}`;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const heard = await oneFault(
        who,
        tag,
        () => {
          faults.push({
            method: "sendMessage",
            matches: new RegExp(`answer ${tag} is`, "u"),
            how: "refuse",
          });
        },
        (text) => heardOnTelegram(who, text)
      );
      expect(heard.status).toBe("sent");
      injected.push({
        scenario: "refused",
        lost: heard.claim === 0 || heard.question === 0 ? 1 : 0,
        twice: heard.claim > 1 || heard.question > 1 ? 1 : 0,
      });
    }
    expect(
      counted("result.send", { outcome: "not_sent", class: "unreachable" })
    ).toBe(15);
    expect(counted("result.lost")).toBe(0);
  }, 180_000);

  it("scenario 3: the process gone while the card's photo was sending, after the reservation and before the words, 15 times", async () => {
    for (let index = 0; index < 15; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One job after another.
      const who = await person();
      const tag = `s3-${String(index)}`;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const rootId = await finishedJob(who, tag, true);
      const { promise: atThePhoto, resolve: gone } =
        Promise.withResolvers<undefined>();
      faults.push({
        method: "sendPhoto",
        matches: /.*/u,
        how: "hang",
        hit: () => {
          gone(undefined);
        },
      });
      void deliverIfFinished(rootId);
      // oxlint-disable-next-line eslint/no-await-in-loop -- The first try reaches the photo.
      await atThePhoto;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const left = await resultRow(rootId);
      // What a dead process leaves: the row reserved, never stamped, so never tried.
      expect(left?.status).toBe("sending");
      expect(left?.attempt?.at).toBeUndefined();
      restart();
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await sweepUntilDelivered(rootId);
      const claim = heardOnTelegram(who, `The answer ${tag} is on its page`);
      const question = heardOnTelegram(who, `Want the others for ${tag} too?`);
      const photos = fake
        .callsTo("sendPhoto")
        .filter(
          (call) =>
            z.string().catch("").parse(call.params.chat_id) === who.chat &&
            call.refused !== true
        ).length;
      expect(photos).toBe(1);
      injected.push({
        scenario: "gone",
        lost: claim === 0 || question === 0 ? 1 : 0,
        twice: claim > 1 || question > 1 ? 1 : 0,
      });
    }
    expect(counted("result.lost")).toBe(0);
  }, 180_000);

  it("scenario 5: a 500 from a fake Linq on every try of the first send, 14 times", async () => {
    for (let index = 0; index < 14; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One job after another.
      const who = await person("imessage");
      const tag = `s5-${String(index)}`;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const heard = await oneFault(
        who,
        tag,
        () => {
          // Half fail before landing; half land and lose the answer, which Linq's key absorbs.
          if (index % 2 === 0) linq.failSends(500, 3000, 3);
          else linq.loseAnswers(3);
        },
        (text) => heardOnLinq(who, text)
      );
      expect(heard.status).toBe("sent");
      injected.push({
        scenario: "linq-500",
        lost: heard.claim === 0 ? 1 : 0,
        twice: heard.claim > 1 ? 1 : 0,
      });
    }
    expect(counted("result.lost")).toBe(0);
  }, 180_000);

  it("adds up to 59 injected faults, none lost and none said twice", () => {
    // The pass line: zero in 59 bounds the loss rate under injection at 5.0% (one-sided 95%).
    expect(injected).toHaveLength(59);
    expect(injected.filter(({ lost }) => lost > 0)).toEqual([]);
    expect(injected.filter(({ twice }) => twice > 0)).toEqual([]);
  });
});

describe("a two-bubble result with a 500 on bubble 2, a refused resend, a restart and a retry at 15 minutes", () => {
  it("says bubble 1 exactly once, and bubble 2 once, where one reply is off", async () => {
    // A hand-back is one message where one reply holds (ONR5); this is the shape with two bubbles.
    oneReplyOffForThisTest();
    const who = await person();
    const tag = "multi";
    const rootId = await finishedJob(who, tag);
    fake.scriptWhen(
      "sendMessage",
      (params) =>
        z.string().catch("").parse(params.text).includes(`others for ${tag}`),
      refusal(500, "Internal Server Error")
    );
    await deliverIfFinished(rootId);
    expect(heardOnTelegram(who, `The answer ${tag} is on its page`)).toBe(1);
    const first = await resultRow(rootId);
    expect(first?.attempt?.landedAt).toEqual([0]);
    expect(first?.attempt?.failure).toMatchObject({
      class: "server",
      landing: "unknown",
      resendable: false,
    });
    // Its one resend, a minute on, meets a refused connection: provably unsent, so the schedule.
    faults.push({
      method: "sendMessage",
      matches: new RegExp(`others for ${tag}`, "u"),
      how: "refuse",
    });
    await elapse(rootId, 61_000);
    await deliverIfFinished(rootId);
    expect((await resultRow(rootId))?.attempt?.failure).toMatchObject({
      class: "unreachable",
      landing: "not_sent",
      resendable: true,
    });
    // A restart takes the adapter's 10-minute memory of what landed, and 15 minutes pass.
    restart();
    await elapse(rootId, 15 * 60_000);
    await deliverIfFinished(rootId);
    expect((await rootOf(rootId)).deliveredAt).not.toBeNull();
    expect(heardOnTelegram(who, `The answer ${tag} is on its page`)).toBe(1);
    expect(heardOnTelegram(who, `Want the others for ${tag} too?`)).toBe(1);
    const row = await resultRow(rootId);
    expect(row?.status).toBe("sent");
    expect(row?.attempt?.tries).toBe(3);
    expect(row?.attempt?.resends).toBe(1);
    // Every bubble that landed can still be reacted to.
    expect([
      row?.providerMessageId,
      ...(row?.laterProviderMessageIds ?? []),
    ]).toHaveLength(2);
  });
});

describe("a drop after the words were written, the case nobody can know (RW2)", () => {
  it("resends once a minute on when it never landed, and is heard once", async () => {
    const who = await person();
    const tag = "reset";
    const rootId = await finishedJob(who, tag);
    faults.push({
      method: "sendMessage",
      matches: new RegExp(`answer ${tag} is`, "u"),
      how: "reset",
    });
    await deliverIfFinished(rootId);
    expect((await resultRow(rootId))?.attempt?.failure).toMatchObject({
      class: "unreachable",
      landing: "unknown",
    });
    await sweepUntilDelivered(rootId);
    // The one resend reached for Telegram a minute or so after the drop, and no sooner.
    const attempt = (await resultRow(rootId))?.attempt;
    const after =
      Date.parse(attempt?.at ?? "") - Date.parse(attempt?.failure?.at ?? "");
    expect(after).toBeGreaterThanOrEqual(60_000);
    expect(after).toBeLessThan(3 * 60_000);
    expect(heardOnTelegram(who, `The answer ${tag} is on its page`)).toBe(1);
  });

  it("resends once when it had landed, so it is said twice, as the founders chose, and never a third time", async () => {
    const who = await person();
    const tag = "landed";
    const rootId = await finishedJob(who, tag);
    faults.push({
      method: "sendMessage",
      matches: new RegExp(`answer ${tag} is`, "u"),
      how: "land_then_reset",
    });
    // The one resend lands and loses its answer too: a second ambiguous failure stops it.
    faults.push({
      method: "sendMessage",
      matches: new RegExp(`answer ${tag} is`, "u"),
      how: "land_then_reset",
    });
    await deliverIfFinished(rootId);
    await sweepUntilDelivered(rootId);
    expect(heardOnTelegram(who, `The answer ${tag} is on its page`)).toBe(2);
    expect((await resultRow(rootId))?.attempt?.resends).toBe(1);
    expect(counted("result.lost")).toBe(1);
  });
});

describe("every try reads the person's reach again", () => {
  it("drops the retry of someone who said stop since the first try", async () => {
    const who = await person();
    const tag = "stopped";
    const rootId = await finishedJob(who, tag);
    faults.push({
      method: "sendMessage",
      matches: new RegExp(`answer ${tag} is`, "u"),
      how: "refuse",
    });
    await deliverIfFinished(rootId);
    await database.insert(channelOnboarding).values({
      channel: "telegram",
      handleHash: subjectHash("telegram", who.externalId),
      stage: "revoked",
      revokedAt: new Date(),
    });
    await sweepUntilDelivered(rootId);
    expect(heardOnTelegram(who, `The answer ${tag} is on its page`)).toBe(0);
    expect((await resultRow(rootId))?.status).toBe("failed");
  });

  it("holds the retry through a crisis pause, and sends it once after", async () => {
    const who = await person();
    const tag = "paused";
    const rootId = await finishedJob(who, tag);
    faults.push({
      method: "sendMessage",
      matches: new RegExp(`answer ${tag} is`, "u"),
      how: "refuse",
    });
    await deliverIfFinished(rootId);
    const until = new Date(Date.now() + 2 * 60 * 60_000);
    await database
      .update(conversations)
      .set({ crisisUntil: until })
      .where(eq(conversations.id, who.conversationId));
    await elapse(rootId, 61_000);
    await deliverIfFinished(rootId);
    const held = await rootOf(rootId);
    expect(held.deliveredAt).toBeNull();
    expect(held.deliveryLeaseUntil?.getTime()).toBe(until.getTime());
    expect(heardOnTelegram(who, `The answer ${tag} is on its page`)).toBe(0);
    await database
      .update(conversations)
      .set({ crisisUntil: null })
      .where(eq(conversations.id, who.conversationId));
    await sweepUntilDelivered(rootId);
    expect(heardOnTelegram(who, `The answer ${tag} is on its page`)).toBe(1);
  });

  it("stops at once on a refusal that would hold every time, as before", async () => {
    const who = await person();
    const tag = "blocked";
    const rootId = await finishedJob(who, tag);
    fake.scriptWhen(
      "sendMessage",
      (params) =>
        z.string().catch("").parse(params.text).includes(`answer ${tag} is`),
      refusal(400, "Bad Request: chat not found")
    );
    await deliverIfFinished(rootId);
    expect((await rootOf(rootId)).deliveredAt).not.toBeNull();
    expect(
      counted("result.send", { outcome: "not_sent", class: "bad_request" })
    ).toBe(1);
    expect(counted("result.lost")).toBe(0);
  });

  it("gives up after its last try, 55 minutes from the end, and counts it lost", async () => {
    const who = await person();
    const tag = "outage";
    const rootId = await finishedJob(who, tag);
    for (let index = 0; index < 7; index += 1) {
      faults.push({
        method: "sendMessage",
        matches: new RegExp(`answer ${tag} is`, "u"),
        how: "refuse",
      });
    }
    await deliverIfFinished(rootId);
    await sweepUntilDelivered(rootId);
    // The last try came 55 minutes after the job ended, inside the hour its evidence is kept.
    const ended = await rootOf(rootId);
    const span =
      (ended.deliveredAt?.getTime() ?? 0) - (ended.finishedAt?.getTime() ?? 0);
    expect(span).toBeGreaterThanOrEqual(55 * 60_000);
    expect(span).toBeLessThan(60 * 60_000);
    expect((await resultRow(rootId))?.attempt?.tries).toBe(7);
    expect(heardOnTelegram(who, `The answer ${tag} is on its page`)).toBe(0);
    expect(counted("result.lost", { channel: "telegram" })).toBe(1);
    expect(faults).toHaveLength(0);
  });

  it("keeps no word of theirs on the attempt, only codes, places and ids", async () => {
    const rows = await database
      .select({ attempt: conversationMessages.attempt })
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.direction, "out"),
          eq(conversationMessages.channel, "telegram")
        )
      );
    const written = rows.map(({ attempt }) => JSON.stringify(attempt ?? {}));
    expect(written.length).toBeGreaterThan(0);
    for (const one of written) {
      expect(one).not.toMatch(/answer|others for|page/iu);
    }
  });
});
