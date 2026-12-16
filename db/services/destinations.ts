/**
 * Where a person's made files go, and the one offer to keep them in their store (field round 2,
 * B5; decisions DFO1 to DFO4). See `db/schema/destinations.ts`.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "@db";
import { fileDestinations } from "@db/schema/destinations";
import { setTeamFolder } from "./teams";

type DestinationStore = (typeof fileDestinations.$inferSelect)["store"];

function hashOf(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/** Their row, or undefined while they have none: the default then holds. */
export async function readFileDestination(userId: string) {
  const [row] = await db
    .select()
    .from(fileDestinations)
    .where(eq(fileDestinations.userId, userId))
    .limit(1);
  return row;
}

/** Their choice: a store, a folder at it, or their phone. Any Picker still open is closed. */
export async function chooseFileDestination(input: {
  readonly userId: string;
  readonly store: DestinationStore;
  readonly folderId?: string | undefined;
  readonly now: Date;
}) {
  const values = {
    store: input.store,
    folderId: input.folderId ?? null,
    pickerFolderId: null,
    pickerStateHash: null,
    pickerUntil: null,
    pickerTeamId: null,
    updatedAt: input.now,
  };
  await db
    .insert(fileDestinations)
    .values({ userId: input.userId, ...values })
    .onConflictDoUpdate({ target: fileDestinations.userId, set: values });
}

/**
 * The one offer to keep files in their store, claimed once a person: true only for the call that
 * claimed it, so two files at once still make one offer (DFO4).
 */
export async function claimStoreOffer(userId: string, now: Date) {
  await db
    .insert(fileDestinations)
    .values({ userId, updatedAt: now })
    .onConflictDoNothing({ target: fileDestinations.userId });
  // `updated_at` is when a store was chosen, which an offer is not (B2V21).
  const claimed = await db
    .update(fileDestinations)
    .set({ offeredAt: now })
    .where(
      and(
        eq(fileDestinations.userId, userId),
        isNull(fileDestinations.offeredAt)
      )
    )
    .returning({ userId: fileDestinations.userId });
  return claimed.length === 1;
}

/**
 * A Drive folder they pasted, waiting on their tap in Google's Picker (DFO3). The state the link
 * carries comes back once, and only its hash is kept. With `teamId` it is a team's folder an admin
 * is setting (WCF7); one wait a person at a time, so a newer one replaces it.
 */
export async function openPickerWait(input: {
  readonly userId: string;
  readonly teamId?: string | undefined;
  readonly folderId: string;
  readonly until: Date;
  readonly now: Date;
}) {
  const state = randomBytes(24).toString("base64url");
  const values = {
    pickerFolderId: input.folderId,
    pickerStateHash: hashOf(state),
    pickerUntil: input.until,
    pickerTeamId: input.teamId ?? null,
  };
  // A wait chooses nothing, so `updated_at` stays when the store was chosen (B2V21); a new row's
  // is now, with the store `auto`.
  await db
    .insert(fileDestinations)
    .values({ userId: input.userId, ...values, updatedAt: input.now })
    .onConflictDoUpdate({ target: fileDestinations.userId, set: values });
  return state;
}

/**
 * The Picker's answer: when its state is one we gave and has not lapsed, and the folder they
 * picked is the one the link was set to, that folder is where their files go, or, for a team's
 * wait, the team's folder, set only while they are still its admin (WCF7). Anything else changes
 * nothing. Spent either way.
 */
export async function finishPickerWait(input: {
  readonly state: string;
  readonly picked: readonly string[];
  readonly now: Date;
}) {
  const stateHash = hashOf(input.state);
  const [held] = await db
    .select({
      userId: fileDestinations.userId,
      folderId: fileDestinations.pickerFolderId,
      teamId: fileDestinations.pickerTeamId,
    })
    .from(fileDestinations)
    .where(
      and(
        eq(fileDestinations.pickerStateHash, stateHash),
        gt(fileDestinations.pickerUntil, input.now)
      )
    )
    .limit(1);
  // Spent by whichever answer comes first: a second one with the same state finds nothing.
  const spent = await db
    .update(fileDestinations)
    .set({
      pickerFolderId: null,
      pickerStateHash: null,
      pickerUntil: null,
      pickerTeamId: null,
    })
    .where(eq(fileDestinations.pickerStateHash, stateHash))
    .returning({ userId: fileDestinations.userId });
  if (!held?.folderId || spent.length !== 1) return undefined;
  if (!input.picked.includes(held.folderId)) return undefined;
  if (held.teamId !== null) {
    const set = await setTeamFolder(db, {
      teamId: held.teamId,
      userId: held.userId,
      folderRef: held.folderId,
    });
    return set.ok
      ? { userId: held.userId, folderId: held.folderId, teamId: held.teamId }
      : undefined;
  }
  await db
    .update(fileDestinations)
    .set({
      store: "google-drive",
      folderId: held.folderId,
      updatedAt: input.now,
    })
    .where(eq(fileDestinations.userId, held.userId));
  return { userId: held.userId, folderId: held.folderId };
}
