/**
 * A crisis pause and an account pause hold the person, not one chat, and a record nobody could
 * read holds rather than lets through (findings 47, 48 and 53; decisions A2B3 and A2B4). A
 * separate case keeps the door's `pausedSender` failing open, so a read that fails there never
 * locks anyone out of their own chat. Real SQL on PGlite; made-up people.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import { channelIdentities } from "@db/schema/messaging";
import { setCrisisUntil } from "@db/services/crisis";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import type * as Delivery from "@agent/lib/messaging/delivery";
import type * as Pauses from "@db/services/pauses";
import type * as Crisis from "@db/services/crisis";
import type * as Proactive from "@db/services/proactive";
import { applyTreeSchema } from "../../helpers/living-world";

interface Ended {
  readonly conversationId?: string | undefined;
  readonly userIds?: readonly string[] | undefined;
}
interface Seen {
  readonly ended: Ended[];
  /** Which reads and writes fail, as a database blip would. */
  readonly failing: Set<"pause" | "crisis read" | "crisis write">;
}
const seen = vi.hoisted((): Seen => ({ ended: [], failing: new Set() }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    ledgerKeyring: () => undefined,
    productionComposition: {
      source: { effective: async () => ({ plane, signoffs: [] }) },
      stackFor: () => ({
        channel: {
          policy: async () => ({
            canSendFreeform: true,
            canInitiate: "yes",
            budget: {},
          }),
        },
      }),
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<typeof Delivery>()),
  sendOwed: async () => "landed",
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
  currentTrace: () => undefined,
  traceSpan: () => undefined,
  traceMetric: () => undefined,
  withTrace: <T>(_trace: { readonly traceId: string }, run: () => T) => run(),
}));
vi.mock("@agent/lib/audit/crisis", () => ({
  recordCrisisReferral: async () => undefined,
}));
vi.mock("@agent/lib/orchestration/ending", () => ({
  endWorkOf: async (input: Ended) => {
    seen.ended.push(input);
    return true;
  },
}));
vi.mock("@db/services/pauses", async (importOriginal) => {
  const real = await importOriginal<typeof Pauses>();
  return {
    ...real,
    pauseOver: (...args: Parameters<typeof real.pauseOver>) =>
      seen.failing.has("pause")
        ? Promise.reject(new Error("the database blinked"))
        : real.pauseOver(...args),
  };
});
vi.mock("@db/services/crisis", async (importOriginal) => {
  const real = await importOriginal<typeof Crisis>();
  return {
    ...real,
    readCrisisUntil: (...args: Parameters<typeof real.readCrisisUntil>) =>
      seen.failing.has("crisis read")
        ? Promise.reject(new Error("the database blinked"))
        : real.readCrisisUntil(...args),
    setCrisisUntil: (...args: Parameters<typeof real.setCrisisUntil>) =>
      seen.failing.has("crisis write")
        ? Promise.reject(new Error("the database blinked"))
        : real.setCrisisUntil(...args),
  };
});
vi.mock("@db/services/proactive", async (importOriginal) => {
  const real = await importOriginal<typeof Proactive>();
  return {
    ...real,
    // The person-wide read is the same record: it fails when the crisis read does.
    crisisUntilOfPersonAt: (
      ...args: Parameters<typeof real.crisisUntilOfPersonAt>
    ) =>
      seen.failing.has("crisis read")
        ? Promise.reject(new Error("the database blinked"))
        : real.crisisUntilOfPersonAt(...args),
  };
});

const client = new PGlite();
const database = drizzle(client);
const { mayWorkFor } = await import("@agent/lib/messaging/proactive");
const { answerCrisis } = await import("@agent/lib/messaging/crisis");
const { pausedSender } = await import("@agent/lib/rights/pause");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  seen.ended.length = 0;
  seen.failing.clear();
});

let count = 0;

/** Someone on Telegram with an iMessage chat linked to the same account. */
async function personWithTwoChats() {
  count += 1;
  const telegramId = String(91_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: telegramId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `crisis-${String(count)}@channel.invalid`,
  });
  const phone = `+1202555${String(4000 + count)}`;
  const { identity: other } = await provisionChannelIdentity(database, {
    channel: "imessage",
    externalId: phone,
    market: "us",
    verifiedPhone: phone,
    method: "verified_phone",
    syntheticEmail: `crisis-i-${String(count)}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({ userId: identity.userId })
    .where(eq(channelIdentities.externalId, phone));
  const a = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: telegramId,
    userId: identity.userId,
    market: "us",
  });
  const b = await ensureConversation(database, {
    channel: "imessage",
    providerConversationId: phone,
    userId: identity.userId,
    market: "us",
  });
  return {
    userId: identity.userId,
    foldedUserId: other.userId,
    telegramId,
    phone,
    a,
    b,
  };
}

function crisisOn(conversationId: string, externalId: string, clear = true) {
  return answerCrisis({
    reading: clear ? { signal: "self_harm", strength: "clear" } : undefined,
    conversationId,
    conversation: { channel: "telegram", conversationId: externalId },
    market: "us",
    subject: `subject-${externalId}`,
    turnKey: `turn-${String((count += 1))}`,
  });
}

describe("a crisis pause holds the person (finding 47)", () => {
  it("a pause on one chat holds work and messages to their other chat", async () => {
    const who = await personWithTwoChats();
    expect((await mayWorkFor({ conversationId: who.b })).action).toBe("send");
    await setCrisisUntil(database, {
      conversationId: who.a,
      until: Date.now() + 60 * 60 * 1000,
    });
    const standing = await mayWorkFor({ conversationId: who.b });
    expect(standing.action).toBe("hold");
    expect(standing.action === "hold" && standing.reason).toBe("crisis");
  });

  it("a clear reading ends the work of every account that is them", async () => {
    const who = await personWithTwoChats();
    await crisisOn(who.a, who.telegramId);
    expect(seen.ended.flatMap((call) => call.userIds ?? [])).toContain(
      who.userId
    );
  });

  it("their next message on the other chat holds too", async () => {
    const who = await personWithTwoChats();
    await crisisOn(who.a, who.telegramId);
    expect((await crisisOn(who.b, who.phone, false)).holding).toBe(true);
  });
});

describe("a crisis record nobody could read or write holds (finding 48)", () => {
  it("a failed read holds the turn", async () => {
    const who = await personWithTwoChats();
    seen.failing.add("crisis read");
    expect((await crisisOn(who.a, who.telegramId, false)).holding).toBe(true);
  });

  it("a pause that could not be written still holds their next message and their work", async () => {
    const who = await personWithTwoChats();
    seen.failing.add("crisis write");
    await crisisOn(who.a, who.telegramId);
    expect((await crisisOn(who.a, who.telegramId, false)).holding).toBe(true);
    const standing = await mayWorkFor({ conversationId: who.a });
    expect(standing.action === "hold" && standing.reason).toBe("crisis");
  });

  it("a pause that could not be written holds their other chat too, not only the one it was read on", async () => {
    const who = await personWithTwoChats();
    seen.failing.add("crisis write");
    await crisisOn(who.a, who.telegramId);
    const standing = await mayWorkFor({ conversationId: who.b });
    expect(
      standing.action === "hold" && standing.reason,
      "a check-in could reach them on their other chat while the pause was unwritten"
    ).toBe("crisis");
    expect(
      (await crisisOn(who.b, who.phone, false)).holding,
      "their next message on the other chat ran a full turn"
    ).toBe(true);
  });
});

describe("an account pause nobody could read (finding 53)", () => {
  it("holds proactive reach rather than letting it through", async () => {
    const who = await personWithTwoChats();
    seen.failing.add("pause");
    await expect(mayWorkFor({ conversationId: who.a })).rejects.toThrow(
      "the database blinked"
    );
  });

  it("still fails open at the door, so nobody is locked out of their own chat", async () => {
    const who = await personWithTwoChats();
    seen.failing.add("pause");
    expect(await pausedSender("telegram", who.telegramId)).toBe(false);
  });
});
