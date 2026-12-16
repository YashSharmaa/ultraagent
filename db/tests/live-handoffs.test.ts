/**
 * A live link, on real SQL with the real migrations (decision BW12): only hashes are kept, two
 * taps race and one wins, it runs out, the person's own account moves it to another device and
 * a stranger's second device does not get it, a relink kills the old token and key, it settles
 * once, and it goes with a retention purge and with the person's erasure.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { user } from "@db/schema/auth";
import { liveHandoffs } from "@db/schema/live-handoffs";
import {
  claimLiveHandoff,
  eraseLiveHandoffsOf,
  extendLiveHandoff,
  liveHandoffForDevice,
  liveHandoffForToken,
  liveSaid,
  markLiveSaid,
  mintLiveHandoff,
  purgeEndedLiveHandoffs,
  relinkLiveHandoff,
  settleLiveHandoff,
} from "@db/services/live-handoffs";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-10T12:00:00Z");
const taskId = "00000000-0000-4000-8000-000000000001";

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(liveHandoffs);
  await database.delete(user);
  await database
    .insert(user)
    .values({ id: "someone", name: "n", email: "someone@channel.invalid" });
});

afterAll(async () => {
  await client.close();
});

const mint = (interactionId = "ask-1") =>
  mintLiveHandoff(database, {
    userId: "someone",
    workspaceId: "w1",
    browserSessionId: "local-chromium~b1",
    taskId,
    interactionId,
    conversationId: "c1",
    channel: "telegram",
    market: "us",
    reason: "captcha",
    now,
    linkMs: 600_000,
  });

const claim = (token: string, at = now, mayMove = false) =>
  claimLiveHandoff(database, {
    token,
    surface: mayMove ? "mini_app" : "web",
    mayMove,
    now: at,
    sessionMs: 900_000,
  });

describe("a live link", () => {
  it("keeps a hash of the token and of the device key, and neither in clear", async () => {
    const { token } = await mint();
    const claimed = await claim(token);
    expect(claimed.kind).toBe("opened");
    const deviceKey = claimed.kind === "refused" ? "none" : claimed.deviceKey;
    const rows = await database.select().from(liveHandoffs);
    const kept = JSON.stringify(rows);
    expect(kept).not.toContain(token);
    expect(kept).not.toContain(deviceKey);
    // No URL, site or title column exists to hold one.
    expect(Object.keys(rows[0] ?? {})).not.toEqual(
      expect.arrayContaining(["url"])
    );
  });

  it("gives the same row a new token when the same question asks again", async () => {
    const first = await mint();
    const second = await mint();
    expect(second.id).toBe(first.id);
    expect(await liveHandoffForToken(database, first.token)).toBeUndefined();
    expect((await liveHandoffForToken(database, second.token))?.id).toBe(
      first.id
    );
  });

  it("lets one of two racing taps in, and refuses the other", async () => {
    const { token } = await mint();
    const results = await Promise.all([claim(token), claim(token)]);
    expect(results.map(({ kind }) => kind).toSorted()).toEqual([
      "opened",
      "refused",
    ]);
  });

  it("runs out: a tap after ten minutes is refused", async () => {
    const { token } = await mint();
    expect((await claim(token, now + 600_000)).kind).toBe("refused");
    expect((await claim(token, now + 599_999)).kind).toBe("opened");
  });

  it("moves to the person's other device, and the old key stops working", async () => {
    const { id, token } = await mint();
    const first = await claim(token, now, true);
    const second = await claim(token, now + 1000, true);
    expect(first.kind).toBe("opened");
    expect(second.kind).toBe("moved");
    const keys = [first, second].map((claimed) =>
      claimed.kind === "refused" ? "none" : claimed.deviceKey
    );
    expect(
      await liveHandoffForDevice(database, id, keys[0] ?? "")
    ).toBeUndefined();
    expect((await liveHandoffForDevice(database, id, keys[1] ?? ""))?.id).toBe(
      id
    );
  });

  it("refuses a second web device, and a relink kills the old token and key", async () => {
    const { id, token } = await mint();
    const first = await claim(token);
    expect((await claim(token)).kind).toBe("refused");
    const relinked = await relinkLiveHandoff(database, id, {
      now: now + 5000,
      linkMs: 600_000,
    });
    expect(relinked?.row.state).toBe("offered");
    const firstKey = first.kind === "refused" ? "none" : first.deviceKey;
    expect(await liveHandoffForDevice(database, id, firstKey)).toBeUndefined();
    expect((await claim(token)).kind).toBe("refused");
    expect((await claim(relinked?.token ?? "")).kind).toBe("opened");
  });

  it("settles once: of two endings racing, one wins", async () => {
    const { id, token } = await mint();
    await claim(token);
    const [handBack, timer] = await Promise.all([
      settleLiveHandoff(database, { id, to: "returned", from: "opened", now }),
      settleLiveHandoff(database, { id, to: "expired", now }),
    ]);
    expect([handBack, timer].filter(Boolean)).toHaveLength(1);
    // Settled, it takes no device and no new ending.
    expect(
      await settleLiveHandoff(database, { id, to: "cancelled", now })
    ).toBeUndefined();
  });

  it("will not hand back one that was never opened", async () => {
    const { id } = await mint();
    expect(
      await settleLiveHandoff(database, {
        id,
        to: "returned",
        from: "opened",
        now,
      })
    ).toBeUndefined();
  });

  it("extends once, and says each fixed line once", async () => {
    const { id, token } = await mint();
    await claim(token);
    expect(
      await extendLiveHandoff(database, id, now + 1_500_000)
    ).toBeDefined();
    expect(
      await extendLiveHandoff(database, id, now + 2_000_000)
    ).toBeUndefined();
    expect(await markLiveSaid(database, id, liveSaid.expired)).toBe(true);
    expect(await markLiveSaid(database, id, liveSaid.expired)).toBe(false);
    expect(await markLiveSaid(database, id, liveSaid.timeLeft)).toBe(true);
  });

  it("is purged 30 days after it settled, and goes with the person", async () => {
    const { id } = await mint();
    await settleLiveHandoff(database, { id, to: "expired", now });
    expect(
      await purgeEndedLiveHandoffs(database, new Date(now + 86_400_000))
    ).toBe(0);
    expect(
      await purgeEndedLiveHandoffs(database, new Date(now + 31 * 86_400_000))
    ).toBe(1);
    await mint("ask-2");
    expect(await eraseLiveHandoffsOf(database, "someone")).toBe(1);
    await mint("ask-3");
    await database.delete(user);
    expect(await database.select().from(liveHandoffs)).toHaveLength(0);
  });
});
