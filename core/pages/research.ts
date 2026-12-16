/**
 * Background research as a hosted page (wave 4, A; decision HP10): what the
 * judge let stand, the photo and the price of each thing compared, and the sources. What nothing
 * read could confirm and nothing found wrong is said with what was found, under its one marker,
 * and the one thing it could not find out that bears on their ask is one line (decision DDD3, the
 * founders' ruling of 2026-11-20: no "couldn't confirm" lists). It is built by code from the same things the result's PDF was (DR9): only claims
 * the judge kept or hedged, in the worker's words, and only addresses the system itself recorded.
 * A card per page compared shows that page's own photo and price, read from its markup by code,
 * with the kept claim that cites it beneath; nothing a model wrote picks what a card shows. Pure.
 */
import { sourcesOf } from "../documents/report";
import { sentencesOf } from "../orchestration/fan-in";
import { leadLines, saidTableLines } from "../orchestration/pick";
import type { LeadWords, SettledLead } from "../orchestration/pick";
import type { EvidenceItem, WorkerClaim } from "../orchestration/report";
// The one gap a person is told, as the message and every made file say it (CNX1).
import { gapsToSay } from "../orchestration/fan-in";
import { pageText } from "./assemble";
import type { TextRules } from "./assemble";
import type { PageBlockInput, PageInput, StoredPage } from "./model";
import { pageInputSchema } from "./model";
import { hostOfAddress, siteOf } from "../browser/domains";
import { sitesTheyGave } from "../browser/steps";
import { mentions } from "../research/grid/rows";

/** Letters and digits alone, to find a claim in the page however it was laid out. */
function plain(text: string) {
  return text.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "");
}

/**
 * Whether the page holds every kept finding, each read as the page shows it (decision SXS1-6): its
 * cleaner keeps a link's label in the words and takes its address to the sources (`pageText`). The
 * check read the finding as the worker typed it, so one that opened with a link written as markup,
 * "[Granola pricing](its address)", was never found, and the acceptance run's research (06,
 * 2026-11-26) went as the PDF. A finding the cleaner shows none of is not held, so the PDF stands
 * in, as before.
 */
export function pageHoldsEvery(
  request: PageInput,
  page: StoredPage,
  claims: readonly WorkerClaim[],
  leftOff: TextRules["leftOff"]
) {
  const holds = plain(JSON.stringify(page));
  const rules: TextRules = {
    keepContacts: request.keep_contact_details,
    leftOff,
  };
  return claims.every((claim) => {
    const shown = pageText(claim.text, rules);
    return shown !== undefined && holds.includes(plain(shown).slice(0, 40));
  });
}

/** At most this many pages get a card: past it the list says the rest. */
const mostCards = 6;

/**
 * A line held to `most` characters by whole sentences, or past one sentence by whole words, so a
 * figure is never half said ("€1,2" of "€1,250"; decision CG2). The first sentence always leads.
 */
function sentencesWithin(text: string, most: number) {
  if (text.length <= most) return text;
  let kept = "";
  for (const sentence of sentencesOf(text)) {
    const next = kept === "" ? sentence : `${kept} ${sentence}`;
    if (next.length > most) break;
    kept = next;
  }
  if (kept !== "") return kept;
  const cut = text.slice(0, most + 1);
  const end = cut.search(/\s\S*$/u);
  return (end > 0 ? cut.slice(0, end) : cut.slice(0, most)).trimEnd();
}

/** The most a table's cell holds on a page (`cellSchema` in `model.ts`). */
const cellMost = 200;

/** A table's cell within its room: whole, or cut by `sentencesWithin` and marked with "…". */
function cellWithin(cell: string) {
  return cell.length <= cellMost
    ? cell
    : `${sentencesWithin(cell, cellMost - 1)}…`;
}

/**
 * Lines held to `most` characters, each whole, in order: the pick leads, and a part or a row that
 * does not fit is left to the page behind the card rather than cut (CG2). Undefined for none.
 */
function linesWithin(lines: readonly string[], most: number) {
  const kept: string[] = [];
  let length = 0;
  for (const line of lines) {
    const added = (kept.length === 0 ? 0 : 1) + line.length;
    if (length + added > most) break;
    kept.push(line);
    length += added;
  }
  if (kept.length > 0) return kept.join("\n");
  const [first] = lines;
  return first === undefined ? undefined : sentencesWithin(first, most);
}

/**
 * Whether the person's own words ask for the answer as a page ("make it a page", "on a page I can
 * share"), so a research result goes as one however short it is (decision PR9). It only shapes how
 * the result goes, never whether anything is done.
 */
export function asksForAPage(request: string) {
  return /\b(?:web\s?)?page\b/iu.test(request);
}

/**
 * Whether words name a file's form (decision OWN5): a PDF, a spreadsheet, a Word file or a deck,
 * so a full answer they asked as a file is still made as one. Read in their own words, and in the
 * job's own assignment where it is still there: a job with no parts has its assignment cleared as
 * it ends, before its answer is made. It only shapes how the result goes, never whether anything
 * is done.
 */
export function asksForAFile(words: string) {
  return /\b(?:pdf|spreadsheet|sheet|excel|xlsx|csv|word (?:doc|document|file)|docx|deck|slides|powerpoint|pptx)\b/iu.test(
    words
  );
}

/** A file's form we make from what a job found, as their words name it (CMD4). */
export type FileFormAsked = "pdf" | "docx";

/**
 * The form of file their words name by its own name, of those we make from a job's findings: a
 * PDF, or a Word file (decision CMD4). Only a guess, taken where the decision layer's reading of
 * the form they ask the result in is unsure or did not come (`askedFileForm`, CMD7): "this pdf"
 * named as a source matches too. Where both are named, the PDF. It only shapes how the result
 * goes, never whether anything is done.
 */
export function fileFormAsked(words: string): FileFormAsked | undefined {
  if (/\bpdf\b/iu.test(words)) return "pdf";
  if (/\b(?:word (?:doc|document|file)|docx)\b/iu.test(words)) return "docx";
  return undefined;
}

interface ResearchInput {
  readonly title: string;
  /**
   * What was asked, as `askedForFile` gives it: never the judge's wider window. Empty leaves their
   * words off the page, as the other-turn guard does (SXS2-P1-6).
   */
  readonly request: string;
  readonly kept: readonly WorkerClaim[];
  readonly hedged: readonly WorkerClaim[];
  readonly couldNotCheck: readonly string[];
  readonly evidence: readonly EvidenceItem[];
  /** The judge could not be asked, so nothing here was checked against its sources. */
  readonly unchecked: boolean;
  /** The worker's pick, parts and comparison as code settled them: the page's lead (RPK6). */
  readonly lead?: SettledLead | undefined;
  /** The fixed words the lead is said in, the same as the message's. */
  readonly leadWords?: LeadWords | undefined;
  /**
   * That the job was a comparison planned as a grid (SXSY2-1): its lead line under the title is
   * then only the pick's or a table's cells, each a fact that answers an item of the plan, or none
   * (PBU9), never the first finding, which may answer nothing they asked.
   */
  readonly planned?: boolean | undefined;
  readonly words: {
    readonly found: string;
    readonly compared: string;
    /** Said once ahead of what nothing read could confirm, as the message's marker says it (ANA1). */
    readonly doubted: string;
    /** The one thing it could not find out that bears on their ask, `{{gap}}` (DDD3). */
    readonly gap: string;
    readonly asked: string;
    readonly checkedNote: string;
    readonly uncheckedNote: string;
  };
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return url;
  }
}

/** The pages the kept claims cite, each once, in the order they are first cited. */
export function citedPages(
  claims: readonly WorkerClaim[],
  evidence: readonly EvidenceItem[]
) {
  const byId = new Map(evidence.map((item) => [item.id, item]));
  const pages: { readonly url: string; readonly claim: WorkerClaim }[] = [];
  for (const claim of claims) {
    for (const id of claim.evidence) {
      const item = byId.get(id);
      if (
        item?.url !== undefined &&
        item.kind === "page" &&
        !pages.some((page) => page.url === item.url)
      ) {
        pages.push({ url: item.url, claim });
      }
    }
  }
  return pages;
}

/** An option's name, and its name before a qualifier ("Lagoon Cove Resort" of "..., Goa"). */
function namesOfOption(option: string) {
  const head = option.split(/\s+[-–—|·]\s+|,\s+|\s*\(/u)[0]?.trim() ?? "";
  return head !== "" && head !== option ? [option, head] : [option];
}

/**
 * One card per option the answer weighs (STY4): the first kept finding naming it (and no other
 * option), titled by the option's name. Its page, whose picture, price and rating the card shows
 * (`assemblePage`), is one that finding cites and that is this option's own (STY10): a page whose
 * own markup names it and no other option, or, where its markup names nothing, a page on a site the
 * person gave; a page on a site they gave first. A search page ("Google Travel") is no option's
 * page: a card whose findings cite only such pages goes with no page, so another hotel's photo or
 * price never shows under this one's name. An option no finding names is carded, with no page
 * under it, only by its price line in a priced choice (STY17); else undefined, so no option goes
 * uncarded beside another's card. The options are code's (`optionsWeighed`).
 */
function optionCards(
  options: readonly string[],
  kept: readonly WorkerClaim[],
  evidence: readonly EvidenceItem[],
  request: string,
  namesByUrl: ReadonlyMap<string, string>,
  /** The lead's price lines, each naming its option (STY3). */
  prices: readonly string[] = []
) {
  const byId = new Map(evidence.map((item) => [item.id, item]));
  const theirs = new Set(sitesTheyGave(request));
  const naming = (option: string, text: string) =>
    namesOfOption(option).some((name) => mentions(name, text));
  const onTheirSite = (url: string) => {
    const host = hostOfAddress(url);
    return host !== undefined && theirs.has(siteOf(host));
  };
  const optionsOwn = (option: string, url: string) => {
    const named = namesByUrl.get(url);
    return named === undefined
      ? onTheirSite(url)
      : naming(option, named) &&
          !options.some((other) => other !== option && naming(other, named));
  };
  const cards = options.map((option) => {
    const aboutIt = kept.filter(
      ({ text }) =>
        naming(option, text) &&
        !options.some((other) => other !== option && naming(other, text))
    );
    const found = aboutIt.flatMap((claim) =>
      claim.evidence.flatMap((id) => {
        const item = byId.get(id);
        return item?.kind === "page" &&
          item.url !== undefined &&
          optionsOwn(option, item.url)
          ? [{ url: item.url, claim }]
          : [];
      })
    );
    const chosen = found.find(({ url }) => onTheirSite(url)) ?? found[0];
    const [first] = aboutIt;
    // In a priced choice, an option nothing kept names still gets its card, with no page under it
    // and its price line, or the line that it could not be priced, as what was found (STY17): the
    // founder's two hotels show both, never one card or none. Elsewhere it has none (STY4).
    if (chosen === undefined && first === undefined) {
      const line = prices.find((price) => naming(option, price));
      return line === undefined
        ? undefined
        : { title: option.slice(0, 140), why: line.slice(0, 300) };
    }
    return chosen === undefined
      ? { title: option.slice(0, 140), why: (first?.text ?? "").slice(0, 300) }
      : {
          title: option.slice(0, 140),
          page_url: chosen.url,
          why: chosen.claim.text.slice(0, 300),
        };
  });
  return cards.every((card) => card !== undefined) ? cards : undefined;
}

/**
 * The page as a request, the same shape a model's would be, so it goes through the same cleaner,
 * picture fetching and renderer. `named` are the pages whose cards want a photo.
 */
export function researchPageRequest(
  input: ResearchInput,
  /** The name each page gives itself in its markup, for its card's title, where known. */
  namesByUrl: ReadonlyMap<string, string> = new Map()
): PageInput {
  const pages = citedPages(input.kept, input.evidence).slice(0, mostCards);
  // Where the answer weighs two options or more, a card is an option's or there is none (STY4).
  const weighed = input.lead?.options ?? [];
  const ofOptions =
    weighed.length >= 2
      ? (optionCards(
          weighed.slice(0, mostCards),
          input.kept,
          input.evidence,
          input.request,
          namesByUrl,
          input.lead?.prices
        ) ?? [])
      : undefined;
  const cards: PageBlockInput[] =
    ofOptions !== undefined
      ? ofOptions.length >= 2
        ? [{ type: "cards", cards: ofOptions }]
        : []
      : pages.length >= 2
        ? [
            {
              type: "cards",
              cards: pages.map((page) => ({
                title: (namesByUrl.get(page.url) ?? hostOf(page.url)).slice(
                  0,
                  140
                ),
                page_url: page.url,
                why: page.claim.text.slice(0, 300),
              })),
            },
          ]
        : [];
  // What nothing read could confirm, said with what was found under its one marker, and the one
  // gap that bears on their ask as one line: never a list headed "What I couldn't confirm" (DDD3),
  // and the gap the message says, never our own check's line (CNX1).
  const doubted = input.hedged.map((claim) => claim.text);
  const [gap] = gapsToSay(input.couldNotCheck);
  // The pick, the doubt under it, and the table lead the page in the message's own words (RPK6).
  const lead = input.leadWords === undefined ? undefined : input.lead;
  const lines =
    lead === undefined || input.leadWords === undefined
      ? []
      : leadLines(lead, input.leadWords);
  const pick = lead?.pick;
  const partLines = lines.slice(
    pick === undefined
      ? 0
      : pick === "unsettled" || pick.doubts.length === 0
        ? 1
        : 2
  );
  const unlisted = input.kept.filter(
    (claim) => !partLines.some((line) => line.includes(claim.text))
  );
  const compared: PageBlockInput[] = [
    ...(pick === undefined
      ? []
      : pick === "unsettled"
        ? [
            {
              type: "callout" as const,
              tone: "note" as const,
              text: lines[0] ?? "",
            },
          ]
        : [
            {
              type: "pick" as const,
              title: pick.choice.slice(0, 140),
              text: sentencesWithin(lines[0] ?? pick.choice, 800),
            },
            ...(pick.doubts.length === 0
              ? []
              : [
                  {
                    type: "callout" as const,
                    tone: "warning" as const,
                    text: sentencesWithin(lines[1] ?? "", 1000),
                  },
                ]),
          ]),
    // Every table the lead holds, each under what it compares (SXSY2-7): one an item they asked.
    ...[
      ...(lead?.table === undefined ? [] : [lead.table]),
      ...(lead?.moreTables ?? []),
    ].map((table) => ({
      type: "table" as const,
      caption: table.caption?.slice(0, 200),
      columns: table.columns.map((column) => column.slice(0, 80)),
      // A cell is a fact said whole (CMD5), which can run past a table cell's room: held to it by
      // whole sentences or words and marked as cut, never failing the page, which then fell back to
      // a file (PBU10). The fact is said whole under what was found.
      rows: table.rows.map((row) => row.map(cellWithin)),
      highlight: table.pickRow,
    })),
    ...cards,
  ];
  return pageInputSchema.parse({
    kind: "research",
    title: input.title.slice(0, 160),
    // The card's caption in the chat is this summary, so the table goes there as short rows, each
    // line whole within the caption's room (CG2). A planned comparison's first finding never leads:
    // the private copy of 2026-12-10 opened "Pipedrive's billing currency table puts India under All
    // other locations, charged in USD" over its tables, an answer to nothing they asked (PBU9). Only
    // the table's rows that say something: '• Freshsales · Not found' led two live copies (PBU9).
    summary: linesWithin(
      lines.length > 0 || input.planned === true
        ? [...lines, ...(lead?.table ? saidTableLines(lead.table) : [])]
        : input.kept.slice(0, 1).map(({ text }) => text),
      1000
    ),
    sections: [
      ...(compared.length > 0
        ? [{ heading: input.words.compared, blocks: compared }]
        : []),
      {
        heading: input.words.found,
        blocks: [
          ...(partLines.length > 0
            ? [
                {
                  type: "list" as const,
                  items: partLines.map((line) => line.slice(0, 1000)),
                },
              ]
            : []),
          // A fact a part's answer already says in its own words is not listed again (CZ1). With
          // nothing kept as found at all, every fact said marked, no empty list is drawn.
          ...((partLines.length === 0 && input.kept.length > 0) ||
          (partLines.length > 0 && unlisted.length > 0)
            ? [
                {
                  type: "list" as const,
                  items: (partLines.length === 0 ? input.kept : unlisted).map(
                    (claim) => claim.text.slice(0, 1000)
                  ),
                },
              ]
            : []),
          ...(doubted.length === 0
            ? []
            : [
                {
                  type: "callout" as const,
                  tone: "note" as const,
                  text: input.words.doubted,
                },
                {
                  type: "list" as const,
                  items: doubted.map((text) => text.slice(0, 1000)),
                },
              ]),
          ...(gap === undefined
            ? []
            : [
                {
                  type: "callout" as const,
                  tone: "note" as const,
                  text: input.words.gap
                    .replaceAll("{{gap}}", gap.replace(/[.!?]+$/u, ""))
                    .slice(0, 1000),
                },
              ]),
        ],
      },
      {
        heading: input.words.asked,
        blocks: [
          // The other-turn guard leaves their words out where they would carry another message of
          // theirs (SXS2-P1-6); the note on how it was checked stays.
          ...(input.request === ""
            ? []
            : [{ type: "text" as const, text: input.request.slice(0, 4000) }]),
          {
            type: "callout",
            tone: input.unchecked ? "warning" : "note",
            text: input.unchecked
              ? input.words.uncheckedNote
              : input.words.checkedNote,
          },
        ],
      },
    ],
    sources: sourcesOf(
      [...input.kept, ...input.hedged],
      input.evidence,
      namesByUrl
    ).slice(0, 60),
  });
}
