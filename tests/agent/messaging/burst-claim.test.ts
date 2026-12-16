/**
 * A burst's claim outlasts the steps before its dispatch (finding 325, decision A2B5): a claim a
 * minute and a half old belongs to a turn still reading its media, so nobody takes it again and
 * answers twice; one past the lease belongs to a process that died, and is taken. Real SQL on
 * PGlite; made-up messages.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conversationMessages } from "@db/schema/messaging";
import {
  claimBurst,
  ensureConversation,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { applyTreeSchema } from "../../helpers/living-world";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await applyTreeSchema(client, database);
});
afterAll(async () => {
  await client.close();
});

let count = 0;

async function aClaimedMessage(claimedAgoMs: number) {
  count += 1;
  const externalId = String(99_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `burst-${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "us",
  });
  await storeInboundMessage(database, {
    conversationId,
    channel: "telegram",
    providerEventId: `telegram:burst-${externalId}`,
    providerMessageId: `m-${externalId}`,
    body: "here's the video of the leak",
  });
  const [row] = await database
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, conversationId));
  const throughId = row?.id ?? 0n;
  await database
    .update(conversationMessages)
    .set({
      claimKey: "first-turn",
      claimedAt: new Date(Date.now() - claimedAgoMs),
    })
    .where(eq(conversationMessages.id, throughId));
  return { conversationId, throughId };
}

describe("a burst's claim (finding 325)", () => {
  it("is not taken again while its turn may still be reading its media", async () => {
    const held = await aClaimedMessage(90_000);
    expect(
      await claimBurst(database, { ...held, claimKey: "second-turn" })
    ).toEqual([]);
  });

  it("is taken once its lease has run out", async () => {
    const left = await aClaimedMessage(4 * 60_000);
    expect(
      await claimBurst(database, { ...left, claimKey: "second-turn" })
    ).toHaveLength(1);
  });
});
