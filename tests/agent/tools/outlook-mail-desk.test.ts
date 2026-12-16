/**
 * The mail desk on an Outlook the app-connection service holds (OLK27), from the tool to a fake
 * Graph in one process: real SQL (PGlite with the tree's migrations), the real composition's gates
 * for that person at `internal`, the relay adapters and the service's own adapter on a fake service
 * in its own wire format. The cold check of 2026-11-27 found the style note and our copy of a saved
 * draft refused by the database for such an Outlook (`work_style_notes_connection_fk`,
 * `work_drafts_connection_fk`): each row's key named a grant of ours, which a held Outlook never
 * has, so the note was learnt from fifty relayed reads and then thrown away, and a draft was made
 * in their mailbox while the tool said it failed. Here each is kept on the account the service
 * holds, goes the moment that account is asked to go, and goes with its person. Where it meets
 * `release/v0.33.19` (SXR24): those copies are sealed at rest as every draft and note is (DAR2),
 * and a forget reaches them as it reaches one on a grant of ours (the forget redesign). The model
 * that writes a draft's words and the content screen are stood in for at their own modules.
 * Made-up people and keys only; nobody's mail is read.
 */
import type { ToolContext } from "eve/tools";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { subjectHash } from "@shared/identity/subject-hash";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { readEverySignoff } from "@tests/helpers/compliance";
import { FakeComposio, fakeComposioHost } from "@tests/helpers/fake-composio";
import { graphCalendar, graphMail } from "@tests/helpers/outlook-calls";
import type { SeenRequest } from "@tests/helpers/outlook-calls";
import { applyTreeSchema, seedPerson } from "@tests/helpers/living-world";
import { toolContextFor } from "@tests/helpers/tool-context";

// A whole composition and a database per file: well past the 5 s default on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const pglite = new PGlite();
const testDb = drizzle(pglite);

interface Wiring {
  composition?: Composition;
}
const state = vi.hoisted((): Wiring => ({}));

/**
 * The model that writes a draft's words, stood in for: the same short reply every time, ended as a
 * whole answer is, since a body cut at its cap never becomes their draft (SXS4-7).
 */
const writer = vi.hoisted(() => ({
  complete: () =>
    Promise.resolve({
      text: "Friday works for me.\n\nThanks",
      finishReason: "stop",
    }),
}));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return testDb;
  },
}));
// The real composition, with the draft writer's model stood in for on every market's stack: a
// composition and a stack are plain records of its ports, so each is spread as it is built.
vi.mock("@compose/production", () => ({
  get productionComposition() {
    const real = state.composition;
    if (!real) return real;
    return {
      ...real,
      stackFor: (...args: Parameters<Composition["stackFor"]>) => ({
        ...real.stackFor(...args),
        llm: writer,
      }),
    };
  },
}));
// The content screen reads each item with a model, as decision 25's question does: stood in for.
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (_ctx: Pick<ToolContext, "session">, read: string) =>
    Promise.resolve(z.json().parse(JSON.parse(read))),
}));
vi.mock("@agent/lib/google-workspace/work-inbox", () => ({
  checkWorkInbox: () => Promise.resolve(),
}));

const {
  mailDraftReply,
  mailDraftsList,
  styleNote,
  styleNoteChange,
  styleNoteLearn,
} = await import("@agent/tools/triage");
const { activateAppAccount, holdAppAccount } =
  await import("@db/services/app-connections");
const { appOwnerRefOf } = await import("@agent/lib/apps/connection/owner");
const { disconnectApp } = await import("@agent/lib/apps/connection/disconnect");
const { forgetWhatTheyAsked } = await import("@agent/lib/memory/forget");
const { memoryBackendFor } = await import("@agent/lib/memory-backend");
const { ensureScope } = await import("@db/services/scope");

// Keys built at run time, never literals.
const key = ["cmp", "test", "x".repeat(16)].join("_");

const isCalendar = (url: string) =>
  /\/(?:calendarView|events|calendar|calendars)(?:\/|$|\?)/u.test(
    new URL(url).pathname
  );

async function seen(request: Request): Promise<SeenRequest> {
  const text = await request.text();
  return {
    method: request.method,
    url: request.url,
    headers: Object.fromEntries(request.headers),
    body: text === "" ? undefined : text,
  };
}

const answerFor = (request: SeenRequest) =>
  isCalendar(request.url) ? graphCalendar(request) : graphMail(request);

const fake = new FakeComposio({ main: key });
let signInId = "";

/** A person on Telegram whose Outlook the service holds, connected and theirs: its row's id. */
async function personWithHeldOutlook(chat: number) {
  const person = await seedPerson(testDb, { chat, disclosedAt: new Date() });
  const owner = appOwnerRefOf(person.userId);
  const account = fake.addAccount({
    user_id: owner,
    app: "outlook",
    authConfig: signInId,
  });
  const subject = subjectHash("telegram", String(chat));
  const row = await holdAppAccount({
    userId: person.userId,
    ownerRef: owner,
    subjectHash: subject,
    market: "us",
    app: "outlook",
    connectKind: "oauth-managed",
    accountId: account.id,
    holdUntil: new Date(Date.now() + 600_000),
  });
  await activateAppAccount({ id: row, userId: person.userId, now: new Date() });
  const ctx = toolContextFor({
    auth: {
      current: messagingAuth({
        userId: person.userId,
        channel: "telegram",
        conversationId: person.conversationId,
        conversation: { channel: "telegram", conversationId: String(chat) },
        market: "us",
        route: "tools",
        turnKey: `turn-desk-${String(chat)}`,
        inboundId: 1n,
        subjectHash: subject,
      }),
      initiator: null,
    },
  });
  return { ...person, row, subject, ctx };
}

const rowSchema = z.array(
  z.object({
    provider: z.string(),
    app_connection_id: z.string().nullable(),
    grant_provider: z.string().nullable(),
  })
);

/** Their style note rows: where each hangs, by the account it came through. */
async function notesOf(userId: string) {
  const { rows } = await pglite.query(
    `SELECT provider, app_connection_id, grant_provider, learning, note FROM work_style_notes WHERE user_id = $1`,
    [userId]
  );
  return z
    .array(
      z.object({
        provider: z.string(),
        app_connection_id: z.string().nullable(),
        grant_provider: z.string().nullable(),
        learning: z.string(),
        note: z.unknown(),
      })
    )
    .parse(rows);
}

/** Our copies of the drafts saved for them: where each hangs. */
async function draftsOf(userId: string) {
  const { rows } = await pglite.query(
    `SELECT provider, app_connection_id, grant_provider FROM work_drafts WHERE user_id = $1`,
    [userId]
  );
  return rowSchema.parse(rows);
}

const relayedSince = (from: number) =>
  fake.proxied
    .slice(from)
    .map((request) => `${request.method} ${new URL(request.url).pathname}`);

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
  signInId = fake.addAuthConfig({
    toolkit: { slug: "outlook" },
    auth_scheme: "OAUTH2",
    is_composio_managed: true,
  }).id;
  fake.proxyTarget = async (request) => answerFor(await seen(request));
  // Our own Microsoft app is not registered here, as on a hosted server: no Microsoft keys.
  const env = new Map<string, string>([
    ["COMPOSIO_API_KEY", key],
    ["GOOGLE_OAUTH_CLIENT_ID", "made-up-google-client"],
    ["GOOGLE_OAUTH_CLIENT_SECRET", "made-up-google-secret"],
    [
      "INTERNAL_SUBJECTS",
      [4401, 4402, 4403, 4404, 4405, 4406, 4407]
        .map((chat) => `telegram:${String(chat)}`)
        .join(","),
    ],
  ]);
  state.composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: () => Date.now(),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const { host } = new URL(request.url);
      if (host === fakeComposioHost) return fake.handle(request);
      return new Response(JSON.stringify({ error: { code: 503 } }), {
        status: 503,
      });
    },
    readEnv: (name) => env.get(name),
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve([{ path: "markets.us.status", value: "internal" }]),
  });
});

afterAll(async () => {
  await pglite.close();
});

describe("the mail desk on an Outlook the connection service holds (OLK27)", () => {
  it("learns how they write from its sent mail through the service and keeps the note on that account", async () => {
    const ana = await personWithHeldOutlook(4401);
    const before = fake.proxied.length;
    expect(
      await styleNoteLearn.execute({ provider: "microsoft" }, ana.ctx)
    ).toMatchObject({ learnt: true });
    expect(relayedSince(before)).toContain(
      "GET /v1.0/me/mailFolders/sentitems/messages"
    );
    const [note] = await notesOf(ana.userId);
    expect(note).toMatchObject({
      provider: "microsoft",
      app_connection_id: ana.row,
      grant_provider: null,
      learning: "on",
    });
    expect(note?.note).not.toBeNull();
    // Their own words join it, on the same account.
    const changed = z
      .object({ styleNote: z.string() })
      .parse(
        await styleNoteChange.execute(
          { provider: "microsoft", asked: "less formal with clients" },
          ana.ctx
        )
      );
    expect(changed.styleNote).toContain("less formal with clients");
    expect(await notesOf(ana.userId)).toEqual([
      expect.objectContaining({ app_connection_id: ana.row }),
    ]);
  });

  it("keeps 'don't learn from my mail', said before any note was made, on that account", async () => {
    const ben = await personWithHeldOutlook(4402);
    expect(
      await styleNote.execute(
        { provider: "microsoft", action: "stop" },
        ben.ctx
      )
    ).toMatchObject({ learning: "off" });
    expect(await notesOf(ben.userId)).toEqual([
      expect.objectContaining({
        app_connection_id: ben.row,
        learning: "off",
        note: null,
      }),
    ]);
    expect(
      await styleNote.execute(
        { provider: "microsoft", action: "show" },
        ben.ctx
      )
    ).toMatchObject({
      styleNote: null,
      note: "They asked you not to learn how they write.",
    });
  });

  it("saves a draft in their Outlook and keeps our copy of it, so the drafts to send are found", async () => {
    const cai = await personWithHeldOutlook(4403);
    const before = fake.proxied.length;
    const drafted = z
      .object({
        drafted: z.literal(true),
        saved: z.object({ draftRef: z.string() }),
      })
      .parse(
        await mailDraftReply.execute(
          {
            provider: "microsoft",
            to: ["ana@example.com"],
            subject: "Lunch",
            says: "Friday works",
            save: true,
            withoutStyle: true,
          },
          cai.ctx
        )
      );
    expect(relayedSince(before)).toContain("POST /v1.0/me/messages");
    expect(await draftsOf(cai.userId)).toEqual([
      {
        provider: "microsoft",
        app_connection_id: cai.row,
        grant_provider: null,
      },
    ]);
    const listed = z
      .object({ drafts: z.array(z.object({ draftRef: z.string() })) })
      .parse(await mailDraftsList.execute({}, cai.ctx));
    expect(listed.drafts.map((draft) => draft.draftRef)).toEqual([
      drafted.saved.draftRef,
    ]);
  });

  it("takes our copy of the draft and the note with that account the moment it is asked to go, before the service has answered", async () => {
    const dev = await personWithHeldOutlook(4404);
    await styleNoteLearn.execute({ provider: "microsoft" }, dev.ctx);
    await mailDraftReply.execute(
      {
        provider: "microsoft",
        to: ["ana@example.com"],
        subject: "Lunch",
        says: "Friday works",
        save: true,
        withoutStyle: true,
      },
      dev.ctx
    );
    expect(await notesOf(dev.userId)).toHaveLength(1);
    expect(await draftsOf(dev.userId)).toHaveLength(1);
    // The service does not answer the delete: the account's row stays, going, for the sweep.
    fake.deleteStatus = 503;
    try {
      expect(
        await disconnectApp({
          userId: dev.userId,
          subjectHash: dev.subject,
          app: "outlook",
        })
      ).toEqual({ outcome: "pending" });
    } finally {
      fake.deleteStatus = 200;
    }
    const { rows } = await pglite.query(
      `SELECT state FROM app_connections WHERE id = $1`,
      [dev.row]
    );
    expect(rows).toEqual([{ state: "deleting" }]);
    expect(await notesOf(dev.userId)).toEqual([]);
    expect(await draftsOf(dev.userId)).toEqual([]);
  });

  // OWN2, the step's cold check: a connector part that read their held Outlook and finished while
  // its plan waited on research kept its roster; open work that held its tools stops now, and it
  // and what it read and found go whole, as our own grant's disconnect does it.
  it("stops the work that read it and takes what that work read and found, open or finished", async () => {
    const fay = await personWithHeldOutlook(4406);
    const root = randomUUID();
    const part = randomUUID();
    const insert = (
      id: string,
      values: { parent?: string; root: string; status: string; tools: string }
    ) =>
      pglite.query(
        `INSERT INTO background_tasks (id, parent_id, conversation_id, user_id, market, channel, subject_hash, root_id, kind, label, request, assignment, step_limit, deadline_at, budget_micros, trace_id, status, granted_tools, report)
         VALUES ($1, $2, $3, $4, 'us', 'telegram', $5, $6, 'connector', 'People', 'job', 'job', 10, now() + interval '1 hour', 1000, 'trace', $7, $8::jsonb, '{"claims":[{"text":"fayhandback","evidence":["r1"]}],"could_not_check":[]}')`,
        [
          id,
          values.parent ?? null,
          fay.conversationId,
          fay.userId,
          fay.subject,
          values.root,
          values.status,
          values.tools,
        ]
      );
    await insert(root, { root, status: "running", tools: '["tally"]' });
    await insert(part, {
      parent: root,
      root,
      status: "done",
      tools: '["tally","outlook-search"]',
    });
    await pglite.query(
      `INSERT INTO task_evidence (task_id, id, kind, source, text) VALUES ($1, 'r1', 'connector', 'connector_records', 'fayrecords')`,
      [part]
    );
    await disconnectApp({
      userId: fay.userId,
      subjectHash: fay.subject,
      app: "outlook",
    });
    // Stopped, then gone whole with what it found, as our own grant's disconnect leaves it.
    const { rows } = await pglite.query(
      `SELECT id FROM background_tasks WHERE root_id = $1`,
      [root]
    );
    expect(rows).toEqual([]);
    const { rows: evidence } = await pglite.query(
      `SELECT id FROM task_evidence WHERE text LIKE '%fay%'`
    );
    expect(evidence).toEqual([]);
  });

  it("takes the note with its person, though the account the service held outlives them until it is deleted there", async () => {
    const eve = await personWithHeldOutlook(4405);
    await styleNoteChange.execute(
      { provider: "microsoft", asked: "always sign off with thanks" },
      eve.ctx
    );
    expect(await notesOf(eve.userId)).toHaveLength(1);
    await pglite.query(`DELETE FROM "user" WHERE id = $1`, [eve.userId]);
    // The account's row stays, with nobody's id on it, so the service can still be told.
    const { rows } = await pglite.query(
      `SELECT user_id FROM app_connections WHERE id = $1`,
      [eve.row]
    );
    expect(rows).toEqual([{ user_id: null }]);
    expect(await notesOf(eve.userId)).toEqual([]);
  });
});

/** Their copies of drafts as the table holds them: each sealed field's stored form, and its keys. */
async function storedDraftsOf(userId: string) {
  const { rows } = await pglite.query(
    `SELECT array_to_string("to" || cc, ' ') AS recipients, subject, body, app_connection_id, grant_provider FROM work_drafts WHERE user_id = $1`,
    [userId]
  );
  return z
    .array(
      z.object({
        recipients: z.string(),
        subject: z.string(),
        body: z.string(),
        app_connection_id: z.string().nullable(),
        grant_provider: z.string().nullable(),
      })
    )
    .parse(rows);
}

/** A draft saved in their Outlook through the service, as the desk saves one. */
function saveDraft(ctx: ToolContext, subject: string, says: string) {
  return mailDraftReply.execute(
    {
      provider: "microsoft",
      to: ["ana@example.com"],
      subject,
      says,
      save: true,
      withoutStyle: true,
    },
    ctx
  );
}

describe("our copies on an Outlook the connection service holds, at rest and forgotten (SXR24)", () => {
  it("keeps the draft's recipients, subject and words and the style note only as ciphertext, and the keys OLK27 added hold no words", async () => {
    const fay = await personWithHeldOutlook(4406);
    await styleNoteChange.execute(
      { provider: "microsoft", asked: "always sign off with thanks" },
      fay.ctx
    );
    await saveDraft(fay.ctx, "Lunch at Sorrento", "Friday works");
    const [draft] = await storedDraftsOf(fay.userId);
    if (!draft) throw new Error("No copy of the draft was kept.");
    for (const value of [draft.recipients, draft.subject, draft.body]) {
      expect(value).toMatch(/sf1\.[0-9a-f]{8}\./u);
      for (const word of ["ana@example.com", "Sorrento", "Friday"]) {
        expect(value).not.toContain(word);
      }
    }
    // The account it hangs off and the grant's key, never a word or an address of theirs.
    expect({
      account: draft.app_connection_id,
      grant: draft.grant_provider,
    }).toEqual({ account: fay.row, grant: null });
    const [note] = await notesOf(fay.userId);
    expect(note?.app_connection_id).toBe(fay.row);
    expect(JSON.stringify(note?.note)).toMatch(/sf1\.[0-9a-f]{8}\./u);
    expect(JSON.stringify(note?.note)).not.toContain("sign off");
    // The account's own new columns are times alone.
    const { rows } = await pglite.query(
      `SELECT work_inbox_checked_at, first_read_at FROM app_connections WHERE id = $1`,
      [fay.row]
    );
    for (const value of Object.values(
      z.array(z.record(z.string(), z.unknown())).parse(rows)[0] ?? {}
    )) {
      expect(value === null || value instanceof Date).toBe(true);
    }
    // Read back through the columns, as the desk reads them: exactly the words.
    const listed = z
      .object({
        drafts: z.array(
          z.object({ to: z.array(z.string()), subject: z.string() })
        ),
      })
      .parse(await mailDraftsList.execute({}, fay.ctx));
    expect(listed.drafts).toEqual([
      expect.objectContaining({ to: ["ana@example.com"] }),
    ]);
    expect(listed.drafts[0]?.subject).toContain("Lunch at Sorrento");
    const shown = z
      .strictObject({ styleNote: z.string() })
      .parse(
        await styleNote.execute(
          { provider: "microsoft", action: "show" },
          fay.ctx
        )
      );
    expect(shown.styleNote).toContain("always sign off with thanks");
  });

  it("is reached by a forget of what it names and by 'forget how I write', and their Outlook's own draft stays theirs", async () => {
    const gus = await personWithHeldOutlook(4407);
    const scope = accessScopeForUser(`better-auth:${gus.userId}`);
    await ensureScope(scope);
    await saveDraft(gus.ctx, "Lunch at Sorrento", "Friday works");
    await saveDraft(gus.ctx, "Board pack", "The pack is attached");
    await styleNoteChange.execute(
      { provider: "microsoft", asked: "always sign off with thanks" },
      gus.ctx
    );
    expect(await draftsOf(gus.userId)).toHaveLength(2);
    const before = fake.proxied.length;
    await forgetWhatTheyAsked({
      key: "memory-doc-key-held-outlook-forget",
      auth: gus.ctx.session.auth,
      backend: memoryBackendFor(scope.workspaceId),
      workspaceId: scope.workspaceId,
      about: ["Sorrento"],
      indexes: [],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
    });
    // Our copy of the draft that named it went; the other stays, still on that account. The draft in
    // their Outlook is theirs to delete: nothing was asked of the service for it.
    expect(await draftsOf(gus.userId)).toEqual([
      {
        provider: "microsoft",
        app_connection_id: gus.row,
        grant_provider: null,
      },
    ]);
    expect(relayedSince(before)).toEqual([]);
    // "Forget how I write" takes the note learnt on that account, and learning waits for a new yes.
    expect(
      await styleNote.execute(
        { provider: "microsoft", action: "forget" },
        gus.ctx
      )
    ).toMatchObject({ learning: "on, after a new yes" });
    expect(
      (await notesOf(gus.userId)).filter(({ note }) => note !== null)
    ).toEqual([]);
  });
});
