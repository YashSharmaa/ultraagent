/**
 * The `meeting-digest` chat tool and the team's tracker Sheet (B10's items 5 and 7; decisions RTP3 to
 * RTP5), end to end below the model: real SQL on PGlite with the tree's schema and the real team
 * service, the real google-drive adapter on the Drive fake with a made-up team folder, the real
 * Granola adapter on its fake, and the tool's own `execute`. Stood in: the connection lookup (it
 * hands the tool the two ports and their made-up access), the read note-keeper, and the market
 * switches and the Google connector's word that Drive's write can be asked for (AF1). Made-up
 * people, notes and files.
 */
import { PGlite } from "@electric-sql/pglite";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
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
import { granolaDefinition } from "@adapters/meeting-notes/granola/definition";
import { googleDriveDefinition } from "@adapters/files/google-drive/definition";
import type { Ctl } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import type { FilesPort } from "@core/ports/files";
import type { MeetingNotesPort } from "@core/ports/work-apps";
import { trackerColumns } from "@core/teams/calls";
import { teamItems, teamMembers, teams } from "@db/schema/teams";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { FakeGoogleDrive } from "@tests/helpers/fake-google-drive";
import { FakeGranola } from "@tests/helpers/fake-granola";
import { toolContextFor } from "@tests/helpers/tool-context";
import { applyTreeSchema } from "../helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  on: boolean;
  drive?: FakeGoogleDrive;
  granola?: FakeGranola;
}
const state = vi.hoisted((): Hoisted => ({ on: true }));
const granolaKey = ["grn", "digest", "fake", "0123456789abcdef"].join("_");

vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));
vi.mock("@agent/lib/commerce/buyer", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  featureOn: (_market: string, feature: string) =>
    state.on && (feature === "teamsConnector" || feature === "callDigests"),
}));
// Our client at Google can ask for Drive's write (AF1: drive.file is on the consent screen), as
// the Google connector says; a connector that cannot be read is held to deny (digest-tool.test.ts).
vi.mock("@agent/lib/tool-scope", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  unaskableAbilities: () => Promise.resolve(new Set()),
}));
// Their own two connections, as the lookup hands them over: the market's ports and an access each.
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  withConnectedAccount: async <T>(
    _ctx: Pick<ToolContext, "session">,
    provider: string,
    _port: string,
    _ability: string,
    execute: (
      stack: {
        readonly files?: FilesPort;
        readonly meetingNotes?: MeetingNotesPort;
      },
      access: ConnectorAccess,
      ctl: Ctl
    ) => Promise<T>
  ): Promise<T> => {
    const ctl = { market: "us", signal: new AbortController().signal };
    if (provider === "google") {
      const files = googleDriveDefinition.create({
        env: {},
        now: () => Date.now(),
        routeFor: () => ({ model: "none" }),
        fetch: (input, init) => {
          if (!state.drive) throw new Error("No Drive fake.");
          return state.drive.handle(new Request(input, init));
        },
      });
      return execute(
        { files },
        { accessToken: "drive-token-made-up", provider: "google" },
        ctl
      );
    }
    const meetingNotes = granolaDefinition.create({
      env: {},
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) => {
        if (!state.granola) throw new Error("No Granola fake.");
        return Promise.resolve(state.granola.handle(new Request(input, init)));
      },
    });
    return execute(
      { meetingNotes },
      { accessToken: granolaKey, provider: "granola" },
      ctl
    );
  },
}));
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (_ctx: Pick<ToolContext, "session">, read: string) =>
    Promise.resolve(z.json().parse(JSON.parse(read))),
}));

const { callDigest, callDigestSchema } =
  await import("@agent/lib/teams/digest-tool");

const client = new PGlite();
const database = drizzle(client);

/** A note as Granola's templates write it, every line invented. */
const call = (id: string, day: string) => ({
  id,
  title: "Northwind pilot call",
  createdAt: `${day}T10:30:00Z`,
  startAt: `${day}T10:00:00Z`,
  attendees: [{ name: "Ana Gomez", email: "ana@seedfund.example" }],
  summaryMarkdown: [
    "### Summary",
    "- Northwind wants a 30-seat pilot in January",
    "",
    "### Action items",
    "- [ ] Ana: send the order form by Friday",
    "",
    "### Risks",
    "- Security review could slip to February",
  ].join("\n"),
});

async function person(external: string) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: external,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `${external}@channel.invalid`,
  });
  // Their own chat, which each team item they file names (WCF8).
  chats.set(
    identity.userId,
    await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: external,
      userId: identity.userId,
      market: "us",
    })
  );
  return identity.userId;
}

const chats = new Map<string, string>();

function contextFor(userId: string, label: string) {
  return toolContextFor({
    auth: {
      current: messagingAuth({
        userId,
        channel: "telegram",
        conversationId: chats.get(userId) ?? `conversation-${label}`,
        conversation: { channel: "telegram", conversationId: label },
        market: "us",
        route: "tools",
        turnKey: `turn-${label}`,
        inboundId: 1n,
        subjectHash: "s".repeat(32),
      }),
      initiator: null,
    },
    callId: `call-${label}`,
  });
}

/** What the tool answers, as far as these tests read it. */
const answerSchema = z.looseObject({
  filed: z.boolean(),
  note: z.string().optional(),
  team: z.string().optional(),
  link: z.string().optional(),
  trackerMade: z.boolean().optional(),
});

async function run(
  input: z.input<typeof callDigestSchema>,
  userId: string,
  label: string
) {
  const answer = await callDigest.execute(
    callDigestSchema.parse(input),
    contextFor(userId, label)
  );
  return answerSchema.parse(answer);
}

const asked = {
  provider: "granola" as const,
  account: "Northwind",
  owner: "Ana Gomez",
  stage: "Pilot",
  nextStep: "Send the order form by Friday",
};

let admin = "";
let member = "";
let teamId = "";

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  admin = await person("admin-ana");
  member = await person("member-raj");
  const [team] = await database
    .insert(teams)
    .values({ name: "Sales", market: "us", folderRef: "team-folder" })
    .returning({ id: teams.id });
  if (!team) throw new Error("No team.");
  teamId = team.id;
  const yesAt = new Date("2026-11-10T09:00:00Z");
  await database.insert(teamMembers).values([
    { teamId, userId: admin, role: "admin", yesAt },
    { teamId, userId: member, role: "member", yesAt },
  ]);
  // One team folder in one made-up Drive, shared by the tests in order, and two made-up notes.
  state.drive = new FakeGoogleDrive({
    accepts: (token) => token.startsWith("drive-token-"),
    seed: [{ id: "team-folder", name: "Sales team", kind: "folder" }],
  });
  state.granola = new FakeGranola(granolaKey, {
    notes: [
      call("not_DigestCall0001", "2026-11-12"),
      call("not_DigestCall0002", "2026-11-13"),
    ],
  });
}, 120_000);
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  state.on = true;
});

function inFolder(drive: FakeGoogleDrive, folder: string) {
  return [...drive.files.values()].filter(
    (file) => file.trashed !== true && file.parents.includes(folder)
  );
}

describe("meeting-digest files a call to the team (B10-5, B10-7)", () => {
  it("a member before any tracker is told an admin files first, and nothing is made", async () => {
    const out = await run(
      { ...asked, noteId: "not_DigestCall0001" },
      member,
      "m0"
    );
    expect(out.filed).toBe(false);
    expect(out.note).toContain("an admin files the first call");
    const drive = state.drive;
    if (!drive) throw new Error("No Drive fake.");
    expect(inFolder(drive, "team-folder")).toEqual([]);
  });

  it("an admin's first filing makes the tracker in the team folder, then writes 1 Doc and 1 row there, both read back", async () => {
    const drive = state.drive;
    if (!drive) throw new Error("No Drive fake.");
    const out = await run(
      { ...asked, noteId: "not_DigestCall0001" },
      admin,
      "a1"
    );
    expect(out).toMatchObject({
      filed: true,
      team: "Sales",
      trackerMade: true,
    });
    // In the team folder: the tracker Sheet and the digest Doc, nothing else.
    const there = inFolder(drive, "team-folder");
    expect(there).toHaveLength(2);
    const sheet = there.find((file) => file.mimeType.endsWith("spreadsheet"));
    const doc = there.find((file) => file.mimeType.endsWith("document"));
    expect(sheet?.name).toBe("Sales calls");
    expect(doc?.text).toContain("Northwind pilot call: call digest");
    expect(doc?.text).toContain("Plans\n- Ana: send the order form by Friday");
    // The tracker: the six headings, then exactly one row with all six cells.
    expect(sheet?.tabs[0]?.rows[0]).toEqual([...trackerColumns]);
    expect(sheet?.tabs[0]?.rows.slice(1)).toEqual([
      [
        "2026-11-12",
        "Northwind",
        "Ana Gomez",
        "Pilot",
        "Send the order form by Friday",
        out.link,
      ],
    ]);
    // Both were read back before the tool answered: the Doc by its id, and the Sheet after the row.
    const sheetId = String(sheet?.id);
    const docId = String(doc?.id);
    const appendAt = drive.hits.findIndex(
      (hit) => hit.includes(sheetId) && hit.includes(":append")
    );
    expect(appendAt).toBeGreaterThan(-1);
    expect(
      drive.hits
        .slice(appendAt + 1)
        .some((hit) => hit.startsWith("GET") && hit.includes(sheetId))
    ).toBe(true);
    expect(
      drive.hits.some((hit) => hit.startsWith("GET") && hit.includes(docId))
    ).toBe(true);
    // The team keeps the tracker, and the two items are the admin's, in Google's name.
    const [kept] = await database
      .select({ trackerRef: teams.trackerRef })
      .from(teams)
      .where(eq(teams.id, teamId));
    expect(kept?.trackerRef).toBe(sheet?.id);
    const items = await database
      .select({
        kind: teamItems.kind,
        userId: teamItems.userId,
        store: teamItems.store,
        ref: teamItems.ref,
      })
      .from(teamItems)
      .where(eq(teamItems.teamId, teamId));
    expect(
      items.toSorted((one, other) => one.kind.localeCompare(other.kind))
    ).toEqual([
      { kind: "call-digest", userId: admin, store: "google", ref: doc?.id },
      {
        kind: "tracker-row",
        userId: admin,
        store: "google",
        ref: `${String(sheet?.id)}/${String(doc?.id)}`,
      },
    ]);
    // What the person is told is the link and counts, never the note's words.
    expect(JSON.stringify(out)).not.toContain("30-seat");
  });

  it("a member's filing then adds 1 Doc and 1 row to the same tracker, and makes no second one", async () => {
    const drive = state.drive;
    if (!drive) throw new Error("No Drive fake.");
    const [kept] = await database
      .select({ trackerRef: teams.trackerRef })
      .from(teams)
      .where(eq(teams.id, teamId));
    const out = await run(
      { ...asked, noteId: "not_DigestCall0002", owner: "Raj Mehta" },
      member,
      "m1"
    );
    expect(out).toMatchObject({ filed: true, trackerMade: false });
    const there = inFolder(drive, "team-folder");
    const sheets = there.filter((file) =>
      file.mimeType.endsWith("spreadsheet")
    );
    expect(sheets.map(({ id }) => id)).toEqual([kept?.trackerRef]);
    // The headings, the admin's row, and now exactly one more, the member's, read back whole.
    const rows = sheets[0]?.tabs[0]?.rows ?? [];
    expect(rows).toHaveLength(3);
    expect(rows[2]).toEqual([
      "2026-11-13",
      "Northwind",
      "Raj Mehta",
      "Pilot",
      "Send the order form by Friday",
      out.link,
    ]);
    expect(
      there.filter((file) => file.mimeType.endsWith("document"))
    ).toHaveLength(2);
    const items = await database
      .select({ kind: teamItems.kind })
      .from(teamItems)
      .where(eq(teamItems.userId, member));
    expect(items.map(({ kind }) => kind).toSorted()).toEqual([
      "call-digest",
      "tracker-row",
    ]);
  });

  it("with the switches off, nothing is reached at all", async () => {
    state.on = false;
    const before = state.drive?.hits.length ?? 0;
    const out = await run(
      { ...asked, noteId: "not_DigestCall0001" },
      admin,
      "a2"
    );
    expect(out.filed).toBe(false);
    expect(state.drive?.hits.length ?? 0).toBe(before);
  });
});
