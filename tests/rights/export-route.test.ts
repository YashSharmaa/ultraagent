/**
 * The page a link lands on. A preview fetcher opens every link it is sent, so a GET has to be
 * harmless: it reads nothing, says nothing about whether the token is real, and spends nothing.
 * Only the button's POST gets the file, once. On a real server this is in the e2e too.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import type * as EveChannels from "eve/channels";
import type * as ExportFile from "@agent/lib/rights/export";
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
import * as Database from "@db";
import { exportLinks, rightsRequests } from "@db/schema/rights";
import { readAuditKeyring } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { createExportLink, openRightsRequest } from "@db/services/rights";
import { rightsTimer } from "@core/rights/timer";
import { aPersonWhoUsedEverything, countRows, freshDatabase } from "./fixtures";

const context = freshDatabase();
const { client, database } = context;
const keys = new Map(
  Object.entries({
    AUDIT_MASTER_KEY: randomBytes(32).toString("base64"),
    AUDIT_SIGNING_KEY: generateKeyPairSync("ed25519")
      .privateKey.export({ format: "der", type: "pkcs8" })
      .subarray(-32)
      .toString("base64"),
  })
);
const { keyring } = readAuditKeyring((name) => keys.get(name), false);

interface FarSide {
  readonly ledger: { type: string; subject?: string }[];
  exportFails: boolean;
}

const far = vi.hoisted((): FarSide => ({ ledger: [], exportFails: false }));

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));

vi.mock("@compose/door", () => ({
  openDoor: () => Promise.resolve(undefined),
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    ledger: {
      record: (event: { type: string; subject?: string }) => {
        far.ledger.push(event);
        return Promise.resolve(true);
      },
    },
    telemetry: {
      newTraceId: () => "0".repeat(32),
      span: () => undefined,
      metric: () => undefined,
    },
  },
  ledgerJobs: {},
  ledgerKeyring: () => undefined,
}));

vi.mock("@agent/lib/rights/export", async (importOriginal) => {
  const real = await importOriginal<typeof ExportFile>();
  return {
    ...real,
    buildExport: (input: Parameters<typeof real.buildExport>[0]) =>
      far.exportFails
        ? Promise.reject(new Error("Something broke."))
        : real.buildExport(input),
  };
});

const { default: rights } = await import("@agent/channels/rights");
const { exportTokenHash } = await import("@agent/lib/rights/desk");

interface Route {
  readonly method: string;
  readonly path: string;
  handler(
    request: Request,
    args: { readonly params: Readonly<Record<string, string>> }
  ): Promise<Response>;
}

// `defineChannel` is mocked above to return its definition unchanged.
const { routes } = z
  .looseObject({ routes: z.array(z.custom<Route>()) })
  .parse(rights);

function call(method: string, path: string, params: Record<string, string>) {
  const route = routes.find(
    (candidate) => candidate.method === method && candidate.path === path
  );
  if (!route) throw new Error(`No route ${method} ${path}.`);
  return route.handler(
    new Request(`https://agent.example${path}`, { method }),
    { params }
  );
}

const get = (token: string) => call("GET", "/rights/export/:token", { token });
const post = (token: string) =>
  call("POST", "/rights/export/:token", { token });

async function aLink(
  word: string,
  expiresAt = new Date(Date.now() + 3_600_000),
  subjectHash?: string
) {
  const person = await aPersonWhoUsedEverything(context, {
    externalId: word,
    word,
    subjectHash,
  });
  const openedAt = Date.now();
  const requestId = await openRightsRequest(database, {
    kind: "export",
    status: "running",
    subjectHash: person.subject,
    userId: person.userId,
    workspaceId: person.workspaceId,
    channel: "simulator",
    market: "us",
    providerConversationId: `thread-${word}`,
    openedAt: new Date(openedAt),
    timer: rightsTimer({ regimes: [], marketRegimes: [], openedAt }),
  });
  const token = randomBytes(32).toString("base64url");
  await createExportLink(database, {
    tokenHash: exportTokenHash(token),
    requestId,
    userId: person.userId,
    expiresAt,
  });
  return { token, requestId, person };
}

const unused = () =>
  countRows(
    client,
    "SELECT count(*) AS n FROM export_links WHERE used_at IS NULL"
  );

beforeAll(async () => {
  await context.migrated();
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
  far.ledger.length = 0;
  await database.delete(exportLinks);
  await database.delete(rightsRequests);
});

afterAll(async () => {
  await client.close();
});

describe("a link preview, or anyone just opening the link", () => {
  it("gets a page with a button and nothing of anyone's on it", async () => {
    const { token } = await aLink("firstword");
    const response = await get(token);
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain('<form method="post">');
    expect(page).not.toContain("firstword");
  });

  it("spends nothing, however many times", async () => {
    const { token } = await aLink("secondword");
    await get(token);
    await get(token);
    await get(token);
    expect(await unused()).toBe(1);
  });

  it("cannot tell a real token from a made-up one", async () => {
    const { token } = await aLink("thirdword");
    const real = await (await get(token)).text();
    const fake = await (await get("A".repeat(43))).text();
    expect(real).toBe(fake);
  });

  it("is told not to keep it, index it or pass it on", async () => {
    const { token } = await aLink("fourthword");
    const { headers } = await get(token);
    expect(headers.get("cache-control")).toBe("no-store, no-transform");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
    expect(headers.get("x-robots-tag")).toContain("noindex");
    expect(headers.get("content-security-policy")).toContain(
      "default-src 'none'"
    );
  });
});

describe("the button", () => {
  it("says of each row what its row says happened, and not only what kind of row it is", async () => {
    const { token, person } = await aLink(
      "ledgerword",
      undefined,
      "ab".repeat(16)
    );
    const onTheLedger = (
      type: "action.irreversible_done" | "send.proactive",
      fields: { readonly decision?: string; readonly reasonCode?: string }
    ) =>
      appendAuditEvent(
        database,
        { type, actor: { kind: "system" }, subject: person.subject, ...fields },
        { keyring, now: Date.now }
      );
    await onTheLedger("action.irreversible_done", { decision: "rejected" });
    await onTheLedger("send.proactive", { reasonCode: "reminder" });
    const file = z
      .object({ record: z.array(z.object({ what: z.string() })) })
      .parse(await (await post(token)).json());
    const lines = file.record.map(({ what }) => what);
    expect(lines).toContain(
      "Did not go ahead with something that can't be undone."
    );
    expect(lines).toContain("Set out to send you a reminder you set.");
    expect(lines).not.toContain("Finished something that can't be undone.");
  });

  it("carries a row and a consent recorded under their other chat (finding 65)", async () => {
    const { token, person } = await aLink("linkedword");
    await client.query(
      `INSERT INTO channel_identities (channel, external_id, user_id, market, method) VALUES ('telegram', 'linked-65', $1, 'us', 'linked')`,
      [person.userId]
    );
    const { subjectHash } = await import("@shared/identity/subject-hash");
    const other = subjectHash("telegram", "linked-65");
    await appendAuditEvent(
      database,
      {
        type: "send.proactive",
        actor: { kind: "system" },
        subject: other,
        reasonCode: "reminder",
      },
      { keyring, now: Date.now }
    );
    await client.query(
      `INSERT INTO consent_records (subject_hash, channel, market, scope, action, source) VALUES ($1, 'telegram', 'us', 'proactive', 'given', 'onboarding_tap')`,
      [other]
    );
    const body = await (await post(token)).text();
    expect(body, "a row of their other chat was left out").toContain(
      "Set out to send you a reminder you set."
    );
    const { consent } = z
      .object({ consent: z.array(z.looseObject({ scope: z.string() })) })
      .parse(JSON.parse(body));
    expect(
      consent.map(({ scope }) => scope),
      "a consent given under their other chat was left out"
    ).toContain("proactive");
  });

  it("lists a file kept for a legal hold, marked as kept for it and not used (finding 322)", async () => {
    const { token, person } = await aLink("heldfileword");
    await client.query(
      `INSERT INTO made_files (conversation_id, user_id, market, kind, format, title, name, media_type, blob_key, bytes, expires_at, forgotten_at)
       VALUES ($1, $2, 'us', 'page', 'html', 'held page', 'page.html', 'text/html', 'made/held/322', 4, now() + interval '1 day', now())`,
      [person.conversationId, person.userId]
    );
    const file = z
      .object({
        madeForYou: z.array(
          z.object({
            title: z.string(),
            keptForALegalHold: z.boolean().optional(),
          })
        ),
      })
      .parse(await (await post(token)).json());
    expect(
      file.madeForYou.find(({ title }) => title === "held page")
        ?.keptForALegalHold,
      "a file kept for a hold read as one of their files in use"
    ).toBe(true);
  });

  it("never marks a file whose bytes are still being removed as kept for a legal hold (66 and 322)", async () => {
    const { token, person } = await aLink("goingfileword");
    // An incognito window's made file, as its end leaves one whose bytes could not go yet.
    await client.query(
      `INSERT INTO made_files (conversation_id, user_id, market, kind, format, title, name, media_type, blob_key, bytes, expires_at, forgotten_at)
       VALUES ($1, $2, 'us', 'page', 'html', 'going page', 'page.html', 'text/html', 'made/going/66', 4, now(), now())`,
      [person.conversationId, person.userId]
    );
    const file = z
      .object({
        madeForYou: z.array(
          z.object({
            title: z.string(),
            keptForALegalHold: z.boolean().optional(),
          })
        ),
      })
      .parse(await (await post(token)).json());
    expect(
      file.madeForYou.find(({ title }) => title === "going page"),
      "a file being deleted read as kept for a legal hold"
    ).toBeUndefined();
  });

  it("gets the whole file once, and the next click gets nothing", async () => {
    const { token } = await aLink("fifthword");
    const first = await post(token);
    expect(first.status).toBe(200);
    expect(first.headers.get("content-disposition")).toContain("attachment");
    const file = await first.text();
    expect(file).toContain("said fifthword");
    expect(file).toContain("remembered fifthword");

    const second = await post(token);
    expect(second.status).toBe(410);
    expect(await second.text()).not.toContain("fifthword");
  });

  it("gets nothing past its time", async () => {
    const { token } = await aLink("sixthword", new Date(Date.now() - 1000));
    expect((await post(token)).status).toBe(410);
  });

  it("gets nothing for a token nobody issued, or one that is not even the right shape", async () => {
    expect((await post("A".repeat(43))).status).toBe(410);
    expect((await post("short")).status).toBe(410);
  });

  it("closes the request and says so on the ledger, with no word of the file", async () => {
    const { token, requestId } = await aLink("seventhword");
    await post(token);
    const types = far.ledger.map(({ type }) => type);
    expect(types).toEqual(
      expect.arrayContaining(["export.delivered", "rights.request_closed"])
    );
    expect(JSON.stringify(far.ledger)).not.toContain("said seventhword");
    expect(JSON.stringify(far.ledger)).not.toContain("remembered seventhword");
    expect(
      await countRows(
        client,
        `SELECT count(*) AS n FROM rights_requests WHERE id = '${requestId}' AND status = 'closed' AND outcome = 'delivered'`
      )
    ).toBe(1);
  });
});

describe("a file that could not be made", () => {
  it("leaves the link its one use, so they can try again and get it", async () => {
    const { token } = await aLink("eighthword");
    far.exportFails = true;
    const failed = await post(token);
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("eighthword");
    expect(await unused()).toBe(1);
    far.exportFails = false;
    const second = await post(token);
    expect(second.status).toBe(200);
    expect(await second.text()).toContain("said eighthword");
  });
});

describe("a receipt's address", () => {
  it("does not read anything for an id that is not one", async () => {
    const response = await call("GET", "/rights/receipt/:id", {
      id: "1'; DROP TABLE x",
    });
    expect(response.status).toBe(404);
  });

  it("says there is none for an id with no receipt", async () => {
    const response = await call("GET", "/rights/receipt/:id", {
      id: "6f4e1c9a-1111-4a2b-8c3d-0123456789ab",
    });
    expect(response.status).toBe(404);
  });
});
