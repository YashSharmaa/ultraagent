/**
 * The list of deletions that outlives a restore (decisions RBA1 to RBA6). A backup holds the
 * database as it was, so a list kept in that database forgets everyone deleted after the copy
 * was taken, and they would come back for good. This list is written when a deletion happens,
 * to the deployment's write-once store outside the database, one entry per deletion, each
 * signed by the ledger's key and chained to the one before it, so a cut or a changed entry
 * shows. A copy of it, closed by a signed seal, travels apart from the database's dump.
 *
 * An entry holds random ids, keyed hashes, a market, a channel and two times. Never a number, a
 * name or a word of what anyone said. It is kept as long as the longest restore window, and a
 * little more for a restore that is under way, because past that no backup can bring anyone
 * back: a keyed hash with a short life, as the founders decided for lists like this one.
 */
import { z } from "zod";
import { formats } from "../ports/formats";

/** The longest a host keeps a backup: the published schedule's "7 days and 30 at most". */
export const backupWindowDaysAtMost = 30;
/** Time for a restore of the oldest copy to finish and be replayed. */
const restoreUnderwayDays = 2;
/** How long an entry is kept, from the moment the data went. */
export const erasureListKeptDays = backupWindowDaysAtMost + restoreUnderwayDays;

const dayMs = 24 * 60 * 60 * 1000;
const hex64 = z.string().regex(/^[0-9a-f]{64}$/u);
/** A subject hash: a keyed digest, cut to 32 hex characters (`shared/identity/subject-hash.ts`). */
const keyedHash = z.string().regex(/^[0-9a-f]{32,64}$/u);
/** Random ids and codes only: no spaces and no plus sign, so no name or number with its code fits. */
const randomId = z.string().regex(/^[A-Za-z0-9_:-]{1,100}$/u);
const code = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/u);

const erasureEntrySchema = z.strictObject({
  version: z.literal(1),
  cell: code,
  seq: z.number().int().nonnegative(),
  /** When the data went. */
  at: formats.isoDatetime(),
  /** The hash of the entry before this one, or the cell's genesis for the first. */
  prevHash: hex64,
  /** When the entry before this one was written, so a front cut by the schedule can be told from one that is not. */
  prevAt: formats.isoDatetime().nullable(),
  keepUntil: formats.isoDatetime(),
  requestId: formats.uuid(),
  receiptId: formats.uuid(),
  /** The account's random id, which is what finds it in a restored database. */
  userId: randomId,
  workspaceId: randomId,
  market: code,
  channel: code,
  /** The keyed hashes the deletion took rows by. Keyed, so nothing here reverses to a number. */
  subjectHashes: z.array(keyedHash).max(64),
  keyId: randomId,
});
export type ErasureEntry = z.infer<typeof erasureEntrySchema>;

const sealSchema = z.strictObject({
  version: z.literal(1),
  cell: code,
  count: z.number().int().nonnegative(),
  firstSeq: z.number().int().nonnegative().nullable(),
  lastSeq: z.number().int().nonnegative().nullable(),
  /** The hash of the last entry, or the genesis when there is none. */
  headHash: hex64,
  at: formats.isoDatetime(),
  keyId: randomId,
});
type ErasureListSeal = z.infer<typeof sealSchema>;

const signatureText = z.string().min(1).max(200);
const signedEntrySchema = z.strictObject({
  body: erasureEntrySchema,
  signature: signatureText,
});
const signedSealSchema = z.strictObject({
  seal: sealSchema,
  signature: signatureText,
});
/** Any line that says it is a seal, well formed or not, so a broken one is not read as an entry. */
const sealLineSchema = z.looseObject({ seal: z.json() });

type Digest = (text: string) => string;
type Verify = (text: string, signature: string, keyId: string) => boolean;

/** What a signature covers. Its own prefix, so it is never taken for a receipt or a checkpoint. */
export function erasureEntryText(entry: ErasureEntry) {
  return `erasure-list-v1\n${JSON.stringify(erasureEntrySchema.parse(entry))}`;
}

export function erasureSealText(seal: ErasureListSeal) {
  return `erasure-list-seal-v1\n${JSON.stringify(sealSchema.parse(seal))}`;
}

export function erasureListGenesis(cell: string, digest: Digest) {
  return digest(`erasure-list-genesis\n${cell}`);
}

/** Where one entry is kept. It sorts by sequence, so a listing reads in order. */
export function erasureEntryKey(cell: string, seq: number) {
  return `erasures/${cell}/${String(seq).padStart(12, "0")}.json`;
}

export function erasureListPrefix(cell: string) {
  return `erasures/${cell}`;
}

/** Exactly what is stored for one entry, and one line of a shipped copy. */
export function erasureEntryDocument(entry: ErasureEntry, signature: string) {
  return JSON.stringify({ body: entry, signature });
}

export function erasureSealDocument(seal: ErasureListSeal, signature: string) {
  return JSON.stringify({ seal, signature });
}

export function erasureEntryKeptUntil(at: number) {
  return new Date(at + erasureListKeptDays * dayMs).toISOString();
}

/** One line, parsed at its boundary into the shape it has to have, or nothing. */
function parsedLine<T>(text: string | undefined, schema: z.ZodType<T>) {
  if (text === undefined) return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A shipped copy: one entry per line and a seal last. A file that ends on anything but a seal
 * was cut, and says so, rather than reading as a shorter list.
 */
export function splitErasureListFile(text: string) {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const last = lines.at(-1);
  const isSeal = parsedLine(last, sealLineSchema) !== undefined;
  return {
    entries: (isSeal ? lines.slice(0, -1) : lines).map((line) => ({
      text: line,
    })),
    seal: isSeal ? last : undefined,
  };
}

export interface ErasureListReading {
  readonly entries: readonly ErasureEntry[];
  /** Each says what is wrong, by entry, with nothing about anyone in it. */
  readonly problems: readonly string[];
  /** A shipped copy's: when its seal was made, once the seal holds. Nobody deleted later is on it. */
  readonly sealedAt?: string | undefined;
}

/**
 * Every check the list can make of itself: each entry parses and is signed, is this cell's, sits
 * at its own key, follows the one before without a gap and names its hash. The front may be gone
 * only where the schedule took it. With a seal (a shipped copy), the end has to be where the seal
 * says, so a copy cut short fails rather than reading as a shorter list.
 */
export function checkErasureList(input: {
  readonly cell: string;
  readonly documents: readonly {
    readonly key?: string | undefined;
    readonly text: string;
  }[];
  /** "required" for a shipped copy. Absent for the store, whose keys are written once. */
  readonly seal?: { readonly text: string | undefined } | undefined;
  readonly digest: Digest;
  readonly verify: Verify;
  readonly now: number;
}): ErasureListReading {
  const { cell, digest, verify, now } = input;
  const problems: string[] = [];
  const entries: ErasureEntry[] = [];
  let sealedAt: string | undefined;
  let previous:
    | { readonly entry: ErasureEntry; readonly hash: string }
    | undefined;
  for (const [index, document] of input.documents.entries()) {
    const where = document.key ?? `line ${String(index + 1)}`;
    const signed = parsedLine(document.text, signedEntrySchema);
    if (!signed) {
      problems.push(`${where}: not an entry this list writes`);
      continue;
    }
    const entry = signed.body;
    const text = erasureEntryText(entry);
    if (!verify(text, signed.signature, entry.keyId)) {
      problems.push(`${where}: its signature does not hold`);
      continue;
    }
    if (entry.cell !== cell) {
      problems.push(`${where}: written for another cell`);
      continue;
    }
    if (
      document.key !== undefined &&
      document.key !== erasureEntryKey(cell, entry.seq)
    ) {
      problems.push(`${where}: kept under another entry's key`);
      continue;
    }
    if (previous === undefined) {
      if (entry.seq === 0) {
        if (entry.prevHash !== erasureListGenesis(cell, digest)) {
          problems.push(`${where}: the first entry does not start the list`);
        }
      } else if (
        entry.prevAt === null ||
        Date.parse(entry.prevAt) + erasureListKeptDays * dayMs > now
      ) {
        problems.push(
          `${where}: entries before ${String(entry.seq)} are missing, and the schedule has not taken them yet`
        );
      }
    } else if (entry.seq !== previous.entry.seq + 1) {
      problems.push(
        `${where}: entries ${String(previous.entry.seq + 1)} to ${String(entry.seq - 1)} are missing`
      );
    } else if (
      entry.prevHash !== previous.hash ||
      entry.prevAt !== previous.entry.at
    ) {
      problems.push(`${where}: does not follow the entry before it`);
    }
    entries.push(entry);
    previous = { entry, hash: digest(text) };
  }
  if (input.seal) {
    const sealed = parsedLine(input.seal.text, signedSealSchema);
    if (!sealed) {
      problems.push("the copy has no seal at its end, so it was cut short");
    } else if (
      !verify(erasureSealText(sealed.seal), sealed.signature, sealed.seal.keyId)
    ) {
      problems.push("the seal's signature does not hold");
    } else {
      const head = previous?.hash ?? erasureListGenesis(cell, digest);
      if (
        sealed.seal.cell !== cell ||
        sealed.seal.count !== input.documents.length ||
        sealed.seal.firstSeq !== (entries[0]?.seq ?? null) ||
        sealed.seal.lastSeq !== (previous?.entry.seq ?? null) ||
        sealed.seal.headHash !== head
      ) {
        problems.push(
          `the seal says ${String(sealed.seal.count)} entries ending at ${String(sealed.seal.lastSeq)}, and the copy does not match it`
        );
      } else {
        sealedAt = sealed.seal.at;
      }
    }
  }
  return { entries, problems, sealedAt };
}

/** The seal a shipped copy ends with, over exactly the entries it holds. */
export function erasureListSeal(input: {
  readonly cell: string;
  readonly entries: readonly ErasureEntry[];
  readonly digest: Digest;
  readonly at: number;
  readonly keyId: string;
}): ErasureListSeal {
  const last = input.entries.at(-1);
  return {
    version: 1,
    cell: input.cell,
    count: input.entries.length,
    firstSeq: input.entries[0]?.seq ?? null,
    lastSeq: last?.seq ?? null,
    headHash: last
      ? input.digest(erasureEntryText(last))
      : erasureListGenesis(input.cell, input.digest),
    at: new Date(input.at).toISOString(),
    keyId: input.keyId,
  };
}
