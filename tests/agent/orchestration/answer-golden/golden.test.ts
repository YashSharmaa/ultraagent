/**
 * The answer golden (plan A, step M0 of "One answer carried whole"): a byte replay of a job's answer, from its workers' hand-back to what
 * our Telegram and iMessage adapters put on the wire. Each case in `cases.ts` seeds a finished job
 * on real SQL (PGlite with the tree's schema) and runs the real fan-in, result delivery, senders
 * and channel adapters against the fake Bot API and the fake Linq over real sockets. The record
 * (`record.ts`) holds every vendor call's body and files in send order, every transcript row the
 * case wrote (status, words, cut, offer and attempt, read back through their sealed columns), every
 * file the job made beside the link it went by, its reactions apart from the answer's order, the
 * ledger's calls by kind, the second look's queued input, the failures counted and the registered
 * prompt ids the model was asked.
 * Each is compared with its committed `golden/<case>.json`, byte for byte; every later round of the
 * stage keeps them identical or names each difference.
 *
 * Nothing is left to chance: the model port answers only what a case scripts, by registered prompt
 * id, and a call it did not script fails that case with the id; `Date` is fixed; `randomUUID` and
 * `randomBytes` are counters. Re-record, after a change meant to move bytes, with
 *
 *   ANSWER_GOLDEN_RECORD=1 pnpm test:answer-golden
 *
 * and read the diff of `golden/` before it is committed. Without it a missing golden fails.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type * as Crypto from "node:crypto";
import type * as Proactive from "@agent/lib/messaging/proactive";
import type * as Messaging from "@db/services/messaging";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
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
import controlPlane from "@config/control-plane";
import { agentAppsCopy } from "@config/copy";
import { recipeSpecSchema } from "@core/compute/recipes";
import { fillName } from "@core/turn/entry";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import type { AuditEventInput } from "@core/audit/events";
import type { ChannelPort } from "@core/ports/channel";
import type { CompleteRequest, DecideRequest } from "@core/ports/llm";
import { workerKinds } from "@core/orchestration/kinds";
import { createLinqPort } from "@adapters/channel/linq-imessage/port";
import { createTelegramPort } from "@adapters/channel/telegram/port";
import { channelIdentities, conversationMessages } from "@db/schema/messaging";
import { offers, resultSets } from "@db/schema/errands";
import { madeFiles } from "@db/schema/files";
import { backgroundTasks } from "@db/schema/tasks";
import { createMadeFile } from "@db/services/files";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  readConversationTurn,
  storeInboundMessage,
} from "@db/services/messaging";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { moveTask, saveEvidence, saveTaskReport } from "@db/services/tasks";
import { fakeWebhookSecret, startFakeLinq } from "@tests/helpers/fake-linq";
import type { FakeLinq } from "@tests/helpers/fake-linq";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { plantedWords } from "@tests/helpers/kept-words";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { seedRegistry } from "@tests/helpers/prompts";
import { cases } from "./cases";
import type { GoldenCase, Made, Script } from "./cases";
import { proactiveCases } from "./proactive-cases";
import type { ProactiveCase } from "./proactive-cases";
import { chatCases } from "./chat-cases";
import type { ChatCase } from "./chat-cases";
import { goldenText, recordOf, wireBody } from "./record";
import type { WireCall } from "./record";

/** The fixed instant every case runs at: a weekday afternoon in the US and morning in Sydney. */
const fixedNow = Date.parse("2026-12-01T23:00:00.000Z");

interface State {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
  telegram?: ChannelPort;
  linq?: ChannelPort;
  /** The prefix of this run's minted ids, so a case run twice never meets its own rows. */
  run: number;
  minted: number;
  script: Script;
  /** Each complete call's replies left, by prompt id. */
  left: Map<string, string[]>;
  asked: string[];
  unscripted: string[];
  wire: WireCall[];
  /** Calls made inside a reaction, which goes beside the answer and never in its order. */
  reactions: WireCall[];
  /** What the answer path asked the audit ledger for, by kind. */
  ledger: ReturnType<typeof ledgerEntry>[];
  failures: Record<string, string>[];
  secondLookSkips: string[];
  features?: Readonly<Record<string, boolean>> | undefined;
  /** The running case lists a clean content screen (`GoldenCase.screened`). */
  screened: boolean;
  /**
   * Every result send and turn write still running: a caller that starts one and does not wait on
   * it (an agent's request notice, an app's errand notice, a reply's `first_bubbles` tag) is waited
   * for before its record is taken.
   */
  sending: Set<Promise<unknown>>;
}

const state = vi.hoisted((): State => ({
  run: 0,
  minted: 0,
  script: {},
  left: new Map(),
  asked: [],
  unscripted: [],
  wire: [],
  reactions: [],
  ledger: [],
  failures: [],
  secondLookSkips: [],
  screened: false,
  sending: new Set(),
}));

// Every id and token this file's modules mint is a counter, scoped to the case's run.
vi.mock("node:crypto", async (importOriginal) => {
  const real = await importOriginal<typeof Crypto>();
  const mintedUuid = () => {
    state.minted += 1;
    const run = state.run.toString(16).padStart(8, "0");
    const n = state.minted.toString(16).padStart(12, "0");
    return `${run}-0000-4000-8000-${n}` as const;
  };
  const randomBytes = (size: number) => {
    state.minted += 1;
    const bytes = Buffer.alloc(size);
    for (let at = 0; at < size; at += 1) {
      bytes[at] = (state.run * 31 + state.minted * 7 + at) % 256;
    }
    return bytes;
  };
  return {
    ...real,
    default: { ...real, randomUUID: mintedUuid, randomBytes },
    randomUUID: mintedUuid,
    randomBytes,
  };
});
vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
  // A reply's bubbles are counted beside it (outbound's `countUsage`); the count is no byte sent.
  usageMeter: { note: () => undefined },
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
// The real result send, its promise only noted, so a send its caller does not wait on is waited for.
vi.mock("@agent/lib/messaging/proactive", async (importOriginal) => {
  const real = await importOriginal<typeof Proactive>();
  return {
    ...real,
    deliverWorkResult: (
      ...args: Parameters<typeof real.deliverWorkResult>
    ): ReturnType<typeof real.deliverWorkResult> => {
      const out = real.deliverWorkResult(...args);
      state.sending.add(out);
      void out.finally(() => state.sending.delete(out)).catch(() => undefined);
      return out;
    },
  };
});
// The real turn write, its promise noted the same way: a reply's `first_bubbles` tag is written by
// one nobody waits on (outbound's `markFirstBubble`), and a chat record ends with the turn's tags.
vi.mock("@db/services/messaging", async (importOriginal) => {
  const real = await importOriginal<typeof Messaging>();
  return {
    ...real,
    recordTurnProgress: (
      ...args: Parameters<typeof real.recordTurnProgress>
    ): ReturnType<typeof real.recordTurnProgress> => {
      const out = real.recordTurnProgress(...args);
      state.sending.add(out);
      void out.finally(() => state.sending.delete(out)).catch(() => undefined);
      return out;
    },
  };
});

const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");
const core = await import("@core/orchestration/fan-in");
// The callers of a result outside jobs (R2), each imported as production imports it.
const { sendSignInCode } = await import("@agent/lib/account/web");
const { takeRequest } = await import("@agent/lib/a2a/inbound");
const { deliverWorkResult, reachPerson } =
  await import("@agent/lib/messaging/proactive");
const { deliverRecipeMade } =
  await import("@agent/lib/compute/recipe-delivery");
const { ranLine } = await import("@agent/lib/compute/recipe-runs");
// A chat turn's reply (R2), from the model's words to the wire, outside eve's runtime.
const { deliverText } = await import("@agent/lib/messaging/outbound");
const { keepMadeFile, sendMadeFile } =
  await import("@agent/lib/documents/files");
// The stand-in composition, typed as production's, for a tool's own call into its stack: read
// through the module each time, since the case's composition is set after this import.
const production = await import("@compose/production");

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

// The one switch that writes the goldens, from the shell that runs the file, as tests/setup-env.ts
// reads its own.
// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- What the shell switched on.
const recording = process.env.ANSWER_GOLDEN_RECORD === "1";
const goldenFolder = new URL("golden/", import.meta.url);

const client = new PGlite();
const database = drizzle(client);
const token = "777047:answer-golden-token";
const blobs = new Map<string, Uint8Array>();

let fake: FakeTelegram;
let linq: FakeLinq;
let resetting: Server;
let resetOrigin = "";

/** The variables that move a link's host: each blank in every case, so the shell's never reach a byte. */
const originVariables = [
  "PUBLIC_FILES_ORIGIN",
  "LIVE_TUNNEL",
  "WEB_APP_ORIGIN",
  "INGRESS_EDGE",
  "EVE_NEXT_PRODUCTION_ORIGIN",
] as const;

/** The person's own message a job answers, as its root keeps it, by channel. */
const askedMessageIds = {
  telegram: "4242",
  imessage: "asked-message-4242",
} as const;

/** Inside a reaction: the channel call a production path starts and does not wait on (markDone). */
const reacting = new AsyncLocalStorage<true>();
/** Every reaction still running, so a case's record holds all it started and no other's. */
const inflight = new Set<Promise<unknown>>();

/**
 * A channel port whose reactions are waited for before a case's record is taken, their own vendor
 * calls kept apart from the answer's order: production starts one (markDone) and never waits on
 * it, so it lands when it lands. Every other call on the answer path is awaited where it is made.
 */
function settled(port: ChannelPort): ChannelPort {
  const beside = <T>(start: () => Promise<T>) => {
    const out = reacting.run(true, start);
    inflight.add(out);
    void out.finally(() => inflight.delete(out)).catch(() => undefined);
    return out;
  };
  return {
    ...port,
    acknowledge: (...args) => beside(() => port.acknowledge(...args)),
    // A reply's typing stops beside it, never waited on (outbound's `stopTyping`).
    stopWorking: (...args) => beside(() => port.stopWorking(...args)),
  };
}

/** A fault waiting on the next call of a method, once. */
const faults: { method: string; how: "land_then_reset" }[] = [];

function urlOf(input: Parameters<typeof fetch>[0]) {
  return input instanceof Request ? input.url : input.toString();
}

async function noted(
  to: WireCall["to"],
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined
) {
  const url = new URL(urlOf(input));
  const path = url.pathname.replace(`/bot${token}`, "/bot<token>");
  const { body, files } = await wireBody(init);
  (reacting.getStore() ? state.reactions : state.wire).push({
    to,
    method: init?.method ?? "GET",
    path: `${path}${url.search}`,
    body,
    files,
  });
}

const telegramFetch: typeof fetch = async (input, init) => {
  await noted("telegram", input, init);
  const method = urlOf(input).split("/").at(-1) ?? "";
  const at = faults.findIndex((fault) => fault.method === method);
  const fault = at === -1 ? undefined : faults.splice(at, 1)[0];
  if (fault?.how === "land_then_reset") {
    // Telegram took it and the answer never came back: it landed, and nobody here knows.
    await (await fake.fetch(input, init)).text();
    return fetch(`${resetOrigin}/reset`, init);
  }
  return fake.fetch(input, init);
};

const linqFetch: typeof fetch = async (input, init) => {
  await noted("linq", input, init);
  return linq.fetch(input, init);
};

/** The model port: only what the case scripted, by registered prompt id. */
const llm = {
  complete: async (request: CompleteRequest) => {
    const first = request.messages.find((message) => message.role === "system");
    const id =
      first?.role === "system" ? (first.content[0]?.text.id ?? "") : "";
    const key = id === "" ? "<no system text>" : id;
    state.asked.push(`complete ${key}`);
    const left = state.left.get(key) ?? [
      ...(state.script.complete?.[key] ?? []),
    ];
    state.left.set(key, left);
    const text = left.shift();
    if (text === undefined) {
      state.unscripted.push(`complete ${key}`);
      throw new Error(`The golden case did not script ${key}.`);
    }
    return {
      text,
      toolCalls: [],
      finishReason: "stop" as const,
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    };
  },
  decide: async (request: DecideRequest) => ({
    answers: request.questions.map((question) => {
      const key = question.prompt.id;
      state.asked.push(`decide ${key}`);
      const answer = state.script.decide?.[key];
      if (answer === undefined) {
        state.unscripted.push(`decide ${key}`);
        throw new Error(`The golden case did not script ${key}.`);
      }
      return { id: question.id, ...answer };
    }),
    // Answered as production's first arm answers (`armsCounted`): a question counted only from it
    // (the figure question's working) is read, never dropped for an arm nobody named.
    answeredBy: "typesafe",
  }),
};

/** A screen that holds nothing it reads, as a guard that found no attack answers. */
const cleanScreen = {
  screen: async () => ({
    status: "clean" as const,
    windows: [],
    canonicalWindows: [],
    ms: 1,
    model: undefined,
    unreadBecause: [],
  }),
};

/** The control plane, with the running case's feature switches over its markets' own. */
function planeOfCase() {
  const features = state.features;
  if (features === undefined) return controlPlane;
  return {
    ...controlPlane,
    markets: Object.fromEntries(
      Object.entries(controlPlane.markets).map(([id, market]) => [
        id,
        { ...market, features: { ...market.features, ...features } },
      ])
    ),
  };
}

/** People on iMessage are in their own market, so each market's stack names one channel. */
const linqMarket = "au";

beforeAll(async () => {
  vi.useFakeTimers({ now: fixedNow, toFake: ["Date"] });
  await applyTreeSchema(client, database);
  state.database = database;
  fake = await startFakeTelegram(token);
  linq = await startFakeLinq({ apiKey: "test-linq-key" });
  resetting = createServer((request) => {
    request.on("data", () => undefined);
    request.on("end", () => {
      request.socket.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    resetting.listen(0, "127.0.0.1", resolve);
  });
  resetOrigin = `http://127.0.0.1:${String(z.object({ port: z.number() }).parse(resetting.address()).port)}`;
  state.telegram = settled(
    createTelegramPort({
      env: { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET_TOKEN: "s" },
      fetch: telegramFetch,
      now: () => Date.now(),
      routeFor: () => {
        throw new Error("A channel has no model route.");
      },
    })
  );
  state.linq = settled(
    createLinqPort({
      env: {
        LINQ_API_KEY: "test-linq-key",
        LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
      },
      fetch: linqFetch,
      now: () => Date.now(),
      routeFor: () => {
        throw new Error("A channel has no model route.");
      },
    })
  );
  state.composition = {
    get prompts() {
      return seedRegistry;
    },
    source: { effective: () => Promise.resolve({ plane: planeOfCase() }) },
    stackFor: (market: string) => ({
      channel: market === linqMarket ? state.linq : state.telegram,
      blob: {
        get: (key: string) => Promise.resolve(blobs.get(key)),
        put: (key: string, bytes: Uint8Array) => {
          blobs.set(key, bytes);
          return Promise.resolve();
        },
        delete: (key: string) => {
          blobs.delete(key);
          return Promise.resolve();
        },
      },
      // No page is read again here, as where the reader cannot reach it.
      pageRead: {
        read: () => Promise.reject(new Error("No page is read in the golden.")),
      },
      llm,
      // The content screen at the port, clean, only for a case that lists it (`screened`), so each
      // reading behind it is asked; every other case has none listed and its reads go unscreened.
      contentScreen: state.screened ? cleanScreen : undefined,
      connectorFor: () => ({ unaskable: async () => [] }),
    }),
    ledger: {
      require: (entry: AuditEventInput) => {
        state.ledger.push(ledgerEntry("require", entry));
        return Promise.resolve();
      },
      record: (entry: AuditEventInput) => {
        state.ledger.push(ledgerEntry("record", entry));
        return Promise.resolve();
      },
    },
    meter: { flush: () => Promise.resolve() },
    telemetry: {
      metric: (
        name: string,
        _value: number,
        labels: Record<string, string>
      ) => {
        if (name === "ops.failure") {
          state.failures.push({
            type: labels.type ?? "",
            tag: labels.error_tag ?? "",
          });
        }
        if (name.startsWith("second_look.")) {
          state.secondLookSkips.push(
            `${name} ${labels.reason ?? labels.state ?? ""}`
          );
        }
      },
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  };
}, 120_000);

afterAll(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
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
});

/** A ledger entry by kind, as the record keeps it: what it is and its key, never its subject's hash. */
function ledgerEntry(call: "require" | "record", entry: AuditEventInput) {
  return {
    call,
    type: entry.type,
    effectClass: entry.effectClass ?? null,
    reasonCode: entry.reasonCode ?? null,
    dedupeKey: entry.dedupeKey ?? null,
  };
}

/**
 * A run's seed, from the case's name and never from the order the cases ran in, so a shuffled run
 * mints the same ids: FNV-1a, 32 bits.
 */
function seedOf(name: string) {
  let hash = 0x81_1c_9d_c5;
  for (const char of name) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash;
}

/** Someone on Telegram or iMessage who is let in, an adult, and told what this is. */
async function person(channel: GoldenCase["channel"]) {
  const tag = String(1_000_000 + (state.run % 1_000_000));
  const externalId = channel === "telegram" ? tag : `+1202555${tag}`;
  const market = channel === "imessage" ? linqMarket : "us";
  const { identity } = await provisionChannelIdentity(database, {
    channel,
    externalId,
    market,
    method: "channel_sender",
    syntheticEmail: `golden-${tag}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({
      disclosedAt: new Date(Date.now() - 60 * 60_000),
      ageStatus: "adult",
      ageMethod: "self_declare",
    })
    .where(eq(channelIdentities.userId, identity.userId));
  const chat = channel === "telegram" ? externalId : `chat-${tag}`;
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

/** What a job's tools made, kept as they keep it. */
async function keep(who: Person, taskId: string, made: Made, at: number) {
  const id = randomUUID();
  const base = {
    id,
    conversationId: who.conversationId,
    userId: who.userId,
    market: who.market,
    taskId,
    blobKey: `made/${id}`,
    expiresAt: new Date(at + 86_400_000),
  };
  const bytes = new TextEncoder().encode(
    `made ${made.as} ${made.as === "card" ? made.heading : made.title}`
  );
  blobs.set(`made/${id}`, bytes);
  const row: Parameters<typeof createMadeFile>[1] =
    made.as === "card"
      ? {
          ...base,
          bytes: bytes.byteLength,
          kind: "image",
          format: "png",
          name: "options.png",
          mediaType: "image/png",
          title: [
            made.heading,
            ...made.picks.map(
              ({ title, url }, index) =>
                `${String(index + 1)}. ${title}\n${url}`
            ),
          ].join("\n"),
          page: {
            checkedAt: at,
            sources: made.picks.map(({ title, url, pictured }) => ({
              title,
              url,
              pictured,
            })),
          },
        }
      : made.as === "photo"
        ? {
            ...base,
            bytes: bytes.byteLength,
            kind: "image",
            format: "png",
            name: "photo.png",
            mediaType: "image/png",
            title: made.title,
            page: {
              checkedAt: at,
              sources: [{ title: made.title, url: made.url }],
            },
          }
        : made.as === "page"
          ? {
              ...base,
              bytes: bytes.byteLength,
              kind: "page",
              format: "pdf",
              name: "page.json",
              mediaType: "application/pdf",
              title: made.title,
            }
          : {
              ...base,
              bytes: bytes.byteLength,
              kind: "document",
              format: made.format,
              name: made.name,
              mediaType: made.mediaType,
              title: made.title,
            };
  await createMadeFile(database, row);
}

/** The case's job, finished and judged as its worker handed it back. */
async function finishedJob(who: Person, golden: GoldenCase) {
  const { worker } = golden;
  const id = randomUUID();
  const spec = workerKinds[worker.kind];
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
    originMessageId: askedMessageIds[who.channel],
    kind: worker.kind,
    label: worker.label,
    request: worker.request,
    assignment: worker.request,
    asked:
      worker.asked === undefined
        ? undefined
        : plantedWords([{ framed: "person", words: worker.asked }]),
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(at + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
    createdAt: new Date(at - 60_000),
  });
  await moveTask(database, { taskId: id, to: "running", now: at });
  for (const made of worker.made ?? []) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- In the order the tools made them.
    await keep(who, id, made, at);
  }
  if (worker.evidence !== undefined) {
    await saveEvidence(database, { taskId: id, items: worker.evidence });
  }
  if (worker.stop !== undefined) {
    // Stopped at its limit with nothing handed back: no report, nothing judged.
    await moveTask(database, {
      taskId: id,
      to: "failed",
      now: at,
      stopReason: worker.stop,
    });
    return id;
  }
  const claims = worker.kept.map(({ text, evidence }) => ({
    text,
    evidence: [...(evidence ?? [])],
  }));
  const report: Parameters<typeof saveTaskReport>[1]["report"] = {
    claims,
    could_not_check: [...(worker.couldNotCheck ?? [])],
  };
  if (worker.pick !== undefined) {
    report.pick = {
      choice: worker.pick.choice,
      reason: "It fits best.",
      rests_on: [...worker.pick.restsOn],
    };
  }
  if (worker.compared !== undefined) {
    report.compared = {
      columns: [...worker.compared.columns],
      rows: worker.compared.rows.map(({ cells, claim }) => ({
        cells: [...cells],
        claim,
      })),
    };
  }
  await saveTaskReport(database, { taskId: id, report });
  await moveTask(database, { taskId: id, to: "judging", now: at });
  await moveTask(database, {
    taskId: id,
    to: worker.ended ?? "done",
    now: at,
    verdict: "pass",
    judged: {
      kept: claims,
      hedged: (worker.hedged ?? []).map((text) => ({ text, evidence: [] })),
      marked: false,
      incomplete: worker.incomplete ?? false,
      couldNotCheck: [...(worker.couldNotCheck ?? [])],
      question: worker.question,
      honest: false,
      lead: worker.lead,
    },
  });
  return id;
}

/**
 * A run begun afresh: its ids seeded by `seed`, its script and switches the case's, the clock at
 * the fixed instant, every link host blank, and nothing asked, sent or counted yet. What an earlier
 * run left going (a case that failed before it waited) ends first, under that run's state, so it
 * never lands in this run's record.
 */
async function begin(
  seed: string,
  golden: Pick<GoldenCase, "script" | "features" | "screened">
) {
  await allSettled();
  state.run = seedOf(seed);
  state.minted = 0;
  state.script = golden.script;
  state.left = new Map();
  state.asked = [];
  state.unscripted = [];
  state.wire = [];
  state.reactions = [];
  state.ledger = [];
  state.failures = [];
  state.secondLookSkips = [];
  state.features = golden.features;
  state.screened = golden.screened === true;
  vi.setSystemTime(fixedNow);
  for (const name of originVariables) vi.stubEnv(name, "");
}

/**
 * One case, run on the real path, as its record. `seed` names the run's ids; a case run a second
 * time in this database takes another, since its first run's rows are still here.
 */
async function replay(golden: GoldenCase, seed = golden.name) {
  await begin(seed, golden);
  const who = await person(golden.channel);
  const rootId = await finishedJob(who, golden);
  if (golden.fault) faults.push({ ...golden.fault });
  await deliverIfFinished(rootId);
  await allSettled();
  if (golden.retake) {
    // The retry comes back for it after its wait (RW1), on the same fixed clock moved on.
    vi.setSystemTime(fixedNow + 16 * 60_000);
    await deliverIfFinished(rootId);
    await allSettled();
  }
  const [root] = await database
    .select({ secondLook: backgroundTasks.secondLook })
    .from(backgroundTasks)
    .where(eq(backgroundTasks.id, rootId));
  return runRecord(golden.script, who, {
    named: { root: rootId, asked: askedMessageIds[who.channel] },
    own: {
      secondLook: jsonValueSchema.parse(
        root?.secondLook ?? { notQueued: state.secondLookSkips }
      ),
    },
  });
}

/** A file a recipe's run made, kept as its run keeps one: theirs, with no job, for a day. */
async function keepRunFile(
  who: Person,
  made: Extract<ProactiveCase["drive"], { as: "recipe-run" }>["made"][number]
) {
  const id = randomUUID();
  const bytes = new TextEncoder().encode(
    `driver,amount\nAsha Kerr,${String(made.title.length * 37)}.50\n`
  );
  blobs.set(`made/${id}`, bytes);
  await createMadeFile(database, {
    id,
    conversationId: who.conversationId,
    userId: who.userId,
    market: who.market,
    blobKey: `made/${id}`,
    expiresAt: new Date(Date.now() + 86_400_000),
    bytes: bytes.byteLength,
    kind: "document",
    format: made.format,
    name: made.name,
    mediaType: made.mediaType,
    title: made.title,
  });
  return { id, title: made.title, kind: "file" as const };
}

/** The caller's own call, made as it makes it, and what it was answered. */
async function driveCaller(
  drive: ProactiveCase["drive"],
  who: Person,
  key: string
) {
  if (drive.as === "sign-in-code") {
    return sendSignInCode({
      userId: who.userId,
      attemptId: key,
      code: drive.code,
      minutes: drive.minutes,
    });
  }
  if (drive.as === "agent-request") {
    return takeRequest(
      {
        userId: who.userId,
        market: who.market,
        subjectHash: "golden-subject",
        blocked: [],
        bots: [],
        handle: "golden-handle",
      },
      drive.peerOrigin,
      {
        messageId: key,
        contextId: undefined,
        text: drive.words,
        skill: undefined,
      }
    );
  }
  if (drive.as === "app-asks-to-connect") {
    // As `askInChat` makes its one call (agent/channels/oauth.ts).
    return deliverWorkResult({
      conversationId: who.conversationId,
      key: `mcp-consent:${key}:${String(Date.now())}`,
      text: fillName(planeOfCase(), agentAppsCopy.chatAsk).replaceAll(
        "{{host}}",
        drive.host
      ),
      requestedAt: Date.now(),
      link: { label: agentAppsCopy.chatAskLink, url: drive.link },
    });
  }
  if (drive.as === "reach") {
    // As a routine's report and a watch's brief call it: at a time they named (N12, NL13).
    return reachPerson({
      kind: "report",
      conversationId: who.conversationId,
      key: drive.key,
      text: drive.text,
      askedForThisTime: true,
      requestedAt: Date.now() - 86_400_000,
      whole: drive.whole,
    });
  }
  // As `runAndAnswer` and `rerunStranded` make their two calls, after the run kept its files.
  const made: Awaited<ReturnType<typeof keepRunFile>>[] = [];
  for (const file of drive.made) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- In the order the run made them.
    made.push(await keepRunFile(who, file));
  }
  const runKey = `manual:turn-${key}:call-1`;
  const reached = await deliverWorkResult({
    conversationId: who.conversationId,
    key: runKey,
    text: ranLine({
      spec: recipeSpecSchema.parse(drive.spec),
      figures: drive.figures,
      held: [],
      made: made.length,
    }),
    requestedAt: Date.now(),
  });
  return {
    reached,
    sentFiles:
      "outcome" in reached && reached.outcome === "sent"
        ? await deliverRecipeMade({
            conversationId: who.conversationId,
            made,
            key: runKey,
            subjectHash: "golden-subject",
            now: Date.now(),
          })
        : 0,
  };
}

/**
 * One proactive result outside a job, run on its caller's real path as its record (R2). The
 * caller's own id (a sign-in attempt, an agent's message, a run's key) is the run's first minted
 * id, named `<key>`; what the caller was answered is kept too, as `returned`.
 */
async function replayProactive(golden: ProactiveCase, seed = golden.name) {
  await begin(seed, golden);
  const who = await person(golden.channel);
  const key = randomUUID();
  const returned = await driveCaller(golden.drive, who, key);
  // The result sends still going as the caller came back: those only the harness waits for.
  const unwaited = state.sending.size;
  await allSettled();
  const kept = await runRecord(golden.script, who, {
    named: { key },
    // As JSON writes it: a task's time as its ISO text.
    own: {
      returned: jsonValueSchema.parse(JSON.parse(JSON.stringify(returned))),
    },
  });
  return { ...kept, unwaited };
}

/**
 * One chat turn's reply, run on outbound's real path as its record (R2): their message stored and
 * claimed by the turn, the turn opened as the webhook opens it, any file a tool sent as the turn's
 * answer sent first, then the model's words handed to `deliverText` as eve hands them. The turn's
 * key is the run's first minted id, named `<turn>`; its tags close the record, since they say what
 * the path decided where nothing went (a reply dropped, held or folded).
 */
async function replayChat(golden: ChatCase, seed = golden.name) {
  await begin(seed, golden);
  const who = await person(golden.channel);
  const turnKey = randomUUID();
  const asked = askedMessageIds[who.channel];
  const inbound = await storeInboundMessage(database, {
    conversationId: who.conversationId,
    channel: who.channel,
    // The run's own event, so no case meets another's message (one per channel and event id).
    providerEventId: `event-${turnKey}`,
    providerMessageId: asked,
    body: golden.asked,
  });
  if (inbound.duplicate)
    throw new Error("The case's message was stored before.");
  await claimBurst(database, {
    conversationId: who.conversationId,
    throughId: inbound.id,
    claimKey: turnKey,
  });
  await openConversationTurn(database, {
    turnKey,
    conversationId: who.conversationId,
    market: who.market,
    stages: {},
    tags: {},
  });
  const turn: TurnAttributes = {
    channel: who.channel,
    conversationId: who.conversationId,
    conversation: {
      channel: who.channel,
      conversationId: who.chat,
      deliveryHint:
        who.channel === "imessage"
          ? `imessage|dm|${who.externalId}`
          : undefined,
    },
    market: who.market,
    route: golden.route,
    turnKey,
    inboundId: inbound.id,
    subjectHash: "golden-subject",
    dangerRead: true,
    threadTo: asked,
  };
  if (golden.file !== undefined) {
    // As make_document keeps and sends its file, the turn's answer (MG4).
    const stack = production.productionComposition.stackFor(who.market);
    const ctl = {
      market: who.market,
      signal: AbortSignal.timeout(60_000),
      correlationHash: turn.subjectHash,
    };
    const file = {
      name: golden.file.name,
      mediaType: golden.file.mediaType,
      bytes: new TextEncoder().encode(golden.file.text),
      format: "csv",
    };
    const kept = await keepMadeFile({
      stack,
      ctl,
      conversationId: who.conversationId,
      userId: who.userId,
      market: who.market,
      kind: "document",
      file,
      title: golden.file.title,
    });
    await sendMadeFile({
      stack,
      ctl,
      conversation: turn.conversation,
      file,
      kept,
      caption: golden.file.caption,
      idempotencyKey: `${turnKey}:file:call-1`,
      answers: { turnKey, tool: "make_document" },
      toStore: true,
    });
  }
  await deliverText(turn, {
    partId: "p",
    phase: "reply",
    text: golden.reply,
    actions: golden.actions,
  });
  await allSettled();
  const row = await readConversationTurn(database, turnKey);
  return runRecord(golden.script, who, {
    named: { turn: turnKey, asked },
    own: { turn: row?.tags ?? null },
  });
}

/**
 * What a run left, as its record: the wire, the person's transcript, the offers and result sets
 * kept for it, the files made in it beside their links, its reactions, the ledger's calls, the
 * prompt ids asked, then what only its family has (a job's second look, what a caller was
 * answered, a turn's tags), and the failures counted, so a job's record keeps the order its goldens
 * were written in.
 */
async function runRecord(
  script: Script,
  who: Person,
  input: {
    readonly named: Readonly<Record<string, string>>;
    readonly own: Readonly<Record<string, JsonValue>>;
  }
) {
  const rows = await database
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, who.conversationId))
    .orderBy(asc(conversationMessages.id));
  const offered = await database
    .select({
      source: offers.source,
      action: offers.action,
      label: offers.label,
      line: offers.line,
      tool: offers.tool,
      slots: offers.slots,
      picks: offers.picks,
      pick: offers.pick,
      messageKey: offers.messageKey,
      state: offers.state,
      expiresAt: offers.expiresAt,
    })
    .from(offers)
    .where(eq(offers.conversationId, who.conversationId))
    .orderBy(asc(offers.createdAt), asc(offers.line));
  const sets = await database
    .select({
      action: resultSets.action,
      label: resultSets.label,
      picks: resultSets.picks,
      pick: resultSets.pick,
      messageKey: resultSets.messageKey,
      expiresAt: resultSets.expiresAt,
    })
    .from(resultSets)
    .where(eq(resultSets.conversationId, who.conversationId))
    .orderBy(asc(resultSets.createdAt), asc(resultSets.label));
  const made = await database
    .select({
      id: madeFiles.id,
      kind: madeFiles.kind,
      name: madeFiles.name,
      title: madeFiles.title,
      mediaType: madeFiles.mediaType,
      linkTokenHash: madeFiles.linkTokenHash,
    })
    .from(madeFiles)
    .where(eq(madeFiles.conversationId, who.conversationId))
    // Ids are the run's counter, so this is the order they were made in.
    .orderBy(asc(madeFiles.id));
  // Each link the wire carried, by the hash its file keeps, so a button is tied to its file.
  const linked = new Map(
    [...JSON.stringify(state.wire).matchAll(fileLinkToken)].map(([, link]) => [
      createHash("sha256")
        .update(link ?? "")
        .digest("hex"),
      `/files/${link ?? ""}`,
    ])
  );
  const run = jsonValueSchema.parse({
    // The adapter asks who the bot is once a process, on whichever case comes first: not the answer.
    wire: state.wire.filter(({ path }) => !path.endsWith("/getMe")),
    messages: rows.map((row) => ({
      direction: row.direction,
      status: row.status,
      idempotencyKey: row.idempotencyKey,
      body: row.body,
      cutAt: row.cutAt,
      offer: row.offer ?? null,
      // What landed and how its first try was cut (RW1, OWN39): `attempt.cut` is a job's cut.
      attempt: row.attempt ?? null,
      providerMessageId: row.providerMessageId,
      laterProviderMessageIds: row.laterProviderMessageIds,
    })),
    offers: offered.map((row) =>
      Object.assign(row, { expiresAt: row.expiresAt.toISOString() })
    ),
    resultSets: sets.map((row) =>
      Object.assign(row, { expiresAt: row.expiresAt.toISOString() })
    ),
    made: made.map((file) => ({
      id: file.id,
      kind: file.kind,
      name: file.name,
      title: file.title,
      mediaType: file.mediaType,
      link:
        file.linkTokenHash === null
          ? null
          : (linked.get(file.linkTokenHash) ?? null),
    })),
    reactions: state.reactions,
    ledger: state.ledger,
    asked: state.asked,
    ...input.own,
    failures: state.failures,
  });
  return {
    record: recordOf(run, {
      chat: who.chat,
      person: who.externalId,
      user: who.userId,
      conversation: who.conversationId,
      ...input.named,
    }),
    unscripted: [...state.unscripted],
    unasked: unaskedOf(script),
  };
}

/** A made file's link token in a request's words, as madeFileUrl writes it. */
const fileLinkToken = /\/files\/([A-Za-z0-9_-]{43})/gu;

/** Every reaction, result send and turn write a case started, until none is left. */
async function allSettled() {
  while (inflight.size > 0 || state.sending.size > 0) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A settled call may start another.
    await Promise.allSettled([...inflight, ...state.sending]);
  }
}

/** What a case scripted and nothing asked: a stale script, which would name a decision it never holds. */
function unaskedOf(script: Script) {
  const asked = new Set(state.asked);
  return [
    ...Object.keys(script.complete ?? {}).map((id) => `complete ${id}`),
    ...Object.keys(script.decide ?? {}).map((id) => `decide ${id}`),
  ].filter((call) => !asked.has(call));
}

function goldenOf(name: string) {
  return new URL(`${name}.json`, goldenFolder);
}

/**
 * A case's record beside its golden: written first where the run records, and read back, or
 * undefined where none was ever recorded.
 */
function besideGolden(name: string, record: JsonValue) {
  const text = goldenText(record);
  const file = goldenOf(name);
  if (recording) writeFileSync(file, text);
  return {
    text,
    kept: existsSync(file) ? readFileSync(file, "utf8") : undefined,
  };
}

describe("the answer golden: a job's answer, byte for byte (plan A, M0)", () => {
  for (const golden of cases) {
    it(`${golden.name} (${golden.decisions.join(", ")})`, async () => {
      const { record, unscripted, unasked } = await replay(golden);
      expect(unscripted, "a model call the case did not script").toEqual([]);
      expect(unasked, "a scripted call nothing asked: a stale script").toEqual(
        []
      );
      const { text, kept } = besideGolden(golden.name, record);
      expect(kept, `no golden for ${golden.name}: record it`).toBeDefined();
      expect(text).toBe(kept);
    });
  }
});

describe("the answer golden: a proactive result outside a job, byte for byte (plan A, R2)", () => {
  for (const golden of proactiveCases) {
    it(`${golden.name} (${golden.decisions.join(", ")})`, async () => {
      const { record, unscripted, unasked } = await replayProactive(golden);
      expect(unscripted, "a model call the case did not script").toEqual([]);
      expect(unasked, "a scripted call nothing asked: a stale script").toEqual(
        []
      );
      const { text, kept } = besideGolden(golden.name, record);
      expect(kept, `no golden for ${golden.name}: record it`).toBeDefined();
      expect(text).toBe(kept);
    });
  }
});

describe("the answer golden: a chat turn's reply, byte for byte (plan A, R2)", () => {
  for (const golden of chatCases) {
    it(`${golden.name} (${golden.decisions.join(", ")})`, async () => {
      const { record, unscripted, unasked } = await replayChat(golden);
      expect(unscripted, "a model call the case did not script").toEqual([]);
      expect(unasked, "a scripted call nothing asked: a stale script").toEqual(
        []
      );
      const { text, kept } = besideGolden(golden.name, record);
      expect(kept, `no golden for ${golden.name}: record it`).toBeDefined();
      expect(text).toBe(kept);
    });
  }
});

describe("the answer golden sees what it must (plan A, M0)", () => {
  const [plain] = cases;
  if (plain === undefined) throw new Error("No cases.");

  it("is the same record when the same case runs again: no clock, id or order reaches a byte", async () => {
    const first = await replay(plain, `${plain.name} again 1`);
    const second = await replay(plain, `${plain.name} again 2`);
    expect(second.record).toEqual(first.record);
    expect(goldenText(first.record)).toBe(
      readFileSync(goldenOf(plain.name), "utf8")
    );
  });

  it("differs from its golden when one character of the path's words changes", async () => {
    const real = core.handBackBubbles;
    const spy = vi
      .spyOn(core, "handBackBubbles")
      .mockImplementation((input) =>
        real({ ...input, ending: input.ending?.replace(/\?$/u, "!") })
      );
    try {
      const { record } = await replay(plain, `${plain.name} changed`);
      expect(spy).toHaveBeenCalled();
      const text = goldenText(record);
      const golden = readFileSync(goldenOf(plain.name), "utf8");
      expect(text).not.toBe(golden);
      // One character, and only it: the question's mark, in the words sent and the words kept.
      expect(text.replaceAll("too!", "too?")).toBe(golden);
    } finally {
      spy.mockRestore();
    }
  });

  it("is the same record whatever link host the shell that runs it sets", async () => {
    const linked = cases.find(({ name }) => name === "full-answer-ranking");
    if (linked === undefined) throw new Error("No linked case.");
    vi.stubEnv("PUBLIC_FILES_ORIGIN", "https://files.other.example");
    vi.stubEnv("LIVE_TUNNEL", "cloudflared");
    const { record } = await replay(linked, `${linked.name} other host`);
    expect(goldenText(record)).toBe(
      readFileSync(goldenOf(linked.name), "utf8")
    );
  });

  it("carries a made document's words as its caption, in one message (OF1, MG5)", () => {
    const made = cases.find(({ name }) => name === "made-document-caption");
    const words = made?.script.complete?.["system/fan-in-compose"]?.[0];
    if (words === undefined) throw new Error("No scripted words.");
    const golden = z
      .object({
        wire: z.array(
          z.object({
            path: z.string(),
            body: z.object({ caption: z.string().optional() }),
          })
        ),
      })
      .parse(
        JSON.parse(readFileSync(goldenOf("made-document-caption"), "utf8"))
      );
    expect(golden.wire.map(({ path }) => path)).toEqual([
      "/bot<token>/sendDocument",
    ]);
    expect(golden.wire[0]?.body.caption?.startsWith(words)).toBe(true);
  });

  it("keeps each message's attempt, its cut included, and each made file beside its link", () => {
    const keptRecord = z.object({
      messages: z.array(z.object({ attempt: jsonValueSchema })),
      made: z.array(
        z.object({ name: z.string(), link: z.string().nullable() })
      ),
    });
    for (const { name } of [...cases, ...proactiveCases, ...chatCases]) {
      const golden = keptRecord.parse(
        JSON.parse(readFileSync(goldenOf(name), "utf8"))
      );
      const sent = readFileSync(goldenOf(name), "utf8");
      // Every link a button carried is tied to the file it opens.
      for (const [link] of sent.matchAll(/\/files\/<tok [a-z0-9]+-\d+>/gu)) {
        expect(
          golden.made.some((file) => file.link === link),
          `${name}: ${link} names no made file`
        ).toBe(true);
      }
      expect(golden.messages.length).toBeGreaterThan(0);
    }
    const cut = keptRecord.parse(
      JSON.parse(readFileSync(goldenOf("long-answer-cut"), "utf8"))
    );
    expect(JSON.stringify(cut.messages[0]?.attempt)).toContain('"cut"');
  });

  it("fails a case whose model call it did not script, naming the prompt id", async () => {
    const { unscripted } = await replay(
      { ...plain, script: { ...plain.script, complete: {} } },
      `${plain.name} unscripted`
    );
    expect(unscripted).toEqual(["complete system/fan-in-compose"]);
  });

  it("fails a case whose figure question it did not script, and its words do not go (CBF1)", async () => {
    const rephrase = cases.find(({ name }) => name === "depth-asked");
    const decide = rephrase?.script.decide;
    if (rephrase === undefined || decide === undefined) {
      throw new Error("No rephrased case.");
    }
    const { "question/own-records.claim-stated": _stated, ...rest } = decide;
    const { record, unscripted } = await replay(
      { ...rephrase, script: { ...rephrase.script, decide: rest } },
      `${rephrase.name} figure unscripted`
    );
    expect(unscripted).toContain("decide question/own-records.claim-stated");
    // Unread is no: the findings as they stood go, never the composed words.
    expect(goldenText(record)).not.toBe(
      readFileSync(goldenOf(rephrase.name), "utf8")
    );
  });

  it("names a scripted decision nothing asked: a stale script is never silently kept", async () => {
    const { unasked } = await replay(
      {
        ...plain,
        script: {
          ...plain.script,
          decide: {
            ...plain.script.decide,
            "question/own-records.claim-stated": {
              value: true,
              probability: 0.95,
            },
          },
        },
      },
      `${plain.name} stale`
    );
    expect(unasked).toEqual(["decide question/own-records.claim-stated"]);
  });
});

describe("the answer golden sees what it must (plan A, R2)", () => {
  const signIn = proactiveCases.find(
    ({ name }) => name === "proactive-sign-in-code"
  );
  const short = chatCases.find(({ name }) => name === "chat-short-reply");
  const held = chatCases.find(({ name }) => name === "chat-held-reply");
  if (signIn === undefined || short === undefined || held === undefined) {
    throw new Error("No R2 cases.");
  }

  it("is the same record when a proactive result or a chat reply runs again under other ids", async () => {
    for (const seed of ["again 1", "again 2"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One run at a time, as the cases run.
      const proactive = await replayProactive(signIn, `${signIn.name} ${seed}`);
      expect(goldenText(proactive.record)).toBe(
        readFileSync(goldenOf(signIn.name), "utf8")
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const chat = await replayChat(short, `${short.name} ${seed}`);
      expect(goldenText(chat.record)).toBe(
        readFileSync(goldenOf(short.name), "utf8")
      );
    }
  });

  it("differs from a proactive golden in exactly the byte its caller's input changed", async () => {
    if (signIn.drive.as !== "sign-in-code") throw new Error("Not a code.");
    const { record } = await replayProactive(
      { ...signIn, drive: { ...signIn.drive, code: "418208" } },
      `${signIn.name} changed`
    );
    const text = goldenText(record);
    const golden = readFileSync(goldenOf(signIn.name), "utf8");
    expect(text).not.toBe(golden);
    // The code as said, in the words sent and the words kept, and nothing else.
    expect(text.replaceAll("418 208", "418 207")).toBe(golden);
  });

  it("differs from a chat golden in exactly the byte the model's words changed", async () => {
    const { record } = await replayChat(
      { ...short, reply: short.reply.replace("5pm", "6pm") },
      `${short.name} changed`
    );
    const text = goldenText(record);
    const golden = readFileSync(goldenOf(short.name), "utf8");
    expect(text).not.toBe(golden);
    expect(text.replaceAll("6pm", "5pm")).toBe(golden);
  });

  it("differs from a chat golden when a reply the check held would go", async () => {
    const { record } = await replayChat(
      {
        ...held,
        script: {
          decide: {
            "question/chat-check.claims": { value: false, probability: 0.04 },
          },
        },
      },
      `${held.name} not held`
    );
    const sent = z
      .object({ wire: z.array(z.object({ path: z.string() })) })
      .parse(record);
    expect(sent.wire.map(({ path }) => path)).toEqual([
      "/bot<token>/sendMessage",
    ]);
    expect(goldenText(record)).not.toBe(
      readFileSync(goldenOf(held.name), "utf8")
    );
  });

  it("fails a chat case whose reading it did not script, naming the prompt id", async () => {
    const { unscripted } = await replayChat(
      { ...held, script: {} },
      `${held.name} unscripted`
    );
    expect(unscripted).toEqual(["decide question/chat-check.claims"]);
  });

  it("waits for a result its caller does not wait on: the agent's request notice is in its own run's record", async () => {
    const request = proactiveCases.find(
      ({ name }) => name === "proactive-agent-request"
    );
    if (request === undefined) throw new Error("No request case.");
    const { record, unwaited } = await replayProactive(
      request,
      `${request.name} waited`
    );
    // `takeRequest` came back with its notice still going (AGL16), so only the harness waited.
    expect(unwaited, "a send still running as its caller returned").toBe(1);
    const sent = z
      .object({ wire: z.array(z.object({ path: z.string() })) })
      .parse(record);
    expect(sent.wire.map(({ path }) => path)).toEqual([
      "/bot<token>/sendMessage",
    ]);
    expect(goldenText(record)).toBe(
      readFileSync(goldenOf(request.name), "utf8")
    );
  });

  it("differs from the morning brief's golden when the brief is not sent whole (WT9)", async () => {
    const brief = proactiveCases.find(
      ({ name }) => name === "proactive-morning-brief"
    );
    const drive = brief?.drive;
    if (brief === undefined || drive?.as !== "reach") {
      throw new Error("No brief case.");
    }
    const { whole: _whole, ...cut } = drive;
    const { record } = await replayProactive(
      { ...brief, drive: cut },
      `${brief.name} not whole`
    );
    const wire = z.object({
      wire: z.array(
        z.object({ path: z.string(), body: z.object({ text: z.string() }) })
      ),
    });
    const kept = readFileSync(goldenOf(brief.name), "utf8");
    // Whole, the brief is one message of its lines as written; put through the bubbles, it is
    // split into three (on Telegram, one message with each bubble set apart).
    expect(
      wire.parse(JSON.parse(kept)).wire.map(({ body }) => body.text)
    ).toEqual([drive.text]);
    const [split] = wire.parse(record).wire;
    expect(split?.body.text.split("\n\n")).toHaveLength(3);
    expect(goldenText(record)).not.toBe(kept);
  });
});
