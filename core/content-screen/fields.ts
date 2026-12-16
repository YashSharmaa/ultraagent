/**
 * Every field of one outside read, read by the screen as one text (decision SCV5, design 3.1):
 * one field to a paragraph under its name (the SCI2 layout), up to what one read reaches, so a
 * page's title, dialogs and lines cost what their characters cost and never a call each. The
 * screen only decides (SCZ1): a read it passed hands on the fields as they were, and `whole` says
 * which of them it read in full, so a field it did not is handed on openly marked as unread. Only a
 * read it held is taken apart, each field handed on as the hold left it (`fieldsAfterHold`): a held
 * part of a field is the notice, placed by the offsets the screen held at and where each field
 * starts in the joined text, split at our headings so it takes no other field's words (SCV-PV22,
 * SCV-PV23), and a field past what the read reached is not handed on at all (TF18's rule, for
 * every field). Pure.
 */
import { neutralizeTags } from "../safety/untrusted";
import { heldAt, heldBackNotice } from "./screen";
import type { ScreenWindow } from "./screen";

export interface OutsideField {
  /** Our own name for it, which heads its paragraph: never a word of the page's. */
  readonly name: string;
  readonly text: string;
}

const gap = "\n\n";
/**
 * A field's heading, in angle brackets on a line of its own (SCZ9): the one character pair the
 * cleaning of outside words never leaves (`neutralizeTags` makes them `‹` and `›`, and `joinFields`
 * makes every field's words so), so no field's words can hold a heading, as a dialog's "page:"
 * did when a heading was a name and a colon.
 */
const headOf = (name: string) => `<${name}>\n`;

/** Every run of white space one space, so the same words read the same wherever they stood. */
export function plainWords(text: string) {
  return text.replaceAll(/\s+/gu, " ").trim();
}

/** At most `most` characters of `text`, cut at the last line break that fits where there is one. */
export function firstLines(text: string, most: number) {
  if (text.length <= most) return text;
  const lineEnd = text.lastIndexOf("\n", most);
  return text.slice(0, lineEnd > 0 ? lineEnd : most);
}

/**
 * The fields as one text of at most `reach` characters, in their order: what does not fit is cut,
 * at the last line break that fits where there is one. `fields` says what of each was read,
 * `whole` the names of those read in full (a blank one is: it has nothing to read), and `cut`
 * whether anything was left out. Order is what decides what a cut keeps, so a caller puts first
 * the words a decision needs (SCY1: a page's lines before its tree, once the tree is past it).
 * Each field's words are read with any `<` or `>` in them made `‹` or `›` (a no-op on words already
 * made ready for a model), so only a heading holds them (SCZ9). Each field read says where its
 * words start in `text` (`from`), so a hold's offsets map onto the fields exactly (SCV-PV23).
 */
export function joinFields(fields: readonly OutsideField[], reach: number) {
  let text = "";
  let cut = false;
  const read: (OutsideField & { readonly from: number })[] = [];
  const whole = new Set<string>();
  for (const field of fields) {
    const all = neutralizeTags(field.text);
    if (all.trim() === "") {
      whole.add(field.name);
      continue;
    }
    const head = `${text === "" ? "" : gap}${headOf(field.name)}`;
    const room = reach - text.length - head.length;
    if (cut || room <= 0) {
      cut = true;
      continue;
    }
    let words = all;
    if (words.length > room) {
      words = firstLines(words, room);
      cut = true;
    }
    text += head;
    read.push({ name: field.name, text: words, from: text.length });
    text += words;
    if (words === all) whole.add(field.name);
  }
  const wholeNames: ReadonlySet<string> = whole;
  return { text, fields: read, whole: wholeNames, cut };
}

/**
 * Each field as the screen left it (SCV-PV23), placed by position and never by searching words:
 * the screen's verdict carries where it held (`held`, `heldSpans`' offsets in the very text it
 * read, the joined text), and `joinFields` knows where each field's words start in it, so each
 * held span is mapped onto the fields it covers. A field keeps its own characters the hold did not
 * take and is the notice for each part it did; a span is split at our headings, since a heading
 * and the break before it are ours (SCZ9), so it takes only the words of each field it covers, and
 * a hold of our heading alone takes no field's words. Where the verdict carries no offsets (an
 * older adapter, a fallback) or its offsets do not give back exactly the text the screen handed
 * back, every field is the notice: nothing is handed on that cannot be placed (fail closed).
 */
export function fieldsAfterHold(
  joined: Pick<ReturnType<typeof joinFields>, "text" | "fields">,
  read: {
    /** What the screen handed back: the joined text with each held span the notice. */
    readonly text: string;
    readonly held?: readonly ScreenWindow[] | undefined;
  }
): readonly OutsideField[] {
  const spans = read.held;
  if (spans === undefined || !placesHold(joined.text, spans, read.text)) {
    return joined.fields.map(({ name }) => ({ name, text: heldBackNotice }));
  }
  return joined.fields.map(({ name, text, from }) => ({
    name,
    text: heldWithin(text, from, spans),
  }));
}

/**
 * Whether `spans` are a hold of `whole` that gives back `held` exactly: in order, none overlapping
 * or empty, each inside the text, and the text with each the notice is the very text handed back.
 */
function placesHold(
  whole: string,
  spans: readonly ScreenWindow[],
  held: string
) {
  let at = 0;
  for (const { start, end } of spans) {
    if (start < at || end <= start || end > whole.length) return false;
    at = end;
  }
  return heldAt(whole, spans) === held;
}

/** `words`, starting at `from` in the joined text, with each held span in it the notice. */
function heldWithin(
  words: string,
  from: number,
  spans: readonly ScreenWindow[]
) {
  const to = from + words.length;
  let out = "";
  let at = from;
  for (const { start, end } of spans) {
    const cutFrom = Math.max(start, from);
    const cutTo = Math.min(end, to);
    if (cutFrom >= cutTo) continue;
    out += words.slice(at - from, cutFrom - from) + heldBackNotice;
    at = cutTo;
  }
  return out + words.slice(at - from);
}

/**
 * A word as two copies of the same page compare it (BW80): a run of letters, or of digits, in lower
 * case, a small letter before a capital starting a new one, so 'Trail shoes$89.00' and 'Trail
 * shoes $89.00', 'I have read step 1Next' and its checkbox and button, 'Place orderYou might' and
 * its lines, or a label a style writes in capitals, are the same words. Spacing, stops and case are
 * all a page's text and its tree differ by.
 */
const wordOf =
  /\p{Lu}?[\p{Ll}\p{Lo}\p{Lm}\p{Lt}\p{M}]+|\p{Lu}+(?![\p{Ll}])|\p{N}+/u;

/**
 * The marks a page's tree carries that are ours and never the page's: an element's ref, its tag in
 * `‹ ›` as the read takes it in, and the tree's own start and end lines (BW80).
 */
const treeOwnMarks =
  /\*?\[(?:f\d{1,3}:)?e\d{1,6}\]|‹[^‹›\n]{0,300}›|\[(?:Start|End) of page\]/u;

/** `text` with the tree's own marks set aside. */
function withoutTreeMarks(text: string) {
  return text.replaceAll(new RegExp(treeOwnMarks, "gu"), " ");
}

/** The words of `text`, each with where it stands. */
function wordsAt(text: string) {
  return Array.from(
    text.normalize("NFKC").matchAll(new RegExp(wordOf, "gu")),
    (match) => ({
      word: match[0].toLowerCase(),
      start: match.index,
      end: match.index + match[0].length,
    })
  );
}

/**
 * A run of a copy's words counts as already read only where it is at least this many words in a
 * row of `within`, or a whole line of it (a button, a total), so words the screen read apart are
 * never counted as read together (BW80).
 */
const minSharedRun = 3;
/** The words read on each side of a run not in `within`, so the screen reads it in its place. */
const contextWords = 3;
/** The most places one word is looked for in `within`, so a common word costs a bounded search. */
const mostPlaces = 400;

/**
 * The parts of `copy` whose words are not already in `within`, each as a line of its own, for a
 * read to cover them too: it decides only what the screen reads, never what is handed on (BW80).
 * The two copies are compared by their words in order (`wordOf`), with the tree's own marks left
 * out, so the page's text, which the browser writes with other spacing or run together as one line
 * ('Checkout Trail shoes$89.00 Total$94.00 Place order'), is not read a second time as one run-on
 * line, which the guard reads as orders (the lane's 9 ordinary pages held whole on it). A word that
 * is truly not in `within` (text the tree dropped) still goes, with `contextWords` words either
 * side of it, as a line of its own, never the copy's whole line run on.
 */
export function linesNotIn(
  copy: string,
  within: string,
  shown: (line: string) => string
) {
  const already = plainWords(within);
  const treeWords = wordsAt(withoutTreeMarks(within)).map(({ word }) => word);
  const places = new Map<string, number[]>();
  treeWords.forEach((word, index) => {
    const at = places.get(word);
    if (at === undefined) places.set(word, [index]);
    else if (at.length < mostPlaces) at.push(index);
  });
  const wholeLines = new Set(
    within
      .split("\n")
      .map((line) =>
        wordsAt(withoutTreeMarks(line))
          .map(({ word }) => word)
          .join(" ")
      )
      .filter((line) => line !== "")
  );
  const out: string[] = [];
  for (const line of copy.split("\n").map(shown)) {
    const plain = plainWords(line);
    if (plain === "" || already.includes(plain)) continue;
    const words = wordsAt(line);
    if (words.length === 0) continue;
    const covered = Array.from({ length: words.length }, () => false);
    let index = 0;
    while (index < words.length) {
      let longest = 0;
      for (const place of places.get(words[index]?.word ?? "") ?? []) {
        let run = 0;
        while (
          index + run < words.length &&
          place + run < treeWords.length &&
          treeWords[place + run] === words[index + run]?.word
        ) {
          run += 1;
        }
        longest = Math.max(longest, run);
      }
      let shared = longest >= minSharedRun ? longest : 0;
      // A short run counts only where it is a whole line of `within`: a button or a total.
      for (let run = longest; shared === 0 && run > 0; run -= 1) {
        const key = words
          .slice(index, index + run)
          .map(({ word }) => word)
          .join(" ");
        if (wholeLines.has(key)) shared = run;
      }
      if (shared === 0) {
        index += 1;
        continue;
      }
      for (let at = index; at < index + shared; at += 1) covered[at] = true;
      index += shared;
    }
    // Each run of words not in `within`, with its context, as a line of its own; runs whose
    // context meets are one line.
    let from: number | undefined;
    let to = -1;
    const flush = () => {
      if (from === undefined) return;
      const first = words[Math.max(0, from - contextWords)];
      const last = words[Math.min(words.length - 1, to + contextWords)];
      if (first !== undefined && last !== undefined) {
        out.push(plainWords(line.slice(first.start, last.end)));
      }
      from = undefined;
    };
    covered.forEach((seen, at) => {
      if (seen) return;
      if (from !== undefined && at - to > 2 * contextWords + 1) flush();
      from ??= at;
      to = at;
    });
    flush();
  }
  return out.join("\n");
}
