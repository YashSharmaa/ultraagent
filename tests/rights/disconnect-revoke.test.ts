/**
 * What a disconnect says each account's revoke did, and what it takes out of a team's Drive
 * before the grant goes, on real SQL (findings 213 and 130 of the cold audit, with a2d's revoke
 * contract): each account's ledger row carries its own outcome, a grant whose key could not be
 * opened counts as not taken back, and a call digest is trashed while the grant still opens the
 * Drive, with what could not be reached named as incomplete. The vendor's revoke, the Drive and
 * the code workspace are stood in for at their boundary.
 */
import { PGlite } from "@electric-sql/pglite";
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
import * as Database from "@db";
import { applyTreeSchema } from "../helpers/living-world";
import { aPersonWhoUsedEverything } from "./fixtures";

const client = new PGlite();
const database = drizzle(client);

interface Far {
  /** What happened, in order: a revoke by provider, or the Drive's call items. */
  readonly steps: string[];
  readonly audits: { readonly provider: string; readonly decision: string }[];
  failRevokeOf: string | undefined;
  /** How many call items the Drive keeps. */
  keepCallItems: number;
  /** Providers whose token the opened row lacks. */
  readonly sealedShut: Set<string>;
  /** What the code workspace says it could not finish, or `undefined` for a throw. */
  workspace: { readonly incomplete: readonly string[] } | undefined;
}
const far = vi.hoisted((): Far => ({
  steps: [],
  audits: [],
  failRevokeOf: undefined,
  keepCallItems: 0,
  sealedShut: new Set(),
  workspace: { incomplete: [] },
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      connectorFor: (provider: string) => ({
        revoke: () => {
          far.steps.push(`revoke ${provider}`);
          return far.failRevokeOf === provider
            ? Promise.reject(
                Object.assign(new Error("refused"), {
                  code: "connector.revoke_failed",
                })
              )
            : Promise.resolve();
        },
      }),
    }),
  },
}));
vi.mock("@db/services/connectors", async (original) => ({
  ...(await original<object>()),
  removeConnectorAccounts: async (userId: string) => {
    const { rows } = await client.query<{
      provider: string;
      market: string;
      status: string;
    }>(
      `DELETE FROM connector_accounts WHERE user_id = $1 RETURNING provider, market, status`,
      [userId]
    );
    return rows.map((row) => ({
      provider: row.provider,
      account: "primary",
      market: row.market,
      lapsed: row.status === "lapsed",
      token: far.sealedShut.has(row.provider) ? undefined : `token-${userId}`,
    }));
  },
}));
vi.mock("@agent/lib/teams/calls", () => ({
  callItemsOutOfStore: (input: { readonly items: readonly unknown[] }) => {
    far.steps.push("call items out");
    const kept = input.items.slice(0, far.keepCallItems);
    return Promise.resolve({
      removed: input.items.slice(far.keepCallItems),
      kept,
    });
  },
}));
vi.mock("@agent/lib/orchestration/start", () => ({
  cancelTasks: () => Promise.resolve([]),
}));
vi.mock("@agent/lib/compute/snapshot", () => ({
  forgetWorkspaceOfAccount: () =>
    Promise.resolve(
      far.workspace === undefined
        ? undefined
        : { machines: 0, files: 0, projects: 0, ...far.workspace }
    ),
}));
vi.mock("@agent/lib/rights/desk", () => ({
  answerInTurn: () => Promise.resolve(true),
  personFromTurn: () => ({}),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: (event: {
    readonly target?: { readonly id: string };
    readonly decision?: string;
  }) => {
    far.audits.push({
      provider: event.target?.id ?? "",
      decision: event.decision ?? "",
    });
  },
  logFailure: () => undefined,
}));

const { deleteImportedCopies, disconnectAccounts, disconnectWithReceipt } =
  await import("@agent/lib/google-workspace/connect");
const { incompleteOfCounts, webDoneOf } =
  await import("@core/rights/disconnect");
const { deleteImportedFromApp } = await import("@agent/lib/app/actions");

let people = 0;

async function someoneConnectedTo(providers: readonly string[]) {
  people += 1;
  const person = await aPersonWhoUsedEverything(
    { client, database },
    {
      externalId: `revoke-${String(people)}`,
      word: `revokeword${String(people)}`,
    }
  );
  for (const provider of providers) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A handful of rows, in order.
    await client.query(
      `INSERT INTO connector_accounts (user_id, provider, subject_hash, market, abilities, sealed_key, sealed_access, access_expires_at)
       VALUES ($1, $2, $3, 'us', '{mail.read}', 'k', 'a', now() + interval '1 day')`,
      [person.userId, provider, person.subject]
    );
  }
  return person;
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(() => {
  far.steps.length = 0;
  far.audits.length = 0;
  far.failRevokeOf = undefined;
  far.keepCallItems = 0;
  far.sealedShut.clear();
  far.workspace = { incomplete: [] };
});

afterAll(async () => {
  await client.close();
});

describe("each account's revoke, on the ledger as it went", () => {
  it("records a failed Google revoke, a working Slack one and a vendor with no revoke, each as its own (finding 213)", async () => {
    const person = await someoneConnectedTo(["google", "slack", "microsoft"]);
    far.failRevokeOf = "google";
    const outcome = await disconnectAccounts({
      userId: person.userId,
      subjectHash: person.subject,
      reason: "asked",
    });
    const byProvider = Object.fromEntries(
      far.audits.map(({ provider, decision }) => [provider, decision])
    );
    expect(
      byProvider,
      "one account's failure was written on another's row"
    ).toEqual({
      google: "revoke_failed",
      slack: "revoked",
      microsoft: "not_at_vendor",
    });
    expect(outcome.failedProviders).toEqual(["google"]);
  });

  it("counts a grant whose key could not be opened as not taken back (a2d's contract)", async () => {
    const person = await someoneConnectedTo(["notion"]);
    far.sealedShut.add("notion");
    const outcome = await disconnectAccounts({
      userId: person.userId,
      subjectHash: person.subject,
      reason: "asked",
    });
    expect(far.audits, "a grant nobody revoked went unrecorded").toEqual([
      { provider: "notion", decision: "revoke_failed" },
    ]);
    expect(outcome.failed).toBe(1);
    expect(outcome.failedProviders).toEqual(["notion"]);
  });

  it("takes nothing back for a lapsed grant, which the vendor already refused, even when its key cannot be opened (gate stage)", async () => {
    const person = await someoneConnectedTo(["google"]);
    await client.query(
      `UPDATE connector_accounts SET status = 'lapsed' WHERE user_id = $1`,
      [person.userId]
    );
    far.sealedShut.add("google");
    const outcome = await disconnectAccounts({
      userId: person.userId,
      subjectHash: person.subject,
      reason: "erased",
    });
    expect(
      outcome.failedProviders,
      "a grant Google had already refused was named as access that may still stand"
    ).toEqual([]);
    expect(outcome.failed).toBe(0);
    expect(outcome.removed).toBe(1);
  });
});

describe("a call digest in a team's Drive (finding 130)", () => {
  async function withADigest() {
    const person = await someoneConnectedTo(["google"]);
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO teams (name, market) VALUES ('Sales', 'us') RETURNING id`
    );
    await client.query(
      `INSERT INTO team_items (team_id, user_id, kind, ref, store, title)
       VALUES ($1, $2, 'call-digest', 'doc-1', 'google', 'Call digest, 12 Nov 2026')`,
      [rows[0]?.id, person.userId]
    );
    return person;
  }

  it("is trashed in the Drive before the grant that reaches it is revoked", async () => {
    const person = await withADigest();
    const outcome = await disconnectAccounts({
      userId: person.userId,
      subjectHash: person.subject,
      reason: "asked",
      provider: "google",
    });
    expect(far.steps, "the digest was left in the Drive").toEqual([
      "call items out",
      "revoke google",
    ]);
    expect(outcome.incomplete).not.toContain("team_items");
  });

  it("is named as not done when the Drive keeps it", async () => {
    const person = await withADigest();
    far.keepCallItems = 1;
    const outcome = await disconnectAccounts({
      userId: person.userId,
      subjectHash: person.subject,
      reason: "asked",
      provider: "google",
    });
    expect(outcome.incomplete).toContain("team_items");
  });
});

describe("what the web account says after a disconnect (finding 27)", () => {
  it("says the revoke failed, never 'disconnected and deleted', when Google kept the grant", async () => {
    const person = await someoneConnectedTo(["google"]);
    far.failRevokeOf = "google";
    const { receipt } = await disconnectWithReceipt({
      userId: person.userId,
      subjectHash: person.subject,
      market: "us",
      provider: "google",
    });
    expect(webDoneOf(receipt), "the page would say it is all done").toBe(
      "revoke_failed"
    );
  });

  it("says disconnected when it went as asked", async () => {
    const person = await someoneConnectedTo(["google"]);
    const { receipt } = await disconnectWithReceipt({
      userId: person.userId,
      subjectHash: person.subject,
      market: "us",
      provider: "google",
    });
    expect(webDoneOf(receipt)).toBe("disconnected");
  });
});

describe("a code project's copies a disconnect could not reach (finding 39)", () => {
  it("names code_projects when a machine would not end", async () => {
    const person = await someoneConnectedTo(["google"]);
    far.workspace = { incomplete: ["workspace_machine"] };
    const outcome = await disconnectAccounts({
      userId: person.userId,
      subjectHash: person.subject,
      reason: "asked",
      provider: "google",
    });
    expect(outcome.incomplete, "a machine left running read as done").toContain(
      "code_projects"
    );
  });

  it("names code_projects when the workspace could not be read at all", async () => {
    const person = await someoneConnectedTo(["google"]);
    far.workspace = undefined;
    const outcome = await disconnectAccounts({
      userId: person.userId,
      subjectHash: person.subject,
      reason: "asked",
      provider: "google",
    });
    expect(outcome.incomplete).toContain("code_projects");
  });

  it("keeps it on the deletion row, so the app's timeline cannot read it as done (finding 27)", async () => {
    const person = await someoneConnectedTo(["google"]);
    far.workspace = { incomplete: ["workspace_files"] };
    await disconnectWithReceipt({
      userId: person.userId,
      subjectHash: person.subject,
      market: "us",
      provider: "google",
    });
    const { rows } = await client.query<{ counts: Record<string, number> }>(
      `SELECT counts FROM app_deletions WHERE user_id = $1`,
      [person.userId]
    );
    expect(
      incompleteOfCounts(rows[0]?.counts),
      "the row says deleted here with a store left"
    ).toEqual(["code_projects"]);
  });

  it("is named when only what was kept is deleted, on the row and in what they read", async () => {
    const person = await someoneConnectedTo(["google"]);
    far.workspace = { incomplete: ["workspace_machine"] };
    const answer = await deleteImportedFromApp(
      {
        sessionId: "s1",
        userId: person.userId,
        channel: "telegram",
        externalId: "x",
        subjectHash: person.subject,
        market: "us",
        opening: undefined,
        expiresAt: Date.now() + 60_000,
      },
      "google"
    );
    const { rows } = await client.query<{ counts: Record<string, number> }>(
      `SELECT counts FROM app_deletions WHERE user_id = $1 AND scope = 'imported'`,
      [person.userId]
    );
    expect(incompleteOfCounts(rows[0]?.counts)).toEqual(["code_projects"]);
    expect(answer.ok).toBe(true);
    expect(answer.line, "they were told it all went").toContain("not done");
  });
});

describe("deleting what was kept of an account that stays connected (finding 30)", () => {
  it("deletes its cards, filed mail, watches and drafts, and keeps the connection", async () => {
    const person = await someoneConnectedTo(["google"]);
    const later = new Date(Date.now() + 86_400_000).toISOString();
    await client.query(
      `INSERT INTO work_cards (tag, kind, user_id, scope_user_id, workspace_id, conversation_id, market, subject_hash, provider, card, expires_at)
       VALUES ('t1', 'inbox', $1, $2, $3, $4, 'us', $5, 'google', '{}', $6)`,
      [
        person.userId,
        person.owner,
        person.workspaceId,
        person.conversationId,
        person.subject,
        later,
      ]
    );
    await client.query(
      `INSERT INTO filed_items (user_id, kind, source_id, facts, received_at, expires_at)
       VALUES ($1, 'bill', 'gmail:abc', '{}', now(), $2)`,
      [person.userId, later]
    );
    await client.query(
      `INSERT INTO work_drafts (user_id, provider, conversation_id, "to", cc, subject, body, expires_at)
       VALUES ($1, 'google', $2, '{a@example.com}', '{}', 'Re: hi', 'draft body', $3)`,
      [person.userId, person.conversationId, later]
    );
    const done = await deleteImportedCopies(person.userId, "google");
    const left = await Promise.all(
      ["work_cards", "filed_items", "work_drafts"].map(async (table) => {
        const { rows } = await client.query<{ n: number }>(
          `SELECT count(*)::int n FROM ${table} WHERE user_id = $1`,
          [person.userId]
        );
        return [table, rows[0]?.n];
      })
    );
    expect(
      Object.fromEntries(left),
      "what the button said it deletes was kept"
    ).toEqual({ work_cards: 0, filed_items: 0, work_drafts: 0 });
    const { rows } = await client.query<{ n: number }>(
      `SELECT count(*)::int n FROM connector_accounts WHERE user_id = $1`,
      [person.userId]
    );
    expect(rows[0]?.n, "the account was disconnected").toBe(1);
    expect(done.reached).toMatchObject({
      inbox_cards: 1,
      filed_mail: 1,
      drafts: 1,
    });
  });

  it("is what the app's own button runs, so the cards and drafts go from there too", async () => {
    const person = await someoneConnectedTo(["google"]);
    const later = new Date(Date.now() + 86_400_000).toISOString();
    await client.query(
      `INSERT INTO work_cards (tag, kind, user_id, scope_user_id, workspace_id, conversation_id, market, subject_hash, provider, card, expires_at)
       VALUES ('t2', 'inbox', $1, $2, $3, $4, 'us', $5, 'google', '{}', $6)`,
      [
        person.userId,
        person.owner,
        person.workspaceId,
        person.conversationId,
        person.subject,
        later,
      ]
    );
    await client.query(
      `INSERT INTO work_drafts (user_id, provider, conversation_id, "to", cc, subject, body, expires_at)
       VALUES ($1, 'google', $2, '{a@example.com}', '{}', 'Re: hi', 'draft body', $3)`,
      [person.userId, person.conversationId, later]
    );
    await deleteImportedFromApp(
      {
        sessionId: "s2",
        userId: person.userId,
        channel: "telegram",
        externalId: "x",
        subjectHash: person.subject,
        market: "us",
        opening: undefined,
        expiresAt: Date.now() + 60_000,
      },
      "google"
    );
    const left = await Promise.all(
      ["work_cards", "work_drafts"].map(async (table) => {
        const { rows } = await client.query<{ n: number }>(
          `SELECT count(*)::int n FROM ${table} WHERE user_id = $1`,
          [person.userId]
        );
        return [table, rows[0]?.n];
      })
    );
    expect(
      Object.fromEntries(left),
      "the app's button kept what it said it deletes"
    ).toEqual({ work_cards: 0, work_drafts: 0 });
  });
});

describe("the web account's disconnect (finding 27)", () => {
  it("sends the note its receipt says, never a fixed 'disconnected'", async () => {
    const { readFile } = await import("node:fs/promises");
    const route = await readFile("agent/channels/account.ts", "utf8");
    const start = route.indexOf("async function disconnect(request: Request)");
    const body = route.slice(start, route.indexOf("\n}\n", start));
    expect(body, "the route no longer reads the receipt").toContain(
      "const done = webDoneOf(receipt);"
    );
    expect(body).toContain("`/account?done=${done}&provider=");
    expect(body, "a fixed note went in the redirect").not.toMatch(
      /done=disconnected/u
    );
  });
});
