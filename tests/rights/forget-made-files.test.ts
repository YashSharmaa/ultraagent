/**
 * "Forget X" reaches everything made for them before they asked (decision PR12), on real SQL
 * (PGlite), the real `forgetWhatTheyAsked`, the real blob store on a folder and the real document
 * port that made and reads back their files. A page about it stops opening at once with its card
 * and nothing of it is kept; one that says it in passing is drawn again without it under its own
 * link and its own hour; a file whose words say it and a picture titled with it stop opening; a
 * file that cannot be read to check is kept and named as not finished (SAF5); a legal hold keeps
 * each as it was and stops only its links; someone else's page and a copy of their memory page are not this. Each made thing is kept
 * as it is once it has been sent: its send noted and settled with the message it went as, by the
 * real services the senders call (FGT13), so "no longer opens" is said of it once that message is
 * taken back. Stood in: only the composition, which hands out those two ports and a channel that
 * takes a message back. Made-up person, trip and files.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { localFsDefinition } from "@adapters/blob/local-fs/definition";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";
import controlPlane from "@config/control-plane";
import { storedPageMediaType, storedPageSchema } from "@core/pages/model";
import type { StoredPage } from "@core/pages/model";
import type { BlobPort, BlobPutOptions } from "@core/ports/blob";
import type { ChannelPort } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { documentSpecSchema } from "@core/ports/document";
import type { DocumentPort } from "@core/ports/document";
import { auditLegalHolds } from "@db/schema/audit";
import type * as Automations from "@db/services/automations";
import type * as Forgetting from "@db/services/forgetting";
import type * as Snapshot from "@agent/lib/compute/snapshot";
import type * as MemorySnapshot from "@agent/lib/memory/snapshot";
import type * as Money from "@db/services/money";
import { madeFiles } from "@db/schema/files";
import type { MadePageFacts } from "@db/schema/files";
import {
  beginMadeFileSend,
  createMadeFile,
  madeFilesOfConversations,
  readMadeFileByToken,
  renewMadeFileLink,
  settleMadeFileSend,
} from "@db/services/files";
import {
  livePageBlobOf,
  livePagesOf,
  pageTitledExactly,
  readSharedPage,
  shareMadePageById,
} from "@db/services/pages";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { ensureScope } from "@db/services/scope";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { subjectHash } from "@shared/identity/subject-hash";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { samplePage, tinyPng } from "@tests/fixtures/pages/sample";
import { freshDatabase } from "./fixtures";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  blob?: BlobPort;
  document?: DocumentPort;
  failPut: boolean;
  /** Every key the code under test wrote, so a page left alone can be seen to be. */
  puts: string[];
  /** Every message the forget asked the channel to take back, by its id. */
  unsent: string[];
}
const state = vi.hoisted((): Hoisted => ({
  failPut: false,
  puts: [],
  unsent: [],
}));
/** A store that throws, to see the receipt name it (findings 45 and 46). */
const broken = vi.hoisted(() => ({
  automations: false,
  messages: false,
  workspace: false,
  /** Their memory page's copies could not be drawn again (finding 45). */
  memoryCopies: false,
  /** The investor desk would not answer (finding 45's desks). */
  desks: false,
}));
vi.mock("@agent/lib/memory/snapshot", async (importOriginal) => {
  const real = await importOriginal<typeof MemorySnapshot>();
  return {
    ...real,
    refreshMemoryCopies: (
      ...args: Parameters<typeof real.refreshMemoryCopies>
    ) =>
      broken.memoryCopies
        ? Promise.reject(new Error("The memory page could not be drawn."))
        : real.refreshMemoryCopies(...args),
  };
});
vi.mock("@db/services/money", async (importOriginal) => {
  const real = await importOriginal<typeof Money>();
  return {
    ...real,
    forgetInMoneyDesk: (...args: Parameters<typeof real.forgetInMoneyDesk>) =>
      broken.desks
        ? Promise.reject(new Error("The money desk is down."))
        : real.forgetInMoneyDesk(...args),
  };
});

vi.mock("@db/services/automations", async (importOriginal) => {
  const real = await importOriginal<typeof Automations>();
  return {
    ...real,
    forgetInAutomations: (
      ...args: Parameters<typeof real.forgetInAutomations>
    ) =>
      broken.automations
        ? Promise.reject(new Error("The automations store is down."))
        : real.forgetInAutomations(...args),
  };
});
// A code project whose machine would not end (finding 39); otherwise the real reach.
vi.mock("@agent/lib/compute/snapshot", async (importOriginal) => {
  const real = await importOriginal<typeof Snapshot>();
  return {
    ...real,
    forgetWorkspacesAbout: (
      ...args: Parameters<typeof real.forgetWorkspacesAbout>
    ) =>
      broken.workspace
        ? Promise.resolve({
            machines: 0,
            files: 0,
            projects: 1,
            incomplete: ["workspace_machine"],
          })
        : real.forgetWorkspacesAbout(...args),
  };
});
vi.mock("@db/services/forgetting", async (importOriginal) => {
  const real = await importOriginal<typeof Forgetting>();
  return {
    ...real,
    forgetMessagesSince: (
      ...args: Parameters<typeof real.forgetMessagesSince>
    ) =>
      broken.messages
        ? Promise.reject(new Error("The messages store is down."))
        : real.forgetMessagesSince(...args),
  };
});

function blob() {
  if (!state.blob) throw new Error("The store is not up yet.");
  return state.blob;
}

vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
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
      blob: {
        put: (
          key: string,
          bytes: Uint8Array,
          options: BlobPutOptions,
          ctl: Ctl
        ) => {
          if (state.failPut) {
            return Promise.reject(new Error("The store is down."));
          }
          state.puts.push(key);
          return blob().put(key, bytes, options, ctl);
        },
        get: (key: string, ctl: Ctl) => blob().get(key, ctl),
        delete: (key: string, ctl: Ctl) => blob().delete(key, ctl),
      },
      document: state.document,
      // The chat a made thing went to: every message of ours there can be taken back.
      channel: {
        unsendMany: (
          ...[, ids]: Parameters<NonNullable<ChannelPort["unsendMany"]>>
        ) => {
          state.unsent.push(...ids);
          return Promise.resolve({ unsent: ids.length, kept: 0, taken: ids });
        },
      },
    }),
  },
}));

const { forgetWhatTheyAsked } = await import("@agent/lib/memory/forget");
const { memoryBackendFor } = await import("@agent/lib/memory-backend");

// The tree's own migrations, and not drizzle-kit's schema diff: its API puts an enumerable
// `Array.prototype.random` in the process, and the PDF reader refuses to load beside one.
const { client, database, migrated } = freshDatabase();
const folder = mkdtempSync(join(tmpdir(), "forget-made-"));
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const dayMs = 86_400_000;
const encoder = new TextEncoder();
const pictureBytes = Uint8Array.from(
  Buffer.from(tinyPng.slice(tinyPng.indexOf(",") + 1), "base64")
);

interface Person {
  readonly userId: string;
  readonly conversationId: string;
}
let me: Person = { userId: "", conversationId: "" };
let them: Person = { userId: "", conversationId: "" };
let workspaceId = "";

async function seedPerson(chat: number): Promise<Person> {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: String(chat),
    market: "us",
    method: "channel_sender",
    syntheticEmail: `person-${String(chat)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: String(chat),
    userId: identity.userId,
    market: "us",
  });
  return { userId: identity.userId, conversationId };
}

beforeAll(async () => {
  await migrated();
  state.database = database;
  state.blob = localFsDefinition.create({
    env: { BLOB_LOCAL_DIR: join(folder, "store") },
    fetch: () => Promise.reject(new Error("A folder needs no network.")),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
  state.document = createLocalDocumentsPort();
  me = await seedPerson(7601);
  them = await seedPerson(7602);
  const scope = accessScopeForUser(`better-auth:${me.userId}`);
  workspaceId = scope.workspaceId;
  await ensureScope(scope);
});
afterAll(async () => {
  await client.close();
  rmSync(folder, { recursive: true, force: true });
});
beforeEach(async () => {
  state.failPut = false;
  state.puts.length = 0;
  broken.automations = false;
  broken.messages = false;
  broken.workspace = false;
  broken.memoryCopies = false;
  broken.desks = false;
  state.unsent.length = 0;
  await database.delete(madeFiles);
  await database.delete(auditLegalHolds);
});

/**
 * A made file kept as `keepMadeFile` keeps one: its bytes in the store, its row and its link; and
 * sent as the senders send one (FGT13): the send noted on it first, then the message it went as,
 * by the id the channel gave, and the send settled.
 */
async function keep(input: {
  readonly kind: "page" | "document" | "image";
  readonly format: string;
  readonly title: string;
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
  readonly page?: MadePageFacts | undefined;
  readonly owner?: Person | undefined;
}) {
  const owner = input.owner ?? me;
  const id = randomUUID();
  const blobKey = `made/forget/${id.replaceAll("-", "")}`;
  await blob().put(blobKey, input.bytes, { mediaType: input.mediaType }, ctl);
  const { row, token } = await createMadeFile(database, {
    id,
    conversationId: owner.conversationId,
    userId: owner.userId,
    market: "us",
    kind: input.kind,
    format: input.format,
    title: input.title,
    name: input.name,
    mediaType: input.mediaType,
    bytes: input.bytes.byteLength,
    blobKey,
    page: input.page,
    expiresAt: new Date(Date.now() + 7 * dayMs),
    linkUntil: new Date(Date.now() + 7 * dayMs),
  });
  const send = {
    madeFileIds: [id],
    conversationId: owner.conversationId,
    key: `turn-${id}:make:call-1`,
  };
  await beginMadeFileSend(database, send);
  const message = `sent-${id.slice(0, 8)}`;
  await settleMadeFileSend(database, send, [{ kind: "message", ref: message }]);
  return { row, token: token ?? "", message };
}

/** A page with its card kept beside it, as a page is once it has been sent (PR1). */
async function keepPage(page: StoredPage, owner?: Person) {
  const kept = await keep({
    kind: "page",
    format: "page",
    title: page.title,
    name: "page.json",
    mediaType: storedPageMediaType,
    bytes: encoder.encode(JSON.stringify(page)),
    page: {
      madeFor: page.madeFor,
      checkedAt: page.checkedAt,
      sources: page.sources,
    },
    owner,
  });
  const cardKey = `${kept.row.blobKey}-card`;
  await blob().put(cardKey, pictureBytes, { mediaType: "image/png" }, ctl);
  await createMadeFile(database, {
    id: randomUUID(),
    conversationId: kept.row.conversationId,
    userId: kept.row.userId,
    market: "us",
    kind: "image",
    format: "png",
    title: page.title,
    name: "page-card.png",
    mediaType: "image/png",
    bytes: pictureBytes.byteLength,
    blobKey: cardKey,
    expiresAt: kept.row.expiresAt,
  });
  return { ...kept, cardKey };
}

/** A PDF the real document port made, as `make_document` keeps one. */
async function keepFile(title: string, text: string) {
  const made = await createLocalDocumentsPort().render(
    {
      spec: documentSpecSchema.parse({
        format: "pdf",
        title,
        blocks: [{ type: "paragraph", text }],
      }),
      author: "Testbot",
      createdAt: Date.now(),
    },
    ctl
  );
  return keep({
    kind: "document",
    format: "pdf",
    title,
    name: made.name,
    mediaType: made.mediaType,
    bytes: made.bytes,
  });
}

/** The sample page, which also says it in passing: a section, a card with its photo, a source. */
function inPassing(): StoredPage {
  const page = samplePage();
  return {
    ...page,
    sections: [
      ...page.sections,
      {
        heading: "After the Goa trip",
        blocks: [
          { type: "text", text: "Ride it on the goa coast road in December." },
          {
            type: "cards",
            cards: [
              {
                title: "Coast road tours",
                why: "The best ride on the Goa trip.",
                picture: { uri: tinyPng, from: "tours.example" },
                facts: { link: "https://tours.example/coast", store: "Tours" },
              },
            ],
          },
        ],
      },
    ],
    sources: [
      ...page.sources,
      { title: "Goa coast road", url: "https://roads.example/coast" },
    ],
  };
}

async function rowOf(id: string) {
  const [row] = await database
    .select()
    .from(madeFiles)
    .where(eq(madeFiles.id, id));
  return row;
}

async function cardRowOf(cardKey: string) {
  const [row] = await database
    .select()
    .from(madeFiles)
    .where(eq(madeFiles.blobKey, cardKey));
  return row;
}

async function opens(token: string) {
  return (await readMadeFileByToken(database, token, new Date())) !== undefined;
}

/** Its words, without its pictures' bytes, whose base64 can spell anything. */
function wordsOf(value: StoredPage | MadePageFacts | null | undefined) {
  return JSON.stringify(value).replaceAll(/data:image\/[^"]+/gu, "");
}

function pageIn(bytes: Uint8Array | undefined) {
  return storedPageSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
}

const ended = (at: Date | null | undefined) =>
  (at?.getTime() ?? Number.POSITIVE_INFINITY) <= Date.now();

function forget() {
  return forgetWhatTheyAsked({
    key: "memory-doc-key-forget-made",
    auth: {
      current: messagingAuth({
        userId: me.userId,
        channel: "telegram",
        conversationId: me.conversationId,
        conversation: { channel: "telegram", conversationId: "7601" },
        market: "us",
        route: "tools",
        turnKey: `turn-${randomUUID()}`,
        inboundId: 1n,
        subjectHash: "a".repeat(32),
      }),
      initiator: null,
    },
    backend: memoryBackendFor(workspaceId),
    workspaceId,
    about: ["Goa trip", "Goa"],
    indexes: [],
    leaning: [],
    signal: AbortSignal.timeout(30_000),
  });
}

describe("forgetting reaches what was made for them before they asked (PR12)", () => {
  it("a page about it stops opening at once, its card with it, and nothing of it is kept", async () => {
    const about = await keepPage({
      ...samplePage(),
      title: "Goa trip options",
    });
    const done = await forget();
    const row = await rowOf(about.row.id);
    expect(await opens(about.token)).toBe(false);
    expect(ended(row?.expiresAt)).toBe(true);
    expect(row?.shareTokenHash ?? null).toBeNull();
    expect(row?.title).toBe("[forgotten] options");
    expect(await blob().get(about.row.blobKey, ctl)).toBeUndefined();
    expect(await blob().get(about.cardKey, ctl)).toBeUndefined();
    const card = await cardRowOf(about.cardKey);
    expect(card?.title).toBe("[forgotten] options");
    expect(ended(card?.expiresAt)).toBe(true);
    // What an export lists of what was made for them holds none of it either.
    expect(
      JSON.stringify(
        await madeFilesOfConversations(database, [me.conversationId])
      ).toLowerCase()
    ).not.toContain("goa");
    // Named back by what it is called now, its card going with it unnamed, once the message it went
    // as is taken back (FGT13).
    expect(state.unsent).toEqual([about.message]);
    expect(done.ended).toEqual(["page: [forgotten] options"]);
    expect(done.redrawn).toEqual([]);
    expect(done.next).toContain("in ended no longer opens");
  });

  it("a page that says it in passing is drawn again without it, under its own link and hour", async () => {
    const passing = await keepPage(inPassing());
    const untouched = await keepPage(samplePage());
    const before = await rowOf(passing.row.id);
    const done = await forget();
    const row = await rowOf(passing.row.id);
    expect(await opens(passing.token)).toBe(true);
    expect(row?.expiresAt.getTime()).toBe(before?.expiresAt.getTime());
    expect(row?.linkExpiresAt?.getTime()).toBe(
      before?.linkExpiresAt?.getTime()
    );
    const page = pageIn(await blob().get(passing.row.blobKey, ctl));
    expect(wordsOf(page).toLowerCase()).not.toContain("goa");
    expect(page.until).toBe(inPassing().until);
    expect(wordsOf(page)).toContain("Volta City");
    expect(wordsOf(row?.page).toLowerCase()).not.toContain("goa");
    // Its card goes, so the next one is drawn from what it says now.
    expect(await blob().get(passing.cardKey, ctl)).toBeUndefined();
    expect(done.redrawn).toEqual([`page: ${samplePage().title}`]);
    expect(done.ended).toEqual([]);
    // Its pictures showed the words it had, so the message it went as comes off the chat (FGT8);
    // the other page's stays.
    expect(state.unsent).toEqual([passing.message]);
    // A page that never said it is left exactly as it was, card and all.
    expect(state.puts).toEqual([passing.row.blobKey]);
    expect(await blob().get(untouched.cardKey, ctl)).toBeDefined();
    expect(await opens(untouched.token)).toBe(true);
  });

  it("a page that cannot be drawn again stops opening there and then", async () => {
    const passing = await keepPage(inPassing());
    state.failPut = true;
    const done = await forget();
    expect(await opens(passing.token)).toBe(false);
    expect(await blob().get(passing.row.blobKey, ctl)).toBeUndefined();
    expect(done.ended).toEqual([`page: ${samplePage().title}`]);
  });

  // SAF5 (G5 of the outside review of 3 December): a file that could not be read to check was
  // ended as if it said it. An unread file is kept, and the receipt says the forget did not finish.
  it("a file whose words say it stops opening, a file that cannot be read to check is kept and named as not finished, and one that says nothing of it is left alone", async () => {
    const packing = await keepFile(
      "Packing list",
      "Sunscreen and a hat for the Goa trip."
    );
    const invoice = await keepFile(
      "Invoice",
      "Two e-bike services, 249 dollars."
    );
    const unreadable = await keep({
      kind: "document",
      format: "pdf",
      title: "Receipt",
      name: "receipt.pdf",
      mediaType: "application/pdf",
      bytes: encoder.encode("not a file anything can read"),
    });
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const done = await forget();
    // Only the one that cannot be read failed its check: the packing list was read and says it.
    expect(
      said.mock.calls.filter(([line]) =>
        String(line).includes("forgotten file checked")
      )
    ).toHaveLength(1);
    said.mockRestore();
    expect(await opens(packing.token)).toBe(false);
    expect(await blob().get(packing.row.blobKey, ctl)).toBeUndefined();
    expect(await opens(unreadable.token)).toBe(true);
    expect(await blob().get(unreadable.row.blobKey, ctl)).toBeDefined();
    expect(await opens(invoice.token)).toBe(true);
    expect(await blob().get(invoice.row.blobKey, ctl)).toBeDefined();
    expect(done.ended).toEqual(["file: Packing list"]);
    expect(done.receipt.incomplete).toContain("made_files");
  });

  it("in a stretch they forget with a topic, a file that cannot be read to check is kept and named as not finished (SAF5)", async () => {
    const unreadable = await keep({
      kind: "document",
      format: "pdf",
      title: "Receipt",
      name: "receipt.pdf",
      mediaType: "application/pdf",
      bytes: encoder.encode("not a file anything can read"),
    });
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const done = await forgetWhatTheyAsked({
      key: "memory-doc-key-forget-made",
      auth: {
        current: messagingAuth({
          userId: me.userId,
          channel: "telegram",
          conversationId: me.conversationId,
          conversation: { channel: "telegram", conversationId: "7601" },
          market: "us",
          route: "tools",
          turnKey: `turn-${randomUUID()}`,
          inboundId: 1n,
          subjectHash: "a".repeat(32),
        }),
        initiator: null,
      },
      backend: memoryBackendFor(workspaceId),
      workspaceId,
      about: ["Goa"],
      indexes: [],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
      scope: {
        kind: "since",
        from: new Date(Date.now() - 3_600_000),
        fromOnTheirClock: "an hour ago",
      },
    });
    said.mockRestore();
    expect(await opens(unreadable.token)).toBe(true);
    expect(await blob().get(unreadable.row.blobKey, ctl)).toBeDefined();
    expect(done.receipt.incomplete).toContain("made_files");
  });

  it("a picture titled with it stops opening, and another picture is left alone", async () => {
    const picture = (title: string) =>
      keep({
        kind: "image",
        format: "png",
        title,
        name: "picture.png",
        mediaType: "image/png",
        bytes: pictureBytes,
      });
    const beach = await picture("Baga beach on the Goa trip");
    const bike = await picture("The Volta City in grey");
    const done = await forget();
    expect(await opens(beach.token)).toBe(false);
    expect(await blob().get(beach.row.blobKey, ctl)).toBeUndefined();
    expect(await opens(bike.token)).toBe(true);
    expect(done.ended).toEqual(["picture: Baga beach on the [forgotten]"]);
  });

  it("under a legal hold nothing made is rewritten or deleted before its time, and only its links stop", async () => {
    await database.insert(auditLegalHolds).values({ reasonCode: "litigation" });
    const about = await keepPage({
      ...samplePage(),
      title: "Goa trip options",
    });
    const passing = await keepPage(inPassing());
    /** What it says, until when, and whether its card is still kept: all as they were. */
    const keptAsItWas = async (kept: typeof about) => {
      const row = await rowOf(kept.row.id);
      return {
        title: row?.title,
        expiresAt: row?.expiresAt.getTime(),
        card: (await blob().get(kept.cardKey, ctl)) !== undefined,
      };
    };
    const before = await Promise.all([
      keptAsItWas(about),
      keptAsItWas(passing),
    ]);
    const done = await forget();
    expect(
      await Promise.all([keptAsItWas(about), keptAsItWas(passing)])
    ).toEqual(before);
    // Only its links stop.
    expect(
      await Promise.all([opens(about.token), opens(passing.token)])
    ).toEqual([false, false]);
    expect(state.puts).toEqual([]);
    expect(
      pageIn(await blob().get(passing.row.blobKey, ctl)).sections.at(-1)
        ?.heading
    ).toBe("After the Goa trip");
    // A hold keeps every copy where it went, as it keeps the record (FGT8): no message of either is
    // taken back, neither is said to be gone, and the hold's own line says what stays.
    expect(state.unsent).toEqual([]);
    expect(done.ended).toEqual([]);
    expect(done.sentBefore).toEqual([]);
    expect(done.next).not.toContain("in ended no longer opens");
    expect(done.next).toContain(controlPlane.copy.rights.forgetOnHold);
    // Kept for the hold, and forgotten for everything else: it is not one of their pages any
    // more, so share_page neither lists it nor shares it again, and no new link opens it (XA9).
    const now = new Date();
    expect(await livePagesOf(database, me.conversationId, now)).toEqual([]);
    expect(
      await shareMadePageById(
        database,
        { id: about.row.id, conversationId: me.conversationId },
        now
      )
    ).toBeUndefined();
    expect(
      await livePageBlobOf(
        database,
        { id: passing.row.id, conversationId: me.conversationId },
        now
      )
    ).toBeUndefined();
    const renewed = await renewMadeFileLink(
      database,
      about.row.id,
      new Date(now.getTime() + 3_600_000)
    );
    expect(await readMadeFileByToken(database, renewed, now)).toBeUndefined();
  });

  it("a hold on another chat linked to them holds it too, whichever chat they asked from (finding 62)", async () => {
    const linked = `linked-${randomUUID()}`;
    await client.query(
      `INSERT INTO channel_identities (channel, external_id, user_id, market, method)
       VALUES ('simulator', $1, $2, 'us', 'linked')`,
      [linked, me.userId]
    );
    const { rows } = await client.query<{ subject_id: string }>(
      `INSERT INTO audit_subjects (subject_hash) VALUES ($1) RETURNING subject_id`,
      [subjectHash("simulator", linked)]
    );
    await database
      .insert(auditLegalHolds)
      .values({ subjectId: rows[0]?.subject_id, reasonCode: "litigation" });
    const about = await keepPage({
      ...samplePage(),
      title: "Goa trip options",
    });
    const before = await rowOf(about.row.id);
    await forget();
    const after = await rowOf(about.row.id);
    expect(
      { title: after?.title, expiresAt: after?.expiresAt.getTime() },
      "the forget ran as if no hold named them"
    ).toEqual({ title: before?.title, expiresAt: before?.expiresAt.getTime() });
    expect(await blob().get(about.cardKey, ctl)).toBeDefined();
    await client.query(
      `DELETE FROM channel_identities WHERE external_id = $1`,
      [linked]
    );
  });

  it("a hold on another chat linked to them holds a stretch they forget too (finding 62)", async () => {
    const linked = `linked-${randomUUID()}`;
    await client.query(
      `INSERT INTO channel_identities (channel, external_id, user_id, market, method)
       VALUES ('simulator', $1, $2, 'us', 'linked')`,
      [linked, me.userId]
    );
    const { rows } = await client.query<{ subject_id: string }>(
      `INSERT INTO audit_subjects (subject_hash) VALUES ($1) RETURNING subject_id`,
      [subjectHash("simulator", linked)]
    );
    await database
      .insert(auditLegalHolds)
      .values({ subjectId: rows[0]?.subject_id, reasonCode: "litigation" });
    try {
      const done = await forgetWhatTheyAsked({
        key: "memory-doc-key-forget-made",
        auth: {
          current: messagingAuth({
            userId: me.userId,
            channel: "telegram",
            conversationId: me.conversationId,
            conversation: { channel: "telegram", conversationId: "7601" },
            market: "us",
            route: "tools",
            turnKey: `turn-${randomUUID()}`,
            inboundId: 1n,
            subjectHash: "a".repeat(32),
          }),
          initiator: null,
        },
        backend: memoryBackendFor(workspaceId),
        workspaceId,
        about: [],
        indexes: [],
        leaning: [],
        signal: AbortSignal.timeout(30_000),
        scope: {
          kind: "since",
          from: new Date(Date.now() - 3_600_000),
          fromOnTheirClock: "an hour ago",
        },
      });
      expect(
        done.receipt.held,
        "the stretch ran as if no hold named them"
      ).toBe(true);
    } finally {
      await client.query(
        `DELETE FROM channel_identities WHERE external_id = $1`,
        [linked]
      );
    }
  });

  it("says a legal hold keeps the record of what was said (finding 44)", async () => {
    await database.insert(auditLegalHolds).values({ reasonCode: "litigation" });
    const done = await forget();
    expect(done.receipt.held, "the receipt has no word of the hold").toBe(true);
    expect(done.next).toContain(
      "A legal hold means the record of what was said is kept until the hold ends."
    );
  });

  it("names a store it could not reach, and says they can say forget again (finding 45)", async () => {
    broken.automations = true;
    const done = await forget();
    expect(
      done.receipt.incomplete,
      "a store that threw read as reached"
    ).toContain("automations");
    expect(done.next).toContain("could not be reached");
  });

  it("names their memory page's copies when they could not be drawn again (finding 45)", async () => {
    broken.memoryCopies = true;
    const done = await forget();
    expect(
      done.receipt.incomplete,
      "a memory page copy that still says it read as gone"
    ).toContain("memory_copies");
    expect(done.next).toContain("could not be reached");
  });

  it("names a desk that would not answer (finding 45)", async () => {
    broken.desks = true;
    const done = await forget();
    expect(
      done.receipt.incomplete,
      "a desk that threw read as reached"
    ).toContain("desks");
    expect(done.next).toContain("could not be reached");
  });

  it("names a code project it could not finish, and says they can say forget again (finding 39)", async () => {
    broken.workspace = true;
    const done = await forget();
    expect(
      done.receipt.incomplete,
      "a machine left running read as a project gone"
    ).toContain("code_projects");
    expect(done.next).toContain("could not be reached");
  });

  it("takes the grave-news hold with a forgotten conversation (finding 270)", async () => {
    // As `holdWarmth` writes one: the conversation the reading came from goes with the hold.
    await client.query(
      `UPDATE channel_identities SET warmth_held_until = now() + interval '7 days', warmth_held_from = $2 WHERE user_id = $1`,
      [me.userId, me.conversationId]
    );
    await forgetWhatTheyAsked({
      key: "memory-doc-key-forget-made",
      auth: {
        current: messagingAuth({
          userId: me.userId,
          channel: "telegram",
          conversationId: me.conversationId,
          conversation: { channel: "telegram", conversationId: "7601" },
          market: "us",
          route: "tools",
          turnKey: `turn-${randomUUID()}`,
          inboundId: 1n,
          subjectHash: "a".repeat(32),
        }),
        initiator: null,
      },
      backend: memoryBackendFor(workspaceId),
      workspaceId,
      about: [],
      indexes: [],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
      scope: {
        kind: "this_conversation",
        from: new Date(Date.now() - 86_400_000),
        fromOnTheirClock: "yesterday",
      },
    });
    const { rows } = await client.query<{ until: Date | null }>(
      `SELECT warmth_held_until AS until FROM channel_identities WHERE user_id = $1`,
      [me.userId]
    );
    expect(
      rows.map(({ until }) => until),
      "the reading's hold outlived the conversation"
    ).toEqual([null]);
  });

  it("keeps a hold from before its conversation was kept on one chat's forget, and not on a forget of everything (S3)", async () => {
    const forgetWithin = (kind: "since" | "this_conversation") =>
      forgetWhatTheyAsked({
        key: "memory-doc-key-forget-made",
        auth: {
          current: messagingAuth({
            userId: me.userId,
            channel: "telegram",
            conversationId: me.conversationId,
            conversation: { channel: "telegram", conversationId: "7601" },
            market: "us",
            route: "tools",
            turnKey: `turn-${randomUUID()}`,
            inboundId: 1n,
            subjectHash: "a".repeat(32),
          }),
          initiator: null,
        },
        backend: memoryBackendFor(workspaceId),
        workspaceId,
        about: [],
        indexes: [],
        leaning: [],
        signal: AbortSignal.timeout(30_000),
        scope: {
          kind,
          from: new Date(Date.now() - 86_400_000),
          fromOnTheirClock: "yesterday",
        },
      });
    const held = async () => {
      const { rows } = await client.query<{ until: Date | null }>(
        `SELECT warmth_held_until AS until FROM channel_identities WHERE user_id = $1`,
        [me.userId]
      );
      return rows.map(({ until }) => until !== null);
    };
    // Set before `warmth_held_from` existed: which chat the reading came from is not known.
    await client.query(
      `UPDATE channel_identities SET warmth_held_until = now() + interval '7 days', warmth_held_from = NULL WHERE user_id = $1`,
      [me.userId]
    );
    await forgetWithin("this_conversation");
    expect(
      await held(),
      "forgetting one chat took a hold whose reading may have come from another"
    ).toEqual([true]);
    await forgetWithin("since");
    expect(await held(), "a forget of every chat left the hold").toEqual([
      false,
    ]);
  });

  it("keeps a grave-news hold whose reading came from outside what they forgot (finding 270)", async () => {
    const stretch = (kind: "since" | "this_conversation", from: Date) =>
      forgetWhatTheyAsked({
        key: "memory-doc-key-forget-made",
        auth: {
          current: messagingAuth({
            userId: me.userId,
            channel: "telegram",
            conversationId: me.conversationId,
            conversation: { channel: "telegram", conversationId: "7601" },
            market: "us",
            route: "tools",
            turnKey: `turn-${randomUUID()}`,
            inboundId: 1n,
            subjectHash: "a".repeat(32),
          }),
          initiator: null,
        },
        backend: memoryBackendFor(workspaceId),
        workspaceId,
        about: [],
        indexes: [],
        leaning: [],
        signal: AbortSignal.timeout(30_000),
        scope: { kind, from, fromOnTheirClock: "a while ago" },
      });
    const heldUntil = async () => {
      const { rows } = await client.query<{ until: Date | null }>(
        `SELECT warmth_held_until AS until FROM channel_identities WHERE user_id = $1`,
        [me.userId]
      );
      return rows.map(({ until }) => until !== null);
    };
    // Read three hours ago; they forget only the last hour.
    await client.query(
      `UPDATE channel_identities SET warmth_held_until = now() + interval '7 days' - interval '3 hours' WHERE user_id = $1`,
      [me.userId]
    );
    await stretch("since", new Date(Date.now() - 3_600_000));
    expect(
      await heldUntil(),
      "forgetting the last hour took a hold read three hours ago"
    ).toEqual([true]);
    // Read in another chat of theirs; they forget this one.
    await client.query(
      `UPDATE channel_identities SET warmth_held_until = now() + interval '7 days', warmth_held_from = $2 WHERE user_id = $1`,
      [me.userId, randomUUID()]
    );
    await stretch("this_conversation", new Date(Date.now() - 86_400_000));
    expect(
      await heldUntil(),
      "forgetting this chat took a hold read in another"
    ).toEqual([true]);
    await client.query(
      `UPDATE channel_identities SET warmth_held_until = NULL, warmth_held_from = NULL WHERE user_id = $1`,
      [me.userId]
    );
  });

  it("names the chat history a stretch could not remove (finding 46)", async () => {
    broken.messages = true;
    const done = await forgetWhatTheyAsked({
      key: "memory-doc-key-forget-made",
      auth: {
        current: messagingAuth({
          userId: me.userId,
          channel: "telegram",
          conversationId: me.conversationId,
          conversation: { channel: "telegram", conversationId: "7601" },
          market: "us",
          route: "tools",
          turnKey: `turn-${randomUUID()}`,
          inboundId: 1n,
          subjectHash: "a".repeat(32),
        }),
        initiator: null,
      },
      backend: memoryBackendFor(workspaceId),
      workspaceId,
      about: [],
      indexes: [],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
      scope: {
        kind: "since",
        from: new Date(Date.now() - 3_600_000),
        fromOnTheirClock: "an hour ago",
      },
    });
    expect(
      done.receipt.incomplete,
      "chat history that could not go read as gone"
    ).toContain("messages");
    expect(done.next).toContain("could not be removed just now");
  });

  it("names their memory page's copies when a stretch could not draw them again (finding 45)", async () => {
    broken.memoryCopies = true;
    const done = await forgetWhatTheyAsked({
      key: "memory-doc-key-forget-made",
      auth: {
        current: messagingAuth({
          userId: me.userId,
          channel: "telegram",
          conversationId: me.conversationId,
          conversation: { channel: "telegram", conversationId: "7601" },
          market: "us",
          route: "tools",
          turnKey: `turn-${randomUUID()}`,
          inboundId: 1n,
          subjectHash: "a".repeat(32),
        }),
        initiator: null,
      },
      backend: memoryBackendFor(workspaceId),
      workspaceId,
      about: [],
      indexes: [],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
      scope: {
        kind: "since",
        from: new Date(Date.now() - 3_600_000),
        fromOnTheirClock: "an hour ago",
      },
    });
    expect(
      done.receipt.incomplete,
      "a memory page copy that still says it read as gone"
    ).toContain("memory_copies");
  });

  it("never lists, shares or serves shared a copy of their memory page (finding 76)", async () => {
    const copy = await keep({
      kind: "page",
      format: "page",
      title: "What I remember",
      name: "memory-1a2b3c4d.json",
      mediaType: storedPageMediaType,
      bytes: encoder.encode(JSON.stringify(samplePage())),
    });
    const now = new Date();
    expect(
      (await livePagesOf(database, me.conversationId, now)).map(({ id }) => id),
      "a memory copy is offered as one of their pages"
    ).not.toContain(copy.row.id);
    expect(
      await shareMadePageById(
        database,
        { id: copy.row.id, conversationId: me.conversationId },
        now
      )
    ).toBeUndefined();
    // A share link it carried from before is never served.
    const token = "s".repeat(44);
    await client.query(
      `UPDATE made_files SET share_token_hash = $1, share_expires_at = now() + interval '1 day' WHERE id = $2`,
      [createHash("sha256").update(token).digest("hex"), copy.row.id]
    );
    expect(await readSharedPage(database, token, now)).toBeUndefined();
  });

  it("shares a page only by its own title, never one whose title merely holds the words (finding 247)", () => {
    const pages = [{ title: "Trip" }, { title: "Trip budget" }];
    expect(pageTitledExactly(pages, "trip")).toEqual({
      found: { title: "Trip" },
    });
    expect(pageTitledExactly(pages, "trip b")).not.toHaveProperty("found");
    expect(pageTitledExactly(pages, "rip")).toEqual({
      near: ["Trip", "Trip budget"],
    });
    // And share_page itself asks it before either way of sharing: the yes was to this title.
    const tool = readFileSync("agent/tools/pages.ts", "utf8");
    const share = tool.slice(
      tool.indexOf("const sharePage = defineTool("),
      tool.indexOf("const stopSharingPage = defineTool(")
    );
    const guard = share.indexOf("pageTitledExactly(pages, input.title)");
    expect(
      guard,
      "share_page no longer asks for the exact title"
    ).toBeGreaterThan(0);
    expect(share.indexOf('if (!("found" in named))')).toBeGreaterThan(guard);
    expect(guard).toBeLessThan(share.indexOf("sharedAsPictures("));
    expect(guard).toBeLessThan(share.indexOf("shareMadePageById("));
  });

  it("someone else's page about it, and a copy of their memory page, are not this", async () => {
    const theirs = await keepPage(
      { ...samplePage(), title: "Goa trip options" },
      them
    );
    const copy = await keep({
      kind: "page",
      format: "page",
      title: "What I remember",
      name: "memory-0a1b2c3d.json",
      mediaType: storedPageMediaType,
      bytes: encoder.encode(
        JSON.stringify({ ...samplePage(), title: "Planning the Goa trip" })
      ),
    });
    const done = await forget();
    expect(await opens(theirs.token)).toBe(true);
    expect(await blob().get(theirs.row.blobKey, ctl)).toBeDefined();
    // Drawn again from the record by `refreshMemoryCopies` (PR10), under its own link.
    expect(await opens(copy.token)).toBe(true);
    expect(
      wordsOf(pageIn(await blob().get(copy.row.blobKey, ctl))).toLowerCase()
    ).not.toContain("goa");
    expect(done.ended).toEqual([]);
  });
});
