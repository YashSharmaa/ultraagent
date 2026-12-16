/**
 * What the reading of whether the person said, as their own, what a save would keep is handed
 * (decision OA13): on a session that has read something, that reading alone keeps a save unasked,
 * so it sees everything of theirs that could turn it round. Every line they typed from the turn
 * before our last reply to now, however each turn settled, each line whole, in the order they sent
 * it and never one taken out as a repeat (OA16), so a question, a quote, a "the mail says" or a
 * "not any more" on the next line or message is in front of it; our own last message, marked as
 * ours, so a short answer of theirs reads as what it answers (OA17); what their own voice notes
 * said since our last reply, apart from what they typed (a contact card is not their words, OA19);
 * the words to keep; what was kept unasked earlier, for an act split across saves; and the day on
 * their own clock, so a date written out can be read against their "today". All of it as untrusted
 * data. The gate (`agent/lib/messaging/taint.ts` `askedToRemember`) and the live measure of the
 * question (`scripts/asked-to-remember-eval.ts`) both build it here, so the measure reads what the
 * gate sends.
 */
import { asUntrustedData } from "./untrusted";

/**
 * The most of their words, before, now and heard together, that the reading is handed. Past it nothing is
 * cut, since a cut could drop the line that turns it round: there is no reading, and they are asked.
 */
const theirWordsLimit = 6000;
/** The most of the words to keep and what was kept earlier, together. A save is a line or two. */
const keptLimit = 2000;
/**
 * The most of our own last message it is handed, kept from its end, so a question we closed on
 * stays (OA17). It only tells what their answer means, so a cut never hands it anything of theirs.
 */
const oursLimit = 600;

export interface OwnWordsToJudge {
  /** Their own typed lines on the turn before our last reply, in order; empty where there is none. */
  readonly before: string;
  /** Their own typed lines since our last reply, in order, however each turn settled. */
  readonly now: string;
  /** Our own last message to them, before `now`; empty where there is none. */
  readonly ours?: string | undefined;
  /** What their own voice notes said since our last reply. */
  readonly heard?: string | undefined;
  readonly toKeep: string;
  /** What the gate kept unasked since the session read, oldest first. */
  readonly keptEarlier: readonly string[];
  /** The day it is on their own clock, in words, where their zone is known. */
  readonly today?: string | undefined;
}

/** Our last message as the reading is handed it: whole where it fits, or its end. */
function oursShown(ours: string) {
  return ours.length <= oursLimit ? ours : `...${ours.slice(-oursLimit)}`;
}

/**
 * The reading's input as one block of untrusted data, or undefined where there is nothing of theirs
 * to read, nothing to keep, or more of their words than it can be handed whole: no reading then,
 * which holds the save.
 */
export function ownWordsToJudge(judged: OwnWordsToJudge): string | undefined {
  const now = judged.now.trim();
  const before = judged.before.trim();
  const ours = judged.ours?.trim() ?? "";
  const heard = judged.heard?.trim() ?? "";
  const toKeep = judged.toKeep.trim();
  if ((now === "" && heard === "") || toKeep === "") return undefined;
  if (now.length + before.length + heard.length > theirWordsLimit) {
    return undefined;
  }
  const keptEarlier = judged.keptEarlier.join("\n");
  if (toKeep.length + keptEarlier.length > keptLimit) {
    return undefined;
  }
  return asUntrustedData(
    JSON.stringify({
      // Left out of the JSON where it is empty.
      their_words_turn_before: before === "" ? undefined : before,
      our_last_message: ours === "" ? undefined : oursShown(ours),
      their_words_now: now === "" ? undefined : now,
      their_voice_notes_now: heard === "" ? undefined : heard,
      to_keep: toKeep,
      kept_earlier: keptEarlier === "" ? undefined : keptEarlier,
      their_today: judged.today,
    })
  );
}
