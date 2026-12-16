/**
 * "Send the link again" (PW10). On a live bot the link for a draft took two asks: the model
 * called google-connect again with nothing named, and on an account that already reads, that was
 * "already allows that" and no link; only the second ask, once the model named mail.draft, sent one.
 * Now a link of theirs from the last few minutes that asked for more than they allow is asked for
 * again, on real SQL with only the chat and the account read faked. Made-up people.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ToolContext } from "eve/tools";
import type { ConversationRef } from "@core/ports/channel";
import { connectorAttempts } from "@db/schema/connectors";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { freshDatabase } from "@tests/rights/fixtures";

const { client, database, migrated } = freshDatabase();

/** What reached the chat, and what their Google account allows as the link reads it. */
interface Far {
  readonly said: string[];
  abilities: readonly string[];
}
const far = vi.hoisted((): Far => ({
  said: [],
  abilities: ["mail.read", "calendar.read", "contacts.read"],
}));

vi.mock("@db", () => ({
  get db() {
    return database;
  },
}));
vi.mock("@db/services/connectors", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readConnectorAccount: () =>
    Promise.resolve({
      account: "primary",
      status: "active",
      abilities: far.abilities,
    }),
}));
vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({
      tell: (_conversation: ConversationRef, text: string) => {
        far.said.push(text);
        return Promise.resolve([{ mode: "native", id: "sent-1" }]);
      },
    }),
}));
vi.mock("@compose/production", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  productionComposition: {
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    ledger: {
      record: () => Promise.resolve(true),
      require: () => Promise.resolve(),
    },
    telemetry: {
      newTraceId: () => "0".repeat(32),
      span: () => undefined,
      metric: () => undefined,
    },
    world: () => Promise.resolve({}),
    // A connector that can ask for every scope it names, so no link waits on the founders (WA2).
    stackFor: () => ({ connectorFor: () => ({}) }),
  },
  ledgerJobs: {},
  ledgerKeyring: () => undefined,
}));

vi.stubEnv("BETTER_AUTH_URL", "https://assistant.example");
vi.stubEnv("LIVE_TUNNEL", "");
const { freshConnectLink, sendConnectLink } =
  await import("@agent/lib/google-workspace/connect");

let conversationId = "";
let userId = "";
let turns = 0;

/** A turn of theirs in this chat, as the tool gets it. */
function aTurn(): ToolContext["session"]["auth"] {
  turns += 1;
  return {
    current: messagingAuth({
      userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey: `turn-${String(turns)}`,
      inboundId: BigInt(turns),
      subjectHash: "subject-link-again",
    }),
    initiator: null,
  };
}

const linked = /https:\/\/assistant\.example\/connect\/link\/[\w-]{43}/u;

beforeAll(async () => {
  await migrated();
});

beforeEach(async () => {
  far.said.length = 0;
  far.abilities = ["mail.read", "calendar.read", "contacts.read"];
  await database.delete(connectorAttempts);
  const id = `person-${crypto.randomUUID()}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: id,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${id}@channel.invalid`,
  });
  userId = identity.userId;
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${id}`,
    userId,
    market: "dev",
  });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await client.close();
});

describe("a link sent again asks for what the last one asked (PW10)", () => {
  it("sends the draft's link again on the first ask, with nothing named", async () => {
    const first = await sendConnectLink(aTurn(), ["mail.draft"], "google");
    expect(first.said).toBe(true);
    // "send the link again": the model names nothing new.
    const again = await sendConnectLink(aTurn(), [], "google");
    expect(again.said).toBe(true);
    expect(far.said).toHaveLength(2);
    expect(far.said[1]).toMatch(linked);
    const attempts = await database.select().from(connectorAttempts);
    expect(attempts).toHaveLength(2);
    for (const attempt of attempts) {
      expect(attempt.abilities).toContain("mail.draft");
    }
  });

  it("goes as one message with one fresh link, in the words and tip 'it's not working' gets (V333-2)", async () => {
    await sendConnectLink(aTurn(), ["mail.draft"], "google");
    await sendConnectLink(aTurn(), [], "google");
    expect(far.said).toHaveLength(2);
    const again = far.said[1] ?? "";
    const sent = [...again.matchAll(new RegExp(linked.source, "gu"))];
    expect(sent).toHaveLength(1);
    expect(far.said[0]).not.toContain(sent[0]?.[0] ?? "-");
    expect(again).toMatch(
      /^Here's a fresh link to connect your Google account/u
    );
    expect(again).toContain(
      "Open it in Chrome or Safari, where you're signed in to Google."
    );
    // The typed-trouble path (OIB3) makes the same message for the same link, but for its address.
    const fresh = await freshConnectLink({
      userId,
      provider: "google",
      channel: "simulator",
      connectable: () => Promise.resolve(true),
    });
    const unlinked = (text: string | undefined) =>
      (text ?? "").replace(new RegExp(linked.source, "gu"), "<link>");
    expect(fresh).toMatch(/^Here's a fresh link/u);
    // What the send adds after the words is the AI notice on the last line, and nothing else.
    expect(unlinked(again).startsWith(unlinked(fresh))).toBe(true);
    expect(unlinked(again).slice(unlinked(fresh).length)).not.toMatch(
      /\n|<link>/u
    );
  });

  it("still says it already allows that where no link was sent a moment ago, and sends none", async () => {
    const answer = await sendConnectLink(aTurn(), [], "google");
    expect(answer).toMatchObject({ said: false });
    expect(answer.note).toMatch(/already allows that/u);
    expect(far.said).toHaveLength(0);
  });

  it("asks for nothing again once the account allows it, or for a link past its minutes", async () => {
    await sendConnectLink(aTurn(), ["mail.draft"], "google");
    far.abilities = [
      "mail.read",
      "calendar.read",
      "contacts.read",
      "mail.draft",
    ];
    const connected = await sendConnectLink(aTurn(), [], "google");
    expect(connected).toMatchObject({ said: false });
    far.abilities = ["mail.read", "calendar.read", "contacts.read"];
    await database
      .update(connectorAttempts)
      .set({ createdAt: new Date(Date.now() - 11 * 60_000) });
    const stale = await sendConnectLink(aTurn(), [], "google");
    expect(stale).toMatchObject({ said: false });
    expect(far.said).toHaveLength(1);
  });
});
