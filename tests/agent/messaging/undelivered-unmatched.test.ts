/**
 * A "never landed" event from a provider (cold audit 168). One that names no chat (Linq can leave
 * out `chat_id`; its adapter then passes "") still finds the line by its message id and marks it
 * undelivered, and one that finds no line at all says so in the log, where it was silent.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as Schema from "@db/schema";
import { conversationMessages } from "@db/schema/messaging";
import type { ChannelDoor } from "@compose/door";
import type { ChannelEvent } from "@core/ports/channel";
import { createLinqPort } from "@adapters/channel/linq-imessage/port";
import {
  fakeWebhookSecret,
  messageFailed,
  signedWebhook,
} from "@tests/helpers/fake-linq";

const client = new PGlite();
const testDb = drizzle(client);

vi.mock("@db", async () => ({
  ...(await vi.importActual<typeof Schema>("@db/schema")),
  get db() {
    return testDb;
  },
}));

interface Owed {
  readonly conversationId: string;
  readonly conversation: { readonly conversationId: string };
}
interface Seen {
  readonly sent: Owed[];
}
const owed = vi.hoisted((): Seen => ({ sent: [] }));
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: Owed) => {
    owed.sent.push(input);
    return "landed";
  },
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      telemetry: { metric: () => undefined },
    },
  };
});

const { handleChannelSignal } = await import("@agent/lib/channel-signals");
const { ensureConversation, provisionChannelIdentity } =
  await import("@db/services/messaging");

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await client.close();
});

function failed(conversationId: string, messageId: string): ChannelEvent {
  const conversation = { channel: "imessage" as const, conversationId };
  return {
    type: "delivery",
    conversation,
    eventId: `delivery:${messageId}:failed`,
    occurredAt: new Date().toISOString(),
    message: { conversation, messageId },
    state: "failed",
    failureCode: "4001",
    transport: undefined,
  };
}

function signal(event: ChannelEvent) {
  return handleChannelSignal({
    // SAFETY: a delivery report never reaches the door; only a reaction does.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only handed on.
    door: {} as ChannelDoor,
    event,
    respond: async () => undefined,
    readOpenRequest: async () => undefined,
  });
}

describe("a line that never landed (cold audit 168)", () => {
  it("is marked undelivered when the event names no chat", async () => {
    const { identity } = await provisionChannelIdentity(testDb, {
      channel: "imessage",
      externalId: "+15550100168",
      market: "dev",
      method: "channel_sender",
      syntheticEmail: "person-168@channel.invalid",
    });
    const conversationId = await ensureConversation(testDb, {
      channel: "imessage",
      providerConversationId: "chat-168",
      userId: identity.userId,
      market: "dev",
    });
    // A failure line of our own, which never gets a line about itself: so nothing is sent here.
    await testDb.insert(conversationMessages).values({
      conversationId,
      direction: "out",
      channel: "imessage",
      body: "a line",
      status: "sent",
      providerMessageId: "linq-168",
      idempotencyKey: "turn-168:failure",
    });
    await signal(failed("", "linq-168"));
    const [row] = await testDb
      .select({ status: conversationMessages.status })
      .from(conversationMessages)
      .where(eq(conversationMessages.providerMessageId, "linq-168"));
    expect(row?.status).toBe("failed");
  });

  it("tells them in the chat the line was in, not in a chat named ''", async () => {
    const { identity } = await provisionChannelIdentity(testDb, {
      channel: "imessage",
      externalId: "+15550100169",
      market: "dev",
      method: "channel_sender",
      syntheticEmail: "person-168b@channel.invalid",
    });
    const conversationId = await ensureConversation(testDb, {
      channel: "imessage",
      providerConversationId: "chat-168b",
      userId: identity.userId,
      market: "dev",
    });
    await testDb.insert(conversationMessages).values({
      conversationId,
      direction: "out",
      channel: "imessage",
      body: "the answer",
      status: "sent",
      providerMessageId: "linq-168b",
    });
    owed.sent.length = 0;
    await signal(failed("", "linq-168b"));
    expect(
      owed.sent.map((each) => [
        each.conversationId,
        each.conversation.conversationId,
      ])
    ).toEqual([[conversationId, "chat-168b"]]);
  });

  it("is marked undelivered from Linq's own report with no chat_id, through its adapter", async () => {
    const { identity } = await provisionChannelIdentity(testDb, {
      channel: "imessage",
      externalId: "+15550100170",
      market: "dev",
      method: "channel_sender",
      syntheticEmail: "person-168c@channel.invalid",
    });
    const conversationId = await ensureConversation(testDb, {
      channel: "imessage",
      providerConversationId: "chat-168c",
      userId: identity.userId,
      market: "dev",
    });
    await testDb.insert(conversationMessages).values({
      conversationId,
      direction: "out",
      channel: "imessage",
      body: "a line",
      status: "sent",
      providerMessageId: "linq-168c",
      idempotencyKey: "turn-168c:failure",
    });
    const at = Date.now();
    const report = messageFailed({ messageId: "linq-168c", code: 4001, at });
    // Linq leaves `chat_id` out of some reports (its schema has it nullish).
    const withoutChat = { ...report, data: { ...report.data, chat_id: null } };
    const port = createLinqPort({
      env: {
        LINQ_API_KEY: ["test", "key"].join("-"),
        LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
      },
      fetch: () => Promise.reject(new Error("A webhook must reach nothing.")),
      now: () => at,
      routeFor: () => {
        throw new Error("unused");
      },
    });
    const receipt = await port.receiveWebhook(
      signedWebhook(withoutChat, { at }),
      { market: "dev", signal: new AbortController().signal }
    );
    if (receipt.outcome !== "accepted")
      throw new Error("The report was refused.");
    const [event] = receipt.events;
    if (!event) throw new Error("The report gave no event.");
    expect(
      event.conversation.conversationId,
      "the adapter names a chat that does not exist when Linq leaves chat_id out"
    ).toBe("");
    await signal(event);
    const [row] = await testDb
      .select({ status: conversationMessages.status })
      .from(conversationMessages)
      .where(eq(conversationMessages.providerMessageId, "linq-168c"));
    expect(row?.status).toBe("failed");
  });

  it("says in the log when it finds no line at all", async () => {
    const logged = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    await signal(failed("chat-nobody", "linq-unknown"));
    expect(logged.mock.calls.map((call) => String(call[0]))).toContainEqual(
      expect.stringContaining("[messaging] undelivered line failed")
    );
    logged.mockRestore();
  });
});
