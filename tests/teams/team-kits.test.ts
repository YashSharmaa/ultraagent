/**
 * Teams and shared brand kits end to end below the model (field round 2, B9; TMK1 to TMK12): real
 * SQL on PGlite with the tree's schema and the round's new tables, the real document port drawing
 * decks, Word files and PDFs, and the agent's own kit reader. Two made-up members: A starts a team
 * and teaches it the team's deck, B joins with their own yes, and B's deck carries the kit.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";
import { jsonObjectSchema } from "@core/control-plane/types";
import { documentSpecSchema } from "@core/ports/document";
import type { BrandLook, DocumentSpecInput } from "@core/ports/document";
import { readTheme } from "@core/teams/learn";
import * as schema from "@db/schema";
import { user } from "@db/schema/auth";
import * as teamSchema from "@db/schema/teams";
import {
  addTeamItem,
  createTeam,
  departAllTeams,
  departStore,
  departTeam,
  inviteNamed,
  inviteToTeam,
  joinTeam,
  kitSeenBy,
  setTeamFolder,
  setTeamKit,
  teamForFiling,
  teamItemsSeenBy,
  teamsOf,
} from "@db/services/teams";
import {
  fixtureDeck,
  fixtureLogo,
  fixtureScheme,
} from "@tests/helpers/brand-files";

const pglite = new PGlite();
const testDb = drizzle(pglite);

interface HoistedWiring {
  database?: unknown;
  teamsOn: boolean;
}
const state = vi.hoisted((): HoistedWiring => ({ teamsOn: true }));
vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@agent/lib/commerce/buyer", () => ({
  featureOn: (_market: string, feature: string) =>
    feature === "teamsConnector" && state.teamsOn,
}));

const { brandLookFor, kitFromFile } = await import("@agent/lib/teams/kits");

const port = createLocalDocumentsPort();
const ctl = { market: "us", signal: new AbortController().signal };
const limits = { maxTeamsPerPerson: 20 };
const now = Date.parse("2026-11-15T09:00:00Z");
const hour = 3_600_000;
let codeSeed = 10_000_000;
const nextCode = () => String((codeSeed += 7_919));

/** The migrations, then the tree's schema with the round's new tables beyond the last one. */
async function applySchema() {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  const journal = z
    .object({ entries: z.array(z.object({ idx: z.number() })) })
    .parse(
      JSON.parse(readFileSync("db/migrations/meta/_journal.json", "utf8"))
    );
  const last = journal.entries.at(-1);
  if (!last) throw new Error("There are no migrations.");
  const before = jsonObjectSchema.parse(
    JSON.parse(
      readFileSync(
        `db/migrations/meta/${String(last.idx).padStart(4, "0")}_snapshot.json`,
        "utf8"
      )
    )
  );
  const statements = await generateMigration(
    // SAFETY: drizzle-kit wrote this snapshot itself, and reads it back in the shape it wrote.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Its own file, unchanged.
    before as Parameters<typeof generateMigration>[0],
    generateDrizzleJson(
      { ...schema, ...teamSchema },
      z.string().parse(before.id)
    )
  );
  /* oxlint-disable eslint/no-await-in-loop -- Each statement in order, as a migration runs. */
  for (const statement of statements) await pglite.exec(statement);
  /* oxlint-enable eslint/no-await-in-loop */
}

async function deckFor(
  brand: BrandLook | undefined,
  title = "Quarterly pipeline"
) {
  const input: DocumentSpecInput = {
    format: "pptx",
    title,
    slides: [
      {
        title: "Pipeline grew in every region",
        bullets: ["North up a fifth", "South steady"],
      },
      { title: "Next steps", bullets: ["Close the three late-stage deals"] },
    ],
  };
  const made = await port.render(
    {
      spec: documentSpecSchema.parse(input),
      author: "Zephyr",
      createdAt: now,
      brand,
    },
    ctl
  );
  return unzipSync(made.bytes);
}

async function fileFor(format: "docx" | "pdf", brand: BrandLook | undefined) {
  const made = await port.render(
    {
      spec: documentSpecSchema.parse({
        format,
        title: "Account plan",
        blocks: [
          { type: "paragraph", text: "Three accounts to close this quarter." },
        ],
      }),
      author: "Zephyr",
      createdAt: now,
      brand,
    },
    ctl
  );
  return made.bytes;
}

/** A team with A as its admin and the kit taught from the team's own deck. */
async function teamWithKit(admin: string, name: string) {
  const made = await createTeam(testDb, {
    userId: admin,
    name,
    market: "us",
    now,
    ...limits,
  });
  if (!made.ok) throw new Error(made.why);
  const learned = await kitFromFile({
    document: port,
    ctl,
    file: {
      format: "pptx",
      name: "team-deck.pptx",
      bytes: fixtureDeck(),
      ref: "00112233aabbccdd",
    },
    name,
    forbidden: ["synergy"],
  });
  if (!learned.ok) throw new Error(learned.why);
  const set = await setTeamKit(testDb, {
    teamId: made.teamId,
    userId: admin,
    kit: learned.kit,
    logo: learned.logo,
    baseTheme: learned.baseTheme,
    now,
  });
  expect(set).toEqual({ ok: true });
  return made.teamId;
}

async function invite(teamId: string, by: string) {
  const code = nextCode();
  const made = await inviteToTeam(testDb, {
    teamId,
    userId: by,
    code,
    role: "member",
    now,
    hours: 72,
    maxMembers: 50,
  });
  expect(made.ok).toBe(true);
  return code;
}

beforeAll(async () => {
  state.database = testDb;
  await applySchema();
  await testDb.insert(user).values(
    ["a", "b", "c", "d", "e", "f"].map((id) => ({
      id: `user-${id}`,
      name: `Member ${id.toUpperCase()}`,
      email: `${id}@example.invalid`,
    }))
  );
}, 120_000);

afterAll(async () => {
  await pglite.close();
});

describe("two members, one kit", () => {
  it("draws member B's deck with theme1.xml equal to the team kit and the logo present", async () => {
    const teamId = await teamWithKit("user-a", "Field Sales");
    const code = await invite(teamId, "user-a");
    expect(
      await joinTeam(testDb, { code, userId: "user-b", now, ...limits })
    ).toMatchObject({
      ok: true,
      teamId,
      role: "member",
    });
    const seen = await kitSeenBy(testDb, "user-b", teamId);
    const kit = seen.kit?.kit;
    expect(kit).toBeDefined();
    const lookA = await brandLookFor({
      userId: "user-a",
      market: "us",
      teamId,
    });
    const lookB = await brandLookFor({
      userId: "user-b",
      market: "us",
      teamId,
    });
    expect(lookB).toBeDefined();
    const partsA = await deckFor(lookA);
    const partsB = await deckFor(lookB, "B's own deck");
    const themeB = strFromU8(
      partsB["ppt/theme/theme1.xml"] ?? new Uint8Array()
    );
    const read = readTheme(themeB);
    // Every one of the twelve slots, and both fonts, equal the kit.
    expect(read.colors).toEqual(kit?.colors);
    expect(read.colors).toEqual(fixtureScheme);
    expect(read.fonts).toEqual(kit?.fonts);
    // The team's own theme part is the base: its format scheme is in B's deck.
    expect(themeB).toContain('<a:fmtScheme name="Office">');
    // And A's deck has the very same theme part.
    expect(strFromU8(partsA["ppt/theme/theme1.xml"] ?? new Uint8Array())).toBe(
      themeB
    );
    // The logo's own bytes are in the deck and placed by its layouts.
    const media = Object.entries(partsB).filter(([name]) =>
      name.startsWith("ppt/media/")
    );
    expect(
      media.some(([, bytes]) =>
        Buffer.from(bytes).equals(Buffer.from(fixtureLogo))
      )
    ).toBe(true);
    // Every slide's layout places it: the logo is on every slide.
    const text = (name: string) => strFromU8(partsB[name] ?? new Uint8Array());
    const slides = Object.keys(partsB).filter((name) =>
      /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/u.test(name)
    );
    expect(slides.length).toBe(3);
    for (const slide of slides) {
      const layout = /Target="\.\.\/slideLayouts\/(slideLayout\d+\.xml)"/u.exec(
        text(slide)
      )?.[1];
      expect(layout).toBeDefined();
      expect(text(`ppt/slideLayouts/_rels/${layout ?? ""}.rels`)).toMatch(
        /relationships\/image" Target="\.\.\/media\//u
      );
    }
  });

  it("puts the kit's fonts and logo in B's Word file and PDF too", async () => {
    const [team] = await teamsOf(testDb, "user-b");
    const look = await brandLookFor({
      userId: "user-b",
      market: "us",
      teamId: team?.id,
    });
    const docx = unzipSync(await fileFor("docx", look));
    const styles = strFromU8(docx["word/styles.xml"] ?? new Uint8Array());
    expect(styles).toContain('w:ascii="Lato"');
    expect(styles).toContain('w:ascii="Playfair Display"');
    const headers = Object.keys(docx).filter((name) =>
      /^word\/header\d*\.xml$/u.test(name)
    );
    expect(headers.length).toBeGreaterThan(0);
    const media = Object.entries(docx).filter(([name]) =>
      name.startsWith("word/media/")
    );
    expect(
      media.some(([, bytes]) =>
        Buffer.from(bytes).equals(Buffer.from(fixtureLogo))
      )
    ).toBe(true);
    const pdf = Buffer.from(await fileFor("pdf", look)).toString("latin1");
    expect(pdf).toMatch(/\/Subtype \/Image/u);
    // Without a kit, nothing of it.
    const plain = Buffer.from(await fileFor("pdf", undefined)).toString(
      "latin1"
    );
    expect(plain).not.toMatch(/\/Subtype \/Image/u);
  });

  it("draws nothing of a kit where the market has teams off", async () => {
    const [team] = await teamsOf(testDb, "user-b");
    state.teamsOn = false;
    try {
      expect(
        await brandLookFor({ userId: "user-b", market: "us", teamId: team?.id })
      ).toBeUndefined();
    } finally {
      state.teamsOn = true;
    }
  });
});

describe("nothing before their own yes", () => {
  it("shows an invited person nothing of the team but its name, until they join", async () => {
    const teamId = await teamWithKit("user-a", "Partner Desk");
    await addTeamItem(testDb, {
      teamId,
      userId: "user-a",
      kind: "file",
      ref: "drive-file-1",
      title: "Partner call notes",
      store: "google",
    });
    const code = await invite(teamId, "user-a");
    // Invited, not joined: no kit, no items, no team in their list, no look on their files.
    expect((await kitSeenBy(testDb, "user-c", teamId)).kit).toBeUndefined();
    expect(await teamItemsSeenBy(testDb, "user-c", teamId)).toEqual([]);
    expect(await teamsOf(testDb, "user-c")).toEqual([]);
    expect(
      await brandLookFor({ userId: "user-c", market: "us", teamId })
    ).toBeUndefined();
    expect(
      await brandLookFor({ userId: "user-c", market: "us" })
    ).toBeUndefined();
    const named = await inviteNamed(testDb, code, now);
    expect(Object.keys(named ?? {}).toSorted()).toEqual([
      "expiresAt",
      "members",
      "name",
      "open",
      "teamId",
    ]);
    expect(named).toMatchObject({ name: "Partner Desk", open: true });
    // An item added for them by someone else does not go in: only a member adds.
    expect(
      await addTeamItem(testDb, {
        teamId,
        userId: "user-c",
        kind: "file",
        ref: "x",
        title: "x",
      })
    ).toEqual({ ok: false, why: "not_member" });
    // Their yes, and then they see it.
    expect(
      (await joinTeam(testDb, { code, userId: "user-c", now, ...limits })).ok
    ).toBe(true);
    expect((await kitSeenBy(testDb, "user-c", teamId)).kit?.teamName).toBe(
      "Partner Desk"
    );
    expect(
      (await teamItemsSeenBy(testDb, "user-c", teamId))
        .map((item) => `${item.kind}: ${item.title}`)
        .toSorted()
    ).toEqual(["file: Partner call notes", "template: team-deck.pptx"]);
  });

  it("gives call filing the team's folder and members for a member only", async () => {
    const teamId = await teamWithKit("user-a", "Filing Desk");
    expect(
      await setTeamFolder(testDb, { teamId, userId: "user-f", folderRef: "x" })
    ).toEqual({
      ok: false,
      why: "not_member",
    });
    expect(
      await setTeamFolder(testDb, {
        teamId,
        userId: "user-a",
        folderRef: "folder-1",
        trackerRef: "sheet-1",
      })
    ).toEqual({ ok: true });
    expect(await teamForFiling(testDb, teamId, "user-f")).toBeUndefined();
    expect(await teamForFiling(testDb, teamId, "user-a")).toMatchObject({
      teamId,
      folderId: "folder-1",
      trackerFileId: "sheet-1",
      members: [{ userId: "user-a", role: "admin" }],
    });
  });

  it("spends a code once: a second person, or a second tap, does not join on it", async () => {
    const teamId = await teamWithKit("user-a", "Code Once");
    const code = await invite(teamId, "user-a");
    const [first, second] = await Promise.all([
      joinTeam(testDb, { code, userId: "user-d", now, ...limits }),
      joinTeam(testDb, { code, userId: "user-e", now, ...limits }),
    ]);
    expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1);
    expect(
      await joinTeam(testDb, { code, userId: "user-f", now, ...limits })
    ).toEqual({
      ok: false,
      why: "wrong_code",
    });
  });

  it("refuses an expired code and an invite from someone who is not an admin", async () => {
    const teamId = await teamWithKit("user-a", "Expiring");
    const code = await invite(teamId, "user-a");
    expect(
      await joinTeam(testDb, {
        code,
        userId: "user-f",
        now: now + 73 * hour,
        ...limits,
      })
    ).toEqual({
      ok: false,
      why: "expired",
    });
    expect(
      await inviteToTeam(testDb, {
        teamId,
        userId: "user-f",
        code: nextCode(),
        role: "member",
        now,
        hours: 72,
        maxMembers: 50,
      })
    ).toEqual({ ok: false, why: "not_member" });
  });
});

describe("leaving, disconnecting and forgetting", () => {
  async function memberWithItem(teamId: string, userId: string, title: string) {
    const code = await invite(teamId, "user-a");
    expect((await joinTeam(testDb, { code, userId, now, ...limits })).ok).toBe(
      true
    );
    const added = await addTeamItem(testDb, {
      teamId,
      userId,
      kind: "call-digest",
      ref: `doc-${userId}-${title}`,
      title,
      store: "google",
    });
    expect(added.ok).toBe(true);
  }

  const titlesSeenBy = async (userId: string, teamId: string) =>
    (await teamItemsSeenBy(testDb, userId, teamId))
      .map((item) => item.title)
      .toSorted();

  it("leave removes the member's items and their access in the same call", async () => {
    const teamId = await teamWithKit("user-a", "Leavers");
    await memberWithItem(teamId, "user-d", "Call with a prospect");
    expect(await titlesSeenBy("user-a", teamId)).toContain(
      "Call with a prospect"
    );
    const out = await departTeam(testDb, {
      teamId,
      userId: "user-d",
      reason: "left",
    });
    expect(out).toMatchObject({
      ok: true,
      items: 1,
      kitGone: false,
      teamEnded: false,
    });
    expect(await titlesSeenBy("user-a", teamId)).not.toContain(
      "Call with a prospect"
    );
    expect(await teamItemsSeenBy(testDb, "user-d", teamId)).toEqual([]);
    expect((await kitSeenBy(testDb, "user-d", teamId)).kit).toBeUndefined();
    expect(
      await brandLookFor({ userId: "user-d", market: "us", teamId })
    ).toBeUndefined();
    // The admin's kit is still there for the admin.
    expect((await kitSeenBy(testDb, "user-a", teamId)).kit).toBeDefined();
  });

  it("disconnect takes them out of every team, with what they added", async () => {
    const one = await teamWithKit("user-a", "Disconnect One");
    const two = await teamWithKit("user-a", "Disconnect Two");
    await memberWithItem(one, "user-e", "Renewal call");
    await memberWithItem(two, "user-e", "Kickoff call");
    const out = await departAllTeams(testDb, "user-e", "disconnected");
    expect(out.items).toBe(2);
    expect(await teamsOf(testDb, "user-e")).toEqual([]);
    expect(await titlesSeenBy("user-a", one)).not.toContain("Renewal call");
    expect(await titlesSeenBy("user-a", two)).not.toContain("Kickoff call");
  });

  it("disconnecting a store takes their items in it out of the team", async () => {
    const teamId = await teamWithKit("user-a", "Store Out");
    await memberWithItem(teamId, "user-f", "Pricing call");
    expect(await departStore(testDb, "user-f", "google")).toBe(1);
    expect(await titlesSeenBy("user-a", teamId)).not.toContain("Pricing call");
    // They are still in the team: only what lived in that store went.
    expect(
      (await teamsOf(testDb, "user-f")).some((team) => team.id === teamId)
    ).toBe(true);
    await departTeam(testDb, { teamId, userId: "user-f", reason: "left" });
  });

  it("forget takes them out of every team, and a kit left with no admin goes", async () => {
    const teamId = await teamWithKit("user-d", "Orphaned Kit");
    const code = await inviteToTeamAs("user-d", teamId);
    expect(
      (await joinTeam(testDb, { code, userId: "user-e", now, ...limits })).ok
    ).toBe(true);
    expect((await kitSeenBy(testDb, "user-e", teamId)).kit).toBeDefined();
    const before = (await teamsOf(testDb, "user-d")).length;
    const out = await departAllTeams(testDb, "user-d", "forgotten");
    expect(out.teams).toBe(before);
    expect(await teamsOf(testDb, "user-d")).toEqual([]);
    // The only admin is gone: the kit went with them, the team stays for the member left in it.
    expect((await kitSeenBy(testDb, "user-e", teamId)).kit).toBeUndefined();
    expect(
      await brandLookFor({ userId: "user-e", market: "us", teamId })
    ).toBeUndefined();
    expect(
      (await teamsOf(testDb, "user-e")).map((team) => team.name)
    ).toContain("Orphaned Kit");
    // The template's reference went with the kit.
    expect(
      (await teamItemsSeenBy(testDb, "user-e", teamId)).filter(
        (item) => item.kind === "template"
      )
    ).toEqual([]);
    // The last one out ends the team.
    expect(
      await departTeam(testDb, { teamId, userId: "user-e", reason: "left" })
    ).toMatchObject({
      ok: true,
      teamEnded: true,
    });
  });

  async function inviteToTeamAs(admin: string, teamId: string) {
    const code = nextCode();
    const made = await inviteToTeam(testDb, {
      teamId,
      userId: admin,
      code,
      role: "member",
      now,
      hours: 72,
      maxMembers: 50,
    });
    expect(made.ok).toBe(true);
    return code;
  }
});
