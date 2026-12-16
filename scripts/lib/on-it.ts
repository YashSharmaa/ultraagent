/**
 * The "On it" line, as a lane counts it (acceptance round 2, step S2; decisions SXS2-S2-8 and
 * SXS2-S2-13): the one fixed line of ours that one reply per message lets go before the answer, for
 * work past `oneReply.onItAfterMs`, in each language it ships in. A lane that holds a turn to one
 * message counts it apart, and holds it to its own rule: at most once a turn, exactly as the plane
 * words it, and before the answer. Anything else is a message like any other. The S2 cold check
 * found the lanes' one-message checks never read against it on a long turn.
 *
 * The line is a set that rotates (OIR1 to OIR4), and which
 * one a turn draws depends on its key and on what the conversation heard before. A lane sees only
 * what reached the phone, never our keys, so it knows the line by the whole set the plane holds,
 * every line of every language: any line drawn passes the same checks, and a lane's verdict never
 * turns on which. Every lane and test that waits for the line or leaves it out comes here.
 */
import controlPlane from "../../config/control-plane.ts";

/** Every wording the line goes in, as the plane holds them: each line of each language's set. */
const onItWordings: ReadonlySet<string> = new Set(
  [
    ...controlPlane.copy.onIt,
    ...Object.values(controlPlane.copy.onItIn).flat(),
  ].map((line) => line.trim())
);

/** Whether a message is one of the "On it" lines, word for word. */
export function isOnItLine(text: string) {
  return onItWordings.has(text.trim());
}

/**
 * Why one turn's messages, in the order they went, break the line's own rule, or nothing where
 * they keep it: more than one "On it" line, or one that came after any other message of the turn.
 */
export function onItBroken(texts: readonly string[]) {
  const at = texts.flatMap((text, index) => (isOnItLine(text) ? [index] : []));
  if (at.length > 1) return `${String(at.length)} "On it" lines in one turn`;
  if (at.length === 1 && at[0] !== 0) {
    return `the "On it" line came after another message of the turn`;
  }
  return undefined;
}
