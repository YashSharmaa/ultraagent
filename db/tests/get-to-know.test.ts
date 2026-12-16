/**
 * The chat's get-to-know asks on real SQL (SMS7): set once, at the door, for someone new, and
 * never for someone already in; each ask marked once, so of two turns at once only one carries it,
 * and the name's and the email's apart.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { user } from "@db/schema/auth";
import { channelIdentities } from "@db/schema/messaging";
import { channelProfiles } from "@db/schema/portal";
import {
  getToKnowOf,
  markAsked,
  markGetToKnow,
  setCallName,
} from "@db/services/portal";

const client = new PGlite();
const database = drizzle(client);
const person = { channel: "telegram", externalId: "9601" };
const at = (minutes: number) =>
  new Date(Date.parse("2026-11-26T12:00:00Z") + minutes * 60_000);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(channelProfiles);
  await database.delete(channelIdentities);
  await database.delete(user);
  await database.insert(user).values({
    id: "someone",
    name: "n",
    email: "someone@channel.invalid",
  });
  await database.insert(channelIdentities).values({
    ...person,
    userId: "someone",
    market: "au",
    method: "channel_sender",
  });
});

afterAll(async () => {
  await client.close();
});

describe("the chat's get-to-know asks (SMS7)", () => {
  it("are set once, at the door, and a later admission does not move them", async () => {
    await markGetToKnow(database, { ...person, now: at(0) });
    await markGetToKnow(database, { ...person, now: at(90) });
    expect(
      await getToKnowOf(database, person.channel, person.externalId)
    ).toEqual({
      from: at(0),
      callName: null,
      nameAskedAt: null,
      emailAskedAt: null,
    });
  });

  it("are never set for someone in before them, whose profile has no start", async () => {
    // A profile written before this release, as a call name from the channel writes one.
    await setCallName(database, { ...person, name: "Asha", source: "channel" });
    expect(
      await getToKnowOf(database, person.channel, person.externalId)
    ).toBeUndefined();
    // Their row is kept as it was, name and all, when someone new's start is set beside it.
    await markGetToKnow(database, { ...person, now: at(0) });
    expect(
      await getToKnowOf(database, person.channel, person.externalId)
    ).toMatchObject({ from: at(0), callName: "Asha" });
  });

  it("marks each ask once: of two turns at once only one wins it, and the name's and the email's apart", async () => {
    await markGetToKnow(database, { ...person, now: at(0) });
    const both = await Promise.all([
      markAsked(database, { ...person, what: "name", now: at(1) }),
      markAsked(database, { ...person, what: "name", now: at(1) }),
    ]);
    expect(both.filter((won) => won)).toHaveLength(1);
    expect(
      await markAsked(database, { ...person, what: "name", now: at(40) })
    ).toBe(false);
    expect(
      await markAsked(database, { ...person, what: "email", now: at(40) })
    ).toBe(true);
    expect(
      await markAsked(database, { ...person, what: "email", now: at(80) })
    ).toBe(false);
    expect(
      await getToKnowOf(database, person.channel, person.externalId)
    ).toMatchObject({ nameAskedAt: at(1), emailAskedAt: at(40) });
  });

  it("marks nothing for someone with no profile row", async () => {
    expect(
      await markAsked(database, { ...person, what: "name", now: at(1) })
    ).toBe(false);
    expect(
      await getToKnowOf(database, person.channel, person.externalId)
    ).toBeUndefined();
  });
});
