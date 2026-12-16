/**
 * Pausing the account from a second route (F51, AS-01) on a real SQL engine with the
 * real rights services: "pause my account" from a linked chat stops every job of the person's and
 * holds every channel of theirs until "resume my account" comes from that same chat; the other
 * chat cannot lift it. Made-up people and rows.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ScheduleToFn } from "eve/schedules";
import * as Database from "@db";
import controlPlane from "@config/control-plane";
import { pauseRequestIn } from "@core/rights/requests";
import type { RightsPerson } from "@agent/lib/rights/desk";
import { applyTreeSchema } from "../helpers/living-world";
import { aPersonWhoUsedEverything, countRows } from "./fixtures";

const client = new PGlite();
const database = drizzle(client);
const told: string[] = [];
const cancelled: string[] = [];

vi.mock("@agent/lib/rights/desk", () => ({
  tellPerson: (_person: RightsPerson, _key: string, text: string) => {
    told.push(text);
    return Promise.resolve({ landed: true });
  },
}));
vi.mock("@agent/lib/orchestration/start", () => ({
  cancelTasks: (_to: ScheduleToFn | undefined, ids: readonly string[]) => {
    cancelled.push(...ids);
    return Promise.resolve(ids.map((rootId) => ({ rootId })));
  },
}));

const { answerPause, pausedSender } = await import("@agent/lib/rights/pause");
const { mayRunFor } = await import("@agent/lib/rights/may-run");
/** Whether background work for these accounts waits now (SAF42). */
const held = async (userIds: readonly string[]) =>
  !(await mayRunFor(userIds)).runs;
const copy = controlPlane.copy.rights;
const later = new Date(Date.now() + 2 * 86_400_000).toISOString();

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
}, 120_000);

afterAll(async () => {
  await client.close();
});

describe("the words", () => {
  it("reads a pause and a resume in a whole message, and nothing a job's own words say", () => {
    expect(pauseRequestIn("pause my account")).toBe("pause");
    expect(pauseRequestIn("Please freeze my account now")).toBe("pause");
    expect(pauseRequestIn("pause everything")).toBe("pause");
    // A polite ask is the ask: the door strips "can you", as it does for every right.
    expect(pauseRequestIn("can you pause my account")).toBe("pause");
    expect(pauseRequestIn("resume my account")).toBe("resume");
    expect(pauseRequestIn("unpause everything")).toBe("resume");
    for (const ordinary of [
      "pause",
      "pause #3",
      "pause the fare watch",
      "resume",
      "how do I pause my account on netflix",
    ]) {
      expect({ ordinary, kind: pauseRequestIn(ordinary) }).toEqual({
        ordinary,
        kind: undefined,
      });
    }
  });
});

describe("a pause from a linked chat (F51)", () => {
  it("stops sends and jobs on every channel until resume comes from the chat that paused it", async () => {
    const asha = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "asha-51", word: "ashapause" }
    );
    const { userId, conversationId, subject } = asha;
    // Her second route, linked to the same account: a WhatsApp number.
    const whatsappId = "61400000051";
    await client.query(
      `INSERT INTO channel_identities (channel, external_id, user_id, market, method) VALUES ('whatsapp', $1, $2, 'us', 'channel_sender')`,
      [whatsappId, userId]
    );
    const job = randomUUID();
    await client.query(
      `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status)
       VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'research', 'job', 'job', 'job', 10, $5, 1000, 'trace', 'running')`,
      [job, conversationId, userId, subject, later]
    );
    const fromWhatsapp: RightsPerson = {
      userId,
      workspaceId: asha.workspaceId,
      subject: "whatsapp-subject-51",
      channel: "whatsapp",
      market: "us",
      conversation: { channel: "whatsapp", conversationId: whatsappId },
    };
    const fromSimulator: RightsPerson = {
      ...fromWhatsapp,
      subject,
      channel: "simulator",
      conversation: { channel: "simulator", conversationId: "thread-asha-51" },
    };
    expect(await pausedSender("simulator", "asha-51")).toBe(false);

    await answerPause({ person: fromWhatsapp, kind: "pause", key: "k1" });
    expect(told.at(-1)).toBe(copy.pauseOn);
    // Every channel of hers is held, the first one included, and her running job stopped.
    expect(await pausedSender("simulator", "asha-51")).toBe(true);
    expect(await pausedSender("whatsapp", whatsappId)).toBe(true);
    expect(await held([userId])).toBe(true);
    expect(cancelled).toEqual([job]);

    // Whoever holds the first phone cannot lift it.
    await answerPause({ person: fromSimulator, kind: "resume", key: "k2" });
    expect(told.at(-1)).toBe(copy.pauseElsewhere);
    expect(await pausedSender("simulator", "asha-51")).toBe(true);

    await answerPause({ person: fromWhatsapp, kind: "resume", key: "k3" });
    expect(told.at(-1)).toBe(copy.pauseResumed);
    expect(await pausedSender("simulator", "asha-51")).toBe(false);
    expect(await held([userId])).toBe(false);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM account_pauses WHERE user_id = '${userId}'`
      )
    ).toBe(0);
  });
});

describe("the gate every background claim reads (SAF42)", () => {
  it("holds work on an account linked by number to the one that paused, and lets it go on resume", async () => {
    const ravi = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "ravi-42", word: "ravipause" }
    );
    const phone = "+61400000042";
    await client.query(
      `UPDATE channel_identities SET phone_e164 = $1 WHERE user_id = $2`,
      [phone, ravi.userId]
    );
    // A second account of his, found only by his number: its chains and routines are his too.
    const other = randomUUID();
    await client.query(
      `INSERT INTO "user" (id, name, email) VALUES ($1, 'Ravi', $2)`,
      [other, `${other}@example.com`]
    );
    await client.query(
      `INSERT INTO channel_identities (channel, external_id, user_id, market, method, phone_e164) VALUES ('whatsapp', '61400000042', $1, 'us', 'channel_sender', $2)`,
      [other, phone]
    );
    expect(await held([other])).toBe(false);
    const fromSimulator: RightsPerson = {
      userId: ravi.userId,
      workspaceId: ravi.workspaceId,
      subject: ravi.subject,
      channel: "simulator",
      market: "us",
      conversation: { channel: "simulator", conversationId: "thread-ravi-42" },
    };
    await answerPause({
      person: fromSimulator,
      kind: "pause",
      key: "r1",
      phoneE164: phone,
    });
    expect(await held([other])).toBe(true);
    expect(await held([ravi.userId])).toBe(true);
    // A routine names its owner as an access principal: the same pause holds it.
    expect(await held([`better-auth:${other}`])).toBe(true);
    await answerPause({
      person: fromSimulator,
      kind: "resume",
      key: "r2",
      phoneE164: phone,
    });
    expect(await held([other])).toBe(false);
  });

  it("holds a monitor's look in a conversation of someone paused, and holds it when the conversation cannot be read (SAF42, the cold check)", async () => {
    const { mayRunIn } = await import("@agent/lib/rights/may-run");
    const mina = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "mina-42", word: "minapause" }
    );
    expect((await mayRunIn(mina.conversationId)).runs).toBe(true);
    await answerPause({
      person: {
        userId: mina.userId,
        workspaceId: mina.workspaceId,
        subject: mina.subject,
        channel: "simulator",
        market: "us",
        conversation: {
          channel: "simulator",
          conversationId: "thread-mina-42",
        },
      },
      kind: "pause",
      key: "m1",
    });
    const standing = await mayRunIn(mina.conversationId);
    expect(standing.runs).toBe(false);
    // It waits a little, then is looked at again: never ended.
    expect(standing).toMatchObject({ runs: false, reason: "paused" });
    expect("until" in standing ? standing.until : 0).toBeGreaterThan(
      Date.now()
    );
    await client.query(
      `ALTER TABLE conversations RENAME TO conversations_away`
    );
    try {
      const unread = await mayRunIn(randomUUID());
      expect(unread.runs, "a conversation nobody could read ran").toBe(false);
    } finally {
      await client.query(
        `ALTER TABLE conversations_away RENAME TO conversations`
      );
    }
  });
});

describe("a pause that cannot be read (finding 48)", () => {
  it("counts as paused for what holds work back, while the door still lets them in", async () => {
    await client.query(
      `ALTER TABLE account_pauses RENAME TO account_pauses_away`
    );
    try {
      expect(
        await held([randomUUID()]),
        "a read that failed let held work through"
      ).toBe(true);
      expect(await pausedSender("simulator", "nobody-48")).toBe(false);
    } finally {
      await client.query(
        `ALTER TABLE account_pauses_away RENAME TO account_pauses`
      );
    }
  });
});
