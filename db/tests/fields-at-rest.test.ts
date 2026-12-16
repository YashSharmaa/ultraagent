/**
 * The transcript and what we keep from someone's mail, sealed at rest in our own code (decisions
 * DAR1 to DAR3): the cipher, every sealed column on real SQL holding only ciphertext under the
 * deployment's key and reading back the same words, and no query of ours reaching into one in SQL.
 * Made-up words and made-up keys, built at run time.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { Column, eq, getTableColumns, getTableName, is } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { PgArray, PgCustomColumn, PgTable } from "drizzle-orm/pg-core";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import * as schema from "../schema";
import { agentMailSent, filedItems } from "../schema/agent-mail";
import { user } from "../schema/auth";
import { connectorAccounts } from "../schema/connectors";
import { groupChats, groupContext } from "../schema/groups";
import { conversationMessages, conversations } from "../schema/messaging";
import { workCards, workDrafts, workStyleNotes } from "../schema/work";
import {
  deploymentFieldKeys,
  FieldKeyMissingError,
  FieldUnopenedError,
  fieldKeyIdOf,
  fieldKeysOf,
  isSealedValue,
  openFieldWith,
  sealedFields,
  sealedKeyIdOf,
  sealFieldWith,
  sealStateOf,
} from "../sealing/cipher";
import { keptFields } from "../services/fields-at-rest";

const client = new PGlite();
const database = drizzle(client);

/** The key the tests' own env gives (`tests/setup-env.ts`), and two more for a rotation. */
const testKey = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
const oldKey = randomBytes(32).toString("base64");
const newKey = randomBytes(32).toString("base64");

/** The stored values themselves, as the database keeps them, read past every column type. */
async function storedOf(query: string) {
  const result = await client.query<{ value: string | null }>(query);
  return result.rows.map((row) => row.value ?? "");
}

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterEach(() => {
  // Each back to what the tests' own env gives, and no more, so no other key stands in later.
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("SECRET_ENCRYPTION_KEY", testKey);
  vi.stubEnv("SECRET_ENCRYPTION_KEY_PREVIOUS", "");
});

afterAll(async () => {
  await client.close();
});

describe("the field cipher (DAR1)", () => {
  const keys = fieldKeysOf(testKey, undefined);

  it("seals words so their stored form holds none of them, and opens them again", () => {
    const words = "Meet Priya at Tavo on Saturday, booking ZK4471";
    const stored = sealFieldWith(keys, "conversation_messages.body", words);
    expect(isSealedValue(stored)).toBe(true);
    for (const word of ["Priya", "Tavo", "ZK4471", "Saturday"]) {
      expect(stored).not.toContain(word);
    }
    expect(openFieldWith(keys, "conversation_messages.body", stored)).toBe(
      words
    );
  });

  it("never seals the same words alike, since each value has a nonce of its own", () => {
    const one = sealFieldWith(keys, "work_drafts.body", "Hi Raj, likewise.");
    const other = sealFieldWith(keys, "work_drafts.body", "Hi Raj, likewise.");
    expect(one).not.toBe(other);
    expect(one.split(".")[2]).not.toBe(other.split(".")[2]);
  });

  it("binds a value to its field, so one moved to another field does not open there", () => {
    const stored = sealFieldWith(keys, "work_drafts.body", "the draft's words");
    expect(() =>
      openFieldWith(keys, "conversation_messages.body", stored)
    ).toThrow(FieldUnopenedError);
  });

  it("fails closed on a value changed since it was sealed, and never shows it as words", () => {
    const stored = sealFieldWith(keys, "conversation_messages.body", "hello");
    const last = stored.at(-1) === "A" ? "B" : "A";
    const changed = `${stored.slice(0, -1)}${last}`;
    expect(isSealedValue(changed)).toBe(true);
    expect(() =>
      openFieldWith(keys, "conversation_messages.body", changed)
    ).toThrow(FieldUnopenedError);
  });

  it("names its key by an id that says nothing of the key, and opens under the previous key during a rotation", () => {
    const stored = sealFieldWith(
      fieldKeysOf(oldKey, undefined),
      "filed_items.facts",
      '{"amount":"₹4,200"}'
    );
    const keyId = fieldKeyIdOf(oldKey);
    expect(keyId).toMatch(/^[0-9a-f]{8}$/u);
    expect(oldKey).not.toContain(keyId);
    expect(sealedKeyIdOf(stored)).toBe(keyId);
    const rotating = fieldKeysOf(newKey, oldKey);
    expect(sealStateOf(rotating, stored)).toBe("previous");
    expect(openFieldWith(rotating, "filed_items.facts", stored)).toBe(
      '{"amount":"₹4,200"}'
    );
    // Once the old key is gone it opens under nothing: an error, never its sealed form as words.
    const after = fieldKeysOf(newKey, undefined);
    expect(sealStateOf(after, stored)).toBe("unknown");
    expect(() => openFieldWith(after, "filed_items.facts", stored)).toThrow(
      FieldUnopenedError
    );
  });

  it("reads a value kept before sealing began as it is, and calls it in the clear", () => {
    expect(
      openFieldWith(keys, "conversation_messages.body", "thanks, see you then")
    ).toBe("thanks, see you then");
    expect(sealStateOf(keys, "thanks, see you then")).toBe("clear");
    expect(
      sealStateOf(keys, sealFieldWith(keys, "group_context.body", "x"))
    ).toBe("current");
  });

  it("seals nothing in production without a key, and refuses a key that is not 32 bytes", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SECRET_ENCRYPTION_KEY", "");
    expect(() => deploymentFieldKeys()).toThrow(FieldKeyMissingError);
    vi.stubEnv("SECRET_ENCRYPTION_KEY", Buffer.alloc(16, 1).toString("base64"));
    expect(() => deploymentFieldKeys()).toThrow(FieldKeyMissingError);
    vi.stubEnv("SECRET_ENCRYPTION_KEY", testKey);
    vi.stubEnv(
      "SECRET_ENCRYPTION_KEY_PREVIOUS",
      Buffer.alloc(8, 1).toString("base64")
    );
    expect(() => deploymentFieldKeys()).toThrow(FieldKeyMissingError);
  });

  it("uses local development's own default key outside production, as env.ts does", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("SECRET_ENCRYPTION_KEY", "");
    expect(deploymentFieldKeys().current).toBe(
      "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
    );
  });
});

/** The schema's tables, by the name the code knows each by. */
const tables = Object.entries(schema).flatMap(([name, value]) =>
  is(value, PgTable) ? [{ name, table: value }] : []
);

/** Each column built sealed, named by its table and its own name in the database. */
const sealedColumns = tables.flatMap(({ table }) =>
  Object.values(getTableColumns(table)).flatMap((column) => {
    if (is(column, PgArray) && is(column.baseColumn, PgCustomColumn)) {
      return [
        {
          field: `${getTableName(table)}.${column.name}`,
          write: (value: string) => column.mapToDriverValue([value]),
        },
      ];
    }
    if (is(column, PgCustomColumn)) {
      const json = column.getSQLType() === "jsonb";
      return [
        {
          field: `${getTableName(table)}.${column.name}`,
          write: (value: string) =>
            column.mapToDriverValue(json ? { bubbles: [value] } : value),
        },
      ];
    }
    return [];
  })
);

describe("every sealed column (DAR2)", () => {
  it("is a field the cipher and the pass both know, bound to its own table and column", () => {
    const named = sealedColumns.map(({ field }) => field).toSorted();
    expect(named).toEqual([...sealedFields].toSorted());
    expect(keptFields.map(({ field }) => field).toSorted()).toEqual(named);
    for (const kept of keptFields) {
      expect(`${getTableName(kept.table)}.${kept.column.name}`).toBe(
        kept.field
      );
    }
    const keys = deploymentFieldKeys();
    // What each column writes holds none of the words, and opens only as the field it says it is.
    const wrong = sealedColumns.flatMap(({ field, write }) => {
      const written = String(write("probe words"));
      const sealed =
        /sf1\.[0-9a-f]{8}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}/u.exec(
          written
        )?.[0] ?? "";
      try {
        const opened = openFieldWith(
          keys,
          z.enum(sealedFields).parse(field),
          sealed
        );
        return !written.includes("probe words") &&
          isSealedValue(sealed) &&
          opened.includes("probe words")
          ? []
          : [field];
      } catch {
        return [field];
      }
    });
    expect(wrong).toEqual([]);
  });

  it("holds only ciphertext on disk, and reads back exactly what was written", async () => {
    await database
      .insert(user)
      .values({ id: "sealed-1", name: "n", email: "sealed-1@channel.invalid" });
    const [conversation] = await database
      .insert(conversations)
      .values({
        channel: "telegram",
        providerConversationId: "sealed-1",
        userId: "sealed-1",
        market: "us",
      })
      .returning({ id: conversations.id });
    const conversationId = conversation?.id ?? "";
    const offer = {
      kind: "checkout" as const,
      label: "a pram for Asha",
      pick: 1,
      picks: [
        {
          number: 1,
          title: "Babyhug Cocoon pram",
          site: "babyhug.in",
          link: "https://babyhug.in/p/1",
        },
      ],
    };
    const deferred = {
      retryAt: "2026-11-27T10:00:00.000Z",
      firstDeferredAt: "2026-11-27T09:59:00.000Z",
      bubbles: ["Your Indigo PNR is QX7ZT2"],
      landedIds: ["41"],
      buttons: [
        [{ kind: "copy" as const, label: "Copy PNR", value: "QX7ZT2" }],
      ],
      // The send's own words, for an answer by email (EMC16): words like the rest (SXR5).
      ownWords: ["Your Indigo PNR is QX7ZT2"],
    };
    const [message] = await database
      .insert(conversationMessages)
      .values({
        conversationId,
        channel: "telegram",
        direction: "out",
        body: "Your Indigo PNR is QX7ZT2, from the mail at 9:14",
        cutAt: "the rest about QX7ZT2",
        offer,
        deferred,
        status: "deferred",
      })
      .returning({ id: conversationMessages.id });
    const id = String(message?.id ?? 0n);
    await database.insert(connectorAccounts).values({
      userId: "sealed-1",
      provider: "google",
      subjectHash: "h",
      market: "us",
      abilities: ["mail.read"],
      sealedKey: "k",
      sealedAccess: "a",
      accessExpiresAt: new Date(Date.now() + 3_600_000),
    });
    const card = { rows: [{ text: "Ravi asks about the Acme renewal" }] };
    await database.insert(workCards).values({
      tag: "c1",
      kind: "inbox",
      userId: "sealed-1",
      scopeUserId: "sealed-1",
      workspaceId: "w",
      conversationId,
      market: "us",
      subjectHash: "h",
      provider: "google",
      card,
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await database.insert(workDrafts).values({
      userId: "sealed-1",
      provider: "google",
      conversationId,
      to: ["ravi@acme.example"],
      cc: ["meera@acme.example"],
      subject: "Acme renewal",
      body: "Hi Ravi, the renewal is fine at 12 seats.",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    const note = { greeting: "Hi <first name>", signOff: "Cheers, Yash" };
    await database
      .insert(workStyleNotes)
      .values({ userId: "sealed-1", provider: "google", note });
    const facts = { vendor: "Indigo", reference: "QX7ZT2", amount: "₹8,450" };
    await database.insert(filedItems).values({
      userId: "sealed-1",
      kind: "trip",
      sourceId: "m-1",
      facts,
      receivedAt: new Date(),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await database.insert(agentMailSent).values({
      userId: "sealed-1",
      tag: "t1",
      recipients: ["r"],
      subject: "Refund for order 403-117",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    const [group] = await database
      .insert(groupChats)
      .values({
        channel: "telegram",
        providerConversationId: "g-sealed-1",
        ownerUserId: "sealed-1",
        ownerSubjectHash: "h",
        market: "us",
      })
      .returning({ id: groupChats.id });
    await database.insert(groupContext).values({
      groupId: group?.id ?? "",
      providerMessageId: "g1",
      senderLabel: "Kabir",
      body: "Kabir: I'll bring the cake to Asha's",
      expiresAt: new Date(Date.now() + 3_600_000),
    });

    // On disk: nothing of the words, only the sealed form.
    const disk = [
      ...(await storedOf(
        `SELECT body AS value FROM conversation_messages WHERE id = ${id} UNION ALL SELECT cut_at FROM conversation_messages WHERE id = ${id} UNION ALL SELECT offer::text FROM conversation_messages WHERE id = ${id} UNION ALL SELECT deferred::text FROM conversation_messages WHERE id = ${id}`
      )),
      ...(await storedOf(
        "SELECT card::text AS value FROM work_cards UNION ALL SELECT array_to_string(\"to\" || cc, ' ') FROM work_drafts UNION ALL SELECT subject FROM work_drafts UNION ALL SELECT body FROM work_drafts UNION ALL SELECT note::text FROM work_style_notes UNION ALL SELECT facts::text FROM filed_items UNION ALL SELECT subject FROM agent_mail_sent UNION ALL SELECT body FROM group_context UNION ALL SELECT sender_label FROM group_context"
      )),
    ];
    expect(disk).toHaveLength(13);
    const said = [
      "QX7ZT2",
      "Indigo",
      "Asha",
      "Babyhug",
      "Ravi",
      "Acme",
      "acme.example",
      "Cheers",
      "8,450",
      "403-117",
      "Kabir",
      "cake",
    ];
    for (const value of disk) {
      expect(value).toMatch(/sf1\.[0-9a-f]{8}\./u);
      for (const word of said) expect(value).not.toContain(word);
    }
    // A held send's times and codes stay readable to the sweep's SQL; its words do not.
    const [held] = await storedOf(
      `SELECT deferred->>'retryAt' AS value FROM conversation_messages WHERE id = ${id}`
    );
    expect(held).toBe("2026-11-27T10:00:00.000Z");

    // Read back through the columns: exactly what was written.
    const [row] = await database
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, conversationId));
    expect(row?.body).toBe("Your Indigo PNR is QX7ZT2, from the mail at 9:14");
    expect(row?.cutAt).toBe("the rest about QX7ZT2");
    expect(row?.offer).toEqual(offer);
    expect(row?.deferred).toEqual(deferred);
    const [cardRow] = await database.select().from(workCards);
    expect(cardRow?.card).toEqual(card);
    const [draft] = await database.select().from(workDrafts);
    expect(draft).toMatchObject({
      to: ["ravi@acme.example"],
      cc: ["meera@acme.example"],
      subject: "Acme renewal",
      body: "Hi Ravi, the renewal is fine at 12 seats.",
    });
    const [style] = await database.select().from(workStyleNotes);
    expect(style?.note).toEqual(note);
    const [filed] = await database.select().from(filedItems);
    expect(filed?.facts).toEqual(facts);
    const [sent] = await database.select().from(agentMailSent);
    expect(sent?.subject).toBe("Refund for order 403-117");
    const [line] = await database.select().from(groupContext);
    expect(line).toMatchObject({
      senderLabel: "Kabir",
      body: "Kabir: I'll bring the cake to Asha's",
    });
  });

  it("is reached by no query of ours in SQL, a test's included, outside the pass that seals rows from before", () => {
    const names = new Map<unknown, string>(
      tables.map(({ name, table }) => [table, name])
    );
    const reaches = keptFields.flatMap((kept) => {
      const table = names.get(kept.table);
      const property = Object.entries(kept.table).find(
        ([, column]) => column === kept.column
      )?.[0];
      if (!table || !property) throw new Error(`${kept.field} has no name.`);
      const column = `${table}\\.${property}\\b`;
      // A partly sealed value's times and codes stay readable in SQL (`->>'retryAt'`); its words do not.
      const words = (kept.parts ?? []).join("|");
      return [
        // Inside a SQL template, where the database would read its stored form.
        kept.keeps === "json-parts"
          ? new RegExp(
              `\\$\\{${column}\\}(?!\\s*->>?\\s*'(?!(?:${words})')[A-Za-z]+')`,
              "u"
            )
          : new RegExp(`\\$\\{${column}\\}`, "u"),
        // As the column a comparison, a match, a grouping or an order is on.
        new RegExp(
          `\\b(?:i?like|notI?like|eq|ne|inArray|notInArray|gt|gte|lt|lte|between|notBetween|asc|desc|groupBy|orderBy)\\(\\s*${column}`,
          "u"
        ),
      ].map((pattern) => ({ field: kept.field, pattern }));
    });
    const found = sourceFiles().flatMap(({ path, text }) =>
      reaches
        .filter(({ pattern }) => pattern.test(text))
        .map(({ field }) => `${path}: ${field}`)
    );
    expect(found).toEqual([]);
  });
});

/**
 * The tables whose text, JSON and array columns hold no one's words in the clear (DAR11): codes,
 * ids, keyed hashes, times and counts; values sealed some other way (the vault, the ledger's own
 * keys, an envelope of a store's own); our own fixed words; and what an operator types about the
 * deployment. A table not here, not sealed and not named in the record is one nobody looked at.
 */
const holdsNoWords: ReadonlySet<string> = new Set([
  // Codes, ids, hashes, times and counts.
  "account_pauses",
  "agent_mail_addresses",
  "agent_mail_old_addresses",
  "agent_mail_retired_addresses",
  "agent_sessions",
  "app_asks",
  "app_connect_attempts",
  "app_links",
  "app_menu_buttons",
  "app_sessions",
  "at_name_tries",
  "audit_chain_heads",
  "audit_checkpoint_anchors",
  "audit_checkpoint_heads",
  "audit_checkpoints",
  "audit_events",
  "audit_legal_holds",
  "audit_subjects",
  "beta_invites",
  "board_states",
  "booking_attempts",
  "browser_sessions",
  "browser_trace_domains",
  "care_settings",
  "chain_journal",
  "channel_business_connections",
  "channel_declines",
  "channel_door_events",
  "channel_pairing_misses",
  "channel_pairings",
  "circle_blocks",
  "circle_lines",
  "circle_list_members",
  "circle_messages",
  "circle_scopes",
  // A code job's and a recipe run's record of the kept files it was handed: a keyed folder, a way
  // and times (the forget redesign, SF19, SF27; SXR6).
  "code_recipe_run_files",
  "cohort_retention",
  "compliance_cases",
  "compute_job_files",
  "compute_machines",
  "compute_reaper_leases",
  "compute_snapshots",
  "connector_consents",
  "control_plane_decisions",
  "conversation_turns",
  "conversations",
  "cost_daily",
  "cost_ledger",
  "cost_monthly",
  "cost_spend_windows",
  "crisis_referral_counts",
  "deal_flow_runs",
  "delivered_messages",
  "eq_day_counts",
  "erasure_receipts",
  "errand_events",
  "errand_messages",
  "export_links",
  // Feedback's own counts, by a keyed hash and a day (FBK; SXR6). Its words are `chat_feedback`'s.
  "feedback_marks",
  "file_destinations",
  "incognito_holds",
  "incognito_windows",
  "kpi_daily",
  "kpi_followups_daily",
  "live_handoffs",
  "load_15m",
  "load_daily",
  "mail_push_watches",
  "memory_health_marks",
  "message_sources",
  "ops_alert_events",
  "ops_alert_runs",
  "ops_alert_states",
  "outages",
  "portfolio_chases",
  "presence_settings",
  "privacy_choices",
  "recap_choices",
  "request_windows",
  "rollup_watermarks",
  "schedule_runs",
  "send_holds",
  "service_instances",
  // The door's ledger: a keyed digest of each paragraph it handed a session, never the words, as
  // its own check holds (PRG266).
  "session_words",
  "settings",
  "slo_counts_day",
  "slo_counts_hour",
  "slo_counts_minute",
  "span_rollups_day",
  "span_rollups_hour",
  "span_rollups_minute",
  "span_split_accounts_hour",
  "spend_limits",
  "status_checks",
  "status_days",
  "team_invites",
  "team_members",
  "telemetry_points",
  "telemetry_rollups",
  "telemetry_rollups_day",
  "telemetry_rollups_minute",
  "telemetry_spans",
  "third_party_contacts",
  "turn_cost_daily",
  "turn_tool_counts",
  "urgent_climbs",
  "usage_accounts",
  "usage_days",
  "vendor_items",
  "web_grants",
  "workspace_memberships",
  "workspaces",
  // Their own label for an account ("work"), its codes, and a domain: no words of theirs.
  "app_deletions",
  "connector_accounts",
  "connector_attempts",
  // Sealed some other way: the vault, the ledger's keys, a store's own envelope, a one-time value.
  "account",
  "app_connections",
  "audit_event_details",
  "audit_subject_keys",
  "compute_projects",
  "encrypted_secrets",
  "link_confirmations",
  "status_subscribers",
  "statutory_holds",
  "travel_offers",
  "verification",
  "waitlist_entries",
  // A name and an email from the landing site's waitlist, sealed under the installation's key (JWL1).
  "waitlist_leads",
  // Our own fixed words, or what an operator writes about the deployment.
  // An email domain a founder blocked on the landing site's list (WLA9), never an address.
  "waitlist_blocked_domains",
  // A lead's block kept after it left (WLA17): its keyed hash and two times, never an address.
  "waitlist_blocked_leads",
  "break_glass_grants",
  "channel_onboarding",
  "compliance_incidents",
  "compliance_signoffs",
  "consent_records",
  "control_plane_override_audit",
  "control_plane_overrides",
  "crisis_count_reviews",
  "fixed_costs",
  "living_messages",
  "ops_alert_acks",
  "prompt_active",
  "prompt_approvals",
  "prompt_audit",
  "prompt_sets",
  "prompt_versions",
  "status_incident_updates",
  "status_incidents",
  "vendor_invoices",
]);

/**
 * The data-at-rest record beside this test (`not-sealed.json`): every store that can hold words in
 * the clear, by its table or its `table.column`.
 */
function theRecord(): readonly string[] {
  return z
    .object({
      stores: z.array(z.string().regex(/^[a-z_0-9]+(?:\.[A-Za-z_0-9]+)?$/u)),
    })
    .parse(
      JSON.parse(
        readFileSync(new URL("not-sealed.json", import.meta.url), "utf8")
      )
    ).stores;
}

describe("what is not sealed (DAR11)", () => {
  it("names every store that can hold words in the clear, so the record of what is not sealed is whole", () => {
    // Every table the record names, by itself or by its `table.column`.
    const named = new Set(
      theRecord().map((store) => store.split(".")[0] ?? "")
    );
    const sealedTables = new Set(
      keptFields.map((kept) => getTableName(kept.table))
    );
    const wordy: string[] = tables.flatMap(({ table }) =>
      Object.values(getTableColumns(table)).some(
        (column) =>
          is(column, Column) &&
          /^(?:text|jsonb|json|varchar)|\[\]$/u.test(column.getSQLType())
      )
        ? [getTableName(table)]
        : []
    );
    expect(wordy.length).toBeGreaterThan(200);
    const unaccounted = wordy.filter(
      (table) =>
        !sealedTables.has(table) &&
        !named.has(table) &&
        !holdsNoWords.has(table)
    );
    expect(unaccounted).toEqual([]);
    // And no table is said to hold no words while the record names it, or names one that is gone.
    expect([...holdsNoWords].filter((table) => named.has(table))).toEqual([]);
    expect([...holdsNoWords].filter((table) => !wordy.includes(table))).toEqual(
      []
    );
  });

  it("names in its record only tables and columns the schema has", () => {
    const columns = new Map<string, ReadonlySet<string>>(
      tables.map(({ table }) => [
        getTableName(table),
        new Set(
          Object.values(getTableColumns(table)).flatMap((column) =>
            is(column, Column) ? [column.name] : []
          )
        ),
      ])
    );
    const stale = theRecord().flatMap((store) => {
      const [table = "", column] = store.split(".");
      return column !== undefined &&
        columns.has(table) &&
        !columns.get(table)?.has(column)
        ? [store]
        : [];
    });
    expect(stale).toEqual([]);
  });
});

/**
 * Every source file that can query the database, tests and lanes included, since a test that
 * matched a sealed column in SQL would match nothing and pass on anything; but the pass itself.
 */
function sourceFiles() {
  const files: { path: string; text: string }[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) {
          continue;
        }
        walk(path);
      } else if (
        /\.tsx?$/u.test(entry.name) &&
        path !== "db/services/fields-at-rest.ts"
      ) {
        files.push({ path, text: readFileSync(path, "utf8") });
      }
    }
  };
  for (const root of [
    "db",
    "agent",
    "app",
    "compose",
    "web",
    "shared",
    "tests",
    "scripts",
  ]) {
    walk(root);
  }
  return files;
}
