/**
 * set_spend_limits on a session that has read something (tools-5's asking half; the founders'
 * answer F3, C3F3): a limit whose amount they did not type is asked about, with the amount shown,
 * and one they typed saves with no question, as before. On real SQL, through the tool's own gate.
 */
import { PGlite } from "@electric-sql/pglite";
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
import { z } from "zod";
import * as Database from "@db";
import type { JsonObject } from "@core/control-plane/types";
import { conversationMessages, conversationTurns } from "@db/schema/messaging";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";

const client = new PGlite();
const database = drizzle(client);

const { setSpendLimits } = await import("@agent/tools/purchases");
const { noteSearchResults } = await import("@agent/lib/messaging/taint");

let conversationId = "";
let turnCount = 0;
let auth = asTurn("turn-0");

function asTurn(turnKey: string) {
  return {
    current: messagingAuth({
      userId: "u",
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
}

/** A turn of theirs saying `said`, and, when given, a search whose results held `read`. */
async function aTurnSaying(said: string, read?: string) {
  turnCount += 1;
  const key = `turn-${String(turnCount)}`;
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `event-${key}`,
    providerMessageId: `message-${key}`,
    body: said,
  });
  await claimBurst(database, {
    conversationId,
    throughId: stored.id,
    claimKey: key,
  });
  await openConversationTurn(database, {
    turnKey: key,
    conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  auth = asTurn(key);
  if (read !== undefined) await noteSearchResults(auth, "x", [], read);
}

/** Its policy, then its question, as the framework asks them. */
async function questionOf(toolInput: JsonObject, callId = "call-1") {
  const approval = z
    .looseObject({
      request: z.custom<(context: never) => Promise<string | object>>(
        (value) => value instanceof Function
      ),
      prompt: z.custom<
        (call: {
          readonly callId: string;
          readonly input: JsonObject;
        }) => string
      >((value) => value instanceof Function),
    })
    .parse(setSpendLimits.approval);
  const status = await approval.request(
    // SAFETY: this policy reads `session.auth`, `toolInput` and `callId`, and nothing else of it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
    { session: { auth }, toolInput, callId } as never
  );
  return { status, words: approval.prompt({ callId, input: toolInput }) };
}

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
  await database.delete(conversationTurns);
  await database.delete(conversationMessages);
  turnCount += 1;
  const externalId = `person-${String(turnCount)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
});

afterAll(async () => {
  await client.close();
});

describe("set_spend_limits on a session that has read something", () => {
  it("asks about a limit whose amount only something read had, naming it", async () => {
    await aTurnSaying(
      "set me a daily limit like that page says",
      "Most people cap their card at $50 a day."
    );
    const { status, words } = await questionOf({
      currency: "AUD",
      daily_minor: 5000,
    });
    expect(status).toBe("user-approval");
    expect(words).toContain(
      "Okay to save these spending limits: A$50.00 a day?"
    );
    expect(words).toContain(
      "That amount looks like it came from something I read, not you."
    );
  });

  it("names every limit in the question, and a 0 as no limit", async () => {
    await aTurnSaying("change my limits", "Suggested: $50, $200 and $1,000.");
    const { status, words } = await questionOf({
      currency: "AUD",
      per_purchase_minor: 5000,
      daily_minor: 0,
      thirty_day_minor: 100_000,
    });
    expect(status).toBe("user-approval");
    expect(words).toContain(
      "Okay to save these spending limits: A$50.00 a purchase, no limit a day and A$1,000.00 in 30 days?"
    );
  });

  it("saves a limit they typed themselves with no question", async () => {
    await aTurnSaying(
      "set my daily limit to $50 a day",
      "Some page about budgets."
    );
    const { status } = await questionOf({ currency: "AUD", daily_minor: 5000 });
    expect(status).toBe("not-applicable");
  });

  it("asks nothing on a session that has read nothing", async () => {
    await aTurnSaying("set a daily limit of 50");
    const { status } = await questionOf({ currency: "AUD", daily_minor: 5000 });
    expect(status).toBe("not-applicable");
  });
});
