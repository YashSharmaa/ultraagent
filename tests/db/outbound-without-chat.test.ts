/**
 * A "message never landed" event that does not say which chat it was in (Linq can leave out
 * `chat_id`, cold audit 168) still finds the line we sent, by its message id on that channel, so
 * it is marked undelivered and the person is told on their next turn. Two lines with that one id
 * on the channel are not guessed between.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conversationMessages } from "@db/schema/messaging";
import {
  ensureConversation,
  findOutboundByProviderId,
  provisionChannelIdentity,
} from "@db/services/messaging";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await client.close();
});

async function aConversation(externalId: string) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  return ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
}

async function sent(conversationId: string, providerMessageId: string) {
  const [row] = await database
    .insert(conversationMessages)
    .values({
      conversationId,
      direction: "out",
      channel: "simulator",
      body: "a line",
      status: "sent",
      providerMessageId,
    })
    .returning({ id: conversationMessages.id });
  return row?.id;
}

describe("a failed delivery with no chat named (cold audit 168)", () => {
  it("finds the line by its message id alone on that channel", async () => {
    const conversationId = await aConversation("person-168");
    const id = await sent(conversationId, "linq-message-168");
    const found = await findOutboundByProviderId(database, {
      channel: "simulator",
      providerConversationId: "",
      providerMessageId: "linq-message-168",
      byIdWhenNoChat: true,
    });
    expect(found?.id).toBe(id);
    // Anything but a "never landed" report still has to name the chat.
    expect(
      await findOutboundByProviderId(database, {
        channel: "simulator",
        providerConversationId: "",
        providerMessageId: "linq-message-168",
      })
    ).toBeUndefined();
    // Named, it is matched in its own chat as before.
    expect(
      (
        await findOutboundByProviderId(database, {
          channel: "simulator",
          providerConversationId: "thread-someone-else",
          providerMessageId: "linq-message-168",
        })
      )?.id
    ).toBeUndefined();
  });

  it("does not guess between two lines that share the id", async () => {
    await sent(await aConversation("person-168-a"), "linq-shared");
    await sent(await aConversation("person-168-b"), "linq-shared");
    expect(
      await findOutboundByProviderId(database, {
        channel: "simulator",
        providerConversationId: "",
        providerMessageId: "linq-shared",
        byIdWhenNoChat: true,
      })
    ).toBeUndefined();
  });
});
