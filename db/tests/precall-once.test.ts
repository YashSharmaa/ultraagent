/**
 * A nudge before a call goes once whatever its wording, in the ledger's one locked step (FDY4).
 * Its key carries the words chosen (`:n` with their note, `:w0` to `:w3` with a warm line), so two
 * looks that overlapped each read "not said", each chose differently, and both went. On real SQL
 * with the tree's migrations; made-up people only.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { precallCapsFor } from "@core/proactive/precall";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "../services/messaging";
import {
  precallKeyPrefix,
  proactiveKeyPrefix,
  reserveProactivePlace,
} from "../services/proactive";

const client = new PGlite();
const database = drizzle(client);

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await client.close();
});

let count = 0;
async function aPerson() {
  count += 1;
  const externalId = String(81_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "in",
  });
  return { userId: identity.userId, conversationId };
}

function reserve(
  person: { userId: string; conversationId: string },
  key: string
) {
  const now = Date.now();
  return reserveProactivePlace(database, {
    userIds: [person.userId],
    since: new Date(now - 60 * 60_000),
    cap: 8,
    conversationId: person.conversationId,
    channel: "telegram",
    idempotencyKey: `${proactiveKeyPrefix}${key}`,
    body: "a made-up line",
    alsoCapped: precallCapsFor({
      key,
      ledgerPrefix: proactiveKeyPrefix,
      precallPrefix: precallKeyPrefix,
      dailyMost: 6,
      now,
    }),
  });
}

describe("once a call, whichever words (FDY4)", () => {
  it("refuses a second wording of the same call, and keeps the next call's place", async () => {
    const person = await aPerson();
    const call = "precall:3f9a1c:1763292600000";
    expect((await reserve(person, `${call}:n`)).outcome).toBe("reserved");
    expect((await reserve(person, `${call}:w2`)).outcome).toBe("full");
    expect((await reserve(person, `${call}:n`)).outcome).toBe("already");
    expect(
      (await reserve(person, "precall:3f9a1c:1763296200000:w0")).outcome
    ).toBe("reserved");
  });

  it("holds when two looks race with different words", async () => {
    const person = await aPerson();
    const call = "precall:77be02:1763300000000";
    const both = await Promise.all([
      reserve(person, `${call}:n`),
      reserve(person, `${call}:w1`),
    ]);
    expect(both.filter((one) => one.outcome === "reserved")).toHaveLength(1);
  });

  it("is what reachPerson reserves a nudge under", () => {
    const source = readFileSync("agent/lib/messaging/proactive.ts", "utf8");
    expect(source).toMatch(
      /request\.kind === "precall"\s*\?[^:]*precallCapsFor\(\{\s*key: request\.key,/u
    );
  });
});
