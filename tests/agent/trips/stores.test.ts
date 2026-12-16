/**
 * The trip copilot's stores on real SQL (decisions TR1, TR5 and TR10): the same flights make one
 * trip, and a stopped one sent again opens again; the database refuses a status read faster than
 * hourly without their yes and anything under 15 minutes (MN2); one replica holds a due trip at a
 * time; "forget X" takes a trip that names it with its receipts; the export carries it; retention
 * takes one that ended. Made-up people and flights.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { tripStateSchema } from "@core/trips/model";
import type { TripLeg } from "@core/trips/model";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  addTripExpense,
  claimDueTrips,
  createTrip,
  forgetInTrips,
  purgeEndedTrips,
  releaseTrip,
  setTripStatus,
  setTripWatch,
  tripExpensesOf,
  tripsForExport,
  tripsOfUser,
} from "@db/services/trips";
import { createMadeFile } from "@db/services/files";
import { madeFiles } from "@db/schema/files";
import { eq } from "drizzle-orm";
import { applyTreeSchema } from "../../helpers/living-world";

const client = new PGlite();
const database = drizzle(client);
const hour = 60 * 60_000;
const now = Date.UTC(2026, 10, 11, 0, 0);

const outbound: TripLeg = {
  carrier: "QF",
  number: "401",
  from: "SYD",
  to: "MEL",
  departs: "2026-11-12T09:15",
  arrives: "2026-11-12T10:45",
};

let userId = "";
let conversationId = "";
let count = 0;

beforeAll(async () => {
  await applyTreeSchema(client, database);
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  count += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `trip-person-${String(count)}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `trip-person-${String(count)}@channel.invalid`,
  });
  userId = identity.userId;
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `trip-thread-${String(count)}`,
    userId,
    market: "dev",
  });
});

/** What the database said when it refused a write, or nothing when it took it. */
const refusalOf = (write: Promise<unknown>) =>
  write.then(
    () => "",
    (cause: unknown) =>
      z.object({ cause: z.object({ message: z.string() }) }).safeParse(cause)
        .data?.cause.message ?? String(cause)
  );

const newTrip = (sourceKey = "legs:one", title = "Trip to Melbourne") => ({
  conversationId,
  userId,
  market: "dev",
  channel: "simulator",
  subjectHash: "subject-trip",
  status: "active" as const,
  source: "forward" as const,
  sourceKey,
  title,
  reference: "K7Q2LM",
  airline: "Qantas",
  legs: [outbound],
  zone: "Australia/Sydney",
  startsAt: now + 24 * hour,
  endsAt: now + 26 * hour,
  state: tripStateSchema.parse({}),
  nextCheckAt: now,
  now,
});

describe("a trip on real SQL (TR1, TR5)", () => {
  it("is made once for the same flights, and a stopped one sent again opens again", async () => {
    const first = await createTrip(database, newTrip());
    const again = await createTrip(database, newTrip());
    expect(first.outcome).toBe("made");
    expect(again).toMatchObject({
      outcome: "existing",
      trip: { id: first.trip.id },
    });
    await setTripStatus(database, {
      id: first.trip.id,
      status: "cancelled",
      now,
    });
    const reopened = await createTrip(database, newTrip());
    expect(reopened).toMatchObject({
      outcome: "made",
      trip: { id: first.trip.id, status: "active" },
    });
  });

  it("keeps a declined mail offer declined when a second mail names the same flights (cold audit 141)", async () => {
    const offer = {
      ...newTrip("legs:declined"),
      status: "offered" as const,
      source: "mail" as const,
    };
    const first = await createTrip(database, offer);
    await setTripStatus(database, {
      id: first.trip.id,
      status: "cancelled",
      now,
    });
    const again = await createTrip(database, offer);
    expect(again).toMatchObject({
      outcome: "existing",
      trip: { id: first.trip.id, status: "cancelled" },
    });
    // Something they sent themselves still opens it again.
    const forwarded = await createTrip(database, newTrip("legs:declined"));
    expect(forwarded).toMatchObject({
      outcome: "made",
      trip: { id: first.trip.id, status: "active" },
    });
  });

  it("refuses a read faster than hourly without their yes, and anything under 15 minutes (MN2)", async () => {
    const { trip } = await createTrip(database, newTrip("legs:faster"));
    expect(
      await refusalOf(
        setTripWatch(database, { id: trip.id, everyMinutes: 15, now })
      )
    ).toContain("trips_faster_check");
    expect(
      await refusalOf(
        setTripWatch(database, {
          id: trip.id,
          everyMinutes: 5,
          fasterAgreed: true,
          now,
        })
      )
    ).toContain("trips_every_check");
    const faster = await setTripWatch(database, {
      id: trip.id,
      everyMinutes: 15,
      fasterAgreed: true,
      now,
    });
    expect(faster).toMatchObject({ everyMinutes: 15, fasterAgreed: true });
  });

  it("is held by one replica at a time, and let go with when to look next", async () => {
    const { trip } = await createTrip(database, newTrip("legs:claim"));
    const held = await claimDueTrips(database, {
      now,
      leaseMs: 120_000,
      limit: 50,
    });
    expect(held.map(({ id }) => id)).toContain(trip.id);
    const again = await claimDueTrips(database, {
      now,
      leaseMs: 120_000,
      limit: 50,
    });
    expect(again.map(({ id }) => id)).not.toContain(trip.id);
    await releaseTrip(database, { id: trip.id, nextCheckAt: now + hour, now });
    const later = await claimDueTrips(database, {
      now: now + hour,
      leaseMs: 120_000,
      limit: 50,
    });
    expect(later.map(({ id }) => id)).toContain(trip.id);
  });
});

describe("forgetting, export and retention (TR10)", () => {
  it("forgets a trip that names it, with its receipts, and nothing else", async () => {
    const { trip } = await createTrip(
      database,
      newTrip("legs:forget", "Trip to Melbourne")
    );
    const other = await createTrip(
      database,
      newTrip("legs:other", "Trip to Goa")
    );
    await addTripExpense(database, {
      tripId: trip.id,
      conversationId,
      expense: {
        merchant: "Harbour Cafe",
        amountMinor: 1250,
        currency: "AUD",
        day: "2026-11-12",
      },
      now,
    });
    const exported = await tripsForExport(database, userId);
    expect(
      exported.find(({ title }) => title === "Trip to Melbourne")?.receipts
    ).toEqual([
      expect.objectContaining({
        merchant: "Harbour Cafe",
        amountMinor: 1250,
        currency: "AUD",
      }),
    ]);
    const gone = await forgetInTrips(database, {
      userId,
      terms: ["Melbourne"],
    });
    expect(gone.map(({ id }) => id)).toEqual([trip.id]);
    expect(await tripExpensesOf(database, trip.id)).toEqual([]);
    const left = await tripsOfUser(database, { userId });
    expect(left.map(({ id }) => id)).toEqual([other.trip.id]);
  });

  it("ends a receipt's picture when the trip is forgotten by its booking reference (cold audit 142)", async () => {
    const { trip } = await createTrip(
      database,
      newTrip("legs:picture", "Trip to Melbourne")
    );
    const { row: picture } = await createMadeFile(database, {
      id: crypto.randomUUID(),
      conversationId,
      userId,
      market: "dev",
      kind: "image",
      format: "jpg",
      title: "Receipt 1, Trip to Melbourne",
      name: "receipt-1.jpg",
      mediaType: "image/jpeg",
      bytes: 10,
      blobKey: "receipts/one",
      expiresAt: new Date(now + 30 * 24 * hour),
    });
    await addTripExpense(database, {
      tripId: trip.id,
      conversationId,
      madeFileId: picture.id,
      expense: {
        merchant: "Harbour Cafe",
        amountMinor: 1250,
        currency: "AUD",
        day: "2026-11-12",
      },
      now,
    });
    const gone = await forgetInTrips(database, {
      userId,
      terms: ["K7Q2LM"],
    });
    expect(gone.map(({ id }) => id)).toContain(trip.id);
    const [after] = await database
      .select()
      .from(madeFiles)
      .where(eq(madeFiles.id, picture.id));
    expect(after?.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(after?.title).not.toContain("Melbourne");
  });

  it("goes the market's message days after it ended, and one never taken once it is over", async () => {
    const { trip } = await createTrip(database, newTrip("legs:ended"));
    await setTripStatus(database, { id: trip.id, status: "done", now });
    const offered = await createTrip(database, {
      ...newTrip("legs:offered"),
      status: "offered",
      startsAt: now - 30 * 24 * hour,
      endsAt: now - 29 * 24 * hour,
    });
    const kept = await purgeEndedTrips(database, {
      before: new Date(now - hour),
      heldUsers: [],
    });
    expect(kept).toBe(1);
    const purged = await purgeEndedTrips(database, {
      before: new Date(now + hour),
      heldUsers: [],
    });
    expect(purged).toBeGreaterThanOrEqual(1);
    const left = await tripsOfUser(database, { userId });
    expect(left.map(({ id }) => id)).not.toContain(trip.id);
    expect(left.map(({ id }) => id)).not.toContain(offered.trip.id);
  });

  it("purges a paused trip once its end is past the cutoff (cold audit 143)", async () => {
    const { trip } = await createTrip(database, newTrip("legs:paused"));
    await setTripStatus(database, { id: trip.id, status: "paused", now });
    await purgeEndedTrips(database, {
      before: new Date(now + 30 * 24 * hour),
      heldUsers: [],
    });
    const left = await tripsOfUser(database, { userId });
    expect(left.map(({ id }) => id)).not.toContain(trip.id);
  });
});
