/**
 * Another turn's words on something a job made (SXS2-P1-6): a structural check, never a word list.
 * Each other stored message of theirs in the conversation, as its own typed and heard words, is
 * looked for whole in the made text, both reduced to letters and digits, so a layout of its own (a
 * line break, a bullet, a quote mark, a link's markup) hides nothing. Not looked for (SXS2-P1-14):
 * what the job's own messages, or what it was told before them, also say, which is the job's; what
 * a page the job read also holds, which is that page's words (a name, an address, a headline), not
 * theirs; and a message too short to tell from a coincidence, which a label or a title says again
 * as easily as they did ("yes", "norway", "best coworking spaces in Bandra", "12 George Street,
 * Sydney NSW 2000"). Pure.
 *
 * On the acceptance run (42, 43, 58) a job's page printed messages of theirs it did not answer: the
 * sum asked beside the comparison, "cancel the Tokyo one", private messages read by an email job.
 * The job's record keeps its asked line off those; this keeps a longer one off everything else.
 */
import { wordsOfMessage } from "./report";

/**
 * Fewer words than this are too short to be told from a coincidence: a label, a page's title, a
 * shop's line or an address runs to about seven, and a message no longer than that is said again by
 * them as easily as by a leak (SXS2-P1-14; four, as first set, held a page back for a label that
 * was an older ask of theirs, word for word).
 */
const leastWords = 8;
/** Nor fewer letters and digits than this. */
const leastLetters = 16;

/** Letters and digits alone, in any script, lower case. */
function plainOf(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * A reader of made text for another turn's words: true where it holds one of `others` whole.
 * `others` are the stored bodies of every message of theirs the job's record does not hold, `own`
 * the bodies of those it does, and `read` the text of each page the job read on the web.
 */
export function otherTurnReader(
  others: readonly string[],
  own: readonly string[],
  read: readonly string[] = []
): (made: string) => boolean {
  const ownPlain = own.map((body) => plainOf(wordsOfMessage(body)));
  const readPlain = read.map(plainOf);
  const sought = [
    ...new Set(
      others.flatMap((body) => {
        const words = wordsOfMessage(body);
        const plain = plainOf(words);
        if (words.split(" ").length < leastWords) return [];
        if (plain.length < leastLetters) return [];
        // Said again in a message of the job's own, it is the job's words too.
        if (ownPlain.some((mine) => mine.includes(plain))) return [];
        // A page the job read holds it too: what it made may quote that page.
        if (readPlain.some((page) => page.includes(plain))) return [];
        return [plain];
      })
    ),
  ];
  return (made) => {
    if (sought.length === 0) return false;
    const held = plainOf(made);
    return sought.some((plain) => held.includes(plain));
  };
}
