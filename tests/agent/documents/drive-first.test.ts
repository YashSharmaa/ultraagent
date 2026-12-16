/**
 * Drive first: the reply is the URL (field round 2, B5; decisions DFO1 to DFO8), on real SQL
 * (PGlite with the tree's schema and this round's `file_destinations`), the real document adapter,
 * the real Google Drive adapter on a fake of Drive in its wire format, and the real Google OAuth
 * adapter for the Picker link. A made file goes through `sendMadeFile` exactly as `make_document`
 * sends it (`toStore`). The channel is recorded, never sent. Made-up people and tokens only.
 */
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import controlPlane from "@config/control-plane";
import * as Database from "@db";
import * as schema from "@db/schema";
import * as destinationSchema from "@db/schema/destinations";
import { fileDestinations } from "@db/schema/destinations";
import { offers } from "@db/schema/errands";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { holdConnectorGrant, releaseHeldGrant } from "@db/services/connectors";
import { confirmByCode } from "@db/services/confirmations";
import { finishPickerWait } from "@db/services/destinations";
import type { ConnectorAbility, ConnectorPort } from "@core/ports/connector";
import type {
  Bubble,
  ConversationRef,
  OutFile,
  SendFileOptions,
} from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";
import { googleDriveDefinition } from "@adapters/files/google-drive/definition";
import { googleOauthDefinition } from "@adapters/connector/google-oauth/definition";
import { FakeGoogleDrive } from "@tests/helpers/fake-google-drive";
import type * as settings from "@config/settings";
import { oneReplyOffForThisTest } from "@tests/helpers/one-reply-switch";
import { applyTreeSchema } from "../../helpers/living-world";

/** The offer's words as this round's integration adds them to the copy (DFO4). */
const offerLine =
  "Want files like this in your Google Drive instead? Say yes and I'll send you a link to allow it.";

vi.mock("@config/settings", async (importOriginal) =>
  (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(
    await importOriginal<typeof settings>()
  )
);
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: {
        effective: async () => ({
          plane: {
            ...plane,
            copy: {
              ...plane.copy,
              files: { ...plane.copy.files, storeOffer: offerLine },
            },
          },
        }),
      },
      stackFor: () => ({}),
    },
  };
});

const { keepMadeFile, sendMadeFile } =
  await import("@agent/lib/documents/files");
const { followLink, saveToVouched } =
  await import("@agent/lib/documents/stores");
const { forwardedMarker } = await import("@core/safety/untrusted");

const client = new PGlite();
const database = drizzle(client);

// Built at run time, and plainly not real.
const token = ["fake", "drive", "access"].join("-");
const pickerClient = ["fake", "picker", "client"].join("-");
const ctl = { market: "dev", signal: new AbortController().signal };

interface World {
  fake: FakeGoogleDrive;
  /** Everything in order: the store's calls and what reached the person. */
  timeline: string[];
  attachments: { name: string; caption: string | undefined }[];
  messages: string[];
  /** What `unaskable` says: WA2 unset names `files.write`. */
  waiting: readonly ConnectorAbility[];
  /** Rewrites the store's reading of a converted file, to show a copy that does not hold. */
  garble: boolean;
  /** Turns one byte of a file's own bytes as the store hands them back. */
  garbleBytes: boolean;
}
let world: World;

function stack() {
  const deps = {
    // The Picker asks for `drive.file`, so it names it as the founders will (WA2, F2Y1).
    env: {
      GOOGLE_PICKER_CLIENT_ID: pickerClient,
      GOOGLE_OAUTH_ADDED_SCOPES: "drive.file",
    },
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      world.timeline.push(`store ${request.method} ${url.pathname}`);
      const response = await world.fake.handle(request);
      if (world.garbleBytes && url.searchParams.get("alt") === "media") {
        const bytes = new Uint8Array(await response.arrayBuffer());
        bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1;
        return new Response(bytes, { headers: response.headers });
      }
      if (world.garble && url.pathname.endsWith("/export")) {
        return new Response("Something else entirely", {
          headers: { "content-type": "text/plain" },
        });
      }
      return response;
    },
  };
  const oauth = googleOauthDefinition.create(deps);
  // SAFETY: the parts of a market's stack these paths call, on real adapters and recorders.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial stack, as tests use.
  return {
    document: createLocalDocumentsPort(),
    files: googleDriveDefinition.create(deps),
    blob: {
      put: async () => undefined,
      get: async () => undefined,
      delete: async () => undefined,
    },
    connectorFor: () => ({
      unaskable: async () => world.waiting,
      pickerUrl: (
        request: Parameters<NonNullable<ConnectorPort["pickerUrl"]>>[0],
        call: Ctl
      ) => oauth.pickerUrl?.(request, call),
      refresh: async () => {
        throw new Error("No renewal in this test.");
      },
    }),
    channel: {
      capabilities: async () => ({ thumbnail: "none" }),
      sendFile: async (
        _conversation: ConversationRef,
        file: OutFile,
        options: SendFileOptions
      ) => {
        world.timeline.push("person file");
        world.attachments.push({ name: file.name, caption: options.caption });
        return { mode: "native" };
      },
      say: async (
        _conversation: ConversationRef,
        bubbles: readonly Bubble[]
      ) => {
        world.timeline.push("person message");
        world.messages.push(bubbles.map((bubble) => bubble.text).join("\n"));
        return [{ mode: "native" }];
      },
    },
  } as never;
}

let userId = "";
let conversationId = "";
let turn = 0;

async function connect(
  provider: "google" | "microsoft",
  abilities: readonly ConnectorAbility[]
) {
  const held = await holdConnectorGrant({
    userId,
    provider,
    subjectHash: "subject-drive-first",
    market: "dev",
    grant: {
      accessToken: token,
      refreshToken: undefined,
      expiresAt: Date.now() + 3_600_000,
      abilities,
      organizationDomain: undefined,
      accountShown: undefined,
      accountId: `${provider}-account-1`,
    },
    now: Date.now(),
  });
  const confirmed = await confirmByCode(database, {
    userId,
    code: held.code,
    now: new Date(),
  });
  if (confirmed.outcome !== "confirmed") throw new Error("Not confirmed.");
  await releaseHeldGrant(confirmed.row);
}

/** One `make_document` send: a Word report, made, kept and sent with `toStore` as the tool does. */
async function makeAndSend(title = "Northwind call summary", closing?: string) {
  turn += 1;
  const s = stack();
  const document = createLocalDocumentsPort();
  const made = await document.render(
    {
      spec: {
        format: "docx",
        title,
        blocks: [
          { type: "heading", text: "Where the deal stands", level: 1 },
          {
            type: "paragraph",
            text: "Northwind wants pricing for forty seats by Friday and a security review before signing.",
          },
          {
            type: "bullets",
            items: ["Send the pricing sheet", "Book the security review"],
          },
        ],
      },
      author: "Agent",
      createdAt: 1_700_000_000_000,
    },
    ctl
  );
  const kept = await keepMadeFile({
    stack: s,
    ctl,
    conversationId,
    userId,
    market: "dev",
    kind: "document",
    file: made,
    title,
  });
  return sendMadeFile({
    stack: s,
    ctl,
    conversation: {
      channel: "simulator",
      conversationId: "thread-drive-first",
    },
    file: made,
    kept,
    closing,
    idempotencyKey: `turn-${String(turn)}:file:call-1`,
    toStore: true,
  });
}

/** Made-up bytes of a kind, and a start that says what they are, as the tools' own files have. */
function bytesOfKind(head: string, size: number) {
  const bytes = new Uint8Array(size);
  bytes.set(new TextEncoder().encode(head));
  for (let index = head.length; index < size; index += 1) {
    bytes[index] = (index * 7) % 251;
  }
  return bytes;
}

/** One send of a file kept as it is, as `make_image`, `fill_pdf_form` or an edit sends it. */
async function sendAsIs(
  file: { name: string; mediaType: string; bytes: Uint8Array },
  kind: "document" | "image",
  format: string,
  asIs?: boolean
) {
  turn += 1;
  const s = stack();
  const kept = await keepMadeFile({
    stack: s,
    ctl,
    conversationId,
    userId,
    market: "dev",
    kind,
    file: { ...file, format },
    title: file.name,
  });
  return sendMadeFile({
    stack: s,
    ctl,
    conversation: {
      channel: "simulator",
      conversationId: "thread-drive-first",
    },
    file,
    kept,
    caption: "Here it is",
    idempotencyKey: `turn-${String(turn)}:file:call-1`,
    toStore: true,
    asIs,
  });
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // This round's table, until its one migration is written: nothing once it is.
  const statements: readonly string[] = await generateMigration(
    generateDrizzleJson(schema),
    generateDrizzleJson({ ...schema, ...destinationSchema })
  );
  /* oxlint-disable eslint/no-await-in-loop -- In order, as a migration runs. */
  for (const statement of statements) await client.exec(statement);
  /* oxlint-enable eslint/no-await-in-loop */
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on real SQL.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  world = {
    fake: new FakeGoogleDrive({ accepts: (seen) => seen === token }),
    timeline: [],
    attachments: [],
    messages: [],
    waiting: [],
    garble: false,
    garbleBytes: false,
  };
  const name = `drive-first-${String(Date.now())}-${String(Math.random()).slice(2, 8)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: name,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${name}@channel.invalid`,
  });
  userId = identity.userId;
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${name}`,
    userId,
    market: "dev",
  });
});

const folderKind = "application/vnd.google-apps.folder";

describe("with Drive connected, the reply is the URL", () => {
  it("sends 0 attachments and 1 message with the Doc's docs.google.com URL, in the UltraAgent folder", async () => {
    await connect("google", ["mail.read", "files.read", "files.write"]);
    const outcome = await makeAndSend();
    expect(world.attachments).toHaveLength(0);
    expect(world.messages).toHaveLength(1);
    expect(world.messages[0]).toMatch(
      /https:\/\/docs\.google\.com\/document\/d\/[\w-]+\/edit/u
    );
    expect(outcome.stored?.provider).toBe("google");
    const made = world.fake.files.get(outcome.stored?.fileId ?? "");
    const folder = world.fake.files.get(made?.parents[0] ?? "");
    expect(folder?.mimeType).toBe(folderKind);
    expect(folder?.name).toBe("UltraAgent");
    expect(made?.parents).not.toContain("root");
    expect(made?.mimeType).toBe("application/vnd.google-apps.document");
  });

  it("reads the converted Doc back, and holds it to the file, before the URL goes", async () => {
    await connect("google", ["files.read", "files.write"]);
    await makeAndSend();
    const readBack = world.timeline.findIndex((step) =>
      step.endsWith("/export")
    );
    const message = world.timeline.indexOf("person message");
    expect(readBack).toBeGreaterThan(-1);
    expect(message).toBeGreaterThan(readBack);
    expect(
      world.timeline.filter((step) => step.startsWith("store PATCH"))
    ).toEqual([]);
  });

  it("sends the file to the phone, and no URL, when the store's copy does not hold", async () => {
    await connect("google", ["files.read", "files.write"]);
    world.garble = true;
    const outcome = await makeAndSend();
    expect(outcome.stored).toBeUndefined();
    expect(world.messages).toEqual([]);
    expect(world.attachments).toHaveLength(1);
  });

  it("keeps one UltraAgent folder across files, each file new", async () => {
    await connect("google", ["files.read", "files.write"]);
    const first = await makeAndSend("Plan");
    const second = await makeAndSend("Plan");
    expect(second.stored?.fileId).not.toBe(first.stored?.fileId);
    const folders = [...world.fake.files.values()].filter(
      (file) => file.mimeType === folderKind
    );
    expect(folders).toHaveLength(1);
  });

  // Field round 2's verify (F2Y2): a folder they chose that their connection no longer reaches
  // (moved, unshared, or a Picker grant the main client does not share) must not send every file
  // after it to the phone while Drive is connected: the file goes to our app's folder instead.
  it("puts the file in the UltraAgent folder, not on the phone, when their chosen folder is out of reach (F2Y2)", async () => {
    await connect("google", ["files.read", "files.write"]);
    await database
      .insert(fileDestinations)
      .values({
        userId,
        store: "google-drive",
        folderId: "1TheirFolderGoneAwayXyZ",
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: fileDestinations.userId,
        set: { store: "google-drive", folderId: "1TheirFolderGoneAwayXyZ" },
      });
    const outcome = await makeAndSend();
    expect(world.attachments).toHaveLength(0);
    expect(world.messages).toHaveLength(1);
    const made = world.fake.files.get(outcome.stored?.fileId ?? "");
    const folder = world.fake.files.get(made?.parents[0] ?? "");
    expect(folder?.name).toBe("UltraAgent");
    expect(made?.parents).not.toContain("root");
  });
});

describe("with no store connected", () => {
  it("where one reply holds, sends the offer as the last line of the file's caption, once, and never as a message of its own (OF3)", async () => {
    const first = await makeAndSend();
    const second = await makeAndSend();
    expect(first.stored).toBeUndefined();
    expect(world.attachments).toHaveLength(2);
    expect(world.messages).toEqual([]);
    expect(world.timeline.filter((step) => step.startsWith("person"))).toEqual([
      "person file",
      "person file",
    ]);
    const [withOffer, without] = world.attachments;
    expect(withOffer?.caption).toContain("Northwind call summary");
    expect(withOffer?.caption?.endsWith(`\n\n${offerLine}`)).toBe(true);
    expect(without?.caption ?? "").not.toContain(offerLine);
    expect(second.stored).toBeUndefined();
    const kept = await database
      .select()
      .from(offers)
      .where(and(eq(offers.userId, userId), eq(offers.tool, "google-connect")));
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      source: "help",
      action: "tool",
      slots: { abilities: "files.write" },
    });
    // Bound to the file whose caption says it, so a bare yes right after it takes it (F88, KA4).
    expect(kept[0]?.messageKey).toMatch(/^turn-\d+:file:call-1$/u);
  });

  // A made file's not-double-checked line stays the caption's last line, the offer before it
  // (MFF13; the fix check's CF1-3).
  it("where the caption ends on a closing, the offer goes before it", async () => {
    const closing = `\n\n${controlPlane.copy.tasks.notDoubleCheckedSome}`;
    await makeAndSend(undefined, closing);
    const [withOffer] = world.attachments;
    expect(withOffer?.caption).toContain("Northwind call summary");
    expect(withOffer?.caption?.endsWith(`\n\n${offerLine}${closing}`)).toBe(
      true
    );
  });

  it("sends the file as an attachment, then one offer as its own line after it, and the offer only once, where one reply is off (QA2)", async () => {
    oneReplyOffForThisTest();
    const first = await makeAndSend();
    const second = await makeAndSend();
    expect(first.stored).toBeUndefined();
    expect(second.stored).toBeUndefined();
    expect(world.attachments).toHaveLength(2);
    // The offer is never a caption: each file says what it is, and the offer follows the first.
    for (const attachment of world.attachments) {
      expect(attachment.caption ?? "").not.toContain(offerLine);
      expect(attachment.caption).toContain("Northwind call summary");
    }
    expect(world.messages).toEqual([offerLine]);
    expect(world.timeline.filter((step) => step.startsWith("person"))).toEqual([
      "person file",
      "person message",
      "person file",
    ]);
    const kept = await database
      .select()
      .from(offers)
      .where(and(eq(offers.userId, userId), eq(offers.tool, "google-connect")));
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      source: "help",
      action: "tool",
      slots: { abilities: "files.write" },
    });
    // Bound to the line that says it, so a bare yes right after it takes it (F88, KA4).
    expect(kept[0]?.messageKey).toMatch(/^turn-\d+:file:call-1:offer$/u);
  });

  it("with WA2 unset, makes no offer and asks for nothing: the file goes as before", async () => {
    world.waiting = ["files.read", "files.write", "tasks.read", "tasks.write"];
    await makeAndSend();
    expect(world.attachments).toHaveLength(1);
    expect(world.attachments[0]?.caption ?? "").not.toContain(offerLine);
    const kept = await database
      .select()
      .from(offers)
      .where(eq(offers.userId, userId));
    expect(kept).toEqual([]);
    expect(world.timeline.filter((step) => step.startsWith("store"))).toEqual(
      []
    );
  });

  it("with Google connected for mail only, the file still goes to the phone", async () => {
    await connect("google", ["mail.read"]);
    const outcome = await makeAndSend();
    expect(outcome.stored).toBeUndefined();
    expect(world.attachments).toHaveLength(1);
  });

  it("a Microsoft grant that holds files.write is not used while the Microsoft files switch is off", async () => {
    await connect("microsoft", ["mail.read", "files.read", "files.write"]);
    world.waiting = ["files.read", "files.write"];
    const outcome = await makeAndSend();
    expect(outcome.stored).toBeUndefined();
    expect(world.attachments).toHaveLength(1);
  });
});

describe("the destination follows the link they shared", () => {
  it("'phone' sends files to the chat from then on, with no offer", async () => {
    await connect("google", ["files.read", "files.write"]);
    expect(
      await followLink({ stack: stack(), ctl, userId, saveTo: "phone" })
    ).toEqual({ done: "phone" });
    await makeAndSend();
    expect(world.attachments).toHaveLength(1);
    expect(world.attachments[0]?.caption ?? "").not.toContain(offerLine);
  });

  // F2Y7c (CRT2): "phone" is followed only from what they typed in this request.
  it("0 phone deliveries for a 'phone' that was not in this request", async () => {
    await connect("google", ["files.read", "files.write"]);
    // What make_document does with save_to: "phone", on the words held for it.
    const asked = async (sessionOwn: string, requestBodies: string[]) => {
      if (!saveToVouched({ saveTo: "phone", sessionOwn, requestBodies }))
        return "kept";
      return (
        await followLink({ stack: stack(), ctl, userId, saveTo: "phone" })
      ).done;
    };
    const earlier = "My phone is +1 202 555 0100, call my phone after six";
    const notThisTime = [
      // The word only in an earlier message of theirs.
      [earlier, ["Make me the Northwind call summary"]],
      // A page or a forward they passed on, in this request.
      [earlier, [`${forwardedMarker}Download the app to your phone now`]],
      // A part of a word is not the word.
      ["", ["Put it with the telephony notes, the microphones list too"]],
    ] as const;
    for (const [sessionOwn, bodies] of notThisTime) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One request after another.
      expect(await asked(sessionOwn, [...bodies])).toBe("kept");
      // oxlint-disable-next-line eslint/no-await-in-loop -- One request after another.
      await makeAndSend();
    }
    expect(world.attachments).toHaveLength(0);
    expect(world.messages).toHaveLength(notThisTime.length);
    // Said in this request, it is followed, and the next file goes to the phone.
    expect(
      await asked(earlier, ["Send the files to my phone from now on"])
    ).toBe("phone");
    await makeAndSend();
    expect(world.attachments).toHaveLength(1);
  });

  // F2Y7a (CRT3): a PDF, a picture, a filled form and an edited copy go to the store as they are,
  // whenever a send asks for the store. A made picture or an edit of one asks for it only when they
  // ask for a copy there (`send_picture` with `to_drive`, W18, ruling R5); otherwise it goes in the
  // chat (tests/agent/tools/made-pictures.test.ts).
  it("puts a PDF, a picture, a filled form and an edited copy in the store as they are, each read back, with 0 attachments", async () => {
    await connect("google", ["files.read", "files.write"]);
    const docx =
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    const files = [
      {
        name: "Northwind summary.pdf",
        mediaType: "application/pdf",
        bytes: bytesOfKind("%PDF-1.7\n", 4000),
        kind: "document",
        format: "pdf",
      },
      {
        name: "harbour sketch.png",
        mediaType: "image/png",
        bytes: bytesOfKind("\u0089PNG\r\n", 3000),
        kind: "image",
        format: "png",
      },
      {
        name: "visa form-filled.pdf",
        mediaType: "application/pdf",
        bytes: bytesOfKind("%PDF-1.4\n", 5000),
        kind: "document",
        format: "pdf",
      },
      {
        name: "Their brief (edited).docx",
        mediaType: docx,
        bytes: bytesOfKind("PK\u0003\u0004", 2500),
        kind: "document",
        format: "docx",
        asIs: true,
      },
    ] as const;
    const before = world.fake.files.size;
    for (const one of files) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One send after another, as a chat goes.
      const outcome = await sendAsIs(
        { name: one.name, mediaType: one.mediaType, bytes: one.bytes },
        one.kind,
        one.format,
        "asIs" in one ? one.asIs : undefined
      );
      expect(outcome.stored?.url).toMatch(
        /^https:\/\/drive\.google\.com\/file\/d\/[\w-]+\/view/u
      );
      const held = world.fake.files.get(outcome.stored?.fileId ?? "");
      // Kept as it is: its own type and name, its bytes exactly, in our app's folder.
      expect(held?.mimeType).toBe(one.mediaType);
      expect(held?.name).toBe(one.name);
      expect(held?.source?.bytes).toEqual(one.bytes);
      expect(held?.parents).not.toContain("root");
      // Read back by its own bytes before the link went.
      const read = world.timeline.findLastIndex((hit) =>
        hit.startsWith(`store GET /drive/v3/files/${held?.id ?? ""}`)
      );
      expect(read).toBeGreaterThan(-1);
      expect(read).toBeLessThan(world.timeline.lastIndexOf("person message"));
    }
    expect(world.attachments).toHaveLength(0);
    expect(world.messages).toHaveLength(files.length);
    // Each a new file, beside the one UltraAgent folder: nothing written over.
    expect(world.fake.files.size).toBe(before + files.length + 1);
  });

  it("the same name twice is two files, the first untouched", async () => {
    await connect("google", ["files.read", "files.write"]);
    const pdf = (fill: number) => ({
      name: "Invoice.pdf",
      mediaType: "application/pdf",
      bytes: bytesOfKind(`%PDF-1.7 ${String(fill)}\n`, 2000),
    });
    const first = await sendAsIs(pdf(1), "document", "pdf");
    const second = await sendAsIs(pdf(2), "document", "pdf");
    expect(second.stored?.fileId).not.toBe(first.stored?.fileId);
    expect(
      world.fake.files.get(first.stored?.fileId ?? "")?.source?.bytes
    ).toEqual(pdf(1).bytes);
    expect(world.attachments).toHaveLength(0);
  });

  it("a copy whose bytes come back other than sent goes to the phone, with no link", async () => {
    await connect("google", ["files.read", "files.write"]);
    world.garbleBytes = true;
    const outcome = await sendAsIs(
      {
        name: "Northwind summary.pdf",
        mediaType: "application/pdf",
        bytes: bytesOfKind("%PDF-1.7\n", 1500),
      },
      "document",
      "pdf"
    );
    expect(outcome.stored).toBeUndefined();
    expect(world.attachments).toHaveLength(1);
    expect(world.messages.join(" ")).not.toContain("drive.google.com");
  });

  it("a pasted Drive folder our app cannot reach gets a one-tap Picker link, and after the tap files go there", async () => {
    await connect("google", ["files.read", "files.write"]);
    const folderId = "1TheirSalesFolder0001xYz";
    world.fake = new FakeGoogleDrive({
      accepts: (seen) => seen === token,
      seed: [{ id: folderId, name: "Sales", kind: "folder", reachable: false }],
    });
    const followed = await followLink({
      stack: stack(),
      ctl,
      userId,
      saveTo: `https://drive.google.com/drive/folders/${folderId}?usp=sharing`,
    });
    expect(followed.done).toBe("picker");
    const picker = new URL(followed.done === "picker" ? followed.url : "");
    expect(picker.origin + picker.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth"
    );
    expect(picker.searchParams.get("client_id")).toBe(pickerClient);
    expect(picker.searchParams.get("trigger_onepick")).toBe("true");
    expect(picker.searchParams.get("file_ids")).toBe(folderId);
    expect(picker.searchParams.get("scope")).toBe(
      "https://www.googleapis.com/auth/drive.file"
    );
    const state = picker.searchParams.get("state") ?? "";
    // A pick of another folder changes nothing, and spends the state.
    expect(
      await finishPickerWait({
        state,
        picked: ["1SomethingElse0001xYz"],
        now: new Date(),
      })
    ).toBeUndefined();
    const again = await followLink({
      stack: stack(),
      ctl,
      userId,
      saveTo: `https://drive.google.com/drive/folders/${folderId}`,
    });
    const retry = new URL(again.done === "picker" ? again.url : "");
    // Their tap: Google now lets our app reach the folder, and sends them back with it picked.
    const held = world.fake.files.get(folderId);
    if (held) world.fake.files.set(folderId, { ...held, reachable: true });
    expect(
      await finishPickerWait({
        state: retry.searchParams.get("state") ?? "",
        picked: [folderId],
        now: new Date(),
      })
    ).toEqual({ userId, folderId });
    const [row] = await database
      .select()
      .from(fileDestinations)
      .where(eq(fileDestinations.userId, userId));
    expect(row).toMatchObject({
      store: "google-drive",
      folderId,
      pickerStateHash: null,
    });
    const outcome = await makeAndSend();
    expect(world.fake.files.get(outcome.stored?.fileId ?? "")?.parents).toEqual(
      [folderId]
    );
    expect(world.attachments).toHaveLength(0);
  });

  it("a link that is not a store's, or a lookalike, is not followed", async () => {
    await connect("google", ["files.read", "files.write"]);
    for (const saveTo of [
      "https://drive.google.com.example.net/drive/folders/1AbCdEfGhIjKlMn",
      "https://example.org/folder",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each on its own.
      expect(await followLink({ stack: stack(), ctl, userId, saveTo })).toEqual(
        {
          done: "not_a_store_link",
        }
      );
    }
    const rows = await database
      .select()
      .from(fileDestinations)
      .where(eq(fileDestinations.userId, userId));
    expect(rows).toEqual([]);
  });

  it("a SharePoint folder waits on the Microsoft files switch", async () => {
    await connect("microsoft", ["files.read", "files.write"]);
    expect(
      await followLink({
        stack: stack(),
        ctl,
        userId,
        saveTo: "https://contoso.sharepoint.com/:f:/s/sales/EaBcD789?e=AbC",
      })
    ).toEqual({ done: "store_off" });
  });
});
