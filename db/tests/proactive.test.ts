/**
 * What reaching someone first reads and what stopping it writes. The migration test beneath them
 * is here because what it fills in is what these read: a schedule's conversation is our own row,
 * and a schedule is owned by a principal and not by the account a conversation names.
 */
import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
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
import { accessScopeForUser } from "@shared/identity/access-scope";
import { consentRecords } from "../schema/rights";
import { user } from "../schema/auth";
import {
  channelIdentities,
  conversationMessages,
  conversations,
} from "../schema/messaging";
import { scheduledAgentJobs } from "../schema/schedules";
import { workspaceMemberships, workspaces } from "../schema/workspaces";
import {
  ensureConversation,
  provisionChannelIdentity,
  reserveOutboundMessage,
  storeInboundMessage,
} from "../services/messaging";
import {
  countProactiveSent,
  identitiesOfPerson,
  listSchedulesWithNoMarket,
  pauseScheduleWithNoMarket,
  pauseSchedulesOf,
  pausedSchedulesOf,
  proactiveKeyPrefix,
  proactiveSinceLastInbound,
  readConversationForProactive,
  readLastInbound,
  readProactiveConsent,
  resumeSchedule,
  setScheduleMarket,
} from "../services/proactive";

const client = new PGlite();
const database = drizzle(client);

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(scheduledAgentJobs);
  await database.delete(consentRecords);
  await database.delete(conversationMessages);
  await database.delete(conversations);
  await database.delete(channelIdentities);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
});

afterAll(async () => {
  await client.close();
});

async function aPerson(
  externalId: string,
  phone?: string,
  channel = "telegram"
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel,
    externalId,
    market: "us",
    method: phone ? "verified_phone" : "channel_sender",
    verifiedPhone: phone,
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const id = await ensureConversation(database, {
    channel,
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "us",
  });
  return { identity, conversation: { id } };
}

let jobs = 0;
async function aSchedule(
  person: { readonly identity: { readonly userId: string } },
  change: Partial<typeof scheduledAgentJobs.$inferInsert> = {}
) {
  jobs += 1;
  const owner = `better-auth:${person.identity.userId}`;
  const [job] = await database
    .insert(scheduledAgentJobs)
    .values({
      workspaceId: accessScopeForUser(owner).workspaceId,
      createdByUserId: owner,
      prompt: `job ${String(jobs)}`,
      conversationChannel: "telegram",
      conversationId: "conversation",
      timing: { kind: "once", at: "2030-01-01T00:00:00.000Z" },
      missedRunPolicy: "run_latest",
      status: "active",
      nextRunAt: new Date("2030-01-01T00:00:00.000Z"),
      market: "us",
      ...change,
    })
    .returning();
  if (!job) throw new Error("No schedule.");
  return job;
}

const statusOf = async (id: string) => {
  const [row] = await database
    .select({ status: scheduledAgentJobs.status })
    .from(scheduledAgentJobs)
    .where(eq(scheduledAgentJobs.id, id));
  return row?.status;
};

describe("stopping what someone set up", () => {
  it("reaches a schedule through the principal that owns it", async () => {
    const me = await aPerson("person-1");
    const mine = await aSchedule(me);
    const theirs = await aSchedule(await aPerson("person-2"));
    expect(await pauseSchedulesOf(database, [me.identity.userId])).toBe(1);
    expect(await statusOf(mine.id)).toBe("paused");
    expect(await statusOf(theirs.id)).toBe("active");
  });

  it("clears when it would next go, so nothing is left to come due", async () => {
    const me = await aPerson("person-1");
    const job = await aSchedule(me);
    await pauseSchedulesOf(database, [me.identity.userId]);
    const [row] = await database
      .select({ next: scheduledAgentJobs.nextRunAt })
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.id, job.id));
    expect(row?.next).toBeNull();
  });

  it("finds what it paused, and only that person's, to bring back", async () => {
    const me = await aPerson("person-1");
    const job = await aSchedule(me);
    await aSchedule(await aPerson("person-2"), {
      status: "paused",
      nextRunAt: null,
    });
    await pauseSchedulesOf(database, [me.identity.userId]);
    const paused = await pausedSchedulesOf(database, [me.identity.userId]);
    expect(paused.map(({ id }) => id)).toEqual([job.id]);
    const next = new Date("2031-01-01T00:00:00.000Z");
    await resumeSchedule(database, { id: job.id, nextRunAt: next });
    expect(await statusOf(job.id)).toBe("active");
  });

  it("does nothing for nobody", async () => {
    await aSchedule(await aPerson("person-2"));
    expect(await pauseSchedulesOf(database, [])).toBe(0);
    expect(await pausedSchedulesOf(database, [])).toEqual([]);
  });
});

describe("a schedule from before markets", () => {
  it("names the account behind it, which is what has a number", async () => {
    const me = await aPerson("person-1");
    const job = await aSchedule(me, { market: null });
    await aSchedule(await aPerson("person-2"));
    expect(await listSchedulesWithNoMarket(database, 10)).toEqual([
      { id: job.id, userId: me.identity.userId },
    ]);
  });

  it("is placed, or stops and says why", async () => {
    const placed = await aSchedule(await aPerson("person-1"), { market: null });
    const lost = await aSchedule(await aPerson("person-2"), { market: null });
    await setScheduleMarket(database, { id: placed.id, market: "us" });
    await pauseScheduleWithNoMarket(database, lost.id);
    expect(await listSchedulesWithNoMarket(database, 10)).toEqual([]);
    const [row] = await database
      .select()
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.id, lost.id));
    expect(row?.status).toBe("paused");
    expect(row?.lastError).toContain("no market");
  });
});

describe("who someone is, across channels", () => {
  it("finds an identity on another channel by the same number, and nobody else's", async () => {
    const telegram = await aPerson("tg-1", "+12025550123");
    await aPerson("+12025550123", "+12025550123", "imessage");
    await aPerson("tg-2", "+12025550199");
    const found = await identitiesOfPerson(database, {
      userId: telegram.identity.userId,
      phoneE164: "+12025550123",
    });
    expect(found.map(({ channel }) => channel).toSorted()).toEqual([
      "imessage",
      "telegram",
    ]);
  });

  it("with no number it is only that account", async () => {
    const one = await aPerson("tg-1");
    await aPerson("tg-2");
    const found = await identitiesOfPerson(database, {
      userId: one.identity.userId,
    });
    expect(found.map(({ externalId }) => externalId)).toEqual(["tg-1"]);
  });
});

describe("what the decision reads", () => {
  it("counts only what this path sent, and what is waiting to, for that person", async () => {
    const { identity, conversation } = await aPerson("person-1");
    const other = await aPerson("person-2");
    const now = new Date();
    const out = (conversationId: string, key: string) =>
      reserveOutboundMessage(database, {
        conversationId,
        channel: "telegram",
        idempotencyKey: key,
        body: "words",
      });
    await out(conversation.id, `${proactiveKeyPrefix}reminder:1`);
    await out(conversation.id, `${proactiveKeyPrefix}report:2`);
    await out(conversation.id, "turn-1:reply:0");
    await out(other.conversation.id, `${proactiveKeyPrefix}reminder:3`);
    expect(
      await countProactiveSent(database, {
        userIds: [identity.userId],
        since: new Date(now.getTime() - 60_000),
      })
    ).toBe(2);
    expect(
      await countProactiveSent(database, {
        userIds: [identity.userId],
        since: new Date(now.getTime() + 60_000),
      })
    ).toBe(0);
    expect(
      await countProactiveSent(database, {
        userIds: [],
        since: new Date(0),
      })
    ).toBe(0);
  });

  it("leaves people messaging's own cards and notices out of the day's count (DPT4)", async () => {
    const { identity, conversation } = await aPerson("person-cards");
    const out = (key: string) =>
      reserveOutboundMessage(database, {
        conversationId: conversation.id,
        channel: "telegram",
        idempotencyKey: key,
        body: "words",
      });
    await out(`${proactiveKeyPrefix}reminder:1`);
    // A request card, a group card, an accept, a lapse, a join, an end, a removal and a leave:
    // each a person's doing, never the bot's idea.
    await Promise.all(
      ["pq", "pl", "pa", "pz", "pj", "pe", "pr", "pv"].map((start) =>
        out(`${proactiveKeyPrefix}${start}:row-${start}`)
      )
    );
    expect(
      await countProactiveSent(database, {
        userIds: [identity.userId],
        since: new Date(Date.now() - 60_000),
      })
    ).toBe(1);
  });

  it("knows the last thing they wrote, and not what went out", async () => {
    const { conversation } = await aPerson("person-1");
    expect(await readLastInbound(database, conversation.id)).toBeUndefined();
    await storeInboundMessage(database, {
      conversationId: conversation.id,
      channel: "telegram",
      providerEventId: "event-1",
      providerMessageId: "message-1",
      body: "hello",
    });
    expect(await readLastInbound(database, conversation.id)).toBeInstanceOf(
      Date
    );
  });

  it("tells the next turn what went out since they last wrote, and only that", async () => {
    const { conversation } = await aPerson("person-1");
    const send = async (key: string, body: string) => {
      const reserved = await reserveOutboundMessage(database, {
        conversationId: conversation.id,
        channel: "telegram",
        idempotencyKey: key,
        body,
      });
      await database
        .update(conversationMessages)
        .set({ status: "sent" })
        .where(eq(conversationMessages.idempotencyKey, key));
      return reserved;
    };
    await send(`${proactiveKeyPrefix}reminder:old`, "said before they wrote");
    await storeInboundMessage(database, {
      conversationId: conversation.id,
      channel: "telegram",
      providerEventId: "event-1",
      providerMessageId: "message-1",
      body: "hello",
    });
    // A turn read that message, so what came before it has been seen.
    await database
      .update(conversationMessages)
      .set({ dispatchedAt: new Date() })
      .where(eq(conversationMessages.direction, "in"));
    await send("turn-1:reply:0", "an ordinary answer");
    await send(`${proactiveKeyPrefix}reminder:new`, "call your mother");
    expect(
      await proactiveSinceLastInbound(database, {
        conversationId: conversation.id,
        limit: 5,
      })
    ).toEqual(["call your mother"]);
  });

  it("takes someone's last word on being messaged first, across every hash they have", async () => {
    const write = (
      subjectHash: string,
      action: "given" | "withdrawn",
      at: Date
    ) =>
      database.insert(consentRecords).values({
        subjectHash,
        channel: "telegram",
        market: "us",
        scope: "proactive",
        action,
        source: "natural_language",
        at,
      });
    await write("hash-1", "given", new Date("2030-01-01"));
    await write("hash-2", "withdrawn", new Date("2030-01-02"));
    await write("someone-else", "given", new Date("2030-01-03"));
    const word = await readProactiveConsent(database, ["hash-1", "hash-2"]);
    expect(word?.action).toBe("withdrawn");
    expect(await readProactiveConsent(database, ["nobody"])).toBeUndefined();
  });

  it("reads a conversation with whose it is, and nothing for one that is not there", async () => {
    const { conversation } = await aPerson("person-1", "+12025550123");
    const row = await readConversationForProactive(database, conversation.id);
    expect(row).toMatchObject({
      externalId: "person-1",
      channel: "telegram",
      phoneE164: "+12025550123",
      ageStatus: "unknown",
      market: "us",
    });
    expect(
      await readConversationForProactive(database, "not-a-conversation")
    ).toBeUndefined();
  });
});

async function runMigration(target: PGlite, name: string) {
  const sql = await readFile(
    new URL(`../migrations/${name}`, import.meta.url),
    "utf8"
  );
  /* oxlint-disable eslint/no-await-in-loop -- Statements run in file order. */
  for (const statement of sql.split("--> statement-breakpoint")) {
    if (statement.trim()) await target.exec(statement);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

async function migrateUpTo(target: PGlite, last: string) {
  const names = (await readdir(new URL("../migrations/", import.meta.url)))
    .filter((name) => name.endsWith(".sql") && name <= last)
    .toSorted();
  /* oxlint-disable eslint/no-await-in-loop -- Migrations run in file order. */
  for (const name of names) await runMigration(target, name);
  /* oxlint-enable eslint/no-await-in-loop */
}

function oldJob(
  id: string,
  owner: string,
  channel: string,
  conversation: string
) {
  return `
    INSERT INTO scheduled_agent_jobs
      (id, workspace_id, created_by_user_id, prompt, conversation_channel, conversation_id, timing, missed_run_policy, status)
    VALUES ('${id}', 'w', '${owner}', 'p', '${channel}', '${conversation}', '{"kind":"once","at":"2030-01-01T00:00:00.000Z"}', 'run_latest', 'paused');
  `;
}

describe("the migration that fills in a schedule's channel and market", () => {
  it("moves an old row to our conversation and market, by the account behind its principal", async () => {
    const old = new PGlite();
    try {
      await migrateUpTo(old, "0025_rights_and_retention.sql");
      await old.exec(`
        INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
        VALUES ('account-1', 'a', 'a@channel.invalid', false, now(), now()),
               ('account-2', 'b', 'b@channel.invalid', false, now(), now());
        INSERT INTO workspaces (id) VALUES ('w');
        INSERT INTO workspace_memberships (workspace_id, user_id, role)
        VALUES ('w', 'better-auth:account-1', 'owner'),
               ('w', 'better-auth:account-2', 'owner'),
               ('w', 'better-auth:nobody', 'owner');
        INSERT INTO channel_identities (channel, external_id, user_id, market, method)
        VALUES ('telegram', '7001', 'account-1', 'us', 'channel_sender'),
               ('imessage', '+12025550123', 'account-2', 'in', 'verified_phone');
        INSERT INTO conversations (id, channel, provider_conversation_id, user_id, market)
        VALUES ('00000000-0000-4000-8000-000000000001', 'telegram', '7001', 'account-1', 'us');
      `);
      await old.exec(
        [
          // By the chat id a provider gave, from before a schedule named our row.
          oldJob(
            "10000000-0000-4000-8000-000000000001",
            "better-auth:account-1",
            "telegram",
            "7001"
          ),
          // With no conversation to find, its owner still has a market.
          oldJob(
            "10000000-0000-4000-8000-000000000002",
            "better-auth:account-2",
            "imessage",
            "chat-gone"
          ),
          // Nobody we know, and not on a channel with conversations of ours.
          oldJob(
            "10000000-0000-4000-8000-000000000003",
            "better-auth:nobody",
            "telegram",
            "chat-other"
          ),
          // The web chat's id is a session and stays one.
          oldJob(
            "10000000-0000-4000-8000-000000000004",
            "better-auth:account-1",
            "eve",
            "session-1"
          ),
        ].join("\n")
      );
      await runMigration(old, "0026_market_behaviour.sql");
      const migrated = await old.query<{
        id: string;
        conversation_id: string;
        market: string | null;
      }>(
        "SELECT id, conversation_id, market FROM scheduled_agent_jobs ORDER BY id"
      );
      expect(
        migrated.rows.map(({ conversation_id, market }) => [
          conversation_id,
          market,
        ])
      ).toEqual([
        ["00000000-0000-4000-8000-000000000001", "us"],
        ["chat-gone", "in"],
        ["chat-other", null],
        // What a web session is for is unchanged, apart from what its owner's market says.
        ["session-1", "us"],
      ]);
    } finally {
      await old.close();
    }
  });

  it("lets a schedule say it is on the simulator", async () => {
    const job = await aSchedule(await aPerson("person-1"), {
      conversationChannel: "simulator",
    });
    const [row] = await database
      .select({ channel: scheduledAgentJobs.conversationChannel })
      .from(scheduledAgentJobs)
      .where(
        and(
          eq(scheduledAgentJobs.id, job.id),
          eq(scheduledAgentJobs.status, "active")
        )
      );
    expect(row?.channel).toBe("simulator");
  });
});
