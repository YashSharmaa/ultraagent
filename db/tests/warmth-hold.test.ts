/**
 * The warmth hold on real SQL (decision EQ19; the EQ round's plan, section 5.2): seven days after
 * any referral, clear or gentle, read across every conversation and account that is the person,
 * and still holding once the hour's pause is cleared; and until what a grave turn set, which the
 * sweep clears once it has passed. Made-up people.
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
import { gravelyHit } from "@core/turn/eq/modes";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { user } from "../schema/auth";
import {
  channelIdentities,
  conversationMessages,
  conversations,
} from "../schema/messaging";
import { workspaceMemberships, workspaces } from "../schema/workspaces";
import { clearPassedCrisisPauses, setCrisisUntil } from "../services/crisis";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "../services/messaging";
import {
  clearPassedWarmthHolds,
  clearWarmthHold,
  holdWarmth,
  lastReferralAcross,
  warmthHeldFor,
} from "../services/warmth-hold";

const client = new PGlite();
const database = drizzle(client);

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const hour = 60 * 60 * 1000;
const day = 24 * hour;
const t = Date.parse("2026-11-11T14:00:00Z");

beforeAll(async () => {
  await applyTreeSchema(client, database);
});

beforeEach(async () => {
  await database.delete(conversationMessages);
  await database.delete(conversations);
  await database.delete(channelIdentities);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
});

afterAll(async () => {
  await client.close();
});

async function aPerson(
  externalId: string,
  options: { readonly phone?: string; readonly channel?: string } = {}
) {
  const channel = options.channel ?? "telegram";
  const { identity } = await provisionChannelIdentity(database, {
    channel,
    externalId,
    market: "in",
    method: options.phone ? "verified_phone" : "channel_sender",
    verifiedPhone: options.phone,
    syntheticEmail: `${channel}-${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel,
    providerConversationId: `thread-${channel}-${externalId}`,
    userId: identity.userId,
    market: "in",
  });
  return { userId: identity.userId, conversationId };
}

/** A referral as `agent/lib/messaging/crisis.ts` sends one: under `<turn>:crisis`. */
async function referredAt(conversationId: string, at: number, turn = "t1") {
  await database.insert(conversationMessages).values({
    conversationId,
    channel: "telegram",
    direction: "out",
    body: "If you're in danger, call 112.",
    status: "sent",
    idempotencyKey: `${turn}:crisis`,
    createdAt: new Date(at),
  });
}

async function heldUntilOf(userId: string) {
  const rows = await database
    .select({ until: channelIdentities.warmthHeldUntil })
    .from(channelIdentities)
    .where(eq(channelIdentities.userId, userId));
  return rows.map((row) => row.until?.getTime());
}

describe("after a referral (EQ19)", () => {
  it("holds until seven days after a gentle one, and then lets go", async () => {
    const person = await aPerson("701");
    await referredAt(person.conversationId, t);
    expect(
      await warmthHeldFor(database, { userId: person.userId, now: t + hour })
    ).toEqual({
      held: true,
      until: t + 7 * day,
    });
    expect(
      (
        await warmthHeldFor(database, {
          userId: person.userId,
          now: t + 7 * day - 1,
        })
      ).held
    ).toBe(true);
    expect(
      await warmthHeldFor(database, {
        userId: person.userId,
        now: t + 7 * day + 1,
      })
    ).toEqual({ held: false });
  });

  it("counts the newest of several, in any conversation of theirs", async () => {
    const person = await aPerson("702");
    const other = await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: "thread-702-second",
      userId: person.userId,
      market: "in",
    });
    await referredAt(person.conversationId, t - 3 * day, "t1");
    await referredAt(other, t, "t2");
    expect(
      await lastReferralAcross(database, {
        userIds: [person.userId],
        now: t + hour,
      })
    ).toBe(t);
    expect(
      await warmthHeldFor(database, { userId: person.userId, now: t + 5 * day })
    ).toEqual({ held: true, until: t + 7 * day });
  });

  it("holds on every account that is them, by a number they share", async () => {
    const telegram = await aPerson("703", { phone: "+919800000703" });
    const imessage = await aPerson("+919800000703", {
      phone: "+919800000703",
      channel: "imessage",
    });
    expect(imessage.userId).not.toBe(telegram.userId);
    await referredAt(telegram.conversationId, t);
    expect(
      (await warmthHeldFor(database, { userId: imessage.userId, now: t + day }))
        .held
    ).toBe(true);
    // Someone else is untouched.
    const stranger = await aPerson("704");
    expect(
      await warmthHeldFor(database, { userId: stranger.userId, now: t + day })
    ).toEqual({ held: false });
  });

  it("still holds once the hour's pause has been cleared", async () => {
    const person = await aPerson("705");
    await referredAt(person.conversationId, t);
    await setCrisisUntil(database, {
      conversationId: person.conversationId,
      until: t + hour,
    });
    expect(await clearPassedCrisisPauses(database, t + 2 * hour)).toBe(1);
    expect(
      (
        await warmthHeldFor(database, {
          userId: person.userId,
          now: t + 3 * hour,
        })
      ).held
    ).toBe(true);
  });

  it("reads only what we sent as a referral, not their own words", async () => {
    const person = await aPerson("706");
    await database.insert(conversationMessages).values({
      conversationId: person.conversationId,
      channel: "telegram",
      direction: "in",
      body: "crisis",
      status: "received",
      idempotencyKey: "in:crisis",
      createdAt: new Date(t),
    });
    expect(
      await warmthHeldFor(database, { userId: person.userId, now: t + hour })
    ).toEqual({ held: false });
  });
});

describe("after grave news in their own life (EQ19)", () => {
  it("is set by a grave turn in their life, and not by an impersonal one", async () => {
    const person = await aPerson("711");
    // "who died on the Titanic?": grave, and not their bad news.
    const impersonal = { grave: 0.9, badNews: 0.1 };
    // "my dad died this morning".
    const theirs = { grave: 0.9, badNews: 0.9 };
    const grave = [impersonal, theirs].filter((needs) => gravelyHit(needs));
    await Promise.all(
      grave.map(() =>
        holdWarmth(database, {
          userId: person.userId,
          now: t,
          conversationId: person.conversationId,
        })
      )
    );
    expect(await heldUntilOf(person.userId)).toEqual([t + 7 * day]);
    expect(gravelyHit(impersonal)).toBe(false);
  });

  it("holds every way of reaching them until seven days on, and never shortens", async () => {
    const person = await aPerson("712");
    await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: "thread-712-b",
      userId: person.userId,
      market: "in",
    });
    expect(
      await holdWarmth(database, {
        userId: person.userId,
        now: t,
        conversationId: person.conversationId,
      })
    ).toBe(t + 7 * day);
    expect(
      await warmthHeldFor(database, { userId: person.userId, now: t + 6 * day })
    ).toEqual({ held: true, until: t + 7 * day });
    // A second grave turn later carries it on; an earlier one never cuts it short.
    await holdWarmth(database, {
      userId: person.userId,
      now: t + 2 * day,
      conversationId: person.conversationId,
    });
    await holdWarmth(database, {
      userId: person.userId,
      now: t - day,
      conversationId: person.conversationId,
    });
    expect(await heldUntilOf(person.userId)).toEqual([t + 9 * day]);
  });

  it("names on the hold the chat its reading came from, newest first (S3's condition, B2V8)", async () => {
    const person = await aPerson("715");
    const other = await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: "thread-715-b",
      userId: person.userId,
      market: "in",
    });
    const fromOf = async () =>
      (
        await database
          .select({ from: channelIdentities.warmthHeldFrom })
          .from(channelIdentities)
          .where(eq(channelIdentities.userId, person.userId))
      ).map((row) => row.from);
    await holdWarmth(database, {
      userId: person.userId,
      now: t,
      conversationId: person.conversationId,
    });
    expect(
      await fromOf(),
      "a hold set now names no chat, so a forget of the chat its reading came from leaves it (S3)"
    ).toEqual([person.conversationId]);
    await holdWarmth(database, {
      userId: person.userId,
      now: t + day,
      conversationId: other,
    });
    expect(await fromOf()).toEqual([other]);
  });

  it("is cleared by the sweep once it has passed, and not before", async () => {
    const held = await aPerson("713");
    const later = await aPerson("714");
    await holdWarmth(database, {
      userId: held.userId,
      now: t,
      conversationId: held.conversationId,
    });
    await holdWarmth(database, {
      userId: later.userId,
      now: t + 3 * day,
      conversationId: later.conversationId,
    });
    expect(await clearPassedWarmthHolds(database, t + 7 * day - 1)).toBe(0);
    expect(await clearPassedWarmthHolds(database, t + 7 * day + 1)).toBe(1);
    expect(await heldUntilOf(held.userId)).toEqual([undefined]);
    expect(await heldUntilOf(later.userId)).toEqual([t + 10 * day]);
    expect(
      await warmthHeldFor(database, { userId: held.userId, now: t + 8 * day })
    ).toEqual({ held: false });
  });
});

describe("a hold set before warmth_held_from existed (0071; S3, B2V20)", () => {
  /** A row of the old shape: the hold's end set, its chat NULL, as every hold before 0071 is. */
  async function holdFromBefore0071(userId: string, readAt: number) {
    await database
      .update(channelIdentities)
      .set({
        warmthHeldUntil: new Date(readAt + 7 * day),
        warmthHeldFrom: null,
      })
      .where(eq(channelIdentities.userId, userId));
  }

  async function saidAt(conversationId: string, at: number) {
    await database.insert(conversationMessages).values({
      conversationId,
      channel: "telegram",
      direction: "in",
      body: "My dad passed away this morning",
      status: "received",
      createdAt: new Date(at),
    });
  }

  it("goes with a forget of the chat its reading came from, and stays through a forget of another", async () => {
    const person = await aPerson("716");
    const other = await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: "thread-716-b",
      userId: person.userId,
      market: "in",
    });
    // The grave turn was in the first chat, two minutes before the reading set the hold.
    await saidAt(person.conversationId, t - 2 * 60_000);
    await saidAt(other, t - 3 * day);
    await holdFromBefore0071(person.userId, t);
    expect(
      await clearWarmthHold(database, {
        userId: person.userId,
        from: new Date(t - day),
        conversationId: other,
      }),
      "a forget of a chat that said nothing when the reading was made took the hold (S3)"
    ).toBe(0);
    expect(await heldUntilOf(person.userId)).toEqual([t + 7 * day]);
    expect(
      await clearWarmthHold(database, {
        userId: person.userId,
        from: new Date(t - day),
        conversationId: person.conversationId,
      }),
      "a forget of the chat the reading came from left its hold, while /trust says it takes it"
    ).toBe(1);
    expect(await heldUntilOf(person.userId)).toEqual([undefined]);
  });

  it("is taken by a forget of every chat from before its reading, as before", async () => {
    const person = await aPerson("717");
    await holdFromBefore0071(person.userId, t);
    expect(
      await clearWarmthHold(database, {
        userId: person.userId,
        from: new Date(t - day),
      })
    ).toBe(1);
  });
});

describe("a hold nobody could read", () => {
  it("is a hold", async () => {
    const broken = drizzle(new PGlite());
    expect(await warmthHeldFor(broken, { userId: "nobody", now: t })).toEqual({
      held: true,
      unread: true,
    });
  });
});
