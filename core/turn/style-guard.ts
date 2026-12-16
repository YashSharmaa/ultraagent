/**
 * The last thing text passes through before a person sees it. Fast models break
 * style rules, so the rules are enforced here and not only requested in a prompt.
 *
 * A person never gets a wall of text. An answer stops at a sentence once it has filled a
 * page, and what did not fit comes back as `overflow`: it stays in the transcript and in the
 * session, the person is asked whether they want the rest, and the next turn is told where
 * they stopped reading. Nothing is lost silently. A page runs on rather than leave behind an
 * exact detail someone would need, such as a phone number or a time.
 */
import { stripWorkSentinel, truncationMarker } from "../ports/llm";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { yesFrom } from "./chance";

export const bubbleLimits = {
  maxBubbles: 3,
  /** About 15 to 30 words, the target for a text message. */
  softChars: 200,
  /** A single sentence can run past the soft limit before it is split. */
  hardChars: 280,
} as const;

interface PageLimits {
  readonly maxBubbles: number;
  readonly softChars: number;
  readonly hardChars: number;
  /** Past this an answer stops at the last sentence that fits. */
  readonly softWords: number;
  /** An answer this close is sent whole, rather than asking about its last few words. */
  readonly hardWords: number;
  /** How far a page may stretch to reach an exact detail. */
  readonly detailBubbles: number;
  /** How full a bubble may get when a page stretches to reach an exact detail. */
  readonly detailChars: number;
  /** What a list they can read at a glance adds to a page's words (decision WV3). */
  readonly listWords: number;
  /** The most words one bubble holds, a link counted as one (FRS1). None: only `softChars`. */
  readonly bubbleWords?: number | undefined;
}

/**
 * The shape a reply or a hand-back is held to (FRS1, the founders' direction of 2026-11-16): at
 * most `bubbleWords` words a bubble and at most `bubbles` bubbles, with one offer or question
 * after them as its own. The numbers live in `config/settings.ts` (`bubbleCap`).
 */
export interface BubbleCap {
  readonly bubbleWords: number;
  readonly bubbles: number;
  /**
   * The most short questions a reply may end on, each a line of its own, carried after the bubbles
   * as one bubble of their own where the answer before them fits the shape (SXS2-2), and the most
   * words each may have. Left out, the shape is as it was, and a question past it waits behind
   * "Want the rest?".
   */
  readonly asks?: number | undefined;
  readonly askWords?: number | undefined;
}

/**
 * How much of an answer goes out before they are asked. `text` is what a thread can take,
 * `depth` is for someone who plainly asked for more, and `whole` is for what cannot be read
 * in part, such as a question they have to answer.
 */
const pages = {
  // A normal answer is three bubbles at most, even to reach a detail: fuller bubbles, not more
  // of them (decision WV3, from an acceptance run, where one answer took 6).
  text: {
    ...bubbleLimits,
    softWords: 80,
    hardWords: 100,
    detailBubbles: 3,
    detailChars: 340,
    listWords: 100,
  },
  depth: {
    maxBubbles: 5,
    softChars: 320,
    hardChars: 420,
    softWords: 260,
    hardWords: 300,
    detailBubbles: 7,
    detailChars: 320,
    listWords: 100,
  },
  whole: {
    ...bubbleLimits,
    maxBubbles: Number.POSITIVE_INFINITY,
    softWords: Number.POSITIVE_INFINITY,
    hardWords: Number.POSITIVE_INFINITY,
    detailBubbles: Number.POSITIVE_INFINITY,
    detailChars: bubbleLimits.softChars,
    listWords: 0,
  },
} as const satisfies Readonly<Record<string, PageLimits>>;

export type ReplyAllowance = keyof typeof pages;

/**
 * A text page held to a shape (FRS1): its bubbles, its words and its stretch for a detail all
 * within the shape, so words decide a bubble's size and not characters, and a link fits.
 */
function cappedText(cap: BubbleCap): PageLimits {
  const words = cap.bubbles * cap.bubbleWords;
  return {
    maxBubbles: cap.bubbles,
    softChars: pages.text.detailChars,
    hardChars: pages.text.detailChars,
    softWords: words,
    hardWords: words,
    detailBubbles: cap.bubbles,
    detailChars: pages.text.detailChars,
    listWords: 0,
    bubbleWords: cap.bubbleWords,
  };
}

/**
 * Someone plainly asking for more than a text. "Everything about black holes" is a broad
 * question and not this: it gets the short answer and a way to go further.
 */
const depthRequests =
  /\bin[- ]depth\b|\bin (?:\w+ )?details?\b|\bdetailed\b|\bstep[- ]by[- ]step\b|\b(?:long|full|longer) version\b|\bdeep[- ]dive\b|\bgo deep(?:er)?\b|\bwalk me through\b|\bthorough(?:ly)?\b|\bcomprehensive\b|\bat length\b|\bdon(?:'|\u2019)?t (?:hold back|summari[sz]e)\b|\b\d+\s?(?:words|paragraphs|pages)\b|\bessay\b|\b(?:write|draft|compose)\b(?: me| up)? (?:an?|the|my) \b|\bdetail (?:me|mein|main|se)\b|\bvistar\b|\u0935\u093f\u0938\u094d\u0924\u093e\u0930|\u0935\u093f\u0938\u094d\u0924\u0943\u0924/iu;

export function asksForDepth(words: string) {
  return depthRequests.test(words);
}

const wordSegments = new Intl.Segmenter(undefined, { granularity: "word" });

/** Words as a person reads them, in any script, including ones written without spaces. */
export function wordsIn(text: string) {
  let count = 0;
  for (const segment of wordSegments.segment(text)) {
    if (segment.isWordLike) count += 1;
  }
  return count;
}

/** An address, as it stands in text: read as one word, however many parts it has. */
const anAddress = () => /https?:\/\/\S+/gu;

/**
 * Words as a person reads them in a bubble (FRS1): as `wordsIn`, with a link one word, since
 * a web address is one thing to tap and not four words to read.
 */
export function wordsShownIn(text: string) {
  return wordsIn(text.replaceAll(anAddress(), "link"));
}

export interface ComposedBubbles {
  readonly bubbles: readonly string[];
  /** What did not fit, for the next turn to know about. Never sent. */
  readonly overflow?: string;
}

/** A source in brackets at the end of a sentence reads as noise in a text message. */
function dropCitations(text: string) {
  return text
    .replaceAll(/\s*\(\s*\[[^\]\n]*\]\(https?:[^)\s]+\)\s*\)/gu, "")
    .replaceAll(/\s*\(\s*[\w.-]+\.[a-z]{2,}\s+https?:\S+\s*\)/gu, "")
    .replaceAll(
      /(https?:\/\/[^\s?]+)\?utm_source=[\w.-]+(?:&(\S*))?/gu,
      (_match, address: string, rest: string | undefined) =>
        rest ? `${address}?${rest}` : address
    )
    .replaceAll(/&utm_source=[\w.-]+/gu, "");
}

/**
 * The private-use marks round a lifted piece's place while the formatting rules run: one before its
 * number, and after it one that says what it is, a code span's words or an address. A mark of
 * emphasis right after an address opens nothing, as one right after its own last letter would not,
 * so two links on one line that each end in "_" keep theirs (C3's cold check).
 */
const liftOpen = "\u{E000}";
const codeClose = "\u{E001}";
const addressClose = "\u{E002}";
/** Where a lifted piece stands. Made per call: a global pattern keeps where it got to. */
const liftedAt = () => /\u{E000}(\d{1,6})[\u{E001}\u{E002}]/gu;

/**
 * What an address in a sentence is taken not to end in: a run of the marks that close an emphasis
 * and of the punctuation, brackets and quotes round them, as GFM leaves trailing marks and
 * punctuation out of a bare address. The run stays in the words, outside the address, so bold or
 * italic closed right after it still goes, whatever follows the marks ("**Book here: <link>**."
 * keeps only its full stop), and marks the rules pair with nothing stay where they were, byte for
 * byte (C3's cold check).
 */
const addressNeverEndsIn = /[*_~.,;:!?'")\]]+$/u;

/**
 * Words the formatting rules must never touch, lifted out while they run and put back after, byte
 * for byte (C3): an address, whose own `__` and `*` runs read as bold or italic (the acceptance run's
 * Google Flights link lost four of `CP_______wGY`'s underscores and opened an empty search), and a
 * code span's own words. An address runs to the next space or lifted piece, so a code span right
 * after it is lifted as its own, and what it never ends in (`addressNeverEndsIn`) is left to the
 * rules, so marks wrapped round it, or round words that end in it, still go.
 */
function liftedOut(text: string) {
  const kept: string[] = [];
  const keep = (words: string, close: string) => {
    kept.push(words);
    return `${liftOpen}${String(kept.length - 1)}${close}`;
  };
  const lifted = text
    // The marks that stand for a lifted piece never come from outside.
    .replaceAll(/[\u{E000}-\u{E002}]/gu, "")
    .replaceAll(/`([^`\n]+)`/gu, (_match, words: string) =>
      keep(words, codeClose)
    )
    .replaceAll(/https?:\/\/[^\s\u{E000}-\u{E002}]+/gu, (found) => {
      const after = addressNeverEndsIn.exec(found)?.[0] ?? "";
      const address = found.slice(0, found.length - after.length);
      return `${keep(address, addressClose)}${after}`;
    });
  return {
    lifted,
    putBack: (formatted: string) =>
      formatted.replaceAll(
        liftedAt(),
        (_match, at: string) => kept[Number(at)] ?? ""
      ),
  };
}

function stripMarkdown(text: string) {
  const { lifted, putBack } = liftedOut(
    text
      // Code fences keep their contents and lose the fence.
      .replaceAll(/^```[^\n]*$/gmu, "")
      // An image or a link becomes its label and address, so the address survives.
      .replaceAll(/!?\[([^\]\n]*)\]\(([^)\s]+)\)/gu, (_match, label, url) =>
        label ? `${String(label)} ${String(url)}` : String(url)
      )
  );
  return putBack(
    lifted
      .replaceAll(/^\s{0,3}#{1,6}\s+/gmu, "")
      .replaceAll(/^\s{0,3}>\s?/gmu, "")
      .replaceAll(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gmu, "")
      // A list stays a list a person can read: numbers as written, any other marker a bullet.
      .replaceAll(/^[ \t]*[-*+\u2022][ \t]+/gmu, "\u2022 ")
      .replaceAll(/^[ \t]*(\d{1,3})[.)][ \t]+/gmu, "$1. ")
      // A mark right after an address opens nothing (`addressClose`).
      .replaceAll(/(?<!\u{E002})(\*\*|__)([^\n]+?)\1/gu, "$2")
      .replaceAll(/(?<![\w*\u{E002}])\*([^*\n]+)\*(?![\w*])/gu, "$1")
      .replaceAll(/(?<![\w_\u{E002}])_([^_\n]+)_(?![\w_])/gu, "$1")
      .replaceAll(/^\s*\|(.+)\|\s*$/gmu, (_match, row) =>
        String(row)
          .split("|")
          .map((cell) => cell.trim())
          .join(", ")
      )
      .replaceAll(/^(?:[\s,:-]+)$/gmu, "")
  );
}

/**
 * A dash as a reply says it: a range's keeps its meaning as a hyphen, any other is a comma. Every
 * bubble and full answer is said this way (`composeBubbles`, `composeFull`), and a check of a
 * reply's words reads them this way too (`withTotalsReadded`, the cold check of RPL6).
 */
export function replaceDashes(text: string) {
  return (
    text
      // A range keeps its meaning with a hyphen, and a time with am or pm is still a range.
      .replaceAll(/(\d(?:\s?[ap]\.?m\.?)?)\s*[–—]\s*(\d)/giu, "$1-$2")
      .replaceAll(/\s*[–—]\s*/gu, ", ")
      .replaceAll(/, ,/gu, ",")
  );
}

/** A closed `<thinking>` block, wherever it stands. */
const thinkingBlock = () => /<thinking\b[^>]*>[\s\S]*?<\/thinking\s*>/giu;
/** One left open at the very start runs to the end: all of it was thinking. */
const openThinking = /^\s*<thinking\b[^>]*>[\s\S]*$/iu;
/** A close with nothing open before it closes everything ahead of it. */
const strayThinkingClose = /^[\s\S]*?<\/thinking\s*>/iu;

/**
 * A model's thinking that leaked into what it wrote, as a `<thinking>` block, taken out whole and
 * never said (the EQ round, section 2.4). It can only happen on a route whose thinking is off and
 * writes one anyway, and the EQ battery fails any reply that shows one. `leaked` is for the count
 * (`eq.trim`, kind `leak`).
 */
export function withoutLeakedThinking(text: string) {
  if (!/<\/?thinking\b/iu.test(text)) return { text, leaked: false };
  const left = text
    .replaceAll(thinkingBlock(), "")
    .replace(openThinking, "")
    .replace(strayThinkingClose, "");
  return left === text
    ? { text, leaked: false }
    : { text: left.trim(), leaked: true };
}

/** The sentinel is the model wrapper's to catch. This is the guard behind that guard. */
function stripControlTokens(text: string) {
  return stripWorkSentinel(
    withoutLeakedThinking(text.replaceAll(truncationMarker, "")).text
  );
}

function normalize(text: string) {
  return (
    text
      .replaceAll(/\r\n?/gu, "\n")
      .replaceAll(/[ \t]+/gu, " ")
      .replaceAll(/ ?\n ?/gu, "\n")
      // A blank line is how a draft or a list keeps its paragraphs, so it stays one blank line (W33,
      // ruling R14): S14's and S26's drafts were written in paragraphs and arrived as one block.
      .replaceAll(/\n{3,}/gu, "\n\n")
      .trim()
  );
}

/** What has to stay in one piece: an address, or words in quotes that someone will copy. */
const keptWhole = () =>
  /https?:\/\/\S+|\u201c[^\u201d]{1,2000}\u201d|"[^"]{40,2000}"/gu;

/** Split into sentences, in any script that marks them, without breaking a decimal. */
function sentencesOf(line: string) {
  return line
    .split(
      /(?<=[.!?\u0964\u0965\u061f])\s+(?=\S)|(?<=[\u3002\uff01\uff1f])\s*(?=\S)/u
    )
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Break one sentence that is too long at spaces. An address or a quote stays whole. */
function wrapLong(
  sentence: string,
  limits: PageLimits,
  plain: (masked: string) => string
): readonly string[] {
  const most = limits.bubbleWords;
  const over = (text: string) =>
    plain(text).length > limits.softChars ||
    (most !== undefined && wordsShownIn(plain(text)) > most);
  if (
    plain(sentence).length <= limits.hardChars &&
    (most === undefined || wordsShownIn(plain(sentence)) <= most)
  ) {
    return [sentence];
  }
  const pieces: string[] = [];
  let current = "";
  // Held to a shape, a run with no spaces in it (Chinese, Japanese or Thai, or words joined by a
  // slash) is cut at its own words, since a space is not there to cut at (F3Y5). A piece cut out
  // of a run joins the one before it with nothing between, as it stood.
  const tokens = sentence
    .split(" ")
    .flatMap((word) =>
      most !== undefined &&
      !word.includes("\uE000") &&
      wordsShownIn(word) > most
        ? atWords(word, most).map((text, at) => ({ text, spaced: at === 0 }))
        : [{ text: word, spaced: true }]
    );
  for (const { text: word, spaced } of tokens) {
    const next = current ? `${current}${spaced ? " " : ""}${word}` : word;
    if (current && over(next)) {
      pieces.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

/** One run of text with no spaces, cut into pieces of at most `most` words each (F3Y5). */
function atWords(run: string, most: number): readonly string[] {
  const pieces: string[] = [];
  let current = "";
  let count = 0;
  for (const segment of wordSegments.segment(run)) {
    if (segment.isWordLike && count === most) {
      pieces.push(current);
      current = "";
      count = 0;
    }
    current += segment.segment;
    if (segment.isWordLike) count += 1;
  }
  if (current) pieces.push(current);
  return pieces;
}

interface Unit {
  readonly text: string;
  /** A whole line the model wrote, which is how it says "this is its own message". */
  readonly isLine: boolean;
  /** A blank line stood before it, so where it shares a bubble it keeps that paragraph (W33). */
  readonly afterBlank?: boolean | undefined;
  /** A numbered or bulleted list, with the line that leads into it, kept in one bubble. */
  readonly isList?: true;
  /**
   * Lines that a line ending ":" led into, kept with it in one bubble until a blank line (OS-1):
   * a breakdown's figures, the facts after "Here's what I found:".
   */
  readonly isBlock?: true;
  /**
   * A draft written for someone (E4, OS-3): a letter from its greeting to the name under its
   * sign-off, or words in quotes to copy. One bubble with its paragraphs, never joined to a
   * lead-in or anything after it, and never cut.
   */
  readonly isDraft?: true;
  /** The first piece of a line cut at its sentences: where it joins a block, it starts a line. */
  readonly opensLine?: true;
}

/** A line of a list, as `stripMarkdown` leaves one: "1. " or "• " in front. */
const listItem = /^(?:\d{1,3}\.|\u2022) \S/u;
/**
 * A line that leads into what follows it, such as "Five things are off:", written with a plain or
 * a full-width colon, or ":-" as Indian English writes it (OX9).
 */
const leadsIn = /(?::-?|\uff1a)$/u;
/** A line that asks: the one question or offer after a reply's pieces, a bubble of its own. */
const asks = /[?\u061f\uff1f]$/u;
/** A line left open on a comma, such as a greeting or a sign-off: it goes with the line after it. */
const leftOpen = /[,\u060c\uff0c]$/u;

/**
 * A list goes out as one bubble, numbers and all, with the line that leads into it: five
 * findings in five bubbles read as five messages, where one reads as one (decision WV3). So do
 * the plain lines a line ending ":" leads into, up to a blank line, a line that leads into lines of
 * its own, or a question (OS-1: a fee's three yearly lines went as three bubbles, S12). A line
 * left open on a comma takes the line after it, so a greeting or a sign-off never stands alone.
 * All of it by the shape of the lines, never by what they say, and held to a shape only while it
 * fits one bubble. A draft is never joined to anything (E4).
 */
function withListsWhole(
  units: readonly Unit[],
  most?: number
): readonly Unit[] {
  const out: Unit[] = [];
  for (const unit of units) {
    const last = out.at(-1);
    const item = unit.isLine && listItem.test(unit.text);
    // Held to a shape, a list goes whole only while it fits one bubble, and on at an item (FRS1).
    const fits =
      most === undefined ||
      (last !== undefined &&
        wordsShownIn(`${last.text}\n${unit.text}`) <= most);
    const joinable =
      last !== undefined && last.isDraft !== true && unit.isDraft !== true;
    // What a line ending ":" leads into: plain lines, or the next piece of one, before a blank line.
    // A blank line ends what a lead-in leads into, but not the one straight after the lead-in line
    // itself: "Here's the breakdown:", a blank line, then its lines, is one piece (OX9).
    const straightAfterLeadIn =
      last?.isLine === true &&
      last.isBlock !== true &&
      last.isList !== true &&
      leadsIn.test(last.text);
    const leadsOn =
      joinable &&
      fits &&
      !item &&
      (unit.afterBlank !== true || straightAfterLeadIn) &&
      !asks.test(unit.text) &&
      !(unit.isLine && leadsIn.test(unit.text)) &&
      last.isList !== true &&
      (last.isBlock === true || (last.isLine && leadsIn.test(last.text)));
    if (item && last?.isList && fits && joinable) {
      out[out.length - 1] = { ...last, text: joinUnits(last.text, unit) };
    } else if (
      item &&
      last?.isLine &&
      last.isBlock !== true &&
      (leadsIn.test(last.text) ||
        (last.isList !== true && isTitle(last.text))) &&
      fits &&
      joinable
    ) {
      out[out.length - 1] = {
        text: joinUnits(last.text, unit),
        isLine: true,
        isList: true,
        afterBlank: last.afterBlank,
      };
    } else if (leadsOn) {
      out[out.length - 1] = {
        text: joinLines(last.text, unit),
        isLine: true,
        isBlock: true,
        afterBlank: last.afterBlank,
      };
    } else if (
      joinable &&
      fits &&
      (unit.isLine || unit.opensLine === true) &&
      last.isList !== true &&
      leftOpen.test(last.text)
    ) {
      out[out.length - 1] = {
        ...last,
        text: joinLines(last.text, unit),
        isLine: true,
      };
    } else if (item) {
      out.push({
        text: unit.text,
        isLine: true,
        isList: true,
        afterBlank: unit.afterBlank,
      });
    } else {
      out.push(unit);
    }
  }
  return out;
}

/** Few enough words to be a greeting or a sign-off line: "Dear Ms. Okafor,", "Warm regards,". */
const shortLineWords = 6;
/** Few enough to be the name under a sign-off, or a slot for one: "Noor", "[Your name]". */
const nameLineWords = 4;
/** A header line of a draft: a short label, a colon and its value, as "To: …" or "Subject: …". */
const headerLine = /^[^\s:]{1,24}:\s\S/u;
/** What ends a sentence or leaves a line open, in the scripts a reply is written in. */
const endsASentence = /[.!?;,،，।؟。…]$/u;

/**
 * A title over what follows it: a line of a few words that ends no sentence, such as "Steps" or
 * "Done this week", by its shape alone (QM3). It goes with the list under it, as a line ending ":"
 * does, so a title over a list is never a bubble of its own.
 */
function isTitle(line: string) {
  const words = wordsIn(line);
  return (
    words > 0 &&
    words <= nameLineWords &&
    !listItem.test(line) &&
    !headerLine.test(line) &&
    !endsASentence.test(line)
  );
}

/**
 * A draft in quotes goes as one piece with its header lines ("To: …", "Subject: …") just over it
 * (QM3): one held in quotes is one line, so `letterRanges` never saw its headers, and an email
 * came as To beside the lead-in, then Subject alone, then its body. A letter's own headers come
 * with it already. Nothing but header lines is taken, and a lead-in stays apart (E4).
 */
function withDraftHeads<
  T extends {
    readonly line: string;
    readonly afterBlank: boolean;
    readonly draft: boolean;
  },
>(pieces: readonly T[], plain: (masked: string) => string) {
  const out: (T | { line: string; afterBlank: boolean; draft: boolean })[] = [];
  for (const piece of pieces) {
    const before = (back: number) => out[out.length - 1 - back];
    let take = 0;
    while (piece.draft) {
      const head = before(take);
      if (
        head === undefined ||
        head.draft ||
        !headerLine.test(plain(head.line))
      )
        break;
      take += 1;
    }
    if (take === 0) {
      out.push(piece);
      continue;
    }
    const heads = out.splice(out.length - take, take);
    out.push({
      line: [...heads, piece]
        .map(({ line, afterBlank }, at) =>
          at === 0 ? line : `${afterBlank ? "\n\n" : "\n"}${line}`
        )
        .join(""),
      afterBlank: heads[0]?.afterBlank ?? piece.afterBlank,
      draft: true,
    });
  }
  return out;
}

/**
 * The lines of a letter written for someone, by their shape alone (E4, OS-3): a short line left open
 * on a comma (the greeting), body lines, and a short line left open on a comma (the sign-off) whose
 * next line is short and no sentence (the name, or a slot for it) or which ends the reply. The header
 * lines just above the greeting, such as "To:" and "Subject:", go with it. Each is [first, last].
 */
function letterRanges(lines: readonly string[]) {
  const ranges: (readonly [number, number])[] = [];
  const short = (line: string | undefined, most: number) =>
    line !== undefined && wordsIn(line) > 0 && wordsIn(line) <= most;
  const opens = (line: string | undefined) =>
    short(line, shortLineWords) && leftOpen.test(line ?? "");
  const isName = (line: string | undefined) =>
    short(line, nameLineWords) &&
    !/[.!?:;,\u060c\uff0c\u0964\u061f\u3002]$/u.test(line ?? "");
  let at = 0;
  while (at < lines.length) {
    const body = lines[at + 1];
    if (!opens(lines[at]) || body === undefined || leftOpen.test(body)) {
      at += 1;
      continue;
    }
    let end = -1;
    for (let next = at + 2; next < lines.length && end === -1; next += 1) {
      const after = lines[next + 1];
      if (!opens(lines[next])) {
        // A sign-off with no comma ("Thanks", "धन्यवाद") counts only as the reply's last two lines,
        // with the name under it (OX9).
        if (
          next + 2 === lines.length &&
          isName(lines[next]) &&
          wordsIn(lines[next] ?? "") <= 2 &&
          isName(after)
        ) {
          end = next + 1;
        }
        continue;
      }
      if (after === undefined) end = next;
      else if (isName(after)) end = next + 1;
    }
    // A title or a second line of the signature under the name, where it ends the reply (OX9).
    if (
      end !== -1 &&
      end + 2 === lines.length &&
      isName(lines[end]) &&
      isName(lines[end + 1])
    ) {
      end += 1;
    }
    if (end === -1) {
      at += 1;
      continue;
    }
    let start = at;
    while (start > 0 && headerLine.test(lines[start - 1] ?? "")) start -= 1;
    ranges.push([start, end] as const);
    at = end + 1;
  }
  return ranges;
}

/**
 * A bracketed slot a model leaves for a value it does not have, such as "[Your name]": words only,
 * so a numbered reference, an address or a time in brackets is never one.
 */
const slot = String.raw`[*_]{0,2}\[[^\[\]\n\d/:.@]{1,40}\][*_]{0,2}`;
/** A slot on a line of its own. */
const slotLine = new RegExp(String.raw`^\s*${slot}\s*$`, "u");
/** A short sign-off left open on a comma with a slot after it on the same line: "Best, [Name]". */
const slotAfterSignOff = new RegExp(
  String.raw`^(\s*[^\n\[\]]{1,40}?[,\u060c\uff0c])\s*${slot}\s*$`,
  "u"
);

/** Whether a reply has a slot where a letter's name goes. Cheap, so a caller reads a name only then. */
export function hasNameSlot(text: string) {
  return withSenderName(text, undefined) !== text;
}

/**
 * A letter's name slot filled by code (E4, OS-3): a bracketed slot where the name under a sign-off
 * stands, found by where it stands and never by what the brackets say, so "[Your name]", "[आपका नाम]"
 * and "[Nombre]" are all one case. With their name it becomes their name; with none known, the slot
 * goes, and its line with it. Any other bracket is left as it is.
 *
 * Where it stands (OX5): right under a short line left open on a comma, with only other slots
 * under it until a blank line or the end, so it closes its letter. A slot under a greeting, or one
 * in the body with the letter going on below it ("[Event details]" then "See you there,"), is the
 * body the model left open and is never a name, filled or dropped. Further slots of a signature
 * block ("[Your phone number]") stay for them to fill. A reply where more than one letter closes on
 * a slot is left as written, every slot kept (OG7).
 */
export function withSenderName(text: string, name: string | undefined) {
  const lines = text.split("\n");
  const signedBefore = (at: number) => {
    for (let back = at - 1; back >= 0; back -= 1) {
      const line = (lines[back] ?? "").trim();
      if (line === "") continue;
      return (
        leftOpen.test(line) &&
        wordsIn(line) > 0 &&
        wordsIn(line) <= shortLineWords
      );
    }
    return false;
  };
  /** Nothing but slots under it until a blank line or the end: the letter ends here. */
  const endsLetter = (at: number) => {
    for (let next = at + 1; next < lines.length; next += 1) {
      const line = lines[next] ?? "";
      if (line.trim() === "") return true;
      if (!slotLine.test(line)) return false;
    }
    return true;
  };
  const closing = lines.map((line, at) => {
    if (slotLine.test(line) && signedBefore(at) && endsLetter(at)) {
      return { own: true, signOff: "" };
    }
    const inline = slotAfterSignOff.exec(line);
    return inline &&
      wordsIn(inline[1] ?? "") <= shortLineWords &&
      endsLetter(at)
      ? { own: false, signOff: inline[1] ?? "" }
      : undefined;
  });
  // More than one letter closes here (theirs, and one for someone else to sign): one reading of
  // whose letter it is cannot say whose name goes under which, so every slot stays (OG7).
  if (closing.filter((found) => found !== undefined).length > 1) return text;
  const out: string[] = [];
  for (const [at, line] of lines.entries()) {
    const found = closing[at];
    if (found === undefined) out.push(line);
    else if (found.own) {
      if (name !== undefined) out.push(name);
    } else {
      out.push(
        name === undefined ? found.signOff : `${found.signOff}\n${name}`
      );
    }
  }
  return out.join("\n");
}

/**
 * The question's words and its line are the prompt registry's (`config/prompts/question/
 * signs-as-them.md`, a tunable seed): batch 0's one artifact moved end to end, read from the turn's
 * view, so a founder can change the wording live while the line moves by deploy only (D9).
 */
export const signsAsThemArtifact = "question/signs-as-them";

/**
 * Asked only where a letter's name slot stands (OX5): whether the person we are talking to is the
 * one who signs it. A letter drafted for someone else to sign ("a note my mother can send her
 * landlord") has the same slot in the same place, and their name under it would be wrong.
 */
export function signsAsThemQuestion(prompts: RegistryView): DecideQuestion {
  return asDecideQuestion(prompts.question(signsAsThemArtifact));
}

/**
 * A clear yes only: unsure, late or failed leaves the slot as the model wrote it, and so does a seed
 * with no line, which no answer can clear.
 */
export function signsAsThem(
  answers: readonly DecideAnswer[],
  prompts: RegistryView
) {
  const question = prompts.question(signsAsThemArtifact).terms;
  const from = prompts.threshold(signsAsThemArtifact, "yesFrom");
  return from !== undefined && yesFrom(answers, question.questionId, from);
}

/**
 * Stable per question set, never per person (`DecideRequest.promptCacheKey`), and a key of its own
 * once a founder's version of the wording serves.
 */
export function signsAsThemCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("signs-as-them-v1", [signsAsThemArtifact]);
}

/** The units a bubble is built from: lines, then sentences when a line is long. */
function unitsOf(text: string, limits: PageLimits): readonly Unit[] {
  const held: string[] = [];
  const most = limits.bubbleWords;
  const masked = text.replaceAll(keptWhole(), (span) => {
    // Held to a shape, a quote longer than a bubble cannot stay whole: it is cut at its words
    // like any sentence, or one bubble would carry all of it (F3Y5). An address is one word.
    if (most !== undefined && wordsShownIn(span) > most) return span;
    held.push(span);
    return `\uE000${String(held.length - 1)}\uE000`;
  });
  const plain = (part: string) =>
    part.replaceAll(/\uE000(\d+)\uE000/gu, (_match, index) => {
      return held[Number(index)] ?? "";
    });
  // A blank line splits like any line break, so it never makes an empty bubble, and the line
  // after it remembers it (W33).
  const lines = masked
    .split("\n")
    .flatMap((line, at, all) =>
      line === "" ? [] : [{ line, afterBlank: at > 0 && all[at - 1] === "" }]
    );
  // Words in quotes to copy are a draft of their own (E4); an address held whole is not.
  const quoted = (line: string) =>
    [...line.matchAll(/\uE000(\d+)\uE000/gu)].some(
      (found) => !/^https?:/u.test(held[Number(found[1])] ?? "")
    );
  // A letter goes as one piece with its paragraphs, whatever its length (E4, OS-3).
  const letters = letterRanges(lines.map(({ line }) => plain(line)));
  const pieces = withDraftHeads(
    lines.flatMap((entry, at) => {
      const range = letters.find(([first, last]) => at >= first && at <= last);
      if (range === undefined) return [{ ...entry, draft: quoted(entry.line) }];
      if (range[0] !== at) return [];
      const letter = lines
        .slice(range[0], range[1] + 1)
        .map(({ line, afterBlank: blank }, index) =>
          index === 0 ? line : `${blank ? "\n\n" : "\n"}${line}`
        )
        .join("");
      return [{ line: letter, afterBlank: entry.afterBlank, draft: true }];
    }),
    plain
  );
  return withListsWhole(
    pieces.flatMap(({ line, afterBlank, draft }): readonly Unit[] => {
      if (draft) {
        return [{ text: plain(line), isLine: true, afterBlank, isDraft: true }];
      }
      // An item of a list is read as one, however long, so it is never cut at a sentence; held
      // to a shape, only while it fits one bubble (FRS1).
      const fitsWords = most === undefined || wordsShownIn(plain(line)) <= most;
      if (
        fitsWords &&
        (plain(line).length <= limits.softChars || listItem.test(plain(line)))
      ) {
        return [{ text: plain(line), isLine: true, afterBlank }];
      }
      return sentencesOf(line)
        .flatMap((sentence) => wrapLong(sentence, limits, plain))
        .map((part, at): Unit => {
          // A list item cut to fit starts its own line still.
          const isLine = at === 0 && listItem.test(plain(line));
          return at === 0
            ? { text: plain(part), isLine, afterBlank, opensLine: true }
            : { text: plain(part), isLine, afterBlank: false };
        });
    }),
    most
  );
}

/**
 * What goes on a phone and what someone would have to go back for: a link, an address for
 * mail, a phone number or a long reference, a price, a time, a date, or a code. A year in a
 * history lesson is not one of these.
 */
const detailWhateverItsCase =
  /https?:\/\/|[\w.+-]+@[\w-]+\.\w|[$\u20ac\u00a3\u20b9\u00a5]\s?\d|\b(?:rs\.?|inr|usd|eur|gbp)\s?\d|\d\s?(?:rs|rupees|dollars|euros|pounds)\b|\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b|\b\d{1,2}:\d{2}\b|\b\d{1,2}\s(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\b(?:jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s\d{1,2}\b|\b(?:gate|platform|seat|room|terminal|pnr|code|booking|reference|ref)\b(?:\s+is)?[\s:#]+[a-z]?\d/iu;
/** A flight or a train, or a booking code, in the capitals it is written in. */
const detailInCapitals =
  /\b[A-Z]{1,3}\s?\d{3,5}\b|\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{5,}\b/u;
/** Long enough to be someone's number, and not a span of years. */
const digitRun = () => /\+?\d[\d ().-]{6,}\d/gu;
const digitsInANumber = 9;

function holdsPhoneNumber(text: string) {
  return (text.match(digitRun()) ?? []).some(
    (run) => run.replaceAll(/\D/gu, "").length >= digitsInANumber
  );
}

function holdsExactDetail(text: string) {
  return (
    detailWhateverItsCase.test(text) ||
    detailInCapitals.test(text) ||
    holdsPhoneNumber(text)
  );
}

/** How many units fit on a page by how much there is to read. */
function pageEnd(units: readonly Unit[], limits: PageLimits) {
  const wordsOfUnit = limits.bubbleWords === undefined ? wordsIn : wordsShownIn;
  const counts = units.map((unit) => wordsOfUnit(unit.text));
  const total = counts.reduce((sum, count) => sum + count, 0);
  // A list is read at a glance, so a page that holds one holds a little more.
  const more = units.some((unit) => unit.isList) ? limits.listWords : 0;
  if (total <= limits.hardWords + more) return units.length;
  let words = 0;
  let end = 0;
  for (const [at, count] of counts.entries()) {
    // A draft after at most a line that leads into it goes whole on the page (E4).
    const draftUp = units[at]?.isDraft === true && end <= 1;
    if (end > 0 && !draftUp && words + count > limits.softWords + more) break;
    words += count;
    end += 1;
  }
  return end;
}

/** As `joinUnits`, where the first piece of a line cut at its sentences still starts a line. */
function joinLines(left: string, right: Unit) {
  return right.opensLine === true && right.afterBlank !== true
    ? `${left}\n${right.text}`
    : joinUnits(left, right);
}

function joinUnits(left: string, right: Unit) {
  const between = right.afterBlank ? "\n\n" : right.isLine ? "\n" : " ";
  return `${left}${between}${right.text}`;
}

/**
 * Fill bubbles in order. Separate lines stay separate bubbles while they fit in
 * the limit, because a line break is how a model says "these are two messages".
 */
function fill(
  units: readonly Unit[],
  limits: Pick<PageLimits, "softChars" | "bubbleWords">,
  maxBubbles: number
) {
  const bubbles: string[] = [];
  let index = 0;
  while (index < units.length && bubbles.length < maxBubbles) {
    const opened = units[index];
    let bubble = opened?.text ?? "";
    index += 1;
    const remainingSlots = maxBubbles - bubbles.length - 1;
    while (index < units.length) {
      const next = units[index];
      if (!next) break;
      // A draft is a bubble of its own, to copy as it is (E4).
      if (next.isDraft === true || opened?.isDraft === true) break;
      const unitsLeft = units.length - index;
      // Keep a line as its own bubble if there is room for everything after it.
      // A paragraph is a line too, though its first sentence was cut from a long one (W33).
      const startsALine = next.isLine || next.afterBlank === true;
      if (startsALine && unitsLeft <= remainingSlots) break;
      const merged = joinUnits(bubble, next);
      if (merged.length > limits.softChars) break;
      if (
        limits.bubbleWords !== undefined &&
        wordsShownIn(merged) > limits.bubbleWords
      ) {
        break;
      }
      bubble = merged;
      index += 1;
    }
    bubbles.push(bubble);
  }
  return { bubbles, sent: index };
}

function pack(text: string, limits: PageLimits) {
  return packUnits(unitsOf(text, limits), limits);
}

/**
 * A question a shaped reply may end on and carry apart (SXS2-2): a short line of its own that asks,
 * in any script's mark, and not a draft, a list or a block, which keep their own shape. By its
 * shape alone, never by what it says.
 */
function isShortAsk(unit: Unit, most: number) {
  return (
    unit.isLine &&
    unit.isDraft !== true &&
    unit.isList !== true &&
    unit.isBlock !== true &&
    !unit.text.includes("\n") &&
    asks.test(unit.text) &&
    wordsShownIn(unit.text) <= most
  );
}

/**
 * A shaped page whose last lines are up to `asks` short questions (SXS2-2): the answer before them
 * held to the shape, then the questions together as one bubble of their own, so a plan that depends
 * on two answers asks both rather than leaving one behind "Want the rest?". Undefined where the
 * reply ends on none, or the answer before them does not fit the shape, and the page is packed as
 * it always was.
 */
function packWithAsks(
  text: string,
  limits: PageLimits,
  cap: BubbleCap
): ComposedBubbles | undefined {
  const most = cap.asks ?? 0;
  const askWords = cap.askWords ?? 0;
  if (most < 1 || askWords < 1) return undefined;
  const units = unitsOf(text, limits);
  let at = units.length;
  while (at > 0 && units.length - at < most) {
    const unit = units[at - 1];
    if (unit === undefined || !isShortAsk(unit, askWords)) break;
    at -= 1;
  }
  if (at === units.length || at === 0) return undefined;
  // More questions than that is not a reply that ends on a few: it is packed as it always was.
  const before = units[at - 1];
  if (before !== undefined && isShortAsk(before, askWords)) return undefined;
  const body = packUnits(units.slice(0, at), limits);
  if (body.overflow !== undefined) return undefined;
  return {
    bubbles: [
      ...body.bubbles,
      units
        .slice(at)
        .map((unit) => unit.text)
        .join("\n"),
    ],
  };
}

function packUnits(units: readonly Unit[], limits: PageLimits) {
  const page = fill(
    units.slice(0, pageEnd(units, limits)),
    limits,
    limits.maxBubbles
  );
  const left = units.slice(page.sent);
  // What is left has something they would have to go back for, so the page runs on to it.
  const lastDetail = left.findLastIndex((unit) => holdsExactDetail(unit.text));
  const { bubbles, sent } =
    lastDetail === -1
      ? page
      : fill(
          units.slice(0, page.sent + lastDetail + 1),
          { softChars: limits.detailChars, bubbleWords: limits.bubbleWords },
          limits.detailBubbles
        );
  const rest = units
    .slice(sent)
    .map((unit) => unit.text)
    .join(" ");
  return rest ? { bubbles, overflow: rest } : { bubbles };
}

/** What of a page has gone out already, as a first bubble sent early. */
export interface PageSpent {
  readonly bubbles: number;
  readonly words: number;
}

/** A page's limits less what went out ahead of the rest of it. */
function pageLeft(
  limits: PageLimits,
  spent: PageSpent | undefined
): PageLimits {
  if (!spent) return limits;
  return {
    ...limits,
    maxBubbles: Math.max(1, limits.maxBubbles - spent.bubbles),
    softWords: Math.max(0, limits.softWords - spent.words),
    hardWords: Math.max(0, limits.hardWords - spent.words),
    detailBubbles: Math.max(1, limits.detailBubbles - spent.bubbles),
  };
}

/**
 * Plain text in short bubbles, a page at a time. Empty means silence. With a `shape`, a `text`
 * page is held to it (FRS1); `depth` and `whole` are not.
 */
export function composeBubbles(
  text: string,
  allowance: ReplyAllowance = "text",
  spent?: PageSpent,
  cap?: BubbleCap
): ComposedBubbles {
  const clean = normalize(
    replaceDashes(stripMarkdown(dropCitations(stripControlTokens(text))))
  );
  if (clean === "") return { bubbles: [] };
  const capped = cap !== undefined && allowance === "text";
  const limits = capped ? cappedText(cap) : pages[allowance];
  const left = pageLeft(limits, spent);
  const whole = pack(clean, left);
  // Held to the shape, the short questions it ends on go after it, rather than behind "Want the
  // rest?", wherever the answer before them fits (SXS2-2).
  const packed =
    capped && whole.overflow !== undefined
      ? (packWithAsks(clean, left, cap) ?? whole)
      : whole;
  // The vendor stopped this reply for length, so there is more even if it all fit.
  return text.includes(truncationMarker) && !packed.overflow
    ? { ...packed, overflow: "(cut off by the model)" }
    : packed;
}

/**
 * A full answer's bubbles (decisions OWN5, QCN25): cleaned and packed into paragraphs as the depth
 * page packs them, with no page at all, so every line goes and nothing is held for "Want the rest?".
 * `fullAnswer` sized it to one message already, and delivery cuts nothing again. A bubble past
 * `most` characters, the most one message carries on the channel, goes on in the next at a
 * paragraph, else at a line, else at a space, so no word is lost or cut. Empty means silence.
 */
export function composeFull(text: string, most: number): readonly string[] {
  const clean = normalize(
    replaceDashes(stripMarkdown(dropCitations(stripControlTokens(text))))
  );
  if (clean === "") return [];
  return pack(clean, {
    ...pages.depth,
    maxBubbles: Number.POSITIVE_INFINITY,
    softWords: Number.POSITIVE_INFINITY,
    hardWords: Number.POSITIVE_INFINITY,
    detailBubbles: Number.POSITIVE_INFINITY,
  }).bubbles.flatMap((bubble) => atParagraphs(bubble, most));
}

/** Text in pieces of at most `most` characters, each ending where a paragraph, a line or a word does. */
function atParagraphs(text: string, most: number): readonly string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > most) {
    const room = rest.slice(0, most + 1);
    const at = ["\n\n", "\n", " "]
      .map((mark) => room.lastIndexOf(mark))
      .find((index) => index > 0);
    // A word longer than a message has nowhere else to go: at the most, never inside a pair.
    const high = rest.charCodeAt(most - 1);
    const cut = at ?? (high >= 0xd8_00 && high <= 0xdb_ff ? most - 1 : most);
    pieces.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest !== "") pieces.push(rest);
  return pieces;
}

/**
 * Whether a bubble carries on a sentence the bubble before it left open (decision JDG16): the shape
 * cuts a sentence longer than a bubble at its words (F3Y5), so the one before ends on a word, a
 * figure or a comma, and this one opens on a small letter. Where bubbles go as one message (ONR4),
 * that cut is no paragraph: "... by the 23rd day of the month after" then "the period." went out
 * as two, the second capitalised as a sentence of its own.
 */
export function carriesOnSentence(before: string, after: string) {
  return (
    /[\p{L}\p{N},;]$/u.test(before.trimEnd()) &&
    /^\p{Ll}/u.test(after.trimStart())
  );
}

/**
 * Bubbles that go as one message (ONR4), each sentence the shape cut at its words (F3Y5) whole on
 * its line again (decision JDG16), before anything settles a bubble's case on its own: a bubble
 * that carries on the one before it (`carriesOnSentence`) joins it with a space. Every other bubble
 * stays as it was, an empty one too.
 */
export function withSentencesWhole(
  bubbles: readonly string[]
): readonly string[] {
  const whole: string[] = [];
  for (const bubble of bubbles) {
    const before = whole.at(-1);
    if (
      before !== undefined &&
      before !== "" &&
      bubble !== "" &&
      carriesOnSentence(before, bubble)
    ) {
      whole[whole.length - 1] = `${before.trimEnd()} ${bubble.trimStart()}`;
    } else {
      whole.push(bubble);
    }
  }
  return whole;
}

/**
 * Text as the pieces a shaped bubble is built from (FRS1), cleaned as any reply is: its lines, then
 * its sentences, then its words, each at most `most` words, with an address or a quote whole and a
 * list together while it fits. `isLine` is a piece that starts a line of its own.
 */
export function piecesOf(
  text: string,
  most: number
): readonly { readonly text: string; readonly isLine: boolean }[] {
  const clean = normalize(
    replaceDashes(stripMarkdown(dropCitations(stripControlTokens(text))))
  );
  if (clean === "") return [];
  return unitsOf(clean, cappedText({ bubbleWords: most, bubbles: 1 })).map(
    ({ text: piece, isLine }) => ({ text: piece, isLine })
  );
}

/**
 * Bubbles whose shape code has settled already, such as a shopping answer's one bubble of why each
 * pick and one of the offer (decision SH1): each cleaned as any reply is, and kept as one bubble
 * whatever its lines. Empty means silence.
 */
export function composeSettled(bubbles: readonly string[]): readonly string[] {
  return bubbles
    .map((bubble) =>
      normalize(
        replaceDashes(stripMarkdown(dropCitations(stripControlTokens(bubble))))
      )
    )
    .filter((bubble) => bubble !== "");
}

/** An address, or anything in quotes, however short: words that are not this speaking. */
const notItsOwnWords = () =>
  /https?:\/\/\S+|\u201c[^\u201d]*\u201d|"[^"\n]*"/gu;

/** A full stop that ends a short form and not a sentence: "6 p.m. today", "e.g. this". */
const shortFormBefore =
  /(?:^|[\s(])(?:[ap]\.m|e\.g|i\.e|etc|vs|approx|incl|mr|mrs|ms|dr|st|jr|sr|u\.s|a\.k\.a)\.$/iu;

/**
 * One convention all the way through: sentence case, as a person writes a text (decision WV1,
 * the founders' call after the acceptance run of 2026-11-08, replacing VL6's lowercase). A sentence
 * that opens on a word in lowercase letters gets its capital, and "i" is "I". A word with a
 * capital or a digit of its own is written as its owner writes it (iPhone, eBay, 3pm), and so is
 * an address or a handle. Words in quotes and addresses are left alone, because they are not this
 * speaking, and so is any script without case.
 */
export function settleCase(text: string) {
  const parts = text.split(notItsOwnWords());
  const left = text.match(notItsOwnWords()) ?? [];
  let seen = "";
  return parts
    .map((part, index) => {
      const before = seen;
      const settled = part
        .replaceAll(
          /(^|[.!?]\s+|\n[ \t]*)((?:\d{1,3}[.)] |[\u2022*+-] |#{1,6} |> |\*{1,2}|_{1,2})?)(\p{Ll}[\p{Ll}'\u2019]*)(?![\p{L}\p{N}@/]|\.\p{L})/gu,
          (
            match,
            opening: string,
            marker: string,
            word: string,
            offset: number,
            whole: string
          ) => {
            const upTo = `${before}${whole.slice(0, offset)}`;
            // The start of a part that follows a quote or an address is not a sentence start.
            if (opening === "" && (offset > 0 || index > 0)) return match;
            if (/^[.]/u.test(opening) && shortFormBefore.test(`${upTo}.`)) {
              return match;
            }
            return `${opening}${marker}${word.charAt(0).toUpperCase()}${word.slice(1)}`;
          }
        )
        // The one word that is a capital wherever it stands.
        .replaceAll(
          /(?<![\p{L}\p{N}'\u2019.-])i(?=(?:['\u2019](?:m|d|ll|ve))?(?![\p{L}\p{N}@-]|\.\p{L}))/gu,
          "I"
        );
      seen = `${before}${part}${left[index] ?? ""}`;
      return `${settled}${left[index] ?? ""}`;
    })
    .join("");
}

/** One bubble for text written by us: a status line or an honest failure. */
export function composeLine(text: string): readonly string[] {
  return composeBubbles(text).bubbles.slice(0, 1);
}

/** Where a sentence or a line ends in what a model has written so far. */
const unitEnds = () => /[.!?\u0964\u0965\u061f\u3002\uff01\uff1f](?=\s)|\n/gu;

/**
 * The first bubble of a reply still being written, once it is settled: the words up to a
 * sentence end that make one bubble, with a complete sentence after them that the packer put
 * in a second. Nothing while anything could still change it: a quote or a bracket left open,
 * a thread mark or the work sentinel on its way, or a reply too short to be more than one.
 * What comes back is the model's own words, for the guards to read like any other reply.
 */
export function firstBubbleOf(
  soFar: string,
  allowance: Exclude<ReplyAllowance, "whole"> = "text",
  cap?: BubbleCap
): string | undefined {
  if (soFar.includes("[") || soFar.includes(truncationMarker)) return undefined;
  // A reply that opens on a greeting left open on a comma may be a letter, which goes whole once
  // its sign-off is written (E4): nothing of it goes early.
  const opening = soFar.trimStart().split("\n", 1)[0] ?? "";
  if (
    soFar.includes("\n") &&
    leftOpen.test(opening.trim()) &&
    wordsIn(opening) <= shortLineWords
  ) {
    return undefined;
  }
  if ((soFar.match(/"/gu) ?? []).length % 2 === 1) return undefined;
  if (
    (soFar.match(/\u201c/gu) ?? []).length !==
    (soFar.match(/\u201d/gu) ?? []).length
  ) {
    return undefined;
  }
  const ends = [...soFar.matchAll(unitEnds())].map(
    (match) => match.index + match[0].length
  );
  let one: string | undefined;
  for (const end of ends) {
    const prefix = soFar.slice(0, end);
    const count = composeBubbles(prefix, allowance, undefined, cap).bubbles
      .length;
    if (count === 1) one = prefix;
    else if (count >= 2) return one;
  }
  return undefined;
}

/**
 * `firstBubbleOf` for a reply as it streams in, one growing text a call (gate stage, cold verifier,
 * decision BOG3). It reads the text again only where its answer could have changed: a new sentence
 * or line end, or a quote, a bracket or a cut opening or closing. Between those it gives the last
 * answer, which is what `firstBubbleOf` gives there. So a long reply that stays one bubble costs one
 * read a sentence, not one a delta, each read composing the bubbles once per sentence end.
 */
export function firstBubbleReader(
  allowance: Exclude<ReplyAllowance, "whole"> = "text",
  cap?: BubbleCap
) {
  let lastKey: string | undefined;
  let last: string | undefined;
  let reads = 0;
  return {
    read(soFar: string): string | undefined {
      const key = readKeyOf(soFar);
      if (key === lastKey) return last;
      lastKey = key;
      reads += 1;
      last = firstBubbleOf(soFar, allowance, cap);
      return last;
    },
    /** How many times the text was read whole, for the tests. */
    reads: () => reads,
  };
}

/**
 * What `firstBubbleOf`'s answer depends on, beyond the words before each unit end: how many units
 * ended (a text only grows, so the count names them), and each of its gates. Equal keys on one
 * growing text give equal answers.
 */
function readKeyOf(soFar: string) {
  const ends = soFar.match(unitEnds())?.length ?? 0;
  const gated = soFar.includes("[") || soFar.includes(truncationMarker);
  const straight = (soFar.match(/"/gu) ?? []).length % 2;
  const curly =
    (soFar.match(/\u201c/gu) ?? []).length -
    (soFar.match(/\u201d/gu) ?? []).length;
  return `${String(ends)}:${String(gated)}:${String(straight)}:${String(curly)}`;
}
