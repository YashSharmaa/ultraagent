/**
 * Round 3b's team leftovers (W6; decisions WCF6 to WCF8). Leaving a team, or every team at once,
 * takes the leaver's call digests to their bin and clears their tracker rows in the team's store,
 * as a forget does, and only theirs; an item a member adds says which chat it came from; and a
 * team folder set through the Picker becomes the team's, never the admin's own destination.
 * Real SQL on PGlite with the tree's schema, the real team tools and services; stood in: the
 * team store's own Drive calls (`callItemsOutOfStore`, which `tests/teams/calls.test.ts` covers
 * against a fake Drive) and the market's feature switch. Made-up people, teams and files.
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
import { z } from "zod";
import { fileDestinations } from "@db/schema/destinations";
import { teamItems, teamMembers, teams } from "@db/schema/teams";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";
import { applyTreeSchema } from "../helpers/living-world";

interface StoreCall {
  readonly userId: string;
  readonly market: string;
  readonly refs: readonly string[];
}
interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  storeCalls: StoreCall[];
  storeKeeps: Set<string>;
}
const state = vi.hoisted((): Hoisted => ({
  storeCalls: [],
  storeKeeps: new Set(),
}));

vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));
vi.mock("@agent/lib/commerce/buyer", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  featureOn: (_market: string, feature: string) => feature === "teamsConnector",
}));
// The store's side, on their own Google connection: what it was handed, and what it took.
vi.mock("@agent/lib/teams/calls", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callItemsOutOfStore: (input: {
    readonly userId: string;
    readonly market: string;
    readonly items: readonly {
      readonly userId: string;
      readonly ref: string;
    }[];
  }) => {
    const refs = input.items
      .filter((item) => item.userId === input.userId)
      .map(({ ref }) => ref)
      .toSorted();
    state.storeCalls.push({ userId: input.userId, market: input.market, refs });
    return Promise.resolve({
      removed: refs.filter((ref) => !state.storeKeeps.has(ref)),
      kept: refs.filter((ref) => state.storeKeeps.has(ref)),
    });
  },
}));

const { teamDisconnect, teamLeave } = await import("@agent/tools/team");
const { openPickerWait, finishPickerWait } =
  await import("@db/services/destinations");
const { addTeamItem } = await import("@db/services/teams");

const client = new PGlite();
const database = drizzle(client);
const answerSchema = z.looseObject({ done: z.boolean(), note: z.string() });

interface Person {
  readonly userId: string;
  readonly conversationId: string;
  readonly chat: string;
}

async function person(chat: string): Promise<Person> {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: chat,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `${chat}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: chat,
    userId: identity.userId,
    market: "us",
  });
  return { userId: identity.userId, conversationId, chat };
}

function contextFor(who: Person) {
  return toolContextFor({
    auth: {
      current: messagingAuth({
        userId: who.userId,
        channel: "telegram",
        conversationId: who.conversationId,
        conversation: { channel: "telegram", conversationId: who.chat },
        market: "us",
        route: "tools",
        turnKey: `turn-${who.chat}`,
        inboundId: 1n,
        subjectHash: "s".repeat(32),
      }),
      initiator: null,
    },
    callId: `call-${who.chat}`,
  });
}

/** Two members of `sales`, the leaver also alone in `studio`, each with a call filed. */
async function plant(label: string) {
  const leaver = await person(`leaver-${label}`);
  const stayer = await person(`stayer-${label}`);
  const [sales] = await database
    .insert(teams)
    .values({ name: `Sales ${label}`, market: "us", folderRef: "folder-s" })
    .returning({ id: teams.id });
  const [studio] = await database
    .insert(teams)
    .values({ name: `Studio ${label}`, market: "us", folderRef: "folder-t" })
    .returning({ id: teams.id });
  if (!sales || !studio) throw new Error("No team was written.");
  const yesAt = new Date("2026-11-10T09:00:00Z");
  await database.insert(teamMembers).values([
    { teamId: sales.id, userId: leaver.userId, role: "member", yesAt },
    { teamId: sales.id, userId: stayer.userId, role: "admin", yesAt },
    { teamId: studio.id, userId: leaver.userId, role: "admin", yesAt },
  ]);
  const items = [
    [sales.id, leaver, "call-digest", `doc-${label}-1`],
    [sales.id, leaver, "tracker-row", `tracker-${label}/doc-${label}-1`],
    [sales.id, leaver, "file", `file-${label}-1`],
    [studio.id, leaver, "call-digest", `doc-${label}-2`],
    [studio.id, leaver, "tracker-row", `tracker-${label}-t/doc-${label}-2`],
    [sales.id, stayer, "call-digest", `doc-${label}-9`],
    [sales.id, stayer, "tracker-row", `tracker-${label}/doc-${label}-9`],
  ] as const;
  for (const [teamId, who, kind, ref] of items) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A handful of rows, in order.
    const added = await addTeamItem(database, {
      teamId,
      userId: who.userId,
      kind,
      ref,
      title: "Call digest, 14 Nov 2026",
      store: "google",
      conversationId: who.conversationId,
    });
    if (!added.ok) throw new Error("An item was not written.");
  }
  return { leaver, stayer, sales: sales.id, studio: studio.id };
}

async function refsOf(userId: string) {
  const rows = await database
    .select({ ref: teamItems.ref })
    .from(teamItems)
    .where(eq(teamItems.userId, userId));
  return rows.map(({ ref }) => ref).toSorted();
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
}, 120_000);
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  state.storeCalls.length = 0;
  state.storeKeeps.clear();
});

describe("leaving takes the leaver's Docs and tracker rows out of the team's store (WCF6)", () => {
  it("one team: their digest goes to their bin and its row is cleared, the other team's and the other member's stay", async () => {
    const world = await plant("a");
    const answer = answerSchema.parse(
      await teamLeave.execute({ team: "Sales a" }, contextFor(world.leaver))
    );
    expect(answer.done).toBe(true);
    expect(state.storeCalls).toEqual([
      {
        userId: world.leaver.userId,
        market: "us",
        refs: ["doc-a-1", "tracker-a/doc-a-1"],
      },
    ]);
    expect(await refsOf(world.leaver.userId)).toEqual([
      "doc-a-2",
      "tracker-a-t/doc-a-2",
    ]);
    expect(await refsOf(world.stayer.userId)).toEqual([
      "doc-a-9",
      "tracker-a/doc-a-9",
    ]);
    expect(answer.note).not.toContain("could not be taken out");
  });

  it("a Doc the store would not take is said plainly, never as gone", async () => {
    const world = await plant("b");
    state.storeKeeps.add("doc-b-1");
    const answer = answerSchema.parse(
      await teamLeave.execute({ team: "Sales b" }, contextFor(world.leaver))
    );
    expect(answer.note).toContain(
      "1 call digest or tracker row file(s) of theirs in the team's Drive could not be taken out"
    );
  });

  it("every team at once: each team's Docs and rows of theirs are taken out, and nobody else's", async () => {
    const world = await plant("c");
    const answer = answerSchema.parse(
      await teamDisconnect.execute({}, contextFor(world.leaver))
    );
    expect(answer.done).toBe(true);
    expect(state.storeCalls).toEqual([
      {
        userId: world.leaver.userId,
        market: "us",
        refs: [
          "doc-c-1",
          "doc-c-2",
          "tracker-c-t/doc-c-2",
          "tracker-c/doc-c-1",
        ],
      },
    ]);
    expect(await refsOf(world.leaver.userId)).toEqual([]);
    expect(await refsOf(world.stayer.userId)).toEqual([
      "doc-c-9",
      "tracker-c/doc-c-9",
    ]);
  });

  it("with no call filed, the store is never reached", async () => {
    const quiet = await person("quiet-d");
    const [team] = await database
      .insert(teams)
      .values({ name: "Quiet d", market: "us" })
      .returning({ id: teams.id });
    if (!team) throw new Error("No team.");
    await database.insert(teamMembers).values({
      teamId: team.id,
      userId: quiet.userId,
      role: "admin",
      yesAt: new Date(),
    });
    const answer = answerSchema.parse(
      await teamLeave.execute({ team: "Quiet d" }, contextFor(quiet))
    );
    expect(answer.done).toBe(true);
    expect(state.storeCalls).toEqual([]);
  });
});

describe("an item says which chat it was added from (WCF8)", () => {
  it("keeps the chat it was added from", async () => {
    const world = await plant("e");
    const rows = await database
      .select({ conversationId: teamItems.conversationId })
      .from(teamItems)
      .where(eq(teamItems.userId, world.leaver.userId));
    expect(new Set(rows.map(({ conversationId }) => conversationId))).toEqual(
      new Set([world.leaver.conversationId])
    );
  });
});

describe("a team folder through the Picker is the team's, never the admin's own (WCF7)", () => {
  it("an admin's tap sets the team folder and leaves their own files where they were", async () => {
    const world = await plant("f");
    const now = new Date();
    const pickerState = await openPickerWait({
      userId: world.leaver.userId,
      teamId: world.studio,
      folderId: "drive-folder-f",
      until: new Date(now.getTime() + 3_600_000),
      now,
    });
    const done = await finishPickerWait({
      state: pickerState,
      picked: ["drive-folder-f"],
      now,
    });
    expect(done).toEqual({
      userId: world.leaver.userId,
      folderId: "drive-folder-f",
      teamId: world.studio,
    });
    const [team] = await database
      .select({ folderRef: teams.folderRef })
      .from(teams)
      .where(eq(teams.id, world.studio));
    expect(team?.folderRef).toBe("drive-folder-f");
    const [mine] = await database
      .select()
      .from(fileDestinations)
      .where(eq(fileDestinations.userId, world.leaver.userId));
    expect(mine?.store).toBe("auto");
    expect(mine?.folderId).toBeNull();
    expect(mine?.pickerTeamId).toBeNull();
  });

  it("a member who is not an admin changes nothing, and the wait is spent", async () => {
    const world = await plant("g");
    const now = new Date();
    const pickerState = await openPickerWait({
      userId: world.leaver.userId,
      teamId: world.sales,
      folderId: "drive-folder-g",
      until: new Date(now.getTime() + 3_600_000),
      now,
    });
    expect(
      await finishPickerWait({
        state: pickerState,
        picked: ["drive-folder-g"],
        now,
      })
    ).toBeUndefined();
    const [team] = await database
      .select({ folderRef: teams.folderRef })
      .from(teams)
      .where(eq(teams.id, world.sales));
    expect(team?.folderRef).toBe("folder-s");
    expect(
      await finishPickerWait({
        state: pickerState,
        picked: ["drive-folder-g"],
        now,
      })
    ).toBeUndefined();
  });
});
