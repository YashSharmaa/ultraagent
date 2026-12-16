/**
 * From what a model asked for to the page that is stored (wave 4, A). Every word goes through one
 * cleaner on its way in, so nothing personal is kept that the person did not ask for (decision
 * HP4): a card number is scrubbed, as everywhere; a piece that shows a booking's stand-in is left
 * off whole; and an email address or a phone-length number is replaced by a few words saying it
 * was left off, unless they asked for contact details on the page. Pictures and the facts beside
 * them come from the server's own reading of each page, handed in as `seen`. Pure.
 */
import {
  carriesStandIn,
  showsMaskedStandIn,
  showsStandIn,
} from "../browser/stand-ins";
import { shownLink } from "../cards/caption";
import { scanForCards } from "../safety/card-guard";
import { asUntrustedData } from "../safety/untrusted";
import { z } from "zod";
import type {
  PageFacts,
  PageInput,
  PagePicture,
  StoredBlock,
  StoredPage,
} from "./model";

/** What the server found on one page a block named. */
export interface SeenPage {
  readonly picture?: PagePicture | undefined;
  readonly facts?: PageFacts | undefined;
  /** The page's own name for what it is about, from its markup. */
  readonly name?: string | undefined;
}

const emailPattern = () =>
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
/**
 * Seven digits or more, written as a phone number is: spaces, dots, dashes and brackets between
 * them. A comma is not one, so "$1,250,000" stays, and a date or a clock time never matches.
 */
const phonePattern = () =>
  /(?<![\p{L}\p{N}])\+?\(?\d(?:[\s().-]{0,2}\d){6,14}(?!\p{N})/gu;
const isoDate = /^\d{4}-\d{2}-\d{2}$/u;

export interface TextRules {
  readonly keepContacts: boolean;
  readonly leftOff: { readonly email: string; readonly number: string };
  /**
   * Whether a number is one the person gave us themselves: their verified number, or one they
   * wrote in what they asked (XH3, `ownNumberMatcher`). A contact block's order button keeps its
   * number only when it is, or when they asked for contact details on the page; never one read
   * off a file, which could be anyone's.
   */
  readonly isOwnNumber?: ((number: string) => boolean) | undefined;
}

function holdsStandIn(text: string) {
  return showsStandIn(text) || carriesStandIn(text) || showsMaskedStandIn(text);
}

/** A link written as markup, "[label](address)", which a caption would show as it stands (S05). */
const linkMarkup = () =>
  /\[([^[\]\n]{1,200})\]\((https?:\/\/[^\s()]{1,2000})\)/gu;

/** The piece as a page shows it, or undefined when nothing of it may be shown. */
export function pageText(text: string | undefined, rules: TextRules) {
  if (text === undefined || holdsStandIn(text)) return undefined;
  // A link's label stays in the words; its address goes to the page's sources (`linksIn`).
  let cleaned = scanForCards(
    asUntrustedData(text.replaceAll(linkMarkup(), "$1"))
  )
    .scrubbed.replaceAll(/[ \t\f\v ]+/gu, " ")
    .replaceAll(/\s*\n\s*/gu, "\n")
    .trim();
  if (!rules.keepContacts) {
    cleaned = withLinksWhole(cleaned, (around) =>
      around
        .replaceAll(emailPattern(), rules.leftOff.email)
        .replaceAll(phonePattern(), (match) =>
          isoDate.test(match.trim()) ? match : rules.leftOff.number
        )
    );
  }
  return cleaned === "" || holdsStandIn(cleaned) ? undefined : cleaned;
}

/** A web address in running words, up to the first space; its closing punctuation is the words'. */
const linkInWords = () => /https?:\/\/[^\s<>"]+/gu;
const linkTail = /[.,;:!?)\]'"”’]+$/u;

/**
 * The words cleaned around each link, and each link kept whole (QC4): a statute's address and a
 * circular's file name went out with "[number left off]" in their digits. A link is cleaned only by
 * the page's link rule (`shownLink`, HP11), which takes out a value that names someone or reads as a
 * phone number; one that still carries an address is left off whole, never rewritten inside.
 */
function withLinksWhole(text: string, clean: (words: string) => string) {
  let out = "";
  let from = 0;
  for (const found of text.matchAll(linkInWords())) {
    const raw = found[0];
    const link = raw.replace(linkTail, "");
    const at = found.index;
    out += clean(text.slice(from, at));
    const shown = shownLink(link);
    // As written where the rule took nothing out of it, so its spelling is theirs.
    out +=
      shown === undefined
        ? ""
        : URL.canParse(link) && shown === new URL(link).href
          ? link
          : shown;
    from = at + link.length;
  }
  return out + clean(text.slice(from));
}

/** A required piece: when the cleaner takes all of it, what is left is said plainly. */
function required(text: string, rules: TextRules) {
  return pageText(text, rules) ?? "…";
}

const numberSchema = z.number();

/** A cell as a page shows it: a number written out as a person reads it, a word cleaned. */
function cell(value: string | number | null, rules: TextRules) {
  if (value === null) return null;
  const number = numberSchema.safeParse(value);
  if (number.success) {
    return number.data.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  return pageText(String(value), rules) ?? null;
}

function optional(text: string | undefined, rules: TextRules) {
  return pageText(text, rules);
}

function words(list: readonly string[], rules: TextRules) {
  return list.flatMap((item) => {
    const kept = pageText(item, rules);
    return kept === undefined ? [] : [kept];
  });
}

/**
 * What the server read of a page, with its link cleaned as a source's is: the link is the page's
 * own address, and a page read in a booking can carry the person's details in it (HP11).
 */
function seenPage(page: SeenPage | undefined): SeenPage | undefined {
  if (page?.facts?.link === undefined) return page;
  return {
    ...page,
    facts: { ...page.facts, link: shownLink(page.facts.link) },
  };
}

/**
 * One line of a table written as markup: "| a | b |", or "a | b | c" with no border, or "a | b"
 * with none where a rule line marks it as a table's (`ruled`, OX16).
 */
function pipeCells(line: string, ruled = false) {
  const trimmed = line.trim();
  const bordered = trimmed.startsWith("|") && trimmed.endsWith("|");
  const inner = bordered ? trimmed.slice(1, -1) : trimmed;
  const cells = inner.split("|").map((piece) => piece.trim());
  return cells.length >= (bordered || ruled ? 2 : 3) ? cells : undefined;
}

/** The rule under a markup table's heading row: "|---|:---:|". */
const pipeRule = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/u;

type InputBlock = NonNullable<PageInput["sections"][number]["blocks"]>[number];
type TablePart = Extract<InputBlock, { type: "table" }>;
type WordsPart = Extract<InputBlock, { type: "text" }>;

/**
 * Words with a table written as markup in them, as the parts a page shows (OS-2): the words, and
 * each table as a table block, so no pipe reaches a caption or a summary (S05's card showed one).
 * A table is two lines or more with the same number of cells, its rule line left out. Pure.
 */
export function tablesIn(text: string): readonly (WordsPart | TablePart)[] {
  const lines = text.split("\n");
  const parts: (WordsPart | TablePart)[] = [];
  let said: string[] = [];
  let at = 0;
  while (at < lines.length) {
    const ruled = pipeRule.test(lines[at + 1] ?? "");
    const head = pipeCells(lines[at] ?? "", ruled);
    let end = at + 1;
    const rows: string[][] = [];
    if (head !== undefined) {
      if (ruled) end += 1;
      while (end < lines.length) {
        const cells = pipeCells(lines[end] ?? "", ruled);
        if (cells?.length !== head.length) break;
        rows.push(cells);
        end += 1;
      }
    }
    if (head === undefined || rows.length === 0) {
      said.push(lines[at] ?? "");
      at += 1;
      continue;
    }
    const before = said.join("\n").trim();
    if (before !== "") parts.push({ type: "text", text: before });
    said = [];
    const width = Math.min(head.length, 8);
    parts.push({
      type: "table",
      columns: head
        .slice(0, width)
        .map((piece) => (piece === "" ? "–" : piece.slice(0, 80))),
      rows: rows
        .slice(0, 60)
        .map((row) =>
          row
            .slice(0, width)
            .map((piece) => (piece === "" ? null : piece.slice(0, 200)))
        ),
    });
    at = end;
  }
  const after = said.join("\n").trim();
  if (after !== "") parts.push({ type: "text", text: after });
  return parts;
}

/** Each address written as link markup anywhere in what was asked for, for the page's sources. */
function linksIn(input: PageInput): readonly string[] {
  return [...JSON.stringify(input).matchAll(linkMarkup())].map(
    (found) => found[2] ?? ""
  );
}

/** A text block as its words and tables (`tablesIn`). */
function withTables(block: InputBlock): readonly InputBlock[] {
  return block.type === "text" ? tablesIn(block.text) : [block];
}

function blocksOf(
  section: PageInput["sections"][number],
  rules: TextRules,
  seen: ReadonlyMap<string, SeenPage>,
  lead: readonly TablePart[] = []
): StoredBlock[] {
  const blocks: StoredBlock[] = [
    ...lead,
    ...(section.paragraphs ?? []).flatMap((text) =>
      withTables({ type: "text" as const, text })
    ),
    ...(section.bullets && section.bullets.length > 0
      ? [{ type: "list" as const, items: section.bullets }]
      : []),
    ...(section.blocks ?? []).flatMap(withTables),
  ].flatMap((block): StoredBlock[] => {
    const lookup = (url: string | undefined) =>
      url === undefined ? undefined : seenPage(seen.get(url));
    switch (block.type) {
      case "text": {
        const text = pageText(block.text, rules);
        return text === undefined ? [] : [{ type: "text", text }];
      }
      case "list": {
        const items = words(block.items, rules);
        return items.length === 0
          ? []
          : [{ type: "list", items, ordered: block.ordered }];
      }
      case "table":
        return [
          {
            type: "table",
            caption: optional(block.caption, rules),
            columns: block.columns.map((column) => required(column, rules)),
            rows: block.rows.map((row) =>
              block.columns.map((_, at) => cell(row[at] ?? null, rules))
            ),
            highlight:
              block.highlight !== undefined &&
              block.highlight < block.rows.length
                ? block.highlight
                : undefined,
          },
        ];
      case "comparison":
        return [
          {
            type: "comparison",
            caption: optional(block.caption, rules),
            options: block.options.map((option) => {
              const page = lookup(option.page_url);
              return {
                name: required(option.name, rules),
                note: optional(option.note, rules),
                picture: page?.picture,
                facts: page?.facts,
              };
            }),
            rows: block.rows.map((row) => ({
              label: required(row.label, rules),
              values: block.options.map((_, at) =>
                cell(row.values[at] ?? null, rules)
              ),
              better: row.better,
            })),
            pick: block.pick,
          },
        ];
      case "cards":
        return [
          {
            type: "cards",
            cards: block.cards.map((card) => {
              const page = lookup(card.page_url);
              return {
                title: required(card.title, rules),
                price: optional(card.price, rules),
                why: optional(card.why, rules),
                details: card.details ? words(card.details, rules) : undefined,
                badge: optional(card.badge, rules),
                picture: page?.picture,
                facts: page?.facts,
              };
            }),
          },
        ];
      case "chart":
        return [
          {
            ...block,
            title: required(block.title, rules),
            unit: optional(block.unit, rules),
            caption: optional(block.caption, rules),
            labels: block.labels.map((label) => required(label, rules)),
            series: block.series.map((series) => ({
              name: required(series.name, rules),
              values: block.labels.map((_, at) => series.values[at] ?? null),
            })),
          },
        ];
      case "callout": {
        const text = pageText(block.text, rules);
        return text === undefined
          ? []
          : [
              {
                type: "callout",
                tone: block.tone,
                title: optional(block.title, rules),
                text,
              },
            ];
      }
      case "pick": {
        const page = lookup(block.page_url);
        return [
          {
            type: "pick",
            title: required(block.title, rules),
            text: required(block.text, rules),
            picture: page?.picture,
            facts: page?.facts,
          },
        ];
      }
      case "image": {
        const page = lookup(block.page_url);
        // No picture could be fetched, so there is no image to show.
        if (!page?.picture) return [];
        return [
          {
            type: "image",
            caption: optional(block.caption, rules) ?? page.name,
            picture: page.picture,
            facts: page.facts,
          },
        ];
      }
      case "stats":
        return [
          {
            type: "stats",
            items: block.items.map((item) => ({
              label: required(item.label, rules),
              value: required(item.value, rules),
              note: optional(item.note, rules),
            })),
          },
        ];
      case "steps":
        return [
          {
            type: "steps",
            items: block.items.map((item) => ({
              title: required(item.title, rules),
              text: optional(item.text, rules),
              when: optional(item.when, rules),
            })),
          },
        ];
      case "contact": {
        const hours =
          block.hours === undefined ? [] : words(block.hours, rules);
        const address = optional(block.map?.address, rules);
        const mapLabel = optional(block.map?.label, rules);
        // A number on a page only where they asked for contact details there, or one they gave.
        const message = optional(block.whatsapp?.message, rules);
        const orderLabel = optional(block.whatsapp?.label, rules);
        const theirs =
          block.whatsapp !== undefined &&
          (rules.isOwnNumber?.(block.whatsapp.number) ?? false);
        const whatsapp =
          (rules.keepContacts || theirs) &&
          block.whatsapp !== undefined &&
          message !== undefined &&
          orderLabel !== undefined
            ? { number: block.whatsapp.number, message, label: orderLabel }
            : undefined;
        const map =
          address !== undefined && mapLabel !== undefined
            ? { address, label: mapLabel }
            : undefined;
        if (hours.length === 0 && map === undefined && whatsapp === undefined)
          return [];
        return [
          {
            type: "contact",
            hours: hours.length === 0 ? undefined : hours,
            map,
            whatsapp,
          },
        ];
      }
      default:
        return [];
    }
  });
  return blocks;
}

/**
 * Only an ordinary web address is a source, through `shownLink`: a link that carries a stand-in
 * is not kept, and a session, a tracker or anyone's details in it are taken out or it is dropped
 * (HP11). A link is never contact details the person asked for, so this holds either way.
 */
function cleanSources(sources: PageInput["sources"], rules: TextRules) {
  const kept: StoredPage["sources"][number][] = [];
  for (const source of sources) {
    const url = shownLink(source.url);
    if (url === undefined) continue;
    if (kept.some((other) => other.url === url)) continue;
    kept.push({ url, title: optional(source.title, rules) });
  }
  return kept;
}

/** A zone a clock knows, by name. Anything else is left off, and the page reads as UTC. */
function knownZone(zone: string | undefined): zone is string {
  if (zone === undefined || zone.length > 64) return false;
  try {
    return (
      Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions()
        .timeZone !== ""
    );
  } catch {
    return false;
  }
}

export function assemblePage(
  input: PageInput,
  options: {
    readonly checkedAt: number;
    readonly until: number;
    readonly madeBy: string;
    readonly hero?: PagePicture | undefined;
    readonly seen: ReadonlyMap<string, SeenPage>;
    readonly leftOff: TextRules["leftOff"];
    readonly isOwnNumber?: TextRules["isOwnNumber"];
    /** The conversation's time zone, so its days read on their clock (OS-5). */
    readonly zone?: string | undefined;
  }
): StoredPage {
  const rules: TextRules = {
    keepContacts: input.keep_contact_details,
    leftOff: options.leftOff,
    isOwnNumber: options.isOwnNumber,
  };
  // A summary's table goes to the top of the first section, and its words stay the summary (OS-2).
  const summaryParts =
    input.summary === undefined ? [] : tablesIn(input.summary);
  const summary = summaryParts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
  const summaryTables = summaryParts.flatMap((part) =>
    part.type === "table" ? [part] : []
  );
  // An address written as link markup is one of the page's sources, its label kept in the words.
  const sources = [
    ...input.sources,
    ...linksIn(input).flatMap((url) =>
      input.sources.some((source) => source.url === url) ? [] : [{ url }]
    ),
  ];
  const page: StoredPage = {
    v: 1,
    kind: input.kind,
    title: required(input.title, rules),
    summary: optional(summary === "" ? undefined : summary, rules),
    madeFor: optional(input.made_for, rules),
    checkedAt: options.checkedAt,
    until: options.until,
    hero: options.hero,
    sections: input.sections.map((section, at) => ({
      heading: required(section.heading, rules),
      blocks: blocksOf(
        section,
        rules,
        options.seen,
        at === 0 ? summaryTables : []
      ).slice(0, 40),
    })),
    sources: cleanSources(sources, rules).slice(0, 60),
    madeBy: options.madeBy,
    keepsContacts: input.keep_contact_details,
  };
  if (knownZone(options.zone)) page.zone = options.zone;
  return page;
}
