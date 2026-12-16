/**
 * Counts what a person sees arrive, message by message, for each message they sent (decisions ONR1
 * to ONR12). A fake channel tells it each separate message it is asked for: every bubble of a send
 * is one, as Telegram shows it, and so is a question with buttons, a file, a voice note and a
 * link's button; a reaction on their message, typing and a placeholder are not messages, and are
 * kept apart. Taken at the channel port, after every sender and every fold. Made-up words only.
 */

/** One message that reached the person, and what it was. */
interface Arrived {
  readonly as: "text" | "ask" | "file" | "voice" | "link";
  readonly words: string;
  /** Which of their messages it answers, as marked by `from`. */
  readonly after: string;
}

/** What a fake channel calls as it is asked for each message, and what a case reads after. */
export interface MessageCount {
  /** Everything that arrived, in order. */
  readonly arrived: readonly Arrived[];
  /** Reactions placed or changed, which are not messages. */
  readonly reactions: readonly string[];
  /** Their message was just sent: what arrives from now on answers it. */
  from(label: string): void;
  /** A send of these bubbles: each one that has words is a message of its own. */
  bubbles(texts: readonly string[]): void;
  /** One message of another kind. */
  one(as: Exclude<Arrived["as"], "text">, words: string): void;
  /** A reaction on their message. */
  reacted(tone: string): void;
  /** How many messages arrived after each of their messages, by its label, in the order sent. */
  perMessage(): Readonly<Record<string, number>>;
}

export function messageCount(): MessageCount {
  let after = "(none)";
  const labels: string[] = [];
  const arrived: Arrived[] = [];
  const reactions: string[] = [];
  return {
    arrived,
    reactions,
    from(label) {
      after = label;
      labels.push(label);
    },
    bubbles(texts) {
      for (const words of texts) {
        if (words !== "") arrived.push({ as: "text", words, after });
      }
    },
    one(as, words) {
      arrived.push({ as, words, after });
    },
    reacted(tone) {
      reactions.push(tone);
    },
    perMessage() {
      return Object.fromEntries(
        labels.map((label) => [
          label,
          arrived.filter((one) => one.after === label).length,
        ])
      );
    },
  };
}
