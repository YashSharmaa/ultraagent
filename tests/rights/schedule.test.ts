/**
 * The schedule run against real SQL with real queries: what is past its time goes, what is not
 * stays, a law's floor moves it instead of losing it, a legal hold outranks all of it, and each
 * batch leaves one row on the ledger with a class and a count and no words at all.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import { auditEndsAt } from "@core/rights/retention";
import type { RetentionFloor } from "@core/rights/retention";
import { auditEvents } from "@db/schema/audit";
import { readAuditKeyring } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { releaseLegalHold, setLegalHold } from "@db/services/audit/retention";
import { clearWordsOfEndedJobs } from "@db/services/retention";
import {
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  readConversationTurn,
} from "@db/services/messaging";
import { retentionQueries } from "@db/services/retention-queries";
import {
  conversationMessages,
  conversations,
  conversationTurns,
  memoryDocuments,
} from "@db/schema/messaging";
import { statutoryHolds } from "@db/schema/rights";
import { scheduledAgentJobs, scheduledAgentRuns } from "@db/schema/schedules";
import type { AuditLedger } from "@compose/ledger";
import type { TelemetryHub } from "@compose/telemetry";
import {
  longerTracesOf,
  runRetentionSchedule,
} from "@compose/retention-schedule";
import {
  aPersonWhoUsedEverything,
  countRows,
  freshDatabase,
  tablesHolding,
} from "./fixtures";

const context = freshDatabase();
const { client, database } = context;
const dayMs = 24 * 60 * 60 * 1000;

const { privateKey } = generateKeyPairSync("ed25519");
const { keyring } = readAuditKeyring(
  (name) =>
    ({
      AUDIT_MASTER_KEY: randomBytes(32).toString("base64"),
      AUDIT_SIGNING_KEY: privateKey
        .export({ format: "der", type: "pkcs8" })
        .subarray(-32)
        .toString("base64"),
    })[name],
  false
);

interface LedgerRow {
  readonly type: string;
  readonly market?: string | undefined;
  readonly reasonCode?: string | undefined;
  readonly itemCount?: number | undefined;
  readonly policyVersion?: string | undefined;
  readonly subject?: string | undefined;
}

const written: LedgerRow[] = [];
const ledger: AuditLedger = {
  record: (event) => {
    written.push(event);
    return Promise.resolve(true);
  },
  require: () => Promise.resolve(),
  forgetSubject: () => Promise.resolve(),
  traceRef: () => undefined,
};

interface StoredFile {
  readonly key: string;
  readonly modifiedAt: number;
}
const stored: StoredFile[] = [];
const blob = {
  list: (prefix: string) =>
    Promise.resolve(stored.filter(({ key }) => key.startsWith(prefix))),
  delete: (key: string) => {
    const at = stored.findIndex((file) => file.key === key);
    if (at !== -1) stored.splice(at, 1);
    return Promise.resolve();
  },
};

const ended: { channel: string; conversationId: string }[] = [];
/** The points the schedule records, as the telemetry hub hears them. */
const points: {
  name: string;
  value: number;
  labels: Parameters<TelemetryHub["metric"]>[2];
}[] = [];

function run(
  at: number,
  options: {
    readonly plane?: ControlPlane;
    readonly deleteBrowserImages?: (paths: readonly string[]) => Promise<void>;
    readonly heldAttachmentPrefixes?: () => Promise<readonly string[]>;
    readonly queries?: ReturnType<typeof retentionQueries>;
  } = {}
) {
  return runRetentionSchedule({
    plane: options.plane ?? controlPlane,
    policyVersion: "policy-1",
    queries: options.queries ?? retentionQueries(database),
    // SAFETY: the schedule only reaches for `blob` and a point, and this holds those parts of it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A fake store at the port's edge.
    composition: {
      stackFor: () => ({ blob }),
      telemetry: {
        metric: ((name, value, labels) => {
          points.push({ name, value, labels });
        }) satisfies TelemetryHub["metric"],
      },
    } as never,
    ledger,
    keyring,
    now: () => at,
    endSession: (channel, conversationId) => {
      ended.push({ channel, conversationId });
      return Promise.resolve();
    },
    sleep: () => Promise.resolve(),
    deleteBrowserImages: options.deleteBrowserImages,
    heldAttachmentPrefixes: options.heldAttachmentPrefixes,
  });
}

async function age(conversationId: string, days: number) {
  await client.query(
    `UPDATE conversation_messages SET created_at = now() - make_interval(days => $2) WHERE conversation_id = $1`,
    [conversationId, days]
  );
  await client.query(
    `UPDATE conversation_turns SET created_at = now() - make_interval(days => $2) WHERE conversation_id = $1`,
    [conversationId, days]
  );
}

function startedAlready(floor: RetentionFloor) {
  return { ...floor, from: "2026-01-01" };
}

/** The one thing a test has to bring forward, since the clock cannot be moved here. */
function indiaWithItsFloorStarted(): ControlPlane {
  const market = controlPlane.markets.in;
  if (!market) throw new Error("There is no India in the config.");
  const started = {
    ...market,
    retention: {
      ...market.retention,
      floors: market.retention.floors.map(startedAlready),
    },
  };
  return {
    ...controlPlane,
    markets: { ...controlPlane.markets, in: started },
  };
}

function endsAtInMarket(
  market: string | undefined,
  at: number,
  tierEnd: number
) {
  return auditEndsAt(
    market === undefined ? undefined : controlPlane.markets[market]?.retention,
    at,
    tierEnd
  );
}

function oldFile() {
  return Date.now() - 25 * 60 * 60 * 1000;
}

function recentFile() {
  return Date.now() - 23 * 60 * 60 * 1000;
}

const rowsFor = (retentionClass: string) =>
  written.filter(
    (row) =>
      row.type === "retention.purge_ran" && row.reasonCode === retentionClass
  );

beforeAll(async () => {
  await context.migrated();
});

beforeEach(async () => {
  await client.exec(`
    TRUNCATE "user", workspaces, memory_documents, statutory_holds, audit_legal_holds,
      consent_records, rights_requests, audit_subjects, audit_subject_keys CASCADE;
  `);
  written.length = 0;
  stored.length = 0;
  ended.length = 0;
});

afterAll(async () => {
  await client.close();
});

describe("messages at the market's limit", () => {
  it("stay a day short of it, and leave at it, with one row on the ledger saying how many", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "a",
      word: "walnutword",
    });
    await age(person.conversationId, 89);
    await run(Date.now());
    expect(await tablesHolding(client, "walnutword")).toContain(
      "conversation_messages"
    );
    expect(rowsFor("messages")).toEqual([]);

    await age(person.conversationId, 91);
    await run(Date.now());
    const left = await database
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, person.conversationId));
    expect(left).toEqual([]);
    expect(rowsFor("messages")).toEqual([
      expect.objectContaining({
        market: "us",
        itemCount: 1,
        policyVersion: "policy-1",
      }),
    ]);
  });

  it("do not take a newer person with them", async () => {
    const old = await aPersonWhoUsedEverything(context, {
      externalId: "b",
      word: "oldword",
    });
    await aPersonWhoUsedEverything(context, {
      externalId: "c",
      word: "newword",
    });
    await age(old.conversationId, 91);
    await run(Date.now());
    expect(await tablesHolding(client, "newword")).toContain(
      "conversation_messages"
    );
  });

  it("note when they last said something, because idle time outlives the words", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "d",
      word: "x1",
    });
    await age(person.conversationId, 100);
    await run(Date.now());
    const [row] = await database
      .select({ at: conversations.lastInboundAt })
      .from(conversations)
      .where(eq(conversations.id, person.conversationId));
    expect(row?.at).not.toBeNull();
    expect(Date.now() - (row?.at?.getTime() ?? 0)).toBeGreaterThan(99 * dayMs);
  });

  it("leave a send still owed where it is", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "e",
      word: "owedword",
    });
    await age(person.conversationId, 91);
    await database
      .update(conversationMessages)
      .set({ status: "deferred" })
      .where(eq(conversationMessages.conversationId, person.conversationId));
    await run(Date.now());
    expect(await tablesHolding(client, "owedword")).toContain(
      "conversation_messages"
    );
  });

  it("take the turn's timing along", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "f",
      word: "x2",
    });
    await age(person.conversationId, 91);
    await run(Date.now());
    expect(
      await database
        .select()
        .from(conversationTurns)
        .where(eq(conversationTurns.conversationId, person.conversationId))
    ).toEqual([]);
    expect(rowsFor("turns")).toHaveLength(1);
  });

  it("put no word of anything on the ledger", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "g",
      word: "neverword",
    });
    await age(person.conversationId, 91);
    await run(Date.now());
    expect(JSON.stringify(written)).not.toContain("neverword");
    expect(written.length).toBeGreaterThan(0);
  });
});

describe("a floor in force at purge time", () => {
  const india = indiaWithItsFloorStarted();

  it("seals what leaves the live table, with no words readable, until a year from when it was said", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "h",
      word: "sealedword",
      market: "in",
    });
    await age(person.conversationId, 91);
    await run(Date.now(), { plane: india });
    const left = await tablesHolding(client, "sealedword");
    expect(left).not.toContain("conversation_messages");
    expect(left).not.toContain("statutory_holds");
    expect(rowsFor("statutory_hold_sealed")).toHaveLength(1);
    const [held] = await database.select().from(statutoryHolds);
    expect(held?.market).toBe("in");
    expect(held?.heldUntil.getTime()).toBeGreaterThan(Date.now() + 270 * dayMs);
    expect(held?.heldUntil.getTime()).toBeLessThan(Date.now() + 280 * dayMs);
  });

  it("then ends it on its date, and says so", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "i",
      word: "x3",
      market: "in",
    });
    await age(person.conversationId, 91);
    await run(Date.now(), { plane: india });
    await run(Date.now() + 276 * dayMs, { plane: india });
    expect(
      await countRows(client, "SELECT count(*) AS n FROM statutory_holds")
    ).toBe(0);
    expect(rowsFor("statutory_hold")).toHaveLength(1);
  });

  it("does nothing yet, on the date the file says it has not started", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "j",
      word: "x4",
      market: "in",
    });
    await age(person.conversationId, 91);
    await run(Date.parse("2027-05-01T00:00:00Z"));
    expect(
      await countRows(client, "SELECT count(*) AS n FROM statutory_holds")
    ).toBe(0);
    expect(rowsFor("messages").length).toBeGreaterThan(0);
  });
});

describe("a legal hold on someone", () => {
  it("keeps all of theirs past any limit, and nobody else's", async () => {
    const held = await aPersonWhoUsedEverything(context, {
      externalId: "k",
      word: "heldword",
      subjectHash: undefined,
    });
    const free = await aPersonWhoUsedEverything(context, {
      externalId: "l",
      word: "freeword",
    });
    // The hold names a subject by the same hash the ledger does.
    const { subjectHash } = await import("@shared/identity/subject-hash");
    const subject = subjectHash("simulator", "k");
    await appendAuditEvent(
      database,
      {
        type: "consent.recorded",
        actor: { kind: "system" },
        subject,
      },
      { keyring, now: Date.now }
    );
    await setLegalHold(database, {
      subjectHash: subject,
      reasonCode: "matter",
    });
    await age(held.conversationId, 400);
    await age(free.conversationId, 400);
    await client.query(
      `UPDATE browser_traces SET started_at = now() - interval '400 days'`
    );
    await client.query(
      `UPDATE chats SET updated_at = now() - interval '400 days'`
    );
    await client.query(
      `UPDATE memory_documents SET content = '1: gone [until 2020-01-01]' WHERE workspace_id = $1`,
      [held.workspaceId]
    );

    await run(Date.now());

    const stillThere = await tablesHolding(client, "heldword");
    expect(stillThere).toEqual(
      expect.arrayContaining([
        "browser_traces",
        "chats",
        "conversation_messages",
      ])
    );
    expect(
      await database
        .select()
        .from(memoryDocuments)
        .where(eq(memoryDocuments.workspaceId, held.workspaceId))
    ).toEqual([
      expect.objectContaining({ content: "1: gone [until 2020-01-01]" }),
    ]);
    expect(await tablesHolding(client, "freeword")).not.toContain(
      "conversation_messages"
    );
    expect(await tablesHolding(client, "freeword")).not.toContain(
      "browser_traces"
    );
  });
});

describe("files", () => {
  it("go after 24 hours, from each place a person's file can be", async () => {
    stored.push(
      { key: "uploads/a/one", modifiedAt: oldFile() },
      { key: "attachments/b/two", modifiedAt: oldFile() },
      { key: "uploads/a/fresh", modifiedAt: recentFile() },
      { key: "something-else/three", modifiedAt: oldFile() }
    );
    const { purged } = await run(Date.now());
    expect(stored.map(({ key }) => key)).toEqual([
      "uploads/a/fresh",
      "something-else/three",
    ]);
    expect(purged.attachments).toBeGreaterThanOrEqual(2);
  });

  // PT12: the published row says a file is gone within its hours and one nightly pass. Planted as
  // a store an older release left, one run a day apart takes each file by its second night, and
  // the round changed no deletion, so the first run takes nothing the old one would have left.
  it("are gone within the market's hours and one nightly pass, counted on a planted store", async () => {
    const hourMs = 3_600_000;
    const first = Date.now();
    const hours = controlPlane.markets.us?.retention.attachmentHours ?? 24;
    const arrived = (ago: number) => first - ago * hourMs;
    stored.push(
      { key: "uploads/a/just-after-a-pass", modifiedAt: arrived(hours - 1) },
      { key: "uploads/a/past-its-hours", modifiedAt: arrived(hours + 1) },
      { key: "uploads/a/nearly-two-days", modifiedAt: arrived(hours + 23) }
    );
    const firstRun = await run(first);
    expect(firstRun.purged.attachments).toBe(2);
    expect(stored.map(({ key }) => key)).toEqual([
      "uploads/a/just-after-a-pass",
    ]);
    // The next night, a day on: the one left is gone, at most hours + 24 after it arrived.
    await run(first + 24 * hourMs);
    expect(stored).toEqual([]);
  });

  it("stay if a legal hold keeps them, by the names they are stored under", async () => {
    stored.push(
      { key: "uploads/held/one", modifiedAt: oldFile() },
      { key: "uploads/free/two", modifiedAt: oldFile() }
    );
    await run(Date.now(), {
      heldAttachmentPrefixes: () => Promise.resolve(["uploads/held"]),
    });
    expect(stored.map(({ key }) => key)).toEqual(["uploads/held/one"]);
  });
});

describe("a legal hold on one person, with files (findings 87 and 88)", () => {
  /** A person on hold, by the hash the ledger names them under. */
  async function heldPerson(externalId: string) {
    const person = await aPersonWhoUsedEverything(context, {
      externalId,
      word: `${externalId}word`,
    });
    const { subjectHash } = await import("@shared/identity/subject-hash");
    const subject = subjectHash("simulator", externalId);
    await appendAuditEvent(
      database,
      { type: "consent.recorded", actor: { kind: "system" }, subject },
      { keyring, now: Date.now }
    );
    await setLegalHold(database, {
      subjectHash: subject,
      reasonCode: "matter",
    });
    return person;
  }

  it("keeps an expired made file of a held person, row and bytes (finding 87)", async () => {
    const person = await heldPerson("held-made");
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO made_files (conversation_id, user_id, market, kind, format, title, name, media_type, blob_key, bytes, expires_at)
       VALUES ($1, $2, 'us', 'page', 'html', 'kept page', 'page.html', 'text/html', 'made/held/one', 4, now() - interval '1 day')
       RETURNING id`,
      [person.conversationId, person.userId]
    );
    await run(Date.now());
    const { rows: left } = await client.query(
      `SELECT 1 FROM made_files WHERE id = $1`,
      [rows[0]?.id]
    );
    expect(left, "a held person's file was purged").toHaveLength(1);
  });

  it("deletes no upload while a hold stands and no hold list was given (finding 88)", async () => {
    await heldPerson("held-upload");
    stored.push(
      { key: "uploads/someone/one", modifiedAt: oldFile() },
      { key: "attachments/someone/two", modifiedAt: oldFile() }
    );
    await run(Date.now(), { heldAttachmentPrefixes: undefined });
    expect(
      stored.map(({ key }) => key),
      "files went with no way to know whose a hold keeps"
    ).toEqual(["uploads/someone/one", "attachments/someone/two"]);
  });
});

describe("a hold's held/ copies (C3F7)", () => {
  /** A person on hold, as the ledger names them. */
  async function onHold(externalId: string) {
    await aPersonWhoUsedEverything(context, {
      externalId,
      word: `${externalId}word`,
    });
    const { subjectHash } = await import("@shared/identity/subject-hash");
    const subject = subjectHash("simulator", externalId);
    await appendAuditEvent(
      database,
      { type: "consent.recorded", actor: { kind: "system" }, subject },
      { keyring, now: Date.now }
    );
    await setLegalHold(database, {
      subjectHash: subject,
      reasonCode: "matter",
    });
  }

  it("lets a copy go once no hold still standing covers it, and never an original", async () => {
    stored.push(
      { key: "held/uploads/released/a", modifiedAt: oldFile() },
      { key: "uploads/released/a", modifiedAt: recentFile() },
      { key: "held/uploads/still-held/b", modifiedAt: oldFile() },
      { key: "held/workspaces/still-held-x/c", modifiedAt: oldFile() }
    );
    await run(Date.now(), {
      heldAttachmentPrefixes: () =>
        Promise.resolve(["uploads/still-held", "workspaces/still-held-x"]),
    });
    expect(stored.map(({ key }) => key)).toEqual([
      "uploads/released/a",
      "held/uploads/still-held/b",
      "held/workspaces/still-held-x/c",
    ]);
  });

  it("deletes no copy when what a hold keeps cannot be read", async () => {
    stored.push({ key: "held/uploads/someone/a", modifiedAt: oldFile() });
    await expect(
      run(Date.now(), {
        heldAttachmentPrefixes: () =>
          Promise.reject(new Error("The holds could not be read.")),
      })
    ).rejects.toThrow("The holds could not be read.");
    await run(Date.now(), { heldAttachmentPrefixes: undefined });
    expect(stored.map(({ key }) => key)).toEqual(["held/uploads/someone/a"]);
  });

  it("deletes no copy when a hold stands and its list names nothing", async () => {
    await onHold("held-copy-empty");
    stored.push({ key: "held/uploads/someone/a", modifiedAt: oldFile() });
    await run(Date.now(), {
      heldAttachmentPrefixes: () => Promise.resolve([]),
    });
    expect(
      stored.map(({ key }) => key),
      "an empty list read as no holds took a copy a hold keeps"
    ).toEqual(["held/uploads/someone/a"]);
  });
});

// C3V8 (cold verifier c1): a hold with no subject holds everything, and names no account, so the
// accounts' list is empty while it stands. Read as "no holds", that list let every copy go.
describe("a hold on everything and the held/ copies (C3F7)", () => {
  it("deletes no copy while a hold on everything stands, whatever the list names", async () => {
    const hold = await setLegalHold(database, { reasonCode: "everything" });
    if (hold === undefined) throw new Error("No hold was placed.");
    try {
      stored.push(
        { key: "held/uploads/someone/a", modifiedAt: oldFile() },
        { key: "held/uploads/another/b", modifiedAt: oldFile() }
      );
      await run(Date.now(), {
        heldAttachmentPrefixes: () => Promise.resolve([]),
      });
      await run(Date.now(), {
        heldAttachmentPrefixes: () => Promise.resolve(["uploads/another"]),
      });
      expect(
        stored.map(({ key }) => key),
        "a copy went while a hold on everything stood"
      ).toEqual(["held/uploads/someone/a", "held/uploads/another/b"]);
    } finally {
      await releaseLegalHold(database, hold, new Date());
    }
  });
});

describe("a Link sign-in nobody finished (finding 317)", () => {
  it("goes once it has expired, and one still open stays", async () => {
    const { randomUUID } = await import("node:crypto");
    const lapsed = `link-eve:${JSON.stringify(["user-a", randomUUID()])}`;
    const open = `link-eve:${JSON.stringify(["user-b", randomUUID()])}`;
    await client.query(
      `INSERT INTO verification (id, identifier, value, "expiresAt") VALUES
         ($1, $2, 'https://app.example/eve/v1/connections/link', now() - interval '1 minute'),
         ($3, $4, 'https://app.example/eve/v1/connections/link', now() + interval '10 minutes')`,
      [randomUUID(), lapsed, randomUUID(), open]
    );
    await run(Date.now());
    const { rows } = await client.query<{ identifier: string }>(
      `SELECT identifier FROM verification WHERE identifier LIKE 'link-eve:%'`
    );
    expect(
      rows.map(({ identifier }) => identifier),
      "an ended Link attempt was kept"
    ).toEqual([open]);
  });
});

describe("what a browser worker captured", () => {
  async function capture(externalId: string, days: number) {
    const person = await aPersonWhoUsedEverything(context, {
      externalId,
      word: `img${externalId}`,
    });
    await client.query(
      `UPDATE browser_image_artifacts SET created_at = now() - make_interval(days => $2) WHERE workspace_id = $1`,
      [person.workspaceId, days]
    );
    return person;
  }

  it("goes at 7 days, bytes first and then the row that says where they are", async () => {
    await capture("m", 8);
    await capture("n", 6);
    const asked: string[] = [];
    await run(Date.now(), {
      deleteBrowserImages: (paths) => {
        asked.push(...paths);
        return Promise.resolve();
      },
    });
    expect(asked).toEqual(["browser-images/m"]);
    expect(
      await countRows(
        client,
        "SELECT count(*) AS n FROM browser_image_artifacts"
      )
    ).toBe(1);
    expect(rowsFor("screenshots")).toEqual([
      expect.objectContaining({ itemCount: 1, market: "us" }),
    ]);
  });

  it("keeps the row when the store is down, so the next run still knows where the bytes are", async () => {
    await capture("o", 8);
    await run(Date.now(), {
      deleteBrowserImages: () => Promise.reject(new Error("store is down")),
    });
    expect(
      await countRows(
        client,
        "SELECT count(*) AS n FROM browser_image_artifacts"
      )
    ).toBe(1);
    expect(rowsFor("screenshots")).toEqual([]);
  });
});

describe("memory", () => {
  it("loses a fact the morning after its last day, and keeps every other", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "p",
      word: "x5",
    });
    await database
      .update(memoryDocuments)
      .set({
        content:
          "<!-- eve-memory-file-v1 lastAllocatedIndex=2 -->\n1: for good\n2: in lisbon [until 2026-03-20]",
      })
      .where(eq(memoryDocuments.workspaceId, person.workspaceId));
    await run(Date.parse("2026-03-20T12:00:00Z"));
    const on = await database.select().from(memoryDocuments);
    expect(on[0]?.content).toContain("lisbon");
    await run(Date.parse("2026-03-21T12:00:00Z"));
    const after = await database.select().from(memoryDocuments);
    expect(after[0]?.content).not.toContain("lisbon");
    expect(after[0]?.content).toContain("for good");
    expect(rowsFor("memory_ended")).toEqual([
      expect.objectContaining({ itemCount: 1 }),
    ]);
  });

  // A moment never raised, by a follow-up or a turn of theirs, that runs out is counted as a point
  // with its market and nothing else; one marked done is not (EQ62, decision EQ70).
  it("counts a moment that ran out unraised, by market, and not one that was done", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "moment-ran-out",
      word: "mro7",
    });
    points.length = 0;
    // Whose memory it is, as the person's workspace says (`ownerOfMemory`).
    await client.query(
      `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`,
      [person.workspaceId, person.owner]
    );
    await database
      .update(memoryDocuments)
      .set({
        content:
          "<!-- eve-memory-file-v1 lastAllocatedIndex=3 -->\n1: for good\n2: [moment 2026-03-18 interview] job interview [until 2026-03-20]\n3: [moment 2026-03-18 launch done] the launch [until 2026-03-20]",
      })
      .where(eq(memoryDocuments.workspaceId, person.workspaceId));
    await run(Date.parse("2026-03-21T12:00:00Z"));
    const after = await database.select().from(memoryDocuments);
    expect(after[0]?.content).not.toContain("interview");
    expect(points).toEqual([
      {
        name: "eq.moment",
        value: 1,
        labels: { market: "us", outcome: "expired" },
      },
    ]);
  });

  it("goes 12 months after the last thing someone said, measured even when the words have gone", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "q",
      word: "idleword",
    });
    await client.query(
      `DELETE FROM conversation_messages WHERE conversation_id = $1`,
      [person.conversationId]
    );
    await client.query(
      `UPDATE conversations SET last_inbound_at = now() - interval '11 months', created_at = now() - interval '2 years' WHERE id = $1`,
      [person.conversationId]
    );
    await run(Date.now());
    expect(await tablesHolding(client, "idleword")).toContain(
      "memory_documents"
    );
    await client.query(
      `UPDATE conversations SET last_inbound_at = now() - interval '13 months' WHERE id = $1`,
      [person.conversationId]
    );
    await run(Date.now());
    expect(await tablesHolding(client, "idleword")).not.toContain(
      "memory_documents"
    );
    // The account stays: it holds how to reach them and what they agreed to.
    expect(
      await countRows(
        client,
        `SELECT count(*) AS n FROM conversations WHERE id = '${person.conversationId}'`
      )
    ).toBe(1);
  });
});

describe("memory, when one thread has gone quiet and another has not", () => {
  it("stays for someone still writing, however old their other thread is", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "two-threads",
      word: "twothreadsword",
    });
    await client.query(
      `DELETE FROM conversation_messages WHERE conversation_id = $1`,
      [person.conversationId]
    );
    await client.query(
      `UPDATE conversations SET last_inbound_at = now() - interval '400 days', created_at = now() - interval '2 years' WHERE id = $1`,
      [person.conversationId]
    );
    const fresh = await database
      .insert(conversations)
      .values({
        channel: "simulator",
        providerConversationId: "thread-two-threads-new",
        userId: person.userId,
        market: "us",
      })
      .returning({ id: conversations.id });
    await database.insert(conversationMessages).values({
      conversationId: fresh[0]?.id ?? "",
      channel: "simulator",
      direction: "in",
      status: "received",
      body: "hello again",
    });
    await run(Date.now());
    expect(await tablesHolding(client, "twothreadsword")).toContain(
      "memory_documents"
    );
  });

  it("goes once every thread has been quiet that long", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "two-quiet-threads",
      word: "quietthreadsword",
    });
    await client.query(
      `DELETE FROM conversation_messages WHERE conversation_id = $1`,
      [person.conversationId]
    );
    await client.query(
      `UPDATE conversations SET last_inbound_at = now() - interval '400 days', created_at = now() - interval '2 years' WHERE id = $1`,
      [person.conversationId]
    );
    await database.insert(conversations).values({
      channel: "simulator",
      providerConversationId: "thread-two-quiet-threads-new",
      userId: person.userId,
      market: "us",
      lastInboundAt: new Date(Date.now() - 390 * dayMs),
      createdAt: new Date(Date.now() - 390 * dayMs),
    });
    await run(Date.now());
    expect(await tablesHolding(client, "quietthreadsword")).not.toContain(
      "memory_documents"
    );
  });
});

describe("a reminder's words", () => {
  async function aJob(
    status: "active" | "paused" | "completed" | "deleted",
    word: string,
    ageDays = 0
  ) {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: `reminder-${word}`,
      word: `other${word}`,
    });
    await client.query(
      `DELETE FROM scheduled_agent_jobs WHERE workspace_id = $1`,
      [person.workspaceId]
    );
    const [job] = await database
      .insert(scheduledAgentJobs)
      .values({
        workspaceId: person.workspaceId,
        createdByUserId: `better-auth:${person.userId}`,
        prompt: `task ${word}`,
        say: `say ${word}`,
        conversationChannel: "simulator",
        conversationId: person.conversationId,
        timing: { kind: "once", at: "2099-01-01T00:00:00.000Z" },
        status,
        updatedAt: new Date(Date.now() - ageDays * dayMs),
      })
      .returning({ id: scheduledAgentJobs.id });
    return { person, jobId: job?.id ?? "" };
  }

  it.each(["completed", "deleted"] as const)(
    "go as soon as it is %s, and the row stays to say so",
    async (status) => {
      const word = `gone${status}`;
      const { jobId } = await aJob(status, word);
      expect(await tablesHolding(client, word)).toContain(
        "scheduled_agent_jobs"
      );
      await run(Date.now());
      expect(await tablesHolding(client, word)).not.toContain(
        "scheduled_agent_jobs"
      );
      const [row] = await database
        .select()
        .from(scheduledAgentJobs)
        .where(eq(scheduledAgentJobs.id, jobId));
      expect(row).toMatchObject({ prompt: "", say: null, status });
    }
  );

  it("stay under a legal hold on that person, both at its end and on the nightly run", async () => {
    const word = "heldwords";
    const { jobId } = await aJob("deleted", word);
    const { subjectHash } = await import("@shared/identity/subject-hash");
    const subject = subjectHash("simulator", `reminder-${word}`);
    await appendAuditEvent(
      database,
      { type: "consent.recorded", actor: { kind: "system" }, subject },
      { keyring, now: Date.now }
    );
    await setLegalHold(database, {
      subjectHash: subject,
      reasonCode: "matter",
    });
    expect(await clearWordsOfEndedJobs(database, jobId)).toBe(0);
    await run(Date.now());
    expect(await tablesHolding(client, word)).toContain("scheduled_agent_jobs");
  });

  it("stay while a report on it is still owed, which reads them", async () => {
    const word = "stillowed";
    const { jobId } = await aJob("completed", word);
    await database.insert(scheduledAgentRuns).values({
      jobId,
      scheduledFor: new Date(),
      status: "completed",
      reportStatus: "pending",
    });
    await run(Date.now());
    expect(await tablesHolding(client, word)).toContain("scheduled_agent_jobs");
  });

  it("stay on a reminder that is still set, however old", async () => {
    const word = "stillset";
    await aJob("active", word, 2000);
    await run(Date.now());
    expect(await tablesHolding(client, word)).toContain("scheduled_agent_jobs");
  });

  it.each([
    ["completed", 91],
    ["deleted", 91],
    ["paused", 91],
  ] as const)(
    "the row goes %s past the market's limit",
    async (status, days) => {
      const { jobId } = await aJob(status, `old${status}`, days);
      await run(Date.now());
      expect(
        await database
          .select()
          .from(scheduledAgentJobs)
          .where(eq(scheduledAgentJobs.id, jobId))
      ).toEqual([]);
    }
  );

  it("one paused for less than that stays, for them to bring back", async () => {
    const word = "pausedrecently";
    await aJob("paused", word, 30);
    await run(Date.now());
    expect(await tablesHolding(client, word)).toContain("scheduled_agent_jobs");
  });
});

describe("a ledger row where its market's floor is also a ceiling", () => {
  const onTheLedger = (market: string, at: number) =>
    appendAuditEvent(
      database,
      {
        type: "consent.recorded",
        actor: { kind: "system" },
        market,
        at,
      },
      { keyring, now: () => at, endsAt: endsAtInMarket }
    );

  const endOf = async (id: string) => {
    const [row] = await database
      .select({ expiresAt: auditEvents.expiresAt })
      .from(auditEvents)
      .where(eq(auditEvents.id, id));
    return row?.expiresAt.toISOString();
  };

  it("ends at 12 months, which the ledger's own table accepts across a leap day", async () => {
    const { id } = await onTheLedger("in", Date.parse("2027-06-01T00:00:00Z"));
    expect(await endOf(id)).toBe("2028-06-01T00:00:00.000Z");
  });

  it("stays on its tier before the rule starts, and in every other market", async () => {
    const before = await onTheLedger("in", Date.parse("2027-05-01T00:00:00Z"));
    expect(await endOf(before.id)).toBe("2032-05-01T00:00:00.000Z");
    const elsewhere = await onTheLedger(
      "us",
      Date.parse("2027-06-01T00:00:00Z")
    );
    expect(await endOf(elsewhere.id)).toBe("2032-06-01T00:00:00.000Z");
  });
});

describe("a market keeping traces for longer", () => {
  it("is told to the ledger's own purge, so it leaves them", () => {
    const today = Date.parse("2026-11-05T00:00:00Z");
    const longer = longerTracesOf(controlPlane, today);
    const brazil = longer.find(({ market }) => market === "br");
    expect(brazil?.before.getTime()).toBe(today - 184 * dayMs);
    expect(longer.find(({ market }) => market === "us")).toBeUndefined();
    // India's has not started on this date.
    expect(longer.find(({ market }) => market === "in")).toBeUndefined();
  });
});

describe("a session whose first words have reached their time", () => {
  const root = "root-of-the-session";

  async function anOpenSession(daysOld: number, held = false) {
    const { identity } = await provisionChannelIdentity(database, {
      channel: "simulator",
      externalId: "session-person",
      market: "us",
      method: "channel_sender",
      syntheticEmail: "session-person@messaging.invalid",
    });
    const conversationId = await ensureConversation(database, {
      channel: "simulator",
      providerConversationId: "session-thread",
      userId: identity.userId,
      market: "us",
    });
    await openConversationTurn(database, {
      turnKey: "the-newest-turn",
      conversationId,
      market: "us",
      stages: {},
      tags: {},
    });
    const deleted: (readonly string[])[] = [];
    const queries: ReturnType<typeof retentionQueries> = {
      ...retentionQueries(database),
      // The framework's own rows, which only a real server has. The e2e has them.
      listOpenSessions: () =>
        Promise.resolve([
          {
            root,
            conversationId,
            userId: identity.userId,
            channel: "simulator",
            market: "us",
            firstAt: new Date(Date.now() - daysOld * dayMs),
          },
        ]),
      heldAccounts: () => Promise.resolve(held ? [identity.userId] : []),
      runTreesStillOpen: () => Promise.resolve(0),
      deleteRunTrees: (roots) => {
        deleted.push(roots);
        return Promise.resolve({ runs: 3, jobs: 0 });
      },
    };
    return { conversationId, deleted, queries };
  }

  const retiredTag = async () =>
    (await readConversationTurn(database, "the-newest-turn"))?.tags
      .session_retired;

  it("is marked, so the next message starts a new one, and ended, and its rows go", async () => {
    const { conversationId, deleted, queries } = await anOpenSession(400);
    await run(Date.now(), { queries });
    expect(await retiredTag()).toBe("1");
    expect(ended).toEqual([{ channel: "simulator", conversationId }]);
    expect(deleted).toContainEqual([root]);
    expect(rowsFor("session_runs")).toContainEqual(
      expect.objectContaining({ itemCount: 3, market: "us" })
    );
  });

  it("is left alone before then, so someone's words are not cut off early", async () => {
    const { deleted, queries } = await anOpenSession(1);
    await run(Date.now(), { queries });
    expect(await retiredTag()).toBeUndefined();
    expect(ended).toEqual([]);
    expect(deleted).not.toContainEqual([root]);
  });

  it("is left alone under a legal hold, whatever its age", async () => {
    const { deleted, queries } = await anOpenSession(400, true);
    await run(Date.now(), { queries });
    expect(await retiredTag()).toBeUndefined();
    expect(deleted).not.toContainEqual([root]);
  });
});
