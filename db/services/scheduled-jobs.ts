/**
 * A booking's reminders, dropped by their marks across every conversation of the person's (cold
 * audit 32): a move or a cancel from one chat takes back what the booking set in another, as
 * "forget my bookings" does (`booking-forget.ts`). Only their own reminders, and only ones still
 * to come.
 */
import { and, eq, inArray, or } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { scheduledAgentJobs } from "../schema/schedules";
import type { AuditDatabase } from "./audit/ledger";

export async function deleteBookingReminders<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly workspaceId: string;
    readonly createdByUserId: string;
    /** Each reminder's whole prompt, `booking-reminder <key>`. */
    readonly prompts: readonly string[];
  }
) {
  if (input.prompts.length === 0) return 0;
  const gone = await database
    .update(scheduledAgentJobs)
    .set({ status: "deleted", updatedAt: new Date() })
    .where(
      and(
        eq(scheduledAgentJobs.workspaceId, input.workspaceId),
        eq(scheduledAgentJobs.createdByUserId, input.createdByUserId),
        or(
          eq(scheduledAgentJobs.status, "active"),
          eq(scheduledAgentJobs.status, "paused")
        ),
        inArray(scheduledAgentJobs.prompt, [...input.prompts])
      )
    )
    .returning({ id: scheduledAgentJobs.id });
  return gone.length;
}
