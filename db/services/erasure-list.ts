/**
 * The list of deletions kept outside the database (`core/rights/erasure-list.ts`, decisions
 * RBA1 to RBA6): written to the deployment's write-once store when a deletion happens, read
 * back and checked before a replay, and shipped as a sealed copy apart from the dump. The store
 * refuses a key written twice, which is what keeps two writers from forking the chain: the one
 * that loses reads the list again and takes the next number.
 */
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { AnchorPort } from "@core/ports/anchor";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import {
  checkErasureList,
  erasureEntryDocument,
  erasureEntryKey,
  erasureEntryKeptUntil,
  erasureEntryText,
  erasureListGenesis,
  erasureListKeptDays,
  erasureListPrefix,
  erasureListSeal,
  erasureSealDocument,
  erasureSealText,
  splitErasureListFile,
} from "@core/rights/erasure-list";
import type {
  ErasureEntry,
  ErasureListReading,
} from "@core/rights/erasure-list";
import { erasureReceipts, rightsRequests } from "../schema/rights";
import { waitlistEntries } from "../schema/waitlist";
import {
  checkpointSignatureValid,
  sha256Hex,
  signCheckpoint,
} from "./audit/keys";
import type { AuditKeyring } from "./audit/keys";
import type { AuditDatabase } from "./audit/ledger";

const dayMs = 24 * 60 * 60 * 1000;
/** Two writers racing for one number: the loser reads again. Past this, something is wrong. */
const appendTries = 5;

/** One deletion, as the list records it. */
type ErasureListed = Pick<
  ErasureEntry,
  | "requestId"
  | "receiptId"
  | "userId"
  | "workspaceId"
  | "market"
  | "channel"
  | "subjectHashes"
> & { readonly at: number };

function verifierOf(keyring: AuditKeyring | undefined) {
  return (text: string, signature: string, keyId: string) =>
    keyring?.keyId === keyId &&
    checkpointSignatureValid(keyring, text, signature);
}

/** The store's own copy, in key order, checked. */
export async function readErasureList(input: {
  readonly anchor: AnchorPort;
  readonly keyring: AuditKeyring | undefined;
  readonly cell: string;
  readonly now: number;
  readonly ctl: Ctl;
}): Promise<ErasureListReading & { readonly texts: readonly string[] }> {
  const { anchor, cell, ctl } = input;
  const keys = await anchor.list(erasureListPrefix(cell), ctl);
  const documents: { key: string; text: string }[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- In key order, and a short list: 32 days of deletions. */
  for (const key of keys) {
    const bytes = await anchor.get(key, ctl);
    documents.push({
      key,
      text: bytes === undefined ? "" : Buffer.from(bytes).toString("utf8"),
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return {
    ...checkErasureList({
      cell,
      documents,
      digest: sha256Hex,
      verify: verifierOf(input.keyring),
      now: input.now,
    }),
    texts: documents.map(({ text }) => text),
  };
}

/** A shipped copy, checked, its seal included. */
export function readErasureListFile(input: {
  readonly text: string;
  readonly keyring: AuditKeyring | undefined;
  readonly cell: string;
  readonly now: number;
}): ErasureListReading {
  const { entries, seal } = splitErasureListFile(input.text);
  return checkErasureList({
    cell: input.cell,
    documents: entries,
    seal: { text: seal },
    digest: sha256Hex,
    verify: verifierOf(input.keyring),
    now: input.now,
  });
}

/**
 * The copy that ships apart from the dump: the store's entries as they are stored, which only a
 * list that passed its checks may give, and a seal over exactly them.
 */
export function erasureListFileText(input: {
  readonly reading: ErasureListReading & { readonly texts: readonly string[] };
  readonly keyring: AuditKeyring;
  readonly cell: string;
  readonly now: number;
}) {
  const { keyring, reading } = input;
  if (!keyring.keyId || !keyring.signingKey) {
    throw new Error("No signing key is available here.");
  }
  if (reading.problems.length > 0) {
    throw new Error("A list that fails its own checks is not shipped.");
  }
  const seal = erasureListSeal({
    cell: input.cell,
    entries: reading.entries,
    digest: sha256Hex,
    at: input.now,
    keyId: keyring.keyId,
  });
  return `${[
    ...reading.texts,
    erasureSealDocument(seal, signCheckpoint(keyring, erasureSealText(seal))),
  ].join("\n")}\n`;
}

/**
 * Puts one deletion on the list, once: a request already on it is left alone, so a deletion
 * that is started over writes nothing twice. A list that fails its own checks is not added to,
 * since an entry chained to a broken list proves nothing, and the caller hears why.
 */
export async function appendErasureEntry(input: {
  readonly anchor: AnchorPort;
  readonly keyring: AuditKeyring;
  readonly cell: string;
  readonly listed: ErasureListed;
  readonly now: number;
  readonly ctl: Ctl;
}): Promise<"written" | "already_listed"> {
  const { anchor, keyring, cell, listed, ctl } = input;
  const keyId = keyring.keyId;
  if (!keyId || !keyring.signingKey) {
    throw new Error("No signing key is available here.");
  }
  /* oxlint-disable eslint/no-await-in-loop -- Each try reads what the last one lost to. */
  for (let attempt = 0; attempt < appendTries; attempt += 1) {
    const reading = await readErasureList({
      anchor,
      keyring,
      cell,
      now: input.now,
      ctl,
    });
    if (reading.problems.length > 0) {
      throw new Error(
        `The list of deletions fails its own checks: ${reading.problems[0] ?? ""}`
      );
    }
    if (reading.entries.some((entry) => entry.requestId === listed.requestId)) {
      return "already_listed";
    }
    const last = reading.entries.at(-1);
    const entry: ErasureEntry = {
      version: 1,
      cell,
      seq: last ? last.seq + 1 : 0,
      at: new Date(listed.at).toISOString(),
      prevHash: last
        ? sha256Hex(erasureEntryText(last))
        : erasureListGenesis(cell, sha256Hex),
      prevAt: last?.at ?? null,
      keepUntil: erasureEntryKeptUntil(listed.at),
      requestId: listed.requestId,
      receiptId: listed.receiptId,
      userId: listed.userId,
      workspaceId: listed.workspaceId,
      market: listed.market,
      channel: listed.channel,
      subjectHashes: [...new Set(listed.subjectHashes)].toSorted(),
      keyId,
    };
    const text = erasureEntryText(entry);
    try {
      await anchor.put(
        erasureEntryKey(cell, entry.seq),
        new TextEncoder().encode(
          erasureEntryDocument(entry, signCheckpoint(keyring, text))
        ),
        { retainUntil: entry.keepUntil },
        ctl
      );
      return "written";
    } catch (cause) {
      if (cause instanceof PortError && cause.code === "anchor.already_there") {
        continue;
      }
      throw cause;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  throw new Error("Another writer kept taking the next number on the list.");
}

/**
 * Every deletion this database knows has gone through: its rows are gone and its receipt is
 * signed, whether or not the person has been told yet. What the list is checked against, and
 * what `rights erasure-list ship` puts on it when a write at the time did not get through.
 */
export async function listErasuresDone<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, input: { readonly since: number }) {
  const completedAt = sql<string>`${erasureReceipts.body}->>'completedAt'`;
  const rows = await database
    .select({
      requestId: rightsRequests.id,
      receiptId: rightsRequests.receiptId,
      userId: rightsRequests.userId,
      workspaceId: rightsRequests.workspaceId,
      market: rightsRequests.market,
      channel: rightsRequests.channel,
      subjectHash: rightsRequests.subjectHash,
      completedAt,
    })
    .from(rightsRequests)
    .innerJoin(
      erasureReceipts,
      eq(erasureReceipts.id, rightsRequests.receiptId)
    )
    .where(
      and(
        eq(rightsRequests.kind, "erase"),
        inArray(rightsRequests.status, ["receipt_owed", "closed"]),
        isNotNull(rightsRequests.userId),
        isNotNull(rightsRequests.workspaceId)
      )
    );
  return rows.flatMap((row) => {
    const at = Date.parse(row.completedAt);
    if (
      !row.receiptId ||
      !row.userId ||
      !row.workspaceId ||
      !Number.isFinite(at) ||
      at < input.since
    ) {
      return [];
    }
    const listed: ErasureListed = {
      requestId: row.requestId,
      receiptId: row.receiptId,
      userId: row.userId,
      workspaceId: row.workspaceId,
      market: row.market,
      channel: row.channel,
      subjectHashes: row.subjectHash ? [row.subjectHash] : [],
      at,
    };
    return [listed];
  });
}

/** From when the list still has to hold a deletion. Anything older the schedule has taken. */
export function erasureListStart(now: number) {
  return now - erasureListKeptDays * dayMs;
}

/**
 * Whether a restored copy still holds a number someone left on the waitlist, by the keyed hashes a
 * deletion took. Someone who joined it before the backup and started chatting after it has no
 * account in that copy, and their sealed number is back all the same (decision RBV2).
 */
export async function waitlistHeldFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, subjectHashes: readonly string[]) {
  if (subjectHashes.length === 0) return false;
  const rows = await database
    .select({ numberHash: waitlistEntries.numberHash })
    .from(waitlistEntries)
    .where(inArray(waitlistEntries.numberHash, [...subjectHashes]))
    .limit(1);
  return rows.length > 0;
}
