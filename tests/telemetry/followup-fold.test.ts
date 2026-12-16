/**
 * E11 version 2 and E12, folded nightly (plan 7.4; EQ63): follow-ups after a moment and every other
 * line we started apart, each with how many had a message back within a day, the follow-ups'
 * offers and the ones taken, reactions on them and check-ins withdrawn, kept as counts that name
 * nobody. Read back for a week, each share needs 20 behind it. Made-up people on real SQL (PGlite).
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { followUpDaily } from "@db/schema/eq";
import { offers } from "@db/schema/errands";
import { kpiDaily } from "@db/schema/kpis";
import { conversationMessages } from "@db/schema/messaging";
import { consentRecords } from "@db/schema/rights";
import { countEqDay, readFollowUpWeek } from "@db/services/eq-counts";
import { foldFollowUps } from "@db/services/kpi-fold";
import { applyTreeSchema, seedPerson } from "@tests/helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const day = "2026-11-09";
const at = (iso: string) => new Date(`${iso}Z`);

async function line(input: {
  readonly conversationId: string;
  readonly key: string;
  readonly sentAt: Date;
}) {
  await database.insert(conversationMessages).values({
    conversationId: input.conversationId,
    channel: "telegram",
    direction: "out",
    body: "Hope the interview went well",
    idempotencyKey: input.key,
    status: "sent",
    dispatchedAt: input.sentAt,
    createdAt: input.sentAt,
  });
}

async function reply(conversationId: string, sentAt: Date) {
  await database.insert(conversationMessages).values({
    conversationId,
    channel: "telegram",
    direction: "in",
    body: "it went well thanks",
    status: "received",
    createdAt: sentAt,
  });
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  const first = await seedPerson(database, {
    chat: 101,
    disclosedAt: at("2026-11-01T00:00:00"),
  });
  const second = await seedPerson(database, {
    chat: 102,
    disclosedAt: at("2026-11-01T00:00:00"),
  });
  // A follow-up answered within the day, whose offer was taken.
  await line({
    conversationId: first.conversationId,
    key: "proactive:help:moment:aaa",
    sentAt: at("2026-11-09T10:00:00"),
  });
  await reply(first.conversationId, at("2026-11-09T21:00:00"));
  await database.insert(offers).values({
    conversationId: first.conversationId,
    userId: first.userId,
    market: "us",
    channel: "telegram",
    source: "help",
    action: "tool",
    tool: "draft_email",
    label: "a thank-you note",
    line: "Want me to draft a thank-you note?",
    messageKey: "proactive:help:moment:aaa",
    state: "taken",
    expiresAt: at("2026-11-10T10:00:00"),
  });
  // A follow-up answered only after a day, and a clash line nobody answered.
  await line({
    conversationId: second.conversationId,
    key: "proactive:help:moment:bbb",
    sentAt: at("2026-11-09T09:00:00"),
  });
  await reply(second.conversationId, at("2026-11-10T12:00:00"));
  await line({
    conversationId: second.conversationId,
    key: "proactive:help:clash:ccc",
    sentAt: at("2026-11-09T08:00:00"),
  });
  // A line the day before, which this day's fold leaves alone.
  await line({
    conversationId: first.conversationId,
    key: "proactive:help:moment:zzz",
    sentAt: at("2026-11-08T23:00:00"),
  });
  await countEqDay(database, {
    name: "eq.followup",
    code: "reacted",
    market: "us",
    at: Date.parse("2026-11-09T11:00:00Z"),
  });
  await database.insert(consentRecords).values({
    subjectHash: "made-up-hash",
    channel: "telegram",
    market: "us",
    // The scope this round adds (EQ7): "no check-ins", or any stop that withdraws it.
    scope: "checkins",
    action: "withdrawn",
    source: "words",
    at: at("2026-11-09T12:00:00"),
  });
}, 120_000);

afterAll(async () => {
  await client.close();
});

describe("the nightly fold of lines we started (EQ63)", () => {
  it("keeps care and logistics apart, with answers, offers, reactions and stops", async () => {
    expect(await foldFollowUps(database, day)).toBe(1);
    const [row] = await database.select().from(followUpDaily);
    expect(row).toMatchObject({
      day,
      market: "us",
      careSent: 2,
      careAnswered: 1,
      careOffered: 1,
      careTaken: 1,
      careReacted: 1,
      checkinsStopped: 1,
      logisticsSent: 1,
      logisticsAnswered: 0,
    });
    // Run again, it comes out the same.
    await foldFollowUps(database, day);
    expect(await database.select().from(followUpDaily)).toHaveLength(1);
  });

  it("holds every share to 20 behind it when read for a week", async () => {
    const week = await readFollowUpWeek(database, { to: day, market: "us" });
    expect(week.followUps).toMatchObject({
      perActiveAccount: null,
      answered: null,
      stopped: null,
      guardrailTripped: false,
    });
    await database
      .update(followUpDaily)
      .set({ careSent: 40, careAnswered: 20, checkinsStopped: 4 });
    await database.insert(kpiDaily).values({
      day,
      market: "us",
      population: "tester",
      accountsWau: 50,
    });
    const busier = await readFollowUpWeek(database, { to: day, market: "us" });
    // 4 stops of 40 on one day is not yet enough for E12's stop chart (EQ-STOP-CUSUM, SQ6).
    expect(busier.followUps).toMatchObject({
      perActiveAccount: 0.8,
      answered: 0.5,
      stopped: 0.1,
      guardrailTripped: false,
    });
    await database.update(followUpDaily).set({ checkinsStopped: 8 });
    const stopping = await readFollowUpWeek(database, {
      to: day,
      market: "us",
    });
    expect(stopping.followUps).toMatchObject({
      stopped: 0.2,
      guardrailTripped: true,
    });
  });
});
