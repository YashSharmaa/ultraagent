/**
 * What the person typed, kept out of what the agent reads afterwards (plan 3.9). While they hold
 * the browser, each field's typing is held in memory only. At hand-back each run of 4 or more
 * characters becomes keyed hashes, under a random key this browser alone holds, of each word of 4
 * or more characters and of the whole run, and the typing itself is dropped. From then on any
 * match in what the agent reads (page text, names, values, the address) reads `[yours]`, which
 * covers a site echoing it back, such as "Signed in as …".
 *
 * Each insertion is sealed on its own as well as the field's whole run, and so is each part of
 * it between punctuation, because the person can move the caret and type into the middle of what
 * they typed: the page's text then differs from the run, and a word on the page can hold their
 * value inside it, as `Qasha.rao@example.org` does (requirement R2 of the wave 3b recheck,
 * decision RC2). So a word on the page is also read in windows as long as what was sealed.
 *
 * Nothing about the typing is kept beyond those hashes and, in this browser's memory only, the
 * lengths they were sealed at, which a window needs: no counts of keys, no times. The one number
 * the agent is told is how many fields were typed into.
 */
import { hash, randomBytes } from "node:crypto";
import type { ElementTarget, PageSnapshot } from "@core/ports/browser";

const minRun = 4;
const minWord = 4;
const marker = "[yours]";
/** Without the punctuation a page puts round a word it echoes: "as jane@x.com." or "(jane)". */
function bare(text: string) {
  return text.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, "");
}

/**
 * Length in code points, so a Devanagari syllable with its vowel sign counts as two. The stricter
 * count: more of what someone typed is sealed, never less.
 */
function shown(text: string) {
  return Array.from(text).length;
}
/** Where markup sits inside a word of a reading, such as `value="theirs">Label`. */
const markup = /(["'<>=()[\]{}`]+)/u;

export class PersonTrail {
  readonly #key = randomBytes(32);
  readonly #hashes = new Set<string>();
  /** How many words long each sealed run is, so a run of short words is matched as a whole. */
  readonly #runWords = new Set<number>();
  /** The typing, by the focus it went to, only until hand-back. */
  readonly #typing = new Map<number, string>();
  /** Each insertion on its own, with the focus it went to, until hand-back. */
  readonly #pieces: { focus: number; text: string }[] = [];
  /** The lengths, in code points, of the single words sealed, for the windows `scrub` reads. */
  readonly #wordLengths = new Set<number>();
  readonly #fields = new Set<number>();
  /** The keyed hashes of each run sealed whole, never of a word inside one, for `carries`. */
  readonly #whole = new Set<string>();
  /** When the person held it, so their navigations are left out of the agent's. */
  readonly windows: { from: number; to: number | undefined }[] = [];

  #hash(text: string) {
    // A one-shot hash of the random key and the text: a page is read word by word, and this is
    // about four times quicker than an HMAC object per word, with the same secret key in front.
    return hash(
      "sha256",
      `${this.#keyText}\u0000${text.normalize("NFC").toLowerCase()}`,
      "base64url"
    ).slice(0, 22);
  }

  readonly #keyText = this.#key.toString("base64url");

  typed(focus: number, text: string) {
    this.#fields.add(focus);
    this.#typing.set(focus, (this.#typing.get(focus) ?? "") + text);
    this.#pieces.push({ focus, text });
  }

  erased(focus: number) {
    const held = this.#typing.get(focus);
    if (!held) return;
    const pieces = Array.from(
      new Intl.Segmenter().segment(held),
      ({ segment }) => segment
    );
    this.#typing.set(focus, pieces.slice(0, -1).join(""));
    // The key comes off the last insertion into that field too, so an erased key is not sealed.
    const last = this.#pieces.findLast((piece) => piece.focus === focus);
    if (last) {
      last.text = Array.from(
        new Intl.Segmenter().segment(last.text),
        ({ segment }) => segment
      )
        .slice(0, -1)
        .join("");
    }
  }

  /** How many fields they typed into. */
  get filled() {
    return this.#fields.size;
  }

  /** Whether anything is sealed, so a read with nothing to hide costs nothing. */
  get armed() {
    return this.#hashes.size > 0;
  }

  /** Hand-back: the typing becomes hashes, and is gone. */
  seal() {
    for (const run of [
      ...this.#typing.values(),
      ...this.#pieces.map((piece) => piece.text),
    ]) {
      const trimmed = run.trim();
      if (shown(trimmed) < minRun) continue;
      const words = trimmed.split(/\s+/u);
      this.#hashes.add(this.#hash(words.join(" ")));
      this.#hashes.add(this.#hash(bare(words.join(" "))));
      this.#whole.add(this.#hash(words.join(" ")));
      this.#whole.add(this.#hash(bare(words.join(" "))));
      if (words.length > 1) this.#runWords.add(words.length);
      for (const word of words) {
        for (const form of [
          word,
          bare(word),
          ...word.split(markup),
          ...word.split(/[\p{P}\p{S}]+/u),
        ]) {
          if (shown(form) >= minWord) {
            this.#hashes.add(this.#hash(form));
            this.#wordLengths.add(shown(form));
          }
        }
      }
    }
    this.#typing.clear();
    this.#pieces.length = 0;
  }

  /**
   * A word with each stretch of it that was sealed, at any of the sealed lengths, replaced by
   * `[yours]`: what they typed inside a longer word, longest first. The word as it was when
   * nothing in it was.
   */
  #windows(word: string) {
    if (this.#wordLengths.size === 0) return word;
    // Words repeat across a page and across its readings, so a word found clean once is not read
    // in windows again. It is kept by its keyed hash, never as the word.
    const key = this.#hash(word);
    if (this.#clean.has(key)) return word;
    const result = this.#windowsOf(word);
    if (result === word) {
      if (this.#clean.size >= 50_000) this.#clean.clear();
      this.#clean.add(key);
    }
    return result;
  }

  /** Keyed hashes of words already read in windows and found to hold nothing of theirs. */
  readonly #clean = new Set<string>();

  #windowsOf(word: string) {
    const points = Array.from(word);
    const hidden = Array.from({ length: points.length }, () => false);
    let found = false;
    for (const size of [...this.#wordLengths].toSorted((a, b) => b - a)) {
      if (size >= points.length) continue;
      for (let start = 0; start + size <= points.length; start += 1) {
        if (hidden[start] === true) continue;
        if (
          this.#hashes.has(
            this.#hash(points.slice(start, start + size).join(""))
          )
        ) {
          for (let at = start; at < start + size; at += 1) hidden[at] = true;
          found = true;
        }
      }
    }
    if (!found) return word;
    let out = "";
    for (const [at, point] of points.entries()) {
      if (!hidden[at]) out += point;
      else if (at === 0 || hidden[at - 1] !== true) out += marker;
    }
    return out;
  }

  /**
   * Whether a text holds one of the values sealed here whole, as words of its own (BW53): a window
   * of as many words as a sealed value had, compared by keyed hash, so a single word that is only a
   * part of one (a street's name, a first name) is no match. The text is never kept.
   */
  carries(text: string) {
    if (this.#whole.size === 0) return false;
    const words = text.split(/\s+/u).filter((word) => word !== "");
    for (const size of new Set([1, ...this.#runWords])) {
      for (let start = 0; start + size <= words.length; start += 1) {
        const window = words.slice(start, start + size).join(" ");
        if (
          this.#whole.has(this.#hash(window)) ||
          this.#whole.has(this.#hash(bare(window)))
        ) {
          return true;
        }
      }
    }
    return false;
  }

  /** Text with whatever they typed replaced by `[yours]`. */
  scrub(text: string): string {
    if (!this.armed || text.length === 0) return text;
    const parts = text.split(/(\s+)/u);
    // Words sit at even places, the space between them at odd ones.
    const words = parts.filter((_, index) => index % 2 === 0);
    const hidden = Array.from({ length: words.length }, () => false);
    for (const size of [...this.#runWords].toSorted((a, b) => b - a)) {
      for (let start = 0; start + size <= words.length; start += 1) {
        const window = words.slice(start, start + size).join(" ");
        if (
          this.#hashes.has(this.#hash(window)) ||
          this.#hashes.has(this.#hash(bare(window)))
        ) {
          for (let at = start; at < start + size; at += 1) hidden[at] = true;
        }
      }
    }
    let wordAt = 0;
    const out: string[] = [];
    let lastHidden = false;
    for (const [index, part] of parts.entries()) {
      if (index % 2 === 1) {
        if (!lastHidden || !hidden[wordAt]) out.push(part);
        continue;
      }
      const word = part;
      const whole = hidden[wordAt] === true;
      wordAt += 1;
      if (whole) {
        if (!lastHidden) out.push(marker);
        lastHidden = true;
        continue;
      }
      lastHidden = false;
      const inner = bare(word);
      if (word.length > 0 && this.#hashes.has(this.#hash(word))) {
        out.push(marker);
      } else if (inner.length > 0 && this.#hashes.has(this.#hash(inner))) {
        out.push(word.replace(inner, marker));
      } else if (markup.test(word)) {
        // Inside markup, each piece between quotes and brackets is read on its own.
        out.push(
          word
            .split(markup)
            .map((piece, at) =>
              at % 2 === 0 &&
              piece.length > 0 &&
              this.#hashes.has(this.#hash(piece))
                ? marker
                : at % 2 === 0
                  ? this.#windows(piece)
                  : piece
            )
            .join("")
        );
      } else {
        out.push(this.#windows(word));
      }
    }
    return out.join("");
  }

  /** Whether a moment fell while the person held the browser. */
  heldAt(at: number) {
    return this.windows.some(
      (window) =>
        at >= window.from && (window.to === undefined || at <= window.to)
    );
  }
}

/** A reading with what they typed taken out of every text in it. */
export function scrubSnapshot(
  trail: PersonTrail,
  snapshot: PageSnapshot
): PageSnapshot {
  if (!trail.armed) return snapshot;
  const text = (value: string | undefined) =>
    value === undefined ? undefined : trail.scrub(value);
  return {
    ...snapshot,
    url: trail.scrub(snapshot.url),
    title: trail.scrub(snapshot.title),
    text: trail.scrub(snapshot.text),
    lines: text(snapshot.lines),
    tree: text(snapshot.tree),
    elements: snapshot.elements.map((element) => ({
      ...element,
      name: trail.scrub(element.name),
      value: text(element.value),
    })),
    dialogs: snapshot.dialogs?.map((dialog) => ({
      ...dialog,
      message: trail.scrub(dialog.message),
    })),
    dismissed: snapshot.dismissed?.map((label) => trail.scrub(label)),
  };
}

export function scrubTarget(
  trail: PersonTrail,
  target: ElementTarget | null
): ElementTarget | null {
  if (!trail.armed || !target) return target;
  const text = (value: string | undefined) =>
    value === undefined ? undefined : trail.scrub(value);
  return {
    ...target,
    name: trail.scrub(target.name),
    pageText: trail.scrub(target.pageText),
    documentText: text(target.documentText),
    submits: text(target.submits),
  };
}
