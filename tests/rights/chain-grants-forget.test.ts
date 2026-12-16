/**
 * "Forget shop.example" reaches a chain's grants too (cold audit 318): the chain about it is
 * cancelled and its plan rewritten, and the grant whose bounds name the site goes, so their export
 * no longer carries it. Real SQL (PGlite), a made-up person and chain.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chainsForExport, forgetInChains } from "@db/services/chains";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { freshDatabase } from "./fixtures";

const { client, database, migrated } = freshDatabase();
let userId = "";
let conversationId = "";

beforeAll(async () => {
  await migrated();
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: "318318",
    market: "in",
    method: "channel_sender",
    syntheticEmail: "person-318318@channel.invalid",
  });
  userId = identity.userId;
  conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: "318318",
    userId,
    market: "in",
  });
});
afterAll(async () => {
  await client.close();
});

async function chainWithGrant(site: string, label: string) {
  const errand = randomUUID();
  const chain = randomUUID();
  const later = new Date(Date.now() + 86_400_000).toISOString();
  await client.query(
    `INSERT INTO errands (id, conversation_id, user_id, market, channel, subject_hash, handle, kind, source_id, label)
     VALUES ($1, $2, $3, 'in', 'telegram', 'subject', (SELECT coalesce(max(handle), 0) + 1 FROM errands), 'job', $4, $5)`,
    [errand, conversationId, userId, chain, label]
  );
  await client.query(
    `INSERT INTO chains (id, errand_id, conversation_id, user_id, market, channel, subject_hash, plan, budget_micros, estimate_micros, ends_at, status)
     VALUES ($1, $2, $3, $4, 'in', 'telegram', 'subject', $5, 1000, 100, $6, 'running')`,
    [
      chain,
      errand,
      conversationId,
      userId,
      JSON.stringify({
        label,
        steps: [{ kind: "act", label: `Buy at ${site}` }],
      }),
      later,
    ]
  );
  await client.query(
    `INSERT INTO errand_grants (chain_id, conversation_id, user_id, place, bounds, uses_left, expires_at)
     VALUES ($1, $2, $3, 1, $4, 1, $5)`,
    [
      chain,
      conversationId,
      userId,
      JSON.stringify({
        place: 1,
        action: "checkout",
        site,
        maxTotalMinor: 250_000,
        currency: "INR",
        refundableOnly: false,
        expiresAt: Date.now() + 86_400_000,
        uses: 1,
      }),
      later,
    ]
  );
  return chain;
}

describe("a chain's grant naming what they asked to forget (cold audit 318)", () => {
  it("goes with the chain, so their export no longer carries the site", async () => {
    const about = await chainWithGrant("shop.example", "Buy the lamp");
    const other = await chainWithGrant("books.example", "Buy the novel");
    await forgetInChains(database, {
      userId,
      terms: ["shop.example"],
      now: Date.now(),
    });
    const exported = await chainsForExport(database, conversationId);
    expect(
      JSON.stringify(exported),
      "a revoked grant still names the forgotten site"
    ).not.toContain("shop.example");
    // The chain itself stays on their record, cancelled; the other chain's grant is untouched.
    expect(exported.map(({ id }) => id)).toEqual(
      expect.arrayContaining([about, other])
    );
    expect(JSON.stringify(exported)).toContain("books.example");
  });
});
