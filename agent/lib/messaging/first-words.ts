/**
 * Someone's first message, answered once they are in (SXS2-8; the acceptance run of 2026-11-26,
 * scenario 01). "Hi! I'm new here. Who are you and what can you help me with?" got the number, then
 * the year, then Work, Family or Studies, and was never answered: the door claimed it, and its words
 * only chose the welcome's language. Now its own words wait while they are asked in, and once they
 * are in, after the welcome and any question of their age, they go on as their first turn, answered
 * as any message is, with the get-to-know question left out for someone who asked for something.
 *
 * The door stores nothing a person wrote (docs/architecture.md section 13; the Telegram suite's "a
 * hash and a count, and not one word they wrote"), so the words wait in this process's memory
 * alone, never in the database: for `firstWords.keptMs` at most, when a timer of their own takes
 * them whatever else happens (SXS3-4), and they go before then the moment their turn takes them,
 * they are turned away or stop, or they are read as asking for nothing. A restart, or a
 * second replica, loses them, and the way in is then as it was. Whether they ask for something is
 * read on the decision layer only once they agreed to what they write being read, and where that
 * reading is late, fails or is unsure they are not answered as a turn (fail closed); a bare hello
 * is read in code and never asked about. Nothing waits that holds a card, a code or a key, or that
 * is a file, a forward, a shared item or a command.
 */
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { firstWords } from "@config/settings";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import type { ChannelId } from "@core/control-plane/types";
import type { InboundMessage } from "@core/ports/channel";
import { scanForCards } from "@core/safety/card-guard";
import { holdsKey } from "@core/safety/key-guard";
import { holdsCode } from "@core/safety/otp-guard";
import { settledAt } from "@core/turn/chance";
import { isBareGreeting } from "@core/turn/intro";
import { quickThresholds } from "@core/turn/questions";
import { turnPrompts } from "@agent/lib/registry/turn";
import type { TurnSender, acceptInboundMessage } from "./inbound";
import { logFailure } from "./trace";

/** A first message's words as they wait, by when they came and until when they may. */
interface Waiting {
  readonly words: string;
  readonly messageId: string;
  readonly at: number;
  readonly until: number;
  /**
   * Takes them out of memory at `until` whatever else happens (SXS3-4): before it, the words of
   * someone who never tapped Agree stayed until a restart or 2,000 later strangers. Unref'd, so
   * it never keeps the process up.
   */
  readonly timer: ReturnType<typeof setTimeout>;
}

/** First messages waiting, by channel and subject hash: this process's memory, never stored. */
const waitingWords = new Map<string, Waiting>();

const keyOf = (channel: string, subject: string) =>
  `${channel}\u0000${subject}`;

/** Their words out of memory, and the timer that would have taken them. */
function dropWaiting(key: string) {
  const entry = waitingWords.get(key);
  if (entry === undefined) return;
  clearTimeout(entry.timer);
  waitingWords.delete(key);
}

/** Up to `most` characters, cut at a word where it has to be cut. */
function cutAtWord(words: string, most: number) {
  if (words.length <= most) return words;
  const cut = words.slice(0, most + 1);
  const end = cut.lastIndexOf(" ");
  return (end > 0 ? cut.slice(0, end) : words.slice(0, most)).trimEnd();
}

/**
 * The words of a first message that may wait, or none: their own typed words, with nothing
 * attached, forwarded or shared, no command, and nothing a card, code or key guard would hold.
 */
export function waitingWordsOf(message: InboundMessage) {
  if (
    message.forwarded === true ||
    message.attachments.length > 0 ||
    message.shared !== undefined
  ) {
    return undefined;
  }
  const words = message.text.trim();
  if (words === "" || words.startsWith("/")) return undefined;
  if (
    scanForCards(words).verdict !== "clean" ||
    holdsCode(words) ||
    holdsKey(words)
  ) {
    return undefined;
  }
  return cutAtWord(words, firstWords.mostChars);
}

/** What waits for them, where it may still; one past its time goes now, should its timer be late. */
function stillWaiting(key: string, now: number) {
  const entry = waitingWords.get(key);
  if (entry !== undefined && entry.until <= now) {
    dropWaiting(key);
    return undefined;
  }
  return entry;
}

/**
 * Their first message's words wait while they are asked in, where it is one that may. Called for
 * the message that opened their way in, with no row before it, so what waits is always that
 * message's and never one left from a way in long gone; one after it waits for nothing.
 */
export function keepFirstWordsOf(input: {
  readonly channel: string;
  readonly subject: string;
  readonly message: InboundMessage;
}) {
  const key = keyOf(input.channel, input.subject);
  dropWaiting(key);
  const words = waitingWordsOf(input.message);
  if (words === undefined) return;
  const now = Date.now();
  // Held to a number, the oldest going first, so a flood of strangers holds little.
  while (waitingWords.size >= firstWords.mostWaiting) {
    const oldest = waitingWords.keys().next();
    if (oldest.done === true) break;
    dropWaiting(oldest.value);
  }
  const sent = Date.parse(input.message.occurredAt);
  const timer = setTimeout(() => {
    // Only these words: a later first message under the same key has a timer of its own.
    if (waitingWords.get(key)?.timer === timer) waitingWords.delete(key);
  }, firstWords.keptMs);
  timer.unref();
  waitingWords.set(key, {
    words,
    messageId: input.message.message.messageId,
    at: Number.isFinite(sent) ? sent : now,
    until: now + firstWords.keptMs,
    timer,
  });
}

/** Their first words go unanswered: turned away, stopped, or under age (SXS2-8). */
export function forgetFirstWords(channel: string, subject: string) {
  dropWaiting(keyOf(channel, subject));
}

const asksArtifact = "question/first-words.asks";
const asksId = "first_message_asks";
/** Stable per question set, never per person. */
const asksCacheKey = "first-words-asks-v1";

/**
 * Whether their first message asks for something: a question, something to do or what they need.
 * A bare hello is read in code and never asked about; anything else once on the decision layer,
 * and only a clear yes counts (fail closed). They agreed to what they write being read before this.
 */
async function asksForSomething(
  words: string,
  where: {
    readonly market: string;
    readonly channel: ChannelId;
    readonly subject: string;
  }
) {
  if (isBareGreeting(words)) return false;
  try {
    // A registry this process cannot read is a reading that failed: nothing is answered.
    const prompts = await turnPrompts({ market: where.market });
    const questions = [asDecideQuestion(prompts.question(asksArtifact))];
    const result = await productionComposition
      .stackFor(where.market)
      .llm.decide(
        {
          route: "triage",
          family: "message",
          channel: where.channel,
          input: [{ role: "user", content: [{ type: "text", text: words }] }],
          questions,
          oneJudgment: questions,
          promptCacheKey: prompts.cacheKeyOf(asksCacheKey, [asksArtifact]),
        },
        {
          market: where.market,
          signal: AbortSignal.timeout(firstWords.askMs),
          correlationHash: where.subject,
        }
      );
    return (
      settledAt(
        result.answers.find(({ id }) => id === asksId),
        { yesFrom: quickThresholds.yes, noBelow: quickThresholds.no }
      ) === "yes"
    );
  } catch (cause) {
    logFailure("first words read", cause);
    return false;
  }
}

/**
 * Whether their first message waits and asks for something, so the welcome or the thanks for
 * their year asks nothing else first (SXS2-8). One that asks for nothing goes here.
 */
export async function answerWaits(where: {
  readonly market: string;
  readonly channel: ChannelId;
  readonly subject: string;
}) {
  const key = keyOf(where.channel, where.subject);
  const entry = stillWaiting(key, Date.now());
  if (entry === undefined) return false;
  if (await asksForSomething(entry.words, where)) return true;
  dropWaiting(key);
  return false;
}

/**
 * Their first message as the message it was, for its turn now: its words, its own message to
 * react to and quote, when it came, and who sent it as the event that let them in says, under an
 * event key of its own so it is stored and answered once.
 */
function replayOf(event: InboundMessage, waiting: Waiting): InboundMessage {
  return {
    type: "message.in",
    conversation: event.conversation,
    eventId: `first-words:${event.eventId}`,
    occurredAt: new Date(waiting.at).toISOString(),
    message: { conversation: event.conversation, messageId: waiting.messageId },
    senderId: event.senderId,
    transport: event.transport,
    text: waiting.words,
    attachments: [],
    senderName: event.senderName,
    languageCode: event.languageCode,
    countrySignal: event.countrySignal,
    marketLane: event.marketLane,
  };
}

/**
 * Their first message, taken once and answered as their first turn (SXS2-8), through the same path
 * as any message: the gate, every guard and the screen, the transcript, a turn. Run once they are
 * in and any question of their age is answered, after `answerWaits` said it asks for something.
 * Never throws.
 */
export async function answerFirstWords(input: {
  readonly door: ChannelDoor;
  /** The message that let them in, or answered their age: who they are, on which chat. */
  readonly event: InboundMessage;
  readonly subject: string;
  readonly sender: (conversationId: string) => TurnSender;
  /** The way in for any message, `acceptInboundMessage`, handed in so no module loops. */
  readonly accept: typeof acceptInboundMessage;
}) {
  const key = keyOf(input.event.conversation.channel, input.subject);
  const waiting = stillWaiting(key, Date.now());
  dropWaiting(key);
  if (waiting === undefined) return;
  try {
    const work = await input.accept({
      door: input.door,
      message: replayOf(input.event, waiting),
      sender: input.sender,
      receivedAt: Date.now(),
    });
    await work?.();
  } catch (cause) {
    logFailure("first words answered", cause);
  }
}
