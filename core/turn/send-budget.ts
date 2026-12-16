/**
 * A send budget per channel (decisions RBC1 to RBC9). Where a channel charges for every separate
 * message (WhatsApp, which Meta bills per delivered message wherever its AI lane is paid), it states
 * how many one turn should send (`ConversationPolicy.budget.mostSendsPerTurn`), and these decide
 * what fits: a status line or an early first bubble only while it leaves room for the answer, and a
 * job's hand-back or a line held for the window riding with the answer as one message. What has to
 * be said is never held to it. A channel that states no budget gets `true` from every question
 * here, which is what keeps Telegram and iMessage exactly as they were. Pure.
 */
import { spread } from "./greetings";

/**
 * Whether one more send that a person can do without (a status line, an early first bubble, an
 * offer or a voice copy after the answer) fits a turn that has sent `sent` messages already. Where
 * the answer is still owed, a place is kept for it, because the answer is the one that matters.
 */
export function optionalSendFits(input: {
  readonly most: number | undefined;
  readonly sent: number;
  readonly answerOwed: boolean;
}) {
  if (input.most === undefined) return true;
  return input.sent + 1 + (input.answerOwed ? 1 : 0) <= input.most;
}

/**
 * Whether the "On it" line is owed for long work (the founder's amendment of 2026-11-27 to one
 * reply per message; acceptance round 2, step S2, decisions SXS2-S2-8 and SXS2-S2-13): only
 * where one reply holds, with nothing of ours on its way to them or reaching them since their
 * message (no answer, status line or question), no words of the model's begun, nothing newer of
 * theirs overtaking it, and the work still under way: the turn itself, or a job it started. Pure,
 * from what the caller read; a read that failed is the caller's no.
 */
export function onItDue(input: {
  readonly oneReply: boolean;
  /**
   * Anything of this turn's is on its way to them or reached them: an answer, a status line, a
   * question or a file, being sent, sent or held for a provider's wait.
   */
  readonly sentToThem: boolean;
  /**
   * The model has started writing words (`eve_first_text`): an answer is close, and a line saying
   * it takes longer would come seconds before it, as the still-working line and "Thinking…" hold.
   */
  readonly writing: boolean;
  /** The turn asked them something, which is a message of its own. */
  readonly asked: boolean;
  /** A newer message of theirs is being answered instead. */
  readonly overtaken: boolean;
  /** The turn has not settled. */
  readonly turnOpen: boolean;
  /** Jobs this turn started that are still open. */
  readonly jobsOpen: number;
}) {
  return (
    input.oneReply &&
    !input.sentToThem &&
    !input.writing &&
    !input.asked &&
    !input.overtaken &&
    (input.turnOpen || input.jobsOpen > 0)
  );
}

/**
 * Which line of the "On it" set goes (the founder, 2026-12-06: the same words every time is a bad
 * experience; decisions OIR1 to OIR3). `saidNewestFirst` is what this conversation's earlier turns
 * said under their status keys, newest first, read from our own rows: a line of the set found
 * there is left out, so the one said last never comes twice in a row and none comes back until
 * the rest have gone; among what is left the turn's key decides, so a retry of the same turn, in
 * this process or another, draws the same line from the same rows. Nothing is kept beyond those
 * rows. A set of one says its one line.
 */
export function pickOnItLine(input: {
  readonly lines: readonly string[];
  readonly turnKey: string;
  readonly saidNewestFirst: readonly string[];
}) {
  const indexOf = new Map(
    input.lines.map((line, index) => [line.trim(), index] as const)
  );
  const recent: number[] = [];
  for (const said of input.saidNewestFirst) {
    if (recent.length >= input.lines.length - 1) break;
    const index = indexOf.get(said.trim());
    if (index !== undefined && !recent.includes(index)) recent.push(index);
  }
  const pool = input.lines
    .map((line, index) => ({ line, index }))
    .filter(({ index }) => !recent.includes(index));
  const chosen = pool[spread(input.turnKey) % Math.max(pool.length, 1)] ?? {
    line: input.lines[0] ?? "",
    index: 0,
  };
  return chosen;
}

/** A message held to go with the turn's next one, in the order it was held. */
export interface Rider {
  readonly id: bigint;
  readonly bubbles: readonly string[];
  /** It carries buttons of its own, such as a result's [Yes] [No]. */
  readonly buttons: boolean;
  /**
   * It reads as a footnote to the answer, such as the line that a connection needs renewing with
   * its link (GPU17): with no buttons, it goes after the answer's bubbles instead of before them.
   */
  readonly after?: boolean | undefined;
}

/** What one message carries: the riders ahead of the answer, the answer, and one rider after it. */
interface Folded {
  readonly before: readonly string[];
  readonly after: readonly string[];
  /** Every rider that goes in this message, by id, in the order held. */
  readonly taken: readonly bigint[];
  /** The rider whose buttons go under the message, where the answer has none of its own. */
  readonly buttonsFrom?: bigint | undefined;
}

const charsOf = (bubbles: readonly string[]) =>
  bubbles.reduce((sum, bubble) => sum + bubble.length + 2, 0);

/**
 * What rides with an answer, as one message a person reads top to bottom (RBC4): the riders first,
 * oldest first, since they were ready before the answer was; then the answer. Buttons sit under the
 * last bubble, so a rider with buttons of its own goes after the answer, and only where the answer
 * has none and it is the only one; any other rider with buttons waits for a message of its own,
 * never losing them. All of it stays within `chars`, so the channel does not cut it in two, and
 * what does not fit waits for the next message.
 */
export function foldRiders(input: {
  readonly answer: readonly string[];
  /** The answer has buttons, a question or a file of its own. */
  readonly answerHasButtons: boolean;
  readonly riders: readonly Rider[];
  readonly chars: number;
}): Folded {
  let room = input.chars - charsOf(input.answer);
  const before: string[] = [];
  const footnotes: string[] = [];
  const taken: bigint[] = [];
  for (const rider of input.riders) {
    if (rider.buttons) continue;
    const size = charsOf(rider.bubbles);
    if (size > room) break;
    room -= size;
    // A footnote follows the answer, unless the answer's own buttons or file must stay last (GPU17).
    (rider.after === true && !input.answerHasButtons ? footnotes : before).push(
      ...rider.bubbles.filter((bubble) => bubble !== "")
    );
    taken.push(rider.id);
  }
  const withButtons = input.answerHasButtons
    ? undefined
    : input.riders.find(
        (rider) => rider.buttons && charsOf(rider.bubbles) <= room
      );
  const after = [
    ...footnotes,
    ...(withButtons
      ? withButtons.bubbles.filter((bubble) => bubble !== "")
      : []),
  ];
  return {
    before,
    after,
    taken: withButtons
      ? input.riders
          .filter((rider) => taken.includes(rider.id) || rider === withButtons)
          .map((rider) => rider.id)
      : taken,
    buttonsFrom: withButtons?.id,
  };
}

/**
 * Riders that go on their own, because no answer came to carry them: as few messages as can hold
 * them, in the order held, each with at most one set of buttons, under its last bubble (RBC5).
 */
export function ridersAlone(
  riders: readonly Rider[],
  chars: number
): readonly Folded[] {
  const messages: Folded[] = [];
  let left = [...riders];
  while (left.length > 0) {
    const [first, ...rest] = left;
    if (!first) break;
    // The first always goes, whatever its size: past `chars` the channel splits it, as it would.
    const folded = foldRiders({
      answer: [],
      answerHasButtons: false,
      riders: rest,
      chars: chars - charsOf(first.bubbles),
    });
    const message: Folded = first.buttons
      ? {
          before: [],
          after: first.bubbles,
          taken: [first.id],
          buttonsFrom: first.id,
        }
      : first.after === true
        ? {
            before: folded.before,
            after: [...first.bubbles, ...folded.after],
            taken: [first.id, ...folded.taken],
            buttonsFrom: folded.buttonsFrom,
          }
        : {
            before: [...first.bubbles, ...folded.before],
            after: folded.after,
            taken: [first.id, ...folded.taken],
            buttonsFrom: folded.buttonsFrom,
          };
    messages.push(message);
    const went = new Set(message.taken);
    left = left.filter((rider) => !went.has(rider.id));
  }
  return messages;
}
