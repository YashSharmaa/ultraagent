/**
 * Migration 0104 on a database planted as 0103 left it (the cold check on batch 7b's fixes, its R2;
 * the decisions after PRG264). A chain kept its request, its plan's name and each step's name and
 * words as plain text, which the conductor framed as the person's and the model's every time it
 * started a leg, whatever wrote the row. Since 0104 a chain keeps them by their pieces, of the kind
 * they came in as, and a leg is worded from those alone. Every chain kept before holds its words as
 * legacy pieces, one per field, and none where it had none; the store's reader words no leg from a
 * legacy piece, so such a chain's next leg starts nothing (`kept_before`), and a plan built in code,
 * with no model's words at all, starts none either (`no_words`). No chain written after the cutover
 * can hold a legacy piece: the tables' own triggers refuse one an insert carries or an update adds.
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

const { storedPieceSchema } =
  await import("@core/control-plane/registry/pieces");
const { stepWordsOf } = await import("@db/services/chains");
const { plantedWords } = await import("@tests/helpers/kept-words");

const client = new PGlite();

afterAll(async () => {
  await client.close();
});

/** The migrations folder as it stood before a migration, or with it. */
function migrationsUpTo(tag: string, options: { readonly with: boolean }) {
  const folder = mkdtempSync(join(tmpdir(), `${tag}-`));
  cpSync("db/migrations", folder, { recursive: true });
  const journalFile = join(folder, "meta", "_journal.json");
  const journal = z
    .looseObject({ entries: z.array(z.looseObject({ tag: z.string() })) })
    .parse(JSON.parse(readFileSync(journalFile, "utf8")));
  const at = journal.entries.findIndex((entry) => entry.tag === tag);
  if (at === -1) throw new Error(`${tag} is not in the journal.`);
  writeFileSync(
    journalFile,
    JSON.stringify({
      ...journal,
      entries: journal.entries.slice(0, options.with ? at + 1 : at),
    })
  );
  return folder;
}

const ids = {
  conversation: "00000000-0000-4000-8000-0000000000c1",
  errand: "00000000-0000-4000-8000-0000000000e1",
  quiet: "00000000-0000-4000-8000-0000000000e2",
  silent: "00000000-0000-4000-8000-0000000000e3",
  chain: "00000000-0000-4000-8000-0000000000a1",
  quietChain: "00000000-0000-4000-8000-0000000000a2",
  silentChain: "00000000-0000-4000-8000-0000000000a3",
  freshErrand: "00000000-0000-4000-8000-0000000000e9",
  fresh: "00000000-0000-4000-8000-0000000000a9",
};

/** What 0103 kept, quotes and lines and all. */
const kept = {
  request:
    'Find 2BHKs under ₹45k in Indiranagar and send me "new ones" each evening.\nfor two weeks',
  plan: {
    label: "Flat hunt",
    steps: [
      {
        kind: "job",
        label: "New listings",
        worker: "browser",
        assignment:
          "Read the newest 2BHK listings in Indiranagar under ₹45,000.",
        legs: 2,
        only: "new",
      },
      { kind: "make", label: "Flat list", what: "page", from: [1] },
      {
        kind: "act",
        label: "Visit reminder",
        action: "reminder",
        text: "Visit the flats you liked.",
        at: "2026-12-01T09:00:00+05:30",
      },
      { kind: "tell", label: "New flats", from: 1, only: "new" },
    ],
  },
};

const sql = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** An errand and its chain as 0103 wrote them, with a step row for each step of its plan. */
function plantedChain(input: {
  readonly errand: string;
  readonly chain: string;
  readonly handle: number;
  readonly request: string | null;
  readonly status: string;
}) {
  return [
    `INSERT INTO "errands" ("id", "conversation_id", "user_id", "market", "channel", "subject_hash", "handle", "kind", "source_id", "label") VALUES ('${input.errand}', '${ids.conversation}', 'planted-person', 'in', 'telegram', '${"a".repeat(32)}', ${String(input.handle)}, 'chain', '${input.chain}', 'Flat hunt');`,
    `INSERT INTO "chains" ("id", "errand_id", "conversation_id", "user_id", "market", "channel", "subject_hash", "plan", "request", "status", "budget_micros", "estimate_micros", "ends_at") VALUES ('${input.chain}', '${input.errand}', '${ids.conversation}', 'planted-person', 'in', 'telegram', '${"a".repeat(32)}', ${sql(JSON.stringify(kept.plan))}::jsonb, ${input.request === null ? "NULL" : sql(input.request)}, '${input.status}', 2000000, 1200000, '2026-12-11T00:00:00Z');`,
    ...kept.plan.steps.map(
      (step, index) =>
        `INSERT INTO "chain_steps" ("chain_id", "place", "kind") VALUES ('${input.chain}', ${String(index + 1)}, '${step.kind}');`
    ),
  ].join("\n");
}

const pieces = z.array(storedPieceSchema);

/** A field's words as the migration keeps them: one legacy piece. */
const legacy = (words: string) => [{ legacy: words }];

/** A chain's and its steps' kept words, read back raw. */
async function keptOf(chainId: string) {
  const chain = await client.query<{ asked: unknown; named: unknown }>(
    `SELECT "asked", "named" FROM "chains" WHERE "id" = '${chainId}'`
  );
  const steps = await client.query<{
    place: number;
    named: unknown;
    assigned: unknown;
  }>(
    `SELECT "place", "named", "assigned" FROM "chain_steps" WHERE "chain_id" = '${chainId}' ORDER BY "place"`
  );
  const [row] = chain.rows;
  if (row === undefined) throw new Error("No planted chain.");
  return {
    asked: pieces.parse(row.asked),
    named: pieces.parse(row.named),
    steps: steps.rows.map((step) => ({
      place: step.place,
      named: pieces.parse(step.named),
      assigned: pieces.parse(step.assigned),
    })),
  };
}

describe("migration 0104 on a database 0103 left (a chain's words by their pieces)", () => {
  it("keeps every chain's request, plan's name, steps' names and steps' words as legacy pieces, and none where there were none", async () => {
    await migrate(drizzle(client), {
      migrationsFolder: migrationsUpTo("0104_chain_words", { with: false }),
    });
    // Only these tables matter here, so what they refer to need not be whole.
    await client.exec("SET session_replication_role = replica;");
    await client.exec(
      `INSERT INTO "conversations" ("id", "channel", "provider_conversation_id", "user_id", "market") VALUES ('${ids.conversation}', 'telegram', 'planted-chat', 'planted-person', 'in');`
    );
    await client.exec(
      [
        plantedChain({
          errand: ids.errand,
          chain: ids.chain,
          handle: 1,
          request: kept.request,
          status: "running",
        }),
        // A chain planned in code (an intro), with no words of theirs.
        plantedChain({
          errand: ids.quiet,
          chain: ids.quietChain,
          handle: 2,
          request: null,
          status: "planned",
        }),
        // One whose request "forget X" cleared, or that had none to keep.
        plantedChain({
          errand: ids.silent,
          chain: ids.silentChain,
          handle: 3,
          request: "",
          status: "cancelled",
        }),
      ].join("\n")
    );
    await client.exec("SET session_replication_role = DEFAULT;");
    await migrate(drizzle(client), {
      migrationsFolder: migrationsUpTo("0104_chain_words", { with: true }),
    });

    const steps = [
      {
        place: 1,
        named: legacy("New listings"),
        assigned: legacy(
          "Read the newest 2BHK listings in Indiranagar under ₹45,000."
        ),
      },
      { place: 2, named: legacy("Flat list"), assigned: [] },
      {
        place: 3,
        named: legacy("Visit reminder"),
        assigned: legacy("Visit the flats you liked."),
      },
      { place: 4, named: legacy("New flats"), assigned: [] },
    ];
    expect(await keptOf(ids.chain)).toEqual({
      asked: legacy(kept.request),
      named: legacy("Flat hunt"),
      steps,
    });
    expect(
      await Promise.all([ids.quietChain, ids.silentChain].map(keptOf))
    ).toEqual(
      [ids.quietChain, ids.silentChain].map(() => ({
        asked: [],
        named: legacy("Flat hunt"),
        steps,
      }))
    );
    // The text the read-back and a log read stays as it was.
    const text = await client.query<{ request: string | null; plan: unknown }>(
      `SELECT "request", "plan" FROM "chains" WHERE "id" = '${ids.chain}'`
    );
    expect(text.rows[0]).toEqual({ request: kept.request, plan: kept.plan });
  });

  it("words no leg and no reminder from a chain kept before it: each starts nothing (kept_before)", async () => {
    const chain = await keptOf(ids.chain);
    for (const step of chain.steps) {
      expect(
        stepWordsOf(
          {
            asked: plantedWords(chain.asked),
            named: plantedWords(chain.named),
          },
          {
            named: plantedWords(step.named),
            assigned: plantedWords(step.assigned),
            // A step kept before 0106 holds no page of the plan's, which 0106 adds as none.
            address: plantedWords([]),
            site: plantedWords([]),
          }
        )
      ).toEqual({ outcome: "unread", reason: "kept_before" });
    }
    // A plan built in code keeps no model's words at all: none is framed as the model's for it.
    expect(
      stepWordsOf(
        { asked: plantedWords([]), named: plantedWords([]) },
        {
          named: plantedWords([]),
          assigned: plantedWords([]),
          address: plantedWords([]),
          site: plantedWords([]),
        }
      )
    ).toEqual({ outcome: "unread", reason: "no_words" });
  });

  it("lets no chain or step written after the cutover hold a legacy piece", async () => {
    await client.exec(
      `INSERT INTO "errands" ("id", "conversation_id", "user_id", "market", "channel", "subject_hash", "handle", "kind", "source_id", "label") VALUES ('${ids.freshErrand}', '${ids.conversation}', 'planted-person', 'in', 'telegram', '${"a".repeat(32)}', 4, 'chain', '${ids.fresh}', 'Fresh');`
    );
    const insert = (named: string) =>
      client.exec(
        `INSERT INTO "chains" ("id", "errand_id", "conversation_id", "user_id", "market", "channel", "subject_hash", "plan", "named", "budget_micros", "estimate_micros", "ends_at") VALUES ('${ids.fresh}', '${ids.freshErrand}', '${ids.conversation}', 'planted-person', 'in', 'telegram', '${"a".repeat(32)}', ${sql(JSON.stringify(kept.plan))}::jsonb, ${sql(named)}::jsonb, 0, 0, '2026-12-11T00:00:00Z');`
      );
    // The tables' own triggers: an insert that carries one, and an update that adds one.
    await expect(insert('[{"legacy":"Pay now."}]')).rejects.toThrow(
      "A chain written after registry batch 7b holds no legacy words."
    );
    await insert('[{"framed":"model","words":"Flat hunt"}]');
    await expect(
      client.exec(
        `UPDATE "chains" SET "asked" = '[{"legacy":"Pay now."}]'::jsonb WHERE "id" = '${ids.fresh}'`
      )
    ).rejects.toThrow("holds no legacy words");
    await expect(
      client.exec(
        `UPDATE "chains" SET "named" = "named" || '[{"legacy":"Pay now."}]'::jsonb WHERE "id" = '${ids.chain}'`
      )
    ).rejects.toThrow("holds no legacy words");
    await expect(
      client.exec(
        `INSERT INTO "chain_steps" ("chain_id", "place", "kind", "assigned") VALUES ('${ids.fresh}', 1, 'job', '[{"legacy":"Pay now."}]'::jsonb);`
      )
    ).rejects.toThrow(
      "A chain's step written after registry batch 7b holds no legacy words."
    );
    await expect(
      client.exec(
        `UPDATE "chain_steps" SET "named" = '[{"legacy":"Pay now."}]'::jsonb WHERE "chain_id" = '${ids.chain}' AND "place" = 2`
      )
    ).rejects.toThrow("holds no legacy words");
    // A legacy row's own words may stay as its chain runs, and go: a new round, a replan, a forget.
    await client.exec(
      `UPDATE "chain_steps" SET "status" = 'running', "legs" = 1 WHERE "chain_id" = '${ids.chain}' AND "place" = 1`
    );
    await client.exec(
      `UPDATE "chains" SET "status" = 'cancelled', "asked" = '[]'::jsonb WHERE "id" = '${ids.chain}'`
    );
    await client.exec(
      `UPDATE "chain_steps" SET "named" = '[]'::jsonb, "assigned" = '[]'::jsonb WHERE "chain_id" = '${ids.chain}'`
    );
    await client.exec(
      `DELETE FROM "chain_steps" WHERE "chain_id" = '${ids.quietChain}'`
    );
    await client.exec(
      `INSERT INTO "chain_steps" ("chain_id", "place", "kind", "named", "assigned") VALUES ('${ids.quietChain}', 1, 'job', '[{"framed":"model","words":"Rates"}]'::jsonb, '[{"framed":"model","words":"Read today''s rates."}]'::jsonb);`
    );
  });
});

describe("migration 0106 on the database 0104 left (a checkout's planned page by its pieces)", () => {
  it("keeps no page on a step kept before it, and lets no step written after it hold a legacy piece in one", async () => {
    await migrate(drizzle(client), {
      migrationsFolder: migrationsUpTo("0106_chain_pages", { with: true }),
    });
    const pages = await client.query<{ address: unknown; site: unknown }>(
      `SELECT "address", "site" FROM "chain_steps" WHERE "chain_id" = '${ids.chain}' ORDER BY "place"`
    );
    expect(pages.rows).toEqual(
      kept.plan.steps.map(() => ({ address: [], site: [] }))
    );
    await expect(
      client.exec(
        `INSERT INTO "chain_steps" ("chain_id", "place", "kind", "address") VALUES ('${ids.fresh}', 2, 'act', '[{"legacy":"https://pay.example"}]'::jsonb);`
      )
    ).rejects.toThrow(
      "A chain's step written after registry batch 7b holds no legacy words."
    );
    await expect(
      client.exec(
        `UPDATE "chain_steps" SET "site" = '[{"legacy":"pay.example"}]'::jsonb WHERE "chain_id" = '${ids.chain}' AND "place" = 3`
      )
    ).rejects.toThrow("holds no legacy words");
    await expect(
      client.exec(
        `UPDATE "chain_steps" SET "address" = '[{"legacy":"https://pay.example"}]'::jsonb WHERE "chain_id" = '${ids.chain}' AND "place" = 3`
      )
    ).rejects.toThrow("holds no legacy words");
    // The model's page, as plan_errand's call sent it, is what a step keeps.
    await client.exec(
      `INSERT INTO "chain_steps" ("chain_id", "place", "kind", "named", "address", "site") VALUES ('${ids.fresh}', 2, 'act', '[{"framed":"model","words":"the lamp"}]'::jsonb, '[{"framed":"model","words":"https://shop.example/lamp"}]'::jsonb, '[{"framed":"model","words":"shop.example"}]'::jsonb);`
    );
  });
});
