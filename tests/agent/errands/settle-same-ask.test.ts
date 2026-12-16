/**
 * A job's end closes the loose end kept for the same ask, proved by the message it was kept on and
 * the message the job was started from, never by its words alone (OWN208; the second half of the
 * board race in e2e-telegram's 7B board, gate of 2026-12-01). Before, a loose end closed with a job
 * only where every one of its words was in the job's label, so "savings account rates" stayed open
 * beside the finished "SBI, HDFC and ICICI savings rates", and the board said "1 waiting on you".
 * What is not the same ask stays open: one kept on another message, one with no message on record,
 * one they owe, and one that shares a single word with the job. Real SQL on PGlite and the real
 * settle.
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
import { user } from "@db/schema/auth";
import { errands } from "@db/schema/errands";
import { channelIdentities } from "@db/schema/messaging";
import { createErrand } from "@db/services/errands";
import {
  ensureConversation,
  storeInboundMessage,
} from "@db/services/messaging";
import type { TaskRow } from "@db/services/tasks";
import { productionComposition } from "@compose/production";
import type { LlmMessage } from "@core/ports/llm";
import { mayBeSameAsk, settleErrandOfTask } from "@agent/lib/errands/settle";

const client = new PGlite();
const database = drizzle(client);
const userId = "settle-same-ask-person";

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
  await database.delete(errands);
  await database.delete(channelIdentities);
  await database.delete(user);
  await database
    .insert(user)
    .values({ id: userId, name: "n", email: `${userId}@channel.invalid` });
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

/** What the decision layer was shown, each time it was asked whether a loose end is the job. */
const sameAsked: string[] = [];

/**
 * A made-up decision layer for the same-ask question (OWN234): yes for a loose end whose words
 * `same` names, a clear no for any other.
 */
function decisionLayer(same: (shown: string) => boolean) {
  sameAsked.length = 0;
  const llm = {
    decide: (request: {
      readonly input?: readonly LlmMessage[];
      readonly questions?: readonly { readonly id: string }[];
    }) => {
      const shown = JSON.stringify(request.input ?? []);
      sameAsked.push(shown);
      return Promise.resolve({
        answers: (request.questions ?? []).map(({ id }) => ({
          id,
          value: same(shown),
          probability: same(shown) ? 0.95 : 0.05,
        })),
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      });
    },
  };
  // SAFETY: only `llm.decide` and the content screen are read from a stack on this path.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A made-up stack for one settle.
  const stack = { llm, contentScreen: cleanScreen } as never;
  return vi.spyOn(productionComposition, "stackFor").mockReturnValue(stack);
}

let threads = 8100;

/** A conversation with two messages of theirs: an older one, and the request a job starts from. */
async function aConversation() {
  threads += 1;
  const thread = String(threads);
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: thread,
    userId,
    market: "in",
  });
  const stored = (suffix: string, body: string) =>
    storeInboundMessage(database, {
      conversationId,
      channel: "telegram",
      providerEventId: `e-${thread}-${suffix}`,
      providerMessageId: `m-${thread}-${suffix}`,
      body,
    });
  const older = await stored("older", "I parked here");
  const request = await stored(
    "request",
    "compare the savings account rates of SBI, HDFC Bank and ICICI Bank"
  );
  return {
    conversationId,
    older: { id: older.id, provider: `m-${thread}-older` },
    request: { id: request.id, provider: `m-${thread}-request` },
  };
}

const owner = (conversationId: string) => ({
  conversationId,
  userId,
  market: "in",
  channel: "telegram",
  subjectHash: "abcdefabcdefabcd",
});

/** A job's errand and the finished root it settles from, started from `request`. */
async function aFinishedJob(
  conversationId: string,
  label: string,
  request: { readonly id: bigint; readonly provider: string }
): Promise<TaskRow> {
  const rootId = randomUUID();
  await createErrand(database, {
    ...owner(conversationId),
    kind: "job",
    sourceId: rootId,
    label,
    originMessageId: request.provider,
    now: Date.now(),
  });
  // SAFETY: settle reads only these fields of a root, as `markTaskTerminal` hands it over.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A finished root, as far as it is read.
  return {
    id: rootId,
    rootId,
    status: "done",
    stopReason: null,
    finishedAt: new Date(),
    originTurnKey: `turn-${request.id.toString()}`,
    originMessageId: request.provider,
    ownMessageIds: [request.id.toString()],
    market: "in",
    channel: "telegram",
    subjectHash: "abcdefabcdefabcd",
  } as never;
}

async function aLoop(
  conversationId: string,
  label: string,
  more: {
    readonly originMessageId?: string | undefined;
    readonly waitingOn: "us" | "them";
  }
) {
  const row = await createErrand(database, {
    ...owner(conversationId),
    kind: "loop",
    sourceId: `w:${label}`,
    label,
    originMessageId: more.originMessageId,
    waitingOn: more.waitingOn,
    now: Date.now() - 1_000,
  });
  return row.id;
}

/** Settle runs off the path that ends the job: given until the job's own errand has ended. */
async function settled(task: TaskRow) {
  settleErrandOfTask(task);
  const deadline = Date.now() + 5_000;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    const [job] = await database
      .select({ endedAt: errands.endedAt })
      .from(errands)
      .where(eq(errands.sourceId, task.id));
    if (job?.endedAt !== null && job?.endedAt !== undefined) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // The loose ends are ended after the job's own row, in the same pass.
  await new Promise((resolve) => setTimeout(resolve, 300));
}

async function outcomeOf(errandId: string) {
  const [row] = await database
    .select({ endedAt: errands.endedAt, outcome: errands.outcome })
    .from(errands)
    .where(eq(errands.id, errandId));
  return row?.endedAt === null ? "open" : row?.outcome;
}

describe("a job's end closes the loose end of the same ask (OWN208)", () => {
  it("closes the loose end kept on the message the job started from, though its words are not all the job's, on the decision layer's yes", async () => {
    const stack = decisionLayer((shown) =>
      shown.includes("savings account rates")
    );
    const { conversationId, request } = await aConversation();
    const loop = await aLoop(conversationId, "savings account rates", {
      originMessageId: request.provider,
      waitingOn: "us",
    });
    const task = await aFinishedJob(
      conversationId,
      "SBI, HDFC and ICICI savings rates",
      request
    );
    await settled(task);
    stack.mockRestore();
    expect(sameAsked.join("\n")).toContain("savings account rates");
    expect(await outcomeOf(loop)).toBe("done");
  });

  it("leaves open another promise kept on the same message that shares two words with the job, on the decision layer's no (OWN234, ON-SAME-MATTER-A)", async () => {
    const stack = decisionLayer(() => false);
    const { conversationId, request } = await aConversation();
    const receipt = await aLoop(
      conversationId,
      "Send Delhi flight receipt to accountant",
      { originMessageId: request.provider, waitingOn: "us" }
    );
    const task = await aFinishedJob(
      conversationId,
      "Delhi Friday flight",
      request
    );
    await settled(task);
    stack.mockRestore();
    expect(sameAsked.join("\n")).toContain(
      "Send Delhi flight receipt to accountant"
    );
    expect(await outcomeOf(receipt)).toBe("open");
  });

  it("leaves open the same words kept on another message, or on none on record", async () => {
    const { conversationId, older, request } = await aConversation();
    const elsewhere = await aLoop(conversationId, "savings account rates", {
      originMessageId: older.provider,
      waitingOn: "us",
    });
    const unknown = await aLoop(conversationId, "savings account rate", {
      waitingOn: "us",
    });
    const task = await aFinishedJob(
      conversationId,
      "SBI, HDFC and ICICI savings rates",
      request
    );
    await settled(task);
    expect(await outcomeOf(elsewhere)).toBe("open");
    expect(await outcomeOf(unknown)).toBe("open");
  });

  it("leaves open what they owe from the same message, and another matter of it", async () => {
    const { conversationId, request } = await aConversation();
    const theirs = await aLoop(conversationId, "savings account rates", {
      originMessageId: request.provider,
      waitingOn: "them",
    });
    const hotel = await aLoop(conversationId, "Delhi hotel", {
      originMessageId: request.provider,
      waitingOn: "us",
    });
    const task = await aFinishedJob(conversationId, "Delhi flights", request);
    const savings = await aFinishedJob(
      conversationId,
      "SBI, HDFC and ICICI savings rates",
      request
    );
    await settled(task);
    await settled(savings);
    expect(await outcomeOf(theirs)).toBe("open");
    expect(await outcomeOf(hotel)).toBe("open");
  });

  it("still closes a loose end every word of which is the job's, as before (XB5)", async () => {
    const { conversationId, request } = await aConversation();
    const loop = await aLoop(conversationId, "Savings rates", {
      waitingOn: "us",
    });
    const task = await aFinishedJob(
      conversationId,
      "Compare SBI, HDFC and ICICI savings rates",
      request
    );
    await settled(task);
    expect(await outcomeOf(loop)).toBe("done");
  });
});

describe("which loose ends are read as maybe the same ask", () => {
  const asked = new Set(["m-1"]);
  it("are those on us, on the job's message, sharing two words: only read, never closed by this", () => {
    expect(
      mayBeSameAsk(
        {
          label: "savings account rates",
          waitingOn: "us",
          originMessageId: "m-1",
        },
        "SBI, HDFC and ICICI savings rates",
        asked
      )
    ).toBe(true);
    for (const loop of [
      {
        label: "savings account rates",
        waitingOn: "us" as const,
        originMessageId: "m-2",
      },
      {
        label: "savings account rates",
        waitingOn: "us" as const,
        originMessageId: null,
      },
      {
        label: "savings account rates",
        waitingOn: "them" as const,
        originMessageId: "m-1",
      },
      { label: "savings", waitingOn: "us" as const, originMessageId: "m-1" },
    ]) {
      expect(
        mayBeSameAsk(loop, "SBI, HDFC and ICICI savings rates", asked)
      ).toBe(false);
    }
  });
});
