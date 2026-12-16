/**
 * Versions and undo for the files made for a conversation (decision HX17). Every file a code job
 * changes reaches a person only by being handed back, and every hand-back is a made file: a row and
 * its bytes under the conversation's `made/` prefix. So a file's versions are the made files that
 * went to them under its name, oldest first, and "go back to this morning's version" is that made
 * file's exact bytes, brought into a machine again or handed back as they were. The first version
 * of a file of theirs is the file they sent, kept as it came (`agent/lib/media/originals.ts`).
 *
 * Nothing here is a second copy: forget and the end of a conversation take every version with the
 * made files and the kept originals (`agent/lib/rights/erasure.ts`), and each version goes when its
 * made file does: `madeFileDays` after it was made, or 7 days after its last use where a job used
 * it again (HX161). Across a person's channels they are one workspace's `out/` (HX163).
 */
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import { keptMadeFiles } from "@db/services/file-versions";
import {
  directConversationsOf,
  madeFilesOfConversations,
  personOfConversation,
} from "@db/services/workspace";

type MadeRow = Pick<
  Awaited<ReturnType<typeof keptMadeFiles>>[number],
  | "id"
  | "name"
  | "title"
  | "kind"
  | "format"
  | "mediaType"
  | "bytes"
  | "createdAt"
  | "expiresAt"
>;

export interface FileVersion {
  /** The made file's id: what a code job names it by. */
  readonly id: string;
  /** The name it went to them under, which every version of it shares. */
  readonly name: string;
  readonly title: string;
  /** Its place among the versions of its name, from 1, oldest first. */
  readonly version: number;
  /** How many versions its name has now. */
  readonly of: number;
  readonly kind: MadeRow["kind"];
  readonly format: string;
  readonly mediaType: string;
  readonly bytes: number;
  /** Epoch ms. */
  readonly madeAt: number;
  readonly keptUntil: number;
}

/** The name a file's versions share: the same name, whatever its case or spaces around it. */
function lineageOf(name: string) {
  return name.trim().toLowerCase();
}

/** Made files as versions of their names, numbered within each name. Pure. */
function asVersions(rows: readonly MadeRow[]): readonly FileVersion[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const lineage = lineageOf(row.name);
    counts.set(lineage, (counts.get(lineage) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const lineage = lineageOf(row.name);
    const version = (seen.get(lineage) ?? 0) + 1;
    seen.set(lineage, version);
    return {
      id: row.id,
      name: row.name,
      title: row.title,
      version,
      of: counts.get(lineage) ?? version,
      kind: row.kind,
      format: row.format,
      mediaType: row.mediaType,
      bytes: row.bytes,
      madeAt: row.createdAt.getTime(),
      keptUntil: row.expiresAt.getTime(),
    };
  });
}

/**
 * Whether a made file is one made for them, and not a copy of what another person sent them
 * (`made_files.received_from_user_id`, A3). A received file is someone else's words: it is never
 * mounted in a code machine as theirs, restored, or handed back as a version of theirs, so its
 * hidden instructions are never read as their own work. A row whose reader does not say is read
 * as theirs only while the column is not there to say.
 */
function madeForThem(
  row: Pick<MadeRow, "id"> & {
    readonly receivedFromUserId?: string | null | undefined;
  }
) {
  return (row.receivedFromUserId ?? null) === null;
}

/**
 * The made files a job in this conversation may reach: its person's, across every direct
 * conversation of theirs (HX163), or a group's conversation's own alone. Never a received copy.
 */
async function reachableRows(
  conversationId: string,
  now: Date
): Promise<readonly (MadeRow & { readonly blobKey: string })[]> {
  const person = await personOfConversation(db, conversationId);
  if (!person || person.inGroup) {
    return (await keptMadeFiles(db, conversationId, now)).filter(madeForThem);
  }
  const conversations = await directConversationsOf(db, person);
  return (
    await madeFilesOfConversations(db, {
      userId: person.userId,
      conversationIds: conversations.map(({ id }) => id),
      now,
    })
  ).filter(madeForThem);
}

/** Every version still kept for a conversation's person, oldest first. */
export async function versionsOf(conversationId: string, now = new Date()) {
  return asVersions(await reachableRows(conversationId, now));
}

/**
 * Every version still kept for a person across their direct conversations, oldest first (HX163):
 * one workspace, so "budget.xlsx" made on Telegram and changed on iMessage is one file's versions.
 * Each carries the made file's own row facts the workspace needs to find its bytes.
 */
export async function versionsAcross(
  input: {
    readonly userId: string;
    readonly conversationIds: readonly string[];
  },
  now = new Date()
) {
  const rows = (await madeFilesOfConversations(db, { ...input, now })).filter(
    madeForThem
  );
  const versions = asVersions(rows);
  return versions.map((version, index) => {
    const row = rows[index];
    return {
      version,
      conversationId: row?.conversationId ?? "",
      blobKey: row?.blobKey ?? "",
      taskId: row?.taskId ?? undefined,
    };
  });
}

/**
 * One version's exact bytes, only from the made files this conversation's person may reach, and
 * only when they are all there: a store that lost part of one says so instead of handing over less.
 */
export async function readVersion(
  conversationId: string,
  id: string,
  store: Pick<BlobPort, "get">,
  ctl: Ctl,
  now = new Date()
): Promise<
  { readonly version: FileVersion; readonly bytes: Uint8Array } | undefined
> {
  const rows = await reachableRows(conversationId, now);
  const row = rows.find((candidate) => candidate.id === id);
  if (!row) return undefined;
  const bytes = await store.get(row.blobKey, ctl);
  if (bytes === undefined || bytes.byteLength !== row.bytes) return undefined;
  const version = asVersions(rows).find((candidate) => candidate.id === id);
  return version === undefined ? undefined : { version, bytes };
}

/** How a version reads in a list for the code agent: its name, its number, when, how big. */
export function versionLine(
  version: Pick<FileVersion, "name" | "version" | "of" | "madeAt">,
  now = Date.now()
) {
  const minutes = Math.max(0, Math.round((now - version.madeAt) / 60_000));
  const when =
    minutes < 60
      ? `${String(minutes)} min ago`
      : minutes < 48 * 60
        ? `${String(Math.round(minutes / 60))} h ago`
        : `${String(Math.round(minutes / 1440))} days ago`;
  return `${version.name}, version ${String(version.version)} of ${String(version.of)}, made ${when}`;
}

/** What they said of the version they want back, as a model reads it from their words (F94). */
export interface VersionWords {
  /** The file's name as they would say it: "the budget", "budget.xlsx". */
  readonly file: string;
  /** Its number, from 1, oldest first. */
  readonly version?: number | undefined;
  /** How many back from the newest: 1 is the one before it ("undo that"). */
  readonly back?: number | undefined;
  /** Epoch ms: the newest version made before then ("this morning's" is before noon). */
  readonly before?: number | undefined;
}

/** A file's name without its extension, so "budget" names "budget.xlsx". */
function stem(name: string) {
  return name.replace(/\.[a-z0-9]{1,8}$/u, "");
}

/**
 * The one version their words name, or what to ask (F94, R18): the file by its name exactly, else
 * the one name that holds their words; then the version by its number, by how many back, or the
 * newest made before a time. Two names that both hold their words, or none, is a question, never a
 * guess. Pure.
 */
export function pickVersion(
  versions: readonly FileVersion[],
  words: VersionWords
):
  | { readonly outcome: "picked"; readonly version: FileVersion }
  | { readonly outcome: "which_file"; readonly names: readonly string[] }
  | { readonly outcome: "which_version"; readonly of: readonly FileVersion[] }
  | { readonly outcome: "no_file" } {
  const wanted = lineageOf(words.file);
  const names = [...new Set(versions.map((each) => lineageOf(each.name)))];
  const exact = names.find((name) => name === wanted);
  const holding =
    exact === undefined
      ? names.filter(
          (name) =>
            stem(name) === stem(wanted) ||
            name.includes(stem(wanted)) ||
            stem(wanted).includes(stem(name))
        )
      : [exact];
  if (holding.length === 0) return { outcome: "no_file" };
  if (holding.length > 1) {
    return {
      outcome: "which_file",
      names: holding.map(
        (name) =>
          versions.findLast((each) => lineageOf(each.name) === name)?.name ??
          name
      ),
    };
  }
  const of = versions.filter((each) => lineageOf(each.name) === holding[0]);
  const newest = of.at(-1);
  const { back } = words;
  const chosen =
    words.version !== undefined
      ? of.find((each) => each.version === words.version)
      : back !== undefined && newest !== undefined
        ? of.find((each) => each.version === newest.version - back)
        : words.before !== undefined
          ? of.findLast((each) => each.madeAt < (words.before ?? 0))
          : undefined;
  return chosen === undefined
    ? { outcome: "which_version", of }
    : { outcome: "picked", version: chosen };
}
