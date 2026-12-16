/**
 * The tag a turn's record carries for an exact address it may open again, query and all: one a
 * search they asked for listed, one they vouched for, or one a job of theirs read and answered
 * them from (decision PPR7). Here, apart from the gates in `taint.ts`, so the job's delivery can
 * write it without reaching back into the gates' own imports.
 */
import { exactAddress } from "@core/safety/provenance";
import { db } from "@db";
import { recordTurnProgress } from "@db/services/messaging";
import { logFailure } from "./trace";
import { subjectHash } from "./subject";

const addressTagPrefix = "url:";

/** A tag saying this exact address, query and all, was listed by a search they asked for. */
export function addressTag(address: string) {
  return `${addressTagPrefix}${subjectHash("url", address).slice(0, 16)}`;
}

/** The most pages of one job's answer kept as listed for the turns after it (PPR7). */
const answerPagesKept = 40;

/**
 * The pages a job of theirs read, once its answer has reached them (PPR7): listed on the turn that
 * started it, at exactly the address the job read, as a search they asked for lists its results.
 * The job read each only by its own read set (what they named or its own search listed), so a
 * later turn may open that same page again, an article's picture with `show_photo` among them,
 * where before "the picture from that article" was refused as a site nobody named. Nothing is
 * vouched for its host, and nothing added to an address goes. A write that fails costs only that.
 */
export async function noteJobAnswerPages(
  originTurnKey: string | null,
  pages: readonly string[]
) {
  if (originTurnKey === null) return;
  const addresses = [
    ...new Set(pages.flatMap((url) => exactAddress(url) ?? [])),
  ].slice(0, answerPagesKept);
  if (addresses.length === 0) return;
  await recordTurnProgress(db, originTurnKey, {
    tags: Object.fromEntries(
      addresses.map((address) => [addressTag(address), "1"])
    ),
  }).catch((cause: unknown) => {
    logFailure("answer pages", cause);
  });
}
