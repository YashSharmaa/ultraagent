/**
 * What a turn's mail searches handed over, on the mailbox's own word (decision SF5): all that
 * matched, or a first page with more behind it. The mail tools write it and the reply's delivery
 * reads it, so a list that already shows every mail there is never ends "Want the rest?". Two tags,
 * each set once and never unset, so a later whole search never hides an earlier one that left more.
 */
import { db } from "@db";
import { recordTurnProgress } from "@db/services/messaging";
import { logFailure } from "./trace";

const mailMoreTag = "mail_more";
const mailWholeTag = "mail_whole";

/** On the turn's record: a search that handed over all that matched, or one that left more. */
export async function noteMailListed(turnKey: string, whole: boolean) {
  await recordTurnProgress(db, turnKey, {
    tags: { [whole ? mailWholeTag : mailMoreTag]: "1" },
  }).catch((cause: unknown) => {
    logFailure("mail listed", cause);
  });
}

/** Whether every mail search of this turn handed over all that matched. Unsaid is not all. */
export function mailListedWhole(
  tags: Readonly<Record<string, string>> | undefined
) {
  return tags?.[mailWholeTag] === "1" && tags[mailMoreTag] === undefined;
}
