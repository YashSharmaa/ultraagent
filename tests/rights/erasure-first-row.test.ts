/**
 * What the first line of a deletion is for. Everything after it is gone for good, and that it
 * happened is on the ledger or nowhere, so a ledger that cannot take the row stops it before it
 * starts. It stays approved and is tried again, and everything it would have taken is still there.
 */
import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type * as Database from "@db";
import { conversations, memoryDocuments } from "@db/schema/messaging";
import { rightsRequests } from "@db/schema/rights";
import { openRightsRequest, readErasureReceipt } from "@db/services/rights";
import { uploadPrefixOf } from "@agent/lib/media/uploads";
import { subjectHash } from "@shared/identity/subject-hash";
import {
  aPersonWhoUsedEverything,
  freshDatabase,
  tablesHolding,
} from "./fixtures";

const context = freshDatabase();
const { client, database } = context;

interface FarSide {
  ledgerDown: boolean;
  readonly required: string[];
  readonly vendorAsked: string[];
  readonly researchForgotten: string[];
  filesThere: readonly string[];
}

const far = vi.hoisted((): FarSide => ({
  ledgerDown: false,
  required: [],
  vendorAsked: [],
  researchForgotten: [],
  filesThere: [],
}));

vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  get db() {
    return database;
  },
}));

vi.mock("@compose/production", async () => {
  const { readAuditKeyring } = await import("@db/services/audit/keys");
  const { keyring } = readAuditKeyring(() => undefined, false);
  return {
    productionComposition: {
      ledger: {
        require: (event: { type: string }) => {
          far.required.push(event.type);
          return far.ledgerDown
            ? Promise.reject(new Error("The ledger is down."))
            : Promise.resolve();
        },
        record: () => Promise.resolve(true),
        forgetSubject: () => Promise.resolve(),
      },
      source: {
        effective: async () => {
          const { default: plane } = await import("@config/control-plane");
          return { plane };
        },
      },
      telemetry: {
        newTraceId: () => "0".repeat(32),
        span: () => undefined,
        metric: () => undefined,
      },
      world: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane, catalog: new Map() };
      },
      forgetResearchOf: (subject: string) => {
        far.researchForgotten.push(subject);
      },
      stackFor: () => ({
        available: () => Promise.resolve(true),
        // The erasure reads the store as a deletion does (A2G3): the same store here.
        get blobForDeletion() {
          return this.blob;
        },
        blob: {
          // What a session's end takes before this gets to it.
          list: (prefix: string) =>
            Promise.resolve(
              far.filesThere.filter((file) => file.startsWith(prefix))
            ),
          deletePrefix: () => Promise.resolve(0),
        },
      }),
    },
    ledgerJobs: {},
    ledgerKeyring: () => keyring,
  };
});

vi.mock("@agent/subagents/browser-agent/lib/vendor-erasure", () => ({
  eraseBrowserVendorData: () => {
    far.vendorAsked.push("asked");
    return Promise.resolve({ failed: [] });
  },
  deleteBrowserImages: () => Promise.resolve(),
}));

const { runDueErasures } = await import("@agent/lib/rights/erasure");

const word = "firstrowword";
let people = 0;
let person = "";

async function anApprovedDeletion() {
  people += 1;
  person = `first-row-person-${String(people)}`;
  const subject = `subject-of-${person}`;
  const { userId, workspaceId } = await aPersonWhoUsedEverything(context, {
    externalId: person,
    word,
    subjectHash: subject,
  });
  const openedAt = new Date();
  return openRightsRequest(database, {
    kind: "erase",
    status: "approved",
    subjectHash: subject,
    userId,
    workspaceId,
    channel: "simulator",
    market: "us",
    providerConversationId: `thread-${person}`,
    openedAt,
    timer: {
      dueAt: null,
      words: "soon",
      source: undefined,
      targetAt: openedAt.getTime() + 864e5,
      alertAt: openedAt.getTime() + 864e5,
    },
  });
}

beforeAll(async () => {
  await context.migrated();
});

beforeEach(async () => {
  far.ledgerDown = false;
  far.required.length = 0;
  far.vendorAsked.length = 0;
  far.researchForgotten.length = 0;
  far.filesThere = [];
  await client.exec(
    `TRUNCATE "user", workspaces, memory_documents, rights_requests CASCADE;`
  );
});

afterAll(async () => {
  await client.close();
});

describe("a receipt for a deletion", () => {
  it("counts the files that were there, though a session's end took them first", async () => {
    const id = await anApprovedDeletion();
    const [{ conversationId } = { conversationId: "" }] = await database
      .select({ conversationId: conversations.id })
      .from(conversations)
      .where(eq(conversations.providerConversationId, `thread-${person}`));
    far.filesThere = [
      `${uploadPrefixOf(conversationId)}/one.jpg`,
      `${uploadPrefixOf(conversationId)}/two.pdf`,
    ];
    expect(
      await runDueErasures({ end: () => Promise.resolve(), onlyId: id })
    ).toBe(1);
    const receipt = await readErasureReceipt(database, id);
    expect(receipt?.body.deleted).toContainEqual({
      class: "attachments",
      count: 2,
    });
  });
});

describe("a deletion when the ledger cannot take its row", () => {
  it("does not start, and everything it would have taken is still there", async () => {
    far.ledgerDown = true;
    const id = await anApprovedDeletion();
    const ended: string[] = [];
    const done = await runDueErasures({
      end: (_channel, conversationId) => {
        ended.push(conversationId);
        return Promise.resolve();
      },
      onlyId: id,
    });
    expect(done).toBe(0);
    expect(far.required).toEqual(["erasure.started"]);
    expect(ended).toEqual([]);
    expect(far.vendorAsked).toEqual([]);
    expect(await tablesHolding(client, word)).toEqual(
      expect.arrayContaining(["conversation_messages", "memory_documents"])
    );
    const [row] = await database
      .select({ status: rightsRequests.status })
      .from(rightsRequests)
      .where(eq(rightsRequests.id, id));
    expect(row?.status).toBe("approved");
  });

  it("goes ahead once it can", async () => {
    const id = await anApprovedDeletion();
    await runDueErasures({
      end: () => Promise.resolve(),
      onlyId: id,
    });
    expect(far.required[0]).toBe("erasure.started");
    expect(far.vendorAsked).toEqual(["asked"]);
    // Their cached searches and pages in this process go too, under the asking handle and the
    // hash of every chat of theirs (finding 225).
    expect(far.researchForgotten.toSorted()).toEqual(
      [`subject-of-${person}`, subjectHash("simulator", person)].toSorted()
    );
    expect(
      await database
        .select()
        .from(memoryDocuments)
        .where(eq(memoryDocuments.key, `memory-${person}`))
    ).toEqual([]);
  });
});
