/**
 * A hold's release resets where their made files go only when that choice was made by the
 * deletion's request (S2): `file_destinations` has no creation time, so its `updated_at` is when
 * the store or folder was last chosen, and nothing else may move it (B2V21). Real SQL on PGlite
 * with the tree's schema and the real services. Made-up people and folder ids.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fileDestinations } from "@db/schema/destinations";
import { applyTreeSchema } from "../helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
}
const state = vi.hoisted((): Hoisted => ({}));
vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));

const { provisionChannelIdentity } = await import("@db/services/messaging");
const { claimStoreOffer, finishPickerWait, openPickerWait } =
  await import("@db/services/destinations");
const { deleteConnectorCopies } = await import("@db/services/disconnect");

const client = new PGlite();
const database = drizzle(client);
const day = 86_400_000;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
}, 120_000);
afterAll(async () => {
  await client.close();
});

async function aPersonWithAFolder(externalId: string, chosenAt: Date) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "in",
    method: "channel_sender",
    syntheticEmail: `person-${externalId}@channel.invalid`,
  });
  await database.insert(fileDestinations).values({
    userId: identity.userId,
    store: "google-drive",
    folderId: `folder-${externalId}`,
    updatedAt: chosenAt,
  });
  return identity.userId;
}

async function destinationOf(userId: string) {
  const [row] = await database
    .select({
      store: fileDestinations.store,
      folderId: fileDestinations.folderId,
    })
    .from(fileDestinations)
    .where(eq(fileDestinations.userId, userId));
  return row;
}

describe("a hold's release and where their files go (S2, B2V21)", () => {
  it("resets a folder chosen before the request, though a Picker wait and the store offer came after", async () => {
    const requestedAt = new Date(Date.now() - 30 * day);
    const userId = await aPersonWithAFolder(
      "dest-1",
      new Date(Date.now() - 40 * day)
    );
    // After the request: a Drive link pasted and its Picker answered with another folder (spent,
    // nothing chosen), and the one store offer claimed. None of them chose a store.
    const pickerState = await openPickerWait({
      userId,
      folderId: "folder-pasted",
      until: new Date(Date.now() + 60_000),
      now: new Date(),
    });
    await finishPickerWait({
      state: pickerState,
      picked: ["folder-other"],
      now: new Date(),
    });
    await openPickerWait({
      userId,
      folderId: "folder-pasted-again",
      until: new Date(Date.now() + 60_000),
      now: new Date(),
    });
    await claimStoreOffer(userId, new Date());
    await deleteConnectorCopies(database, {
      userId,
      provider: "google",
      toolPattern: "^(?:gmail|calendar|contacts|drive|google-tasks)-",
      madeBy: requestedAt,
    });
    expect(
      await destinationOf(userId),
      "the old account's folder outlived the release: a Picker wait or the offer moved updated_at past the request"
    ).toEqual({ store: "auto", folderId: null });
  });

  it("keeps a folder chosen through the Picker after the request", async () => {
    const requestedAt = new Date(Date.now() - 30 * day);
    const userId = await aPersonWithAFolder(
      "dest-2",
      new Date(Date.now() - 40 * day)
    );
    const pickerState = await openPickerWait({
      userId,
      folderId: "folder-new",
      until: new Date(Date.now() + 60_000),
      now: new Date(),
    });
    await finishPickerWait({
      state: pickerState,
      picked: ["folder-new"],
      now: new Date(),
    });
    await deleteConnectorCopies(database, {
      userId,
      provider: "google",
      toolPattern: "^(?:gmail|calendar|contacts|drive|google-tasks)-",
      madeBy: requestedAt,
    });
    expect(await destinationOf(userId)).toEqual({
      store: "google-drive",
      folderId: "folder-new",
    });
  });
});
