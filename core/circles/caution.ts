/**
 * The caution a relayed line or file can carry to its receiver (people messaging, plan 1.3 and 3.2;
 * decisions PXS3 and PXS4). Jev reads the words, and the text of what goes with them,
 * for three signs a scam between people shows: a payment asked for, a link to sign in or verify
 * something, and a code or a password asked for (the code question names a password, and the line
 * says so in each language it has: DX1). A line that only gives a password, such as a Wi-Fi one,
 * is no sign. Only a positive reading adds the one fixed caution line after the
 * line in the receiver's chat. A reading that fails, refuses or does not settle adds nothing and
 * blocks nothing: plan 3.2 makes this a warning, not a gate, and the guards that refuse (a card, a
 * one-time code in every market, a key) already ran on the sender's side. Pure.
 *
 * Also here, beside it: A17's look-alike reading of a call name against the receiver's other
 * connections, and the key the caution goes under, which is never a person's line (`px:`).
 */
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import { settledAt } from "../turn/chance";
import { skeletonOf } from "./names";
import { relayKeyPrefix } from "./relay";
import { scamQuestionId, scamQuestions } from "./scam";

/** Stable per question set, never per person. */
export const cautionPromptGroup = "relay-caution-v1";

/** The three signs asked, from the scam check's own questions (`core/circles/scam.ts`). */
const cautionSigns = [
  "asks_payment",
  "asks_to_click",
  "asks_secret_code",
] as const;

/** Read as yes from here only: the same line the scam check reads a sign at (CR8). */
const cautionThresholds = { yesFrom: 0.7, noBelow: 0.3 } as const;

/** The most text read: a line and the words of what goes with it, and no more. */
const cautionMaxChars = 4000;

/** The questions, each holding the text, from the scam check's own wording. */
export function cautionQuestions(
  prompts: RegistryView,
  text: string
): readonly DecideQuestion[] {
  const wanted = new Set<string>(
    cautionSigns.map((sign) => scamQuestionId(sign))
  );
  return scamQuestions(prompts, text.slice(0, cautionMaxChars)).filter(
    (question) => wanted.has(question.id)
  );
}

/** What a reading comes to, for the receiver and for the closed metric label. */
export type CautionReading = "caution" | "clear" | "read_failed";

/**
 * Only a sign read as yes at `yesFrom` or above is a caution. No answers at all (the call failed or
 * was refused) is `read_failed`; anything else, settled no or not settled, is `clear`.
 */
export function readCaution(
  answers: ReadonlyMap<string, DecideAnswer> | undefined
): CautionReading {
  if (answers === undefined) return "read_failed";
  const asked = cautionSigns.map((sign) => answers.get(scamQuestionId(sign)));
  if (asked.every((answer) => answer === undefined || answer.refused === true))
    return "read_failed";
  return asked.some((answer) => settledAt(answer, cautionThresholds) === "yes")
    ? "caution"
    : "clear";
}

/**
 * The key the caution goes under in the receiver's chat: its relay's own hash under `pc:`, so a
 * forget finds it with the line, and so it is never read as the sender's words (`px:`, PXV2).
 */
export function cautionKeyOf(messageKey: string) {
  const own = messageKey.startsWith(relayKeyPrefix)
    ? messageKey.slice(relayKeyPrefix.length)
    : messageKey;
  return `pc:${own}`;
}

// A17: a call name that looks like another connection's ---------------------------------------

/** A label as it is compared: case, width, spaces and the usual look-alike swaps aside. */
function labelSkeleton(label: string) {
  return skeletonOf(
    label
      .normalize("NFKC")
      .toLowerCase()
      .replaceAll(/[\s\-'’]+/gu, "")
  );
}

/**
 * Whether `label`, what the receiver calls the sender, looks like a label they use for any other
 * connection (A17): equal once case, spacing and the look-alike swaps of a handle's skeleton are
 * taken out. Then the sender's handle is shown beside it on every line.
 */
export function looksLikeAnother(label: string, others: readonly string[]) {
  const own = labelSkeleton(label);
  if (own === "") return false;
  return others.some((other) => labelSkeleton(other) === own);
}
