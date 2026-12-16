/**
 * The deletion itself puts itself on the list kept outside the database (decisions RBA3, RBV7):
 * the real erasure path, with a write-once store on this machine, writes one signed entry holding
 * the request's ids and keyed hashes and nothing of the person's, once however often it is run; and
 * with no store it still finishes, counted as the `erasure list` failure place, for the nightly
 * `rights erasure-list ship` to fill in.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import type * as Trace from "@agent/lib/messaging/trace";
import controlPlane from "@config/control-plane";
import { erasureListPrefix } from "@core/rights/erasure-list";
import { openRightsRequest, readErasureReceipt } from "@db/services/rights";
import { localFileAnchorDefinition } from "@adapters/anchor/local-file/definition";
import { aPersonWhoUsedEverything, freshDatabase } from "./fixtures";

const context = freshDatabase();
const { client, database } = context;

interface Store {
  dir: string;
  serves: boolean;
  readonly failures: string[];
}

const store = vi.hoisted((): Store => ({
  dir: "",
  serves: true,
  failures: [],
}));

vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  get db() {
    return database;
  },
}));

vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<typeof Trace>()),
  logFailure: (where: string) => {
    store.failures.push(where);
  },
}));

vi.mock("@compose/production", async () => {
  const { readAuditKeyring } = await import("@db/services/audit/keys");
  const { keyring } = readAuditKeyring(() => undefined, false);
  return {
    productionComposition: {
      ledger: {
        require: () => Promise.resolve(),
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
      forgetResearchOf: () => undefined,
      anchor: () =>
        Promise.resolve(
          store.serves
            ? {
                adapter: "local-file",
                port: localFileAnchorDefinition.create({
                  env: { AUDIT_ANCHOR_DIR: store.dir },
                  fetch,
                  now: Date.now,
                  routeFor: () => ({ model: "unused" }),
                }),
              }
            : undefined
        ),
      stackFor: () => ({
        available: () => Promise.resolve(true),
        // The erasure reads the store as a deletion does (A2G3): the same store here.
        get blobForDeletion() {
          return this.blob;
        },
        blob: {
          list: () => Promise.resolve([]),
          deletePrefix: () => Promise.resolve(0),
        },
      }),
    },
    ledgerJobs: {},
    ledgerKeyring: () => keyring,
  };
});

vi.mock("@agent/subagents/browser-agent/lib/vendor-erasure", () => ({
  eraseBrowserVendorData: () => Promise.resolve({ failed: [] }),
  deleteBrowserImages: () => Promise.resolve(),
}));

const { runDueErasures } = await import("@agent/lib/rights/erasure");

const word = "listwriteword";
let people = 0;

async function anApprovedDeletion() {
  people += 1;
  const externalId = `list-write-person-${String(people)}`;
  // A keyed hash's shape, as the door writes one.
  const subject = createHash("sha256")
    .update(externalId)
    .digest("hex")
    .slice(0, 32);
  const { userId } = await aPersonWhoUsedEverything(context, {
    externalId,
    word,
    subjectHash: subject,
  });
  const openedAt = new Date();
  const id = await openRightsRequest(database, {
    kind: "erase",
    status: "approved",
    subjectHash: subject,
    userId,
    workspaceId: (
      await import("@shared/identity/access-scope")
    ).accessScopeForUser(`better-auth:${userId}`).workspaceId,
    channel: "simulator",
    market: "us",
    providerConversationId: `thread-${externalId}`,
    openedAt,
    timer: {
      dueAt: null,
      words: "soon",
      source: undefined,
      targetAt: openedAt.getTime() + 864e5,
      alertAt: openedAt.getTime() + 864e5,
    },
  });
  return { id, externalId, userId };
}

function entries() {
  const folder = join(store.dir, erasureListPrefix(controlPlane.cell.id));
  let names: string[];
  try {
    names = readdirSync(folder).toSorted();
  } catch {
    names = [];
  }
  return names.map((name) => readFileSync(join(folder, name), "utf8"));
}

beforeAll(async () => {
  await context.migrated();
});

beforeEach(async () => {
  if (store.dir) rmSync(store.dir, { recursive: true, force: true });
  store.dir = mkdtempSync(join(tmpdir(), "erasure-list-write-"));
  store.serves = true;
  store.failures.length = 0;
  await client.exec(
    `TRUNCATE "user", workspaces, memory_documents, rights_requests CASCADE;`
  );
});

afterAll(async () => {
  rmSync(store.dir, { recursive: true, force: true });
  await client.close();
});

describe("a deletion and the list outside the database", () => {
  it("writes one signed entry with its ids and nothing of theirs, once", async () => {
    const { id, externalId, userId } = await anApprovedDeletion();
    expect(
      await runDueErasures({ end: () => Promise.resolve(), onlyId: id })
    ).toBe(1);
    expect(await readErasureReceipt(database, id)).toBeDefined();
    const written = entries();
    expect(written).toHaveLength(1);
    const [entry = ""] = written;
    expect(JSON.parse(entry)).toMatchObject({
      body: { seq: 0, requestId: id, receiptId: id, userId, market: "us" },
    });
    expect(entry).not.toContain(externalId);
    expect(entry).not.toContain(word);
    expect(store.failures).not.toContain("erasure list");
    // Run again, it finds nothing due and writes nothing twice.
    await runDueErasures({ end: () => Promise.resolve(), onlyId: id });
    expect(entries()).toHaveLength(1);
  });

  it("finishes the deletion with no store, and counts that the list was not written", async () => {
    store.serves = false;
    const { id } = await anApprovedDeletion();
    expect(
      await runDueErasures({ end: () => Promise.resolve(), onlyId: id })
    ).toBe(1);
    expect(await readErasureReceipt(database, id)).toBeDefined();
    expect(entries()).toEqual([]);
    expect(store.failures).toContain("erasure list");
  });
});
