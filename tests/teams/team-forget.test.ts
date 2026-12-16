/**
 * Every forget scope reaches what the person put in their teams, in the same turn, and nothing of
 * any other member's (F2Y7b; decisions RTP1 and RTP2): by word, everything about it, a stretch of
 * time, and this conversation. Real SQL on PGlite with the tree's schema, the real
 * `forgetWhatTheyAsked` and the real team service; stood in: the composition (the channel and the
 * telemetry hub) and the team store's own Drive calls, which `tests/teams/calls.test.ts` covers.
 * Made-up people, teams, kits and items throughout.
 */
import { randomUUID } from "node:crypto";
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
import type { ConversationRef } from "@core/ports/channel";
import { brandKits, teamItems, teamMembers, teams } from "@db/schema/teams";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import type * as Disconnect from "@db/services/disconnect";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "../helpers/living-world";

interface StoreCall {
  readonly userId: string;
  readonly refs: readonly string[];
}
interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  storeCalls: StoreCall[];
  /** Refs the team's store keeps, as if Drive refused them. */
  storeKeeps: Set<string>;
  /** What each call digest's Doc says in the team's Drive, by its id (R3Y4). */
  docs: Map<string, string>;
  /** Digest Docs the store would not let us read. */
  unreadable: Set<string>;
  /** Digests the forget asked the store to read, by person. */
  docReads: { readonly userId: string; readonly refs: readonly string[] }[];
  /** Their chats cannot be read, as in a database fault (SAF7). */
  chatsUnread: boolean;
}
const state = vi.hoisted((): Hoisted => ({
  storeCalls: [],
  storeKeeps: new Set(),
  docs: new Map(),
  unreadable: new Set(),
  docReads: [],
  chatsUnread: false,
}));

vi.mock("@agent/lib/compute/snapshot", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forgetWorkspacesAbout: () => Promise.resolve(undefined),
}));
vi.mock("@db/services/disconnect", async (importOriginal) => {
  const real = await importOriginal<typeof Disconnect>();
  return {
    ...real,
    conversationsOfUser: (
      ...args: Parameters<typeof real.conversationsOfUser>
    ) =>
      state.chatsUnread
        ? Promise.reject(new Error("The database is down."))
        : real.conversationsOfUser(...args),
  };
});
vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));
// The store's side, on their own Google connection: what it was handed, and what it took.
vi.mock("@agent/lib/teams/calls", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Their digests, from the real table, each Doc read through the real matcher on a fake store.
  callDigestsSaying: async (input: {
    readonly userId: string;
    readonly from?: Date | undefined;
    readonly says: (text: string) => boolean;
  }) => {
    const { callDigestItemsOf } = await import("@db/services/teams");
    const { digestsSaying } = await import("@core/teams/calls");
    if (!state.database) throw new Error("No database.");
    const items = await callDigestItemsOf(state.database, input);
    if (items.length === 0) return { saying: [], unread: [] };
    state.docReads.push({
      userId: input.userId,
      refs: items.map(({ ref }) => ref).toSorted(),
    });
    return digestsSaying(
      {
        read: (request: { readonly fileId: string }) => {
          if (state.unreadable.has(request.fileId))
            return Promise.reject(new Error("The store would not say."));
          return Promise.resolve({
            file: {
              id: request.fileId,
              kind: "document" as const,
              name: `Digest ${request.fileId}`,
              url: undefined,
              modifiedAt: undefined,
            },
            text: state.docs.get(request.fileId) ?? "",
            truncated: false,
          });
        },
      },
      {
        access: { accessToken: ["fake", "drive", "access"].join("-") },
        userId: input.userId,
        items,
        says: input.says,
        max: 25,
      },
      { market: "in", signal: new AbortController().signal }
    );
  },
  callItemsOutOfStore: (input: {
    readonly userId: string;
    readonly items: readonly { readonly ref: string }[];
  }) => {
    const refs = input.items.map(({ ref }) => ref);
    state.storeCalls.push({ userId: input.userId, refs });
    return Promise.resolve({
      removed: refs.filter((ref) => !state.storeKeeps.has(ref)),
      kept: refs.filter((ref) => state.storeKeeps.has(ref)),
    });
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    stackFor: () => ({
      channel: {
        unsendMany: (_conversation: ConversationRef, ids: readonly string[]) =>
          Promise.resolve({ unsent: ids.length, kept: 0 }),
      },
      // The store a deletion reads, holding no file of theirs here (SF6).
      blobForDeletion: {
        list: () => Promise.resolve([]),
        get: () => Promise.resolve(undefined),
        deletePrefix: () => Promise.resolve(0),
      },
    }),
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
    ledger: {
      record: () => Promise.resolve(),
      require: () => Promise.resolve(),
    },
  },
}));

const { forgetWhatTheyAsked } = await import("@agent/lib/memory/forget");
const { memoryBackendFor } = await import("@agent/lib/memory-backend");

const client = new PGlite();
const database = drizzle(client);
const minute = 60_000;

interface Person {
  readonly userId: string;
  readonly conversationId: string;
  readonly workspaceId: string;
  readonly chat: number;
}

async function seedPerson(chat: number): Promise<Person> {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: String(chat),
    market: "in",
    method: "channel_sender",
    syntheticEmail: `person-${String(chat)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: String(chat),
    userId: identity.userId,
    market: "in",
  });
  const scope = accessScopeForUser(`better-auth:${identity.userId}`);
  const { ensureScope } = await import("@db/services/scope");
  await ensureScope(scope);
  return {
    userId: identity.userId,
    conversationId,
    workspaceId: scope.workspaceId,
    chat,
  };
}

function authFor(me: Person) {
  return {
    current: messagingAuth({
      userId: me.userId,
      channel: "telegram",
      conversationId: me.conversationId,
      conversation: { channel: "telegram", conversationId: String(me.chat) },
      market: "in",
      route: "tools",
      turnKey: `turn-${randomUUID()}`,
      inboundId: 1n,
      subjectHash: "s".repeat(32),
    }),
    initiator: null,
  };
}

/** A kit as stored: only what a forget reads of it matters here. */
interface StoredKit {
  name: string;
  fixes: readonly never[];
  fonts: { readonly heading: string; readonly body: string };
  forbidden: readonly string[];
  voice?: string;
  template?: {
    readonly format: "pptx";
    readonly name: string;
    readonly ref: string;
  };
}

function kitJson(input: {
  readonly template?: string;
  readonly voice?: string;
  readonly forbidden?: readonly string[];
}) {
  const kit: StoredKit = {
    name: "Kit",
    fixes: [],
    fonts: { heading: "Inter", body: "Inter" },
    forbidden: input.forbidden ?? [],
  };
  if (input.voice !== undefined) kit.voice = input.voice;
  if (input.template !== undefined) {
    kit.template = {
      format: "pptx",
      name: input.template,
      ref: "0123456789abcdef",
    };
  }
  return JSON.stringify(kit);
}

/** One item a member put in a team, at a time. */
function item(
  teamId: string,
  who: Person,
  kind: "template" | "file" | "call-digest" | "tracker-row",
  ref: string,
  title: string,
  createdAt: Date
) {
  return { teamId, userId: who.userId, kind, ref, title, createdAt };
}

interface World {
  readonly me: Person;
  readonly other: Person;
  readonly shared: string;
  readonly mine: string;
  readonly old: Date;
  readonly recent: Date;
  readonly from: Date;
}

/**
 * Two members of one team (`shared`), and a second team of mine alone (`mine`). Each of us put
 * items there, some before the stretch and some in it, and each team has a kit: the shared one set
 * by the other member, mine by me, in the stretch.
 */
async function plantTeams(chat: number): Promise<World> {
  const me = await seedPerson(chat);
  const other = await seedPerson(chat + 1);
  const now = Date.now();
  const old = new Date(now - 3 * 24 * 60 * minute);
  const recent = new Date(now - 20 * minute);
  const from = new Date(now - 60 * minute);
  const [shared] = await database
    .insert(teams)
    .values({ name: `Sales ${String(chat)}`, market: "in" })
    .returning({ id: teams.id });
  const [mine] = await database
    .insert(teams)
    .values({ name: `Studio ${String(chat)}`, market: "in" })
    .returning({ id: teams.id });
  if (!shared || !mine) throw new Error("No team was written.");
  await database.insert(teamMembers).values([
    { teamId: shared.id, userId: me.userId, role: "member", yesAt: old },
    { teamId: shared.id, userId: other.userId, role: "admin", yesAt: old },
    { teamId: mine.id, userId: me.userId, role: "admin", yesAt: old },
  ]);
  await database.insert(teamItems).values([
    // Mine, from before the stretch.
    item(shared.id, me, "file", "f-old", "Pricing sheet", old),
    item(shared.id, me, "file", "f-acme-old", "Acme proposal", old),
    // Mine, in the stretch: a file and one call's digest and tracker row.
    item(shared.id, me, "file", "f-new", "Board notes", recent),
    item(
      shared.id,
      me,
      "call-digest",
      "doc-1",
      "Call digest, 15 Nov 2026",
      recent
    ),
    item(
      shared.id,
      me,
      "tracker-row",
      "tracker-1/doc-1",
      "Call digest, 15 Nov 2026",
      recent
    ),
    // My kit's template, in my own team, set with the kit in the stretch.
    item(
      mine.id,
      me,
      "template",
      "0123456789abcdef",
      "Studio deck.pptx",
      recent
    ),
    // The other member's, in the shared team, before and in the stretch, one saying Acme.
    item(shared.id, other, "file", "o-old", "Hiring plan", old),
    item(shared.id, other, "file", "o-acme", "Acme renewal", recent),
    item(
      shared.id,
      other,
      "call-digest",
      "doc-2",
      "Call digest, 15 Nov 2026",
      recent
    ),
    item(
      shared.id,
      other,
      "template",
      "fedcba9876543210",
      "Sales deck.pptx",
      old
    ),
  ]);
  await client.query(
    `INSERT INTO brand_kits (team_id, added_by_user_id, kit, updated_at) VALUES ($1, $2, $3::jsonb, $4), ($5, $6, $7::jsonb, $8)`,
    [
      shared.id,
      other.userId,
      kitJson({ template: "Sales deck.pptx", voice: "Warm, Acme first" }),
      old.toISOString(),
      mine.id,
      me.userId,
      kitJson({ template: "Studio deck.pptx", forbidden: ["Acme"] }),
      recent.toISOString(),
    ]
  );
  return { me, other, shared: shared.id, mine: mine.id, old, recent, from };
}

async function refsOf(who: Person) {
  const rows = await database
    .select({ ref: teamItems.ref })
    .from(teamItems)
    .where(eq(teamItems.userId, who.userId));
  return rows.map(({ ref }) => ref).toSorted();
}

async function kitsOf(who: Person) {
  const rows = await database
    .select({ teamId: brandKits.teamId })
    .from(brandKits)
    .where(eq(brandKits.addedByUserId, who.userId));
  return rows.map(({ teamId }) => teamId);
}

function forget(
  me: Person,
  about: readonly string[],
  scope: Parameters<typeof forgetWhatTheyAsked>[0]["scope"]
) {
  return forgetWhatTheyAsked({
    key: `memory-doc-team-forget-${String(me.chat)}`,
    auth: authFor(me),
    backend: memoryBackendFor(me.workspaceId),
    workspaceId: me.workspaceId,
    about,
    indexes: [],
    leaning: [],
    signal: AbortSignal.timeout(30_000),
    scope,
  });
}

const otherBefore = ["doc-2", "fedcba9876543210", "o-acme", "o-old"];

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
  state.docs.clear();
  state.unreadable.clear();
  state.docReads.length = 0;
});

describe("a forget reaches what they put in their teams, and only theirs (F2Y7b)", () => {
  it("by time: everything of theirs from the stretch goes, the kit they set then too, the Drive copies are taken out, and no other member's", async () => {
    const world = await plantTeams(82_001);
    const done = await forget(world.me, [], {
      kind: "since",
      from: world.from,
      fromOnTheirClock: "2026-11-15 08:00",
    });
    // What I put there before the stretch stays; everything from it goes, my kit's template too.
    expect(await refsOf(world.me)).toEqual(["f-acme-old", "f-old"]);
    expect(await kitsOf(world.me)).toEqual([]);
    // The other member's items and kit are untouched, the one from the stretch as well.
    expect(await refsOf(world.other)).toEqual(otherBefore);
    expect(await kitsOf(world.other)).toEqual([world.shared]);
    // The call's Doc and its tracker row go from the team's store, on my own connection.
    expect(state.storeCalls).toEqual([
      { userId: world.me.userId, refs: ["doc-1", "tracker-1/doc-1"] },
    ]);
    // 4 items (a file, a digest, its row, the template) and 1 kit, in the receipt, and said.
    expect(done.receipt).toMatchObject({
      scope: "since",
      elsewhere: 5,
      teamKept: 0,
      incomplete: [],
    });
    expect(done.next).toContain("added to a team went");
  });

  it("by word: their items and kit that say it go, whenever they were added, and the other member's that say it stay", async () => {
    const world = await plantTeams(82_011);
    const done = await forget(world.me, ["Acme"], { kind: "it" });
    // My "Acme proposal" from before goes; my kit, which forbids "Acme", goes with its template.
    expect(await refsOf(world.me)).toEqual([
      "doc-1",
      "f-new",
      "f-old",
      "tracker-1/doc-1",
    ]);
    expect(await kitsOf(world.me)).toEqual([]);
    // "Acme renewal" and a kit whose voice says Acme are the other member's: they stay.
    expect(await refsOf(world.other)).toEqual(otherBefore);
    expect(await kitsOf(world.other)).toEqual([world.shared]);
    // No call item said it, so the store is not reached.
    expect(state.storeCalls).toEqual([]);
    expect(done.receipt.elsewhere).toBeGreaterThanOrEqual(3);
  });

  it("by word: their call digest whose Doc says it goes with its row, though its title says only the day, and the other member's stays (R3Y4)", async () => {
    const world = await plantTeams(82_015);
    state.docs.set(
      "doc-1",
      "2026-11-15 Acme: kickoff. Next step: send the order form."
    );
    state.docs.set("doc-2", "2026-11-15 Acme: renewal call.");
    const done = await forget(world.me, ["Acme"], { kind: "it" });
    // Only my own digests were read, on my own connection: never the other member's.
    expect(state.docReads).toEqual([
      { userId: world.me.userId, refs: ["doc-1"] },
    ]);
    // My Acme digest and its tracker row go, with my Acme proposal; the rest of mine stay.
    expect(await refsOf(world.me)).toEqual(["f-new", "f-old"]);
    // The other member's digest that says Acme is theirs: it stays, as does everything of theirs.
    expect(await refsOf(world.other)).toEqual(otherBefore);
    expect(state.storeCalls).toEqual([
      { userId: world.me.userId, refs: ["doc-1", "tracker-1/doc-1"] },
    ]);
    expect(done.receipt.teamUnread).toBe(0);
  });

  it("by word: a digest the store would not let us read stays, and the reply says it could not be checked (R3Y4)", async () => {
    const world = await plantTeams(82_017);
    state.unreadable.add("doc-1");
    const done = await forget(world.me, ["Acme"], { kind: "it" });
    expect(await refsOf(world.me)).toContain("doc-1");
    expect(done.receipt.teamUnread).toBe(1);
    expect(done.next).toContain("could not be read to check");
  });

  it("everything about it: only what says it goes, whenever it was added, and the store is told only of those", async () => {
    const world = await plantTeams(82_021);
    // Everything about the call, by its digest's title, which says the day.
    const done = await forget(world.me, ["15 Nov 2026"], {
      kind: "everything_about",
    });
    expect(await refsOf(world.me)).toEqual([
      "0123456789abcdef",
      "f-acme-old",
      "f-new",
      "f-old",
    ]);
    expect(await kitsOf(world.me)).toEqual([world.mine]);
    expect(await refsOf(world.other)).toEqual(otherBefore);
    expect(state.storeCalls).toEqual([
      { userId: world.me.userId, refs: ["doc-1", "tracker-1/doc-1"] },
    ]);
    expect(done.receipt.teamKept).toBe(0);
  });

  it("a forget of a stretch with words takes only what says them from then", async () => {
    const world = await plantTeams(82_031);
    await forget(world.me, ["Board"], {
      kind: "since",
      from: world.from,
      fromOnTheirClock: "2026-11-15 08:00",
    });
    expect(await refsOf(world.me)).toEqual([
      "0123456789abcdef",
      "doc-1",
      "f-acme-old",
      "f-old",
      "tracker-1/doc-1",
    ]);
    expect(await kitsOf(world.me)).toEqual([world.mine]);
    expect(await refsOf(world.other)).toEqual(otherBefore);
  });

  it("this conversation, their only chat: the stretch's team items go as a stretch's do", async () => {
    const world = await plantTeams(82_041);
    const done = await forget(world.me, [], {
      kind: "this_conversation",
      from: world.from,
      fromOnTheirClock: "2026-11-15 08:00",
    });
    expect(await refsOf(world.me)).toEqual(["f-acme-old", "f-old"]);
    expect(await refsOf(world.other)).toEqual(otherBefore);
    expect(done.receipt.incomplete).not.toContain("team_items");
  });

  // SAF7 (G6 of the outside review of 3 December): their chats that could not be read counted as
  // none, so the forget ran as if this were their only chat and took every chat's team items.
  it("this conversation, when their chats cannot be read: it narrows to this chat's, never widens", async () => {
    const world = await plantTeams(82_045);
    state.chatsUnread = true;
    try {
      const done = await forget(world.me, [], {
        kind: "this_conversation",
        from: world.from,
        fromOnTheirClock: "2026-11-15 08:00",
      });
      expect(
        await refsOf(world.me),
        "a read that failed widened the forget to every chat's team items"
      ).toHaveLength(6);
      expect(done.receipt.incomplete).toContain("team_items");
    } finally {
      state.chatsUnread = false;
    }
  });

  it("this conversation, with a second chat of theirs: nothing of the team goes, and the receipt says it stayed", async () => {
    const world = await plantTeams(82_051);
    await ensureConversation(database, {
      channel: "imessage",
      providerConversationId: `imessage-${String(world.me.chat)}`,
      userId: world.me.userId,
      market: "in",
    });
    const done = await forget(world.me, [], {
      kind: "this_conversation",
      from: world.from,
      fromOnTheirClock: "2026-11-15 08:00",
    });
    expect(await refsOf(world.me)).toHaveLength(6);
    expect(await kitsOf(world.me)).toEqual([world.mine]);
    expect(done.receipt.incomplete).toContain("team_items");
    expect(done.next).toContain("cannot be told which chat");
  });

  it("this conversation, with a second chat of theirs: exactly this chat's team items go, and no other chat's or member's (WCF8)", async () => {
    const world = await plantTeams(82_055);
    const elsewhere = await ensureConversation(database, {
      channel: "imessage",
      providerConversationId: `imessage-${String(world.me.chat)}`,
      userId: world.me.userId,
      market: "in",
    });
    const recent = world.recent;
    await database.insert(teamItems).values([
      // Added from this chat in the stretch: a file, and one call's digest and its row.
      {
        ...item(world.shared, world.me, "file", "here-file", "Q4 plan", recent),
        conversationId: world.me.conversationId,
      },
      {
        ...item(
          world.shared,
          world.me,
          "call-digest",
          "doc-here",
          "Call digest, 14 Nov 2026",
          recent
        ),
        conversationId: world.me.conversationId,
      },
      {
        ...item(
          world.shared,
          world.me,
          "tracker-row",
          "tracker-1/doc-here",
          "Call digest, 14 Nov 2026",
          recent
        ),
        conversationId: world.me.conversationId,
      },
      // From this chat but before the stretch, and from their other chat in it.
      {
        ...item(
          world.shared,
          world.me,
          "file",
          "here-old",
          "Old plan",
          world.old
        ),
        conversationId: world.me.conversationId,
      },
      {
        ...item(
          world.shared,
          world.me,
          "file",
          "there-file",
          "Imessage plan",
          recent
        ),
        conversationId: elsewhere,
      },
      // The other member's, from their own chat, in the stretch.
      {
        ...item(
          world.shared,
          world.other,
          "file",
          "o-here",
          "Their plan",
          recent
        ),
        conversationId: world.other.conversationId,
      },
    ]);
    const done = await forget(world.me, [], {
      kind: "this_conversation",
      from: world.from,
      fromOnTheirClock: "2026-11-15 08:00",
    });
    const left = await refsOf(world.me);
    for (const ref of ["here-file", "doc-here", "tracker-1/doc-here"]) {
      expect(left).not.toContain(ref);
    }
    expect(left).toEqual(
      expect.arrayContaining(["here-old", "there-file", "f-new", "doc-1"])
    );
    expect(left).toHaveLength(8);
    expect(await refsOf(world.other)).toEqual(
      [...otherBefore, "o-here"].toSorted()
    );
    expect(state.storeCalls).toEqual([
      { userId: world.me.userId, refs: ["doc-here", "tracker-1/doc-here"] },
    ]);
    // What says no chat (the rows from before the column, the kit) stayed, and the receipt says so.
    expect(await kitsOf(world.me)).toEqual([world.mine]);
    expect(done.receipt.incomplete).toContain("team_items");
  });

  it("a Doc the team's store would not take is said plainly, never as gone", async () => {
    const world = await plantTeams(82_061);
    state.storeKeeps.add("doc-1");
    const done = await forget(world.me, [], {
      kind: "since",
      from: world.from,
      fromOnTheirClock: "2026-11-15 08:00",
    });
    expect(await refsOf(world.me)).toEqual(["f-acme-old", "f-old"]);
    expect(done.receipt.teamKept).toBe(1);
    expect(done.next).toContain("could not be taken out from here");
  });
});
