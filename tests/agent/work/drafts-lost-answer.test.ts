/**
 * An approved draft whose send lost its answer (ONP10): it may have gone, so the batch's result for
 * it never says nothing was sent. It is unmarked, as a failure's is, so nothing of ours sends it by
 * itself and only their own next ask does. A clear refusal keeps today's words. Made-up draft.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PortError } from "@core/ports/common";
import type { WorkDraftRow } from "@db/services/work";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface World {
  failure: Error | undefined;
  sends: number;
  marked: string[];
  unmarked: string[];
}
const world = vi.hoisted((): World => ({
  failure: undefined,
  sends: 0,
  marked: [],
  unmarked: [],
}));

vi.mock("@compose/production", () => ({ productionComposition: {} }));
vi.mock("@agent/lib/principal-scope", () => ({
  scopeFromPrincipal: () => ({ userId: "user-1", workspaceId: "w-1" }),
}));
vi.mock("@agent/lib/turn-routing", () => ({
  resolveTurnRouting: () => Promise.resolve({ market: "us" }),
}));
vi.mock("@db/services/user-profile", () => ({
  readUserProfile: () => Promise.resolve({ firstName: "Asha" }),
}));
vi.mock("@db/services/work", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  markWorkDraftSent: (id: string) => {
    if (world.marked.includes(id) && !world.unmarked.includes(id)) {
      return Promise.resolve(false);
    }
    world.marked.push(id);
    world.unmarked = world.unmarked.filter((each) => each !== id);
    return Promise.resolve(true);
  },
  unmarkWorkDraftSent: (id: string) => {
    world.unmarked.push(id);
    return Promise.resolve(undefined);
  },
}));
vi.mock("@agent/lib/messaging/third-party", () => ({
  asThirdPartyMessage: (input: { readonly body: string }) =>
    Promise.resolve({ body: input.body, delivered: () => Promise.resolve() }),
}));
vi.mock("@agent/lib/google-workspace/gmail", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendGmail: () => {
    world.sends += 1;
    return world.failure === undefined
      ? Promise.resolve({ id: "sent-1" })
      : Promise.reject(world.failure);
  },
}));

const { sendTheseDrafts } = await import("@agent/lib/work/drafts");

beforeEach(() => {
  world.failure = undefined;
  world.sends = 0;
  world.marked = [];
  world.unmarked = [];
});

// SAFETY: a batch send reads only the session's own person from its context.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only `session.auth` is read.
const ctx = {
  session: {
    auth: { current: { principalId: "better-auth:user-1" } },
  },
} as never;

/** One approved draft of theirs, as its row stands. */
const draft: WorkDraftRow = {
  id: "draft-1",
  userId: "user-1",
  provider: "google",
  appConnectionId: null,
  grantProvider: "google",
  conversationId: "conversation-1",
  providerDraftId: null,
  threadId: null,
  inReplyTo: null,
  to: ["ap@contoso.example"],
  cc: [],
  subject: "Invoice 12",
  body: "Hello, a quick note on invoice 12.",
  cardRow: null,
  createdAt: new Date("2026-12-08T00:00:00Z"),
  sentAt: null,
  expiresAt: new Date("2026-12-15T00:00:00Z"),
};

describe("an approved draft whose send lost its answer (ONP10)", () => {
  it("says it may have gone, is unmarked so only their next ask sends it, and is sent once", async () => {
    world.failure = new PortError("connector.outcome_unknown", "Lost.", {
      retryable: true,
    });
    const [result] = await sendTheseDrafts(ctx, [draft]);
    expect(world.sends).toBe(1);
    expect(result?.sent).toBe(false);
    expect(result?.note).toMatch(/so it may have/u);
    expect(result?.note).toMatch(/never send it again unless they ask/u);
    expect(result?.note).not.toMatch(/nothing was sent/u);
    expect(world.unmarked).toEqual(["draft-1"]);
    // Their own next ask is what sends it.
    world.failure = undefined;
    const [again] = await sendTheseDrafts(ctx, [draft]);
    expect(again?.sent).toBe(true);
    expect(world.sends).toBe(2);
  });

  it("a refusal keeps today's words", async () => {
    world.failure = new PortError("connector.bad_request", "Refused.");
    const [result] = await sendTheseDrafts(ctx, [draft]);
    expect(result?.note).toBe("it did not go; nothing was sent for this one");
    expect(world.unmarked).toEqual(["draft-1"]);
  });
});
