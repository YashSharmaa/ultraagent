/**
 * A forget reaches every copy of what it ends, by the id each holder gave it, and says only what
 * happened to each (decisions FGT8 to FGT10, FGT13 and FGT14; the acceptance run's clean-ups of 26
 * November, where a Doc still opened after "no longer opens" and a page's pictures stayed in the
 * chat). A Doc our app made in their Drive goes to their Drive's bin, where they can restore it for
 * 30 days, and the reply says exactly that in fixed words; one the bin cannot take is said to be
 * still there, with its link. Every message that carried a page, its album's pictures, a share link
 * whose preview is its card and the pictures drawn for them to pass on included, is taken back by
 * its id whatever its words, and one that cannot be is said to be still there. A page is said to
 * no longer open only on a whole record: one sent before its copies were noted, or with a send
 * whose copies could not all be noted, may still be out, and is said as that. Nothing unrelated is
 * binned or named. The real forget on a real SQL engine (PGlite with the tree's migrations), the
 * real blob store on a folder, the real document port, and the real senders as production runs
 * them (`sendPage` through the real `sendOwed`, `sendMadeAlbum`, `share_page` itself); stood in:
 * the composition's channel and page drawer, and the person's own connection to their store. A
 * write the database refuses is a trigger on its own table. Made-up person and files.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, isNull } from "drizzle-orm";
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
import { storedPageMediaType } from "@core/pages/model";
import type { StoredPage } from "@core/pages/model";
import type { BlobPort } from "@core/ports/blob";
import type { ChannelPort } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { documentSpecSchema } from "@core/ports/document";
import type { DocumentPort } from "@core/ports/document";
import { auditLegalHolds } from "@db/schema/audit";
import { madeFileCopies, madeFiles } from "@db/schema/files";
import { channelIdentities, conversationMessages } from "@db/schema/messaging";
import {
  beginMadeFileSend,
  createMadeFile,
  settleMadeFileSend,
} from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { livePagesOf, shareMadePageById } from "@db/services/pages";
import { ensureScope } from "@db/services/scope";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { samplePage } from "@tests/fixtures/pages/sample";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";
import { freshDatabase } from "./fixtures";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  blob?: BlobPort;
  document?: DocumentPort;
  /** Each call to take messages back, by the ids it was handed. */
  unsent: string[][];
  /** The messages still in the chat, by id: only these can be taken back. */
  present: Set<string>;
  /** Every file of their store the forget moved to its bin. */
  trashed: string[];
  /** How their store's bin answers: it takes it, it says no, or the connection is gone. */
  bin: "works" | "refuses" | "throws";
  /** The next message id the stand-in channel gives. */
  nextId: number;
  /**
   * Put before the ids the channel gives now to a file sent on its own and to an album's pictures,
   * so a trigger can refuse noting just those.
   */
  filePrefix: string;
  albumPrefix: string;
  /** Whether the channel draws buttons under a picture itself (Telegram) or not (iMessage). */
  buttons: "native" | "none";
  /** While set, a provider asks every send of words to wait, as a rate limit does. */
  wordsWait: boolean;
  /** Every send that reached the channel, words and files alike. */
  sends: number;
  /** Where a page opens on a phone, or none, as the deployment's files host says. */
  filesOrigin: string | undefined;
}
const state = vi.hoisted((): Hoisted => ({
  unsent: [],
  present: new Set(),
  trashed: [],
  bin: "works",
  nextId: 9000,
  filePrefix: "",
  albumPrefix: "",
  buttons: "native",
  wordsWait: false,
  sends: 0,
  filesOrigin: undefined,
}));

function blob() {
  if (!state.blob) throw new Error("The store is not up yet.");
  return state.blob;
}

/** A message the stand-in channel sent, which stays in the chat until it is taken back. */
function sentMessage(prefix = "") {
  state.nextId += 1;
  state.sends += 1;
  const id = `${prefix}${String(state.nextId)}`;
  state.present.add(id);
  return id;
}

vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));
vi.mock("eve/tools", async (importOriginal) => {
  const { withEvaluableDynamic } = await import("@tests/helpers/dynamic");
  return withEvaluableDynamic(await importOriginal<object>());
});
vi.mock("@shared/environment/origin", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  publicFilesOrigin: () => state.filesOrigin,
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane, signoffs: [] };
      },
    },
    stackFor: () => ({
      blob: {
        put: (...args: Parameters<BlobPort["put"]>) => blob().put(...args),
        get: (...args: Parameters<BlobPort["get"]>) => blob().get(...args),
        delete: (...args: Parameters<BlobPort["delete"]>) =>
          blob().delete(...args),
      },
      document: state.document,
      // A page's pictures, drawn as a browser of ours would: one tall picture per few blocks.
      browser: {
        renderCard: (request: { readonly html: string }) =>
          Promise.resolve({
            bytes: new Uint8Array([1, 2, 3]),
            mediaType: "image/png",
            width: 780,
            height:
              Math.max(1, request.html.split('class="unit').length - 1) * 500,
          }),
      },
      channel: {
        capabilities: () =>
          Promise.resolve({
            media: { image: { out: "native", in: "native" } },
            buttons: { url: state.buttons, app: state.buttons },
          }),
        policy: () =>
          Promise.resolve({
            canSendFreeform: true,
            canInitiate: "yes",
            budget: {},
          }),
        say: (...[, bubbles]: Parameters<ChannelPort["say"]>) =>
          Promise.resolve(
            bubbles.map(() =>
              state.wordsWait
                ? {
                    mode: "blocked",
                    reason: "rate",
                    retryAfter: new Date(Date.now() + 600_000).toISOString(),
                  }
                : { mode: "native", id: sentMessage() }
            )
          ),
        sendFile: () =>
          Promise.resolve({
            mode: "native",
            id: sentMessage(state.filePrefix),
          }),
        sendAlbum: (
          ...[, files]: Parameters<NonNullable<ChannelPort["sendAlbum"]>>
        ) => {
          const ids = files.map(() => sentMessage(state.albumPrefix));
          return Promise.resolve({ mode: "native", id: ids[0], ids });
        },
        unsendMany: (
          ...[, ids]: Parameters<NonNullable<ChannelPort["unsendMany"]>>
        ) => {
          state.unsent.push([...ids]);
          const taken = ids.filter((id) => state.present.has(id));
          for (const id of taken) state.present.delete(id);
          return Promise.resolve({
            unsent: taken.length,
            kept: ids.length - taken.length,
            taken,
          });
        },
      },
    }),
  },
}));
// Their own connection to their store, as the forget reaches it: its bin, and nothing else.
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  onConnectedAccount: <T>(input: {
    readonly ctl: () => Ctl;
    readonly execute: (stack: never, access: never, ctl: Ctl) => Promise<T>;
  }) => {
    if (state.bin === "throws") {
      return Promise.reject(new Error("Their connection has lapsed."));
    }
    return input.execute(
      // SAFETY: the forget reads only the files port's bin here, which this one has.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A stand-in store.
      {
        files: {
          trash: (request: { readonly fileId: string }) => {
            state.trashed.push(request.fileId);
            return Promise.resolve({ trashed: state.bin === "works" });
          },
        },
      } as never,
      // SAFETY: the stand-in bin above reads no token.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A stand-in grant.
      { accessToken: "fake-token" } as never,
      input.ctl()
    );
  },
}));

const { productionComposition } = await import("@compose/production");
const { forgetWhatTheyAsked } = await import("@agent/lib/memory/forget");
const { memoryBackendFor } = await import("@agent/lib/memory-backend");
const { sendPage } = await import("@agent/lib/pages/send");
const { default: pageTools } = await import("@agent/tools/pages");

// The tree's own migrations, and not drizzle-kit's schema diff (see forget-made-files.test.ts).
const { client, database, migrated } = freshDatabase();
const folder = mkdtempSync(join(tmpdir(), "forget-copies-"));
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const dayMs = 86_400_000;
const encoder = new TextEncoder();
const conversation = { channel: "telegram" as const, conversationId: "7701" };
const subject = "c".repeat(32);

let me = { userId: "", conversationId: "" };
let workspaceId = "";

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
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: "7701",
    market: "us",
    method: "channel_sender",
    syntheticEmail: "person-7701@channel.invalid",
  });
  // Told already who we are, so no notice rides on what a test sends.
  await database
    .update(channelIdentities)
    .set({ disclosedAt: new Date() })
    .where(eq(channelIdentities.externalId, "7701"));
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: "7701",
    userId: identity.userId,
    market: "us",
  });
  me = { userId: identity.userId, conversationId };
  const scope = accessScopeForUser(`better-auth:${me.userId}`);
  workspaceId = scope.workspaceId;
  await ensureScope(scope);
});
afterAll(async () => {
  await client.close();
  rmSync(folder, { recursive: true, force: true });
});
beforeEach(async () => {
  state.unsent.length = 0;
  state.present.clear();
  state.trashed.length = 0;
  state.bin = "works";
  state.filePrefix = "";
  state.albumPrefix = "";
  state.buttons = "native";
  state.wordsWait = false;
  state.sends = 0;
  state.filesOrigin = undefined;
  await client.query("DROP TRIGGER IF EXISTS refuse_copy ON made_file_copies");
  await database.delete(madeFiles);
  await database.delete(auditLegalHolds);
  await database
    .delete(conversationMessages)
    .where(eq(conversationMessages.conversationId, me.conversationId));
});

/**
 * The database refuses to note a copy (a failing write): every `kind` row whose ref starts with
 * `prefix`, or every one of that kind where none is given.
 */
async function refuseNoting(kind: "message" | "send", prefix = "") {
  await client.query(`
    CREATE OR REPLACE FUNCTION refuse_copy() RETURNS trigger AS $$
    BEGIN
      IF NEW.kind = '${kind}' AND NEW.ref LIKE '${prefix}%' THEN
        RAISE EXCEPTION 'the store of copies is down';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql`);
  await client.query(
    "CREATE TRIGGER refuse_copy BEFORE INSERT ON made_file_copies FOR EACH ROW EXECUTE FUNCTION refuse_copy()"
  );
}

async function noteAgain() {
  await client.query("DROP TRIGGER IF EXISTS refuse_copy ON made_file_copies");
}

/** A made thing kept as `keepMadeFile` keeps one: no sent mark, as `make_page` leaves a page. */
async function keep(input: {
  readonly kind: "page" | "document" | "image";
  readonly format: string;
  readonly title: string;
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}) {
  const id = randomUUID();
  const blobKey = `made/copies/${id.replaceAll("-", "")}`;
  await blob().put(blobKey, input.bytes, { mediaType: input.mediaType }, ctl);
  const { row } = await createMadeFile(database, {
    id,
    conversationId: me.conversationId,
    userId: me.userId,
    market: "us",
    kind: input.kind,
    format: input.format,
    title: input.title,
    name: input.name,
    mediaType: input.mediaType,
    bytes: input.bytes.byteLength,
    blobKey,
    expiresAt: new Date(Date.now() + 7 * dayMs),
    linkUntil: new Date(Date.now() + 7 * dayMs),
  });
  return row;
}

/** A Word file the real document port made, as a job's report is before it goes to their Drive. */
async function keepDoc(title: string, text: string) {
  const made = await createLocalDocumentsPort().render(
    {
      spec: documentSpecSchema.parse({
        format: "docx",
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
    format: "docx",
    title,
    name: made.name,
    mediaType: made.mediaType,
    bytes: made.bytes,
  });
}

/**
 * The Doc our app made from it in their Drive, and the line that gave them its link, noted as the
 * store path notes them (FGT8, FGT13): the send first, then what it put out, and settled.
 */
async function inTheirDrive(row: Awaited<ReturnType<typeof keep>>) {
  const fileId = `drive-${row.id.slice(0, 8)}`;
  const url = `https://docs.google.com/document/d/${fileId}/edit`;
  const send = {
    madeFileIds: [row.id],
    conversationId: row.conversationId,
    key: `result:${row.id}:file`,
  };
  await beginMadeFileSend(database, send);
  const line = sentMessage();
  await settleMadeFileSend(database, send, [
    { kind: "store", ref: fileId, provider: "google", url },
    { kind: "message", ref: line },
  ]);
  return { fileId, url, line };
}

function keepPage(page: StoredPage) {
  return keep({
    kind: "page",
    format: "page",
    title: page.title,
    name: "page.json",
    mediaType: storedPageMediaType,
    bytes: encoder.encode(JSON.stringify(page)),
  });
}

/** Its card and three pictures, drawn already, as `make_page` hands them over (DLT6). */
const drawn = {
  card: { bytes: new Uint8Array([1]), words: "Three places to stay" },
  pictures: [1, 2, 3].map((at) => ({
    bytes: new Uint8Array([at + 1]),
    words: `Day ${String(at)}`,
    heading: `Day ${String(at)}`,
  })),
};

/** The page sent as `make_page` sends it, through the real `sendPage` and `sendOwed`. */
function sendAsMakePage(
  row: Awaited<ReturnType<typeof keep>>,
  page: StoredPage
) {
  return sendPage({
    stack: productionComposition.stackFor("us"),
    ctl,
    plane: controlPlane,
    page,
    row,
    conversationId: me.conversationId,
    conversation,
    market: "us",
    subjectHash: subject,
    turnKey: `turn-${randomUUID()}`,
    key: `turn-${randomUUID()}:page:call-1`,
    links: {
      open: `https://files.example.test/files/${row.id}`,
      share: `https://files.example.test/files/${row.id}#share`,
    },
    drawn,
  });
}

async function copiesOf(id: string) {
  return database
    .select()
    .from(madeFileCopies)
    .where(eq(madeFileCopies.madeFileId, id));
}

/** Every message of ours in the chat's transcript, with the key it went under and its state. */
async function outbound() {
  return database
    .select({
      key: conversationMessages.idempotencyKey,
      status: conversationMessages.status,
      id: conversationMessages.providerMessageId,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, me.conversationId),
        eq(conversationMessages.direction, "out")
      )
    );
}

function turnAuth() {
  return {
    current: messagingAuth({
      userId: me.userId,
      channel: "telegram",
      conversationId: me.conversationId,
      conversation,
      market: "us",
      route: "tools",
      turnKey: `turn-${randomUUID()}`,
      inboundId: 1n,
      subjectHash: subject,
    }),
    initiator: null,
  };
}

function forget(
  about: readonly string[] = ["Goa trip", "Goa"],
  scope?: Parameters<typeof forgetWhatTheyAsked>[0]["scope"]
) {
  return forgetWhatTheyAsked({
    key: "memory-doc-key-forget-copies",
    auth: turnAuth(),
    backend: memoryBackendFor(workspaceId),
    workspaceId,
    about,
    indexes: [],
    leaning: [],
    signal: AbortSignal.timeout(30_000),
    scope,
  });
}

/** `share_page` itself, as the model calls it after their yes to share this page. */
async function share(title: string) {
  const auth = turnAuth();
  const tools = await evaluateDynamic(pageTools, dynamicContextFor({ auth }));
  return dynamicTool(tools, "share_page").execute(
    { title },
    toolContextFor({ auth, callId: `share-${randomUUID()}` })
  );
}

const words = controlPlane.copy.rights;
const goa = () => ({ ...samplePage(), title: "Goa trip options" });
/** Said of a thing whose copies could not all be followed (FGT13). */
const mayStillBeOut =
  "each in sentBefore that already went to them may still be";

describe("a Doc our app made in their Drive (FGT8, F5 (a))", () => {
  it("goes to their Drive's bin, its link line comes off the chat, and the reply says exactly that", async () => {
    const doc = await keepDoc(
      "Goa trip budget",
      "Flights and the villa for the Goa trip, 1,58,860 rupees."
    );
    const drive = await inTheirDrive(doc);
    const done = await forget();
    expect(state.trashed).toEqual([drive.fileId]);
    expect(done.next).toContain(
      words.forgetStoreBinned
        .replaceAll("{{title}}", "[forgotten] budget")
        .replaceAll("{{store}}", words.forgetStoreGoogle)
    );
    // Never "no longer opens" for something still in their Drive's bin, which they can restore.
    expect(done.ended).toEqual([]);
    expect(done.next).not.toContain("in ended no longer opens");
    expect(state.unsent).toEqual([[drive.line]]);
    expect(done.takenBackFromChat).toBe(1);
    expect(done.receipt).toMatchObject({ binnedInStore: 1, keptInStore: 0 });
    // Both copies are on the record as gone, so a later forget does not reach them again.
    expect(
      (await copiesOf(doc.id))
        .filter(({ kind }) => kind !== "send")
        .every(({ endedAt }) => endedAt !== null)
    ).toBe(true);
  });

  it.each([
    ["their store's bin says no", "refuses" as const],
    ["their connection has lapsed", "throws" as const],
  ])(
    "where %s, the reply says it is still in their Drive and gives its link",
    async (_, bin) => {
      state.bin = bin;
      const doc = await keepDoc(
        "Goa trip budget",
        "Flights and the villa for the Goa trip."
      );
      const drive = await inTheirDrive(doc);
      const done = await forget();
      const kept = words.forgetStoreKept
        .replaceAll("{{title}}", "[forgotten] budget")
        .replaceAll("{{store}}", words.forgetStoreGoogle)
        .replaceAll("{{link}}", drive.url);
      expect(done.next).toContain(kept);
      expect(done.next).not.toContain("bin now");
      expect(done.next).not.toContain("in ended no longer opens");
      expect(done.receipt).toMatchObject({ binnedInStore: 0, keptInStore: 1 });
      // Not on the record as gone: it is still there.
      const store = (await copiesOf(doc.id)).find(
        ({ kind }) => kind === "store"
      );
      expect(store?.endedAt ?? null).toBeNull();
    }
  );

  it("under a legal hold stays where it is, and the reply says why and gives its link", async () => {
    await database.insert(auditLegalHolds).values({ reasonCode: "litigation" });
    const doc = await keepDoc(
      "Goa trip budget",
      "Flights and the villa for the Goa trip."
    );
    const drive = await inTheirDrive(doc);
    const done = await forget();
    expect(state.trashed).toEqual([]);
    expect(state.unsent).toEqual([]);
    expect(done.next).toContain(
      words.forgetStoreHeld
        .replaceAll("{{title}}", "[forgotten] budget")
        .replaceAll("{{store}}", words.forgetStoreGoogle)
        .replaceAll("{{link}}", drive.url)
    );
  });

  it("a Doc that does not say it is never binned, taken back or named", async () => {
    const goaDoc = await keepDoc(
      "Goa trip budget",
      "The villa for the Goa trip."
    );
    const other = await keepDoc(
      "Office lease",
      "Twelve desks in Indiranagar from January."
    );
    const goaDrive = await inTheirDrive(goaDoc);
    const otherDrive = await inTheirDrive(other);
    const done = await forget();
    expect(state.trashed).toEqual([goaDrive.fileId]);
    expect(state.unsent.flat()).not.toContain(otherDrive.line);
    expect(done.next).not.toContain("Office lease");
    expect(JSON.stringify(done)).not.toContain("Office lease");
    expect(state.present.has(otherDrive.line)).toBe(true);
  });
});

describe("a page's every message, as make_page sends it (FGT8, FGT13)", () => {
  it("forgetting the page takes back its card and each picture of its album, whatever their words, and only then says it no longer opens", async () => {
    const page = goa();
    const row = await keepPage(page);
    const sent = await sendAsMakePage(row, page);
    expect(sent).toMatchObject({ sent: true, card: true, pictures: 3 });
    const went = [...state.present];
    expect(went).toHaveLength(4);
    const done = await forget();
    for (const id of went) expect(state.present.has(id)).toBe(false);
    expect(done.takenBackFromChat).toBe(4);
    // Every send of it settled and every copy went, so its link "no longer opens" is the whole truth.
    expect(done.ended).toEqual(["page: [forgotten] options"]);
    expect(done.sentBefore).toEqual([]);
    // Its kept card goes with it, unnamed.
    expect(JSON.stringify(done.ended)).not.toContain("picture");
  });

  it("a picture past 48 hours is said to be still in the chat, never that the page no longer opens", async () => {
    const page = goa();
    const row = await keepPage(page);
    await sendAsMakePage(row, page);
    const old = new Date(Date.now() - 3 * dayMs);
    await database
      .update(madeFileCopies)
      .set({ createdAt: old })
      .where(eq(madeFileCopies.madeFileId, row.id));
    await database
      .update(conversationMessages)
      .set({ createdAt: old })
      .where(eq(conversationMessages.conversationId, me.conversationId));
    const done = await forget();
    expect(state.unsent).toEqual([]);
    expect(done.ended).toEqual([]);
    expect(done.stillShown).toEqual(["[forgotten] options"]);
    expect(done.next).toContain("each in stillShown is still in a chat");
    expect(done.next).not.toContain("in ended no longer opens");
  });

  it("a message the chat would not take back is said to be still there", async () => {
    const page = goa();
    const row = await keepPage(page);
    await sendAsMakePage(row, page);
    // One picture deleted by them already, or refused: the channel does not say it took it.
    const [picture] = (await copiesOf(row.id))
      .filter(({ kind }) => kind === "message")
      .map(({ ref }) => ref)
      .toSorted()
      .slice(-1);
    if (picture === undefined) throw new Error("no picture noted");
    state.present.delete(picture);
    const done = await forget();
    expect(state.unsent.flat()).toContain(picture);
    expect(done.stillShown).toEqual(["[forgotten] options"]);
    expect(done.ended).toEqual([]);
  });

  it("a page made before copies were noted, as make_page left it with no sent mark, is never said to be gone", async () => {
    // Its card went to the chat before this release: there, with nothing of it noted.
    const row = await keepPage(goa());
    const card = sentMessage();
    expect(row.sentAt).toBeNull();
    const done = await forget();
    expect(done.ended).toEqual([]);
    expect(done.sentBefore).toEqual(["[forgotten] options"]);
    expect(done.next).toContain(mayStillBeOut);
    expect(done.next).not.toContain("in ended no longer opens");
    // Nothing says where it is, so nothing is taken back on a guess.
    expect(state.present.has(card)).toBe(true);
  });

  it("a link held for a provider's wait is dropped before it goes, and the page then no longer opens", async () => {
    // A channel that draws no buttons (iMessage): its pictures, then its bare link.
    state.buttons = "none";
    const page = goa();
    const row = await keepPage(page);
    state.wordsWait = true;
    const sent = await sendAsMakePage(row, page);
    state.wordsWait = false;
    expect(sent).toMatchObject({ sent: true, link: true, pictures: 3 });
    const held = (await outbound()).find(({ key }) => key?.endsWith(":link"));
    expect(held?.status).toBe("deferred");
    const done = await forget();
    // It never goes: the forget dropped it while it was still held.
    expect(
      (await outbound()).find(({ key }) => key?.endsWith(":link"))?.status
    ).toBe("suppressed");
    expect(state.present.size).toBe(0);
    expect(done.ended).toEqual(["page: [forgotten] options"]);
    expect(done.sentBefore).toEqual([]);
  });

  it("a part that went but whose copy could not be noted then is followed by its key, and taken back", async () => {
    // Its title does not say it, so nothing but the record of copies can find its messages.
    const page = samplePage();
    const row = await keepPage(page);
    // The card's copy cannot be noted as it lands: the database refuses that write.
    state.filePrefix = "x";
    await refuseNoting("message", "x");
    const sent = await sendAsMakePage(row, page);
    state.filePrefix = "";
    await noteAgain();
    expect(sent.sent).toBe(true);
    const card = (await outbound()).find(({ key }) => key?.endsWith(":card"));
    expect(card?.id).toMatch(/^x/u);
    const done = await forget(["Urbo"]);
    // Drawn again without it, and every message of it, the card included, comes off the chat.
    expect(done.redrawn).toEqual([`page: ${page.title}`]);
    expect(state.present.has(card?.id ?? "")).toBe(false);
    expect(state.present.size).toBe(0);
    expect(done.sentBefore).toEqual([]);
  });

  it("a stretch's forget follows such a part by its key before the stretch's own messages go", async () => {
    const page = goa();
    const row = await keepPage(page);
    state.filePrefix = "x";
    await refuseNoting("message", "x");
    await sendAsMakePage(row, page);
    state.filePrefix = "";
    await noteAgain();
    const went = [...state.present];
    expect(went).toHaveLength(4);
    // "Forget the last hour": the card's own row in the transcript goes with the hour's messages.
    const done = await forget([], {
      kind: "since",
      from: new Date(Date.now() - 60 * 60_000),
      fromOnTheirClock: "an hour ago",
    });
    expect(await outbound()).toEqual([]);
    for (const id of went) expect(state.present.has(id)).toBe(false);
    // Followed before its row went, so every copy is known gone: it no longer opens.
    expect(done.ended).toEqual(["page: Goa trip options"]);
    expect(done.sentBefore).toEqual([]);
  });

  it("an album whose copies could not be noted: the page is never said to be gone", async () => {
    const page = goa();
    const row = await keepPage(page);
    // The album's pictures land, and the database will not take the note of where they went.
    state.albumPrefix = "a";
    await refuseNoting("message", "a");
    const sent = await sendAsMakePage(row, page);
    await noteAgain();
    state.albumPrefix = "";
    expect(sent).toMatchObject({ sent: true, pictures: 3 });
    const done = await forget();
    expect(done.ended).toEqual([]);
    expect(done.sentBefore).toEqual(["[forgotten] options"]);
    expect(done.next).toContain(mayStillBeOut);
    expect(done.next).not.toContain("in ended no longer opens");
  });

  it("a send whose note cannot be written before it goes sends nothing, so no copy leaves unnoted", async () => {
    const page = goa();
    const row = await keepPage(page);
    await refuseNoting("send");
    const sent = await sendAsMakePage(row, page);
    expect(sent.sent).toBe(false);
    expect(state.sends).toBe(0);
    expect(await copiesOf(row.id)).toEqual([]);
  });
});

describe("a page's shared copies (FGT14)", () => {
  it("the share link, whose preview is the page's card, comes off the chat with the page", async () => {
    state.filesOrigin = "https://files.example.test";
    // Its title does not say it, so the line's own words never name what they forget.
    const page = samplePage();
    await keepPage(page);
    const shared = await share(page.title);
    expect(shared).toMatchObject({ shared: true });
    const link = (await outbound()).find(({ key }) => key?.includes(":share:"));
    expect(link?.status).toBe("sent");
    expect(state.present.has(link?.id ?? "")).toBe(true);
    const done = await forget(["Urbo"]);
    expect(done.redrawn).toEqual([`page: ${page.title}`]);
    expect(state.present.has(link?.id ?? "")).toBe(false);
    expect(done.sentBefore).toEqual([]);
  });

  it("the page drawn for them to pass on, where no link opens, comes off the chat with the page", async () => {
    state.filesOrigin = undefined;
    const page = samplePage();
    await keepPage(page);
    const shared = await share(page.title);
    expect(shared).toMatchObject({ shared: true });
    const pictures = [...state.present];
    expect(pictures.length).toBeGreaterThan(0);
    const done = await forget(["Urbo"]);
    expect(done.redrawn).toEqual([`page: ${page.title}`]);
    for (const id of pictures) expect(state.present.has(id)).toBe(false);
    expect(done.sentBefore).toEqual([]);
  });
});

// SAF9 (G3 of the outside review of 3 December): stop_sharing_page with no title stopped every
// shared page while its title's words said "their newest page", and a near title stopped another.
describe("stop_sharing_page (SAF9)", () => {
  async function sharedPage(title: string, minutesAgo: number) {
    const row = await keepPage({ ...samplePage(), title });
    await database
      .update(madeFiles)
      .set({ createdAt: new Date(Date.now() - minutesAgo * 60_000) })
      .where(eq(madeFiles.id, row.id));
    await shareMadePageById(
      database,
      { id: row.id, conversationId: me.conversationId },
      new Date()
    );
    return row;
  }

  async function stop(
    input: Parameters<ReturnType<typeof dynamicTool>["execute"]>[0]
  ) {
    const auth = turnAuth();
    const tools = await evaluateDynamic(pageTools, dynamicContextFor({ auth }));
    return dynamicTool(tools, "stop_sharing_page").execute(
      input,
      toolContextFor({ auth, callId: `stop-${randomUUID()}` })
    );
  }

  async function stillShared() {
    return (await livePagesOf(database, me.conversationId, new Date()))
      .filter((page) => page.shared)
      .map((page) => page.title)
      .toSorted();
  }

  it("with no title stops their newest shared page only; a near title is refused; all only when asked", async () => {
    await sharedPage("Trip", 30);
    await sharedPage("Trip budget", 20);
    await sharedPage("Wedding guests", 10);
    expect(await stop({})).toMatchObject({ stopped: true, count: 1 });
    expect(await stillShared()).toEqual(["Trip", "Trip budget"]);
    // "trip b" names neither exactly: nothing stops, and the near ones are named.
    const near = await stop({ title: "trip b" });
    expect(near).toMatchObject({ stopped: false });
    expect(near).toHaveProperty("pages", ["Trip budget", "Trip"]);
    expect(await stillShared()).toEqual(["Trip", "Trip budget"]);
    expect(await stop({ title: "Trip" })).toMatchObject({ count: 1 });
    expect(await stillShared()).toEqual(["Trip budget"]);
    await sharedPage("Notes", 5);
    expect(await stop({ all: true })).toMatchObject({ count: 2 });
    expect(await stillShared()).toEqual([]);
  });

  // SAF50 (the cold check of SAF9): a stop read the 20 newest live pages, so past 20 an older
  // page's title was "not shared", all left it open, and the count of what stays shared was short.
  it("reaches every shared page of the chat, past the 20 newest, and counts them all", async () => {
    await sharedPage("Old trip", 200);
    await Promise.all(
      Array.from({ length: 21 }, (_unused, index) =>
        sharedPage(`Page ${String(index)}`, 100 - index)
      )
    );
    const sharedRows = async () =>
      (
        await database
          .select({ id: madeFiles.id })
          .from(madeFiles)
          .where(eq(madeFiles.conversationId, me.conversationId))
      ).length -
      (
        await database
          .select({ id: madeFiles.id })
          .from(madeFiles)
          .where(
            and(
              eq(madeFiles.conversationId, me.conversationId),
              isNull(madeFiles.shareTokenHash)
            )
          )
      ).length;
    expect(await sharedRows()).toBe(22);
    expect(await stop({ title: "Old trip" })).toMatchObject({
      stopped: true,
      count: 1,
      stillShared: 21,
    });
    expect(await stop({})).toMatchObject({ count: 1, stillShared: 20 });
    expect(await stop({ all: true })).toMatchObject({
      count: 20,
      stillShared: 0,
    });
    expect(await sharedRows()).toBe(0);
  });
});
