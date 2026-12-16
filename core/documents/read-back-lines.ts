/**
 * A made document's read-back (`madeReadBackText`) as the lines its check reads and a file made
 * again is built from (decisions RSA41, RSA73, RSA100, RSA102): each line with its place and what
 * it is by structure, and each part of it a judge may be asked of with an identity, its line and its
 * place in that line. The check's cuts, the file made again and that file's own read-back check all
 * go by those identities, never by looking for a cut line's letters again: before, a cut claim
 * reworded in a heading or the title went out in the file made again (the cold check of da31, E2
 * and E6). Pure.
 */
import { hostOfAddress, siteOf } from "../browser/domains";
import { sentencesOf } from "../orchestration/fan-in";
import { readBackCutLine, readBackRowMark } from "./made-read-back";

/**
 * What a part of a document is, by its structure: its title; a heading (a heading block, a table's
 * column names, a slide's title); a table's row, its label with its value; a statement (a sentence
 * of a paragraph, a bullet or a note); or a source, a link alone or after a short label ending in a
 * colon that code proves carries no claim ("Sources: ...", "Wise: <a wise.com link>", RSA105).
 */
export type ReadBackPartKind =
  | "title"
  | "heading"
  | "row"
  | "statement"
  | "source";

export interface ReadBackPart {
  /** Its identity: its line in the read-back, after the name, and its place in that line. */
  readonly id: string;
  readonly kind: ReadBackPartKind;
  readonly text: string;
  /** Every link it holds, which code checks against what the job read (AZ1, RSA100). */
  readonly links: readonly string[];
}

/**
 * One line of the read-back: nothing (`blank`); our label, as a PDF's footer reads it back too
 * (`ours`); the mark that the rest was never read back (`cut`); the title, or a line of a title
 * that wraps; the byline our renderer writes under it; a heading; a table's row; or the file's own
 * words (`text`).
 */
interface ReadBackLine {
  readonly kind:
    | "blank"
    | "ours"
    | "cut"
    | "title"
    | "byline"
    | "heading"
    | "row"
    | "text";
  readonly parts: readonly ReadBackPart[];
}

/** Letters and digits alone, in lower case: a line as a person reads it. */
export function lettersOf(text: string) {
  return text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Every web address in a line of a document's words. */
function addressesIn(text: string) {
  return [...text.matchAll(/https?:\/\/[^\s<>"()]+/gu)].map(([one]) => one);
}

/** A line's words with its web addresses taken out. */
function withoutAddresses(text: string) {
  return text.replaceAll(/https?:\/\/[^\s<>"()]+/gu, " ").trim();
}

/** A line of the read-back without the "# " that marks a heading. */
function bare(line: string) {
  return line.trim().replace(/^#\s+/u, "");
}

/**
 * The bare words that may label a source line, a closed list: each only says that a link follows
 * or where it comes from, never anything about what the link says ("Sources:", "See more:",
 * "Via:"). `make_document`'s renderer writes no label of its own before a link, so none is listed
 * for it. A word added here is never judged, so add one only if it can carry no claim in any
 * sentence: "official" is not one, since "Wise official site: <a look-alike's link>" says whose the
 * page is (the cold check of da33).
 */
const sourceWords: ReadonlySet<string> = new Set([
  "source",
  "sources",
  "link",
  "links",
  "see",
  "more",
  "details",
  "reference",
  "references",
  "website",
  "site",
  "page",
  "from",
  "via",
]);

/**
 * The names its links' sites go by, which a label may say whole: the site's own name, the label
 * before its suffix (`siteOf`), without its dashes ("wise", "westernunion"). Never a part of one,
 * a suffix or a sub-domain: "Best:" before acme.best, "Cheapest:" before cheapest.acme.example or
 * best-deals.example, is a claim (the cold check of da33).
 */
function hostPiecesOf(links: readonly string[]) {
  const pieces = new Set<string>();
  for (const link of links) {
    const host = hostOfAddress(link);
    if (host === undefined || /^[\d.]+$/u.test(host) || host.includes(":")) {
      continue;
    }
    const [name = ""] = siteOf(host).split(".");
    if (name !== "") pieces.add(name.replaceAll("-", ""));
  }
  return pieces;
}

/**
 * Whether code can prove a source line's label carries no claim (RSA105): read in order, each of
 * its words is a bare source word, or a run of its words, joined or apart, is the whole name of one
 * of its links' sites ("Wise" before wise.com, "Western Union" before westernunion.com). Any other
 * word ("$59", "award", "61.2") makes the line a statement for the judge.
 */
function labelNamesNoClaim(label: string, links: readonly string[]) {
  const words = lettersOf(label).split(" ").filter(Boolean);
  const pieces = hostPiecesOf(links);
  // Whether the words from `at` on read as source words and host pieces alone.
  const reads: boolean[] = Array.from(
    { length: words.length + 1 },
    () => false
  );
  reads[words.length] = true;
  for (let at = words.length - 1; at >= 0; at -= 1) {
    if (sourceWords.has(words[at] ?? "") && reads[at + 1] === true) {
      reads[at] = true;
      continue;
    }
    let joined = "";
    for (let end = at; end < words.length; end += 1) {
      joined += words[end] ?? "";
      if (pieces.has(joined) && reads[end + 1] === true) {
        reads[at] = true;
        break;
      }
    }
  }
  return words.length > 0 && reads[0] === true;
}

/** The parts of a line of the file's own words, or a table's row, each with its identity. */
function partsOf(words: string, at: number, row: boolean): ReadBackPart[] {
  return sentencesOf(words).flatMap((sentence, place): ReadBackPart[] => {
    const links = addressesIn(sentence);
    const rest = withoutAddresses(sentence);
    const count = rest
      .split(/\s+/u)
      .filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
    // Nothing a person reads as words: no part, and never carried.
    if (count === 0 && links.length === 0) return [];
    // A source is never put to the judge, so a line is one only where code proves its label
    // carries no claim (RSA105): a link alone, or a short label ending in a colon whose every
    // word is a bare source word or its own link's site's name. "Acme Pro $59: <link>" or
    // "Zentrix award winner: <link>" is a statement, judged like any other (the cold check of
    // da32, F1); before, its shape alone kept it. A symbol or a currency sign beside the link
    // ("🥇 Acme:", "★★★★★ Acme:", "✓ Sources:", "$$$ Wise:") can say a rank or a rating with no
    // word at all, so a line with one is a statement too (the cold check of da33).
    const source =
      links.length > 0 &&
      !/[\p{So}\p{Sc}]/u.test(rest) &&
      (count === 0 ||
        (count <= 3 && rest.endsWith(":") && labelNamesNoClaim(rest, links)));
    return [
      {
        id: `${String(at)}:${String(place)}`,
        kind: row ? "row" : source ? "source" : "statement",
        text: sentence,
        links,
      },
    ];
  });
}

/** The months a byline may name, in English as the renderer writes them. */
const months = String.raw`\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b`;

/**
 * The byline the renderer writes under the title ("5 December 2026", "2026-12-05", "Made for their
 * team · 2026-12-05"): the renderer writes it again on a file made again, so the old one is neither
 * judged nor kept. A line of figures alone (a table's cell) is never one.
 */
function isByline(line: string) {
  if (/^made for .+·/iu.test(line)) return true;
  if (/^\d{4}-\d{2}-\d{2}$/u.test(line)) return true;
  const named = new RegExp(months, "iu").test(line);
  return (
    named &&
    /\d/u.test(line) &&
    !/\p{L}/u.test(line.replaceAll(new RegExp(months, "giu"), ""))
  );
}

/** Whether a line is our label, as a PDF's footer reads it back with its page counter too. */
function isOurs(line: string, ours: ReadonlySet<string>) {
  return ours.has(lettersOf(line).replace(/ \d+ \d+$/u, ""));
}

/** The title a file's name gives (`documentFileName`): its dashes and underscores as spaces. */
export function titleOfName(name: string) {
  return name.replace(/\.[a-z0-9]+$/iu, "").replaceAll(/[-_]+/gu, " ");
}

/** How many lines at its head a title may wrap to before its byline. */
const titleMostLines = 3;

/**
 * Its lines as a check reads them. The title is the first line marked a heading, or the line its
 * file name gives; a title that wraps is every line before the byline under it. The byline is
 * found only under the title. A sentence of the file's own words with a link and no more than a
 * short label ending in a colon, every word of it a bare source word or its link's site's name,
 * and no symbol beside it, is a source (RSA105).
 */
export function readBackLines(readBack: string, ours: readonly string[]) {
  const [name = "", ...raw] = readBack.split("\n");
  const named = lettersOf(titleOfName(name));
  const skip = new Set(ours.map(lettersOf));
  // A title that wraps: the lines before a byline among its first few, none of them ours.
  const head = raw
    .map((line, at) => ({ line, at }))
    .filter(({ line }) => line.trim() !== "" && !isOurs(line, skip))
    .slice(0, titleMostLines + 1);
  const bylineAt = head.findIndex(({ line }) => isByline(bare(line)));
  const above = bylineAt > 0 ? head.slice(0, bylineAt) : [];
  // One line, or the unmarked pieces of one that wrapped: its pieces are no heading of their own.
  const titleLines = new Set(
    above.length === 1 ||
      above.every(({ line }) => !line.trim().startsWith("#"))
      ? above.map(({ at }) => at)
      : []
  );
  const lines: ReadBackLine[] = [];
  let titled = false;
  let begun = false;
  for (const [at, line] of raw.entries()) {
    const written = line.trim();
    const heading = written.startsWith("# ");
    const text = bare(written);
    const row = written.startsWith(readBackRowMark.trim());
    let kind: ReadBackLine["kind"];
    let parts: ReadBackPart[] = [];
    if (written === "") {
      kind = "blank";
    } else if (isOurs(written, skip)) {
      kind = "ours";
    } else if (written === readBackCutLine) {
      kind = "cut";
    } else if (titleLines.has(at)) {
      // The whole title is one part, on its first line.
      kind = "title";
      if (!titled) {
        titled = true;
        const all = [...titleLines]
          .map((one) => bare(raw[one] ?? ""))
          .join(" ")
          .trim();
        parts = [
          { id: `${String(at)}:0`, kind: "title", text: all, links: [] },
        ];
      }
    } else if (
      !titled &&
      !begun &&
      titleLines.size === 0 &&
      (heading || (named !== "" && lettersOf(written) === named))
    ) {
      titled = true;
      kind = "title";
      parts = [{ id: `${String(at)}:0`, kind: "title", text, links: [] }];
    } else if (!begun && isByline(text)) {
      kind = "byline";
    } else if (heading) {
      begun = true;
      kind = "heading";
      parts =
        text === ""
          ? []
          : [{ id: `${String(at)}:0`, kind: "heading", text, links: [] }];
    } else {
      begun = true;
      kind = row ? "row" : "text";
      // A line of theirs that starts with "#", set apart by `make_document`, read as written.
      const words = row
        ? written.slice(readBackRowMark.trim().length).trim()
        : written.startsWith("\\#")
          ? written.slice(1)
          : written;
      parts = partsOf(words, at, row);
    }
    lines.push({ kind, parts });
  }
  return { name, lines };
}
