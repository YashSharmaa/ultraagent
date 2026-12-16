/**
 * A file they sent earlier in this chat, for a code job about it when nothing is attached now
 * (decision SF1): "put all the transactions from that statement in a spreadsheet", a few messages
 * after the statement came. The coordinator says only what kind of file it means, and the kept name
 * a turn's note gave it where it has one (a typed field of `start_task`, never words read here);
 * our code picks the file from this conversation's own kept files, the newest of that kind, and
 * names its ref on the job's record, as a file attached to the ask is named. Only this person's own
 * direct chat, never another person's and never a group's, where a file may be any member's; and
 * only while the file is still kept (`inEntries` leaves out what is past its days). Nothing fits,
 * nothing changes.
 */
import { z } from "zod";
import { seedPiece } from "@core/control-plane/registry/pieces";
import type { SeedEntry } from "@core/control-plane/registry/pieces";
import type { Ctl } from "@core/ports/common";
import { originalKindWords, originalKinds } from "@core/media/originals";
import { db } from "@db";
import { inboundStillHeld } from "@db/services/messaging";
import { personOfConversation } from "@db/services/workspace";
import { readWorkspace } from "./places";
import type { WorkspaceEntry } from "./places";

/** What the coordinator fills for a code job about a file they sent before (SF1). */
export const earlierFileSchema = z.object({
  kind: z
    .enum(originalKinds)
    .describe(
      "What it is: pdf, image (a photo or a screenshot), sheet, document, deck, text, audio, video, archive or other."
    ),
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe(
      "Its kept name, such as pdf-3f2a9c81d0.pdf, where a 'Kept for code' line gave one."
    ),
});
export type EarlierFile = z.infer<typeof earlierFileSchema>;

type Kept = Extract<WorkspaceEntry, { place: "in" }>;

/**
 * What a code job about an earlier file gets (SF1, SF8): the file, or word that the one named is no
 * longer here, or nothing where none of the kind was ever named or found.
 */
export type EarlierPick =
  | { readonly file: Kept }
  | { readonly gone: true }
  | { readonly unsure: true }
  | undefined;

/**
 * The one meant, among this chat's kept files, newest first. A kept name the coordinator gave is
 * that file or none: never another in its place, which the job would then take as theirs (SF8).
 * With no name, the newest of the kind named, otherwise none.
 */
export function pickEarlierFile(
  entries: readonly WorkspaceEntry[],
  wanted: EarlierFile
): EarlierPick {
  const sent = entries
    .filter((entry): entry is Kept => entry.place === "in")
    .toSorted((left, right) => right.createdAt - left.createdAt);
  const name = wanted.name?.toLowerCase();
  if (name !== undefined) {
    const named = sent.find((entry) => entry.name === name);
    return named === undefined ? { gone: true } : { file: named };
  }
  const newest = sent.find((entry) => entry.kind === wanted.kind);
  return newest === undefined ? undefined : { file: newest };
}

/**
 * Only files whose messages are all still on record (SF7). A forget of a stretch or a topic takes
 * the file with its message (SF6, closing SFL1's open item), and should a file outlast its message
 * by any path, it is never handed to a job. A link's upload came in no message; a chat file that
 * names none (kept before they were written) cannot be shown to be still theirs to use, so it is
 * left out.
 */
async function stillSaid(
  entries: readonly WorkspaceEntry[],
  conversationId: string
) {
  const ids = entries.flatMap((entry) =>
    entry.place === "in" ? (entry.original.messageIds ?? []) : []
  );
  const held = await inboundStillHeld(db, {
    conversationId,
    ids: [...new Set(ids)].map((id) => BigInt(id)),
  });
  return entries.filter((entry) => {
    if (entry.place !== "in") return false;
    if (entry.original.source === "link") return true;
    return entry.original.messageIds?.every((id) => held.has(id)) === true;
  });
}

/**
 * The file a code job about an earlier one gets, from this conversation's own kept files: its owner
 * read from our rows, never from a model, so a chat that is not theirs or is a group's finds none.
 */
export async function earlierFileOf(
  input: {
    readonly userId: string;
    readonly market: string;
    readonly conversationId: string;
    readonly store: Parameters<typeof readWorkspace>[0]["store"];
    readonly ctl: Ctl;
    readonly now?: number | undefined;
  },
  wanted: EarlierFile
): Promise<EarlierPick> {
  if (input.userId === "") return undefined;
  const person = await personOfConversation(db, input.conversationId);
  if (
    person?.userId !== input.userId ||
    person.market !== input.market ||
    person.inGroup
  ) {
    return undefined;
  }
  const { entries, incomplete } = await readWorkspace({
    owner: {
      userId: input.userId,
      market: input.market,
      onlyConversationId: input.conversationId,
    },
    store: input.store,
    ctl: input.ctl,
    now: input.now,
  });
  const picked = pickEarlierFile(
    await stillSaid(entries, input.conversationId),
    wanted
  );
  // A listing that could not be read whole cannot show the file is not there (SFL2): the job is
  // told we could not look just now, never that the file is gone.
  if (incomplete.length > 0 && (picked === undefined || "gone" in picked)) {
    return { unsure: true };
  }
  return picked;
}

/**
 * Our fixed words after the coordinator's assignment, a blank line after it, naming the file by its
 * ref, which `run_code`'s brief reads off the job's record and looks up again in the same person's
 * workspace (HX164): a seed's piece (`message/job.earlier-file`), the ref and what kind of file it
 * is its only values, so none of it is ever framed as the model's words (PRG303).
 */
export function earlierFileLine(file: Kept): SeedEntry {
  return {
    seed: seedPiece("message/job.earlier-file", {
      ref: file.ref,
      kind: originalKindWords(file.original.kind),
    }),
    joined: "\n\n",
  };
}

/**
 * Our fixed words when the file named for the job is not among the ones we still have from this
 * chat (SF8, worded by SFL2): we cannot tell why (past its days, a forgotten message, or a name we
 * do not hold), so the words name no reason. No other file stands in for it. A seed's piece
 * (`message/job.earlier-file-gone`, PRG303).
 */
export function earlierFileGoneLine(): SeedEntry {
  return { seed: seedPiece("message/job.earlier-file-gone"), joined: "\n\n" };
}

/**
 * Our fixed words when their files could not be listed whole just now (SFL2): nothing is said to
 * be gone, and nothing stands in. A seed's piece (`message/job.earlier-file-unsure`, PRG303).
 */
export function earlierFileUnsureLine(): SeedEntry {
  return {
    seed: seedPiece("message/job.earlier-file-unsure"),
    joined: "\n\n",
  };
}
