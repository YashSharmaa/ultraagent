/**
 * `team-folder` (round 3b, W6; decision WCF7): an admin's own Drive folder link becomes the team's
 * folder through B5's `followLink`, and nothing else moves it. Real SQL on PGlite with the tree's
 * schema and the real tool, links and team service; stood in: the turn's stack (only `files.locate`
 * is read), their Google connection as the lookup hands it over, the words they sent this session,
 * the market's feature switch, and the tool's row in `config/tools.ts`, which the integrator adds
 * with exactly these slots. Made-up people, teams and Drive ids.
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
import type { Ctl } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import { fileDestinations } from "@db/schema/destinations";
import { teamMembers, teams } from "@db/schema/teams";
import { provisionChannelIdentity } from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";
import { applyTreeSchema } from "../helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  own: string;
  folders: Set<string>;
  located: string[];
}
const state = vi.hoisted((): Hoisted => ({
  own: "",
  folders: new Set(),
  located: [],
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
vi.mock("@agent/lib/messaging/taint", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  wordsOnRecord: () => Promise.resolve({ own: state.own }),
}));
vi.mock("@db/services/connectors", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readConnectorAccount: () =>
    Promise.resolve({
      status: "active",
      abilities: ["files.read", "files.write"],
    }),
}));
const locate = (request: { readonly fileId?: string | undefined }) => {
  state.located.push(request.fileId ?? "");
  return Promise.resolve(
    request.fileId !== undefined && state.folders.has(request.fileId)
      ? { folder: { kind: "folder", id: request.fileId, name: "Team" } }
      : {}
  );
};
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: { files: { locate } },
      ctl: (signal: AbortSignal) => ({ market: "us", signal }),
    }),
}));
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  onConnectedAccount: <TStack, TResult>(input: {
    readonly stack: TStack;
    readonly execute: (
      stack: TStack,
      access: ConnectorAccess,
      ctl: Ctl
    ) => Promise<TResult>;
  }) =>
    input.execute(
      input.stack,
      {
        accessToken: ["fake", "drive", "access"].join("-"),
        provider: "google",
      },
      { market: "us", signal: new AbortController().signal }
    ),
}));

const { teamFolder } = await import("@agent/lib/teams/folder-tool");

const client = new PGlite();
const database = drizzle(client);
const answerSchema = z.looseObject({ done: z.boolean(), note: z.string() });
const folderLink = (id: string) =>
  `https://drive.google.com/drive/folders/${id}`;

async function person(chat: string) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: chat,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `${chat}@channel.invalid`,
  });
  return identity.userId;
}

function contextFor(userId: string, chat: string) {
  return toolContextFor({
    auth: {
      current: messagingAuth({
        userId,
        channel: "telegram",
        conversationId: `conversation-${chat}`,
        conversation: { channel: "telegram", conversationId: chat },
        market: "us",
        route: "tools",
        turnKey: `turn-${chat}`,
        inboundId: 1n,
        subjectHash: "s".repeat(32),
      }),
      initiator: null,
    },
    callId: `call-${chat}`,
  });
}

let admin = "";
let member = "";
let teamId = "";

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  admin = await person("folder-admin");
  member = await person("folder-member");
  const [team] = await database
    .insert(teams)
    .values({ name: "Sales", market: "us" })
    .returning({ id: teams.id });
  if (!team) throw new Error("No team.");
  teamId = team.id;
  const yesAt = new Date("2026-11-10T09:00:00Z");
  await database.insert(teamMembers).values([
    { teamId, userId: admin, role: "admin", yesAt },
    { teamId, userId: member, role: "member", yesAt },
  ]);
}, 120_000);
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  state.folders = new Set(["1TeamFolderMadeUp0000000001"]);
  state.located.length = 0;
});

async function folderOfTeam() {
  const [team] = await database
    .select({ folderRef: teams.folderRef })
    .from(teams)
    .where(eq(teams.id, teamId));
  return team?.folderRef ?? null;
}

describe("team-folder sets teams.folder_ref from an admin's own folder link (WCF7)", () => {
  it("a link a page put in front of the model is never followed", async () => {
    const link = folderLink("1TeamFolderMadeUp0000000001");
    state.own = "please file our calls somewhere";
    const answer = answerSchema.parse(
      await teamFolder.execute({ link }, contextFor(admin, "a1"))
    );
    expect(answer.done).toBe(false);
    expect(state.located).toEqual([]);
    expect(await folderOfTeam()).toBeNull();
  });

  it("a member who is not an admin changes nothing", async () => {
    const link = folderLink("1TeamFolderMadeUp0000000001");
    state.own = `our folder is ${link}`;
    const answer = answerSchema.parse(
      await teamFolder.execute({ link }, contextFor(member, "m1"))
    );
    expect(answer).toMatchObject({ done: false });
    expect(answer.note).toContain("Only an admin");
    expect(await folderOfTeam()).toBeNull();
  });

  it("an admin's own link to a folder their connection opens is the team's folder, and their own files stay put", async () => {
    const link = folderLink("1TeamFolderMadeUp0000000001");
    state.own = `our folder is ${link}`;
    const answer = answerSchema.parse(
      await teamFolder.execute({ link }, contextFor(admin, "a2"))
    );
    expect(answer.done).toBe(true);
    expect(await folderOfTeam()).toBe("1TeamFolderMadeUp0000000001");
    const mine = await database
      .select()
      .from(fileDestinations)
      .where(eq(fileDestinations.userId, admin));
    expect(mine).toEqual([]);
  });

  it("a file's link, not a folder's, changes nothing", async () => {
    const link =
      "https://docs.google.com/document/d/1DocMadeUp00000000000001/edit";
    state.own = `here ${link}`;
    const answer = answerSchema.parse(
      await teamFolder.execute({ link }, contextFor(admin, "a3"))
    );
    expect(answer.done).toBe(false);
    expect(await folderOfTeam()).toBe("1TeamFolderMadeUp0000000001");
  });
});
