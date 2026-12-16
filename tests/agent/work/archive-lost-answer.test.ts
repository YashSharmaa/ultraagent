/**
 * An [Archive n] on the inbox card whose answer was lost (ONP10): it may have archived, so the line
 * never says nothing changed. The row stays open, so nothing of ours archives it again by itself and
 * only their own next tap does. A clear refusal keeps today's words. The card's store and the chat
 * are stood in for at their service boundaries, the mailbox at its connected-account call. Made-up
 * sender.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { PortError } from "@core/ports/common";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface World {
  /** Each line said in the chat. */
  readonly said: string[];
  /** What their mailbox's archive fails with, where it fails. */
  failure: Error | undefined;
  archives: number;
  ticks: number;
}
const world = vi.hoisted((): World => ({
  said: [],
  failure: undefined,
  archives: 0,
  ticks: 0,
}));

const card = vi.hoisted(() => ({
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
    read: 1,
    notRead: 0,
    counts: {
      more: 0,
      newsletter: 0,
      notification: 0,
      linkedin: 0,
      receipt: 0,
      deck: 0,
      fyi: 0,
      unsorted: 0,
    },
    rows: [
      {
        flagged: false,
        maybe: false,
        state: "open",
        threadId: "t-1",
        messageIds: ["m-1"],
        who: "Ana Gomez",
        address: "ana@acme.example",
        subject: "PO for Thursday",
        why: "Can you confirm Thursday 3pm works?",
        at: Date.parse("2026-11-26T08:00:00Z"),
      },
    ],
  },
}));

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
  changeWorkCard: () => {
    world.ticks += 1;
    return Promise.resolve(undefined);
  },
}));
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  onConnectedAccount: () => {
    world.archives += 1;
    return world.failure === undefined
      ? Promise.resolve({ updated: 1 })
      : Promise.reject(world.failure);
  },
}));
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: (input: { readonly body: string }) => {
    world.said.push(input.body);
    return Promise.resolve("landed");
  },
}));

const { passDeskTap } = await import("@agent/lib/work/cards");

afterEach(() => {
  world.said.length = 0;
  world.failure = undefined;
  world.archives = 0;
  world.ticks = 0;
});

/** A tap on [Archive 1], as the channel hands it over. */
function archiveTap() {
  const conversation = { channel: "telegram" as const, conversationId: "42" };
  return passDeskTap({
    // SAFETY: a desk tap never reads its door; only a monitor's tap hands it on.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Never read by a desk tap.
    door: {} as never,
    event: {
      type: "choice.in",
      conversation,
      eventId: `ev-${String(world.archives)}`,
      occurredAt: new Date().toISOString(),
      message: { conversation, messageId: "card-message" },
      senderId: "42",
      transport: "telegram",
      optionId: "w:card0001:1:a",
    },
  });
}

describe("an [Archive] whose answer was lost (ONP10)", () => {
  it.each([
    [
      "lost",
      () =>
        new PortError("connector.outcome_unknown", "Lost.", {
          retryable: true,
        }),
      "I couldn't tell whether that archived, so it may have. Check your archive first: I won't archive it again unless you tap Archive.",
    ],
    [
      "refused",
      () => new PortError("connector.bad_request", "Refused."),
      "That didn't archive, and nothing changed. Try again in a moment.",
    ],
  ] as const)(
    "an archive %s says its own line, leaves the row open, and goes again only on their tap",
    async (_how, fails, line) => {
      world.failure = fails();
      expect(await archiveTap()).toBe("handled");
      expect(world.archives).toBe(1);
      expect(world.said).toEqual([line]);
      expect(world.ticks).toBe(0);
      world.failure = undefined;
      await archiveTap();
      expect(world.archives).toBe(2);
    }
  );
});
