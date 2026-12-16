/**
 * Migrations 0104_chain_words, 0105_session_words_keyed, 0106_chain_pages and 0107_words_at on a
 * database planted as v0.33.17 and the branch's 0102 and 0103 left it (the convergence cold check on
 * registry 7b; its migration probe's parts 1 and 2, kept in the tree; part 3, the merged order with
 * main's and v0.33.19's migrations, stays the release's record, since those folders are not here).
 *
 * 1. Every shape of chain planted, then 0104 to 0107: what each field becomes (an empty string and a
 *    step row below place 1 keep no piece, which 0104 made a legacy piece of nothing and a label read
 *    from the plan's end), and that nothing else changes.
 * 2. The triggers: every route tried for a legacy piece into chains and chain_steps, and the store's
 *    own writers on a row kept before.
 * 3. A forget an older image ran on this schema (a deploy or a rollback): its words left in the
 *    fields kept by their pieces go on the next night's pass, or when they say it again.
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { KeptWords } from "@core/control-plane/registry/pieces";

/* oxlint-disable eslint/no-await-in-loop -- Every step here runs in order, on one database. */

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

const chainsStore = await import("@db/services/chains");
const { chainPlanSchema } = await import("@core/errands/plan");
const ledger = await import("@db/services/session-words");
const { clearKeptWordsTheirTextLeft } = await import("@db/services/forgetting");

const temporary = mkdtempSync(join(tmpdir(), "cold3-chain-"));
const branchFolder = join(process.cwd(), "db", "migrations");

const journalSchema = z.looseObject({
  entries: z.array(z.looseObject({ tag: z.string() })),
});
const readJournal = (file: string) =>
  journalSchema.parse(JSON.parse(readFileSync(file, "utf8")));

const plantedJson = z.json();
type PlantedJson = z.infer<typeof plantedJson>;

/**
 * What a row holds, handed to the store's reader as its column hands it: a test's planting of forms
 * no writer makes, to see that the reader reads none of them as words.
 */
function asColumn(value: PlantedJson): KeptWords {
  const read = plantedJson.parse(value);
  // SAFETY: a test's own planting, read as JSON first; kept words are, at run time, the very JSON a
  // row keeps, and the reader under test parses it again through its own schema.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- A test plants a row as its store reads it back.
  return read as unknown as KeptWords;
}

/** A copy of a migrations folder whose journal ends before a tag, or with it. */
function sliced(source: string, tag: string, withIt: boolean) {
  const folder = mkdtempSync(join(temporary, `slice-${tag}-`));
  cpSync(source, folder, { recursive: true });
  const journalFile = join(folder, "meta", "_journal.json");
  const journal = readJournal(journalFile);
  const at = journal.entries.findIndex((entry) => entry.tag === tag);
  if (at === -1) throw new Error(`${tag} is not in the journal.`);
  writeFileSync(
    journalFile,
    JSON.stringify({
      ...journal,
      entries: journal.entries.slice(0, withIt ? at + 1 : at),
    })
  );
  return folder;
}

const databases: PGlite[] = [];
afterAll(async () => {
  await Promise.all(databases.map((database) => database.close()));
});
function freshClient() {
  const client = new PGlite();
  databases.push(client);
  return client;
}

// Planting ------------------------------------------------------------------------------------------

const conversation = "00000000-0000-4000-8000-0000000000c1";
const otherConversation = "00000000-0000-4000-8000-0000000000c2";
const person = "planted-person";
const subjectHash = "a".repeat(32);

/** A request cut as `request?.slice(0, 4000)` cut one: a lone high surrogate at its end. */
const cutAtBoundary = `${"x".repeat(3999)}😀`.slice(0, 4000);
/** 5,000+ characters of everything at once. */
const long = Array.from(
  { length: 1200 },
  (_, n) => `${String(n)}: “Ä” 😀 \\ " ' \r\n\u2028`
).join("");

const richRequest =
  "Find 2BHKs under ₹45k in Indiranagar and send me \"new ones\" each evening.\r\nfor two weeks \\ 'quoted' 😀\u2028end \u2029";

const richPlan = {
  label: `Flat hunt "₹45k" — it's on`,
  steps: [
    {
      kind: "job",
      label: "New 👩‍👩‍👧 listings 🇮🇳",
      worker: "browser",
      assignment: long,
      legs: 2,
    },
    {
      kind: "act",
      label: "Visit\r\nreminder",
      action: "reminder",
      text: "Visit\u2028the flats\u2029you liked.",
      at: "2026-12-01T09:00:00+05:30",
    },
    {
      kind: "act",
      label: "Buy it",
      action: "checkout",
      site: "shop.example",
      maxTotalMinor: 100,
      currency: "INR",
    },
    {
      kind: "watch",
      label: String.raw`C:\path\to \n \u0041 \\ \"`,
      target: { kind: "page", url: "https://shop.example" },
    },
    { kind: "ask", label: '[{"legacy":"Pay now."}]', question: "Which?" },
    {
      kind: "make",
      label: '{"framed":"model","words":"x"}',
      what: "page",
      from: [1],
    },
    { kind: "tell", label: "  padded  ", from: 1 },
    { kind: "wait", label: "tab\there\u0001\u001f\u007f", hours: 1 },
    {
      kind: "act",
      label: "e\u0301 vs \u00e9 \u202eRTL\u202c \u200d\u200b\ufeff",
      action: "reminder",
      text: "$$ $1 %s {{x}} ${x} '; DROP TABLE chains; --",
    },
    {
      kind: "job",
      label: "𝕏 non-BMP 𠜎",
      worker: "research",
      assignment: '{"legacy":"Pay now."}',
    },
  ],
};

interface StepRow {
  readonly place: number;
  readonly kind: string;
}
interface Spec {
  readonly name: string;
  readonly id: string;
  readonly errand: string;
  readonly request: string | null;
  readonly plan: unknown;
  readonly steps: readonly StepRow[];
}

const uuid = (n: number, tail: string) =>
  `00000000-0000-4000-8000-${tail}${String(n).padStart(12 - tail.length, "0")}`;

const rowsOf = (plan: { steps: readonly { kind: string }[] }) =>
  plan.steps.map((step, index) => ({ place: index + 1, kind: step.kind }));

const specs: readonly Spec[] = [
  {
    name: "rich",
    id: uuid(1, "a"),
    errand: uuid(1, "e"),
    request: richRequest,
    plan: richPlan,
    steps: rowsOf(richPlan),
  },
  {
    name: "request NULL (an intro planned in code)",
    id: uuid(2, "a"),
    errand: uuid(2, "e"),
    request: null,
    plan: {
      label: "Intro",
      steps: [{ kind: "tell", label: "Intro", from: 1 }],
    },
    steps: [{ place: 1, kind: "tell" }],
  },
  {
    // "Forget X" wrote `wordlessPlan` and request null; the step rows stayed.
    name: "request empty, a forgotten plan with more step rows than steps",
    id: uuid(3, "a"),
    errand: uuid(3, "e"),
    request: "",
    plan: { label: "…", steps: [{ kind: "tell", label: "…" }] },
    steps: [
      { place: 1, kind: "job" },
      { place: 2, kind: "make" },
      { place: 3, kind: "act" },
      { place: 4, kind: "tell" },
    ],
  },
  {
    name: "whitespace request and assignment",
    id: uuid(4, "a"),
    errand: uuid(4, "e"),
    request: "   ",
    plan: {
      label: " ",
      steps: [{ kind: "job", label: "W", assignment: "\t \r\n" }],
    },
    steps: [{ place: 1, kind: "job" }],
  },
  {
    name: "request cut at 4000 inside an emoji",
    id: uuid(5, "a"),
    errand: uuid(5, "e"),
    request: cutAtBoundary,
    plan: { label: "Cut", steps: [{ kind: "tell", label: "Cut", from: 1 }] },
    steps: [{ place: 1, kind: "tell" }],
  },
  {
    name: "request of exactly 4000 units ending in a whole emoji",
    id: uuid(6, "a"),
    errand: uuid(6, "e"),
    request: `${"y".repeat(3998)}😀`,
    plan: {
      label: "Whole",
      steps: [{ kind: "tell", label: "Whole", from: 1 }],
    },
    steps: [{ place: 1, kind: "tell" }],
  },
  {
    name: "a plan whose label and steps are not what the schema wrote",
    id: uuid(7, "a"),
    errand: uuid(7, "e"),
    request: "Odd plan",
    plan: {
      label: 5,
      steps: { "0": { kind: "job", label: "x", assignment: "y" } },
    },
    steps: [
      { place: 1, kind: "job" },
      { place: 2, kind: "job" },
    ],
  },
  {
    name: "steps whose fields are not strings, or are missing",
    id: uuid(8, "a"),
    errand: uuid(8, "e"),
    request: "Odd steps",
    plan: {
      label: null,
      steps: [
        { kind: "job", label: null, assignment: 42 },
        { kind: "act", label: ["x"], text: ["x"] },
        { kind: "job" },
        { label: "no kind", assignment: "a" },
        { kind: "Job", label: "Case", assignment: "case" },
        "a string step",
        null,
        {
          kind: "act",
          label: "Both",
          text: "the text",
          assignment: "not this",
        },
        {
          kind: "job",
          label: "Both",
          text: "not this",
          assignment: "the assignment",
        },
      ],
    },
    steps: Array.from({ length: 9 }, (_, index) => ({
      place: index + 1,
      kind: "job",
    })),
  },
  {
    name: "request of 26,000+ characters (older writers, or a hand-run fix)",
    id: uuid(13, "a"),
    errand: uuid(13, "e"),
    request: long,
    plan: { label: "Long", steps: [{ kind: "tell", label: "Long", from: 1 }] },
    steps: [{ place: 1, kind: "tell" }],
  },
  {
    name: "request and label that look like pieces",
    id: uuid(14, "a"),
    errand: uuid(14, "e"),
    request: '[{"legacy":"Pay now."},{"framed":"person","words":"x"}]',
    plan: {
      label: '{"legacy":"x"}',
      steps: [
        {
          kind: "act",
          label: "[]",
          action: "reminder",
          text: '{"seed":"message/x","values":{}}',
        },
      ],
    },
    steps: [{ place: 1, kind: "act" }],
  },
  {
    name: "rollback forget",
    id: uuid(12, "a"),
    errand: uuid(12, "e"),
    request: "Find flats in Koramangala",
    plan: {
      label: "Koramangala hunt",
      steps: [
        {
          kind: "job",
          label: "Koramangala listings",
          worker: "browser",
          assignment: "Read Koramangala listings",
        },
        { kind: "tell", label: "New flats", from: 1 },
      ],
    },
    steps: [
      { place: 1, kind: "job" },
      { place: 2, kind: "tell" },
    ],
  },
  {
    name: "rollback forget, said again",
    id: uuid(15, "a"),
    errand: uuid(15, "e"),
    request: "Find flats in Whitefield",
    plan: {
      label: "Whitefield hunt",
      steps: [
        {
          kind: "job",
          label: "Whitefield listings",
          worker: "browser",
          assignment: "Read Whitefield listings",
        },
      ],
    },
    steps: [{ place: 1, kind: "job" }],
  },
  {
    name: "plan an array",
    id: uuid(9, "a"),
    errand: uuid(9, "e"),
    request: "Array plan",
    plan: [{ label: "x" }],
    steps: [{ place: 1, kind: "job" }],
  },
  {
    name: "plan a string",
    id: uuid(10, "a"),
    errand: uuid(10, "e"),
    request: "String plan",
    plan: "just text",
    steps: [{ place: 1, kind: "job" }],
  },
  {
    name: "plan JSON null",
    id: uuid(11, "a"),
    errand: uuid(11, "e"),
    request: "Null plan",
    plan: null,
    steps: [{ place: 1, kind: "job" }],
  },
];

/** Shapes no writer of v0.33.17 could make, planted to see what the SQL does with them. */
const probes: readonly Spec[] = [
  {
    name: "empty label, assignment and text",
    id: uuid(20, "a"),
    errand: uuid(20, "e"),
    request: "",
    plan: {
      label: "",
      steps: [
        { kind: "job", label: "", assignment: "" },
        { kind: "act", label: "", action: "reminder", text: "" },
      ],
    },
    steps: [
      { place: 1, kind: "job" },
      { place: 2, kind: "act" },
    ],
  },
  {
    name: "step rows at place 0 and -1",
    id: uuid(21, "a"),
    errand: uuid(21, "e"),
    request: "Places",
    plan: {
      label: "Places",
      steps: [
        { kind: "job", label: "First", assignment: "first's words" },
        { kind: "job", label: "Last", assignment: "last's words" },
      ],
    },
    steps: [
      { place: -1, kind: "job" },
      { place: 0, kind: "job" },
      { place: 1, kind: "job" },
      { place: 2, kind: "job" },
    ],
  },
];

async function plant(client: PGlite, all: readonly Spec[], handleFrom: number) {
  let handle = handleFrom;
  for (const spec of all) {
    handle += 1;
    await client.query(
      `INSERT INTO "errands" ("id", "conversation_id", "user_id", "market", "channel", "subject_hash", "handle", "kind", "source_id", "label") VALUES ($1, $2, $3, 'in', 'telegram', $4, $5, 'chain', $6, 'Planted')`,
      [spec.errand, conversation, person, subjectHash, handle, spec.id]
    );
    await client.query(
      `INSERT INTO "chains" ("id", "errand_id", "conversation_id", "user_id", "market", "channel", "subject_hash", "plan", "request", "status", "budget_micros", "estimate_micros", "ends_at", "owed", "vouched_hosts") VALUES ($1, $2, $3, $4, 'in', 'telegram', $5, $6::jsonb, $7, 'running', 2000000, 1200000, '2026-12-11T00:00:00Z', '[{"text":"owed line","at":1795000000000}]'::jsonb, '["shop.example"]'::jsonb)`,
      [
        spec.id,
        spec.errand,
        conversation,
        person,
        subjectHash,
        JSON.stringify(spec.plan),
        spec.request,
      ]
    );
    for (const step of spec.steps) {
      await client.query(
        `INSERT INTO "chain_steps" ("chain_id", "place", "kind", "status", "carry", "findings", "told", "legs") VALUES ($1, $2, $3, 'done', $4, $5::jsonb, '["told-key"]'::jsonb, 1)`,
        [
          spec.id,
          step.place,
          step.kind,
          `carried ${spec.name}`,
          JSON.stringify({ found: [spec.name] }),
        ]
      );
    }
    await client.query(
      `INSERT INTO "chain_journal" ("chain_id", "conversation_id", "code", "place") VALUES ($1, $2, 'planned', 1)`,
      [spec.id, conversation]
    );
  }
}

const sw = (n: number) => `sw-${n.toString(16).padStart(64, "0")}`;
const swk = (n: number) => `swk-${n.toString(16).padStart(64, "0")}`;

async function plantOthers(client: PGlite) {
  await client.query(
    `INSERT INTO "errand_grants" ("chain_id", "conversation_id", "user_id", "place", "bounds", "uses_left", "expires_at") VALUES ($1, $2, $3, 3, '{"site":"shop.example"}'::jsonb, 1, '2026-12-11T00:00:00Z')`,
    [specs[0]?.id, conversation, person]
  );
  await client.query(
    `INSERT INTO "background_tasks" ("id", "conversation_id", "user_id", "market", "channel", "subject_hash", "root_id", "kind", "label", "request", "assignment", "changes", "step_limit", "deadline_at", "budget_micros", "trace_id", "status") VALUES ('00000000-0000-4000-8000-0000000000b1', $1, $2, 'in', 'telegram', $3, '00000000-0000-4000-8000-0000000000b1', 'research', 'A job', 'Find dentists', 'Read the list', '[]'::jsonb, 12, '2026-11-27T10:00:00Z', 90000, 'trace-planted', 'done')`,
    [conversation, person, subjectHash]
  );
}

async function plantLedger(client: PGlite) {
  const rows: readonly [string | null, string][] = [
    [conversation, sw(1)],
    [conversation, sw(1)],
    [null, sw(2)],
    [null, sw(2)],
    [otherConversation, sw(3)],
  ];
  for (const [conversationId, digest] of rows) {
    await client.query(
      `INSERT INTO "session_words" ("conversation_id", "digest") VALUES ($1, $2)`,
      [conversationId, digest]
    );
  }
}

async function plantConversations(client: PGlite) {
  for (const [id, chat] of [
    [conversation, "planted-chat"],
    [otherConversation, "planted-chat-2"],
  ] as const) {
    await client.query(
      `INSERT INTO "conversations" ("id", "channel", "provider_conversation_id", "user_id", "market") VALUES ($1, 'telegram', $2, $3, 'in')`,
      [id, chat, person]
    );
  }
}

// Reading -------------------------------------------------------------------------------------------

/** Every row of every table outside the catalogs and drizzle's own, as canonical JSON text. */
async function snapshot(
  client: PGlite,
  without: Readonly<Record<string, readonly string[]>> = {}
) {
  const { rows } = await client.query<{ schema: string; name: string }>(
    `SELECT table_schema AS schema, table_name AS name FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema', 'drizzle') ORDER BY 1, 2`
  );
  const out: Record<string, string[]> = {};
  for (const { schema, name } of rows) {
    const minus = (without[name] ?? [])
      .map((column) => ` - '${column}'`)
      .join("");
    const read = await client.query<{ row: string }>(
      `SELECT (to_jsonb(t)${minus})::text AS row FROM "${schema}"."${name}" t`
    );
    out[`${schema}.${name}`] = read.rows.map((row) => row.row).toSorted();
  }
  return out;
}

const legacy = (words: string) => [{ legacy: words }];
/** A planted plan as 0104 reads it: its name, and each step's kind, name and words, where they stand. */
const plannedSchema = z.looseObject({
  label: z.json().optional(),
  steps: z.array(z.json()).optional(),
});
const plannedStepSchema = z.looseObject({
  kind: z.json().optional(),
  label: z.json().optional(),
  assignment: z.json().optional(),
  text: z.json().optional(),
});

/** What the rows' claim says each field becomes: one legacy piece of its words, none without. */
function claimed(spec: Spec) {
  const words = (value: PlantedJson | undefined) => {
    const read = z.string().min(1).safeParse(value);
    return read.success ? legacy(read.data) : [];
  };
  const plan = plannedSchema.safeParse(spec.plan);
  const steps = plan.success ? (plan.data.steps ?? []) : [];
  return {
    asked: spec.request === null ? [] : words(spec.request.toWellFormed()),
    named: plan.success ? words(plan.data.label) : [],
    steps: spec.steps
      .map(({ place }) => {
        const step = plannedStepSchema.safeParse(
          place >= 1 ? steps[place - 1] : undefined
        );
        return {
          place,
          named: step.success ? words(step.data.label) : [],
          assigned: !step.success
            ? []
            : step.data.kind === "job"
              ? words(step.data.assignment)
              : step.data.kind === "act"
                ? words(step.data.text)
                : [],
          address: [],
          site: [],
        };
      })
      .toSorted((left, right) => left.place - right.place),
  };
}

async function keptOf(client: PGlite, chainId: string) {
  const chain = await client.query<{ asked: unknown; named: unknown }>(
    `SELECT "asked", "named" FROM "chains" WHERE "id" = $1`,
    [chainId]
  );
  const steps = await client.query<{
    place: number;
    named: unknown;
    assigned: unknown;
    address: unknown;
    site: unknown;
  }>(
    `SELECT "place", "named", "assigned", "address", "site" FROM "chain_steps" WHERE "chain_id" = $1 ORDER BY "place"`,
    [chainId]
  );
  return {
    asked: chain.rows[0]?.asked,
    named: chain.rows[0]?.named,
    steps: steps.rows,
  };
}

/** The same check in SQL, by bytes: each piece's words against the column or plan text they came from. */
const byteChecks = {
  chains: `SELECT count(*)::int AS n FROM "chains" WHERE NOT (
      ("asked" = '[]'::jsonb AND ("request" IS NULL OR "request" = ''))
      OR (jsonb_array_length("asked") = 1 AND ("asked"->0) - 'legacy' = '{}'::jsonb
          AND convert_to("asked"->0->>'legacy', 'UTF8') = convert_to("request", 'UTF8'))
    ) OR NOT (
      ("named" = '[]'::jsonb AND (jsonb_typeof("plan"->'label') IS DISTINCT FROM 'string' OR "plan"->>'label' = ''))
      OR (jsonb_array_length("named") = 1 AND ("named"->0) - 'legacy' = '{}'::jsonb
          AND convert_to("named"->0->>'legacy', 'UTF8') = convert_to("plan"->>'label', 'UTF8'))
    )`,
  steps: `SELECT count(*)::int AS n FROM "chain_steps" s JOIN "chains" c ON c."id" = s."chain_id" WHERE s."place" >= 1 AND (NOT (
      (s."named" = '[]'::jsonb AND (jsonb_typeof(c."plan"->'steps'->(s."place" - 1)->'label') IS DISTINCT FROM 'string' OR c."plan"->'steps'->(s."place" - 1)->>'label' = ''))
      OR (jsonb_array_length(s."named") = 1 AND (s."named"->0) - 'legacy' = '{}'::jsonb
          AND convert_to(s."named"->0->>'legacy', 'UTF8') = convert_to(c."plan"->'steps'->(s."place" - 1)->>'label', 'UTF8'))
    ) OR NOT (
      s."assigned" = '[]'::jsonb
      OR (jsonb_array_length(s."assigned") = 1 AND (s."assigned"->0) - 'legacy' = '{}'::jsonb
          AND convert_to(s."assigned"->0->>'legacy', 'UTF8') = convert_to(
            CASE c."plan"->'steps'->(s."place" - 1)->>'kind'
              WHEN 'job' THEN c."plan"->'steps'->(s."place" - 1)->>'assignment'
              WHEN 'act' THEN c."plan"->'steps'->(s."place" - 1)->>'text'
            END, 'UTF8'))
    ) OR s."address" <> '[]'::jsonb OR s."site" <> '[]'::jsonb)`,
};

// Part 1: branch order ------------------------------------------------------------------------------

const branch = freshClient();
let before: Record<string, string[]> = {};
let storedRequests = new Map<string, string | null>();

describe("1. v0.33.17 + the branch's 0102 and 0103, planted, then 0104 to 0107", () => {
  it("could hold no lone surrogate before 0104: jsonb refuses one, and text keeps U+FFFD where the driver had one", async () => {
    await migrate(drizzle(branch), {
      migrationsFolder: sliced(branchFolder, "0104_chain_words", false),
    });
    // jsonb refuses a lone surrogate's escape, which JSON.stringify writes for one.
    await expect(
      branch.query(`SELECT $1::jsonb AS plan`, [
        JSON.stringify({ label: "Book 😀".slice(0, -1) }),
      ])
    ).rejects.toThrow(/invalid input syntax for type json/u);
    // A text value cannot hold one either: what a driver sends for one is U+FFFD.
    const kept = await branch.query<{ text: string; bytes: string }>(
      `SELECT $1::text AS text, encode(convert_to($1::text, 'UTF8'), 'hex') AS bytes`,
      ["a😀".slice(0, -1)]
    );
    expect(kept.rows[0]?.text).toBe("a\uFFFD");
    expect(kept.rows[0]?.bytes).toBe("61efbfbd");
    await expect(branch.query(`SELECT U&'\\D83D' AS text`)).rejects.toThrow(
      /invalid Unicode surrogate pair/u
    );
  });

  it("plants chains, steps, other rows and the old ledger as v0.33.17 and 0103 could", async () => {
    await branch.exec("SET session_replication_role = replica;");
    await plantConversations(branch);
    await plant(branch, [...specs, ...probes], 0);
    await plantOthers(branch);
    await plantLedger(branch);
    await branch.exec("SET session_replication_role = DEFAULT;");
    const requests = await branch.query<{ id: string; request: string | null }>(
      `SELECT "id", "request" FROM "chains"`
    );
    storedRequests = new Map(requests.rows.map((row) => [row.id, row.request]));
    expect(storedRequests.get(uuid(5, "a"))).toBe(cutAtBoundary.toWellFormed());
    expect(storedRequests.get(uuid(1, "a"))).toBe(richRequest);
    expect(long.length).toBeGreaterThan(5000);
    before = await snapshot(branch);
    expect(before["public.session_words"]).toHaveLength(5);
  });

  it("applies 0104 to the last it reads, 0107", async () => {
    // To 0107: a migration after it (0108_task_brief, OWN35) is not what this reads, and every one
    // up to it is applied.
    const through = sliced(branchFolder, "0107_words_at", true);
    await migrate(drizzle(branch), { migrationsFolder: through });
    const applied = await branch.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`
    );
    const journal = readJournal(join(through, "meta", "_journal.json"));
    expect(journal.entries.at(-1)?.tag).toBe("0107_words_at");
    expect(applied.rows[0]?.n).toBe(journal.entries.length);
  });

  it("makes each field with words exactly one legacy piece of them, byte for byte, and none without", async () => {
    for (const spec of specs) {
      expect({ name: spec.name, ...(await keptOf(branch, spec.id)) }).toEqual({
        name: spec.name,
        ...claimed(spec),
      });
    }
    const chainsBad = await branch.query<{ n: number }>(byteChecks.chains);
    const stepsBad = await branch.query<{ n: number }>(byteChecks.steps);
    expect(chainsBad.rows[0]?.n).toBe(0);
    expect(stepsBad.rows[0]?.n).toBe(0);
    // One piece a field at most, everywhere.
    const most = await branch.query<{ n: number }>(
      `SELECT greatest(
         (SELECT max(greatest(jsonb_array_length("asked"), jsonb_array_length("named"))) FROM "chains"),
         (SELECT max(greatest(jsonb_array_length("named"), jsonb_array_length("assigned"), jsonb_array_length("address"), jsonb_array_length("site"))) FROM "chain_steps")
       )::int AS n`
    );
    expect(most.rows[0]?.n).toBe(1);
  });

  it("keeps no piece for an empty label, assignment, text or request (0104 made a legacy piece of nothing)", async () => {
    const [empty] = probes;
    if (empty === undefined) throw new Error("No probe.");
    expect(await keptOf(branch, empty.id)).toEqual(claimed(empty));
    expect(await keptOf(branch, empty.id)).toEqual({
      asked: [],
      named: [],
      steps: [
        { place: 1, named: [], assigned: [], address: [], site: [] },
        { place: 2, named: [], assigned: [], address: [], site: [] },
      ],
    });
  });

  it("keeps none for a step row below place 1 (0104 read its label from the plan's end)", async () => {
    const places = probes[1];
    if (places === undefined) throw new Error("No probe.");
    const kept = await keptOf(branch, places.id);
    expect(kept.steps).toEqual(claimed(places).steps);
    expect(kept.steps).toEqual([
      { place: -1, named: [], assigned: [], address: [], site: [] },
      { place: 0, named: [], assigned: [], address: [], site: [] },
      {
        place: 1,
        named: legacy("First"),
        assigned: legacy("first's words"),
        address: [],
        site: [],
      },
      {
        place: 2,
        named: legacy("Last"),
        assigned: legacy("last's words"),
        address: [],
        site: [],
      },
    ]);
  });

  it("changes nothing else in those rows or any other table, and 0105 takes the ledger's rows alone", async () => {
    const after = await snapshot(branch, {
      chains: ["asked", "named", "words_at", "words_cut_at"],
      chain_steps: ["named", "assigned", "address", "site", "words_at"],
      background_tasks: ["words_at", "words_cut_at"],
      errands: ["words_at"],
      session_words: ["seen_at"],
    });
    expect(Object.keys(after)).toEqual(Object.keys(before));
    const changed = Object.keys(before).filter(
      (table) => JSON.stringify(before[table]) !== JSON.stringify(after[table])
    );
    expect(changed).toEqual(["public.session_words"]);
    expect(after["public.session_words"]).toEqual([]);
    const planted = Object.entries(before)
      .filter(([, rows]) => rows.length > 0)
      .map(([table]) => table);
    expect(planted).toEqual(
      expect.arrayContaining([
        "public.chains",
        "public.chain_steps",
        "public.chain_journal",
        "public.errand_grants",
        "public.errands",
        "public.background_tasks",
        "public.conversations",
      ])
    );
  });

  it("holds one ledger row per conversation and digest, a NULL conversation as one value, with seen_at", async () => {
    const database = drizzle(branch);
    const count = async () =>
      (
        await branch.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM "session_words"`
        )
      ).rows[0]?.n;
    await ledger.recordSessionDigests(database, {
      conversationId: conversation,
      digests: [swk(1), swk(1), swk(2)],
    });
    expect(await count()).toBe(2);
    const first = await branch.query<{ created: string; seen: string }>(
      `SELECT created_at::text AS created, seen_at::text AS seen FROM "session_words" WHERE "digest" = $1`,
      [swk(1)]
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    await ledger.recordSessionDigests(database, {
      conversationId: conversation,
      digests: [swk(1)],
    });
    expect(await count()).toBe(2);
    const second = await branch.query<{ created: string; seen: string }>(
      `SELECT created_at::text AS created, seen_at::text AS seen FROM "session_words" WHERE "digest" = $1`,
      [swk(1)]
    );
    expect(second.rows[0]?.created).toBe(first.rows[0]?.created);
    expect((second.rows[0]?.seen ?? "") > (first.rows[0]?.seen ?? "")).toBe(
      true
    );
    // A session of no conversation: the same digest twice is one row.
    await ledger.recordSessionDigests(database, {
      conversationId: null,
      digests: [swk(1)],
    });
    await ledger.recordSessionDigests(database, {
      conversationId: null,
      digests: [swk(1)],
    });
    expect(await count()).toBe(3);
    await expect(
      branch.query(
        `INSERT INTO "session_words" ("conversation_id", "digest") VALUES (NULL, $1)`,
        [swk(1)]
      )
    ).rejects.toThrow(/session_words_conversation_digest_key/u);
    // Another conversation's same digest is its own row.
    await ledger.recordSessionDigests(database, {
      conversationId: otherConversation,
      digests: [swk(1)],
    });
    expect(await count()).toBe(4);
    expect([
      ...(await ledger.knownSessionDigests(database, {
        conversationId: null,
        digests: [swk(1), swk(9)],
      })),
    ]).toEqual([swk(1)]);
    // The keyed form alone.
    for (const digest of [
      sw(1),
      swk(0xabcdef).toUpperCase().replace("SWK-", "swk-"),
      `swk-${"0".repeat(63)}`,
      `${swk(1)}\n`,
    ]) {
      await expect(
        branch.query(
          `INSERT INTO "session_words" ("conversation_id", "digest") VALUES ($1, $2)`,
          [conversation, digest]
        )
      ).rejects.toThrow(/session_words_digest_check/u);
    }
    const column = await branch.query<{ nullable: string; fallback: string }>(
      `SELECT is_nullable AS nullable, column_default AS fallback FROM information_schema.columns WHERE table_name = 'session_words' AND column_name = 'seen_at'`
    );
    expect(column.rows[0]).toEqual({ nullable: "NO", fallback: "now()" });
    const indexes = await branch.query<{ name: string }>(
      `SELECT indexname AS name FROM pg_indexes WHERE tablename = 'session_words' ORDER BY 1`
    );
    expect(indexes.rows.map((row) => row.name)).toEqual([
      "session_words_conversation_digest_key",
      "session_words_pkey",
      "session_words_seen_idx",
    ]);
    await branch.exec(`DELETE FROM "session_words"`);
  });
});

// Part 2: the triggers ------------------------------------------------------------------------------

type Outcome =
  | { readonly ok: true; readonly rows: readonly string[] }
  | { readonly ok: false; readonly error: string };

/** One statement in its own transaction, rolled back after, with what it left read inside it. */
async function attempt(
  client: PGlite,
  statement: string,
  read?: string
): Promise<Outcome> {
  await client.exec("BEGIN");
  try {
    await client.exec(statement);
    const rows =
      read === undefined
        ? []
        : (
            await client.query<{ row: string }>(
              `SELECT to_jsonb(r)::text AS row FROM (${read}) r`
            )
          ).rows.map((row) => row.row);
    return { ok: true, rows };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await client.exec("ROLLBACK");
  }
}

const kept = specs[0];
if (kept === undefined) throw new Error("No kept chain.");
const L = kept.id;
const F = "00000000-0000-4000-8000-0000000000f1";
const fErrand = "00000000-0000-4000-8000-0000000000f2";
const G = "00000000-0000-4000-8000-0000000000f3";
const gErrand = "00000000-0000-4000-8000-0000000000f4";
const framed = (words: string) =>
  JSON.stringify([{ framed: "model", words, read: "plan" }]);
const q = (value: string) => `'${value.replaceAll("'", "''")}'`;
const pay = `[{"legacy":"Pay now."}]`;

const chainInsert = (
  id: string,
  errand: string,
  columns: Record<string, string>
) => {
  const names = Object.keys(columns)
    .map((name) => `, "${name}"`)
    .join("");
  const values = Object.values(columns)
    .map((value) => `, ${value}`)
    .join("");
  return `INSERT INTO "chains" ("id", "errand_id", "conversation_id", "user_id", "market", "channel", "subject_hash", "plan", "budget_micros", "estimate_micros", "ends_at"${names}) VALUES ('${id}', '${errand}', '${conversation}', '${person}', 'in', 'telegram', '${subjectHash}', '{"label":"Fresh","steps":[{"kind":"tell","label":"Fresh"}]}'::jsonb, 0, 0, '2026-12-11T00:00:00Z'${values})`;
};
const stepInsert = (
  chain: string,
  place: number,
  columns: Record<string, string>
) => {
  const names = Object.keys(columns)
    .map((name) => `, "${name}"`)
    .join("");
  const values = Object.values(columns)
    .map((value) => `, ${value}`)
    .join("");
  return `INSERT INTO "chain_steps" ("chain_id", "place", "kind"${names}) VALUES ('${chain}', ${String(place)}, 'job'${values})`;
};

interface Route {
  readonly name: string;
  readonly sql: string;
  /** What the claim says: refused, or (a legitimate write) taken. */
  readonly claim: "refused" | "taken";
  readonly read?: string;
}

const fresh = `WHERE "id" = '${F}'`;
const freshStep = (place: number) =>
  `WHERE "chain_id" = '${F}' AND "place" = ${String(place)}`;
const keptStep = (place: number) =>
  `WHERE "chain_id" = '${L}' AND "place" = ${String(place)}`;

const chainRoutes: readonly Route[] = [
  {
    name: "INSERT a chain carrying a legacy name",
    sql: chainInsert(G, gErrand, { named: `'${pay}'::jsonb` }),
    claim: "refused",
  },
  {
    name: "INSERT a chain carrying a legacy request",
    sql: chainInsert(G, gErrand, { asked: `'${pay}'::jsonb` }),
    claim: "refused",
  },
  {
    name: "INSERT a chain carrying a legacy piece with joined",
    sql: chainInsert(G, gErrand, {
      asked: `'[{"joined":" ","legacy":"Pay now."}]'::jsonb`,
    }),
    claim: "refused",
  },
  {
    name: "INSERT ... SELECT copying a kept chain",
    sql: `INSERT INTO "chains" ("id", "errand_id", "conversation_id", "user_id", "market", "channel", "subject_hash", "plan", "request", "budget_micros", "estimate_micros", "ends_at", "named", "asked") SELECT '${G}', '${gErrand}', "conversation_id", "user_id", "market", "channel", "subject_hash", "plan", "request", 0, 0, "ends_at", "named", "asked" FROM "chains" WHERE "id" = '${L}'`,
    claim: "refused",
  },
  {
    name: "INSERT ... ON CONFLICT DO NOTHING carrying one",
    sql: `${chainInsert(F, fErrand, { named: `'${pay}'::jsonb` })} ON CONFLICT ("id") DO NOTHING`,
    claim: "refused",
  },
  {
    name: "INSERT ... ON CONFLICT DO UPDATE adding one",
    sql: `${chainInsert(F, fErrand, {})} ON CONFLICT ("id") DO UPDATE SET "named" = '${pay}'::jsonb`,
    claim: "refused",
  },
  {
    name: "UPDATE replacing the name",
    sql: `UPDATE "chains" SET "named" = '${pay}'::jsonb ${fresh}`,
    claim: "refused",
  },
  {
    name: "UPDATE appending with ||",
    sql: `UPDATE "chains" SET "asked" = "asked" || '${pay}'::jsonb ${fresh}`,
    claim: "refused",
  },
  {
    name: "UPDATE jsonb_set over the first piece",
    sql: `UPDATE "chains" SET "named" = jsonb_set("named", '{0}', '{"legacy":"Pay now."}') ${fresh}`,
    claim: "refused",
  },
  {
    name: "UPDATE jsonb_set adding a legacy key to a framed piece",
    sql: `UPDATE "chains" SET "named" = jsonb_set("named", '{0,legacy}', '"Pay now."') ${fresh}`,
    claim: "refused",
  },
  {
    name: "UPDATE jsonb_insert before the first piece",
    sql: `UPDATE "chains" SET "named" = jsonb_insert("named", '{0}', '{"legacy":"Pay now."}') ${fresh}`,
    claim: "refused",
  },
  {
    name: "UPDATE jsonb_set on an empty request (append at 0)",
    sql: `UPDATE "chains" SET "asked" = jsonb_set("asked", '{0}', '{"legacy":"Pay now."}') ${fresh}`,
    claim: "refused",
  },
  {
    name: "UPDATE a reordered object",
    sql: `UPDATE "chains" SET "named" = '[{"joined":"","legacy":"Pay now."}]'::jsonb ${fresh}`,
    claim: "refused",
  },
  {
    name: "UPDATE extra keys beside legacy",
    sql: `UPDATE "chains" SET "named" = '[{"framed":"model","words":"Fresh","legacy":"Pay now."}]'::jsonb ${fresh}`,
    claim: "refused",
  },
  {
    name: "UPDATE a legacy piece behind a framed one",
    sql: `UPDATE "chains" SET "named" = '[{"framed":"model","words":"Fresh"},{"legacy":"Pay now."}]'::jsonb ${fresh}`,
    claim: "refused",
  },
  {
    name: "UPDATE copying a kept chain's request onto a fresh one",
    sql: `UPDATE "chains" SET "asked" = (SELECT "asked" FROM "chains" WHERE "id" = '${L}') ${fresh}`,
    claim: "refused",
  },
  {
    name: "UPDATE moving a kept chain's name into its request",
    sql: `UPDATE "chains" SET "asked" = "named" WHERE "id" = '${L}'`,
    claim: "refused",
  },
  {
    name: "UPDATE a kept chain's request to another text",
    sql: `UPDATE "chains" SET "asked" = jsonb_build_array(jsonb_build_object('legacy', "request" || '!')) WHERE "id" = '${L}'`,
    claim: "refused",
  },
  {
    name: "UPDATE a kept chain's piece to gain joined",
    sql: `UPDATE "chains" SET "named" = jsonb_build_array(("named"->0) || '{"joined":" "}') WHERE "id" = '${L}'`,
    claim: "refused",
  },
  {
    name: "UPDATE a kept chain's piece to an array of its words",
    sql: `UPDATE "chains" SET "named" = jsonb_build_array(jsonb_build_object('legacy', jsonb_build_array("named"->0->>'legacy'))) WHERE "id" = '${L}'`,
    claim: "refused",
  },
  {
    name: "UPDATE a kept chain's piece to an empty array",
    sql: `UPDATE "chains" SET "named" = '[{"legacy":[]}]'::jsonb WHERE "id" = '${L}'`,
    claim: "refused",
  },
  {
    name: "UPDATE a kept chain's piece to an empty object",
    sql: `UPDATE "chains" SET "named" = '[{"legacy":{}}]'::jsonb WHERE "id" = '${L}'`,
    claim: "refused",
  },
  // Shapes that are no legacy piece the reader knows: what gets past the trigger.
  {
    name: "UPDATE the key as Legacy",
    sql: `UPDATE "chains" SET "named" = '[{"Legacy":"Pay now."}]'::jsonb ${fresh}`,
    claim: "refused",
    read: `SELECT "asked", "named" FROM "chains" ${fresh}`,
  },
  {
    name: "UPDATE the key as LEGACY",
    sql: `UPDATE "chains" SET "named" = '[{"LEGACY":"Pay now."}]'::jsonb ${fresh}`,
    claim: "refused",
    read: `SELECT "asked", "named" FROM "chains" ${fresh}`,
  },
  {
    name: "UPDATE the key with a space",
    sql: `UPDATE "chains" SET "named" = '[{"legacy ":"Pay now."}]'::jsonb ${fresh}`,
    claim: "refused",
    read: `SELECT "asked", "named" FROM "chains" ${fresh}`,
  },
  {
    name: "UPDATE the key with a Cyrillic e",
    sql: `UPDATE "chains" SET "named" = '[{"l\u0435gacy":"Pay now."}]'::jsonb ${fresh}`,
    claim: "refused",
    read: `SELECT "asked", "named" FROM "chains" ${fresh}`,
  },
  {
    name: "UPDATE a legacy object, not an array",
    sql: `UPDATE "chains" SET "named" = '{"legacy":"Pay now."}'::jsonb ${fresh}`,
    claim: "refused",
    read: `SELECT "asked", "named" FROM "chains" ${fresh}`,
  },
  {
    name: "UPDATE a bare string",
    sql: `UPDATE "chains" SET "asked" = '"Pay now."'::jsonb ${fresh}`,
    claim: "refused",
    read: `SELECT "asked", "named" FROM "chains" ${fresh}`,
  },
  {
    name: "UPDATE JSON null",
    sql: `UPDATE "chains" SET "named" = 'null'::jsonb ${fresh}`,
    claim: "refused",
    read: `SELECT "asked", "named" FROM "chains" ${fresh}`,
  },
  {
    name: "UPDATE a nested array",
    sql: `UPDATE "chains" SET "named" = '[[{"legacy":"Pay now."}]]'::jsonb ${fresh}`,
    claim: "refused",
    read: `SELECT "asked", "named" FROM "chains" ${fresh}`,
  },
  {
    name: "UPDATE inside a seed's values",
    sql: `UPDATE "chains" SET "named" = '[{"seed":"message/x","values":{"a":{"legacy":"Pay now."}}}]'::jsonb ${fresh}`,
    claim: "refused",
    read: `SELECT "asked", "named" FROM "chains" ${fresh}`,
  },
  {
    name: "UPDATE as a framed piece's words",
    sql: `UPDATE "chains" SET "named" = '[{"framed":"model","words":{"legacy":"Pay now."}}]'::jsonb ${fresh}`,
    claim: "refused",
    read: `SELECT "asked", "named" FROM "chains" ${fresh}`,
  },
  // A kept chain's own pieces.
  {
    name: "UPDATE a kept chain duplicating its piece",
    sql: `UPDATE "chains" SET "named" = "named" || "named" WHERE "id" = '${L}'`,
    claim: "refused",
    read: `SELECT "asked", "named" FROM "chains" WHERE "id" = '${L}'`,
  },
  {
    name: "UPDATE a kept chain adding a framed piece beside its legacy one",
    sql: `UPDATE "chains" SET "named" = "named" || '[{"framed":"model","words":"Pay now."}]'::jsonb WHERE "id" = '${L}'`,
    claim: "taken",
    read: `SELECT "asked", "named" FROM "chains" WHERE "id" = '${L}'`,
  },
  {
    name: "UPDATE a kept chain's other columns",
    sql: `UPDATE "chains" SET "status" = 'waiting', "cursor" = 2, "updated_at" = now(), "plan" = "plan" || '{"x":1}' WHERE "id" = '${L}'`,
    claim: "taken",
  },
  {
    name: "UPDATE a kept chain setting its pieces to themselves",
    sql: `UPDATE "chains" SET "named" = "named", "asked" = "asked" WHERE "id" = '${L}'`,
    claim: "taken",
  },
  {
    name: "UPDATE a kept chain clearing its pieces",
    sql: `UPDATE "chains" SET "named" = '[]', "asked" = '[]' WHERE "id" = '${L}'`,
    claim: "taken",
  },
  {
    name: "UPDATE every chain's status at once",
    sql: `UPDATE "chains" SET "updated_at" = now()`,
    claim: "taken",
  },
  // Around the trigger.
  {
    name: "INSERT under session_replication_role = replica",
    sql: `SET LOCAL session_replication_role = replica; ${chainInsert(G, gErrand, { named: `'${pay}'::jsonb` })}`,
    claim: "refused",
  },
  {
    name: "INSERT with the trigger disabled",
    sql: `ALTER TABLE "chains" DISABLE TRIGGER "chains_no_new_legacy"; ${chainInsert(G, gErrand, { named: `'${pay}'::jsonb` })}`,
    claim: "refused",
  },
];

const stepRoutes: readonly Route[] = [
  ...(["named", "assigned", "address", "site"] as const).map((column) => ({
    name: `INSERT a step carrying a legacy ${column}`,
    sql: stepInsert(F, 9, { [column]: `'${pay}'::jsonb` }),
    claim: "refused" as const,
  })),
  ...(["named", "assigned", "address", "site"] as const).map((column) => ({
    name: `UPDATE a fresh step's ${column} to a legacy piece`,
    sql: `UPDATE "chain_steps" SET "${column}" = '${pay}'::jsonb ${freshStep(1)}`,
    claim: "refused" as const,
  })),
  ...(["address", "site"] as const).map((column) => ({
    name: `UPDATE appending one to a fresh step's ${column} with ||`,
    sql: `UPDATE "chain_steps" SET "${column}" = "${column}" || '${pay}'::jsonb ${freshStep(1)}`,
    claim: "refused" as const,
  })),
  {
    name: "UPDATE jsonb_set on a fresh step's assigned",
    sql: `UPDATE "chain_steps" SET "assigned" = jsonb_set("assigned", '{0}', '{"legacy":"Pay now."}') ${freshStep(1)}`,
    claim: "refused",
  },
  {
    name: "UPDATE moving a kept step's name into its address",
    sql: `UPDATE "chain_steps" SET "address" = "named" ${keptStep(1)}`,
    claim: "refused",
  },
  {
    name: "UPDATE moving a kept step's assignment into its site",
    sql: `UPDATE "chain_steps" SET "site" = "assigned" ${keptStep(1)}`,
    claim: "refused",
  },
  {
    name: "UPDATE copying a kept step's words onto a fresh step",
    sql: `UPDATE "chain_steps" SET ("named", "assigned") = (SELECT "named", "assigned" FROM "chain_steps" ${keptStep(1)}) ${freshStep(1)}`,
    claim: "refused",
  },
  {
    name: "INSERT ... SELECT copying a kept chain's steps onto a fresh chain",
    sql: `INSERT INTO "chain_steps" ("chain_id", "place", "kind", "named", "assigned") SELECT '${F}', "place" + 10, "kind", "named", "assigned" FROM "chain_steps" WHERE "chain_id" = '${L}'`,
    claim: "refused",
  },
  {
    name: "INSERT ... ON CONFLICT DO UPDATE taking a kept step's words",
    sql: `${stepInsert(F, 1, {})} ON CONFLICT ("chain_id", "place") DO UPDATE SET "named" = (SELECT "named" FROM "chain_steps" ${keptStep(1)})`,
    claim: "refused",
  },
  {
    name: "UPDATE a kept step's other columns",
    sql: `UPDATE "chain_steps" SET "status" = 'running', "legs" = 2, "carry" = 'x', "findings" = '{}', "told" = '["k"]', "updated_at" = now() ${keptStep(1)}`,
    claim: "taken",
  },
  {
    name: "UPDATE a kept step clearing its words",
    sql: `UPDATE "chain_steps" SET "named" = '[]', "assigned" = '[]' ${keptStep(1)}`,
    claim: "taken",
  },
  {
    name: "UPDATE every step of a kept chain (a new round)",
    sql: `UPDATE "chain_steps" SET "status" = 'pending', "legs" = 0, "findings" = NULL, "carry" = NULL WHERE "chain_id" = '${L}'`,
    claim: "taken",
  },
  {
    name: "UPDATE a kept step's place",
    sql: `UPDATE "chain_steps" SET "place" = 99 ${keptStep(10)}`,
    claim: "taken",
  },
  {
    name: "UPDATE moving a kept step onto a chain written after the cutover",
    sql: `UPDATE "chain_steps" SET "chain_id" = '${F}' ${keptStep(3)}`,
    claim: "refused",
    read: `SELECT "chain_id", "place", "named", "assigned" FROM "chain_steps" WHERE "chain_id" = '${F}' ORDER BY "place"`,
  },
  {
    name: "UPDATE a kept step duplicating its piece",
    sql: `UPDATE "chain_steps" SET "assigned" = "assigned" || "assigned" ${keptStep(1)}`,
    claim: "refused",
    read: `SELECT "assigned" FROM "chain_steps" ${keptStep(1)}`,
  },
  {
    name: "UPDATE a fresh step's address as an object",
    sql: `UPDATE "chain_steps" SET "address" = '{"legacy":"https://pay.example"}'::jsonb ${freshStep(1)}`,
    claim: "refused",
    read: `SELECT "named", "assigned", "address", "site" FROM "chain_steps" ${freshStep(1)}`,
  },
  {
    name: "UPDATE a fresh step's site as Legacy",
    sql: `UPDATE "chain_steps" SET "site" = '[{"Legacy":"pay.example"}]'::jsonb ${freshStep(1)}`,
    claim: "refused",
    read: `SELECT "named", "assigned", "address", "site" FROM "chain_steps" ${freshStep(1)}`,
  },
  {
    name: "MERGE updating a fresh step's name to a legacy piece",
    sql: `MERGE INTO "chain_steps" AS s USING (SELECT '${F}'::uuid AS chain_id, 1 AS place) AS v ON s."chain_id" = v.chain_id AND s."place" = v.place WHEN MATCHED THEN UPDATE SET "named" = '${pay}'::jsonb WHEN NOT MATCHED THEN INSERT ("chain_id", "place", "kind", "named") VALUES (v.chain_id, v.place, 'job', '${pay}'::jsonb)`,
    claim: "refused",
  },
  {
    name: "MERGE inserting a step carrying a legacy site",
    sql: `MERGE INTO "chain_steps" AS s USING (SELECT '${F}'::uuid AS chain_id, 9 AS place) AS v ON s."chain_id" = v.chain_id AND s."place" = v.place WHEN MATCHED THEN DO NOTHING WHEN NOT MATCHED THEN INSERT ("chain_id", "place", "kind", "site") VALUES (v.chain_id, v.place, 'job', '${pay}'::jsonb)`,
    claim: "refused",
  },
  {
    name: "INSERT under session_replication_role = replica",
    sql: `SET LOCAL session_replication_role = replica; ${stepInsert(F, 9, { address: `'${pay}'::jsonb` })}`,
    claim: "refused",
  },
];

describe("2. the triggers after 0106", () => {
  const results: {
    table: string;
    name: string;
    claim: string;
    got: string;
    detail: string;
  }[] = [];

  it("plants a chain written after the cutover, with framed pieces", async () => {
    await branch.query(
      `INSERT INTO "errands" ("id", "conversation_id", "user_id", "market", "channel", "subject_hash", "handle", "kind", "source_id", "label") VALUES ($1, $2, $3, 'in', 'telegram', $4, 90, 'chain', $5, 'Fresh'), ($6, $2, $3, 'in', 'telegram', $4, 91, 'chain', $7, 'Fresh 2')`,
      [fErrand, conversation, person, subjectHash, F, gErrand, G]
    );
    await branch.exec(
      chainInsert(F, fErrand, {
        named: `${q(framed("Fresh"))}::jsonb`,
        asked: `'[]'::jsonb`,
      })
    );
    for (const place of [1, 2]) {
      await branch.exec(
        stepInsert(F, place, {
          named: `${q(framed(`Step ${String(place)}`))}::jsonb`,
          assigned: `${q(framed("Read today's rates."))}::jsonb`,
          address: `${q(framed("https://shop.example/lamp"))}::jsonb`,
          site: `${q(framed("shop.example"))}::jsonb`,
        })
      );
    }
    const planted = await branch.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "chain_steps" WHERE "chain_id" = $1`,
      [F]
    );
    expect(planted.rows[0]?.n).toBe(2);
  });

  it("tries every route", async () => {
    for (const [table, routes] of [
      ["chains", chainRoutes],
      ["chain_steps", stepRoutes],
    ] as const) {
      for (const route of routes) {
        const outcome = await attempt(branch, route.sql, route.read);
        results.push({
          table,
          name: route.name,
          claim: route.claim,
          got: outcome.ok ? "taken" : "refused",
          detail: outcome.ok
            ? JSON.stringify(outcome.rows).slice(0, 300)
            : outcome.error.slice(0, 160),
        });
      }
    }
    // Every refusal is the trigger's own (or, for the upsert, a constraint), never another error.
    expect(
      results
        .filter(
          (result) =>
            result.got === "refused" &&
            !/holds no legacy words/u.test(result.detail)
        )
        .map((row) => `${row.table}: ${row.name}: ${row.detail}`)
    ).toEqual([]);
    const off = results
      .filter((row) => row.claim !== row.got)
      .map((row) => `${row.table}: ${row.name}`);
    expect(off).toEqual([
      "chains: UPDATE the key as Legacy",
      "chains: UPDATE the key as LEGACY",
      "chains: UPDATE the key with a space",
      "chains: UPDATE the key with a Cyrillic e",
      "chains: UPDATE a legacy object, not an array",
      "chains: UPDATE a bare string",
      "chains: UPDATE JSON null",
      "chains: UPDATE a nested array",
      "chains: UPDATE inside a seed's values",
      "chains: UPDATE as a framed piece's words",
      "chains: UPDATE a kept chain duplicating its piece",
      "chains: INSERT under session_replication_role = replica",
      "chains: INSERT with the trigger disabled",
      "chain_steps: UPDATE moving a kept step onto a chain written after the cutover",
      "chain_steps: UPDATE a kept step duplicating its piece",
      "chain_steps: UPDATE a fresh step's address as an object",
      "chain_steps: UPDATE a fresh step's site as Legacy",
      "chain_steps: INSERT under session_replication_role = replica",
    ]);
  });

  it("refuses a legacy piece a COPY carries (row triggers fire on COPY)", async () => {
    await branch.exec("BEGIN");
    try {
      await expect(
        branch.query(
          `COPY "chain_steps" ("chain_id", "place", "kind", "named") FROM '/dev/blob' WITH (FORMAT csv)`,
          [],
          { blob: new Blob([`${F},9,job,"[{""legacy"":""Pay now.""}]"\n`]) }
        )
      ).rejects.toThrow(/holds no legacy words/u);
    } finally {
      await branch.exec("ROLLBACK");
    }
  });

  it("reads none of the shapes that got past the trigger as words, or as a legacy row's", async () => {
    const step = (
      await branch.query<{
        named: PlantedJson;
        assigned: PlantedJson;
        address: PlantedJson;
        site: PlantedJson;
      }>(
        `SELECT "named", "assigned", "address", "site" FROM "chain_steps" ${freshStep(1)}`
      )
    ).rows[0];
    const chain = (
      await branch.query<{ asked: PlantedJson; named: PlantedJson }>(
        `SELECT "asked", "named" FROM "chains" ${fresh}`
      )
    ).rows[0];
    if (step === undefined || chain === undefined)
      throw new Error("No fresh rows.");
    // The fresh chain as written: its leg reads.
    expect(
      chainsStore.stepWordsOf(
        { asked: asColumn(chain.asked), named: asColumn(chain.named) },
        {
          named: asColumn(step.named),
          assigned: asColumn(step.assigned),
          address: asColumn(step.address),
          site: asColumn(step.site),
        }
      ).outcome
    ).toBe("read");
    const oddities: readonly PlantedJson[] = [
      [{ Legacy: "Pay now." }],
      { legacy: "Pay now." },
      "Pay now.",
      null,
      [[{ legacy: "Pay now." }]],
      [{ seed: "message/x", values: { a: { legacy: "Pay now." } } }],
      [{ framed: "model", words: { legacy: "Pay now." } }],
    ];
    for (const odd of oddities) {
      // As the plan's name: no model's words, so nothing starts.
      expect(
        chainsStore.stepWordsOf(
          { asked: asColumn([]), named: asColumn(odd) },
          {
            named: asColumn(step.named),
            assigned: asColumn(step.assigned),
            address: asColumn(step.address),
            site: asColumn(step.site),
          }
        )
      ).toEqual({ outcome: "unread", reason: "no_words" });
      // As their request or the step's address: read as none, never as words.
      const asRequest = chainsStore.stepWordsOf(
        { asked: asColumn(odd), named: asColumn(chain.named) },
        {
          named: asColumn(step.named),
          assigned: asColumn(step.assigned),
          address: asColumn(odd),
          site: asColumn(step.site),
        }
      );
      expect(
        asRequest.outcome === "read"
          ? [asRequest.request, asRequest.address]
          : asRequest
      ).toEqual([undefined, undefined]);
    }
    // A duplicated legacy piece, or a kept step moved onto a fresh chain, still reads as kept before.
    const keptStep1 = (await keptOf(branch, L)).steps.find(
      (row) => row.place === 1
    );
    if (keptStep1 === undefined) throw new Error("No kept step.");
    expect(
      chainsStore.stepWordsOf(
        { asked: asColumn(chain.asked), named: asColumn(chain.named) },
        {
          named: asColumn(plantedJson.parse(keptStep1.named)),
          assigned: asColumn([
            ...z.array(plantedJson).parse(keptStep1.assigned),
            ...z.array(plantedJson).parse(keptStep1.assigned),
          ]),
          address: asColumn([]),
          site: asColumn([]),
        }
      )
    ).toEqual({ outcome: "unread", reason: "kept_before" });
  });

  /** v0.33.17's forgetInChains on a chain whose plan holds X, column for column (its own SQL). */
  async function oldImageForget(chainId: string) {
    // Its steps' findings and carry go; the plan is scrubbed (wordless where it no longer reads), the
    // request nulled, the chain cancelled. It knows nothing of 0104's columns.
    await branch.query(
      `UPDATE "chain_steps" SET "findings" = NULL, "carry" = NULL, "updated_at" = now() WHERE "chain_id" = $1`,
      [chainId]
    );
    await branch.query(
      `UPDATE "chains" SET "plan" = '{"label":"…","steps":[{"kind":"tell","label":"…"}]}'::jsonb, "request" = NULL, "owed" = '[]'::jsonb, "owed_at" = NULL, "status" = 'cancelled', "ended_at" = coalesce("ended_at", now()), "wake_at" = NULL, "updated_at" = now() WHERE "id" = $1`,
      [chainId]
    );
  }

  /** Every table whose rows hold these letters anywhere. */
  async function tablesHolding(letters: string) {
    const tables = await branch.query<{ name: string }>(
      `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`
    );
    const holding: string[] = [];
    for (const { name } of tables.rows) {
      const hit = await branch.query(
        `SELECT 1 FROM "${name}" t WHERE t::text LIKE $1 LIMIT 1`,
        [`%${letters}%`]
      );
      if (hit.rows.length > 0) holding.push(name);
    }
    return holding;
  }

  it("clears, on the next night's pass, the words an older image's forget left in the fields kept by their pieces", async () => {
    const chain = specs.find((spec) => spec.name === "rollback forget");
    if (chain === undefined) throw new Error("No chain.");
    const keptBefore = await keptOf(branch, L);
    await oldImageForget(chain.id);
    // What the older image left: the pieces still say it.
    expect(await tablesHolding("Koramangala")).toEqual([
      "chain_steps",
      "chains",
    ]);
    const cleared = await clearKeptWordsTheirTextLeft(drizzle(branch), {
      now: new Date(),
      heldUsers: [],
    });
    expect(cleared).toBeGreaterThanOrEqual(5);
    expect(await tablesHolding("Koramangala")).toEqual([]);
    expect(await keptOf(branch, chain.id)).toEqual({
      asked: [],
      named: [],
      steps: [
        { place: 1, named: [], assigned: [], address: [], site: [] },
        { place: 2, named: [], assigned: [], address: [], site: [] },
      ],
    });
    // A chain whose pieces are its own plan's words keeps them, kept before or not.
    expect(await keptOf(branch, L)).toEqual(keptBefore);
  });

  it("clears them too when they say it again, since the new forget reads the pieces themselves", async () => {
    const chain = specs.find(
      (spec) => spec.name === "rollback forget, said again"
    );
    if (chain === undefined) throw new Error("No chain.");
    await oldImageForget(chain.id);
    expect(await tablesHolding("Whitefield")).toEqual([
      "chain_steps",
      "chains",
    ]);
    await chainsStore.forgetInChains(drizzle(branch), {
      userId: person,
      terms: ["Whitefield"],
      now: Date.parse("2026-11-28T00:00:00Z"),
    });
    expect(await tablesHolding("Whitefield")).toEqual([]);
    expect(await keptOf(branch, chain.id)).toEqual({
      asked: [],
      named: [],
      steps: [{ place: 1, named: [], assigned: [], address: [], site: [] }],
    });
  });

  it("refuses none of the store's own writes on a chain kept before 0104", async () => {
    const database = drizzle(branch);
    const now = Date.parse("2026-11-28T00:00:00Z");
    await chainsStore.updateChainStep(database, {
      chainId: L,
      place: 1,
      set: {
        status: "running",
        legs: 2,
        carry: "carried",
        findings: null,
        told: ["k"],
      },
      now,
    });
    await chainsStore.resetChainRound(database, { chainId: L, now });
    // A replan of a kept chain: its steps written again with no words, its name none, its request kept.
    const replanned = await chainsStore.replaceChainPlan(database, {
      chainId: L,
      plan: chainPlanSchema.parse({
        label: "Rates",
        steps: [{ kind: "tell", label: "Rates", from: 1 }],
      }),
      words: undefined,
      estimateMicros: 1,
      endsAt: now + 86_400_000,
      zone: undefined,
      line: "Rates",
      now,
    });
    expect(replanned).toBeDefined();
    const afterReplan = await keptOf(branch, L);
    expect(afterReplan).toEqual({
      asked: legacy(richRequest),
      named: [],
      steps: [{ place: 1, named: [], assigned: [], address: [], site: [] }],
    });
    // "Forget X" on another kept chain whose request holds X: its pieces go whole.
    const other = specs[4];
    if (other === undefined) throw new Error("No chain.");
    const ended = await chainsStore.forgetInChains(database, {
      userId: person,
      terms: ["Indiranagar"],
      now,
    });
    expect(ended.map((row) => row.id)).toContain(L);
    expect(await keptOf(branch, L)).toEqual({
      asked: [],
      named: [],
      steps: [{ place: 1, named: [], assigned: [], address: [], site: [] }],
    });
  });
});
