/**
 * The rows behind the trip copilot (`schema/trips.ts`, decisions TR1 to TR10): a trip made once per
 * ticket, claimed by one replica at a time when the sweep looks at it, its state written back with
 * when to look next, its receipts, and the group it is pinned in. Each goes with its conversation,
 * with "forget X", after the market's message days once it has ended, and is in the export.
 */
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  notExists,
  isNotNull,
  isNull,
  lt,
  lte,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { PgQueryResultHKT, PgUpdateSetSource } from "drizzle-orm/pg-core";
import { withoutTerms } from "@core/memory/edits";
import type { Expense } from "@core/trips/expenses";
import { tripIsOpen, tripLegsSchema, tripStateOf } from "@core/trips/model";
import type {
  TripLeg,
  TripSource,
  TripState,
  TripStatus,
} from "@core/trips/model";
import { madeFiles } from "../schema/files";
import { monitors } from "../schema/monitors";
import { tripExpenses, trips } from "../schema/trips";
import type { MessagingDatabase } from "./messaging";

export type TripRow = typeof trips.$inferSelect;

/** The legs as stored, read back through their schema: a row that does not parse has none. */
export function legsOf(row: Pick<TripRow, "legs">): readonly TripLeg[] {
  const parsed = tripLegsSchema.safeParse(row.legs);
  return parsed.success ? parsed.data : [];
}

export interface NewTrip {
  readonly conversationId: string;
  readonly userId: string;
  readonly market: string;
  readonly channel: string;
  readonly subjectHash: string;
  readonly status: Extract<TripStatus, "offered" | "active">;
  readonly source: TripSource;
  readonly sourceKey: string;
  readonly title: string;
  readonly reference?: string | undefined;
  readonly airline?: string | undefined;
  readonly legs: readonly TripLeg[];
  readonly zone: string;
  readonly startsAt: number;
  readonly endsAt: number;
  readonly state: TripState;
  readonly nextCheckAt: number;
  readonly now: number;
}

/**
 * One trip, made once per ticket: the same ticket again gives back the trip it made, and one they
 * stopped is open again when they send it themselves (a mail offering it again leaves it stopped).
 */
export async function createTrip<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, input: NewTrip) {
  const at = new Date(input.now);
  const [made] = await database
    .insert(trips)
    .values({
      conversationId: input.conversationId,
      userId: input.userId,
      market: input.market,
      channel: input.channel,
      subjectHash: input.subjectHash,
      status: input.status,
      source: input.source,
      sourceKey: input.sourceKey,
      title: input.title,
      reference: input.reference,
      airline: input.airline,
      legs: [...input.legs],
      zone: input.zone,
      startsAt: new Date(input.startsAt),
      endsAt: new Date(input.endsAt),
      state: input.state,
      nextCheckAt: new Date(input.nextCheckAt),
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoNothing({ target: [trips.userId, trips.sourceKey] })
    .returning();
  if (made) return { outcome: "made" as const, trip: made };
  const [existing] = await database
    .select()
    .from(trips)
    .where(
      and(eq(trips.userId, input.userId), eq(trips.sourceKey, input.sourceKey))
    )
    .limit(1);
  if (!existing) throw new Error("A trip was neither made nor found.");
  // Only something they sent themselves opens a stopped trip again: a second mail offering the
  // flights they declined leaves it declined (cold audit 141).
  if (
    tripIsOpen(existing.status) ||
    existing.endsAt.getTime() < input.now ||
    input.status !== "active"
  ) {
    return { outcome: "existing" as const, trip: existing };
  }
  // Stopped before it happened, and sent again: it is theirs again.
  const [reopened] = await database
    .update(trips)
    .set({
      status: "active",
      nextCheckAt: new Date(input.nextCheckAt),
      endedAt: null,
      updatedAt: at,
    })
    .where(eq(trips.id, existing.id))
    .returning();
  return { outcome: "made" as const, trip: reopened ?? existing };
}

export async function readTrip<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, id: string) {
  const [row] = await database
    .select()
    .from(trips)
    .where(eq(trips.id, id))
    .limit(1);
  return row;
}

/** A trip of theirs by the eight characters of its id a button carries. */
export async function tripOfShort<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly short: string }
) {
  if (!/^[0-9a-f]{8}$/u.test(input.short)) return undefined;
  const [row] = await database
    .select()
    .from(trips)
    .where(
      and(
        eq(trips.userId, input.userId),
        sql`replace(${trips.id}::text, '-', '') LIKE ${`${input.short}%`}`
      )
    )
    .limit(1);
  return row;
}

/** Their trips, newest first: open ones, or every one still kept. */
export async function tripsOfUser<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly open?: boolean;
    readonly ids?: readonly string[];
  }
) {
  return database
    .select()
    .from(trips)
    .where(
      and(
        eq(trips.userId, input.userId),
        input.open === true
          ? inArray(trips.status, ["offered", "active", "paused"])
          : undefined,
        input.ids === undefined
          ? undefined
          : inArray(
              trips.id,
              input.ids.length === 0
                ? ["00000000-0000-0000-0000-000000000000"]
                : [...input.ids]
            )
      )
    )
    .orderBy(desc(trips.createdAt))
    .limit(50);
}

/**
 * An open trip's flights moved by a later ticket for the same booking (ON-RECOGNITION, decision
 * FC11): its legs, times and ticket key take the new ticket's, with the earlier legs kept in its
 * state, and the sweep looks at it again now. Gives back nothing if it is not open, or if another
 * trip of theirs already holds that ticket.
 */
export async function retimeTrip<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly userId: string;
    readonly sourceKey: string;
    readonly legs: readonly TripLeg[];
    readonly startsAt: number;
    readonly endsAt: number;
    readonly state: TripState;
    readonly now: number;
  }
) {
  const [row] = await database
    .update(trips)
    .set({
      sourceKey: input.sourceKey,
      legs: [...input.legs],
      startsAt: new Date(input.startsAt),
      endsAt: new Date(input.endsAt),
      state: input.state,
      nextCheckAt: new Date(input.now),
      updatedAt: new Date(input.now),
    })
    .where(
      and(
        eq(trips.id, input.id),
        eq(trips.userId, input.userId),
        inArray(trips.status, ["offered", "active", "paused"]),
        notExists(
          database
            .select({ id: trips.id })
            .from(trips)
            .where(
              and(
                eq(trips.userId, input.userId),
                eq(trips.sourceKey, input.sourceKey)
              )
            )
        )
      )
    )
    .returning();
  return row;
}

/** A trip's status, from one of `from` where given, so a stop and an end never cross. */
export async function setTripStatus<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly status: TripStatus;
    readonly from?: readonly TripStatus[] | undefined;
    readonly nextCheckAt?: number | null | undefined;
    readonly now: number;
  }
) {
  const at = new Date(input.now);
  const set: Partial<typeof trips.$inferInsert> = {
    status: input.status,
    updatedAt: at,
  };
  if (input.nextCheckAt !== undefined) {
    set.nextCheckAt =
      input.nextCheckAt === null ? null : new Date(input.nextCheckAt);
  }
  // An end takes it off the sweep for good.
  if (input.status === "done" || input.status === "cancelled") {
    set.endedAt = at;
    set.nextCheckAt = null;
    set.leaseUntil = null;
  }
  const [row] = await database
    .update(trips)
    .set(set)
    .where(
      and(
        eq(trips.id, input.id),
        input.from === undefined
          ? undefined
          : inArray(trips.status, [...input.from])
      )
    )
    .returning();
  return row;
}

/** How often its status page is read, and the legs with any page they gave. */
export async function setTripWatch<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly everyMinutes?: number | undefined;
    readonly fasterAgreed?: boolean | undefined;
    readonly legs?: readonly TripLeg[] | undefined;
    readonly nextCheckAt?: number | undefined;
    readonly now: number;
  }
) {
  const set: Partial<typeof trips.$inferInsert> = {
    updatedAt: new Date(input.now),
  };
  if (input.everyMinutes !== undefined) set.everyMinutes = input.everyMinutes;
  if (input.fasterAgreed !== undefined) set.fasterAgreed = input.fasterAgreed;
  if (input.legs !== undefined) set.legs = [...input.legs];
  if (input.nextCheckAt !== undefined) {
    set.nextCheckAt = new Date(input.nextCheckAt);
  }
  const [row] = await database
    .update(trips)
    .set(set)
    .where(eq(trips.id, input.id))
    .returning();
  return row;
}

/**
 * Trips whose time to look has come, each held by this replica for `leaseMs`, so a look happens
 * once however many replicas sweep.
 */
export async function claimDueTrips<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly now: number;
    readonly leaseMs: number;
    readonly limit: number;
  }
) {
  const now = new Date(input.now);
  const due = database
    .select({ id: trips.id })
    .from(trips)
    .where(
      and(
        inArray(trips.status, ["active", "offered"]),
        lte(trips.nextCheckAt, now),
        or(isNull(trips.leaseUntil), lt(trips.leaseUntil, now))
      )
    )
    .orderBy(asc(trips.nextCheckAt))
    .limit(input.limit)
    .for("update", { skipLocked: true });
  return database
    .update(trips)
    .set({ leaseUntil: new Date(input.now + input.leaseMs) })
    .where(inArray(trips.id, due))
    .returning();
}

/** One trip held for a look now, whenever it was due: a tap or a tool that changed it. */
export async function claimTrip<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly id: string; readonly now: number; readonly leaseMs: number }
) {
  const now = new Date(input.now);
  const [row] = await database
    .update(trips)
    .set({ leaseUntil: new Date(input.now + input.leaseMs) })
    .where(
      and(
        eq(trips.id, input.id),
        or(isNull(trips.leaseUntil), lt(trips.leaseUntil, now))
      )
    )
    .returning();
  return row;
}

/** What a look found, written back with when to look next, and the lease let go. */
export async function releaseTrip<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly state?: TripState | undefined;
    readonly nextCheckAt: number | null;
    readonly now: number;
  }
) {
  const set: PgUpdateSetSource<typeof trips> = {
    nextCheckAt:
      input.nextCheckAt === null ? null : new Date(input.nextCheckAt),
    leaseUntil: null,
    updatedAt: new Date(input.now),
  };
  if (input.state !== undefined) {
    // What an errand's close filed on the trip meanwhile is the close's alone (er-r56): a look's
    // copy never writes over it.
    set.state = sql`${JSON.stringify(input.state)}::jsonb || jsonb_build_object('answers', coalesce(${trips.state}->'answers', '[]'::jsonb))`;
  }
  const [row] = await database
    .update(trips)
    .set(set)
    .where(eq(trips.id, input.id))
    .returning();
  return row;
}

/**
 * An errand's answer filed on the trip it was about (er-r56, plan round 5): one line of our own
 * words, newest last, the three newest kept, so the trip's day repeats it. Its one writer.
 */
export async function fileTripAnswer<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly id: string; readonly said: string; readonly at: number }
) {
  const entry = JSON.stringify([
    { said: input.said.slice(0, 200), at: input.at },
  ]);
  const [row] = await database
    .update(trips)
    .set({
      state: sql`jsonb_set(coalesce(${trips.state}, '{}'::jsonb), '{answers}', (
        select coalesce(jsonb_agg(kept.value order by kept.ordinality), '[]'::jsonb)
        from jsonb_array_elements(coalesce(${trips.state}->'answers', '[]'::jsonb) || ${entry}::jsonb)
          with ordinality as kept(value, ordinality)
        where kept.ordinality > jsonb_array_length(coalesce(${trips.state}->'answers', '[]'::jsonb)) + 1 - 3
      ))`,
      updatedAt: new Date(input.at),
    })
    .where(eq(trips.id, input.id))
    .returning({ id: trips.id });
  return row !== undefined;
}

/**
 * A trip made from a filed mail says its own check-in, so the filed watch that follows the same mail
 * (AM14, WT8) keeps its change lines and drops its own check-in line: marked as said.
 */
export async function quietFiledCheckIn<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, filedItemId: string) {
  await database
    .update(monitors)
    .set({
      state: sql`jsonb_set(coalesce(${monitors.state}, '{}'::jsonb), '{filed,reminded}', 'true'::jsonb, true)`,
    })
    .where(
      // A state with no `filed` part is left as it is: jsonb_set adds no key under a missing one.
      and(
        eq(monitors.kind, "filed"),
        sql`${monitors.target}->>'itemId' = ${filedItemId}`
      )
    );
}

// Receipts ------------------------------------------------------------------------------------------

export async function addTripExpense<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly tripId: string;
    readonly conversationId: string;
    readonly madeFileId?: string | undefined;
    readonly expense: Expense;
    readonly now: number;
  }
) {
  const [row] = await database
    .insert(tripExpenses)
    .values({
      tripId: input.tripId,
      conversationId: input.conversationId,
      madeFileId: input.madeFileId,
      merchant: input.expense.merchant,
      amountMinor: input.expense.amountMinor,
      currency: input.expense.currency,
      day: input.expense.day,
      createdAt: new Date(input.now),
    })
    .returning();
  if (!row) throw new Error("A receipt was not kept.");
  return row;
}

export async function tripExpensesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, tripId: string) {
  return database
    .select()
    .from(tripExpenses)
    .where(eq(tripExpenses.tripId, tripId))
    .orderBy(asc(tripExpenses.createdAt));
}

/**
 * The pictures of a trip's receipts still kept, oldest first: each made file's name, type and where
 * its bytes are. One past its days, or forgotten, is not among them.
 */
export async function receiptPicturesOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly tripId: string; readonly now: number }
) {
  return database
    .select({
      id: madeFiles.id,
      title: madeFiles.title,
      name: madeFiles.name,
      mediaType: madeFiles.mediaType,
      blobKey: madeFiles.blobKey,
    })
    .from(tripExpenses)
    .innerJoin(madeFiles, eq(madeFiles.id, tripExpenses.madeFileId))
    .where(
      and(
        eq(tripExpenses.tripId, input.tripId),
        isNull(madeFiles.forgottenAt),
        sql`${madeFiles.expiresAt} > ${new Date(input.now)}`
      )
    )
    .orderBy(asc(tripExpenses.createdAt));
}

/** A receipt taken off a trip of theirs, by the eight characters its button carries. */
export async function removeTripExpense<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly conversationId: string; readonly short: string }
) {
  if (!/^[0-9a-f]{8}$/u.test(input.short)) return undefined;
  const [row] = await database
    .delete(tripExpenses)
    .where(
      and(
        eq(tripExpenses.conversationId, input.conversationId),
        sql`replace(${tripExpenses.id}::text, '-', '') LIKE ${`${input.short}%`}`
      )
    )
    .returning();
  return row;
}

// Groups --------------------------------------------------------------------------------------------

export async function shareTripInGroup<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly groupId: string;
    readonly messageId?: string | undefined;
    readonly now: number;
  }
) {
  const [row] = await database
    .update(trips)
    .set({
      groupId: input.groupId,
      groupMessageId: input.messageId ?? null,
      groupHeldAt: null,
      updatedAt: new Date(input.now),
    })
    .where(eq(trips.id, input.id))
    .returning();
  return row;
}

/** The group's copy went as a new message: that one is the trip's there now. */
export async function moveTripGroupMessage<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly id: string;
    readonly messageId: string;
    readonly now: number;
  }
) {
  await database
    .update(trips)
    .set({ groupMessageId: input.messageId, updatedAt: new Date(input.now) })
    .where(and(eq(trips.id, input.id), isNotNull(trips.groupId)));
}

/** Someone new joined: every trip pinned there holds its flights back until the owner says. */
export async function holdTripsInGroup<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly groupId: string; readonly now: number }
) {
  return database
    .update(trips)
    .set({ groupHeldAt: new Date(input.now), updatedAt: new Date(input.now) })
    .where(
      and(
        eq(trips.groupId, input.groupId),
        inArray(trips.status, ["active", "paused"])
      )
    )
    .returning();
}

/** The owner said: show it again there, or take it out of the group altogether. */
export async function settleTripInGroup<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly id: string; readonly show: boolean; readonly now: number }
) {
  const [row] = await database
    .update(trips)
    .set(
      input.show
        ? { groupHeldAt: null, updatedAt: new Date(input.now) }
        : { updatedAt: new Date(input.now) }
    )
    .where(and(eq(trips.id, input.id), isNotNull(trips.groupId)))
    .returning();
  return row;
}

// Rights --------------------------------------------------------------------------------------------

function likeOf(term: string) {
  return `%${term.replaceAll(/[\\%_]/gu, (mark) => `\\${mark}`)}%`;
}

/** What a trip says, as "forget X" reads it: its name, airline, reference, places and flights. */
function wordsOfTrip(
  row: Pick<TripRow, "title" | "airline" | "reference" | "legs">
) {
  return [
    row.title,
    row.airline ?? "",
    row.reference ?? "",
    ...legsOf(row).flatMap((leg) => [
      leg.from,
      leg.to,
      `${leg.carrier}${leg.number}`,
    ]),
  ].join(" ");
}

/**
 * "Forget X": every trip of theirs that names X goes whole, with its receipts. Their pictures are
 * made files, which end here with the trip, their links with them, and retention takes their
 * bytes. The ids gone come back, so the pinned itineraries can be taken down.
 */
export async function forgetInTrips<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly terms: readonly string[] }
) {
  if (input.terms.length === 0) return [];
  const rows = await database
    .select({
      id: trips.id,
      title: trips.title,
      airline: trips.airline,
      reference: trips.reference,
      legs: trips.legs,
      conversationId: trips.conversationId,
      groupId: trips.groupId,
      groupMessageId: trips.groupMessageId,
    })
    .from(trips)
    .where(
      and(
        eq(trips.userId, input.userId),
        or(
          ...input.terms.flatMap((term) => [
            sql`${trips.title} ILIKE ${likeOf(term)}`,
            sql`coalesce(${trips.airline}, '') ILIKE ${likeOf(term)}`,
            sql`coalesce(${trips.reference}, '') ILIKE ${likeOf(term)}`,
            sql`${trips.legs}::text ILIKE ${likeOf(term)}`,
          ])
        )
      )
    );
  const holding = rows.filter((row) => {
    const text = wordsOfTrip(row);
    return withoutTerms(text, input.terms) !== text;
  });
  if (holding.length === 0) return [];
  // A receipt's picture is a made file titled after the trip, which a forget by the booking
  // reference never reaches by its title: it ends with the trip, its words gone with it, and
  // retention takes the row (cold audit 142).
  const pictures = await database
    .select({
      id: madeFiles.id,
      title: madeFiles.title,
      name: madeFiles.name,
      tripId: tripExpenses.tripId,
    })
    .from(tripExpenses)
    .innerJoin(madeFiles, eq(madeFiles.id, tripExpenses.madeFileId))
    .where(
      inArray(
        tripExpenses.tripId,
        holding.map(({ id }) => id)
      )
    );
  const ended = new Date();
  for (const picture of pictures) {
    const trip = holding.find(({ id }) => id === picture.tripId);
    const terms = [...input.terms, ...(trip === undefined ? [] : [trip.title])];
    // oxlint-disable-next-line eslint/no-await-in-loop -- A receipt or two per trip.
    await database
      .update(madeFiles)
      .set({
        title: withoutTerms(picture.title, terms),
        name: withoutTerms(picture.name, terms),
        expiresAt: ended,
        linkExpiresAt: ended,
        shareTokenHash: null,
        shareExpiresAt: null,
      })
      .where(eq(madeFiles.id, picture.id));
  }
  await database.delete(trips).where(
    inArray(
      trips.id,
      holding.map(({ id }) => id)
    )
  );
  // An errand's answer filed on a trip that stays goes where it names what they forget (er-r56).
  const answered = await database
    .select({ id: trips.id, state: trips.state })
    .from(trips)
    .where(
      and(
        eq(trips.userId, input.userId),
        or(
          ...input.terms.map(
            (term) =>
              sql`coalesce(${trips.state}->>'answers', '') ILIKE ${likeOf(term)}`
          )
        )
      )
    );
  for (const row of answered) {
    const state = tripStateOf(row.state);
    const answers = state.answers.filter(
      ({ said }) => withoutTerms(said, input.terms) === said
    );
    // oxlint-disable-next-line eslint/no-await-in-loop -- A trip or two that still holds one.
    await database
      .update(trips)
      .set({
        state: sql`jsonb_set(${trips.state}, '{answers}', ${JSON.stringify(answers)}::jsonb)`,
      })
      .where(eq(trips.id, row.id));
  }
  return holding.map(({ id, conversationId, groupId, groupMessageId }) => ({
    id,
    conversationId,
    groupId,
    groupMessageId,
  }));
}

/** Every trip of theirs still kept, with its receipts, for their export. */
export async function tripsForExport<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: MessagingDatabase<TQuery, TSchema>, userId: string) {
  const rows = await database
    .select()
    .from(trips)
    .where(eq(trips.userId, userId))
    .orderBy(asc(trips.createdAt));
  const receipts =
    rows.length === 0
      ? []
      : await database
          .select()
          .from(tripExpenses)
          .where(
            inArray(
              tripExpenses.tripId,
              rows.map(({ id }) => id)
            )
          )
          .orderBy(asc(tripExpenses.createdAt));
  return rows.map((row) => ({
    title: row.title,
    status: row.status,
    source: row.source,
    reference: row.reference,
    airline: row.airline,
    legs: legsOf(row),
    everyMinutes: row.everyMinutes,
    sharedInAGroup: row.groupId !== null,
    createdAt: row.createdAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
    receipts: receipts
      .filter(({ tripId }) => tripId === row.id)
      .map((receipt) => ({
        merchant: receipt.merchant,
        amountMinor: receipt.amountMinor,
        currency: receipt.currency,
        day: receipt.day,
        createdAt: receipt.createdAt.toISOString(),
      })),
  }));
}

/**
 * A trip that ended before the market's message cutoff goes, with its receipts; one offered from
 * their mail and never taken, or paused, goes once it is over. A legal hold keeps what it covers.
 */
export async function purgeEndedTrips<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly market?: string | undefined;
    readonly before: Date;
    readonly heldUsers: readonly string[];
  }
) {
  const gone = await database
    .delete(trips)
    .where(
      and(
        or(
          and(isNotNull(trips.endedAt), lt(trips.endedAt, input.before)),
          and(eq(trips.status, "offered"), lt(trips.endsAt, input.before)),
          // A paused trip never ends of itself, so it goes once its last flight is past the
          // cutoff, as one never taken does (cold audit 143).
          and(eq(trips.status, "paused"), lt(trips.endsAt, input.before))
        ),
        input.market === undefined ? undefined : eq(trips.market, input.market),
        input.heldUsers.length === 0
          ? undefined
          : notInArray(trips.userId, [...input.heldUsers])
      )
    )
    .returning({ id: trips.id });
  return gone.length;
}
