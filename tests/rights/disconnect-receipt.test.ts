/**
 * A disconnect end to end through `disconnectWithReceipt`, which the chat's tool and the Mini App
 * both call (decision RR12), on a real SQL engine: every copy goes, the receipt names each store
 * with its count from what the deletion returned, the deletion row keeps those counts and owes the
 * sessions an end, the sweep ends every conversation's session, and a legal hold keeps the copies
 * while access still ends. The vendor's revoke and the code workspace are the composition's and
 * the workspace's, so they are stood in for at their boundary.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Database from "@db";
import controlPlane from "@config/control-plane";
import { disconnectReceiptLines } from "@core/rights/disconnect";
import { z } from "zod";
import type * as Connectors from "@db/services/connectors";
import { applyTreeSchema } from "../helpers/living-world";
import { aPersonWhoUsedEverything, countRows } from "./fixtures";

const client = new PGlite();
const database = drizzle(client);

const revoked: string[] = [];
/** Every account the connection service was asked to delete, by app (OLK11). */
const atService = vi.hoisted((): string[] => []);
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      connectorFor: () => ({
        revoke: ({ token }: { readonly token: string }) => {
          revoked.push(token);
          return Promise.resolve();
        },
      }),
      // The connection service at its port: it deletes the account and takes it back at the app.
      apps: {
        disconnect: ({ app }: { readonly app: string }) => {
          atService.push(app);
          return Promise.resolve({ revoke: "revoked" as const });
        },
      },
    }),
  },
}));
// The grant's keys are sealed under the deployment's key; here the row is deleted as the real one
// deletes it, and its token handed back as the seal would open it.
/** The people whose list of accounts cannot be read, for SAF43's read that fails. */
const listBreaks = vi.hoisted(() => new Set<string>());
vi.mock("@db/services/connectors", async (original) => {
  const real = await original<typeof Connectors>();
  return {
    ...real,
    listConnectorAccounts: (userId: string, provider?: string) =>
      listBreaks.has(userId)
        ? Promise.reject(new Error("connection dropped"))
        : real.listConnectorAccounts(userId, provider),
    accountsNamedAt: (userId: string, provider: string, account: string) =>
      listBreaks.has(userId)
        ? Promise.reject(new Error("connection dropped"))
        : real.accountsNamedAt(userId, provider, account),
    removeConnectorAccounts: async (userId: string, provider?: string) => {
      const { rows } = await client.query(
        `DELETE FROM connector_accounts WHERE user_id = $1 AND ($2::text IS NULL OR provider = $2) RETURNING provider, market`,
        [userId, provider ?? null]
      );
      await client.query(
        `DELETE FROM connector_attempts WHERE user_id = $1 AND ($2::text IS NULL OR provider = $2)`,
        [userId, provider ?? null]
      );
      const removed = z
        .array(z.object({ provider: z.string(), market: z.string() }))
        .parse(rows);
      return removed.map((row) => ({
        provider: row.provider,
        account: "primary",
        market: row.market,
        token: `token-${userId}`,
      }));
    },
  };
});
vi.mock("@agent/lib/orchestration/start", () => ({
  cancelTasks: () => Promise.resolve([]),
}));
/** The people whose release breaks partway (a database that drops the call), for B2V4. */
const breaks = vi.hoisted(() => new Set<string>());
/** Whose code workspace each disconnect reached, and for which account (HX167, OLK11). */
const forgotten = vi.hoisted(
  (): { readonly userId: string; readonly account: string }[] => []
);
vi.mock("@agent/lib/compute/snapshot", () => ({
  forgetWorkspaceOfAccount: (input: {
    readonly userId: string;
    readonly account: string;
  }) => {
    forgotten.push({ userId: input.userId, account: input.account });
    return breaks.has(input.userId)
      ? Promise.reject(new Error("connection dropped"))
      : Promise.resolve({ machines: 1, files: 4, projects: 1, incomplete: [] });
  },
}));
/** What the sweep told whom, by the key it sent under: a released hold's receipt (S2). */
const told = vi.hoisted(
  (): { key: string; text: string; subject: string }[] => []
);
/** Whether the channel takes the next message, and what the sweep put on its record (B2V3). */
const channel = vi.hoisted(() => ({
  lands: true,
  failures: new Array<{ readonly where: string; readonly cause: unknown }>(),
}));
vi.mock("@agent/lib/rights/desk", () => ({
  answerInTurn: () => Promise.resolve(true),
  personFromTurn: () => ({}),
  personFromIdentity: (input: { readonly senderId: string }) => ({
    ...input,
    subject: `hash-${input.senderId}`,
  }),
  tellPerson: (
    person: { readonly subject: string },
    key: string,
    text: string
  ) => {
    told.push({ key, text, subject: person.subject });
    return Promise.resolve({ landed: channel.lands, ids: [] });
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: (where: string, cause: unknown) => {
    channel.failures.push({ where, cause });
  },
}));

const {
  disconnectWithReceipt,
  disconnectStandIn,
  vendorLineOf,
  deleteReleasedCopies,
} = await import("@agent/lib/google-workspace/connect");
const { endSessionsOwed } = await import("@agent/lib/rights/disconnect");
const { webDoneOf } = await import("@core/rights/disconnect");
const { heldAppDeletions } = await import("@db/services/app");
const { ensureConversation } = await import("@db/services/messaging");
const { activateAppAccount, appStatesOf, holdAppAccount } =
  await import("@db/services/app-connections");

const later = new Date(Date.now() + 2 * 86_400_000).toISOString();

async function run(query: string, values: readonly unknown[] = []) {
  await client.query(query, [...values]);
}

/** A Google account and a few of its copies: a card, a filed bill with its follow-up, a job. */
async function withGoogle(externalId: string) {
  const person = await aPersonWhoUsedEverything(
    { client, database },
    { externalId, word: `${externalId}word` }
  );
  const { userId, workspaceId, conversationId, subject, owner } = person;
  await run(
    `INSERT INTO connector_accounts (user_id, provider, subject_hash, market, abilities, sealed_key, sealed_access, access_expires_at)
     VALUES ($1, 'google', $2, 'us', '{mail.read}', 'k', 'a', $3)`,
    [userId, subject, later]
  );
  await run(
    `INSERT INTO work_style_notes (user_id, provider, note) VALUES ($1, 'google', '{"greeting":"hi"}')`,
    [userId]
  );
  await run(
    `INSERT INTO work_cards (tag, kind, user_id, scope_user_id, workspace_id, conversation_id, market, subject_hash, provider, card, expires_at)
     VALUES ($1, 'inbox', $2, $3, $4, $5, 'us', $6, 'google', '{}', $7)`,
    [
      `t${randomUUID().slice(0, 6)}`,
      userId,
      owner,
      workspaceId,
      conversationId,
      subject,
      later,
    ]
  );
  const { rows } = await client.query(
    `INSERT INTO filed_items (user_id, kind, source_id, facts, received_at, expires_at)
     VALUES ($1, 'bill', $2, '{}', now(), $3) RETURNING id`,
    [userId, `gmail:${randomUUID().slice(0, 8)}`, later]
  );
  const [filed] = z.array(z.object({ id: z.string() })).parse(rows);
  await run(
    `INSERT INTO monitors (workspace_id, created_by_user_id, market, conversation_channel, conversation_id, kind, label, target, next_check_at, expires_at)
     VALUES ($1, $2, 'us', 'simulator', $3, 'filed', 'bill', $4, now(), $5)`,
    [
      workspaceId,
      owner,
      conversationId,
      JSON.stringify({ kind: "filed", itemId: filed?.id, watch: "bill" }),
      later,
    ]
  );
  const task = randomUUID();
  await run(
    `INSERT INTO background_tasks (id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status, granted_tools)
     VALUES ($1, $2, $3, 'us', 'simulator', $4, $1, 'research', 'job', 'job', 'job', 10, $5, 1000, 'trace', 'done', '["gmail-read"]')`,
    [task, conversationId, userId, subject, later]
  );
  return person;
}

/** How many rows of theirs each of these tables holds. */
function rowsOfTheirs(userId: string, tables: readonly string[]) {
  return Promise.all(
    tables.map((table) =>
      countRows(
        client,
        `SELECT count(*) n FROM ${table} WHERE user_id = '${userId}'`
      )
    )
  );
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

afterAll(async () => {
  await client.close();
});

describe("a disconnect they asked for", () => {
  it("deletes every copy, says each store with its count, and keeps the counts on its row", async () => {
    const meera = await withGoogle("meera-2");
    const { outcome, receipt } = await disconnectWithReceipt({
      userId: meera.userId,
      subjectHash: meera.subject,
      market: "us",
      provider: "google",
    });
    expect(outcome.removed).toBe(1);
    expect(revoked).toEqual([`token-${meera.userId}`]);
    expect(receipt.vendor).toBe("revoked");
    expect(receipt.held).toBe(false);
    expect(
      Object.fromEntries(
        receipt.deleted.map(({ store, count }) => [store, count])
      )
    ).toEqual({
      grant: 1,
      style_note: 1,
      inbox_cards: 1,
      filed_mail: 1,
      watches: 1,
      work: 1,
      code_projects: 1,
      sessions: 1,
    });
    expect(
      await rowsOfTheirs(meera.userId, [
        "connector_accounts",
        "work_style_notes",
        "work_cards",
        "filed_items",
        "background_tasks",
      ])
    ).toEqual([0, 0, 0, 0, 0]);
    const [row] = z
      .array(
        z.object({
          scope: z.string(),
          provider: z.string(),
          vendor_step: z.string().nullable(),
          held: z.string(),
          counts: z.record(z.string(), z.number()).nullable(),
          sessions_ended_at: z.unknown(),
        })
      )
      .parse(
        (
          await client.query(
            `SELECT scope, provider, vendor_step, held, counts, sessions_ended_at FROM app_deletions WHERE user_id = $1`,
            [meera.userId]
          )
        ).rows
      );
    expect(row).toMatchObject({
      scope: "disconnect",
      provider: "google",
      vendor_step: "revoked",
      held: "no",
      sessions_ended_at: null,
    });
    expect(row?.counts).toEqual({
      grant: 1,
      style_note: 1,
      inbox_cards: 1,
      filed_mail: 1,
      watches: 1,
      work: 1,
      code_projects: 1,
      sessions: 1,
    });
    const lines = disconnectReceiptLines({
      copy: controlPlane.copy.rights,
      receipt,
      vendorLine: vendorLineOf(receipt.vendor).replaceAll(
        "{{provider}}",
        "Google"
      ),
    });
    expect(lines[0]).toMatch(/^Done, your Google account is disconnected/u);
    expect(lines[1]).toBe(
      "Deleted here: how you write, as I'd learnt it, 1 cards of your inbox or deals, 1 trips, bills or deliveries I'd filed from your inbox, 1 watches on your mail or calendar, 1 jobs that read it, with what they found, 1 code projects it went into and what the AI held of our chats."
    );
  });

  it("ends every session of theirs from the sweep, a little after, and then owes nothing", async () => {
    const ravi = await withGoogle("ravi-2");
    await disconnectWithReceipt({
      userId: ravi.userId,
      subjectHash: ravi.subject,
      market: "us",
      provider: "google",
    });
    const ended: string[] = [];
    const end = (_channel: string, conversationId: string) => {
      ended.push(conversationId);
      return Promise.resolve();
    };
    // Straight after, the turn that disconnected ends its own first.
    await endSessionsOwed(end, Date.now());
    expect(ended).not.toContain(ravi.conversationId);
    await endSessionsOwed(end, Date.now() + 30_000);
    expect(ended).toContain(ravi.conversationId);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM app_deletions WHERE user_id = '${ravi.userId}' AND sessions_ended_at IS NULL`
      )
    ).toBe(0);
  });

  it("keeps a session it could not end owed, and ends it on the next sweep (finding 60)", async () => {
    const sana = await withGoogle("sana-2");
    await disconnectWithReceipt({
      userId: sana.userId,
      subjectHash: sana.subject,
      market: "us",
      provider: "google",
    });
    const owed = () =>
      countRows(
        client,
        `SELECT count(*) n FROM app_deletions WHERE user_id = '${sana.userId}' AND sessions_ended_at IS NULL`
      );
    let refusals = 1;
    const end = () => {
      if (refusals > 0) {
        refusals -= 1;
        return Promise.reject(new Error("The session would not end."));
      }
      return Promise.resolve();
    };
    await endSessionsOwed(end, Date.now() + 30_000);
    expect(await owed(), "a session that did not end was marked ended").toBe(1);
    await endSessionsOwed(end, Date.now() + 60_000);
    expect(await owed()).toBe(0);
  });

  it("takes only the named account's access while another account there stays, and deletes nothing kept from the provider (SAF43)", async () => {
    const nia = await withGoogle("nia-43");
    // Her second Google account, by her own name for it, still connected after this one goes.
    await run(
      `INSERT INTO connector_accounts (user_id, provider, account, subject_hash, market, abilities, sealed_key, sealed_access, access_expires_at)
       VALUES ($1, 'google#work', 'work', $2, 'us', '{mail.read}', 'k', 'a', $3)`,
      [nia.userId, nia.subject, later]
    );
    forgotten.length = 0;
    const { outcome, receipt } = await disconnectWithReceipt({
      userId: nia.userId,
      subjectHash: nia.subject,
      market: "us",
      provider: "google",
      account: "primary",
    });
    expect(outcome.removed).toBe(1);
    expect(outcome.keptForOthers).toBe(true);
    // The cards, the filed bill, its watch and the job that read the mail carry no account: kept.
    expect(
      await rowsOfTheirs(nia.userId, [
        "connector_accounts",
        "work_cards",
        "filed_items",
        "background_tasks",
      ])
    ).toEqual([1, 1, 1, 1]);
    expect(forgotten.filter(({ userId }) => userId === nia.userId)).toEqual([]);
    // Its access went, and the sessions that read it end; nothing kept from Google went.
    const went = receipt.deleted.map(({ store }) => store);
    expect(went).toContain("grant");
    for (const store of ["inbox_cards", "filed_mail", "watches", "work"]) {
      expect(went).not.toContain(store);
    }
    expect(receipt.incomplete).toEqual([]);
    // The account page says what the chat says: what was kept stays, never "deleted" (SAF55).
    expect(receipt.keptForOthers).toBe(true);
    expect(webDoneOf(receipt)).toBe("kept_for_others");
  });

  it("deletes nothing kept from the provider when whether another account stays cannot be read, and says it is not done (SAF43)", async () => {
    const omar = await withGoogle("omar-43");
    listBreaks.add(omar.userId);
    try {
      const { outcome, receipt } = await disconnectWithReceipt({
        userId: omar.userId,
        subjectHash: omar.subject,
        market: "us",
        provider: "google",
        account: "primary",
      });
      expect(outcome.removed).toBe(1);
      expect(outcome.keptForOthers).toBe(false);
      expect(
        await rowsOfTheirs(omar.userId, [
          "work_cards",
          "filed_items",
          "background_tasks",
        ])
      ).toEqual([1, 1, 1]);
      expect(receipt.incomplete).toEqual(
        expect.arrayContaining(["inbox_cards", "filed_mail", "work"])
      );
    } finally {
      listBreaks.delete(omar.userId);
    }
  });

  it("deletes nothing kept from the provider when the named account matches none of theirs, so their only one stays (SAF43, the cold check)", async () => {
    // Her one Google account is kept as "primary"; the model passed her words for it, "work mail".
    // The real removal takes no account by that name, so the one she has stays connected, and
    // what came from it may not go (this file's removal stand-in ignores the name: only the
    // copies are asserted).
    const lea = await withGoogle("lea-43");
    const { outcome } = await disconnectWithReceipt({
      userId: lea.userId,
      subjectHash: lea.subject,
      market: "us",
      provider: "google",
      account: "work mail",
    });
    expect(outcome.keptForOthers).toBe(true);
    expect(
      await rowsOfTheirs(lea.userId, [
        "work_cards",
        "filed_items",
        "background_tasks",
      ])
    ).toEqual([1, 1, 1]);
  });

  it('deletes nothing kept from the provider when "primary" is said and only a further account is left (SAF56)', async () => {
    // Her first Google account went earlier; "work", a further one, is the only one left, keyed
    // google#work. "primary" names no row of hers now, so the removal takes nothing and "work"
    // stays connected: what came from Google may not go.
    const zoe = await withGoogle("zoe-56");
    // Her style note was the first account's, and went with it.
    await run(`DELETE FROM work_style_notes WHERE user_id = $1`, [zoe.userId]);
    await run(
      `UPDATE connector_accounts SET provider = 'google#work', account = 'work' WHERE user_id = $1`,
      [zoe.userId]
    );
    const { outcome } = await disconnectWithReceipt({
      userId: zoe.userId,
      subjectHash: zoe.subject,
      market: "us",
      provider: "google",
      account: "primary",
    });
    expect(outcome.keptForOthers).toBe(true);
    expect(
      await rowsOfTheirs(zoe.userId, [
        "connector_accounts",
        "work_cards",
        "filed_items",
        "background_tasks",
      ])
    ).toEqual([1, 1, 1, 1]);
  });

  it("owes no session an end when nothing came from the account", async () => {
    const dev = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "dev-2", word: "dev-2word" }
    );
    const { outcome, receipt, owesSessions } = await disconnectWithReceipt({
      userId: dev.userId,
      subjectHash: dev.subject,
      market: "us",
      provider: "google",
    });
    expect(outcome.removed).toBe(0);
    expect(owesSessions).toBe(false);
    expect(receipt).toMatchObject({ connected: false, deleted: [] });
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM app_deletions WHERE user_id = '${dev.userId}' AND sessions_ended_at IS NULL`
      )
    ).toBe(0);
  });

  it("ends access under a legal hold, keeps the copies, and says so", async () => {
    const asha = await withGoogle("asha-2");
    await run(`INSERT INTO audit_legal_holds (reason_code) VALUES ('counsel')`);
    try {
      const { outcome, receipt } = await disconnectWithReceipt({
        userId: asha.userId,
        subjectHash: asha.subject,
        market: "us",
        provider: "google",
      });
      expect(outcome.removed).toBe(1);
      expect(receipt.held).toBe(true);
      expect(
        await countRows(
          client,
          `SELECT count(*) n FROM connector_accounts WHERE user_id = '${asha.userId}'`
        )
      ).toBe(0);
      expect(
        await rowsOfTheirs(asha.userId, [
          "work_cards",
          "filed_items",
          "background_tasks",
        ])
      ).toEqual([1, 1, 1]);
      const lines = disconnectReceiptLines({
        copy: controlPlane.copy.rights,
        receipt,
        vendorLine: "x",
      });
      expect(lines[1]).toBe(
        "A legal hold keeps what came from Google for now, so only my access went. It's deleted when the hold ends."
      );
      const ended: string[] = [];
      await endSessionsOwed((_channel, conversationId) => {
        ended.push(conversationId);
        return Promise.resolve();
      }, Date.now() + 30_000);
      expect(ended).not.toContain(asha.conversationId);
    } finally {
      await run(`UPDATE audit_legal_holds SET released_at = now()`);
    }
  });

  it("deletes what a hold kept once the hold ends, and owes its sessions an end (finding 120)", async () => {
    const lena = await withGoogle("lena-120");
    await run(`INSERT INTO audit_legal_holds (reason_code) VALUES ('counsel')`);
    try {
      await disconnectWithReceipt({
        userId: lena.userId,
        subjectHash: lena.subject,
        market: "us",
        provider: "google",
      });
      expect(await deleteReleasedCopies()).toBe(0);
    } finally {
      await run(`UPDATE audit_legal_holds SET released_at = now()`);
    }
    await deleteReleasedCopies();
    expect(
      await rowsOfTheirs(lena.userId, ["work_cards", "filed_items"]),
      "the hold ended and its copies stayed"
    ).toEqual([0, 0]);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM app_deletions WHERE user_id = '${lena.userId}' AND held = 'no' AND sessions_ended_at IS NULL`
      )
    ).toBe(1);
  });

  it("never says a hold keeps it when the hold could not be read (finding 120)", async () => {
    const omar = await withGoogle("omar-120");
    await run(`ALTER TABLE audit_legal_holds RENAME TO audit_legal_holds_away`);
    let receipt;
    try {
      ({ receipt } = await disconnectWithReceipt({
        userId: omar.userId,
        subjectHash: omar.subject,
        market: "us",
        provider: "google",
      }));
    } finally {
      await run(
        `ALTER TABLE audit_legal_holds_away RENAME TO audit_legal_holds`
      );
    }
    expect(receipt.held, "a database error was read as a legal hold").toBe(
      false
    );
    const lines = disconnectReceiptLines({
      copy: controlPlane.copy.rights,
      receipt,
      vendorLine: "x",
    });
    expect(lines.join(" ")).not.toContain(
      controlPlane.copy.rights.disconnectHeld.replaceAll(
        "{{provider}}",
        "Google"
      )
    );
    expect(lines[1]).toBe(
      controlPlane.copy.rights.disconnectHoldUnread.replaceAll(
        "{{provider}}",
        "Google"
      )
    );
    // Kept as a hold would keep it, until a read can say no hold covers it.
    expect(await rowsOfTheirs(omar.userId, ["work_cards"])).toEqual([1]);
    await deleteReleasedCopies();
    expect(await rowsOfTheirs(omar.userId, ["work_cards"])).toEqual([0]);
  });
});

/** An account the connection service holds for them at this app, active, as their code leaves it. */
async function heldAt(
  person: Awaited<ReturnType<typeof aPersonWhoUsedEverything>>,
  app: string
) {
  const id = await holdAppAccount({
    userId: person.userId,
    ownerRef: `u_${"d".repeat(64)}`,
    subjectHash: person.subject,
    market: "us",
    app,
    connectKind: "oauth-managed",
    accountId: `ca_${app}_${randomUUID().slice(0, 8)}`,
    holdUntil: new Date(Date.now() + 600_000),
  });
  await activateAppAccount({ id, userId: person.userId, now: new Date() });
  return id;
}

/**
 * Our copy of a draft the mail desk saved in their Outlook through the account the service holds,
 * and the style note learnt from it, each on that account (OLK27).
 */
async function aHeldDraftAndNote(
  person: Awaited<ReturnType<typeof aPersonWhoUsedEverything>>,
  account: string
) {
  await run(
    `INSERT INTO work_drafts (user_id, provider, app_connection_id, conversation_id, "to", cc, subject, body, expires_at)
     VALUES ($1, 'microsoft', $2, $3, array['ana@example.com'], array[]::text[], 'Lunch', 'Friday works.', $4)`,
    [person.userId, account, person.conversationId, later]
  );
  await run(
    `INSERT INTO work_style_notes (user_id, provider, app_connection_id, note) VALUES ($1, 'microsoft', $2, '{"greeting":"hi"}')`,
    [person.userId, account]
  );
}

/** A card the work desk made from their Outlook through the relay: our own copy, under Microsoft. */
async function aMicrosoftCard(
  person: Awaited<ReturnType<typeof aPersonWhoUsedEverything>>
) {
  const { userId, workspaceId, conversationId, subject, owner } = person;
  await run(
    `INSERT INTO work_cards (tag, kind, user_id, scope_user_id, workspace_id, conversation_id, market, subject_hash, provider, card, expires_at)
     VALUES ($1, 'inbox', $2, $3, $4, $5, 'us', $6, 'microsoft', '{}', $7)`,
    [
      `t${randomUUID().slice(0, 6)}`,
      userId,
      owner,
      workspaceId,
      conversationId,
      subject,
      later,
    ]
  );
}

/** Their deletion rows still owed an end of their sessions. */
const sessionsOwed = (userId: string) =>
  countRows(
    client,
    `SELECT count(*) n FROM app_deletions WHERE user_id = '${userId}' AND sessions_ended_at IS NULL`
  );

// The cold check of 2026-11-27: "disconnect Microsoft" with an Outlook the connection service holds
// left the sessions that read it, a Teams it held and a project their mail went into, under a
// receipt saying everything kept of it was deleted; the account page's "disconnect Outlook" too.
describe("a disconnect of what the connection service holds for them (OLK14)", () => {
  it("takes every account it holds for Microsoft, ends the sessions that read them, and forgets the project their mail went into", async () => {
    atService.length = 0;
    forgotten.length = 0;
    const kai = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "kai-olk", word: "kai-olkword" }
    );
    await heldAt(kai, "outlook");
    await heldAt(kai, "microsoft_teams");
    await aMicrosoftCard(kai);
    const { receipt, owesSessions } = await disconnectWithReceipt({
      userId: kai.userId,
      subjectHash: kai.subject,
      market: "us",
      provider: "microsoft",
    });
    expect(atService.toSorted()).toEqual(["microsoft_teams", "outlook"]);
    expect(await appStatesOf(kai.userId)).toEqual(new Map());
    expect(owesSessions).toBe(true);
    expect(receipt).toMatchObject({
      connected: true,
      vendor: "revoked",
      held: false,
      incomplete: [],
    });
    expect(
      Object.fromEntries(
        receipt.deleted.map(({ store, count }) => [store, count])
      )
    ).toMatchObject({ inbox_cards: 1, code_projects: 1, sessions: 1 });
    expect(forgotten).toEqual([{ userId: kai.userId, account: "microsoft" }]);
    expect(await rowsOfTheirs(kai.userId, ["work_cards"])).toEqual([0]);
    expect(await sessionsOwed(kai.userId)).toBe(1);
    // The sweep takes a few rows at a time, the oldest first: as many sweeps as it takes.
    const ended: string[] = [];
    for (let sweep = 0; sweep < 4; sweep += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One sweep after another, as the schedule runs them.
      await endSessionsOwed((_channel, conversationId) => {
        ended.push(conversationId);
        return Promise.resolve();
      }, Date.now() + 30_000);
    }
    expect(ended).toContain(kai.conversationId);
    expect(await sessionsOwed(kai.userId)).toBe(0);
  });

  it("takes only the Outlook the account page names, with what our own reads of it kept, and owes its sessions an end", async () => {
    atService.length = 0;
    forgotten.length = 0;
    const lea = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "lea-olk", word: "lea-olkword" }
    );
    await heldAt(lea, "outlook");
    await heldAt(lea, "microsoft_teams");
    await aMicrosoftCard(lea);
    const result = await disconnectStandIn({
      userId: lea.userId,
      subjectHash: lea.subject,
      market: "us",
      app: "outlook",
    });
    expect(result).toMatchObject({ outcome: "gone", revoke: "revoked" });
    expect(atService).toEqual(["outlook"]);
    expect([...(await appStatesOf(lea.userId))]).toEqual([
      ["microsoft_teams", "active"],
    ]);
    expect(await rowsOfTheirs(lea.userId, ["work_cards"])).toEqual([0]);
    expect(forgotten).toEqual([{ userId: lea.userId, account: "microsoft" }]);
    expect(await sessionsOwed(lea.userId)).toBe(1);
    const ended: string[] = [];
    for (let sweep = 0; sweep < 4; sweep += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One sweep after another, as the schedule runs them.
      await endSessionsOwed((_channel, conversationId) => {
        ended.push(conversationId);
        return Promise.resolve();
      }, Date.now() + 30_000);
    }
    expect(ended).toContain(lea.conversationId);
  });

  it("takes our copies of the drafts saved through the Outlook it held and the style note learnt from it, and names them (OLK27)", async () => {
    atService.length = 0;
    forgotten.length = 0;
    const noa = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "noa-olk", word: "noa-olkword" }
    );
    const outlook = await heldAt(noa, "outlook");
    await aHeldDraftAndNote(noa, outlook);
    const { receipt } = await disconnectWithReceipt({
      userId: noa.userId,
      subjectHash: noa.subject,
      market: "us",
      provider: "microsoft",
    });
    expect(atService).toEqual(["outlook"]);
    expect(
      Object.fromEntries(
        receipt.deleted.map(({ store, count }) => [store, count])
      )
    ).toMatchObject({ drafts: 1, style_note: 1 });
    expect(
      await rowsOfTheirs(noa.userId, ["work_drafts", "work_style_notes"])
    ).toEqual([0, 0]);
    // The account page's "disconnect Outlook" takes them the same way.
    const ivo = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "ivo-olk", word: "ivo-olkword" }
    );
    await aHeldDraftAndNote(ivo, await heldAt(ivo, "outlook"));
    expect(
      await disconnectStandIn({
        userId: ivo.userId,
        subjectHash: ivo.subject,
        market: "us",
        app: "outlook",
      })
    ).toMatchObject({ outcome: "gone" });
    expect(
      await rowsOfTheirs(ivo.userId, ["work_drafts", "work_style_notes"])
    ).toEqual([0, 0]);
  });

  it("deletes an app our own tools never read at the service alone, as the account page always has", async () => {
    atService.length = 0;
    forgotten.length = 0;
    const max = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "max-olk", word: "max-olkword" }
    );
    await heldAt(max, "microsoft_teams");
    await aMicrosoftCard(max);
    const result = await disconnectStandIn({
      userId: max.userId,
      subjectHash: max.subject,
      market: "us",
      app: "microsoft_teams",
    });
    expect(result).toMatchObject({ outcome: "gone" });
    expect(atService).toEqual(["microsoft_teams"]);
    expect(forgotten).toEqual([]);
    expect(await rowsOfTheirs(max.userId, ["work_cards"])).toEqual([1]);
    expect(await sessionsOwed(max.userId)).toBe(0);
  });

  it("under a legal hold ends their access to it, keeps the copies and the sessions, and says so", async () => {
    atService.length = 0;
    const ivy = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "ivy-olk", word: "ivy-olkword" }
    );
    await heldAt(ivy, "outlook");
    await aMicrosoftCard(ivy);
    await run(`INSERT INTO audit_legal_holds (reason_code) VALUES ('counsel')`);
    try {
      const { receipt, owesSessions } = await disconnectWithReceipt({
        userId: ivy.userId,
        subjectHash: ivy.subject,
        market: "us",
        provider: "microsoft",
      });
      expect(atService).toEqual(["outlook"]);
      expect(receipt).toMatchObject({ connected: true, held: true });
      expect(owesSessions).toBe(false);
      expect(await rowsOfTheirs(ivy.userId, ["work_cards"])).toEqual([1]);
      expect(await sessionsOwed(ivy.userId)).toBe(0);
    } finally {
      await run(`UPDATE audit_legal_holds SET released_at = now()`);
    }
  });
});

const day = 86_400_000;

/**
 * A deletion row as the old code wrote one under a hold (S2): `held` 'yes' whether a hold stood or
 * its read failed (`.catch(() => true)`), its copies kept, its sessions marked ended.
 */
async function anOldHeldRow(input: {
  readonly userId: string;
  readonly subject: string;
  readonly scope: "disconnect" | "imported";
  readonly requestedAt: Date;
  readonly held?: "yes" | "unread";
}) {
  const { rows } = await client.query(
    `INSERT INTO app_deletions (user_id, subject_hash, market, scope, provider, requested_at, deleted_here_at, held, vendor_step, counts, sessions_ended_at)
     VALUES ($1, $2, 'us', $3, 'google', $4, $4, $6, $5, '{"grant":1}', $4) RETURNING id`,
    [
      input.userId,
      input.subject,
      input.scope,
      input.requestedAt.toISOString(),
      input.scope === "disconnect" ? "revoked" : null,
      input.held ?? "yes",
    ]
  );
  const [row] = z.array(z.object({ id: z.string() })).parse(rows);
  if (!row) throw new Error("No deletion row.");
  return row.id;
}

/** A card, a reply watch and an order followed from their mail, made at `at`. */
async function copiesMadeAt(
  person: Awaited<ReturnType<typeof aPersonWhoUsedEverything>>,
  at: Date,
  tag: string
) {
  const { userId, workspaceId, conversationId, subject, owner } = person;
  await run(
    `INSERT INTO work_cards (tag, kind, user_id, scope_user_id, workspace_id, conversation_id, market, subject_hash, provider, card, expires_at, created_at)
     VALUES ($1, 'inbox', $2, $3, $4, $5, 'us', $6, 'google', '{}', $7, $8)`,
    [
      `t${randomUUID().slice(0, 6)}`,
      userId,
      owner,
      workspaceId,
      conversationId,
      subject,
      later,
      at.toISOString(),
    ]
  );
  await run(
    `INSERT INTO monitors (workspace_id, created_by_user_id, market, conversation_channel, conversation_id, kind, label, target, next_check_at, expires_at, created_at)
     VALUES ($1, $2, 'us', 'simulator', $3, 'reply', $4, '{"kind":"reply","threadId":"x"}', now(), $5, $6)`,
    [workspaceId, owner, conversationId, tag, later, at.toISOString()]
  );
  await run(
    `INSERT INTO followed_orders (id, user_id, market, store, country, order_id, stage, record, mail_provider, created_at)
     VALUES ($1, $2, 'us', 'shop', 'US', $3, 'placed', '{}', 'google', $4)`,
    [randomUUID(), userId, tag, at.toISOString()]
  );
}

/** How many of their cards, reply watches and followed orders are still here. */
async function copiesLeft(userId: string) {
  return Promise.all([
    countRows(
      client,
      `SELECT count(*) n FROM work_cards WHERE user_id = '${userId}'`
    ),
    countRows(
      client,
      `SELECT count(*) n FROM monitors WHERE created_by_user_id = 'better-auth:${userId}' AND kind = 'reply'`
    ),
    countRows(
      client,
      `SELECT count(*) n FROM followed_orders WHERE user_id = '${userId}'`
    ),
  ]);
}

describe("a legal hold's release (S2)", () => {
  it("takes what the deletion would have taken on the day it was asked, never what came after", async () => {
    const nina = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "nina-s2", word: "nina-s2word" }
    );
    const asked = new Date(Date.now() - 30 * day);
    await copiesMadeAt(nina, new Date(asked.getTime() - day), "before");
    // Connected again after the request: what that account made since is not the request's.
    await copiesMadeAt(nina, new Date(), "after");
    const id = await anOldHeldRow({
      userId: nina.userId,
      subject: nina.subject,
      scope: "disconnect",
      requestedAt: asked,
    });
    await deleteReleasedCopies();
    expect(
      await copiesLeft(nina.userId),
      "the release took rows made after the deletion was asked"
    ).toEqual([1, 1, 1]);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM app_deletions WHERE id = '${id}' AND held = 'no'`
      ),
      "the row the old code wrote under a hold is taken for a hold, and runs once none stands"
    ).toBe(1);
  });

  it("ends only the sessions that were there when it was asked", async () => {
    const ivan = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "ivan-s2", word: "ivan-s2word" }
    );
    const asked = new Date(Date.now() - 30 * day);
    const older = await ensureConversation(database, {
      channel: "simulator",
      providerConversationId: "thread-ivan-s2-old",
      userId: ivan.userId,
      market: "us",
    });
    await run(`UPDATE conversations SET created_at = $1 WHERE id = $2`, [
      new Date(asked.getTime() - day).toISOString(),
      older,
    ]);
    await copiesMadeAt(ivan, new Date(asked.getTime() - day), "before");
    await anOldHeldRow({
      userId: ivan.userId,
      subject: ivan.subject,
      scope: "disconnect",
      requestedAt: asked,
    });
    await deleteReleasedCopies();
    const ended: string[] = [];
    await endSessionsOwed((_channel, conversationId) => {
      ended.push(conversationId);
      return Promise.resolve();
    }, Date.now() + 30_000);
    expect(ended).toContain(older);
    expect(
      ended,
      "a conversation begun after the deletion was asked was ended by its release"
    ).not.toContain(ivan.conversationId);
  });

  it("ends a session there when it was asked and keeps one begun since, in a chat that was there then (B2A2, B2V5)", async () => {
    const wren = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "wren-b2v5", word: "wren-b2v5word" }
    );
    const asked = new Date(Date.now() - 30 * day);
    const before = new Date(asked.getTime() - 10 * day).toISOString();
    const since = new Date(asked.getTime() + 10 * day).toISOString();
    const chat = async (thread: string) => {
      const id = await ensureConversation(database, {
        channel: "simulator",
        providerConversationId: thread,
        userId: wren.userId,
        market: "us",
      });
      await run(`UPDATE conversations SET created_at = $1 WHERE id = $2`, [
        before,
        id,
      ]);
      return id;
    };
    // Two chats there when it was asked: one whose session began then, one whose began since.
    const then = await chat("thread-wren-then");
    const beganLater = await chat("thread-wren-later");
    await client.exec(`
      CREATE SCHEMA workflow;
      CREATE TABLE workflow.workflow_runs (
        id text PRIMARY KEY, attributes jsonb, status text,
        created_at timestamptz, updated_at timestamptz
      );
      CREATE TABLE workflow.workflow_hooks (run_id text, token text);
    `);
    try {
      await run(
        `INSERT INTO workflow.workflow_runs (id, attributes, status, created_at, updated_at) VALUES
         ('root-then', '{}', 'completed', $1, $1), ('root-later', '{}', 'completed', $2, $2)`,
        [before, since]
      );
      await run(
        `INSERT INTO workflow.workflow_hooks (run_id, token) VALUES ('root-then', $1), ('root-later', $2)`,
        [
          `eve:inbox:v1:simulator:${then}`,
          `eve:inbox:v1:simulator:${beganLater}`,
        ]
      );
      // A session of theirs found by who started it, not by a chat, begun since.
      await run(
        `INSERT INTO workflow.workflow_runs (id, attributes, status, created_at, updated_at) VALUES ('root-owned-later', '{}', 'completed', $1, $1)`,
        [since]
      );
      await run(
        `INSERT INTO agent_sessions (session_id, workspace_id, created_by_user_id) VALUES ('root-owned-later', $1, $2)`,
        [wren.workspaceId, `better-auth:${wren.userId}`]
      );
      await anOldHeldRow({
        userId: wren.userId,
        subject: wren.subject,
        scope: "disconnect",
        requestedAt: asked,
      });
      await deleteReleasedCopies();
      const ended: string[] = [];
      await endSessionsOwed((_channel, conversationId) => {
        ended.push(conversationId);
        return Promise.resolve();
      }, Date.now() + 30_000);
      expect(ended).toContain(then);
      expect(
        ended,
        "a chat whose session began after the deletion was asked had it ended by the release"
      ).not.toContain(beganLater);
      const { rows } = await client.query(
        `SELECT id FROM workflow.workflow_runs ORDER BY id`
      );
      expect(
        z
          .array(z.object({ id: z.string() }))
          .parse(rows)
          .map(({ id }) => id),
        "the release deleted the framework rows of a session begun after the deletion was asked"
      ).toEqual(["root-later", "root-owned-later"]);
    } finally {
      await client.exec(`DROP SCHEMA workflow CASCADE;`);
    }
  });

  it("keeps what the connection made since, for a deletion that kept the connection", async () => {
    const tara = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "tara-s2", word: "tara-s2word" }
    );
    const asked = new Date(Date.now() - 30 * day);
    await copiesMadeAt(tara, new Date(asked.getTime() - day), "before");
    await copiesMadeAt(tara, new Date(), "after");
    // Still connected: a deletion of what was kept leaves the connection, and it learns again.
    await run(
      `INSERT INTO connector_accounts (user_id, provider, subject_hash, market, abilities, sealed_key, sealed_access, access_expires_at)
       VALUES ($1, 'google', $2, 'us', '{mail.read}', 'k', 'a', $3)`,
      [tara.userId, tara.subject, later]
    );
    await run(
      `INSERT INTO work_style_notes (user_id, provider, note, created_at) VALUES ($1, 'google', '{"greeting":"hi"}', $2)`,
      [tara.userId, new Date().toISOString()]
    );
    await anOldHeldRow({
      userId: tara.userId,
      subject: tara.subject,
      scope: "imported",
      requestedAt: asked,
    });
    await deleteReleasedCopies();
    expect(
      await copiesLeft(tara.userId),
      "the release took what the connection made after the deletion was asked"
    ).toEqual([1, 1, 1]);
    expect(
      await countRows(
        client,
        `SELECT count(*) n FROM work_style_notes WHERE user_id = '${tara.userId}'`
      ),
      "a style note learnt after the request went with the release"
    ).toBe(1);
  });

  it("tells them, with the receipt a deletion gives, what the hold had kept and that it is deleted now", async () => {
    const omid = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "omid-s2", word: "omid-s2word" }
    );
    const asked = new Date(Date.now() - 30 * day);
    await copiesMadeAt(omid, new Date(asked.getTime() - day), "before");
    const id = await anOldHeldRow({
      userId: omid.userId,
      subject: omid.subject,
      scope: "disconnect",
      requestedAt: asked,
    });
    told.length = 0;
    await deleteReleasedCopies();
    const said = told.find(({ key }) => key === `hold-released:${id}`);
    expect(said, "nobody was told the hold had ended").toBeDefined();
    const lines = said?.text.split("\n") ?? [];
    expect(lines[0]).toBe(
      controlPlane.copy.rights.disconnectHoldReleased.replaceAll(
        "{{provider}}",
        "Google"
      )
    );
    expect(lines[1]).toBe(
      "Deleted here: 1 cards of your inbox or deals, 1 watches on your mail or calendar, 1 orders I was following from your mail, 1 code projects it went into and what the AI held of our chats."
    );
  });

  it("never tells a row kept only because its hold could not be read that a hold has ended (B2V3)", async () => {
    const una = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "una-b2v3", word: "una-b2v3word" }
    );
    const asked = new Date(Date.now() - 30 * day);
    await copiesMadeAt(una, new Date(asked.getTime() - day), "before");
    const id = await anOldHeldRow({
      userId: una.userId,
      subject: una.subject,
      scope: "disconnect",
      requestedAt: asked,
      held: "unread",
    });
    told.length = 0;
    await deleteReleasedCopies();
    const said = told.find(({ key }) => key === `hold-released:${id}`);
    const first = said?.text.split("\n")[0];
    expect(
      first,
      "a person told 'I couldn't check whether a legal hold keeps it' was then told the legal hold has ended"
    ).not.toBe(
      controlPlane.copy.rights.disconnectHoldReleased.replaceAll(
        "{{provider}}",
        "Google"
      )
    );
    expect(first).toBe(
      controlPlane.copy.rights.disconnectHoldCheckedNow.replaceAll(
        "{{provider}}",
        "Google"
      )
    );
  });

  it("puts on its record a release whose message did not reach them (B2V3)", async () => {
    const vic = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "vic-b2v3", word: "vic-b2v3word" }
    );
    const asked = new Date(Date.now() - 30 * day);
    await copiesMadeAt(vic, new Date(asked.getTime() - day), "before");
    await anOldHeldRow({
      userId: vic.userId,
      subject: vic.subject,
      scope: "imported",
      requestedAt: asked,
    });
    channel.failures.length = 0;
    channel.lands = false;
    try {
      await deleteReleasedCopies();
    } finally {
      channel.lands = true;
    }
    expect(
      channel.failures.map(({ where }) => where),
      "a release's message the channel did not take was dropped with no record that they were not told"
    ).toContain("held copies told");
  });

  it("reaches a released row behind ten whose release keeps breaking (B2V4)", async () => {
    const broken = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "broken-b2v4", word: "broken-b2v4word" }
    );
    const fine = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "fine-b2v4", word: "fine-b2v4word" }
    );
    breaks.add(broken.userId);
    try {
      for (let index = 0; index < 10; index += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Ten rows, in order.
        await anOldHeldRow({
          userId: broken.userId,
          subject: broken.subject,
          scope: "imported",
          requestedAt: new Date(Date.now() - (200 - index) * day),
        });
      }
      const id = await anOldHeldRow({
        userId: fine.userId,
        subject: fine.subject,
        scope: "imported",
        requestedAt: new Date(Date.now() - 100 * day),
      });
      await deleteReleasedCopies();
      await deleteReleasedCopies();
      expect(
        await countRows(
          client,
          `SELECT count(*) n FROM app_deletions WHERE id = '${id}' AND held = 'no'`
        ),
        "ten rows whose release threw stayed first in line, so a released row behind them was never read"
      ).toBe(1);
    } finally {
      breaks.delete(broken.userId);
      await run(`DELETE FROM app_deletions WHERE user_id = $1`, [
        broken.userId,
      ]);
    }
  });

  it("reaches a row released later, however many stay held before it", async () => {
    const held = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "held-s2", word: "held-s2word" }
    );
    const freed = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "freed-s2", word: "freed-s2word" }
    );
    const { rows } = await client.query(
      `INSERT INTO audit_subjects (subject_hash) VALUES ($1) RETURNING subject_id`,
      [held.subject]
    );
    const [subject] = z.array(z.object({ subject_id: z.string() })).parse(rows);
    await run(
      `INSERT INTO audit_legal_holds (subject_id, reason_code) VALUES ($1, 'counsel')`,
      [subject?.subject_id]
    );
    try {
      for (let index = 0; index < 11; index += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Eleven rows, in order.
        await anOldHeldRow({
          userId: held.userId,
          subject: held.subject,
          scope: "imported",
          requestedAt: new Date(Date.now() - (90 - index) * day),
        });
      }
      const released = await anOldHeldRow({
        userId: freed.userId,
        subject: freed.subject,
        scope: "imported",
        requestedAt: new Date(Date.now() - 30 * day),
      });
      await deleteReleasedCopies();
      await deleteReleasedCopies();
      expect(
        await countRows(
          client,
          `SELECT count(*) n FROM app_deletions WHERE id = '${released}' AND held = 'no'`
        ),
        "ten rows still held before it kept a released row from ever being read"
      ).toBe(1);
      expect(
        await countRows(
          client,
          `SELECT count(*) n FROM app_deletions WHERE user_id = '${held.userId}' AND held = 'yes'`
        )
      ).toBe(11);
    } finally {
      await run(`UPDATE audit_legal_holds SET released_at = now()`);
    }
  });

  it("reads no held row at all while a hold on everything stands", async () => {
    const kai = await aPersonWhoUsedEverything(
      { client, database },
      { externalId: "kai-s2", word: "kai-s2word" }
    );
    await anOldHeldRow({
      userId: kai.userId,
      subject: kai.subject,
      scope: "imported",
      requestedAt: new Date(Date.now() - 30 * day),
    });
    await run(`INSERT INTO audit_legal_holds (reason_code) VALUES ('counsel')`);
    try {
      expect(await heldAppDeletions(database, 10)).toEqual([]);
    } finally {
      await run(`UPDATE audit_legal_holds SET released_at = now()`);
    }
  });
});
