/**
 * A long answer's first bubble, sent as soon as it is settled rather than when the whole answer
 * is (`features.firstBubbleEarly`). Only where a route has tools: there the model wrapper lets
 * words through once they cannot be the work sentinel, while a route with tools off holds its
 * whole reply until it is complete, which is what keeps a steer and the sentinel's re-run clean.
 * The first bubble goes through every guard and the stale check on its own, and the rest goes
 * through them again, with what is left of the page. A bubble that went out cannot be called
 * back, so a newer message after it drops only the rest. See decision SP2. Where a channel holds a
 * turn to its sends (`budget.mostSendsPerTurn`), it goes early only while that leaves room for the
 * rest (decision RBC2).
 *
 * The chat route has its own switch, `features.chatFirstBubbleEarly` (C1 step 2, decision BOB12):
 * there the reply route lets a held reply's settled first bubble go to the framework and holds the
 * rest to its end, and says how long the bubble was (`noteReleasedBubble`), so it goes from here as
 * soon as it has all arrived, through the same guards. A rest that would have restarted the reply
 * never comes: a run with tools carries on from the bubble in the same text part, so what follows
 * reaches here as the rest of that part (decision BOV3).
 */
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { bubbleCap } from "@config/settings";
import { firstBubbleOf, wordsIn } from "@core/turn/style-guard";
import type { TurnAttributes } from "./attributes";
import { deliverText, roomForOptional, saidWholeOnly } from "./outbound";
import { logFailure, recordTag } from "./trace";

interface Writing {
  readonly turnKey: string;
  text: string;
  /** Read from the control plane when the part began. */
  readonly allowed: Promise<boolean>;
  /** The model's words that went as the first bubble, once that was tried. */
  sent?: { readonly source: string; readonly done: Promise<void> };
}

/** One process runs a turn's events, and a part is dropped once it has completed. */
const writing = new Map<string, Writing>();

/**
 * A chat reply's first bubble as the reply route let it go early (C1 step 2, decision BOB12), by
 * its length, for the turn's text part to send once that much has arrived: the route holds the rest
 * back, so the words after the bubble that would settle it here only come once the reply is whole.
 */
const releasedFor = new Map<string, number>();
/** More turns than one process runs at once. */
const releasedKept = 1000;

/**
 * The route let this turn's first bubble go early, this many characters of it. The first note
 * stands until its bubble is sent or the turn ends: of two hedged copies, the one that let its
 * bubble go first is the one that won the race, and a losing copy's note in the moment before it
 * is stopped never moves the cut (decision BOV4).
 */
export function noteReleasedBubble(turnKey: string, chars: number) {
  if (releasedFor.has(turnKey)) return;
  if (releasedFor.size >= releasedKept) {
    const oldest = releasedFor.keys().next().value;
    if (oldest !== undefined) releasedFor.delete(oldest);
  }
  releasedFor.set(turnKey, chars);
}

const keyOf = (turn: TurnAttributes, partId: string) =>
  `${turn.turnKey}\u0000${partId}`;

async function allowedFor(turn: TurnAttributes) {
  const { plane } = await productionComposition.source.effective();
  const features = ownEntry(plane.markets, turn.market)?.features;
  // A reply a market holds for a check, or a crisis pause, is said whole or not at all. Where a
  // channel charges for each message and its budget has no room for two, the answer goes whole as
  // one (RBC2); a channel that states no budget is never asked to count. The chat route has a
  // switch of its own (C1 step 2, BOB12), so turning it on never changes a route with tools.
  return (
    (turn.route === "chat"
      ? features?.chatFirstBubbleEarly === true
      : features?.firstBubbleEarly === true) &&
    features?.judgeChatReplies !== true &&
    turn.crisis !== true &&
    // On the chat route, nor a turn where a referral was given (BOB12; read through BOV1, EQ18).
    (turn.route !== "chat" || !saidWholeOnly(turn)) &&
    (await roomForOptional(turn, true))
  );
}

/** A text part has begun, with its first words. */
export function beginWriting(
  turn: TurnAttributes,
  partId: string,
  delta: string
) {
  // A chat reply is held whole by the route, so the only first bubble that may go early there is
  // the one the route let go and noted (C1 step 2). With none, the part is said whole, as it always
  // was, and nothing it sends waits on the control plane: not a reply the route kept back (a digit
  // in its first bubble), and not a re-run with tools, whose words stream (decision BOB14).
  if (turn.route === "chat" && !releasedFor.has(turn.turnKey)) return;
  const entry: Writing = {
    turnKey: turn.turnKey,
    text: "",
    allowed: allowedFor(turn).catch((cause: unknown) => {
      logFailure("first bubble", cause);
      return false;
    }),
  };
  writing.set(keyOf(turn, partId), entry);
  keepWriting(turn, partId, delta);
}

/** More words of a part. Sends the first bubble once it is settled, and never waits on it. */
export function keepWriting(
  turn: TurnAttributes,
  partId: string,
  delta: string
) {
  const entry = writing.get(keyOf(turn, partId));
  if (!entry) return;
  entry.text += delta;
  if (entry.sent) return;
  const released = releasedFor.get(turn.turnKey);
  let source: string | undefined;
  if (released !== undefined && entry.text.length >= released) {
    // The bubble the route settled and let go, exactly as far as it went (BOB12).
    releasedFor.delete(turn.turnKey);
    source = entry.text.slice(0, released);
  } else {
    // On the chat route only the route's own bubble goes early (BOB14).
    if (turn.route === "chat" || !/[.!?\n।。]/u.test(delta)) return;
    // Held to the founders' shape unless they asked for depth, so the early bubble fits it (FRS1).
    source = turn.depth
      ? firstBubbleOf(entry.text, "depth")
      : firstBubbleOf(entry.text, "text", bubbleCap);
  }
  if (source === undefined) return;
  entry.sent = {
    source,
    done: (async () => {
      if (!(await entry.allowed)) {
        entry.sent = undefined;
        return;
      }
      recordTag(turn.turnKey, "first_bubble", "early");
      await deliverText(turn, {
        partId: `${partId}-first`,
        phase: "reply",
        text: source,
        early: true,
      });
    })().catch((cause: unknown) => {
      logFailure("first bubble", cause);
    }),
  };
}

/**
 * The part has completed. What is still to say, and what of the page it may use, once any
 * first bubble has gone. Nothing early means the whole text, as it always was.
 */
export async function restOfPart(
  turn: TurnAttributes,
  partId: string,
  text: string
) {
  const key = keyOf(turn, partId);
  const entry = writing.get(key);
  writing.delete(key);
  const sent = entry?.sent;
  if (!sent) return { text, early: false };
  await sent.done;
  // Settled after all, because the control plane said no once it was read.
  if (!entry.sent) return { text, early: false };
  // The bubble's own words, without the blank line it settled on, which a part that ended at the
  // bubble (C1 step 2, BOB12) may complete without.
  const said = sent.source.trimEnd();
  if (!text.startsWith(said)) {
    // What completed is not what streamed. Saying the whole of it repeats a bubble, which is
    // better than leaving out what only the end of it says.
    recordTag(turn.turnKey, "first_bubble", "mismatch");
    return { text, early: false };
  }
  const rest = text.slice(said.length).trimStart();
  // On the chat route, what follows a released bubble can come from a run that carried on from it,
  // told never to say it again (BOV3). Where it says the bubble again anyway, word for word as a
  // whole sentence, the repeat is dropped, so each word reaches the person once (BOV11). A
  // rewording is not caught here; only the run's own note stands against that.
  const unrepeated =
    turn.route === "chat" ? withoutARepeatOf(said, rest) : undefined;
  if (unrepeated !== undefined)
    recordTag(turn.turnKey, "first_bubble", "repeat");
  return {
    text: unrepeated ?? rest,
    early: true,
    spent: { bubbles: 1, words: wordsIn(sent.source) },
  };
}

/** Letters and digits only, lower case, single spaces: words as a reader hears them. */
const heard = (words: string) =>
  words
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * The rest without its opening, where that opening says the bubble again as a whole sentence (the
 * same letters and digits, then a sentence's end, a line's end or nothing); otherwise nothing.
 */
function withoutARepeatOf(bubble: string, rest: string) {
  const target = heard(bubble);
  if (target === "") return undefined;
  for (let end = 1; end <= rest.length; end += 1) {
    const opening = heard(rest.slice(0, end));
    if (opening.length > target.length) return undefined;
    if (opening !== target) continue;
    const after = rest.slice(end);
    // The repeat must end where a sentence does; one that runs on into more of a sentence stays.
    const ending =
      /^[\s.!?\u2026\u0964\u3002\uff01\uff1f"'\u2019\u201d)]*/u.exec(
        after
      )?.[0] ?? "";
    const next = after.slice(ending.length);
    if (next !== "" && !/[.!?\u2026\u0964\u3002\uff01\uff1f\n]/u.test(ending))
      return undefined;
    return next;
  }
  return undefined;
}

/** A turn that ended takes whatever of its parts never completed. */
export function forgetWriting(turnKey: string) {
  for (const [key, entry] of writing) {
    if (entry.turnKey === turnKey) writing.delete(key);
  }
  releasedFor.delete(turnKey);
}
