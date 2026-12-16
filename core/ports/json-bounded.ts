/**
 * A JSON answer read as it streams, keeping only its first part (RLY61). An app's read whose answer
 * is past the read cap used to be read whole and cut to its first 12,000 characters before the
 * model saw it (CMX4); since RLY9 it failed as too large instead, so an ordinary read of a large
 * file's JSON (a design file, a long page) stopped answering at all. This reads every byte of such
 * an answer, once, without holding it: the value is kept in document order until `keepChars`
 * characters of it are kept, and past that only the root object's own leaves (an answer's envelope:
 * its error, its log id) are kept, each text at most 1,000 characters, and its containers as empty
 * ones. Whatever was left out marks the read `cut`, so it is never handed on as whole.
 *
 * Every object key and the head of every text, at any depth, kept or not, go to `scan`, so a check
 * over the whole answer (a staged file's key, a link to the service's storage, a file's bytes)
 * still reads all of it. Memory held is what is kept, one key of at most `keepChars`, and the head
 * of one text. Strict JSON, as `JSON.parse` reads it: anything else is no value at all. A key is
 * kept as `JSON.parse` keeps one, as the object's own (`__proto__` included), the last of a key
 * given twice winning in the first one's place.
 */
import type { JsonValue } from "../control-plane/types";

/** What a reader is told of every part of the answer, kept or not. */
export interface JsonScan {
  /** Each object key at any depth, in document order: its first `scanHead` characters. */
  readonly key?: ((key: string) => void) | undefined;
  /** Each text value at any depth: its first `scanHead` characters. */
  readonly text?: ((head: string) => void) | undefined;
}

/** How much of a key or a text `scan` is told. */
export const scanHead = 2048;

/** The most of one envelope leaf's text kept past `keepChars`. */
const envelopeText = 1000;

/** The longest number read: JSON sets none, and no answer's figure comes near it. */
const numberMost = 1000;

type Container = Record<string, JsonValue> | JsonValue[];

interface Frame {
  readonly kind: "object" | "array";
  /** Where its members go, or undefined where it is not kept. */
  readonly target: Container | undefined;
  readonly depth: number;
  /** What it waits for next. */
  state: "first" | "key" | "colon" | "value" | "after";
  /** The key its next member sits under, and whether that member is kept. */
  key: string | undefined;
}

interface Text {
  readonly isKey: boolean;
  /** Its kept characters, at most `limit`. */
  kept: string;
  readonly limit: number;
  /** Its first `scanHead` characters. */
  head: string;
  length: number;
  escape: "none" | "slash" | "unicode";
  hex: string;
}

const numberGrammar = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u;
/** What each one-letter escape stands for, as JSON writes it. */
const escapes: ReadonlyMap<string, string> = new Map([
  ['"', '"'],
  ["\\", "\\"],
  ["/", "/"],
  ["b", "\b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
]);

/** The first part of a JSON answer, as it streams: `push` each piece of text, then `end`. */
export class BoundedJsonReader {
  readonly #keepChars: number;
  readonly #scan: JsonScan;
  readonly #stack: Frame[] = [];
  /** Where a text's next quote, backslash or raw control character is: its own, for `lastIndex`. */
  // oxlint-disable-next-line eslint/no-control-regex -- A raw control character is what JSON refuses.
  readonly #textRun = /["\\\u0000-\u001f]/gu;
  #root: { value: JsonValue } | undefined;
  #done = false;
  #invalid = false;
  #cut = false;
  #kept = 0;
  #text: Text | undefined;
  #number: string | undefined;
  #literal: { readonly word: string; at: number } | undefined;

  constructor(keepChars: number, scan: JsonScan = {}) {
    this.#keepChars = keepChars;
    this.#scan = scan;
  }

  /** Reads one more piece. False once the answer is no JSON, when nothing more is worth reading. */
  push(piece: string): boolean {
    let at = 0;
    while (at < piece.length && !this.#invalid) {
      if (this.#text !== undefined) {
        at = this.#inText(piece, at);
        continue;
      }
      const code = piece.charCodeAt(at);
      if (this.#number !== undefined) {
        if (
          (code >= 48 && code <= 57) ||
          code === 45 ||
          code === 43 ||
          code === 46 ||
          code === 101 ||
          code === 69
        ) {
          this.#number += piece[at] ?? "";
          if (this.#number.length > numberMost) this.#invalid = true;
          at += 1;
          continue;
        }
        this.#endNumber();
        continue;
      }
      if (this.#literal !== undefined) {
        const { word } = this.#literal;
        if (piece[at] !== word[this.#literal.at]) {
          this.#invalid = true;
          break;
        }
        this.#literal.at += 1;
        at += 1;
        if (this.#literal.at === word.length) {
          this.#literal = undefined;
          this.#leaf(word === "null" ? null : word === "true", word.length);
        }
        continue;
      }
      at += 1;
      // Space, tab, line feed, carriage return.
      if (code === 32 || code === 9 || code === 10 || code === 13) continue;
      this.#token(piece[at - 1] ?? "", code);
    }
    return !this.#invalid;
  }

  /** The value as far as it was kept, and whether anything was left out; no value where not JSON. */
  end() {
    if (this.#number !== undefined && !this.#invalid) this.#endNumber();
    const whole =
      !this.#invalid &&
      this.#done &&
      this.#text === undefined &&
      this.#literal === undefined;
    const value: JsonValue | undefined = whole ? this.#root?.value : undefined;
    return { value, cut: this.#cut };
  }

  #token(char: string, code: number) {
    if (this.#done) {
      this.#invalid = true;
      return;
    }
    const top = this.#stack.at(-1);
    if (char === '"') {
      if (
        top?.kind === "object" &&
        (top.state === "first" || top.state === "key")
      ) {
        this.#openText(true, top);
        return;
      }
      if (!this.#wantsValue(top)) return;
      this.#openText(false, top);
      return;
    }
    if (char === ":") {
      if (top?.kind !== "object" || top.state !== "colon") {
        this.#invalid = true;
        return;
      }
      top.state = "value";
      return;
    }
    if (char === ",") {
      if (top?.state !== "after") {
        this.#invalid = true;
        return;
      }
      top.state = top.kind === "object" ? "key" : "value";
      return;
    }
    if (char === "}" || char === "]") {
      const kind = char === "}" ? "object" : "array";
      if (
        top?.kind !== kind ||
        (top.state !== "after" && top.state !== "first")
      ) {
        this.#invalid = true;
        return;
      }
      this.#stack.pop();
      this.#kept += 1;
      this.#closed();
      return;
    }
    if (!this.#wantsValue(top)) return;
    if (char === "{" || char === "[") {
      this.#openContainer(char === "{" ? "object" : "array", top);
      return;
    }
    if (code === 45 || (code >= 48 && code <= 57)) {
      this.#number = char;
      return;
    }
    const word =
      char === "t"
        ? "true"
        : char === "f"
          ? "false"
          : char === "n"
            ? "null"
            : "";
    if (word === "") {
      this.#invalid = true;
      return;
    }
    this.#literal = { word, at: 1 };
  }

  /** Whether a value may start here; marks the answer no JSON where it may not. */
  #wantsValue(top: Frame | undefined) {
    const wants =
      top === undefined
        ? this.#root === undefined
        : top.state === "value" ||
          (top.kind === "array" && top.state === "first");
    if (!wants) this.#invalid = true;
    return wants;
  }

  /** Whether the value starting now is kept, and the most of its text kept. */
  #keeps(top: Frame | undefined) {
    if (top === undefined) return { kept: true, limit: this.#keepChars };
    if (top.target === undefined) return { kept: false, limit: 0 };
    if (top.kind === "object" && top.key === undefined) {
      return { kept: false, limit: 0 };
    }
    const room = this.#keepChars - this.#kept;
    if (room > 0) return { kept: true, limit: room };
    // Past what is kept, the root object's own leaves still are: its envelope.
    return top.depth === 0 && top.kind === "object"
      ? { kept: true, limit: envelopeText }
      : { kept: false, limit: 0 };
  }

  #openText(isKey: boolean, top: Frame | undefined) {
    // A key of an object not kept is read for `scan` alone.
    const keeps = isKey
      ? {
          kept: top?.target !== undefined,
          limit: Math.max(this.#keepChars, scanHead),
        }
      : this.#keeps(top);
    this.#text = {
      isKey,
      kept: "",
      limit: keeps.kept ? keeps.limit : 0,
      head: "",
      length: 0,
      escape: "none",
      hex: "",
    };
  }

  /** Adds characters to the text being read: to its head, and to what is kept of it. */
  #add(text: Text, chars: string) {
    if (text.head.length < scanHead) {
      text.head += chars.slice(0, scanHead - text.head.length);
    }
    if (text.kept.length < text.limit) {
      text.kept += chars.slice(0, text.limit - text.kept.length);
    }
    text.length += chars.length;
  }

  #inText(piece: string, from: number): number {
    const text = this.#text;
    if (text === undefined) return from;
    let at = from;
    while (at < piece.length) {
      if (text.escape === "slash") {
        const char = piece[at] ?? "";
        at += 1;
        if (char === "u") {
          text.escape = "unicode";
          text.hex = "";
          continue;
        }
        const plain = escapes.get(char);
        if (plain === undefined) {
          this.#invalid = true;
          return piece.length;
        }
        this.#add(text, plain);
        text.escape = "none";
        continue;
      }
      if (text.escape === "unicode") {
        const char = piece[at] ?? "";
        at += 1;
        if (!/^[0-9a-fA-F]$/u.test(char)) {
          this.#invalid = true;
          return piece.length;
        }
        text.hex += char;
        if (text.hex.length === 4) {
          this.#add(text, String.fromCharCode(Number.parseInt(text.hex, 16)));
          text.escape = "none";
        }
        continue;
      }
      this.#textRun.lastIndex = at;
      const found = this.#textRun.exec(piece);
      const stop = found === null ? piece.length : found.index;
      if (stop > at) this.#add(text, piece.slice(at, stop));
      if (found === null) return piece.length;
      const char = found[0];
      at = stop + 1;
      if (char === "\\") {
        text.escape = "slash";
        continue;
      }
      if (char !== '"') {
        // A control character written raw, which JSON never holds in a text.
        this.#invalid = true;
        return piece.length;
      }
      this.#text = undefined;
      this.#endText(text);
      return at;
    }
    return at;
  }

  #endText(text: Text) {
    const top = this.#stack.at(-1);
    if (text.isKey) {
      this.#scan.key?.(text.head);
      if (top === undefined) return;
      // A key longer than any kept puts its member out.
      const whole = text.kept.length === text.length;
      if (!whole) this.#cut = true;
      top.key = whole && top.target !== undefined ? text.kept : undefined;
      if (top.key !== undefined) this.#kept += text.length + 3;
      top.state = "colon";
      return;
    }
    this.#scan.text?.(text.head);
    if (text.limit === 0) {
      this.#cut = true;
      this.#closed();
      return;
    }
    if (text.kept.length < text.length) this.#cut = true;
    this.#leaf(text.kept, text.kept.length + 2);
  }

  #endNumber() {
    const written = this.#number ?? "";
    this.#number = undefined;
    if (!numberGrammar.test(written)) {
      this.#invalid = true;
      return;
    }
    const value = Number(written);
    if (!Number.isFinite(value)) {
      this.#invalid = true;
      return;
    }
    this.#leaf(value, written.length);
  }

  /** A leaf read whole: kept where its place is kept, and the member it ends is done. */
  #leaf(value: JsonValue, size: number) {
    const top = this.#stack.at(-1);
    if (this.#keeps(top).kept) {
      this.#put(top, value);
      this.#kept += size + 1;
    } else {
      this.#cut = true;
    }
    this.#closed();
  }

  #openContainer(kind: "object" | "array", top: Frame | undefined) {
    const keeps = this.#keeps(top).kept;
    if (!keeps) this.#cut = true;
    const target: Container | undefined = keeps
      ? kind === "object"
        ? {}
        : []
      : undefined;
    if (target !== undefined) {
      this.#put(top, target);
      this.#kept += 2;
    }
    this.#stack.push({
      kind,
      target,
      depth: top === undefined ? 0 : top.depth + 1,
      state: "first",
      key: undefined,
    });
  }

  /** Puts a value in its place: the root, an array's next item, or an object's own key. */
  #put(top: Frame | undefined, value: JsonValue) {
    if (top === undefined) {
      this.#root = { value };
      return;
    }
    const target = top.target;
    if (target === undefined) return;
    if (Array.isArray(target)) {
      target.push(value);
      return;
    }
    // As `JSON.parse` keeps a key: the object's own, `__proto__` too, never its prototype.
    Object.defineProperty(target, top.key ?? "", {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }

  /** A value ended: its parent waits for a comma or its end, or the root is done. */
  #closed() {
    const top = this.#stack.at(-1);
    if (top === undefined) {
      this.#done = true;
      return;
    }
    top.state = "after";
    top.key = undefined;
  }
}
