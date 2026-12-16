/**
 * The morning's "Since yesterday" lines (CH10) for an automation, on real SQL (8B's runs on 8A's
 * digest, wired at integration, XC6): how often it ran in the last day and whether any of it said
 * something, and nothing for one that did not run. Made-up people and fares.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type { ErrandView } from "@core/errands/model";
import * as Database from "@db";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { applyTreeSchema } from "../../helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const { sinceYesterdayLines } = await import("@agent/lib/errands/digest");

const hourMs = 60 * 60_000;
const now = Date.now();

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});

async function anAutomationThatRan(
  chat: string,
  runs: readonly { readonly outcome: string; readonly hoursAgo: number }[]
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: chat,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${chat}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: chat,
    userId: identity.userId,
    market: "dev",
  });
  const { rows } = await client.query<{ id: string }>(
    `insert into automations (conversation_id, user_id, market, channel, subject_hash, kind, label, spec, expires_at) values ($1, $2, 'dev', 'simulator', 'e2e', 'standing', 'Fares to Goa', '{}'::jsonb, now() + interval '30 days') returning id`,
    [conversationId, identity.userId]
  );
  const id = rows[0]?.id ?? "";
  let n = 0;
  for (const run of runs) {
    n += 1;
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each run in order, as the sweep keeps them.
    await client.query(
      `insert into automation_runs (automation_id, conversation_id, n, trigger, outcome, line, at) values ($1, $2, $3, 'schedule', $4, 'Fares to Goa: from 4,200', $5)`,
      [
        id,
        conversationId,
        n,
        run.outcome,
        new Date(now - run.hoursAgo * hourMs),
      ]
    );
  }
  const errand: ErrandView = {
    id: "errand-1",
    handle: 4,
    kind: "automation",
    label: "Fares to Goa",
    state: "running",
    createdAt: now - 72 * hourMs,
    sourceId: id,
  };
  return { conversationId, errand };
}

describe("an automation in the morning's digest", () => {
  it("says how often it ran since yesterday and how often it told them", async () => {
    const { conversationId, errand } = await anAutomationThatRan(
      "chat-digest-1",
      [
        { outcome: "told", hoursAgo: 30 },
        { outcome: "quiet", hoursAgo: 20 },
        { outcome: "offered", hoursAgo: 8 },
        { outcome: "quiet", hoursAgo: 2 },
      ]
    );
    const lines = await sinceYesterdayLines({
      conversationId,
      channel: "simulator",
      errands: [errand],
      copy: controlPlane.copy.errands,
      now,
    });
    expect(lines).toEqual([
      { label: "#4 Fares to Goa", line: "checked 3 times, 1 new" },
    ]);
  });

  it("says nothing of one that did not run since yesterday", async () => {
    const { conversationId, errand } = await anAutomationThatRan(
      "chat-digest-2",
      [{ outcome: "told", hoursAgo: 40 }]
    );
    expect(
      await sinceYesterdayLines({
        conversationId,
        channel: "simulator",
        errands: [errand],
        copy: controlPlane.copy.errands,
        now,
      })
    ).toEqual([]);
  });
});
