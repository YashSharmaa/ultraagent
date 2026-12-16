/**
 * Their files exactly as they sent them, kept beside their conversation for code (decision HX14).
 * The framework's own copy of an attachment lives under a session and goes when that session ends,
 * and it is what a model could read: a photo shrunk to 2,560 px, a PDF's words, a voice note's
 * transcript. A code job runs in a session of its own, often after the conversation's has ended,
 * and needs the file itself. So intake keeps each one here, under the conversation, for
 * `originalLimits.keepDays`, and a code job reads it back by the name it was kept under.
 *
 * Every key is a keyed hash of the conversation and a folder of ours, so nothing in a bucket
 * listing names a person or a file. A file is read back only when its bytes still hash to what was
 * kept, so what reaches a machine is what they sent, byte for byte. Its sender's name is never kept.
 */
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { pendingFromMedia } from "@core/control-plane/registry/pending";
import type { PendingNote } from "@core/control-plane/registry/pending";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import type { HeldOriginal } from "@core/media/inbound";
import {
  keptForCodeNote,
  originalKinds,
  originalLimits,
  originalName,
} from "@core/media/originals";
import type { OriginalFormat } from "@core/media/originals";
import { readOrHold } from "@core/safety/read-or-hold";
import { subjectHash } from "@shared/identity/subject-hash";
import { logFailure } from "../messaging/trace";
import { whatTheyKeep } from "../rights/keeping";

const dayMs = 86_400_000;

type Store = Pick<BlobPort, "put" | "get" | "list" | "delete" | "deletePrefix">;

/** Everything kept for one conversation, for a deletion that has to find it (`erasure.ts`). */
export function originalsPrefixOf(conversationId: string) {
  return `originals/${subjectHash("originals", conversationId)}`;
}

const manifestSchema = z.object({
  v: z.literal(1),
  /** Ours, as `originalName` writes it. */
  name: z.string().min(1).max(80),
  kind: z.enum(originalKinds),
  mediaType: z.string().min(1).max(120),
  extension: z.string().regex(/^[a-z0-9]{1,8}$/u),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  bytes: z.number().int().nonnegative(),
  /** 0 for one object; otherwise how many parts, in order (an upload link's file). */
  parts: z.number().int().nonnegative(),
  /** The chat, or our own upload link (decision HX19). */
  source: z.enum(["chat", "link"]),
  /** Epoch ms. */
  keptAt: z.number().int().nonnegative(),
  /**
   * Our ids of the messages that carried files in the turn it came in, one of them its own (SF7): a
   * code job never picks a file once any of them is gone, since a forget took its message (and the
   * file with it, SF6). A link's upload, and a file kept before these were written, has none.
   */
  messageIds: z
    .array(z.string().regex(/^\d{1,20}$/u))
    .min(1)
    .max(100)
    .optional(),
});
type OriginalManifest = z.infer<typeof manifestSchema>;

/** A kept file, found: where it is and what it is. */
export interface KeptOriginal extends OriginalManifest {
  readonly folder: string;
}

function sha256Hex(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

const manifestKey = (folder: string) => `${folder}/m`;
const bytesKey = (folder: string) => `${folder}/b`;
export const partKey = (folder: string, index: number) =>
  `${folder}/p${String(index).padStart(5, "0")}`;

/** A folder for bytes that came through the chat: their hash, so the same file lands once. */
function chatFolder(conversationId: string, sha256: string) {
  return `${originalsPrefixOf(conversationId)}/f${sha256.slice(0, 16)}`;
}

/** A folder for a link's upload, before anyone knows its hash. */
export function uploadFolder(conversationId: string) {
  return `${originalsPrefixOf(conversationId)}/u${randomBytes(12).toString("hex")}`;
}

async function writeManifest(
  store: Pick<BlobPort, "put">,
  folder: string,
  manifest: OriginalManifest,
  ctl: Ctl
) {
  await store.put(
    manifestKey(folder),
    new TextEncoder().encode(JSON.stringify(manifest)),
    { mediaType: "application/json" },
    ctl
  );
}

/**
 * Whether this market keeps their files for code: `codeExecution` on, which at launch is only the
 * founders' at `internal` (FD1). Unknown means no, as everywhere.
 */
export async function keepsOriginalsHere(
  stack: {
    readonly authorize: (
      action: { readonly features: readonly string[] },
      ctl: Ctl
    ) => Promise<{ readonly outcome: string }>;
  },
  ctl: Ctl
) {
  const decision = await stack
    .authorize({ features: ["codeExecution"] }, ctl)
    .catch(() => undefined);
  return decision?.outcome === "allow";
}

/**
 * What a turn kept, and the line its context gets about them, as the media pipeline's pending note
 * (registry batch 5, decision PRG163).
 */
export interface KeptOriginals {
  readonly kept: readonly KeptOriginal[];
  readonly note: PendingNote | undefined;
}

/** The line about what was kept, as a turn's pending note, made from the words the pipeline wrote. */
function pendingOf(words: string | undefined) {
  return words === undefined ? undefined : pendingFromMedia(words);
}

/** The messages a file came in, where they fit the manifest; otherwise none, and none is claimed. */
function originOf(messageIds: readonly string[] | undefined) {
  const ids = [...new Set(messageIds ?? [])];
  const fits = manifestSchema.shape.messageIds.safeParse(ids);
  return ids.length > 0 && fits.success && fits.data !== undefined
    ? { messageIds: fits.data }
    : {};
}

/**
 * Keeps each held file under the conversation: its bytes first, then the manifest that says they
 * landed, so a manifest always has its bytes. A store that is down costs that one file, which the
 * note then does not name, and never the turn. Their days are kept by the workspace's reaper, which
 * leaves alone what a legal hold keeps (`agent/lib/compute/reaper.ts`).
 */
export async function keepTheirOriginals(
  held: readonly HeldOriginal[],
  turn: {
    readonly conversationId: string;
    /** Our ids of the turn's messages that carried files (SF7). */
    readonly messageIds?: readonly string[] | undefined;
  },
  store: Store,
  ctl: Ctl,
  now = Date.now()
): Promise<KeptOriginals> {
  if (held.length === 0) return { kept: [], note: undefined };
  // Their choices hold here, whoever keeps: nothing in incognito, and no recording once they said
  // not to keep their voice notes (decisions RR13, RR14). A video's sound is a recording of them
  // too, and it cannot be kept without it, so none is kept either (F33, SFC1). Unknown keeps nothing.
  const keeping = await whatTheyKeep(turn.conversationId);
  const mayKeep = (format: OriginalFormat) =>
    keeping.anything && (keeping.recordings || !isRecording(format.kind));
  if (!held.some(({ format }) => mayKeep(format))) {
    return { kept: [], note: undefined };
  }
  const outcomes = await Promise.all(
    held.map(async ({ bytes, format }) => {
      if (!mayKeep(format)) return undefined;
      const sha256 = sha256Hex(bytes);
      const folder = chatFolder(turn.conversationId, sha256);
      const manifest: OriginalManifest = {
        v: 1,
        name: originalName(format, sha256),
        kind: format.kind,
        mediaType: format.mediaType,
        extension: format.extension,
        sha256,
        bytes: bytes.byteLength,
        parts: 0,
        source: "chat",
        keptAt: now,
        ...originOf(turn.messageIds),
      };
      try {
        await store.put(
          bytesKey(folder),
          bytes,
          { mediaType: format.mediaType },
          ctl
        );
        await writeManifest(store, folder, manifest, ctl);
        return { ...manifest, folder };
      } catch (cause) {
        logFailure("original keep", cause);
        return undefined;
      }
    })
  );
  const kept = outcomes.flatMap((outcome) => (outcome ? [outcome] : []));
  return { kept, note: pendingOf(keptForCodeNote(kept)) };
}

/**
 * Writes the manifest for an upload link's parts, once every part is in: their hash, read back
 * from the store in order, and only then a name. Undefined when a part is missing or the parts do
 * not add up to what the page said it sent.
 */
export async function sealUpload(
  input: {
    readonly folder: string;
    readonly parts: number;
    readonly bytes: number;
    readonly formatOf: (head: Uint8Array) => OriginalFormat;
  },
  store: Store,
  ctl: Ctl,
  now = Date.now()
): Promise<KeptOriginal | undefined> {
  const hash = createHash("sha256");
  let total = 0;
  let head: Uint8Array | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- The parts hash in their order, one at a time. */
  for (let index = 0; index < input.parts; index += 1) {
    const part = await store.get(partKey(input.folder, index), ctl);
    if (part === undefined) return undefined;
    head ??= part.subarray(0, 4096);
    hash.update(part);
    total += part.byteLength;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  if (head === undefined || total !== input.bytes) return undefined;
  const sha256 = hash.digest("hex");
  const format = input.formatOf(head);
  const manifest: OriginalManifest = {
    v: 1,
    name: originalName(format, sha256),
    kind: format.kind,
    mediaType: format.mediaType,
    extension: format.extension,
    sha256,
    bytes: total,
    parts: input.parts,
    source: "link",
    keptAt: now,
  };
  await writeManifest(store, input.folder, manifest, ctl);
  return { ...manifest, folder: input.folder };
}

function folderOfKey(key: string) {
  return key.slice(0, key.lastIndexOf("/"));
}

async function readManifest(
  store: Pick<BlobPort, "get">,
  key: string,
  ctl: Ctl
) {
  const bytes = await store.get(key, ctl);
  if (bytes === undefined) return undefined;
  try {
    const parsed = manifestSchema.safeParse(
      JSON.parse(new TextDecoder().decode(bytes))
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A manifest that decides what a forget takes (SAF8): undefined only where no object is there, and
 * a throw where one is there and cannot be read or no longer parses, so the caller holds the file
 * rather than reading it as undated.
 */
async function manifestOrThrow(
  store: Pick<BlobPort, "get">,
  key: string,
  ctl: Ctl
) {
  const bytes = await store.get(key, ctl);
  if (bytes === undefined) return undefined;
  return manifestSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
}

/**
 * Everything still kept for a conversation, newest first. Whatever is past its days is left out
 * here, and deleted by the reaper, so a store it has not reached yet never hands out an old file.
 */
export async function listOriginals(
  conversationId: string,
  store: Store,
  ctl: Ctl,
  now = Date.now()
): Promise<readonly KeptOriginal[]> {
  const entries = await store.list(originalsPrefixOf(conversationId), ctl);
  const manifests = entries.filter((entry) => entry.key.endsWith("/m"));
  const read = await Promise.all(
    manifests.map(async (entry) => {
      const manifest = await readManifest(store, entry.key, ctl);
      return manifest === undefined
        ? undefined
        : Object.assign({}, manifest, { folder: folderOfKey(entry.key) });
    })
  );
  const cutoff = now - originalLimits.keepDays * dayMs;
  return read
    .flatMap((found) => (found && found.keptAt > cutoff ? [found] : []))
    .toSorted((left, right) => right.keptAt - left.keptAt);
}

/** A kept folder, with what it is where its manifest reads: what a forget places (SF6). */
export interface KeptFolder {
  readonly folder: string;
  readonly manifest: OriginalManifest | undefined;
  /**
   * Whether the store holds a manifest object for it at all (SF17). A folder without one (a link's
   * upload still arriving, or one whose manifest never landed) is seen by no listing and no job;
   * one whose manifest is there but does not read may have been.
   */
  readonly listed: boolean;
  /**
   * Whether a manifest is there that could not be read or no longer parses (SAF8): nothing then
   * says when it came, and a forget of a stretch holds it and names it, never takes it as inside.
   */
  readonly unread: boolean;
}

/**
 * Every folder kept for a conversation, whatever its age, with its manifest where one reads: what a
 * forget of a stretch or a topic places inside or outside what it takes (SF6). A folder with no
 * manifest object (a link's upload still arriving, or one whose manifest never landed) comes back
 * with none, and the caller takes it, since nothing says when it came (fail closed); `listed` says
 * whether a manifest object was there for a job to have seen. One whose manifest is there but
 * cannot be read or parsed comes back `unread`, which a stretch's forget holds (SAF8).
 */
export async function keptFoldersOf(
  conversationId: string,
  store: Pick<BlobPort, "get" | "list">,
  ctl: Ctl
): Promise<readonly KeptFolder[]> {
  const prefix = originalsPrefixOf(conversationId);
  const entries = await store.list(prefix, ctl);
  const folders = new Set(
    entries.flatMap((entry) => {
      const [segment] = entry.key.slice(prefix.length + 1).split("/");
      return segment === undefined || segment === ""
        ? []
        : [`${prefix}/${segment}`];
    })
  );
  const keys = new Set(entries.map((entry) => entry.key));
  return Promise.all(
    [...folders].map(async (folder) => {
      const read = await readOrHold(() =>
        manifestOrThrow(store, manifestKey(folder), ctl)
      );
      return {
        folder,
        manifest: read.state === "present" ? read.value : undefined,
        listed: keys.has(manifestKey(folder)),
        unread: read.state === "unread",
      };
    })
  );
}

/**
 * Takes back every file kept for these messages, by our ids (SXR3I-29): a card said across
 * messages is found only once its last piece is in, or heard, and by then an earlier piece's
 * recording can already be kept for code. A folder whose manifest names one of them goes, and one
 * that names none stays, as one kept before the names were written does. A hold's `held/` copy is
 * the hold's, as a recording deleted under one leaves it (RR14). Says how many went.
 */
export async function forgetOriginalsOf(
  conversationId: string,
  messageIds: readonly string[],
  store: Pick<BlobPort, "get" | "list" | "deletePrefix">,
  ctl: Ctl
) {
  if (messageIds.length === 0) return 0;
  const taken = new Set(messageIds);
  const folders = (await keptFoldersOf(conversationId, store, ctl)).filter(
    ({ manifest }) => (manifest?.messageIds ?? []).some((id) => taken.has(id))
  );
  await Promise.all(
    folders.map(({ folder }) => store.deletePrefix(folder, ctl))
  );
  return folders.length;
}

/** What the voice choice covers: a voice note or an audio file, and a video, for its sound (SFC1). */
function isRecording(kind: OriginalFormat["kind"]) {
  return kind === "audio" || kind === "video";
}

/**
 * Every recording kept for a conversation, whatever its age, by its folder: what "delete my voice
 * notes" deletes (decision RR14). A voice note and an audio file are both kept as `audio`, and a
 * video's sound is theirs too, so a kept video goes with them (F33, SFC1).
 */
export async function keptRecordingsOf(
  conversationId: string,
  store: Pick<BlobPort, "get" | "list">,
  ctl: Ctl
): Promise<readonly string[]> {
  const entries = await store.list(originalsPrefixOf(conversationId), ctl);
  const manifests = entries.filter((entry) => entry.key.endsWith("/m"));
  const read = await Promise.all(
    manifests.map(async (entry) => {
      const manifest = await readManifest(store, entry.key, ctl);
      return manifest !== undefined && isRecording(manifest.kind)
        ? [folderOfKey(entry.key)]
        : [];
    })
  );
  return read.flat();
}

/** One kept file by the name a list gave, or undefined. */
export async function findOriginal(
  conversationId: string,
  name: string,
  store: Store,
  ctl: Ctl,
  now = Date.now()
) {
  const wanted = name.trim().toLowerCase();
  const all = await listOriginals(conversationId, store, ctl, now);
  return all.find((found) => found.name === wanted);
}

/** Why a kept file could not be read back. */
export type OriginalUnread = "gone" | "changed";

/**
 * A kept file's bytes, part by part, each checked into one running hash. The last yield is only
 * reached when every byte hashed to what was kept; a caller that wrote parts somewhere removes
 * them when this throws.
 */
async function* originalParts(
  found: KeptOriginal,
  store: Pick<BlobPort, "get">,
  ctl: Ctl
): AsyncGenerator<Uint8Array, void, undefined> {
  const hash = createHash("sha256");
  let total = 0;
  const keys =
    found.parts === 0
      ? [bytesKey(found.folder)]
      : Array.from({ length: found.parts }, (_unused, index) =>
          partKey(found.folder, index)
        );
  for (const key of keys) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- In order, one part in memory at a time.
    const part = await store.get(key, ctl);
    if (part === undefined) throw new OriginalUnreadError("gone");
    hash.update(part);
    total += part.byteLength;
    yield part;
  }
  if (total !== found.bytes || hash.digest("hex") !== found.sha256) {
    throw new OriginalUnreadError("changed");
  }
}

export class OriginalUnreadError extends Error {
  readonly why: OriginalUnread;

  constructor(why: OriginalUnread) {
    super(
      why === "gone"
        ? "That file is no longer kept."
        : "That file's bytes are not the ones that were kept."
    );
    this.name = "OriginalUnreadError";
    this.why = why;
  }
}

/**
 * The same parts as a stream, for a sandbox's write: a part that is missing or a hash that does
 * not match fails the stream, so the write fails with it.
 */
export function originalStream(
  found: KeptOriginal,
  store: Store,
  ctl: Ctl
): ReadableStream<Uint8Array> {
  const parts = originalParts(found, store, ctl);
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await parts.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() {
      await parts.return(undefined);
    },
  });
}

/** A small kept file whole, checked. Large ones go part by part with `originalParts`. */
export async function readOriginal(
  found: KeptOriginal,
  store: Pick<BlobPort, "get">,
  ctl: Ctl
) {
  const parts: Uint8Array[] = [];
  for await (const part of originalParts(found, store, ctl)) parts.push(part);
  return Buffer.concat(parts);
}
