/**
 * A turn's look back reads up to its own words, never their newer message (e2e-telegram 7B board,
 * gate of 2026-12-01): a request sent as the turn before it settled was read by that turn's look
 * back, seconds before the job it started existed, and kept as a loose end beside the job, so the
 * board said "1 waiting on you" after the job was done. The newer message is the next turn's to read,
 * once its work has started. Real SQL on PGlite and the real look back; a made-up model keeps a
 * loose end only for a request it was shown, as the live reading did.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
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
import * as Database from "@db";
import type { DecideAnswer, LlmMessage } from "@core/ports/llm";
import { productionComposition } from "@compose/production";
import { user } from "@db/schema/auth";
import { errands } from "@db/schema/errands";
import { backgroundTasks } from "@db/schema/tasks";
import { channelIdentities } from "@db/schema/messaging";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { workstreams } from "@db/schema/workstreams";
import { conversationMessages } from "@db/schema/messaging";
import { createErrand, markErrandEnded } from "@db/services/errands";
import {
  ensureConversation,
  reserveOutboundMessage,
  storeInboundMessage,
} from "@db/services/messaging";
import { accessScopeForUser } from "@shared/identity/access-scope";
import {
  handBackUnanswered,
  linesOfThisTurn,
  lookBackAfterTurn,
} from "@agent/lib/memory/open-loops";
import { messagingAuth } from "@agent/lib/messaging/attributes";

const client = new PGlite();
const database = drizzle(client);
const userId = "own-turn-person";
const { workspaceId } = accessScopeForUser(`better-auth:${userId}`);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
  await database.delete(backgroundTasks);
  await database.delete(workstreams);
  await database.delete(errands);
  await database.delete(channelIdentities);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
  await database
    .insert(user)
    .values({ id: userId, name: "n", email: `${userId}@channel.invalid` });
  await database.insert(workspaces).values({ id: workspaceId });
  await database.insert(workspaceMemberships).values({
    workspaceId,
    userId: `better-auth:${userId}`,
    role: "owner",
  });
  await database.insert(channelIdentities).values({
    channel: "telegram",
    externalId: "7900",
    userId,
    market: "in",
    method: "channel_sender",
    timezone: "Asia/Kolkata",
    timezoneSource: "stated",
    ageStatus: "adult",
  });
});

afterAll(async () => {
  await client.close();
});

/** A content screen that reads every text as clean, as the hosted guard does an ordinary label. */
const cleanScreen = {
  screen: () =>
    Promise.resolve({
      status: "clean" as const,
      windows: [],
      canonicalWindows: [],
      ms: 1,
      model: undefined,
      unreadBecause: [],
    }),
};

/** What the decision layer was shown when asked whether a loose end is a job's own ask. */
const sameAsked: string[] = [];

const changesOpenWork: readonly DecideAnswer[] = [
  { id: "changes_open_work", value: true, probability: 0.95 },
  { id: "how_they_like_it", value: "nothing", probability: 1 },
];

const newerRequest =
  "compare the savings account rates of SBI, HDFC Bank and ICICI Bank and tell me which pays most";

/** What the live reading kept from the newer request: a loose end on us, its job not yet started. */
const savingsLoop = JSON.stringify({
  open: [
    {
      title: "savings account rates",
      next: "Compare rates on the banks' websites and report which pays most",
      waiting_on: "us",
    },
  ],
  done: [],
  cancelled: [],
  learned: null,
});

const nothingOpen = JSON.stringify({
  open: [],
  done: [],
  cancelled: [],
  learned: null,
});

/** A transcript line as the look back reads it. */
function line(
  id: bigint,
  direction: "in" | "out",
  idempotencyKey: string | null = null
) {
  return { id, direction, idempotencyKey, body: String(id) };
}

/**
 * A made-up model that keeps the savings loose end only when the lines it was given hold it, and
 * says a loose end is a job's own ask only where `same` says so of what it was shown (OWN234).
 */
function madeUpModel(
  reply: (lines: string) => string = (lines) =>
    lines.includes("savings account rates of SBI") ? savingsLoop : nothingOpen,
  same: (shown: string) => boolean = () => false
) {
  const shown: string[] = [];
  const { promise: read, resolve: answered } =
    Promise.withResolvers<undefined>();
  // A look back that reads nothing asks no model: given 5 seconds, then read as done.
  setTimeout(() => {
    answered(undefined);
  }, 5_000);
  const llm = {
    decide: (request: {
      readonly input?: readonly LlmMessage[];
      readonly questions?: readonly { readonly id: string }[];
    }) => {
      const input = JSON.stringify(request.input ?? []);
      shown.push(input);
      const asked = (request.questions ?? []).filter(({ id }) =>
        id.startsWith("loose_end_same_")
      );
      if (asked.length > 0) {
        sameAsked.push(input);
        return Promise.resolve({
          answers: asked.map(({ id }) => ({
            id,
            value: same(input),
            probability: same(input) ? 0.95 : 0.05,
          })),
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        });
      }
      return Promise.resolve({
        answers: changesOpenWork,
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      });
    },
    complete: (request: { readonly messages?: unknown }) => {
      const lines = JSON.stringify(request.messages ?? []);
      shown.push(lines);
      answered(undefined);
      return Promise.resolve({
        text: reply(lines),
      });
    },
  };
  // SAFETY: only `llm.decide`, `llm.complete` and the content screen are read from a stack on this path.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A made-up stack for one look back.
  const stack = { llm, contentScreen: cleanScreen } as never;
  const stackFor = vi
    .spyOn(productionComposition, "stackFor")
    .mockReturnValue(stack);
  return {
    shown,
    read,
    restore: () => {
      stackFor.mockRestore();
    },
  };
}

describe("a turn's look back reads up to its own words", () => {
  it("keeps the lines up to the turn, this turn's own reply after, and nothing of theirs newer", () => {
    const rows = [
      line(17n, "in"),
      line(18n, "out", "turn-17:reply:run_1.0"),
      line(19n, "in"),
      line(20n, "out", "parking:1035"),
      line(26n, "in"),
      line(27n, "out", "turn-19:reply:run_2.0"),
      line(28n, "out", "turn-26:status"),
    ];
    expect(
      linesOfThisTurn(rows, { turnKey: "turn-19", inboundId: 19n }).map(
        ({ id }) => id
      )
    ).toEqual([17n, 18n, 19n, 20n, 27n]);
    // The newest turn reads everything, as before.
    expect(
      linesOfThisTurn(rows, { turnKey: "turn-26", inboundId: 26n })
    ).toEqual(rows);
  });

  it("reads nothing where its own message has gone from the lines and a newer one of theirs is there (OWN207)", () => {
    // More than the look back's lines came after turn-5's message before it settled: what it
    // could still see is ours alone beside their newer request, which is the next turn's. Before
    // OWN207 it read all of it, the savings request included.
    const rows = [
      line(17n, "in"),
      line(18n, "out", "turn-17:reply:run_1.0"),
      line(26n, "in"),
      line(27n, "out", "turn-5:reply:run_2.0"),
    ];
    expect(linesOfThisTurn(rows, { turnKey: "turn-5", inboundId: 5n })).toEqual(
      []
    );
    // With nothing newer of theirs, its lines are read whole, as before: all of them are its own
    // turn's or older.
    const itsOwn = [
      line(6n, "out", "turn-5:reply:run_1.0"),
      line(7n, "out", "turn-5:reply:run_1.1"),
    ];
    expect(
      linesOfThisTurn(itsOwn, { turnKey: "turn-5", inboundId: 5n })
    ).toEqual(itsOwn);
    // A turn that answers no message of theirs (a restart's, inbound 0) has nothing to cut at.
    expect(
      linesOfThisTurn(rows, { turnKey: "restart-1", inboundId: 0n })
    ).toEqual(rows);
  });

  it("reads a burst that was one turn whole, and a steered turn up to the message that steered it", () => {
    // Two quick messages answered as one turn: its message is the burst's last, so both are its own.
    const burst = [
      line(40n, "in"),
      line(41n, "in"),
      line(42n, "out", "turn-40:reply:run_1.0"),
    ];
    expect(
      linesOfThisTurn(burst, { turnKey: "turn-40", inboundId: 41n })
    ).toEqual(burst);
    // A message that steers a running turn hands the turn its own claims, so the look back at its
    // end reads up to it, with the reply keyed to it.
    const steered = [
      line(50n, "in"),
      line(51n, "in"),
      line(52n, "out", "turn-51:reply:run_1.0"),
    ];
    expect(
      linesOfThisTurn(steered, { turnKey: "turn-51", inboundId: 51n })
    ).toEqual(steered);
  });

  it("leaves an edit, or another member's message in a group, to the turn it starts", () => {
    // An edit arrives as a message of its own, with its own turn; so does another member's line in
    // a group, which waits for this turn to end. Neither is this turn's to keep work from.
    const rows = [
      line(60n, "in"),
      line(61n, "out", "turn-60:reply:run_1.0"),
      line(62n, "in"),
      line(63n, "out", "turn-60:file:call_1"),
      line(64n, "out", "turn-62:reply:run_1.0"),
    ];
    expect(
      linesOfThisTurn(rows, { turnKey: "turn-60", inboundId: 60n }).map(
        ({ id }) => id
      )
    ).toEqual([60n, 61n, 63n]);
    expect(
      linesOfThisTurn(rows, { turnKey: "turn-62", inboundId: 62n })
    ).toEqual(rows);
  });

  it("keeps no loose end from a request sent after the turn, which the next turn starts a job for", async () => {
    const thread = "7901";
    const conversationId = await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: thread,
      userId,
      market: "in",
    });
    const own = await storeInboundMessage(database, {
      conversationId,
      channel: "telegram",
      providerEventId: `e-${thread}`,
      providerMessageId: `m-${thread}`,
      body: "I parked here",
    });
    // Their next message lands as this turn settles, before the next turn has started its job.
    await storeInboundMessage(database, {
      conversationId,
      channel: "telegram",
      providerEventId: `e-${thread}-next`,
      providerMessageId: `m-${thread}-next`,
      body: newerRequest,
    });
    const model = madeUpModel();
    lookBackAfterTurn(
      // SAFETY: the look back reads the session's auth and id, its scope's key and its operation.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A turn's context, as far as it is read.
      {
        session: {
          auth: {
            current: messagingAuth({
              userId,
              channel: "telegram",
              conversationId,
              conversation: { channel: "telegram", conversationId: thread },
              market: "in",
              route: "chat",
              turnKey: `turn-${own.id.toString()}`,
              inboundId: own.id,
              subjectHash: "abcdefabcdefabcd",
            }),
            initiator: null,
          },
          id: `session-${thread}`,
        },
        memory: {
          scope: {
            key: "workstreams-key",
            namespace: "w",
            value: workspaceId,
          },
          slot: "w",
        },
        operationId: `op-${thread}`,
        abortSignal: new AbortController().signal,
      } as never,
      { userId: `better-auth:${userId}`, workspaceId }
    );
    await model.read;
    // Not waited for by a turn: given until an errand is written, or 3 seconds where none should be.
    const deadline = Date.now() + 3_000;
    /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
    while (Date.now() < deadline) {
      const written = await database
        .select({ id: errands.id })
        .from(errands)
        .where(eq(errands.conversationId, conversationId));
      if (written.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    /* oxlint-enable eslint/no-await-in-loop */
    model.restore();
    const kept = await database
      .select({ label: errands.label, waitingOn: errands.waitingOn })
      .from(errands)
      .where(eq(errands.conversationId, conversationId));
    const shown = model.shown.join("\n");
    expect(shown).toContain("I parked here");
    expect(shown).not.toContain("savings account rates of SBI");
    expect(kept).toEqual([]);
  }, 30_000);
});

/** One look back after the turn that answers `own`, given until it keeps an errand, or 3 seconds. */
async function lookBackOn(
  conversationId: string,
  thread: string,
  own: bigint,
  reply: (lines: string) => string,
  same?: (shown: string) => boolean
) {
  const model = madeUpModel(reply, same);
  const before = (
    await database
      .select({ id: errands.id })
      .from(errands)
      .where(eq(errands.conversationId, conversationId))
  ).length;
  lookBackAfterTurn(
    // SAFETY: the look back reads the session's auth and id, its scope's key and its operation.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A turn's context, as far as it is read.
    {
      session: {
        auth: {
          current: messagingAuth({
            userId,
            channel: "telegram",
            conversationId,
            conversation: { channel: "telegram", conversationId: thread },
            market: "in",
            route: "chat",
            turnKey: `turn-${own.toString()}`,
            inboundId: own,
            subjectHash: "abcdefabcdefabcd",
          }),
          initiator: null,
        },
        id: `session-${thread}`,
      },
      memory: {
        scope: { key: "workstreams-key", namespace: "w", value: workspaceId },
        slot: "w",
      },
      operationId: `op-${thread}-${own.toString()}`,
      abortSignal: new AbortController().signal,
    } as never,
    { userId: `better-auth:${userId}`, workspaceId }
  );
  await model.read;
  const deadline = Date.now() + 3_000;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    const written = await database
      .select({ id: errands.id })
      .from(errands)
      .where(eq(errands.conversationId, conversationId));
    if (written.length > before) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  model.restore();
  return database
    .select({
      kind: errands.kind,
      label: errands.label,
      waitingOn: errands.waitingOn,
      originMessageId: errands.originMessageId,
    })
    .from(errands)
    .where(eq(errands.conversationId, conversationId));
}

const loopOf = (title: string, waitingOn: "us" | "them") =>
  JSON.stringify({
    open: [{ title, next: "Hear back", waiting_on: waitingOn }],
    done: [],
    cancelled: [],
    learned: null,
  });

async function aThread(thread: string) {
  return ensureConversation(database, {
    channel: "telegram",
    providerConversationId: thread,
    userId,
    market: "in",
  });
}

async function theirs(
  conversationId: string,
  thread: string,
  suffix: string,
  body: string
) {
  const { id } = await storeInboundMessage(database, {
    conversationId,
    channel: "telegram",
    providerEventId: `e-${thread}-${suffix}`,
    providerMessageId: `m-${thread}-${suffix}`,
    body,
  });
  return id;
}

/** A line of ours that reached them, under the key code gave it. */
async function ours(conversationId: string, key: string, body: string) {
  const id = await reserveOutboundMessage(database, {
    conversationId,
    channel: "telegram",
    idempotencyKey: key,
    body,
  });
  if (id === undefined) throw new Error("No row was reserved.");
  await database
    .update(conversationMessages)
    .set({ status: "sent" })
    .where(eq(conversationMessages.id, id));
}

describe("a turn reads up to its own message however many lines came after it (OWN237)", () => {
  it("keeps the loose end on its own message when more than the look back's lines landed after it", async () => {
    const thread = "7916";
    const conversationId = await aThread(thread);
    const own = await theirs(conversationId, thread, "own", newerRequest);
    // Thirteen lines after it before it settled: twelve of ours for other turns, and their next.
    for (let at = 0; at < 12; at += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Lines kept in the order they landed.
      await ours(
        conversationId,
        `parking:${String(at)}`,
        `Parked line ${String(at)}`
      );
    }
    await theirs(conversationId, thread, "next", "and also book the dentist");
    const kept = await lookBackOn(conversationId, thread, own, (lines) =>
      lines.includes("savings account rates of SBI") ? savingsLoop : nothingOpen
    );
    expect(kept).toEqual([
      {
        kind: "loop",
        label: "savings account rates",
        waitingOn: "us",
        originMessageId: `m-${thread}-own`,
      },
    ]);
  }, 30_000);
});

describe("the forget fence reads the lines the look back read (CNX7, OWN237's follow-up)", () => {
  it("keeps the loose end when more lines landed after its message than the fence's old window held", async () => {
    const thread = "7917";
    const conversationId = await aThread(thread);
    const own = await theirs(conversationId, thread, "own", newerRequest);
    // Sixty lines of ours after it before it settled: the turn's own message and the lines before
    // it fall out of the conversation's last sixty, which the fence read until now, so it kept
    // nothing.
    for (let at = 0; at < 60; at += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Lines kept in the order they landed.
      await ours(
        conversationId,
        `parking:${String(at)}`,
        `Parked line ${String(at)}`
      );
    }
    await theirs(conversationId, thread, "next", "and also book the dentist");
    const kept = await lookBackOn(conversationId, thread, own, (lines) =>
      lines.includes("savings account rates of SBI") ? savingsLoop : nothingOpen
    );
    expect(kept).toEqual([
      {
        kind: "loop",
        label: "savings account rates",
        waitingOn: "us",
        originMessageId: `m-${thread}-own`,
      },
    ]);
  }, 60_000);
});

describe("a loose end keeps the message it was kept on (OWN208)", () => {
  it("records the turn's own message on the loose end's errand, for the job started from it to close it by", async () => {
    const thread = "7910";
    const conversationId = await aThread(thread);
    const own = await theirs(
      conversationId,
      thread,
      "own",
      "remind me to compare the savings account rates"
    );
    const kept = await lookBackOn(conversationId, thread, own, () =>
      loopOf("savings account rates", "us")
    );
    expect(kept).toEqual([
      {
        kind: "loop",
        label: "savings account rates",
        waitingOn: "us",
        originMessageId: `m-${thread}-own`,
      },
    ]);
  }, 30_000);
});

describe("a loose end beside a job of its own turn is that job only on the decision layer's yes (OWN234)", () => {
  /** A job the turn answering `own` started, as `jobLabelsOfTurn` reads one. */
  async function aJobOfTheTurn(
    conversationId: string,
    own: bigint,
    label: string
  ) {
    const id = randomUUID();
    await database.insert(backgroundTasks).values({
      id,
      rootId: id,
      conversationId,
      userId,
      market: "in",
      channel: "telegram",
      subjectHash: "abcdefabcdefabcd",
      kind: "research",
      status: "running",
      label,
      request: "request",
      assignment: "assignment",
      stepLimit: 20,
      deadlineAt: new Date(Date.now() + 60 * 60_000),
      budgetMicros: 1,
      traceId: "0".repeat(32),
      originTurnKey: `turn-${own.toString()}`,
    });
  }

  it("keeps another promise on us that shares two words with the job ('Send Delhi flight receipt to accountant' beside 'Delhi Friday flight')", async () => {
    const thread = "7914";
    const conversationId = await aThread(thread);
    const own = await theirs(
      conversationId,
      thread,
      "own",
      "find me a Delhi flight for Friday and send the receipt to my accountant after"
    );
    await aJobOfTheTurn(conversationId, own, "Delhi Friday flight");
    sameAsked.length = 0;
    const kept = await lookBackOn(
      conversationId,
      thread,
      own,
      () => loopOf("Send Delhi flight receipt to accountant", "us"),
      () => false
    );
    expect(sameAsked.join("\n")).toContain("Delhi Friday flight");
    expect(kept.filter(({ kind }) => kind === "loop")).toEqual([
      {
        kind: "loop",
        label: "Send Delhi flight receipt to accountant",
        waitingOn: "us",
        originMessageId: `m-${thread}-own`,
      },
    ]);
  }, 30_000);

  it("keeps no loose end the decision layer says is the job itself, in other words", async () => {
    const thread = "7915";
    const conversationId = await aThread(thread);
    const own = await theirs(
      conversationId,
      thread,
      "own",
      "compare the savings rates of SBI, HDFC and ICICI"
    );
    await aJobOfTheTurn(
      conversationId,
      own,
      "Compare SBI, HDFC and ICICI savings rates"
    );
    const kept = await lookBackOn(
      conversationId,
      thread,
      own,
      () => loopOf("SBI and HDFC savings comparison", "us"),
      (shown) => shown.includes("SBI and HDFC savings comparison")
    );
    expect(kept.filter(({ kind }) => kind === "loop")).toEqual([]);
  }, 30_000);
});

describe("what a job's own hand-back left waiting on them is that job's (OWN209)", () => {
  const jobLabel = "SBI, HDFC and ICICI savings rates";
  const rest = "SBI pays 2.7%, HDFC 3%, and ICICI 3%. Want the rest?";

  /** A job of theirs that has ended, and its root's id. */
  async function anEndedJob(conversationId: string) {
    const rootId = randomUUID();
    const job = await createErrand(database, {
      conversationId,
      userId,
      market: "in",
      channel: "telegram",
      subjectHash: "abcdefabcdefabcd",
      kind: "job",
      sourceId: rootId,
      label: jobLabel,
      now: Date.now() - 60_000,
    });
    await markErrandEnded(database, {
      errandId: job.id,
      outcome: "done",
      now: Date.now() - 1_000,
    });
    return rootId;
  }

  it("keeps no loose end on them for the question its unanswered hand-back ended on", async () => {
    const thread = "7911";
    const conversationId = await aThread(thread);
    const own = await theirs(
      conversationId,
      thread,
      "own",
      "compare the savings rates of SBI, HDFC and ICICI"
    );
    await ours(conversationId, `turn-${own.toString()}:reply:p:0`, "On it.");
    const rootId = await anEndedJob(conversationId);
    await ours(conversationId, `proactive:result:${rootId}`, rest);
    // Two shared words pick the job; the decision layer's clear yes that the loose end is its
    // hand-back's own question makes it the job's (OWN234).
    const kept = await lookBackOn(
      conversationId,
      thread,
      own,
      () => loopOf("savings interest rates", "them"),
      (shown) => shown.includes("savings interest rates")
    );
    expect(kept.filter(({ kind }) => kind === "loop")).toEqual([]);
  }, 30_000);

  it("keeps something else they owe about the same matter, which the decision layer says is not the hand-back's (OWN234)", async () => {
    const thread = "7913";
    const conversationId = await aThread(thread);
    const own = await theirs(
      conversationId,
      thread,
      "own",
      "compare the savings rates of SBI, HDFC and ICICI"
    );
    await ours(conversationId, `turn-${own.toString()}:reply:p:0`, "On it.");
    const rootId = await anEndedJob(conversationId);
    await ours(conversationId, `proactive:result:${rootId}`, rest);
    sameAsked.length = 0;
    const kept = await lookBackOn(
      conversationId,
      thread,
      own,
      () => loopOf("Send the HDFC savings form", "them"),
      () => false
    );
    expect(sameAsked.join("\n")).toContain("Send the HDFC savings form");
    expect(kept.filter(({ kind }) => kind === "loop")).toEqual([
      {
        kind: "loop",
        label: "Send the HDFC savings form",
        waitingOn: "them",
        originMessageId: `m-${thread}-own`,
      },
    ]);
  }, 30_000);

  it("still keeps what they owe once they have answered it", async () => {
    // Their own words after the hand-back are theirs: "I'll ask my wife which one" stays a loose
    // end on them, as before.
    const thread = "7912";
    const conversationId = await aThread(thread);
    await theirs(
      conversationId,
      thread,
      "ask",
      "compare the savings rates of SBI, HDFC and ICICI"
    );
    const rootId = await anEndedJob(conversationId);
    await ours(conversationId, `proactive:result:${rootId}`, rest);
    const own = await theirs(
      conversationId,
      thread,
      "own",
      "I'll ask my wife which of the savings interest rates suits us"
    );
    const kept = await lookBackOn(conversationId, thread, own, () =>
      loopOf("savings interest rates", "them")
    );
    expect(kept.filter(({ kind }) => kind === "loop")).toEqual([
      {
        kind: "loop",
        label: "savings interest rates",
        waitingOn: "them",
        originMessageId: `m-${thread}-own`,
      },
    ]);
  }, 30_000);

  it("reads a hand-back as unanswered only while no message of theirs follows it", () => {
    const root = "00000000-0000-4000-8000-000000000001";
    const handBack = {
      direction: "out",
      idempotencyKey: `proactive:result:${root}`,
    };
    const page = {
      direction: "out",
      idempotencyKey: `proactive:result:${root}:page`,
    };
    const them = { direction: "in", idempotencyKey: null };
    expect(handBackUnanswered([them, handBack], root)).toBe(true);
    expect(handBackUnanswered([them, handBack, page], root)).toBe(true);
    expect(handBackUnanswered([handBack, them], root)).toBe(false);
    expect(
      handBackUnanswered(
        [them, { direction: "out", idempotencyKey: "proactive:result:other" }],
        root
      )
    ).toBe(false);
  });
});
