/**
 * A booking's reminders are dropped wherever the person made them: a move or a cancel from one of
 * their conversations takes back the reminders a booking made in another, as a forget already does
 * (cold audit 32). Someone else's reminder with the same words is left alone. On real SQL.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { user } from "@db/schema/auth";
import { scheduledAgentJobs } from "@db/schema/schedules";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { deleteBookingReminders } from "@db/services/scheduled-jobs";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  for (const id of ["ana", "ben"]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Two people, one after the other.
    await database
      .insert(user)
      .values({ id, name: id, email: `${id}@channel.invalid` });
    // oxlint-disable-next-line eslint/no-await-in-loop -- Two people, one after the other.
    await database.insert(workspaces).values({ id: `ws-${id}` });
    // oxlint-disable-next-line eslint/no-await-in-loop -- Two people, one after the other.
    await database
      .insert(workspaceMemberships)
      .values({ workspaceId: `ws-${id}`, userId: id, role: "owner" });
  }
});

afterAll(async () => {
  await client.close();
});

const job = (userId: string, conversationId: string, prompt: string) => ({
  workspaceId: `ws-${userId}`,
  createdByUserId: userId,
  prompt,
  conversationChannel: "telegram" as const,
  conversationId,
  timing: { kind: "once", at: "2026-12-04T16:00:00.000Z" },
});

describe("a booking's reminders, dropped", () => {
  it("go from every conversation of theirs, and from nobody else's", async () => {
    await database
      .insert(scheduledAgentJobs)
      .values([
        job("ana", "conversation-a", "booking-reminder bk1:before"),
        job("ana", "conversation-b", "booking-reminder bk1:cancel_by"),
        job("ana", "conversation-b", "booking-reminder bk2:before"),
        job("ben", "conversation-c", "booking-reminder bk1:before"),
      ]);
    const dropped = await deleteBookingReminders(database, {
      workspaceId: "ws-ana",
      createdByUserId: "ana",
      prompts: [
        "booking-reminder bk1:before",
        "booking-reminder bk1:cancel_by",
      ],
    });
    expect(dropped).toBe(2);
    const left = await database
      .select({
        prompt: scheduledAgentJobs.prompt,
        by: scheduledAgentJobs.createdByUserId,
      })
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.status, "active"));
    expect(left).toEqual(
      expect.arrayContaining([
        { prompt: "booking-reminder bk2:before", by: "ana" },
        { prompt: "booking-reminder bk1:before", by: "ben" },
      ])
    );
    expect(left).toHaveLength(2);
  });
});
