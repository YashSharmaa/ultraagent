/**
 * A small scanner for markup, in one pass with no backtracking, so no input can make it
 * slow. It never resolves a document type or a custom entity, which rules out the
 * billion laughs by construction. Long documents give the event loop its turn, and a
 * clock can end the walk.
 */
import { PortError } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";

/** The clock and the point at which reading has gone on long enough. */
export class ReadBudget {
  readonly #deadline: number;
  readonly #now: () => number;
  readonly #signal: AbortSignal;
  #sinceYield = 0;

  constructor(maxMs: number, now: () => number, signal: AbortSignal) {
    this.#now = now;
    this.#deadline = now() + maxMs;
    this.#signal = signal;
  }

  check() {
    this.#signal.throwIfAborted();
    if (this.#now() > this.#deadline) {
      throw new PortError(
        mediaFailureCodes.timedOut,
        "Reading this file took too long."
      );
    }
  }

  /** Call as work goes by. Every so often it lets everyone else run, and checks the time. */
  async spent(chars: number) {
    this.#sinceYield += chars;
    if (this.#sinceYield < 64 * 1024) return;
    this.#sinceYield = 0;
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    this.check();
  }
}

export interface MarkupVisitor {
  /** Return false to stop reading. */
  open?(
    name: string,
    attributes: string,
    selfClosing: boolean
  ): boolean | undefined;
  close?(name: string): boolean | undefined;
  text?(raw: string): boolean | undefined;
}

/** A name without its namespace prefix, in lower case when the markup ignores case. */
function localName(raw: string, lowerCase: boolean) {
  const colon = raw.lastIndexOf(":");
  const name = colon === -1 ? raw : raw.slice(colon + 1);
  return lowerCase ? name.toLowerCase() : name;
}

function isNameEnd(code: number) {
  return (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    code === 0x2f ||
    code === 0x3e
  );
}

/** Where a tag really ends, stepping over `>` inside a quoted attribute. */
function tagEnd(markup: string, from: number) {
  let quote = 0;
  for (let at = from; at < markup.length; at += 1) {
    const code = markup.charCodeAt(at);
    if (quote !== 0) {
      if (code === quote) quote = 0;
    } else if (code === 0x22 || code === 0x27) {
      quote = code;
    } else if (code === 0x3e) {
      return at;
    }
  }
  return -1;
}

export async function walkMarkup(
  markup: string,
  visitor: MarkupVisitor,
  budget: ReadBudget,
  options: {
    readonly lowerCaseNames?: boolean;
    /** Elements whose contents are skipped unread, such as a script. */
    readonly skipContents?: ReadonlySet<string>;
  } = {}
) {
  const lowerCase = options.lowerCaseNames === true;
  // Once, however many elements get skipped, or a page of them could take forever.
  // Only A to Z, so every position in it is the same position in the original.
  let lowered: string | undefined;
  const findCloser = (closer: string, from: number) => {
    if (!lowerCase) return markup.indexOf(closer, from);
    lowered ??= markup.replaceAll(/[A-Z]+/gu, (run) => run.toLowerCase());
    return lowered.indexOf(closer, from);
  };
  let at = 0;
  /* oxlint-disable eslint/no-await-in-loop -- It yields as it goes, and that is the point. */
  while (at < markup.length) {
    const open = markup.indexOf("<", at);
    const textEnd = open === -1 ? markup.length : open;
    if (textEnd > at && visitor.text?.(markup.slice(at, textEnd)) === false) {
      return;
    }
    await budget.spent(textEnd - at + 1);
    if (open === -1) return;

    if (markup.startsWith("<!--", open)) {
      const end = markup.indexOf("-->", open + 4);
      if (end === -1) return;
      at = end + 3;
      continue;
    }
    if (markup.startsWith("<![CDATA[", open)) {
      const end = markup.indexOf("]]>", open + 9);
      if (end === -1) return;
      // Text as it stands. Marked so a caller does not read entities into it.
      if (
        visitor.text?.(markup.slice(open + 9, end).replaceAll("&", "&amp;")) ===
        false
      ) {
        return;
      }
      at = end + 3;
      continue;
    }
    const end = tagEnd(markup, open + 1);
    if (end === -1) return;
    const first = markup.charCodeAt(open + 1);
    // A declaration or a document type. A custom entity defined there means nothing here.
    if (first === 0x21 || first === 0x3f) {
      at = end + 1;
      continue;
    }
    const closing = first === 0x2f;
    let nameEnd = open + (closing ? 2 : 1);
    while (nameEnd < end && !isNameEnd(markup.charCodeAt(nameEnd)))
      nameEnd += 1;
    const name = localName(
      markup.slice(open + (closing ? 2 : 1), nameEnd),
      lowerCase
    );
    at = end + 1;
    if (closing) {
      if (visitor.close?.(name) === false) return;
      continue;
    }
    const selfClosing = markup.charCodeAt(end - 1) === 0x2f;
    if (
      visitor.open?.(name, markup.slice(nameEnd, end), selfClosing) === false
    ) {
      return;
    }
    if (!selfClosing && options.skipContents?.has(name)) {
      const found = findCloser(`</${name}`, at);
      if (found === -1) return;
      await budget.spent(found - at);
      at = found;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

const namedEntities: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
  ["ndash", "–"],
  ["mdash", "—"],
  ["hellip", "…"],
  ["rsquo", "’"],
  ["lsquo", "‘"],
  ["rdquo", "”"],
  ["ldquo", "“"],
  ["copy", "©"],
  ["reg", "®"],
  ["trade", "™"],
  ["bull", "•"],
  ["middot", "·"],
  ["euro", "€"],
  ["pound", "£"],
  ["yen", "¥"],
  ["cent", "¢"],
  ["times", "×"],
]);

export function decodeEntities(text: string) {
  if (!text.includes("&")) return text;
  return text.replaceAll(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/giu,
    (
      whole,
      decimal: string | undefined,
      hex: string | undefined,
      name: string | undefined
    ) => {
      if (name !== undefined) return namedEntities.get(name) ?? whole;
      const code = decimal ? Number(decimal) : Number.parseInt(hex ?? "", 16);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : "";
    }
  );
}

/** One attribute of a tag, by name. */
export function attributeOf(attributes: string, name: string) {
  const pattern = new RegExp(
    `(?:^|[\\s:])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
    "u"
  );
  const match = pattern.exec(attributes);
  const value = match?.[1] ?? match?.[2];
  return value === undefined ? undefined : decodeEntities(value);
}
