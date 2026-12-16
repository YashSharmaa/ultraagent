/**
 * The look back after a turn against a forget that lands while its model reads (MEM-FORGET-EDGES;
 * the memory review's I8, change 2). Real SQL on PGlite, the real look back, and a made-up model
 * whose one reading is where the race is played out, in order, every time: the forget masks the
 * lines it was given, then it names the forgotten person in a loose end. Before, only a deletion of
 * everything stopped the write, so that loose end was kept; now the lines are read again and
 * nothing is kept. Lines said meanwhile are no forget, and keep what was read.
 */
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
import { withoutTerms } from "@core/memory/edits";
import type { DecideAnswer } from "@core/ports/llm";
import { productionComposition } from "@compose/production";
import { user } from "@db/schema/auth";
import { errands } from "@db/schema/errands";
import { channelIdentities, conversationMessages } from "@db/schema/messaging";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { workstreams } from "@db/schema/workstreams";
import {
  ensureConversation,
  storeInboundMessage,
} from "@db/services/messaging";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { lookBackAfterTurn } from "@agent/lib/memory/open-loops";
import { messagingAuth } from "@agent/lib/messaging/attributes";

const client = new PGlite();
const database = drizzle(client);
const userId = "fence-person";
const { workspaceId } = accessScopeForUser(`better-auth:${userId}`);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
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
    externalId: "7700",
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

/** The look back's quick question: this exchange changes what is open, and nothing is learned. */
const changesOpenWork: readonly DecideAnswer[] = [
  { id: "changes_open_work", value: true, probability: 0.95 },
  { id: "how_they_like_it", value: "nothing", probability: 1 },
];

/** The model's reading: a loose end that names the person they are asking to forget. */
const namesMeera = JSON.stringify({
  open: [
    {
      title: "Meera invoice check",
      next: "send Meera the PO",
      waiting_on: "them",
    },
  ],
  done: [],
  cancelled: [],
  learned: null,
});

/**
 * A stack whose model, while it reads, lets `meanwhile` happen first (a forget, or a new message),
 * then answers with its reading. Resolves `read` once it has answered.
 */
/** Each one-off call the look back made, as the stack heard it. */
const asked: { readonly route?: unknown; readonly inGroup?: unknown }[] = [];

function madeUpModel(meanwhile: () => Promise<void>) {
  const { promise: read, resolve: answered } =
    Promise.withResolvers<undefined>();
  const llm = {
    decide: () =>
      Promise.resolve({
        answers: changesOpenWork,
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      }),
    complete: async (request: {
      readonly route?: unknown;
      readonly inGroup?: unknown;
    }) => {
      asked.push({ route: request.route, inGroup: request.inGroup });
      await meanwhile();
      answered(undefined);
      return { text: namesMeera };
    },
  };
  // SAFETY: only `llm.decide` and `llm.complete` are read from a stack on this path.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A made-up stack for one look back.
  const stack = { llm } as never;
  const stackFor = vi
    .spyOn(productionComposition, "stackFor")
    .mockReturnValue(stack);
  return {
    read,
    restore: () => {
      stackFor.mockRestore();
    },
  };
}

async function aTurn(thread: string) {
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
    body: "can you check the invoice Meera sent once I find the PO? I'll send it",
  });
  return {
    conversationId,
    auth: {
      current: messagingAuth({
        userId,
        channel: "telegram",
        conversationId,
        conversation: { channel: "telegram", conversationId: thread },
        market: "in",
        route: "chat",
        turnKey: `turn-${thread}`,
        // The message just stored: a look back reads up to its turn's own message, by id (OWN207).
        inboundId: own.id,
        subjectHash: "abcdefabcdefabcd",
      }),
      initiator: null,
    },
  };
}

async function lookBack(
  thread: string,
  meanwhile: (conversationId: string) => Promise<void>
) {
  const { conversationId, auth } = await aTurn(thread);
  const model = madeUpModel(() => meanwhile(conversationId));
  lookBackAfterTurn(
    // SAFETY: the look back reads the session's auth and id, its scope's key and its operation.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A turn's context, as far as it is read.
    {
      session: { auth, id: `session-${thread}` },
      memory: {
        scope: { key: "workstreams-key", namespace: "w", value: workspaceId },
        slot: "w",
      },
      operationId: `op-${thread}`,
      abortSignal: new AbortController().signal,
    } as never,
    { userId: `better-auth:${userId}`, workspaceId }
  );
  await model.read;
  // Not waited for by a turn: given until its errand is written, or 4 seconds where none should be,
  // with nothing else on the one connection.
  const deadline = Date.now() + 4_000;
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
  const kept = await database.select().from(workstreams);
  const carried = await database
    .select({ label: errands.label })
    .from(errands)
    .where(eq(errands.conversationId, conversationId));
  return {
    workstreams: kept.map(({ content }) => JSON.stringify(content ?? {})),
    errands: carried.map(({ label }) => label),
  };
}

describe("a forget that lands while the look back reads", () => {
  it("keeps nothing the reading named, where before only a deletion of everything stopped it", async () => {
    const kept = await lookBack("7701", async (conversationId) => {
      // "forget Meera", landing mid-read: the transcript loses her name, as `forgetWords` does it.
      const rows = await database
        .select({
          id: conversationMessages.id,
          body: conversationMessages.body,
        })
        .from(conversationMessages)
        .where(eq(conversationMessages.conversationId, conversationId));
      for (const row of rows) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- A few rows, one after another.
        await database
          .update(conversationMessages)
          .set({ body: withoutTerms(row.body, ["Meera"]) })
          .where(eq(conversationMessages.id, row.id));
      }
    });
    expect(kept.workstreams.join("\n")).not.toMatch(/meera/iu);
    expect(kept.errands).toEqual([]);
  }, 30_000);

  it("still keeps what it read when they only went on talking", async () => {
    const kept = await lookBack("7702", async (conversationId) => {
      await storeInboundMessage(database, {
        conversationId,
        channel: "telegram",
        providerEventId: "e-7702-later",
        providerMessageId: "m-7702-later",
        body: "thanks!",
      });
    });
    expect(kept.errands).toEqual(["Meera invoice check"]);
    expect(kept.workstreams.join("\n")).toMatch(/Meera invoice check/u);
  }, 30_000);
});

describe("the look back says whether its turn is a group's (BV1, MFA5, MFV3)", () => {
  it("states a direct chat's call holds no group's words, so the founders' look back has OpenRouter behind OpenAI", async () => {
    asked.length = 0;
    await lookBack("7703", () => Promise.resolve());
    expect(asked).toEqual([{ route: "memory", inGroup: false }]);
  }, 30_000);
});
