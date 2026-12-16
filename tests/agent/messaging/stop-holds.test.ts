/**
 * What a person was told stops messages stops the ones already held (findings 216 and 217;
 * decision A2B5). A line held for later is not sent once they paused their account, are in a
 * crisis pause, were stopped for age, or said stop on another chat of theirs, and a stop the model
 * heard pauses their schedules as a stop at the door does, so starting again revives none of them.
 * Real SQL on PGlite; made-up people.
 */
import { randomBytes } from "node:crypto";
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
import controlPlane from "@config/control-plane";
import { failureText } from "@core/turn/entry";
import * as Database from "@db";
import {
  channelIdentities,
  conversationMessages,
  deferredWords,
} from "@db/schema/messaging";
import { scheduledAgentJobs } from "@db/schema/schedules";
import { fieldKeysOf } from "@db/sealing/cipher";
import { sealedPartsText } from "@db/sealing/columns";
import { setCrisisUntil } from "@db/services/crisis";
import { forgetWords } from "@db/services/forgetting";
import {
  deferOutboundMessage,
  ensureConversation,
  provisionChannelIdentity,
  reserveOutboundMessage,
} from "@db/services/messaging";
import type * as Messaging from "@db/services/messaging";
import { pauseAccount } from "@db/services/pauses";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { subjectHash } from "@shared/identity/subject-hash";
import type { ConversationRef } from "@core/ports/channel";
import { applyTreeSchema } from "../../helpers/living-world";

interface Seen {
  readonly said: string[];
  /**
   * Run once as a resend looks up who a held row is for, after it claimed the row (AE154): where a
   * stop that lands right then does its work.
   */
  afterClaim?: (() => Promise<void>) | undefined;
  /** Run once as a send reads whether a notice is due, after its row was reserved (AE154). */
  atNotice?: (() => Promise<void>) | undefined;
}
const seen = vi.hoisted((): Seen => ({ said: [] }));

vi.mock("@db/services/messaging", async (importOriginal) => {
  const real = await importOriginal<typeof Messaging>();
  return {
    ...real,
    findIdentityForConversation: async (
      ...args: Parameters<typeof real.findIdentityForConversation>
    ) => {
      const during = seen.afterClaim;
      seen.afterClaim = undefined;
      await during?.();
      return real.findIdentityForConversation(...args);
    },
    readNoticeState: async (
      ...args: Parameters<typeof real.readNoticeState>
    ) => {
      const during = seen.atNotice;
      seen.atNotice = undefined;
      await during?.();
      return real.readNoticeState(...args);
    },
  };
});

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
          say: async (
            _conversation: ConversationRef,
            parts: readonly { readonly text?: string }[]
          ) => {
            for (const part of parts) seen.said.push(part.text ?? "");
            return parts.map(() => ({ mode: "native", id: "sent-1" }));
          },
        },
      }),
    },
  };
});
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  auditLater: () => undefined,
  currentTrace: () => undefined,
  traceSpan: () => undefined,
  traceMetric: () => undefined,
  recordTag: () => undefined,
  withTrace: <T>(_trace: { readonly traceId: string }, run: () => T) => run(),
}));
vi.mock("@agent/lib/orchestration/ending", () => ({
  endWorkOf: async () => true,
}));

const client = new PGlite();
const database = drizzle(client);
const { resendDueMessages, sendOwed } =
  await import("@agent/lib/messaging/delivery");
const { stopFromTurn } = await import("@agent/lib/messaging/onboarding");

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
  seen.said.length = 0;
  seen.afterClaim = undefined;
  seen.atNotice = undefined;
});

let count = 0;

/** Someone on Telegram with an iMessage chat linked to the same account, disclosed on both. */
async function personWithTwoChats() {
  count += 1;
  const telegramId = String(93_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: telegramId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `held-${String(count)}@channel.invalid`,
  });
  const phone = `+1202555${String(6000 + count)}`;
  await provisionChannelIdentity(database, {
    channel: "imessage",
    externalId: phone,
    market: "us",
    verifiedPhone: phone,
    method: "verified_phone",
    syntheticEmail: `held-i-${String(count)}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({ userId: identity.userId, disclosedAt: new Date() })
    .where(eq(channelIdentities.externalId, phone));
  await database
    .update(channelIdentities)
    .set({ disclosedAt: new Date() })
    .where(eq(channelIdentities.externalId, telegramId));
  const telegram = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: telegramId,
    userId: identity.userId,
    market: "us",
  });
  const imessage = await ensureConversation(database, {
    channel: "imessage",
    providerConversationId: phone,
    userId: identity.userId,
    market: "us",
  });
  return { userId: identity.userId, telegramId, phone, telegram, imessage };
}

type Person = Awaited<ReturnType<typeof personWithTwoChats>>;

/** A reminder held on their iMessage chat, due now; or, under `key`, another line held there. */
async function heldReminder(who: Person, key?: string) {
  count += 1;
  const words = `water the plants ${String(count)}`;
  const reserved = await reserveOutboundMessage(database, {
    conversationId: who.imessage,
    channel: "imessage",
    idempotencyKey: key ?? `proactive:reminder:${String(count)}`,
    body: words,
  });
  const id = reserved ?? 0n;
  const at = new Date(Date.now() - 60_000).toISOString();
  await deferOutboundMessage(database, id, {
    retryAt: at,
    firstDeferredAt: at,
    bubbles: [words],
    landedIds: [],
  });
  return { id, words };
}

async function statusOf(id: bigint) {
  const [row] = await database
    .select({ status: conversationMessages.status })
    .from(conversationMessages)
    .where(eq(conversationMessages.id, id));
  return row?.status;
}

describe("a held line after a stop of any kind (finding 216)", () => {
  it("goes when nothing has stopped them", async () => {
    const who = await personWithTwoChats();
    const held = await heldReminder(who);
    await resendDueMessages(Date.now());
    expect(seen.said).toContain(held.words);
    expect(await statusOf(held.id)).toBe("sent");
  });

  it("is not sent once they paused their account from another chat", async () => {
    const who = await personWithTwoChats();
    const held = await heldReminder(who);
    await pauseAccount(database, {
      userId: who.userId,
      channel: "telegram",
      subject: subjectHash("telegram", who.telegramId),
    });
    await resendDueMessages(Date.now());
    expect(seen.said).not.toContain(held.words);
    expect(await statusOf(held.id)).toBe("suppressed");
  });

  it("is not sent once they were stopped for age on another chat", async () => {
    const who = await personWithTwoChats();
    const held = await heldReminder(who);
    await database
      .update(channelIdentities)
      .set({ ageStatus: "minor", ageMethod: "signal" })
      .where(eq(channelIdentities.externalId, who.telegramId));
    await resendDueMessages(Date.now());
    expect(seen.said).not.toContain(held.words);
    expect(await statusOf(held.id)).toBe("suppressed");
  });

  it("is not sent once they said stop on another chat", async () => {
    const who = await personWithTwoChats();
    const held = await heldReminder(who);
    await stopFromTurn({
      channel: "telegram",
      subject: subjectHash("telegram", who.telegramId),
      providerConversationId: who.telegramId,
      turnKey: `turn-stop-${String(count)}`,
      userId: who.userId,
    });
    await resendDueMessages(Date.now());
    expect(seen.said).not.toContain(held.words);
    expect(await statusOf(held.id)).toBe("suppressed");
  });

  it("waits out a crisis pause on another chat, and is not sent during it", async () => {
    const who = await personWithTwoChats();
    const held = await heldReminder(who);
    await setCrisisUntil(database, {
      conversationId: who.telegram,
      until: Date.now() + 60 * 60 * 1000,
    });
    await resendDueMessages(Date.now());
    expect(seen.said).not.toContain(held.words);
    expect(await statusOf(held.id)).toBe("deferred");
  });
});

describe("a watch's held line and a stop right after its claim (core-last, AE154)", () => {
  it("a stop that drops it after the resend claimed it: nothing goes, and it stays dropped", async () => {
    const who = await personWithTwoChats();
    const held = await heldReminder(who, `proactive:errand:${"e".repeat(24)}`);
    // The stop's own drop, as `dropUnsentLines` writes it, landing once the row is claimed.
    seen.afterClaim = async () => {
      await database
        .update(conversationMessages)
        .set({ status: "suppressed", deferred: null })
        .where(eq(conversationMessages.id, held.id));
    };
    await resendDueMessages(Date.now());
    expect(seen.said).not.toContain(held.words);
    expect(await statusOf(held.id)).toBe("suppressed");
  });

  it("a stop that drops a reserved line while its send reads the notice: nothing goes", async () => {
    const who = await personWithTwoChats();
    const key = `proactive:errand:${"d".repeat(24)}`;
    const words = "Priya at IndiGo answered.";
    const reserved =
      (await reserveOutboundMessage(database, {
        conversationId: who.imessage,
        channel: "imessage",
        idempotencyKey: key,
        body: words,
      })) ?? 0n;
    seen.atNotice = async () => {
      await database
        .update(conversationMessages)
        .set({ status: "suppressed", deferred: null })
        .where(eq(conversationMessages.id, reserved));
    };
    const sent = await sendOwed({
      conversationId: who.imessage,
      conversation: { channel: "imessage", conversationId: who.phone },
      market: "us",
      subjectHash: subjectHash("imessage", who.phone),
      key,
      body: words,
      bubbles: [words],
      reserved,
      whileSending: true,
    });
    expect(sent).toBe("refused");
    expect(seen.said).not.toContain(words);
    expect(await statusOf(reserved)).toBe("suppressed");
  });

  it("with no stop, it goes", async () => {
    const who = await personWithTwoChats();
    const held = await heldReminder(who, `proactive:errand:${"f".repeat(24)}`);
    await resendDueMessages(Date.now());
    expect(seen.said).toContain(held.words);
    expect(await statusOf(held.id)).toBe("sent");
  });
});

describe("a turn's held reply and a forget right after its claim (SXR14)", () => {
  /** A turn's reply held back for a provider's wait, due now, on their iMessage chat. */
  async function heldReply(who: Person, words: string) {
    count += 1;
    const turnKey = `turn-held-${String(count)}`;
    const reserved =
      (await reserveOutboundMessage(database, {
        conversationId: who.imessage,
        channel: "imessage",
        idempotencyKey: `${turnKey}:reply:0`,
        turnKey,
        body: words,
      })) ?? 0n;
    const at = new Date(Date.now() - 60_000).toISOString();
    await deferOutboundMessage(database, reserved, {
      retryAt: at,
      firstDeferredAt: at,
      bubbles: [words],
      landedIds: [],
      ownWords: [words],
    });
    return reserved;
  }

  it("a forget that names what it says, landing once the resend claimed it: nothing goes, it stays dropped, and they hear nothing broke", async () => {
    const who = await personWithTwoChats();
    const words = "Your Goa flight leaves at 6.";
    const id = await heldReply(who, words);
    // "Forget Goa" in their Telegram chat, landing while the resend has the reply in hand.
    seen.afterClaim = async () => {
      const forgotten = await forgetWords(database, {
        userId: who.userId,
        workspaceId: accessScopeForUser(`better-auth:${who.userId}`)
          .workspaceId,
        terms: ["Goa"],
        keepTranscript: false,
      });
      expect(forgotten.messages).toBe(1);
    };
    await resendDueMessages(Date.now());
    expect(seen.afterClaim).toBeUndefined();
    expect(seen.said).toEqual([]);
    expect(await statusOf(id)).toBe("suppressed");
    // Ended for good, so a later sweep says nothing either.
    await resendDueMessages(Date.now());
    expect(seen.said).toEqual([]);
  });

  it("with no forget, it goes", async () => {
    const who = await personWithTwoChats();
    const words = "Your cab is booked for 5.";
    const id = await heldReply(who, words);
    await resendDueMessages(Date.now());
    expect(seen.said).toContain(words);
    expect(await statusOf(id)).toBe("sent");
  });
});

describe("a held line whose words no key we hold opens (DAR13)", () => {
  it("ends failed with its words never said, they hear it broke, and the line behind it still goes", async () => {
    const who = await personWithTwoChats();
    count += 1;
    const turnKey = `turn-lost-${String(count)}`;
    const reserved = await reserveOutboundMessage(database, {
      conversationId: who.imessage,
      channel: "imessage",
      idempotencyKey: `${turnKey}:reply:0`,
      turnKey,
      body: "held",
    });
    const lost = reserved ?? 0n;
    const at = new Date(Date.now() - 60_000).toISOString();
    await deferOutboundMessage(database, lost, {
      retryAt: at,
      firstDeferredAt: at,
      bubbles: ["held"],
      landedIds: [],
    });
    // Its words as a key this deployment no longer has sealed them.
    await client.query(
      "UPDATE conversation_messages SET deferred = $1::jsonb WHERE id = $2",
      [
        sealedPartsText(
          fieldKeysOf(randomBytes(32).toString("base64"), undefined),
          "conversation_messages.deferred",
          deferredWords,
          JSON.stringify({
            retryAt: at,
            firstDeferredAt: at,
            bubbles: ["words nobody can open now"],
            landedIds: [],
          })
        ),
        String(lost),
      ]
    );
    const behind = await heldReminder(who);
    await resendDueMessages(Date.now());
    expect(seen.said).toContain(behind.words);
    expect(await statusOf(behind.id)).toBe("sent");
    expect(await statusOf(lost)).toBe("failed");
    expect(seen.said.join("\n")).not.toContain("words nobody can open now");
    expect(seen.said).toContain(failureText(controlPlane, "turn_failed"));
    // Ended for good, so the next sweep neither finds it nor says anything again.
    seen.said.length = 0;
    await resendDueMessages(Date.now());
    expect(seen.said).toEqual([]);
  });

  it("ends failed with nothing said at all once they have stopped messages since", async () => {
    const who = await personWithTwoChats();
    count += 1;
    const turnKey = `turn-lost-${String(count)}`;
    const reserved = await reserveOutboundMessage(database, {
      conversationId: who.imessage,
      channel: "imessage",
      idempotencyKey: `${turnKey}:reply:0`,
      turnKey,
      body: "held",
    });
    const lost = reserved ?? 0n;
    const at = new Date(Date.now() - 60_000).toISOString();
    await deferOutboundMessage(database, lost, {
      retryAt: at,
      firstDeferredAt: at,
      bubbles: ["held"],
      landedIds: [],
    });
    await client.query(
      "UPDATE conversation_messages SET deferred = $1::jsonb WHERE id = $2",
      [
        sealedPartsText(
          fieldKeysOf(randomBytes(32).toString("base64"), undefined),
          "conversation_messages.deferred",
          deferredWords,
          JSON.stringify({
            retryAt: at,
            firstDeferredAt: at,
            bubbles: ["words nobody can open now"],
            landedIds: [],
          })
        ),
        String(lost),
      ]
    );
    await pauseAccount(database, {
      userId: who.userId,
      channel: "telegram",
      subject: subjectHash("telegram", who.telegramId),
    });
    await resendDueMessages(Date.now());
    expect(await statusOf(lost)).toBe("failed");
    expect(seen.said).toEqual([]);
  });
});

describe("a stop the model heard (finding 217)", () => {
  it("pauses their schedules, as a stop at the door does", async () => {
    const who = await personWithTwoChats();
    const [job] = await database
      .insert(scheduledAgentJobs)
      .values({
        workspaceId: accessScopeForUser(`better-auth:${who.userId}`)
          .workspaceId,
        createdByUserId: `better-auth:${who.userId}`,
        prompt: "water the plants",
        say: "water the plants",
        conversationChannel: "telegram",
        conversationId: who.telegram,
        timing: { kind: "once", at: "2099-01-01T00:00:00.000Z" },
        status: "active",
      })
      .returning({ id: scheduledAgentJobs.id });
    await stopFromTurn({
      channel: "telegram",
      subject: subjectHash("telegram", who.telegramId),
      providerConversationId: who.telegramId,
      turnKey: `turn-stop-${String((count += 1))}`,
      userId: who.userId,
    });
    const [row] = await database
      .select({ status: scheduledAgentJobs.status })
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.id, job?.id ?? ""));
    expect(row?.status).toBe("paused");
  });
});
