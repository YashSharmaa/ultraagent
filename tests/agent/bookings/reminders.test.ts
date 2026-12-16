/**
 * A move or a cancel drops the booking's reminders across every conversation of the person's,
 * not only the one the change was made in (cold audit 32): the drop goes to the store by marks,
 * scoped to them.
 */
import { describe, expect, it, vi } from "vitest";

const dropped = vi.hoisted(
  (): {
    readonly workspaceId: string;
    readonly createdByUserId: string;
    readonly prompts: readonly string[];
  }[] => []
);

vi.mock("@db/services/scheduled-jobs", () => ({
  deleteBookingReminders: (
    ...[, input]: [object, (typeof dropped)[number]]
  ) => {
    dropped.push(input);
    return Promise.resolve(input.prompts.length);
  },
}));
vi.mock("@db/services/scheduled-agent-jobs", () => ({
  // The conversation the change was made in holds none of them.
  listScheduledAgentJobs: () => Promise.resolve([]),
  updateScheduledAgentJob: () => Promise.resolve(undefined),
  createScheduledAgentJob: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/schedules/exact", () => ({ armReminder: () => undefined }));

const { bookingReminders } = await import("@agent/lib/bookings/desk");

describe("a booking's reminders on a change", () => {
  it("are dropped wherever the person made them", async () => {
    await bookingReminders(
      {
        scope: { userId: "ana", workspaceId: "ws-ana" },
        conversation: {
          conversationChannel: "telegram",
          conversationId: "conversation-b",
        },
      },
      "us"
    )({ drop: ["bk1:before"], add: [] });
    expect(dropped).toEqual([
      {
        workspaceId: "ws-ana",
        createdByUserId: "ana",
        prompts: ["booking-reminder bk1:before"],
      },
    ]);
  });
});
