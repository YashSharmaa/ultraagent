/**
 * A reminder set from a row of the inbox card says what is true of the row (decision SXS3-15, the
 * cold check of step x3). Step x3 gave a notice row [Archive n] [Remind n] and no [Draft n], since
 * nobody can be replied to, but both ways a reminder is set still wrote 'Reminder: reply to {who}
 * about "{subject}".': on the acceptance run's three notices (2026-11-26, scenario 16) a tap on
 * Remind 3 would have sent 'Reminder: reply to Code Host about "[acme/app] Security scans
 * failed".', and Remind 1 to reply to a no-reply renewal notice. Here the tap ([Remind n]) and their
 * words ("remind me about 3", `inbox-act`) set it through the real code; the card's store, the
 * schedule's store and the chat are stood in for at their service boundaries. Made-up senders, close
 * to the run's own.
 */
import { piecesText } from "@core/orchestration/job-words";
import type * as EveTools from "eve/tools";
import type * as Jobs from "@db/services/scheduled-agent-jobs";
import { afterEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";
import { withEvaluableDynamic } from "@tests/helpers/dynamic";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface World {
  /** Each reminder's words, as the schedule's store was handed them. */
  readonly jobs: { readonly prompt: string; readonly say: string }[];
  /** Each line said in the chat. */
  readonly said: string[];
}
const world = vi.hoisted((): World => ({ jobs: [], said: [] }));

/** The run's three notices, and a person who waits on a reply, as the card keeps them. */
const card = vi.hoisted(() => {
  const open = { flagged: false, maybe: false, state: "open" } as const;
  const morning = Date.parse("2026-11-26T08:00:00Z");
  return {
    id: "card-1",
    tag: "card0001",
    kind: "inbox",
    userId: "user-1",
    scopeUserId: "user-1",
    workspaceId: "workspace-1",
    conversationId: "conv-1",
    market: "us",
    subjectHash: "subject-1",
    provider: "google",
    expiresAt: new Date(Date.now() + 86_400_000),
    card: {
      tag: "card0001",
      provider: "google",
      since: Date.parse("2026-11-23T08:00:00Z"),
      zone: "Asia/Kolkata",
      unreadOnly: true,
      read: 40,
      notRead: 0,
      counts: {
        more: 0,
        newsletter: 20,
        notification: 12,
        linkedin: 0,
        receipt: 4,
        deck: 0,
        fyi: 0,
        unsorted: 0,
      },
      rows: [
        {
          ...open,
          threadId: "t-1",
          messageIds: ["m-1"],
          who: "Cloudly",
          address: "no-reply@cloudly.example",
          subject: "Your Ultra plan renews on 3 Dec",
          why: "Your Ultra plan renews on 3 Dec for $236.",
          at: morning - 60_000,
          notice: true,
        },
        {
          ...open,
          threadId: "t-2",
          messageIds: ["m-2"],
          who: "Card Alerts",
          address: "alerts@bank.example",
          subject: "Purchase converted to EMI",
          why: "Your purchase of ₹10,828 on card XX8005 on 25 Nov has been converted to EMI as per your request.",
          at: morning - 120_000,
          notice: true,
        },
        {
          ...open,
          threadId: "t-3",
          messageIds: ["m-3"],
          who: "Code Host",
          address: "notifications@codehost.example",
          subject: "[acme/app] Security scans failed",
          why: "The Security scans check failed on pull request #136 in acme/app.",
          at: morning - 180_000,
          notice: true,
        },
        {
          ...open,
          threadId: "t-4",
          messageIds: ["m-4"],
          who: "Ana Gomez",
          address: "ana@acme.example",
          subject: "PO for Thursday",
          why: "Can you confirm Thursday 3pm works?",
          at: morning - 240_000,
        },
      ],
    },
  };
});

vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    stackFor: () => ({}),
  },
}));
vi.mock("@db/services/tasks", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  conversationIdFor: () => Promise.resolve("conv-1"),
}));
vi.mock("@db/services/messaging", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  findChannelIdentity: () =>
    Promise.resolve({ userId: "user-1", market: "us", phoneE164: null }),
  zoneFactsOf: () => Promise.resolve(undefined),
}));
vi.mock("@db/services/work", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readWorkCard: () => Promise.resolve(card),
  latestWorkCard: () => Promise.resolve(card),
  // The tick is not this test's: the row stays open, and nothing is redrawn.
  changeWorkCard: () => Promise.resolve(undefined),
}));
vi.mock("@db/services/proactive", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readConversationForProactive: () => Promise.resolve({ channel: "telegram" }),
}));
vi.mock("@db/services/scheduled-agent-jobs", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createScheduledAgentJob: (
    _scope: Parameters<typeof Jobs.createScheduledAgentJob>[0],
    job: Parameters<typeof Jobs.createScheduledAgentJob>[1]
  ) => {
    // Its task as the routine's row keeps it in plain text, worded from the caller's view (PRG297).
    world.jobs.push({
      prompt: piecesText(job.prompts, [job.prompt]),
      say: job.say ?? "",
    });
    return Promise.resolve({ id: "job-1", ...job });
  },
}));
vi.mock("@agent/lib/schedules/exact", () => ({ armReminder: () => undefined }));
vi.mock("@agent/lib/turn-routing", () => ({
  resolveTurnRouting: () => Promise.resolve({ market: "us" }),
}));
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: (input: { readonly body: string }) => {
    world.said.push(input.body);
    return Promise.resolve("landed");
  },
}));

const { passDeskTap } = await import("@agent/lib/work/cards");
const { inboxAct } = await import("@agent/tools/triage");

afterEach(() => {
  world.jobs.length = 0;
  world.said.length = 0;
});

/** A tap on one of the card's buttons, as the channel hands it over. */
function tap(optionId: string) {
  const conversation = { channel: "telegram" as const, conversationId: "42" };
  return passDeskTap({
    // SAFETY: a desk tap never reads its door; only a monitor's tap hands it on.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Never read by a desk tap.
    door: {} as never,
    event: {
      type: "choice.in",
      conversation,
      eventId: `ev-${optionId}`,
      occurredAt: new Date().toISOString(),
      message: { conversation, messageId: "card-message" },
      senderId: "42",
      transport: "telegram",
      optionId,
    },
  });
}

/** Their own turn, for "remind me about 3" typed. */
const context = toolContextFor({
  toolName: "inbox-act",
  auth: {
    current: messagingAuth({
      userId: "user-1",
      channel: "telegram",
      conversationId: "conv-1",
      conversation: { channel: "telegram", conversationId: "42" },
      market: "us",
      route: "work",
      turnKey: "turn-1",
      inboundId: 1n,
      subjectHash: "subject-1",
    }),
    initiator: null,
  },
});

describe("a reminder from a notice row says to check it, never to reply (SXS3-15)", () => {
  it("sets the run's failed check from its [Remind 3] as one to check", async () => {
    expect(await tap("w:card0001:3:r")).toBe("handled");
    expect(world.jobs).toEqual([
      {
        say: 'Reminder: check "[acme/app] Security scans failed" from Code Host.',
        prompt:
          'Remind them to check "[acme/app] Security scans failed" from Code Host.',
      },
    ]);
  });

  it("sets the no-reply renewal from its [Remind 1] as one to check", async () => {
    await tap("w:card0001:1:r");
    expect(world.jobs.map((job) => job.say)).toEqual([
      'Reminder: check "Your Ultra plan renews on 3 Dec" from Cloudly.',
    ]);
    expect(world.jobs.every((job) => !/\breply\b/u.test(job.say))).toBe(true);
  });

  it('says the same where they typed "remind me about 3"', async () => {
    const done = await inboxAct.execute({ row: 3, action: "remind" }, context);
    expect(done).toMatchObject({ done: true });
    expect(world.jobs.map((job) => job.say)).toEqual([
      'Reminder: check "[acme/app] Security scans failed" from Code Host.',
    ]);
    expect(world.jobs.map((job) => job.prompt)).toEqual([
      'Remind them to check "[acme/app] Security scans failed" from Code Host.',
    ]);
  });

  it("keeps a person's row as one to reply to, by a tap and by their words", async () => {
    await tap("w:card0001:4:r");
    await inboxAct.execute({ row: 4, action: "remind" }, context);
    expect(world.jobs.map((job) => job.say)).toEqual([
      'Reminder: reply to Ana Gomez about "PO for Thursday".',
      'Reminder: reply to Ana Gomez about "PO for Thursday".',
    ]);
  });
});
