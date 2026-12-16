/**
 * The pass that seals in place what was kept before sealing began, and seals again under the
 * current key what a rotation left under the previous one (decisions DAR5 to DAR8). It runs while
 * everything else does: a batch of rows at a time, by the table's own key, each row written only if
 * it is still exactly what was read (a digest of its stored value), so a write that raced it is never
 * undone and is left for the next pass. Nothing is copied to a new table and no table is locked
 * whole, so the migration needs no downtime, and a pass stopped part way leaves every row either as
 * it was or sealed. The same pass the other way writes every field back in the clear, for a
 * roll-back past the release that sealed them (DAR12).
 *
 * It is the one module that reads and writes the stored form itself: every other query reads these
 * columns through their types (`db/sealing/columns.ts`), which seal and open for it.
 *
 * - **What it reads.** Only rows not already under the current key, found by the stored form's
 *   key id, so a finished pass finds nothing again.
 * - **What it writes.** Exactly what the column would: `sealedJsonText`, `sealedPartsText`,
 *   `sealFieldWith`, and for a filed item the keyed hash of its reference with its facts (DAR4).
 * - **What it leaves.** A value under a key neither given opens, counted and named, never written,
 *   never shown, so a key mislaid is not made worse by the pass. Only an operator removes those,
 *   once no key can open them (`dropUnopenedFields`, `pnpm ctl vault drop-unopened`, DAR14).
 *
 * Counts only, never a value: what it returns is fit for a log line or the operator's console.
 */
import { getTableName, sql } from "drizzle-orm";
import type { Column, SQL } from "drizzle-orm";
import type { PgQueryResultHKT, PgTable } from "drizzle-orm/pg-core";
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import type { FieldKeys, SealedField } from "../sealing/cipher";
import {
  FieldUnopenedError,
  fieldKeyIdOf,
  isSealedValue,
  openFieldWith,
  sealFieldWith,
} from "../sealing/cipher";
import {
  openedJsonValue,
  openedPartsValue,
  sealedJsonText,
  sealedPartsKey,
  sealedPartsSchema,
  sealedPartsText,
  sealedValueSchema,
} from "../sealing/columns";
import { agentMailSent, filedItems } from "../schema/agent-mail";
import { groupContext } from "../schema/groups";
import { conversationMessages, deferredWords } from "../schema/messaging";
import { workCards, workDrafts, workStyleNotes } from "../schema/work";
import type { AuditDatabase } from "./audit/ledger";
import { referenceHashOf } from "./agent-mail";

/**
 * How a sealed column keeps its value: words in a text column, each element of a text array, a
 * whole jsonb value, or some of a jsonb object's keys.
 */
type Keeping = "text" | "texts" | "json" | "json-parts";

interface KeptField {
  readonly field: SealedField;
  readonly table: PgTable;
  readonly column: Column;
  readonly keeps: Keeping;
  /** The table's key, in its own order. */
  readonly key: readonly Column[];
  /** For `json-parts`: the keys sealed together. */
  readonly parts?: readonly string[];
  /** Columns worked out from the opened value, written with it. */
  readonly derived?: (
    opened: JsonValue
  ) => readonly (readonly [Column, string | null])[];
  /**
   * What goes when its value opens under no key given and an operator drops it (DAR14): the whole
   * row, where the value is what the row is for, or the value alone, set to null, where the row
   * stands without it; `alsoSet` is what else the row then says (a held send that can never go
   * has failed).
   */
  readonly lost: "row" | "value";
  readonly alsoSet?: SQL | undefined;
}

/** Every sealed column, with what the pass needs to seal it in place. */
export const keptFields: readonly KeptField[] = [
  {
    field: "conversation_messages.body",
    table: conversationMessages,
    column: conversationMessages.body,
    keeps: "text",
    key: [conversationMessages.id],
    lost: "row",
  },
  {
    field: "conversation_messages.cut_at",
    table: conversationMessages,
    column: conversationMessages.cutAt,
    keeps: "text",
    key: [conversationMessages.id],
    lost: "value",
  },
  {
    field: "conversation_messages.offer",
    table: conversationMessages,
    column: conversationMessages.offer,
    keeps: "json",
    key: [conversationMessages.id],
    lost: "value",
  },
  {
    field: "conversation_messages.deferred",
    table: conversationMessages,
    column: conversationMessages.deferred,
    keeps: "json-parts",
    key: [conversationMessages.id],
    parts: deferredWords,
    lost: "value",
    // A held send whose words are gone can never go: it has failed, as one past its limit has.
    alsoSet: sql`${sql.identifier("status")} = CASE WHEN ${sql.identifier("status")} IN ('deferred', 'sending') THEN 'failed' ELSE ${sql.identifier("status")} END`,
  },
  {
    field: "group_context.body",
    table: groupContext,
    column: groupContext.body,
    keeps: "text",
    key: [groupContext.id],
    lost: "row",
  },
  {
    field: "group_context.sender_label",
    table: groupContext,
    column: groupContext.senderLabel,
    keeps: "text",
    key: [groupContext.id],
    lost: "value",
  },
  {
    field: "work_cards.card",
    table: workCards,
    column: workCards.card,
    keeps: "json",
    key: [workCards.id],
    lost: "row",
  },
  {
    field: "work_drafts.to",
    table: workDrafts,
    column: workDrafts.to,
    keeps: "texts",
    key: [workDrafts.id],
    lost: "row",
  },
  {
    field: "work_drafts.cc",
    table: workDrafts,
    column: workDrafts.cc,
    keeps: "texts",
    key: [workDrafts.id],
    lost: "row",
  },
  {
    field: "work_drafts.subject",
    table: workDrafts,
    column: workDrafts.subject,
    keeps: "text",
    key: [workDrafts.id],
    lost: "row",
  },
  {
    field: "work_drafts.body",
    table: workDrafts,
    column: workDrafts.body,
    keeps: "text",
    key: [workDrafts.id],
    lost: "row",
  },
  {
    field: "work_style_notes.note",
    table: workStyleNotes,
    column: workStyleNotes.note,
    keeps: "json",
    key: [workStyleNotes.userId, workStyleNotes.provider],
    lost: "value",
  },
  {
    field: "filed_items.facts",
    table: filedItems,
    column: filedItems.facts,
    keeps: "json",
    key: [filedItems.id],
    derived: (facts) => [[filedItems.referenceHash, referenceHashOf(facts)]],
    lost: "row",
  },
  {
    field: "agent_mail_sent.subject",
    table: agentMailSent,
    column: agentMailSent.subject,
    keeps: "text",
    key: [agentMailSent.id],
    lost: "row",
  },
];

/** What one pass did to one field. Counts, never a value. */
export interface FieldPass {
  readonly field: SealedField;
  /** Kept in the clear before, sealed now. */
  readonly sealed: number;
  /** Under the previous key before, under the current one now. */
  readonly resealed: number;
  /** Under a key neither given opens: left exactly as it was. */
  readonly unreadable: number;
  /** Changed by something else between its read and its write: left for the next pass. */
  readonly raced: number;
  /** Every row was looked at before the pass's time ran out. */
  readonly finished: boolean;
}

const identifier = (name: string) => sql.identifier(name);

/** The whole of a sealed value, as Postgres reads a pattern (`db/sealing/cipher.ts`'s form). */
const sealedFormPattern =
  "^sf1\\.[0-9a-f]{8}\\.[A-Za-z0-9_-]{16}\\.[A-Za-z0-9_-]{22,}$";

/** A text array's elements, as `to_jsonb` gives them. */
const textsSchema = z.array(z.string().nullable());

function columnSql(column: Column) {
  return identifier(column.name);
}

/** A partly sealed object's word keys, as a SQL text array. */
function partsArray(kept: KeptField) {
  return sql`ARRAY[${sql.join(
    (kept.parts ?? []).map((part) => sql`${part}`),
    sql`, `
  )}]::text[]`;
}

/** The predicate for a row whose stored value is not all under the current key. */
function notUnder(kept: KeptField, keyId: string): SQL {
  const column = columnSql(kept.column);
  const current = `sf1.${keyId}.%`;
  switch (kept.keeps) {
    case "text":
      return sql`${column} NOT LIKE ${current}`;
    case "texts":
      return sql`EXISTS (SELECT 1 FROM unnest(${column}) AS item(value) WHERE item.value IS NOT NULL AND item.value NOT LIKE ${current})`;
    case "json":
      return sql`NOT (jsonb_typeof(${column}) = 'string' AND (${column} #>> '{}') LIKE ${current})`;
    default:
      return sql`(jsonb_typeof(${column}) = 'object' AND ((${column} ?| ${partsArray(kept)}) OR (jsonb_typeof(${column} -> ${sealedPartsKey}) = 'string' AND (${column} ->> ${sealedPartsKey}) NOT LIKE ${current})))`;
  }
}

/** The predicate for a row whose stored value holds anything sealed, under any key. */
function holdsSealed(kept: KeptField): SQL {
  const column = columnSql(kept.column);
  switch (kept.keeps) {
    case "text":
      return sql`${column} ~ ${sealedFormPattern}`;
    case "texts":
      return sql`EXISTS (SELECT 1 FROM unnest(${column}) AS item(value) WHERE item.value ~ ${sealedFormPattern})`;
    case "json":
      return sql`(jsonb_typeof(${column}) = 'string' AND (${column} #>> '{}') ~ ${sealedFormPattern})`;
    default:
      return sql`(jsonb_typeof(${column} -> ${sealedPartsKey}) = 'string')`;
  }
}

/** The predicate for a row whose stored value holds anything in the clear. */
function inTheClear(kept: KeptField): SQL {
  const column = columnSql(kept.column);
  switch (kept.keeps) {
    case "text":
      return sql`${column} !~ ${sealedFormPattern}`;
    case "texts":
      return sql`EXISTS (SELECT 1 FROM unnest(${column}) AS item(value) WHERE item.value IS NOT NULL AND item.value !~ ${sealedFormPattern})`;
    case "json":
      return sql`NOT (jsonb_typeof(${column}) = 'string' AND (${column} #>> '{}') ~ ${sealedFormPattern})`;
    default:
      return sql`(jsonb_typeof(${column}) = 'object' AND (${column} ?| ${partsArray(kept)}))`;
  }
}

/** A digest of a stored value as the database keeps it, to write a row only if it is unchanged. */
function digestOf(kept: KeptField) {
  return sql`encode(sha256(convert_to(${columnSql(kept.column)}::text, 'UTF8')), 'hex')`;
}

function keyCast(column: Column) {
  return sql.raw(column.getSQLType());
}

const batchRow = z.object({
  digest: z.string(),
  value: jsonValueSchema,
  k0: z.string(),
  k1: z.string().optional(),
});
const batchRows = z.object({ rows: z.array(batchRow) });
const writtenRows = z.object({
  rows: z.array(z.object({ written: z.number() })),
});

type StoredRow = z.infer<typeof batchRow>;

function keyValues(row: StoredRow) {
  return row.k1 === undefined ? [row.k0] : [row.k0, row.k1];
}

/** One batch of the rows a pass finds, after the cursor, in the table's key order. */
async function batchAfter<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  kept: KeptField,
  finds: SQL,
  after: readonly string[] | undefined,
  size: number
) {
  const keys = kept.key.map(
    (column, index) =>
      sql`${columnSql(column)}::text AS ${identifier(`k${String(index)}`)}`
  );
  const ordered = sql.join(kept.key.map(columnSql), sql`, `);
  const cursor =
    after === undefined
      ? sql``
      : sql` AND (${ordered}) > (${sql.join(
          kept.key.map(
            (column, index) => sql`${after[index] ?? ""}::${keyCast(column)}`
          ),
          sql`, `
        )})`;
  const query = sql`SELECT ${sql.join(keys, sql`, `)}, to_jsonb(${columnSql(kept.column)}) AS value, ${digestOf(kept)} AS digest FROM ${identifier(getTableName(kept.table))} WHERE ${columnSql(kept.column)} IS NOT NULL AND ${finds}${cursor} ORDER BY ${ordered} LIMIT ${size}`;
  return batchRows.parse(await database.execute(query)).rows;
}

/** A stored value's words, as its column would read it, with the keys given. */
function openedOf(
  keys: FieldKeys,
  kept: KeptField,
  value: JsonValue
): JsonValue {
  switch (kept.keeps) {
    case "text":
      return openFieldWith(keys, kept.field, z.string().parse(value));
    case "texts":
      return textsSchema
        .parse(value)
        .map((item) =>
          item === null ? null : openFieldWith(keys, kept.field, item)
        );
    case "json":
      return openedJsonValue(keys, kept.field, value);
    default:
      return openedPartsValue(keys, kept.field, value);
  }
}

function isSealedText(text: string | null) {
  return text !== null && isSealedValue(text);
}

/** Whether a stored value held anything sealed, rather than only words in the clear. */
function heldSealed(kept: KeptField, value: JsonValue) {
  switch (kept.keeps) {
    case "text":
    case "json":
      return sealedValueSchema.safeParse(value).success;
    case "texts":
      return textsSchema.parse(value).some(isSealedText);
    default:
      return sealedPartsSchema.safeParse(value).success;
  }
}

/** What the column would write for these words, under the current key, as SQL. */
function storedOf(keys: FieldKeys, kept: KeptField, opened: JsonValue): SQL {
  switch (kept.keeps) {
    case "text":
      return sql`${sealFieldWith(keys, kept.field, z.string().parse(opened))}`;
    case "texts": {
      const items = textsSchema
        .parse(opened)
        .map((item) =>
          item === null ? null : sealFieldWith(keys, kept.field, item)
        );
      return sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(items)}::jsonb))`;
    }
    case "json":
      return sql`${sealedJsonText(keys, kept.field, JSON.stringify(opened))}::jsonb`;
    default:
      return sql`${sealedPartsText(keys, kept.field, kept.parts ?? [], JSON.stringify(opened))}::jsonb`;
  }
}

/** What the release before this one stored for these words: the words themselves, as SQL. */
function clearOf(_keys: FieldKeys, kept: KeptField, opened: JsonValue): SQL {
  switch (kept.keeps) {
    case "text":
      return sql`${z.string().parse(opened)}`;
    case "texts":
      return sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(textsSchema.parse(opened))}::jsonb))`;
    default:
      return sql`${JSON.stringify(opened)}::jsonb`;
  }
}

/** The one row read, by its key, only while its stored value is still what was read. */
function sameRow(kept: KeptField, row: StoredRow) {
  const values = keyValues(row);
  return sql.join(
    [
      ...kept.key.map(
        (column, index) =>
          sql`${columnSql(column)} = ${values[index] ?? ""}::${keyCast(column)}`
      ),
      sql`${digestOf(kept)} = ${row.digest}`,
    ],
    sql` AND `
  );
}

/** One row's stored value written, only if it is still what was read. Whether it was. */
async function writeStored<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  kept: KeptField,
  row: StoredRow,
  stored: SQL,
  derived: readonly (readonly [Column, string | null])[]
) {
  const sets = [
    sql`${columnSql(kept.column)} = ${stored}`,
    ...derived.map(([column, value]) => sql`${columnSql(column)} = ${value}`),
  ];
  const written = writtenRows.parse(
    await database.execute(
      sql`UPDATE ${identifier(getTableName(kept.table))} SET ${sql.join(sets, sql`, `)} WHERE ${sameRow(kept, row)} RETURNING 1 AS written`
    )
  ).rows;
  return written.length > 0;
}

/**
 * A value no key given opens, gone as its field says (`lost`): its row, or the value alone with
 * what else the row then says. Only if it is still what was read. Whether it went.
 */
async function dropStored<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, kept: KeptField, row: StoredRow) {
  const table = identifier(getTableName(kept.table));
  const sets = [
    sql`${columnSql(kept.column)} = NULL`,
    ...(kept.alsoSet === undefined ? [] : [kept.alsoSet]),
  ];
  const gone = writtenRows.parse(
    await database.execute(
      kept.lost === "row"
        ? sql`DELETE FROM ${table} WHERE ${sameRow(kept, row)} RETURNING 1 AS written`
        : sql`UPDATE ${table} SET ${sql.join(sets, sql`, `)} WHERE ${sameRow(kept, row)} RETURNING 1 AS written`
    )
  ).rows;
  return gone.length > 0;
}

/** What a pass looks for, and what it writes for a row's words. */
interface PassWay {
  /** The rows it changes: those not all under the current key, or those holding anything sealed. */
  readonly finds: (kept: KeptField, keyId: string) => SQL;
  /** What it writes for these words, as SQL. */
  readonly writes: (keys: FieldKeys, kept: KeptField, opened: JsonValue) => SQL;
  /** Whether it writes the columns worked out from the words (a reference's hash) with them. */
  readonly derives: boolean;
}

/** A pass's own counts, before they are named for what it did. */
interface PassCounts {
  readonly changed: number;
  /** Of those, the ones that held a sealed value before. */
  readonly fromSealed: number;
  readonly unreadable: number;
  readonly raced: number;
  readonly finished: boolean;
}

/** One field's pass, batch by batch, until every row has been looked at or the time is up. */
async function passOne<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  kept: KeptField,
  way: PassWay,
  input: {
    readonly keys: FieldKeys;
    readonly batch: number;
    readonly until: number;
    readonly now: () => number;
  }
): Promise<PassCounts> {
  const keyId = fieldKeyIdOf(input.keys.current);
  let changed = 0;
  let fromSealed = 0;
  let unreadable = 0;
  let raced = 0;
  let after: readonly string[] | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- A batch at a time, each row written on its own. */
  for (;;) {
    if (input.now() >= input.until) {
      return { changed, fromSealed, unreadable, raced, finished: false };
    }
    const rows = await batchAfter(
      database,
      kept,
      way.finds(kept, keyId),
      after,
      input.batch
    );
    for (const row of rows) {
      let opened: JsonValue;
      try {
        opened = openedOf(input.keys, kept, row.value);
      } catch (cause) {
        if (!(cause instanceof FieldUnopenedError)) throw cause;
        unreadable += 1;
        continue;
      }
      const written = await writeStored(
        database,
        kept,
        row,
        way.writes(input.keys, kept, opened),
        way.derives ? (kept.derived?.(opened) ?? []) : []
      );
      if (!written) {
        raced += 1;
        continue;
      }
      changed += 1;
      if (heldSealed(kept, row.value)) fromSealed += 1;
    }
    const last = rows.at(-1);
    if (!last || rows.length < input.batch) {
      return { changed, fromSealed, unreadable, raced, finished: true };
    }
    after = keyValues(last);
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/** Every field's pass, one field after another, so the database is asked one batch at a time. */
async function passAll<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  way: PassWay,
  input: {
    readonly keys: FieldKeys;
    readonly batch?: number | undefined;
    readonly until?: number | undefined;
    readonly now?: (() => number) | undefined;
  }
) {
  const passes: (PassCounts & { readonly field: SealedField })[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One field after another. */
  for (const kept of keptFields) {
    const counts = await passOne(database, kept, way, {
      keys: input.keys,
      batch: input.batch ?? 200,
      until: input.until ?? Number.POSITIVE_INFINITY,
      now: input.now ?? Date.now,
    });
    passes.push({ field: kept.field, ...counts });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return passes;
}

/**
 * Every sealed field brought under the current key, in batches, until the time given (or for as
 * long as it takes). Run by the scheduler every ten minutes (`agent/schedules/fields-at-rest.ts`)
 * and by `pnpm ctl vault reseal` after a rotation.
 */
export async function sealFieldsAtRest<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly keys: FieldKeys;
    /** Rows per batch. */
    readonly batch?: number | undefined;
    /** Epoch ms; no new batch starts after it. */
    readonly until?: number | undefined;
    readonly now?: (() => number) | undefined;
  }
): Promise<readonly FieldPass[]> {
  const passes = await passAll(
    database,
    { finds: notUnder, writes: storedOf, derives: true },
    input
  );
  return passes.map((pass) => ({
    field: pass.field,
    sealed: pass.changed - pass.fromSealed,
    resealed: pass.fromSealed,
    unreadable: pass.unreadable,
    raced: pass.raced,
    finished: pass.finished,
  }));
}

/**
 * Every sealed field written back in the clear, as the release before this one kept it: only for a
 * roll-back past this release, with this release's servers stopped first, since they would seal it
 * all again (DAR12). A value no key given opens stays as it was, and is counted.
 */
export async function openFieldsAtRest<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly keys: FieldKeys; readonly batch?: number | undefined }
) {
  const passes = await passAll(
    database,
    { finds: holdsSealed, writes: clearOf, derives: false },
    input
  );
  return passes.map((pass) => ({
    field: pass.field,
    opened: pass.changed,
    unreadable: pass.unreadable,
    raced: pass.raced,
  }));
}

/** What dropping what no key opens did, or would do, to one field. Counts, never a value. */
export interface FieldDrop {
  readonly field: SealedField;
  /** Values no key given opens: gone, with their row or alone (or, counted only, that would go). */
  readonly dropped: number;
  /** Changed by something else between its read and its drop: left as it now is. */
  readonly raced: number;
}

/**
 * Every value sealed at rest that no key given opens (DAR14), found field by field by opening each
 * value that holds anything sealed, in batches: under a key this deployment no longer has, or
 * changed since it was sealed. With `drop`, each goes as its field says (`lost`), its row or the
 * value alone, and only if it is still what was read; without, only counted. Only an operator's
 * `pnpm ctl vault drop-unopened` runs it, once no key can open them, since a key put back opens
 * them again; the scheduler's pass never drops anything (DAR5). Counts, never a value.
 */
export async function dropUnopenedFields<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly keys: FieldKeys;
    readonly drop: boolean;
    readonly batch?: number | undefined;
  }
): Promise<readonly FieldDrop[]> {
  const batch = input.batch ?? 200;
  const drops: FieldDrop[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One field, and one batch, after another. */
  for (const kept of keptFields) {
    let dropped = 0;
    let raced = 0;
    let after: readonly string[] | undefined;
    for (;;) {
      const rows = await batchAfter(
        database,
        kept,
        holdsSealed(kept),
        after,
        batch
      );
      for (const row of rows) {
        let opens = true;
        try {
          openedOf(input.keys, kept, row.value);
        } catch (cause) {
          if (!(cause instanceof FieldUnopenedError)) throw cause;
          opens = false;
        }
        if (opens) continue;
        if (!input.drop || (await dropStored(database, kept, row)))
          dropped += 1;
        else raced += 1;
      }
      const last = rows.at(-1);
      if (!last || rows.length < batch) break;
      after = keyValues(last);
    }
    drops.push({ field: kept.field, dropped, raced });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return drops;
}

/** Where one field's rows stand, counted in the database by their stored form alone. */
interface FieldStanding {
  readonly field: SealedField;
  /** Rows holding a value. */
  readonly rows: number;
  /** Of those, all under the current key. */
  readonly current: number;
  /** Of those, any part in the clear. */
  readonly clear: number;
}

const standingRows = z.object({
  rows: z.array(
    z.object({
      rows: z.coerce.number(),
      other: z.coerce.number(),
      clear: z.coerce.number(),
    })
  ),
});

/**
 * Each field's rows: how many, how many all under the current key, and how many hold anything in
 * the clear, by the stored form alone, opening nothing. For `pnpm ctl vault fields`.
 */
export async function fieldsStanding<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, keys: FieldKeys) {
  const keyId = fieldKeyIdOf(keys.current);
  const standing: FieldStanding[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One field after another. */
  for (const kept of keptFields) {
    const column = columnSql(kept.column);
    const [row] = standingRows.parse(
      await database.execute(
        sql`SELECT count(*) AS rows, count(*) FILTER (WHERE ${notUnder(kept, keyId)}) AS other, count(*) FILTER (WHERE ${inTheClear(kept)}) AS clear FROM ${identifier(getTableName(kept.table))} WHERE ${column} IS NOT NULL`
      )
    ).rows;
    standing.push({
      field: kept.field,
      rows: row?.rows ?? 0,
      current: (row?.rows ?? 0) - (row?.other ?? 0),
      clear: row?.clear ?? 0,
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return standing;
}
