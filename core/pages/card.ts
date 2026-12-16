/**
 * A hosted page's own card (wave 6, 6E; decision PR1): the picture a chat shows for the page,
 * shown as a large card. About 1200 x 630, the shape every link preview
 * draws large (Open Graph's `summary_large_image`): the kind of page with its icon, the title, the
 * day it was checked, a picture from the page where it has one, and our mark (VS3). It names
 * nobody: who it was made for is on their own view of the page alone, so the card can go on a
 * shared copy, a group or a forwarded message as it is.
 *
 * One fixed template, every word escaped, a picture only as bytes we encoded, in our own font
 * (CD4), drawn by our own Chromium with scripts off and nothing fetched (CT3). Pure.
 */
import type { VisualMark } from "../brand/mark";
import {
  brandHtml,
  cardFontStack,
  cardPolicy,
  escapeHtml,
} from "../cards/look";
import type { PageKind, PagePicture, StoredPage } from "./model";
import { pictureUriPattern } from "./model";

/** CSS pixels, drawn at twice this: 1200 x 630, the large preview's own shape. */
export const pageCardSize = { width: 600, height: 315, scale: 2 } as const;

/** What the card says, all of it already in the person's words or ours. */
export interface PageCardWords {
  /** The kind of page, as its line under the title says it ("Comparison"). */
  readonly kind: string;
  /** "Checked Nov 9, 2026", already filled in. */
  readonly checked: string;
}

const kindPaths: Readonly<Record<PageKind, string>> = {
  research: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  comparison:
    '<path d="M12 4v16M5 8h14M5 8l-2.5 6a3 3 0 0 0 5 0zM19 8l-2.5 6a3 3 0 0 0 5 0zM8 20h8"/>',
  plan: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  guide:
    '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5zM4 20.5A2.5 2.5 0 0 0 6.5 23H20"/>',
  report: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
};

function kindIcon(kind: PageKind) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${kindPaths[kind]}</svg>`;
}

/** A picture a card may show: only bytes we encoded. */
function usable(picture: PagePicture | undefined): picture is PagePicture {
  return picture !== undefined && pictureUriPattern.test(picture.uri);
}

/**
 * The picture the card shows beside the title (PR1, PCM22): the page's own illustration; else, where
 * the page names a pick (a pick's block, or a comparison's picked option), that pick's own picture
 * and no other, none where it has none; else the picture of the one thing the page shows (an image
 * block, a card standing alone). Where the page sets options side by side and names none of them,
 * no option's picture stands for it. A hotel ask once: the research page carded both hotels, the
 * other hotel's first, and its card, the page's preview picture, was that hotel's photo under
 * "My pick: Goa Tidewell". Only bytes we encoded, as every picture on a page is.
 */
export function cardPictureOf(page: StoredPage): PagePicture | undefined {
  if (usable(page.hero)) return page.hero;
  const blocks = page.sections.flatMap((section) => section.blocks);
  const picks = blocks.flatMap((block) => {
    if (block.type === "pick") return [block.picture];
    if (block.type === "comparison" && block.pick !== undefined) {
      return [block.options[block.pick]?.picture];
    }
    return [];
  });
  if (picks.length > 0) return picks.find(usable);
  const alone = blocks.flatMap((block) => {
    switch (block.type) {
      case "image":
        return [block.picture];
      case "cards":
        return block.cards.length === 1 ? [block.cards[0]?.picture] : [];
      default:
        return [];
    }
  });
  return alone.find(usable);
}

/** A title's size by its length, so a long one still fits three lines and a short one fills. */
function titleSize(title: string, withPicture: boolean) {
  const { length } = title;
  const room = withPicture ? 0.82 : 1;
  if (length <= 34 * room) return 46;
  if (length <= 60 * room) return 38;
  if (length <= 90 * room) return 31;
  return 27;
}

function pageCardCss(withPicture: boolean, title: number) {
  const { width, height } = pageCardSize;
  return `*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#ffffff}
body{font-family:${cardFontStack};color:#18181b;-webkit-font-smoothing:antialiased;font-kerning:normal}
#card{position:relative;width:${String(width)}px;height:${String(height)}px;overflow:hidden;background:#ffffff;padding:30px 32px 0}
.top{display:flex;gap:22px;height:226px}
.words{flex:1;min-width:0;display:flex;flex-direction:column}
h1{margin-top:6px;font-size:${String(title)}px;line-height:1.13;font-weight:680;letter-spacing:-.022em;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.checked{margin-top:auto;padding-bottom:6px;font-size:16px;font-weight:520;color:#5f5f66;display:flex;align-items:center;gap:7px}
.checked svg{width:16px;height:16px;flex:none}
.plate{flex:none;width:${withPicture ? "186" : "0"}px;height:186px;margin-top:20px;border-radius:24px;overflow:hidden;background:#f4f4f5;box-shadow:0 1px 2px rgba(17,24,39,.06),0 10px 26px -10px rgba(17,24,39,.28)}
.plate img{display:block;width:100%;height:100%;object-fit:cover}
.foot{position:absolute;left:32px;right:32px;bottom:22px;display:flex;align-items:center;justify-content:flex-start;border-top:1px solid #e4e4e7;padding-top:14px}
.brand{display:flex;align-items:center;gap:8px;font-size:14px;line-height:1;color:#5f5f66}
.brand b{font-weight:700;color:#18181b}
.brand i{width:9px;height:9px;border-radius:5px;background:#2a5bd7;display:inline-block}
`;
}

/**
 * The card as HTML for our own Chromium to draw at `pageCardSize`. Its `#card` is exactly the
 * card, so the picture is exactly 1200 x 630 at twice the size.
 */
export function pageCardHtml(
  page: Pick<StoredPage, "kind" | "title">,
  words: PageCardWords,
  brand: VisualMark,
  picture?: PagePicture
) {
  const shown =
    picture !== undefined && pictureUriPattern.test(picture.uri)
      ? picture
      : undefined;
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${cardPolicy}">`,
    `<style>${pageCardCss(shown !== undefined, titleSize(page.title, shown !== undefined))}</style></head><body>`,
    '<div id="card" class="page-card"><div class="top"><div class="words">',
    // The title first, with no kicker or pill above it; the kind goes on the line below (DLT10).
    `<h1>${escapeHtml(page.title)}</h1>`,
    `<p class="checked">${kindIcon(page.kind)}<span>${escapeHtml(words.kind)} · ${escapeHtml(words.checked)}</span></p>`,
    "</div>",
    shown === undefined
      ? ""
      : `<div class="plate"><img alt="" src="${shown.uri}"></div>`,
    "</div>",
    `<div class="foot">${brandHtml(brand)}</div>`,
    "</div></body></html>",
  ].join("");
}

/**
 * Words as a caption says them: no web address, and no "Source:" left pointing at one. A picture's
 * links go beside it as buttons, never in its words (CD5), and a screen reader reads an address
 * out a character at a time.
 */
export function withoutAddresses(text: string) {
  return text
    .replaceAll(/\(?\s*(?:sources?\s*:?\s*)?https?:\/\/[^\s)]+\)?/giu, "")
    .replaceAll(/[ \t]*[:,;][ \t]*(?=\n|$)/gu, "")
    .replaceAll(/[ \t]+([.,;:])/gu, "$1")
    .replaceAll(/[ \t]{2,}/gu, " ")
    .replaceAll(/[ \t]+\n/gu, "\n")
    .trim();
}

/** A line that reads as a sentence: its own closing mark, or a full stop. */
function asSentence(words: string) {
  return /[.!?…:]$/u.test(words) ? words : `${words}.`;
}

/**
 * The lines a page answers with, as the page says them (decision SXS2-P3-2): each pick, as `pick`
 * ("My pick") and its own title and reason; each block of headline figures as one line; and each
 * callout, warnings first, then notes and tips. A line that names an address is left to the page,
 * whose link opens it: a caption's links go on its buttons (CD5), and a sentence with its address
 * taken out reads broken. Where a card is the message itself, its caption says these under the
 * summary, so what a person
 * asked is in the chat as words and not only in a picture: the acceptance run's 47 said its ₹6,060
 * overage only in its picture and on the page, in a warning its card never said.
 */
export function pageAnswerLines(
  page: Pick<StoredPage, "sections">,
  pick: string
): readonly string[] {
  return answerLinesOf(page, pick)
    .map(({ line }) => line)
    .filter((line) => line !== "" && !/https?:\/\//iu.test(line));
}

type Block = StoredPage["sections"][number]["blocks"][number];

/** Each answer line with the block it is made of, in the order `pageAnswerLines` says them. */
function answerLinesOf(page: Pick<StoredPage, "sections">, pick: string) {
  const blocks = page.sections.flatMap((section) => section.blocks);
  const callout = (tone: "tip" | "note" | "warning") =>
    blocks.flatMap((block) =>
      block.type === "callout" && block.tone === tone
        ? [
            {
              block,
              line:
                block.title === undefined
                  ? block.text
                  : `${block.title}: ${block.text}`,
            },
          ]
        : []
    );
  return [
    ...blocks.flatMap((block) =>
      block.type === "pick"
        ? [{ block, line: `${pick}: ${asSentence(block.title)} ${block.text}` }]
        : []
    ),
    ...blocks.flatMap((block) =>
      block.type === "stats"
        ? [
            {
              block,
              line: asSentence(
                block.items
                  .map(
                    (item) =>
                      `${item.label}: ${item.value}${item.note === undefined ? "" : ` (${item.note})`}`
                  )
                  .join("; ")
              ),
            },
          ]
        : []
    ),
    ...callout("warning"),
    ...callout("note"),
    ...callout("tip"),
  ].map(({ block, line }) => ({
    block,
    line: line.replaceAll(/\s+/gu, " ").trim(),
  }));
}

/** What a block shows, each piece as its words; a number is its digits, and an empty cell nothing. */
function pieces(...shown: readonly (string | number | null | undefined)[]) {
  return shown.flatMap((piece) =>
    piece === null || piece === undefined ? [] : [String(piece)]
  );
}

/**
 * Every word and number a block shows a reader, its cells and its lines and what code read off a
 * page for it (a price, a rating), and never an address.
 */
function shownIn(block: Block): readonly string[] {
  switch (block.type) {
    case "text":
      return pieces(block.text);
    case "list":
      return pieces(...block.items);
    case "table":
      return pieces(block.caption, ...block.columns, ...block.rows.flat());
    case "comparison":
      return pieces(
        block.caption,
        ...block.options.flatMap((option) => [
          option.name,
          option.note,
          option.facts?.price,
          option.facts?.rating,
        ]),
        ...block.rows.flatMap((row) => [row.label, ...row.values])
      );
    case "cards":
      return pieces(
        ...block.cards.flatMap((card) => [
          card.title,
          card.price,
          card.why,
          card.badge,
          ...(card.details ?? []),
          card.facts?.price,
          card.facts?.rating,
        ])
      );
    case "chart":
      return pieces(
        block.title,
        block.caption,
        block.unit,
        ...block.labels,
        ...block.series.flatMap((series) => series.values)
      );
    case "callout":
      return pieces(block.title, block.text);
    case "pick":
      return pieces(
        block.title,
        block.text,
        block.facts?.price,
        block.facts?.rating
      );
    case "image":
      return pieces(block.caption, block.facts?.price, block.facts?.rating);
    case "stats":
      return pieces(
        ...block.items.flatMap((item) => [item.label, item.value, item.note])
      );
    case "steps":
      return pieces(
        ...block.items.flatMap((item) => [item.title, item.text, item.when])
      );
    case "contact":
      return pieces(...(block.hours ?? []), block.map?.address);
    default:
      // A kind of block this does not know is read whole, so a figure in it is never taken for
      // said (fail closed).
      return pieces(JSON.stringify(block));
  }
}

/** A figure is written with a digit: an amount, a count, a share, a date, a time. */
function holdsFigure(shown: string) {
  return /\p{Nd}/u.test(withoutAddresses(shown));
}

/**
 * Whether the page holds a figure its card's caption does not say (decision SXS2-P3-8), where
 * `said` are the answer lines the caption carried: one in a block no answer line is made of (a
 * table, a comparison, cards, a chart, steps, a list, text), in an answer line the caption had no
 * room for or left to the page for the address it names, or in the part of the summary the card
 * cuts. Read on what each block shows, never on its words' meaning, so a figure is never taken
 * for said where it was not: a comparison's prices with a pick said above them are still unsaid.
 */
export function pageFiguresUnsaid(
  page: Pick<StoredPage, "summary" | "sections">,
  said: readonly string[],
  pick: string
) {
  const summary =
    page.summary === undefined ? "" : withoutAddresses(page.summary);
  const carried = new Set<Block>(
    answerLinesOf(page, pick)
      .filter(({ line }) => said.includes(line) || summary.includes(line))
      .map(({ block }) => block)
  );
  return (
    (summary.length > 400 && holdsFigure(summary.slice(399))) ||
    page.sections.some((section) =>
      section.blocks.some(
        (block) => !carried.has(block) && shownIn(block).some(holdsFigure)
      )
    )
  );
}

/**
 * The card's words, for its caption and for a reader that cannot see the picture (N26). Where the
 * card is the message itself, `answer` holds the page's own answer lines (`pageAnswerLines`), each
 * said whole under the summary, in order, while the caption stays within `most`, and never one the
 * summary already says (SXS2-P3-2). Its kind and day stay its last line.
 */
export function pageCardWords(
  page: Pick<StoredPage, "title" | "summary">,
  words: PageCardWords,
  answer?: { readonly lines: readonly string[]; readonly most: number }
) {
  return pageCardSaid(page, words, answer).text;
}

/** The card's words as `pageCardWords` says them, and which answer lines it carried. */
export function pageCardSaid(
  page: Pick<StoredPage, "title" | "summary">,
  words: PageCardWords,
  answer?: { readonly lines: readonly string[]; readonly most: number }
) {
  const summary =
    page.summary === undefined ? undefined : withoutAddresses(page.summary);
  const head = [
    page.title,
    summary === undefined || summary === ""
      ? undefined
      : summary.length > 400
        ? `${summary.slice(0, 399).trimEnd()}…`
        : summary,
  ].filter((line) => line !== undefined);
  const last = `${words.kind} · ${words.checked}`;
  const said: string[] = [];
  let size = [...head, last].join("\n").length;
  for (const line of answer?.lines ?? []) {
    if (summary?.includes(line) === true || said.includes(line)) continue;
    if (size + 1 + line.length > (answer?.most ?? 0)) continue;
    said.push(line);
    size += 1 + line.length;
  }
  return { text: [...head, ...said, last].join("\n"), said };
}
