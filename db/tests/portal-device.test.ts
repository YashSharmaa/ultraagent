/**
 * The kind of device a sign-up came from, carried onto the profile as the visit binds (IMO2), on a
 * database the migrations built: the one fact the one offer of iMessage reads, with the name and the
 * language it already carried. Only where the visit's facts apply, a newer visit's device replaces
 * an older one, and a visit with none leaves the one before. Made-up hashes.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { channelProfiles, portalSessions } from "../schema/portal";
import { provisionChannelIdentity } from "../services/messaging";
import { bindPortalVisit, recordPortalVisit } from "../services/portal";

const client = new PGlite();
const database = drizzle(client);
// The real clock, to the second: the database stamps created_at with its own now(), so a fixed
// date made every expiry fall before its row once that time had passed (SXR33).
const now = new Date(Math.floor(Date.now() / 1000) * 1000);
let count = 0;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await client.close();
});

/** Someone on Telegram, and a visit of theirs from this kind of device, bound to them. */
async function signedUp(
  device: "ios" | "android",
  applyFacts = true,
  externalId?: string
) {
  count += 1;
  const id = externalId ?? String(90_000 + count);
  await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: id,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `portal-device-${String(count)}@channel.invalid`,
  });
  const visit = await recordPortalVisit(database, {
    startHash: `start-${String(count)}`,
    watchHash: `watch-${String(count)}`,
    intent: "join",
    callName: "Tamsin",
    languages: ["en-AU"],
    device,
    ageAttested: false,
    expiresAt: new Date(now.getTime() + 30 * 60_000),
  });
  if (visit === undefined) throw new Error("no visit");
  await bindPortalVisit(database, {
    id: visit,
    channel: "telegram",
    externalId: id,
    subject: `subject-${id}`,
    outcome: "bound",
    applyFacts,
    now,
  });
  return id;
}

async function deviceOf(externalId: string) {
  const [row] = await database
    .select({ device: channelProfiles.device })
    .from(channelProfiles)
    .where(eq(channelProfiles.externalId, externalId));
  return row?.device;
}

describe("the device a sign-up came from (IMO2)", () => {
  it("goes onto their profile as the visit binds, with the name it already carried", async () => {
    const iphone = await signedUp("ios");
    const android = await signedUp("android");
    expect([await deviceOf(iphone), await deviceOf(android)]).toEqual([
      "ios",
      "android",
    ]);
    const [named] = await database
      .select({ callName: channelProfiles.callName })
      .from(channelProfiles)
      .where(eq(channelProfiles.externalId, iphone));
    expect(named?.callName).toBe("Tamsin");
  });

  it("stays off their identity where the visit's facts do not apply", async () => {
    expect(await deviceOf(await signedUp("ios", false))).toBeUndefined();
  });

  it("is the newest visit's, and a visit with none leaves the one before", async () => {
    const id = await signedUp("android");
    await signedUp("ios", true, id);
    expect(await deviceOf(id)).toBe("ios");
    // A visit row from before kinds were checked would hold none: the profile keeps what it had.
    count += 1;
    const visit = await recordPortalVisit(database, {
      startHash: `start-${String(count)}`,
      watchHash: `watch-${String(count)}`,
      intent: "join",
      languages: [],
      device: "other",
      ageAttested: false,
      expiresAt: new Date(now.getTime() + 30 * 60_000),
    });
    if (visit === undefined) throw new Error("no visit");
    await database
      .update(portalSessions)
      .set({ device: null })
      .where(eq(portalSessions.id, visit));
    await bindPortalVisit(database, {
      id: visit,
      channel: "telegram",
      externalId: id,
      subject: `subject-${id}`,
      outcome: "bound",
      applyFacts: true,
      now,
    });
    expect(await deviceOf(id)).toBe("ios");
  });

  it("refuses a kind the page never reads, as the visit's own check does", async () => {
    const id = await signedUp("ios");
    await expect(
      client.query(
        "UPDATE channel_profiles SET device = $1 WHERE external_id = $2",
        ["pager", id]
      )
    ).rejects.toThrow(/channel_profiles_device_check/u);
  });
});
